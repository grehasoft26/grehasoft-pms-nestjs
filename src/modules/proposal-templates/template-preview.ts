import {
  ProposalPricingLine,
  ProposalTotals,
  isPlainObject,
  normalizeProposalItems,
  pricingSnapshot,
  resolveProposalTotals,
} from '../proposals/proposal-items';
import { FILL_ONCE_PLACEHOLDERS, TEMPLATE_CONTENT_SCHEMA_VERSION, resolveTemplateVariables } from './template-content';

/* ------------------------------------------------------------------------------------------------------------
 * Template preview (Proposal Template Management, Phase 3): template content + fixed SAMPLE data -> the input of
 * the proposal PDF renderer (PdfService.generateProposalPdf), the same renderer real proposals use.
 *
 * - Pure: nothing is read from or written to the database here.
 * - Every sample value is visibly labelled as preview data, so a preview PDF can never pass for a real proposal.
 * - Pricing goes through the proposal rules (normalizeProposalItems / resolveProposalTotals / pricingSnapshot):
 *   the template's default rows when it has some, otherwise the sample rows below.
 * - builder_config.content_schema switches the renderer to typed blocks; real proposals do not have it yet.
 * ------------------------------------------------------------------------------------------------------------ */

export const PREVIEW_SAMPLE = {
  title: 'Sample Proposal (Template Preview)',
  client_name: 'Sample Client (Preview)',
  client_company: 'Sample Company (Preview Data)',
  lead_name: 'Sample Lead (Preview)',
  service_name: 'Sample Service (Preview)',
} as const;

export const PREVIEW_SAMPLE_ITEMS = [
  { service: 'Sample Item: Design (preview data)', description: 'Sample row for the template preview', qty: 1, rate: 25000 },
  { service: 'Sample Item: Development (preview data)', description: 'Sample row for the template preview', qty: 1, rate: 50000 },
];

const PLACEHOLDER = /\{\{([a-z_]+)\}\}/g;

/** Copy of `value` with the fill-once placeholders replaced in every string (render-time tokens are kept). */
export function fillPlaceholders<T>(value: T, values: Record<string, string>): T {
  const fill = (v: unknown): unknown => {
    if (typeof v === 'string') {
      return v.replace(PLACEHOLDER, (match, name: string) =>
        (FILL_ONCE_PLACEHOLDERS as readonly string[]).includes(name) && values[name] !== undefined ? values[name] : match,
      );
    }
    if (Array.isArray(v)) return v.map(fill);
    if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]));
    return v;
  };
  return fill(value) as T;
}

/** A date as DD-MM-YYYY (the template cover date format, and the preview date). */
export const todayLabel = (now: Date) =>
  `${String(now.getDate()).padStart(2, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${now.getFullYear()}`;

export interface TemplatePreviewInput {
  proposal: Record<string, unknown> & { items: ProposalPricingLine[] } & ProposalTotals;
  builderConfig: Record<string, any>;
}

/**
 * builder_config for already-filled template content: the visual style, typed blocks (content_schema), the cover
 * page (the template's cover fields + the proposal's own) and the pricing mirror of the given rows and totals.
 * Shared by the template preview and the materialization of a proposal created from a template.
 */
export function templateBuilderConfig(
  filled: Record<string, any>,
  coverPage: Record<string, unknown>,
  lines: ProposalPricingLine[],
  totals: ProposalTotals,
): Record<string, any> {
  const style = isPlainObject(filled.style) ? filled.style : {};
  const cover = isPlainObject(filled.cover) ? filled.cover : {};
  const config: Record<string, any> = {
    template: typeof style.template === 'string' ? style.template : 'corporate',
    colors: isPlainObject(style.colors) ? style.colors : {},
    content_schema: TEMPLATE_CONTENT_SCHEMA_VERSION,
    sections: filled.sections,
    blocks: filled.blocks,
    cover_page: { ...cover, ...coverPage },
    pricing: pricingSnapshot(lines, totals),
  };
  // Template-wide heading default (server-owned in proposals); only present when the template sets one
  if (isPlainObject(style.headings)) config.heading_style = { ...style.headings };
  // A fixed document design (server-owned in proposals): the renderer applies it instead of the style options
  if (typeof style.document_design === 'string') config.document_design = style.document_design;
  return config;
}

/** The single-line cover title of a cover design ("Line 1\nLine 2" -> "Line 1 Line 2"). */
export const coverDesignTitle = (design: Record<string, any>) => String(design.title ?? '').replace(/\s+/g, ' ').trim();

/** Cover fields that follow from a template cover design: its title, and its date format for `date`. */
export function coverDesignFields(cover: unknown, date: Date): Record<string, unknown> | null {
  const design = isPlainObject(cover) && isPlainObject(cover.design) ? cover.design : null;
  if (!design) return null;
  return {
    title: coverDesignTitle(design),
    autoTitle: false,
    ...(design.date_format === 'DD-MM-YYYY' ? { proposalDate: todayLabel(date) } : {}),
  };
}

/**
 * Renderer input for previewing template `content` (already validated by validateTemplateContent).
 * Throws 400 (BadRequestException) when the template's default pricing is not accepted by the proposal rules.
 */
export function buildTemplatePreview(content: Record<string, any>, now = new Date()): TemplatePreviewInput {
  // Document variables first (their values as stored in the template), then the sample CRM values
  const filled = fillPlaceholders(resolveTemplateVariables(content), {
    client_name: PREVIEW_SAMPLE.client_name,
    client_company: PREVIEW_SAMPLE.client_company,
    lead_name: PREVIEW_SAMPLE.lead_name,
    service_name: PREVIEW_SAMPLE.service_name,
    proposal_title: PREVIEW_SAMPLE.title,
  });

  const defaults = isPlainObject(filled.pricing_defaults) ? filled.pricing_defaults : {};
  const defaultItems = Array.isArray(defaults.items) && defaults.items.length ? defaults.items : null;
  const lines = normalizeProposalItems(defaultItems ?? PREVIEW_SAMPLE_ITEMS);
  const totals = resolveProposalTotals({ items: lines, discount: defaultItems ? defaults.discount ?? 0 : 0 });

  const builderConfig = templateBuilderConfig(
    filled,
    {
      title: PREVIEW_SAMPLE.title,
      preparedForName: PREVIEW_SAMPLE.client_name,
      preparedForCompany: PREVIEW_SAMPLE.client_company,
      proposalDate: todayLabel(now),
      ...(coverDesignFields(filled.cover, now) ?? {}),
    },
    lines,
    totals,
  );

  return {
    proposal: {
      id: null,
      title: PREVIEW_SAMPLE.title,
      leadName: PREVIEW_SAMPLE.client_name,
      leadCompany: PREVIEW_SAMPLE.client_company,
      client: { name: PREVIEW_SAMPLE.client_name, company_name: PREVIEW_SAMPLE.client_company },
      project_overview: '',
      description: '',
      items: lines,
      ...totals,
    },
    builderConfig,
  };
}
