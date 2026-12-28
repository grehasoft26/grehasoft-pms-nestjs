import { BadRequestException } from '@nestjs/common';
import { ProposalPricingLine, ProposalTotals, isPlainObject, normalizeProposalItems, resolveProposalTotals } from './proposal-items';
import {
  TEMPLATE_CONTENT_SCHEMA_VERSION,
  resolveTemplateVariables,
  validateProposalCoverDesign,
  validateTemplateContent,
} from '../proposal-templates/template-content';
import { coverDesignFields, fillPlaceholders, templateBuilderConfig } from '../proposal-templates/template-preview';

/* ------------------------------------------------------------------------------------------------------------
 * Proposals created from a proposal template (Proposal Template Management, Phase 5).
 *
 * - A template proposal is an ordinary proposal whose builder_config holds a SNAPSHOT of a published template
 *   version: typed `blocks` + `sections` (content_schema: 1) and the server-owned `source_template` reference.
 *   Opening, editing, previewing, emailing or downloading it never reads the template tables again, so later
 *   template edits, deactivation or archiving never change an existing proposal.
 * - `content_schema` and `source_template` are SERVER-OWNED: only materialization (POST /proposals with
 *   template_id) sets them; every other write keeps the stored values and ignores (strips) client values.
 * - Pricing stays the proposal's own: template default rows are used once, at creation, through the same
 *   normalizeProposalItems / resolveProposalTotals rules as every other create.
 * - Pure: no database access here (ProposalsService loads the template and writes the proposal).
 * ------------------------------------------------------------------------------------------------------------ */

/**
 * builder_config keys only the server writes (heading_style: the template's heading default, copied once;
 * document_design: the template's fixed document design, copied once, so the Builder can never change it).
 */
export const SERVER_OWNED_CONFIG_KEYS = ['content_schema', 'source_template', 'heading_style', 'document_design'] as const;

/** A proposal whose builder_config holds typed template content (rendered by the block renderer). */
export const isTemplateProposalConfig = (config: unknown): config is Record<string, any> =>
  isPlainObject(config) && config.content_schema !== undefined;

/** `template_id` of a create request: undefined when absent, else a positive integer (400 otherwise). */
export function parseTemplateId(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
    throw new BadRequestException({ template_id: ['Invalid template specified.'] });
  }
  return n;
}

/**
 * Text used to fill a placeholder: one line of plain text that can never introduce a new {{token}} or markup.
 * Braces are removed; < and > become the look-alike ‹ › (a lead named "ACME <Labs>" must not become a tag in a
 * rich-text block, nor be refused by the markup rules); whitespace runs (line breaks, tabs) become one space.
 */
export const placeholderValue = (v: unknown) =>
  String(v ?? '')
    .replace(/[{}]/g, '')
    .replace(/</g, '‹')
    .replace(/>/g, '›')
    .replace(/\s+/g, ' ')
    .trim();

/** The value at a validator issue path ("blocks.b_intro.data.items[2].title") of a content object. */
function valueAtPath(root: unknown, path: string): unknown {
  let cur: any = root;
  for (const token of path.match(/[^.[\]]+/g) ?? []) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = Array.isArray(cur) && /^\d+$/.test(token) ? cur[Number(token)] : cur[token];
  }
  return cur;
}

/** "the "Introduction" block (data.items[2])" for "blocks.b_intro.data.items[2]"; the path itself otherwise. */
function describeContentPath(content: Record<string, any>, path: string): string {
  if (path.startsWith('cover.')) return `the cover page (${path.slice('cover.'.length)})`;
  const m = /^blocks\.([^.[\]]+)(?:\.(.+))?$/.exec(path);
  if (!m) return path;
  const block = content.blocks?.[m[1]];
  const name = typeof block?.title === 'string' && block.title.trim() ? `"${block.title.trim()}"` : m[1];
  return `the ${name} block${m[2] ? ` (${m[2]})` : ''}`;
}

/**
 * 400 when the content, once filled for this lead, would break the rules every later save and the PDF renderer
 * apply (e.g. a title over its length limit because of a long company name): such a proposal could never be
 * saved, downloaded or sent, so it is not created. Names the field and the placeholders it uses.
 */
function assertFilledContentValid(original: Record<string, any>, filled: Record<string, any>, templateName: string) {
  let result = validateTemplateContent({ sections: filled.sections, blocks: filled.blocks }, 'publish');
  // The filled cover design too (e.g. a "Prepared For" line over its limit because of a long company name);
  // its paths are reported against the template's cover ("cover.design...")
  let pathPrefix = '';
  if (result.valid && isPlainObject(filled.cover) && filled.cover.design !== undefined) {
    result = validateProposalCoverDesign(filled.cover.design);
    pathPrefix = 'cover.';
  }
  if (result.valid) return;
  const [rawPath, messages] = Object.entries(result.errors)[0];
  const path = pathPrefix ? rawPath.replace(/^cover_page\./, pathPrefix) : rawPath;
  const source = valueAtPath(original, path);
  const used = typeof source === 'string' ? [...new Set(source.match(/\{\{[^{}]*\}\}/g) ?? [])] : [];
  const cause = used.length
    ? ` The field uses ${used.join(', ')}: shorten the lead's details, or ask an administrator to shorten the template text.`
    : ' Ask an administrator to correct the template.';
  throw new BadRequestException({
    template_id: [
      `The template "${templateName}" cannot be filled in for this lead: ${describeContentPath(original, path)}: ${messages[0]}${cause}`,
    ],
  });
}

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();

const coverTitleFor = (title: string) => (title.toLowerCase().endsWith('proposal') ? title : `${title} Proposal`);

/** The cover date as the Builder writes it ("December 23, 2026"). */
export const proposalDateLabel = (now: Date) => now.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

export interface TemplateSource {
  template_id: number;
  version_id: number;
  version_number: number;
  service_key: string;
  template_name: string;
  content_sha256: string;
}

export interface MaterializeInput {
  /** The published version's content (validated here again before use). */
  content: unknown;
  source: TemplateSource;
  proposalTitle: string;
  clientName: string;
  clientCompany: string;
  leadName: string;
  serviceName: string;
  /** Rows sent with the create request (one per selected service); merged with the template's default rows. */
  selectedItems: unknown;
  appliedById: number | null;
  now?: Date;
}

export interface MaterializedProposal {
  lines: ProposalPricingLine[];
  totals: ProposalTotals;
  builderConfig: Record<string, any>;
}

/**
 * The initial pricing rows of a template proposal:
 * - the template's default rows (pricing_defaults.items), then
 * - each selected-service row whose service is not already a row (case-insensitive, trimmed), when the template
 *   asks for it (fill_selected_services) or has no default rows at all (so the selected services are never lost).
 * The template's default discount applies only together with its own default rows.
 */
export function mergeTemplatePricing(pricingDefaults: unknown, selectedItems: unknown) {
  const defaults = isPlainObject(pricingDefaults) ? pricingDefaults : {};
  const templateRows = Array.isArray(defaults.items) ? defaults.items : [];
  const selected = Array.isArray(selectedItems) ? selectedItems : [];
  const rows: unknown[] = [...templateRows];
  if (defaults.fill_selected_services === true || templateRows.length === 0) {
    const seen = new Set(templateRows.map((r: any) => norm(r?.service)));
    for (const row of selected) {
      const key = norm((row as any)?.service);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
    }
  }
  const discount = templateRows.length ? defaults.discount ?? 0 : 0;
  return { rows, discount };
}

/**
 * Proposal content materialized from a published template version: placeholders filled once, the cover built
 * from the lead, pricing merged and validated by the proposal rules, and the server-owned source reference.
 * Throws 400 (BadRequestException) when the version cannot be used or the rows are not accepted.
 */
export function materializeTemplateProposal(input: MaterializeInput): MaterializedProposal {
  // The version itself: valid content whose blocks pass the publish rules (what every later save applies)
  const stored = input.content as Record<string, any>;
  const check = validateTemplateContent(stored, 'draft');
  // The version's document variables are filled in first (with the values saved in the version); everything
  // below works on the resulting content, as for a template without variables.
  const content = resolveTemplateVariables(stored);
  if (!check.valid || !validateTemplateContent({ sections: content.sections, blocks: content.blocks }, 'publish').valid) {
    throw new BadRequestException({ template_id: ['The selected template version cannot be used; ask an administrator to publish it again.'] });
  }
  const now = input.now ?? new Date();
  // Empty values fall back to the other names of the same person/company, so a lead without a company does not
  // leave "Proposal for " (or an empty required field) behind.
  const clientName = placeholderValue(input.clientName) || placeholderValue(input.leadName);
  const leadName = placeholderValue(input.leadName) || clientName;
  const clientCompany = placeholderValue(input.clientCompany) || clientName;
  const filled = fillPlaceholders(content, {
    client_name: clientName,
    client_company: clientCompany,
    lead_name: leadName,
    service_name: placeholderValue(input.serviceName),
    proposal_title: placeholderValue(input.proposalTitle),
  });
  // The filled blocks must still pass the same rules as every later save and the renderer (400 otherwise)
  assertFilledContentValid(content, filled, input.source.template_name);

  const { rows, discount } = mergeTemplatePricing(filled.pricing_defaults, input.selectedItems);
  const lines = normalizeProposalItems(rows);
  const totals = resolveProposalTotals({ items: lines, discount });

  const builderConfig = templateBuilderConfig(
    filled,
    {
      title: coverTitleFor(input.proposalTitle),
      autoTitle: true,
      preparedForName: input.clientName,
      preparedForCompany: input.clientCompany,
      proposalId: '',
      proposalDate: proposalDateLabel(now),
      // A template cover design brings its own (filled) title and date format
      ...(coverDesignFields(filled.cover, now) ?? {}),
    },
    lines,
    totals,
  );
  builderConfig.source_template = {
    template_id: input.source.template_id,
    version_id: input.source.version_id,
    version_number: input.source.version_number,
    service_key: input.source.service_key,
    template_name: input.source.template_name,
    content_sha256: input.source.content_sha256,
    applied_at: now.toISOString(),
    applied_by_id: input.appliedById,
  };
  return { lines, totals, builderConfig };
}

/**
 * A client-sent builder_config with the server-owned keys put back from the stored config (or removed when the
 * stored config has none): a client can never switch renderers, forge or drop a template reference.
 * For a legacy proposal the typed `blocks` are dropped too (they would never be rendered).
 */
export function withServerOwnedKeys(clientConfig: Record<string, any>, storedConfig: unknown): Record<string, any> {
  const stored = isPlainObject(storedConfig) ? storedConfig : {};
  const next: Record<string, any> = { ...clientConfig };
  for (const key of SERVER_OWNED_CONFIG_KEYS) {
    if (stored[key] !== undefined) next[key] = stored[key];
    else delete next[key];
  }
  if (!isTemplateProposalConfig(stored)) delete next.blocks;
  else if (!isPlainObject(next.blocks)) next.blocks = stored.blocks; // a config without blocks keeps the saved ones
  return next;
}

/**
 * Typed content of a template proposal (its `sections` and `blocks`), validated with the template block
 * registry at publish strictness: what is saved can always be rendered and sent. 400 with path-keyed errors.
 */
export function assertValidProposalBlocks(config: Record<string, any>) {
  if (config.content_schema !== TEMPLATE_CONTENT_SCHEMA_VERSION) {
    throw new BadRequestException(`Unsupported proposal content schema ${JSON.stringify(config.content_schema)}.`);
  }
  let result = validateTemplateContent({ sections: config.sections, blocks: config.blocks }, 'publish');
  // A template cover design (cover_page.design) is edited in the Builder too: same rules as the template's
  const design = isPlainObject(config.cover_page) ? config.cover_page.design : undefined;
  if (result.valid && design !== undefined) result = validateProposalCoverDesign(design);
  if (!result.valid) {
    throw new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      message: 'The proposal content is invalid.',
      errors: result.errors,
    });
  }
}
