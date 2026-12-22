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
