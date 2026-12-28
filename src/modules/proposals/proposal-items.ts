import { BadRequestException } from '@nestjs/common';

/**
 * Proposal item cost rules (Estimated Cost Table), shared by create and update:
 * - a cost may be 0 (free / complimentary service) or any positive amount;
 * - a negative cost is rejected, never flipped to positive or clamped to 0;
 * - a cost that is not a number is rejected (it would otherwise fail inside Prisma with a 500);
 * - a missing/empty cost keeps the existing behaviour and is stored as 0.
 * Precision is left to the column (Decimal(10,2)), as for invoice item rates.
 */
export function proposalItemCostError(cost: unknown, position: number): string | null {
  if (cost === undefined || cost === null || cost === '') return null;
  const n = Number(cost);
  if (typeof cost === 'boolean' || !Number.isFinite(n)) {
    return `Proposal item ${position} cost must be a valid number.`;
  }
  if (n < 0) return `Proposal item ${position} cost cannot be negative.`;
  return null;
}

/** Throws 400 with the first invalid item cost; call before any database write. */
export function assertValidProposalItemCosts(items: unknown): void {
  if (!Array.isArray(items)) return;
  items.forEach((item: any, index) => {
    const error = proposalItemCostError(item?.cost, index + 1);
    if (error) throw new BadRequestException(error);
  });
}

/* ------------------------------------------------------------------------------------------------------------
 * Proposal totals. The server is authoritative (same rule as both frontend callers):
 *   subtotal = Σ item costs        (items as stored: each cost rounded to 2 decimals)
 *   amount   = subtotal − discount
 *   0 ≤ discount ≤ subtotal        (so amount is never negative)
 * Submitted subtotal/amount are optional; when present they must match the calculated value to the paisa,
 * otherwise the request is rejected (400) rather than silently stored or silently replaced.
 * All arithmetic is in paise to avoid floating-point drift.
 * ------------------------------------------------------------------------------------------------------------ */

const toPaise = (n: number) => Math.round(n * 100);
const fromPaise = (p: number) => p / 100;
const rupees = (p: number) => `₹${fromPaise(p).toFixed(2)}`;
const isBlank = (v: unknown) => v === undefined || v === null || v === '';

/** Parses an optional money field; undefined when absent, 400 when not a non-negative number. */
function money(value: unknown, label: string): number | undefined {
  if (isBlank(value)) return undefined;
  const n = Number(value);
  if (typeof value === 'boolean' || !Number.isFinite(n)) throw new BadRequestException(`${label} must be a valid number.`);
  if (n < 0) throw new BadRequestException(`${label} cannot be negative.`);
  return toPaise(n);
}

export interface ProposalTotals {
  subtotal: number;
  discount: number;
  amount: number;
}

/**
 * Validates and calculates the totals to store.
 * @param body   request body (items, subtotal, discount, amount — all optional)
 * @param stored for update: the proposal's current totals, used for whatever the request does not change
 *               (an update without items keeps the stored subtotal; without discount keeps the stored discount)
 */
export function resolveProposalTotals(body: any, stored?: { subtotal: unknown; discount: unknown }): ProposalTotals {
  const hasItems = Array.isArray(body?.items);
  if (hasItems) assertValidProposalItemCosts(body.items);

  const submittedSubtotal = money(body?.subtotal, 'Subtotal');
  const submittedDiscount = money(body?.discount, 'Discount');
  const submittedAmount = money(body?.amount, 'Amount');

  let subtotal: number;
  if (hasItems) {
    subtotal = (body.items as any[]).reduce((sum, item) => sum + (isBlank(item?.cost) ? 0 : toPaise(Number(item.cost))), 0);
    if (submittedSubtotal !== undefined && submittedSubtotal !== subtotal) {
      throw new BadRequestException(`Subtotal must equal the sum of the item costs (${rupees(subtotal)}).`);
    }
  } else if (stored) {
    subtotal = toPaise(Number(stored.subtotal) || 0);
    if (submittedSubtotal !== undefined && submittedSubtotal !== subtotal) {
      throw new BadRequestException(`Subtotal must equal the sum of the item costs (${rupees(subtotal)}); send the items to change it.`);
    }
  } else {
    subtotal = 0;
    if (submittedSubtotal !== undefined && submittedSubtotal !== 0) {
      throw new BadRequestException(`Subtotal must equal the sum of the item costs (${rupees(0)}).`);
    }
  }

  const discount = submittedDiscount ?? (stored ? toPaise(Number(stored.discount) || 0) : 0);
  if (discount > subtotal) {
    throw new BadRequestException(`Discount cannot be greater than the subtotal (${rupees(subtotal)}).`);
  }

  const amount = subtotal - discount;
  if (submittedAmount !== undefined && submittedAmount !== amount) {
    throw new BadRequestException(`Amount must equal subtotal minus discount (${rupees(amount)}).`);
  }

  return { subtotal: fromPaise(subtotal), discount: fromPaise(discount), amount: fromPaise(amount) };
}

/** True when the request touches anything that affects the totals. */
export const touchesProposalTotals = (body: any) =>
  body?.items !== undefined || body?.subtotal !== undefined || body?.discount !== undefined || body?.amount !== undefined;

/* ------------------------------------------------------------------------------------------------------------
 * Line pricing (Proposal Builder "Pricing Items"). No schema change: proposal_items.cost stays the
 * authoritative line total; quantity, unit, rate, discount and tax are kept in builder_config.pricing.items,
 * which the server rewrites from the saved rows on every save (pricingSnapshot), so it can never go stale.
 *   line total (cost) = quantity × rate − discount + tax      (each ≥ 0, discount ≤ quantity × rate)
 * Rows without any of those fields (proposal modal, older clients) are a single cost: quantity 1, rate = cost.
 * ------------------------------------------------------------------------------------------------------------ */

/** Largest value of proposal_items.cost (DECIMAL(10,2)), in paise. */
const MAX_ITEM_COST_PAISE = 9_999_999_999;
const MAX_UNIT_LENGTH = 30;

export interface ProposalPricingLine {
  service: string;
  description: string;
  cost: number;
  qty: number;
  unit: string;
  rate: number;
  discount: number;
  tax: number;
}

const field = (item: any, ...names: string[]) => {
  for (const name of names) if (!isBlank(item?.[name])) return item[name];
  return undefined;
};

/** A non-negative amount of a row, in paise (400 when invalid). */
function lineMoney(value: unknown, label: string, position: number): number {
  const n = Number(value);
  if (typeof value === 'boolean' || !Number.isFinite(n)) {
    throw new BadRequestException(`Proposal item ${position} ${label} must be a valid number.`);
  }
  if (n < 0) throw new BadRequestException(`Proposal item ${position} ${label} cannot be negative.`);
  return toPaise(n);
}

/**
 * Validates request items and returns them with their line totals calculated by the server.
 * A builder row (quantity / rate / discount / tax present) may also send `cost`; it must then equal the
 * calculated line total to the paisa. Throws 400 with the first problem, before anything is written.
 */
export function normalizeProposalItems(items: unknown): ProposalPricingLine[] {
  if (!Array.isArray(items)) return [];
  return items.map((item: any, index) => {
    const position = index + 1;
    const service = typeof item?.service === 'string' ? item.service : String(item?.service ?? '');
    const description = typeof item?.description === 'string' ? item.description : '';
    const rawQty = field(item, 'qty', 'quantity');
    const rawRate = field(item, 'rate');
    const rawDiscount = field(item, 'discount');
    const rawTax = field(item, 'tax');
    const unit = String(field(item, 'unit') ?? '').trim().slice(0, MAX_UNIT_LENGTH);
    const hasLinePricing = [rawQty, rawRate, rawDiscount, rawTax].some((v) => v !== undefined);

    if (!hasLinePricing) {
      const error = proposalItemCostError(item?.cost, position);
      if (error) throw new BadRequestException(error);
      const costPaise = isBlank(item?.cost) ? 0 : toPaise(Number(item.cost));
      if (costPaise > MAX_ITEM_COST_PAISE) throw new BadRequestException(`Proposal item ${position} cost is too large.`);
      const cost = fromPaise(costPaise);
      return { service, description, cost, qty: 1, unit, rate: cost, discount: 0, tax: 0 };
    }

    const qty = rawQty === undefined ? 1 : Number(rawQty);
    if (typeof rawQty === 'boolean' || !Number.isFinite(qty) || qty <= 0) {
      throw new BadRequestException(`Proposal item ${position} quantity must be greater than 0.`);
    }
    // Rate defaults to the row's cost (a single-cost row being given a quantity)
    const ratePaise = lineMoney(rawRate ?? item?.cost ?? 0, 'rate', position);
    const discountPaise = rawDiscount === undefined ? 0 : lineMoney(rawDiscount, 'discount', position);
    const taxPaise = rawTax === undefined ? 0 : lineMoney(rawTax, 'tax', position);
    const grossPaise = Math.round(qty * ratePaise);
    if (discountPaise > grossPaise) {
      throw new BadRequestException(`Proposal item ${position} discount cannot be greater than quantity × rate (${rupees(grossPaise)}).`);
    }
    const costPaise = grossPaise - discountPaise + taxPaise;
    if (costPaise > MAX_ITEM_COST_PAISE) throw new BadRequestException(`Proposal item ${position} cost is too large.`);
    if (!isBlank(item?.cost)) {
      const sent = Number(item.cost);
      if (!Number.isFinite(sent) || toPaise(sent) !== costPaise) {
        throw new BadRequestException(
          `Proposal item ${position} cost must equal quantity × rate − discount + tax (${rupees(costPaise)}).`,
        );
      }
    }
    return {
      service,
      description,
      cost: fromPaise(costPaise),
      qty,
      unit,
      rate: fromPaise(ratePaise),
      discount: fromPaise(discountPaise),
      tax: fromPaise(taxPaise),
    };
  });
}

/**
 * Saved rows (proposal_items) with the line metadata of builder_config.pricing.items when it still matches
 * them (same row count, services and line totals); otherwise single-cost rows. Used when a request changes the
 * totals or the builder config without sending items.
 */
export function reconcilePricingLines(savedItems: any[], metaItems: unknown): ProposalPricingLine[] {
  const rows = (savedItems || []).map((it) => ({
    service: String(it?.service ?? ''),
    description: String(it?.description ?? ''),
    costPaise: toPaise(Number(it?.cost) || 0),
  }));
  const meta = Array.isArray(metaItems) && metaItems.length === rows.length ? metaItems : null;
  return rows.map((row, i) => {
    const m: any = meta?.[i];
    const cost = fromPaise(row.costPaise);
    const single = { service: row.service, description: row.description, cost, qty: 1, unit: '', rate: cost, discount: 0, tax: 0 };
    if (!m || String(m.service ?? '').trim() !== row.service.trim() || toPaise(Number(m.cost) || 0) !== row.costPaise) return single;
    try {
      const [line] = normalizeProposalItems([{ ...m, service: row.service, description: row.description, cost }]);
      return line;
    } catch {
      return single; // metadata that does not add up to the saved total is dropped
    }
  });
}

/** builder_config.pricing as stored: always the saved rows and totals (with line metadata). */
export function pricingSnapshot(lines: ProposalPricingLine[], totals: ProposalTotals) {
  return {
    items: lines.map((l) => ({
      service: l.service,
      description: l.description,
      cost: l.cost,
      qty: l.qty,
      unit: l.unit,
      rate: l.rate,
      discount: l.discount,
      tax: l.tax,
    })),
    subtotal: totals.subtotal,
    discount: totals.discount,
    amount: totals.amount,
  };
}

export const isPlainObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
