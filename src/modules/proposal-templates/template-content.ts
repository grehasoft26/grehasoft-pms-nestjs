import { createHash } from 'crypto';
import { BadRequestException } from '@nestjs/common';
import { normalizeProposalItems, isPlainObject } from '../proposals/proposal-items';

/* ------------------------------------------------------------------------------------------------------------
 * Proposal template content, schema version 1 (Proposal Template Management).
 *
 * One JSON document per draft / published version:
 *   { style?, cover?, sections: string[], blocks: { [blockId]: Block }, pricing_defaults? }
 *
 * Two validation levels, one validator:
 * - STRUCTURAL rules (shape, types, unknown keys, maximum sizes, enum values, allowed markup, ids) are always
 *   errors: a draft that breaks them is not saved (400).
 * - SEMANTIC rules (required content present, minimum counts, payment percentages summing to 100, at most one
 *   payment table / pricing table, unknown {{placeholders}}, pricing defaults that the proposal calculation
 *   would reject) are warnings on a draft save and errors on publish.
 * Issues are keyed by JSON path, e.g. "blocks.b_terms.data.clauses[3].title".
 *
 * This module has no Prisma or Nest dependencies except BadRequestException; it is pure and unit-tested.
 * ------------------------------------------------------------------------------------------------------------ */

export const TEMPLATE_CONTENT_SCHEMA_VERSION = 1;
/** Serialized size limit for a draft or version (keeps a materialized proposal well under Express's 100 KB body). */
export const MAX_TEMPLATE_CONTENT_BYTES = 64 * 1024;
export const MAX_TEMPLATE_BLOCKS = 40;

export const TEMPLATE_BLOCK_TYPES = [
  'TEXT',
  'RICH_TEXT',
  'BULLET_LIST',
  'FEATURE_LIST',
  'PRICING_TABLE',
  'PACKAGE_CARDS',
  'MILESTONE_TABLE',
  'CALLOUT',
  'TERMS_LIST',
  'TABLE',
  'PACKAGE',
] as const;
export type TemplateBlockType = (typeof TEMPLATE_BLOCK_TYPES)[number];

/**
 * Fixed document designs (style.document_design): a complete, non-customisable layout reproduced from a reference
 * document, applied by the PDF renderer instead of the style options. 'logo_branding': the Grehasoft Logo &
 * Branding Proposal (Meral Exports reference PDF). Copied into a proposal as the server-owned
 * builder_config.document_design, so a proposal keeps the design whatever the Builder sends.
 */
export const TEMPLATE_DOCUMENT_DESIGNS = ['logo_branding'] as const;
export type TemplateDocumentDesign = (typeof TEMPLATE_DOCUMENT_DESIGNS)[number];

/** Limits of a PACKAGE block (one priced package: title, description, deliverables, price, working days). */
export const PACKAGE_LIMITS = {
  description: 1000,
  deliverablesHeading: 60,
  deliverables: 30,
  deliverable: 300,
  price: 60,
  workingDays: 60,
} as const;
/** Designed but not available yet (needs image upload); rejected with an explicit message. */
export const DEFERRED_BLOCK_TYPES = ['IMAGE_GALLERY'] as const;

/** Built-in section ids a template may list in `sections` (pricing is the PRICING_TABLE block). */
export const TEMPLATE_BUILT_IN_SECTIONS = ['cover'] as const;
export const BLOCK_ID_PATTERN = /^b_[a-z0-9_]{1,40}$/;
/** Keys of a block (its envelope); `data` holds the type's own fields. */
export const BLOCK_ENVELOPE_KEYS = [
  'type',
  'title',
  'description',
  'layout',
  'page_break_before',
  'locked',
  'hide_title',
  'subtitle',
  'title_color',
  'title_underline',
  'title_level',
  'data',
] as const;

/** Visual styles of the existing Proposal Builder (builder_config.template). */
export const TEMPLATE_STYLES = ['corporate', 'modern', 'enterprise', 'minimal', 'classic'] as const;
export const TEMPLATE_COLOR_KEYS = ['primary', 'secondary', 'accent', 'text', 'tableHeader', 'footer', 'link', 'bg_card'] as const;
export const TEMPLATE_FONT_FAMILIES = ['Helvetica', 'Poppins'] as const;
const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

/** Replaced once, when a proposal is created from the template. */
export const FILL_ONCE_PLACEHOLDERS = ['client_name', 'client_company', 'lead_name', 'service_name', 'proposal_title'] as const;
/** Replaced when the PDF is rendered; only allowed in TERMS_LIST and CALLOUT blocks. */
export const RENDER_TIME_PLACEHOLDERS = ['proposal_total', 'payment_schedule'] as const;

/**
 * Document variables (content.variables): template-defined {{key}} placeholders with an editable value, e.g. a
 * client's short name used throughout a document starter. They are replaced in the whole content (cover, titles,
 * text, tables, pricing defaults) before anything else, when a proposal is created and in the template preview;
 * the stored text keeps the {{key}}. Values are one line of plain text without markup or braces.
 */
export const TEMPLATE_VARIABLE_KEY_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;
export const MAX_TEMPLATE_VARIABLES = 30;
export const TEMPLATE_VARIABLE_LABEL_MAX = 80;
export const TEMPLATE_VARIABLE_VALUE_MAX = 300;
/** Characters a variable value cannot contain: markup, braces and line breaks / tabs. */
const VARIABLE_VALUE_FORBIDDEN = /[<>{}\r\n\t]/;
const BUILT_IN_PLACEHOLDERS: readonly string[] = [...FILL_ONCE_PLACEHOLDERS, ...RENDER_TIME_PLACEHOLDERS];

/** Rich text: the tags the PDF renderer keeps (escape_html_except_tags), never with attributes. */
const RICH_TAGS = new Set(['b', 'i', 'u', 'strong', 'em', 'p', 'li', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'br']);
/** Inline rich text (list items, callouts): character formatting and line breaks only. */
const INLINE_RICH_TAGS = new Set(['b', 'i', 'u', 'strong', 'em', 'br']);

/* Structured text (opt-in, RICH_TEXT / TERMS_LIST `format: 'structured'`, TABLE cells): the rich tags plus
 * nested lists, checked for proper nesting so the template-only renderer can lay them out exactly. */
export const STRUCTURED_TEXT_FORMAT = 'structured';
/** Deepest list nesting (ul/ol inside li) allowed in structured text. */
export const MAX_LIST_DEPTH = 3;
const STRUCTURED_BLOCK_TAGS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const STRUCTURED_INLINE_TAGS = new Set(['b', 'i', 'u', 'strong', 'em']);
const STRUCTURED_LIST_TAGS = new Set(['ul', 'ol']);
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
type StructuredKind = 'document' | 'body' | 'cell';

export const TITLE_LEVELS = [1, 2, 3] as const;
export const TABLE_ALIGNS = ['left', 'center', 'right'] as const;
export const TABLE_BORDERS = ['grid', 'double', 'pink', 'dotted', 'none'] as const;
export const TABLE_HEADER_STYLES = ['filled', 'bold', 'plain'] as const;
export const MAX_TABLE_COLUMNS = 6;
export const MAX_TABLE_ROWS = 60;
export const PRICING_CURRENCIES = ['Rs', '₹'] as const;
export const PRICING_AMOUNT_FORMATS = ['standard', 'plain'] as const;
export const PRICING_TABLE_STYLES = ['standard', 'document'] as const;
export const PRICING_LABEL_KEYS = ['service', 'description', 'tax', 'cost', 'subtotal', 'discount', 'grand_total'] as const;
export const COVER_DATE_FORMATS = ['DD-MM-YYYY'] as const;
export const COVER_LINE_SIZES = ['large', 'medium', 'small'] as const;
export const MAX_COVER_LINES = 8;

const RECURRING_PERIODS = ['monthly', 'quarterly', 'half_yearly', 'yearly'] as const;
const PACKAGE_PERIODS = ['one_time', 'monthly', 'quarterly', 'yearly'] as const;
const CALLOUT_TONES = ['info', 'note', 'warning', 'success'] as const;

/** Allowed `layout` values per block type; the first is the default. Types without layouts accept none. */
export const BLOCK_LAYOUTS: Record<TemplateBlockType, readonly string[]> = {
  TEXT: [],
  RICH_TEXT: [],
  BULLET_LIST: ['bullets', 'numbered', 'two_column'],
  FEATURE_LIST: ['grid_2', 'grid_3', 'list'],
  PRICING_TABLE: [],
  PACKAGE_CARDS: ['cards', 'table'],
  MILESTONE_TABLE: ['table'],
  CALLOUT: [],
  TERMS_LIST: [],
  TABLE: [],
  PACKAGE: [],
};

export type ValidationMode = 'draft' | 'publish';
export type IssueMap = Record<string, string[]>;

export interface TemplateContentValidation {
  /** Always blocking. In publish mode this also holds the semantic issues. */
  errors: IssueMap;
  /** Draft mode only: semantic issues that will block publishing. */
  warnings: IssueMap;
  valid: boolean;
}

type TextKind = 'plain' | 'rich' | 'inline' | 'structured' | 'structured_body' | 'structured_cell';

const STRUCTURED_KINDS: Partial<Record<TextKind, StructuredKind>> = {
  structured: 'document',
  structured_body: 'body',
  structured_cell: 'cell',
};
type PlaceholderScope = 'fill' | 'render';

class Issues {
  readonly structural: IssueMap = {};
  readonly semantic: IssueMap = {};
  /** Keys of the document variables declared by the content being validated (known placeholders). */
  variables: ReadonlySet<string> = new Set();

  error(path: string, message: string) {
    (this.structural[path] ??= []).push(message);
  }

  semanticIssue(path: string, message: string) {
    (this.semantic[path] ??= []).push(message);
  }
}

const join = (base: string, key: string | number) =>
  typeof key === 'number' ? `${base}[${key}]` : base ? `${base}.${key}` : key;

/* ----------------------------------------------- primitives ----------------------------------------------- */

function checkKeys(v: Record<string, unknown>, allowed: readonly string[], path: string, issues: Issues) {
  for (const key of Object.keys(v)) {
    if (!allowed.includes(key)) issues.error(join(path, key), 'Unknown field.');
  }
}

/** A plain object (or reports an error and returns undefined). */
function object(v: unknown, path: string, issues: Issues): Record<string, unknown> | undefined {
  if (isPlainObject(v)) return v;
  issues.error(path, 'Must be an object.');
  return undefined;
}

function array(v: unknown, path: string, issues: Issues, max: number): unknown[] | undefined {
  if (!Array.isArray(v)) {
    issues.error(path, 'Must be a list.');
    return undefined;
  }
  if (v.length > max) issues.error(path, `At most ${max} entries are allowed.`);
  return v;
}

function bool(v: unknown, path: string, issues: Issues, required = false) {
  if (v === undefined && !required) return;
  if (typeof v !== 'boolean') issues.error(path, 'Must be true or false.');
}

function oneOf(v: unknown, values: readonly string[], path: string, issues: Issues, required = false) {
  if (v === undefined && !required) return;
  if (typeof v !== 'string' || !values.includes(v)) issues.error(path, `Must be one of: ${values.join(', ')}.`);
}

/** Markup allowed by the text kind; reports the first disallowed tag or any attribute. */
function checkMarkup(text: string, kind: TextKind, path: string, issues: Issues) {
  if (kind === 'plain') return;
  const structured = STRUCTURED_KINDS[kind];
  if (structured) {
    const problem = structuredMarkupProblem(text, structured);
    if (problem) issues.error(path, problem);
    return;
  }
  const allowed = kind === 'rich' ? RICH_TAGS : INLINE_RICH_TAGS;
  if (/<\s*[!?]/.test(text)) {
    issues.error(path, 'Comments and declarations are not allowed.');
    return;
  }
  const tag = /<\s*\/?\s*([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g;
  let match: RegExpExecArray | null;
  while ((match = tag.exec(text))) {
    const name = match[1].toLowerCase();
    const rest = match[2].replace(/\/\s*$/, '').trim();
    if (!allowed.has(name)) {
      issues.error(path, `The <${name}> tag is not allowed. Allowed: ${[...allowed].join(', ')}.`);
      return;
    }
    if (rest) {
      issues.error(path, `Tags cannot have attributes (<${name}>).`);
      return;
    }
  }
}

/**
 * The first problem of structured text, or null. Kinds: 'document' (RICH_TEXT: paragraphs, headings, lists),
 * 'body' (terms clause bodies: no headings), 'cell' (table cells: no headings). Rules (mirrored by
 * structured_markup_problem in scripts/generate_proposal_pdf.py):
 * - tags: b i u strong em br p div ul ol li (+ h1-h6 in documents), never attributes; only <br/> self-closes;
 * - p / div / h* only at the top level; inline tags hold text, inline tags and <br>;
 * - <li> only directly inside <ul>/<ol>, and a list holds only <li> (no loose text);
 * - a list only at the top level or inside <li>, at most MAX_LIST_DEPTH levels deep;
 * - every tag closed in order.
 */
export function structuredMarkupProblem(text: string, kind: StructuredKind): string | null {
  if (/<\s*[!?]/.test(text)) return 'Comments and declarations are not allowed.';
  const tagRe = /<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g;
  const stack: string[] = [];
  const allowedNames = () => {
    const names = ['b', 'i', 'u', 'strong', 'em', 'br', 'p', 'div', 'ul', 'ol', 'li'];
    return kind === 'document' ? [...names, 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'] : names;
  };
  const looseText = (segment: string) => {
    const top = stack[stack.length - 1];
    return segment.trim() && (top === 'ul' || top === 'ol') ? 'Text in a list must be inside <li>.' : null;
  };
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(text))) {
    const loose = looseText(text.slice(last, match.index));
    if (loose) return loose;
    last = tagRe.lastIndex;
    const closing = match[1] === '/';
    const name = match[2].toLowerCase();
    const selfClosing = /\/\s*$/.test(match[3]);
    const rest = match[3].replace(/\/\s*$/, '').trim();
    if (!allowedNames().includes(name)) return `The <${name}> tag is not allowed. Allowed: ${allowedNames().join(', ')}.`;
    if (rest) return `Tags cannot have attributes (<${name}>).`;
    const parent = stack[stack.length - 1];
    if (name === 'br') {
      if (closing) return 'Use <br/> for a line break.';
      if (parent === 'ul' || parent === 'ol') return 'Only <li> can be inside a list.';
      continue;
    }
    if (selfClosing) return `Only <br/> can be self-closing (<${name}/>).`;
    if (closing) {
      if (stack.pop() !== name) return `Tags are not properly nested or closed (</${name}>).`;
      continue;
    }
    if (name === 'li') {
      if (parent !== 'ul' && parent !== 'ol') return '<li> must be inside <ul> or <ol>.';
    } else if (parent === 'ul' || parent === 'ol') {
      return 'Only <li> can be inside a list.';
    }
    if (STRUCTURED_LIST_TAGS.has(name)) {
      if (parent !== undefined && parent !== 'li') return 'A list can only be placed at the top level or inside <li>.';
      const depth = stack.filter((t) => STRUCTURED_LIST_TAGS.has(t)).length + 1;
      if (depth > MAX_LIST_DEPTH) return `Lists can be nested at most ${MAX_LIST_DEPTH} levels deep.`;
    }
    if (STRUCTURED_BLOCK_TAGS.has(name) && stack.length) return `<${name}> can only be used at the top level.`;
    if (STRUCTURED_INLINE_TAGS.has(name) && parent !== undefined && !STRUCTURED_INLINE_TAGS.has(parent) && parent !== 'li' && !STRUCTURED_BLOCK_TAGS.has(parent)) {
      return `<${name}> cannot be placed inside <${parent}>.`;
    }
    stack.push(name);
  }
  const loose = looseText(text.slice(last));
  if (loose) return loose;
  if (stack.length) return `<${stack[stack.length - 1]}> is not closed.`;
  return null;
}

/** True when `v` is a #RRGGBB colour. */
export const isHexColor = (v: unknown): v is string => typeof v === 'string' && HEX_COLOR.test(v);

function hexColor(v: unknown, path: string, issues: Issues) {
  if (v === undefined) return;
  if (!isHexColor(v)) issues.error(path, 'Must be a colour like #1A2B3C.');
}

const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;

function checkPlaceholders(text: string, scope: PlaceholderScope, path: string, issues: Issues) {
  let match: RegExpExecArray | null;
  PLACEHOLDER.lastIndex = 0;
  while ((match = PLACEHOLDER.exec(text))) {
    const name = match[1];
    if ((FILL_ONCE_PLACEHOLDERS as readonly string[]).includes(name)) continue;
    if (issues.variables.has(name)) continue;
    if ((RENDER_TIME_PLACEHOLDERS as readonly string[]).includes(name)) {
      if (scope === 'render') continue;
      issues.semanticIssue(path, `{{${name}}} can only be used in Terms and Callout blocks.`);
      continue;
    }
    issues.semanticIssue(path, `Unknown placeholder {{${name}}}.`);
  }
}

interface TextRule {
  max: number;
  required?: boolean; // must be present (structural) and non-empty (semantic)
  optional?: boolean; // may be absent
  kind?: TextKind;
  scope?: PlaceholderScope;
}

/** A string field: presence and type are structural, emptiness is semantic. */
function text(v: unknown, path: string, issues: Issues, rule: TextRule) {
  if (v === undefined || v === null) {
    if (!rule.optional) issues.error(path, 'Required.');
    return;
  }
  if (typeof v !== 'string') {
    issues.error(path, 'Must be text.');
    return;
  }
  if (v.length > rule.max) issues.error(path, `At most ${rule.max} characters are allowed.`);
  if (rule.required && !v.trim()) issues.semanticIssue(path, 'Required.');
  checkMarkup(v, rule.kind ?? 'plain', path, issues);
  checkPlaceholders(v, rule.scope ?? 'fill', path, issues);
}

/** A non-negative amount with at most 2 decimals. */
function amount(v: unknown, path: string, issues: Issues, required = false) {
  if (v === undefined && !required) return;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    issues.error(path, 'Must be a number of 0 or more.');
    return;
  }
  if (Math.abs(Math.round(v * 100) - v * 100) > 1e-6) {
    issues.error(path, 'At most 2 decimal places are allowed.');
  }
}

function minItems(list: unknown[] | undefined, min: number, path: string, issues: Issues) {
  if (list && list.length < min) issues.semanticIssue(path, min === 1 ? 'Add at least one entry.' : `Add at least ${min} entries.`);
}

/* ------------------------------------------------- blocks ------------------------------------------------- */

interface BlockContext {
  paymentTables: string[];
  pricingTables: string[];
}

function validateBlockData(type: TemplateBlockType, data: Record<string, unknown>, path: string, issues: Issues, ctx: BlockContext, blockPath: string) {
  switch (type) {
    case 'TEXT': {
      checkKeys(data, ['text'], path, issues);
      text(data.text, join(path, 'text'), issues, { max: 10_000, required: true });
      return;
    }
    case 'RICH_TEXT': {
      checkKeys(data, ['html', 'format', 'heading_color', 'heading_underline', 'text_color'], path, issues);
      oneOf(data.format, [STRUCTURED_TEXT_FORMAT], join(path, 'format'), issues);
      const structured = data.format === STRUCTURED_TEXT_FORMAT;
      text(data.html, join(path, 'html'), issues, { max: 20_000, required: true, kind: structured ? 'structured' : 'rich' });
      // Colours and heading underline belong to the structured renderer; classic rich text keeps its fixed look
      for (const key of ['heading_color', 'heading_underline', 'text_color'] as const) {
        if (data[key] !== undefined && !structured) issues.error(join(path, key), 'Only available with the structured format.');
      }
      hexColor(data.heading_color, join(path, 'heading_color'), issues);
      hexColor(data.text_color, join(path, 'text_color'), issues);
      bool(data.heading_underline, join(path, 'heading_underline'), issues);
      return;
    }
    case 'BULLET_LIST': {
      checkKeys(data, ['items'], path, issues);
      const items = array(data.items, join(path, 'items'), issues, 100);
      minItems(items, 1, join(path, 'items'), issues);
      items?.forEach((item, i) => text(item, join(join(path, 'items'), i), issues, { max: 500, required: true, kind: 'inline' }));
      return;
    }
    case 'FEATURE_LIST': {
      checkKeys(data, ['items'], path, issues);
      const items = array(data.items, join(path, 'items'), issues, 60);
      minItems(items, 1, join(path, 'items'), issues);
      items?.forEach((item, i) => {
        const p = join(join(path, 'items'), i);
        const o = object(item, p, issues);
        if (!o) return;
        checkKeys(o, ['title', 'desc'], p, issues);
        text(o.title, join(p, 'title'), issues, { max: 120, required: true });
        text(o.desc, join(p, 'desc'), issues, { max: 600, optional: true });
      });
      return;
    }
    case 'PRICING_TABLE': {
      // Display options only: rows are the proposal's own items (proposal_items + builder_config.pricing).
      checkKeys(
        data,
        ['show_line_detail', 'show_tax_column', 'note', 'labels', 'hide_zero_discount', 'currency', 'amount_format', 'table_style', 'span_empty_description'],
        path,
        issues,
      );
      bool(data.show_line_detail, join(path, 'show_line_detail'), issues, true);
      bool(data.show_tax_column, join(path, 'show_tax_column'), issues, true);
      text(data.note, join(path, 'note'), issues, { max: 500, optional: true });
      // Display options only (labels, currency symbol, number format): amounts stay the saved proposal totals
      if (data.labels !== undefined) {
        const lp = join(path, 'labels');
        const labels = object(data.labels, lp, issues);
        if (labels) {
          checkKeys(labels, PRICING_LABEL_KEYS, lp, issues);
          for (const key of PRICING_LABEL_KEYS) text(labels[key], join(lp, key), issues, { max: 60, optional: true });
        }
      }
      bool(data.hide_zero_discount, join(path, 'hide_zero_discount'), issues);
      oneOf(data.currency, PRICING_CURRENCIES, join(path, 'currency'), issues);
      oneOf(data.amount_format, PRICING_AMOUNT_FORMATS, join(path, 'amount_format'), issues);
      oneOf(data.table_style, PRICING_TABLE_STYLES, join(path, 'table_style'), issues);
      bool(data.span_empty_description, join(path, 'span_empty_description'), issues);
      ctx.pricingTables.push(blockPath);
      return;
    }
    case 'TABLE': {
      // Display-only table (rate cards, examples, summaries): cells are text, never summed into any total
      checkKeys(data, ['columns', 'rows', 'show_header', 'header_style', 'header_align', 'border', 'text_color', 'header_color'], path, issues);
      const cp = join(path, 'columns');
      const columns = array(data.columns, cp, issues, MAX_TABLE_COLUMNS);
      minItems(columns, 1, cp, issues);
      let widthSum = 0;
      let widthCount = 0;
      columns?.forEach((col, i) => {
        const p = join(cp, i);
        const o = object(col, p, issues);
        if (!o) return;
        checkKeys(o, ['label', 'width', 'align'], p, issues);
        text(o.label, join(p, 'label'), issues, { max: 120, optional: true, kind: 'inline' });
        if (o.width !== undefined) {
          if (typeof o.width !== 'number' || !Number.isInteger(o.width) || o.width < 5 || o.width > 100) {
            issues.error(join(p, 'width'), 'Must be a whole percentage from 5 to 100.');
          } else {
            widthSum += o.width;
            widthCount += 1;
          }
        }
        oneOf(o.align, TABLE_ALIGNS, join(p, 'align'), issues);
      });
      if (columns && widthCount > 0) {
        if (widthCount !== columns.length) issues.error(cp, 'Give every column a width, or none.');
        else if (widthSum > 100) issues.error(cp, `Column widths can add up to at most 100 (currently ${widthSum}).`);
      }
      const columnCount = columns?.length ?? 0;
      const rp = join(path, 'rows');
      const rows = array(data.rows, rp, issues, MAX_TABLE_ROWS);
      minItems(rows, 1, rp, issues);
      let cellChars = 0;
      rows?.forEach((row, i) => {
        const p = join(rp, i);
        const o = object(row, p, issues);
        if (!o) return;
        checkKeys(o, ['cells', 'span', 'total'], p, issues);
        let span = 1;
        if (o.span !== undefined) {
          if (typeof o.span !== 'number' || !Number.isInteger(o.span) || o.span < 1 || (columnCount && o.span > columnCount)) {
            issues.error(join(p, 'span'), `Must be a whole number from 1 to the number of columns (${columnCount}).`);
          } else span = o.span;
        }
        bool(o.total, join(p, 'total'), issues);
        const cells = array(o.cells, join(p, 'cells'), issues, MAX_TABLE_COLUMNS);
        if (cells && columnCount && cells.length !== columnCount - span + 1) {
          issues.error(join(p, 'cells'), `Must have ${columnCount - span + 1} cells (${columnCount} columns, the first spanning ${span}).`);
        }
        cells?.forEach((cell, j) => {
          text(cell, join(join(p, 'cells'), j), issues, { max: 2000, kind: 'structured_cell' });
          if (typeof cell === 'string') cellChars += cell.length;
        });
      });
      if (cellChars > 20_000) issues.error(rp, 'Table text can total at most 20000 characters.');
      bool(data.show_header, join(path, 'show_header'), issues);
      oneOf(data.header_style, TABLE_HEADER_STYLES, join(path, 'header_style'), issues);
      oneOf(data.header_align, TABLE_ALIGNS, join(path, 'header_align'), issues);
      oneOf(data.border, TABLE_BORDERS, join(path, 'border'), issues);
      hexColor(data.text_color, join(path, 'text_color'), issues);
      hexColor(data.header_color, join(path, 'header_color'), issues);
      return;
    }
    case 'PACKAGE_CARDS': {
      checkKeys(data, ['packages', 'footnote'], path, issues);
      const packages = array(data.packages, join(path, 'packages'), issues, 4);
      minItems(packages, 1, join(path, 'packages'), issues);
      let highlighted = 0;
      packages?.forEach((pkg, i) => {
        const p = join(join(path, 'packages'), i);
        const o = object(pkg, p, issues);
        if (!o) return;
        checkKeys(o, ['name', 'price_label', 'price', 'period', 'features', 'highlighted', 'bullets'], p, issues);
        text(o.name, join(p, 'name'), issues, { max: 60, required: true });
        text(o.price_label, join(p, 'price_label'), issues, { max: 60, optional: true });
        amount(o.price, join(p, 'price'), issues);
        oneOf(o.period, PACKAGE_PERIODS, join(p, 'period'), issues);
        const features = array(o.features, join(p, 'features'), issues, 15);
        features?.forEach((f, j) => text(f, join(join(p, 'features'), j), issues, { max: 200, required: true }));
        bool(o.highlighted, join(p, 'highlighted'), issues);
        bool(o.bullets, join(p, 'bullets'), issues); // false: features print as plain lines (default: bullets)
        if (o.highlighted === true) highlighted += 1;
      });
      if (highlighted > 1) issues.semanticIssue(join(path, 'packages'), 'At most one package can be highlighted.');
      text(data.footnote, join(path, 'footnote'), issues, { max: 500, optional: true });
      return;
    }
    case 'PACKAGE': {
      // One package as display text (title = the block title): its price and working days are printed as written
      // and never summed into the proposal totals (the proposal's own pricing stays the proposal items).
      checkKeys(data, ['description', 'deliverables_heading', 'deliverables', 'price', 'working_days'], path, issues);
      text(data.description, join(path, 'description'), issues, { max: PACKAGE_LIMITS.description, optional: true, kind: 'inline' });
      text(data.deliverables_heading, join(path, 'deliverables_heading'), issues, { max: PACKAGE_LIMITS.deliverablesHeading, optional: true });
      const dp = join(path, 'deliverables');
      const deliverables = array(data.deliverables, dp, issues, PACKAGE_LIMITS.deliverables);
      minItems(deliverables, 1, dp, issues);
      deliverables?.forEach((item, i) => text(item, join(dp, i), issues, { max: PACKAGE_LIMITS.deliverable, required: true, kind: 'inline' }));
      text(data.price, join(path, 'price'), issues, { max: PACKAGE_LIMITS.price, required: true });
      text(data.working_days, join(path, 'working_days'), issues, { max: PACKAGE_LIMITS.workingDays, optional: true });
      return;
    }
    case 'MILESTONE_TABLE': {
      checkKeys(data, ['kind', 'rows'], path, issues);
      oneOf(data.kind, ['delivery', 'payment'], join(path, 'kind'), issues, true);
      const rows = array(data.rows, join(path, 'rows'), issues, 20);
      minItems(rows, 1, join(path, 'rows'), issues);
      if (data.kind === 'payment') {
        ctx.paymentTables.push(blockPath);
        let sumBasisPoints = 0;
        let allPercents = true;
        rows?.forEach((row, i) => {
          const p = join(join(path, 'rows'), i);
          const o = object(row, p, issues);
          if (!o) return (allPercents = false);
          checkKeys(o, ['label', 'percent', 'due'], p, issues);
          text(o.label, join(p, 'label'), issues, { max: 120, required: true });
          text(o.due, join(p, 'due'), issues, { max: 120, optional: true });
          const pct = o.percent;
          if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0 || pct > 100) {
            issues.error(join(p, 'percent'), 'Must be a percentage greater than 0 and at most 100.');
            allPercents = false;
            return;
          }
          const bp = Math.round(pct * 100);
          if (Math.abs(bp - pct * 100) > 1e-6) issues.error(join(p, 'percent'), 'At most 2 decimal places are allowed.');
          sumBasisPoints += bp;
        });
        if (rows && rows.length && allPercents && sumBasisPoints !== 10_000) {
          issues.semanticIssue(join(path, 'rows'), `Payment percentages must add up to 100 (currently ${sumBasisPoints / 100}).`);
        }
      } else if (data.kind === 'delivery') {
        rows?.forEach((row, i) => {
          const p = join(join(path, 'rows'), i);
          const o = object(row, p, issues);
          if (!o) return;
          checkKeys(o, ['phase', 'timeline', 'details'], p, issues);
          text(o.phase, join(p, 'phase'), issues, { max: 120, required: true });
          text(o.timeline, join(p, 'timeline'), issues, { max: 60, optional: true });
          text(o.details, join(p, 'details'), issues, { max: 600, optional: true });
        });
      }
      return;
    }
    case 'CALLOUT': {
      checkKeys(data, ['tone', 'text'], path, issues);
      oneOf(data.tone, CALLOUT_TONES, join(path, 'tone'), issues, true);
      text(data.text, join(path, 'text'), issues, { max: 1000, required: true, kind: 'inline', scope: 'render' });
      return;
    }
    case 'TERMS_LIST': {
      checkKeys(data, ['clauses', 'numbered', 'closing', 'format'], path, issues);
      oneOf(data.format, [STRUCTURED_TEXT_FORMAT], join(path, 'format'), issues);
      const structured = data.format === STRUCTURED_TEXT_FORMAT;
      const clauses = array(data.clauses, join(path, 'clauses'), issues, 40);
      minItems(clauses, 1, join(path, 'clauses'), issues);
      let total = 0;
      clauses?.forEach((clause, i) => {
        const p = join(join(path, 'clauses'), i);
        const o = object(clause, p, issues);
        if (!o) return;
        checkKeys(o, ['title', 'body'], p, issues);
        // Structured clauses may be untitled (the number then leads the body, as in a plain numbered list)
        text(o.title, join(p, 'title'), issues, structured ? { max: 150, optional: true, scope: 'render' } : { max: 150, required: true, scope: 'render' });
        text(o.body, join(p, 'body'), issues, { max: 3000, required: true, kind: structured ? 'structured_body' : 'rich', scope: 'render' });
        if (typeof o.body === 'string') total += o.body.length;
      });
      if (total > 40_000) issues.error(join(path, 'clauses'), 'Clause text can total at most 40000 characters.');
      bool(data.numbered, join(path, 'numbered'), issues, true);
      if (data.closing !== undefined) {
        const p = join(path, 'closing');
        const o = object(data.closing, p, issues);
        if (o) {
          checkKeys(o, ['heading', 'signatory_html', 'show_date', 'show_place'], p, issues);
          text(o.heading, join(p, 'heading'), issues, { max: 150, optional: true, scope: 'render' });
          text(o.signatory_html, join(p, 'signatory_html'), issues, {
            max: 2000,
            optional: true,
            kind: structured ? 'structured_body' : 'rich',
            scope: 'render',
          });
          bool(o.show_date, join(p, 'show_date'), issues);
          bool(o.show_place, join(p, 'show_place'), issues); // the cover's place above the date
        }
      }
      return;
    }
  }
}

function validateBlock(id: string, raw: unknown, issues: Issues, ctx: BlockContext) {
  const path = join('blocks', id);
  if (!BLOCK_ID_PATTERN.test(id)) {
    issues.error(path, 'Block ids must look like "b_name" (lowercase letters, digits and _, up to 40 after "b_").');
  }
  const block = object(raw, path, issues);
  if (!block) return;
  checkKeys(block, BLOCK_ENVELOPE_KEYS, path, issues);

  const type = block.type;
  if ((DEFERRED_BLOCK_TYPES as readonly unknown[]).includes(type)) {
    issues.error(join(path, 'type'), `${String(type)} blocks are not supported yet.`);
    return;
  }
  if (typeof type !== 'string' || !(TEMPLATE_BLOCK_TYPES as readonly string[]).includes(type)) {
    issues.error(join(path, 'type'), `Must be one of: ${TEMPLATE_BLOCK_TYPES.join(', ')}.`);
    return;
  }
  const blockType = type as TemplateBlockType;

  text(block.title, join(path, 'title'), issues, { max: 120, required: true });
  text(block.description, join(path, 'description'), issues, { max: 300, optional: true });
  if (block.layout !== undefined) {
    const layouts = BLOCK_LAYOUTS[blockType];
    if (!layouts.length) issues.error(join(path, 'layout'), `${blockType} blocks have no layout options.`);
    else oneOf(block.layout, layouts, join(path, 'layout'), issues);
  }
  bool(block.page_break_before, join(path, 'page_break_before'), issues);
  bool(block.locked, join(path, 'locked'), issues);
  // Display options: print the content without its title heading; a grey line under the heading
  bool(block.hide_title, join(path, 'hide_title'), issues);
  text(block.subtitle, join(path, 'subtitle'), issues, { max: 200, optional: true });
  // Heading style of the block title (absent: the template default, then the classic look)
  hexColor(block.title_color, join(path, 'title_color'), issues);
  bool(block.title_underline, join(path, 'title_underline'), issues);
  if (block.title_level !== undefined && !(TITLE_LEVELS as readonly unknown[]).includes(block.title_level)) {
    issues.error(join(path, 'title_level'), `Must be one of: ${TITLE_LEVELS.join(', ')}.`);
  }

  const data = object(block.data, join(path, 'data'), issues);
  if (data) validateBlockData(blockType, data, join(path, 'data'), issues, ctx, path);
}

/* ------------------------------------------ style, cover, pricing ----------------------------------------- */

function validateStyle(raw: unknown, issues: Issues) {
  const style = object(raw, 'style', issues);
  if (!style) return;
  checkKeys(style, ['template', 'colors', 'typography', 'branding', 'headings', 'document_design'], 'style', issues);
  oneOf(style.template, TEMPLATE_STYLES, 'style.template', issues);
  oneOf(style.document_design, TEMPLATE_DOCUMENT_DESIGNS, 'style.document_design', issues);
  if (style.headings !== undefined) {
    // Template-wide default heading style for block titles (a block's own title_color / title_underline win)
    const headings = object(style.headings, 'style.headings', issues);
    if (headings) {
      checkKeys(headings, ['color', 'underline'], 'style.headings', issues);
      hexColor(headings.color, 'style.headings.color', issues);
      bool(headings.underline, 'style.headings.underline', issues);
    }
  }
  if (style.colors !== undefined) {
    const colors = object(style.colors, 'style.colors', issues);
    if (colors) {
      checkKeys(colors, TEMPLATE_COLOR_KEYS, 'style.colors', issues);
      for (const key of TEMPLATE_COLOR_KEYS) {
        const v = colors[key];
        if (v !== undefined && (typeof v !== 'string' || !HEX_COLOR.test(v))) {
          issues.error(join('style.colors', key), 'Must be a colour like #1A2B3C.');
        }
      }
    }
  }
  if (style.typography !== undefined) {
    const typography = object(style.typography, 'style.typography', issues);
    if (typography) {
      checkKeys(typography, ['fontFamily'], 'style.typography', issues);
      oneOf(typography.fontFamily, TEMPLATE_FONT_FAMILIES, 'style.typography.fontFamily', issues);
    }
  }
  if (style.branding !== undefined) {
    const branding = object(style.branding, 'style.branding', issues);
    if (branding) {
      checkKeys(branding, ['logo', 'watermark'], 'style.branding', issues);
      for (const key of ['logo', 'watermark'] as const) {
        if (branding[key] === undefined) continue;
        const p = join('style.branding', key);
        const o = object(branding[key], p, issues);
        if (!o) continue;
        checkKeys(o, ['enabled'], p, issues);
        bool(o.enabled, join(p, 'enabled'), issues);
      }
    }
  }
}

const COVER_TEXT_FIELDS = ['subtitle', 'preparedByCompany', 'preparedByAddress', 'preparedByEmail', 'preparedByWebsite', 'place'] as const;

function validateCover(raw: unknown, issues: Issues) {
  const cover = object(raw, 'cover', issues);
  if (!cover) return;
  checkKeys(cover, [...COVER_TEXT_FIELDS, 'showSubtitle', 'design'], 'cover', issues);
  for (const key of COVER_TEXT_FIELDS) text(cover[key], join('cover', key), issues, { max: 200, optional: true });
  bool(cover.showSubtitle, 'cover.showSubtitle', issues);
  if (cover.design !== undefined) validateCoverDesign(cover.design, 'cover.design', issues);
}

export const COVER_DESIGN_KEYS = [
  'title',
  'title_color',
  'title_underline',
  'label_color',
  'label_underline',
  'prepared_for',
  'prepared_by',
  'date_format',
  'date_color',
] as const;

function coverLines(v: unknown, path: string, issues: Issues, min: number) {
  const lines = array(v, path, issues, MAX_COVER_LINES);
  minItems(lines, min, path, issues);
  lines?.forEach((line, i) => {
    const p = join(path, i);
    const o = object(line, p, issues);
    if (!o) return;
    checkKeys(o, ['text', 'size', 'color'], p, issues);
    text(o.text, join(p, 'text'), issues, { max: 200, required: true, kind: 'inline' });
    oneOf(o.size, COVER_LINE_SIZES, join(p, 'size'), issues);
    hexColor(o.color, join(p, 'color'), issues);
  });
}

/**
 * Template cover design (template-only cover renderer; the classic cover is used when absent): a title with
 * placeholders and line breaks, "Prepared For" / "Prepared By" lines with sizes and colours, and the date format.
 */
function validateCoverDesign(raw: unknown, path: string, issues: Issues) {
  const design = object(raw, path, issues);
  if (!design) return;
  checkKeys(design, COVER_DESIGN_KEYS, path, issues);
  text(design.title, join(path, 'title'), issues, { max: 300, required: true });
  hexColor(design.title_color, join(path, 'title_color'), issues);
  bool(design.title_underline, join(path, 'title_underline'), issues);
  hexColor(design.label_color, join(path, 'label_color'), issues);
  bool(design.label_underline, join(path, 'label_underline'), issues);
  coverLines(design.prepared_for, join(path, 'prepared_for'), issues, 1);
  coverLines(design.prepared_by, join(path, 'prepared_by'), issues, 1);
  oneOf(design.date_format, COVER_DATE_FORMATS, join(path, 'date_format'), issues);
  hexColor(design.date_color, join(path, 'date_color'), issues);
}

/**
 * The cover design of a proposal (builder_config.cover_page.design, already filled), at publish strictness:
 * what is saved can always be rendered. Paths start at "cover_page.design".
 */
export function validateProposalCoverDesign(design: unknown): TemplateContentValidation {
  const issues = new Issues();
  validateCoverDesign(design, 'cover_page.design', issues);
  const errors: IssueMap = { ...issues.structural };
  for (const [p, messages] of Object.entries(issues.semantic)) (errors[p] ??= []).push(...messages);
  return { errors, warnings: {}, valid: Object.keys(errors).length === 0 };
}

const PRICING_ITEM_FIELDS = ['service', 'description', 'qty', 'unit', 'rate', 'discount', 'tax'] as const;

function validatePricingDefaults(raw: unknown, issues: Issues) {
  const p = 'pricing_defaults';
  const pricing = object(raw, p, issues);
  if (!pricing) return;
  checkKeys(pricing, ['currency', 'items', 'discount', 'fill_selected_services', 'recurring', 'additional_charges'], p, issues);
  oneOf(pricing.currency, ['INR'], join(p, 'currency'), issues);
  bool(pricing.fill_selected_services, join(p, 'fill_selected_services'), issues);
  amount(pricing.discount, join(p, 'discount'), issues);

  let itemsShapeOk = true;
  if (pricing.items !== undefined) {
    const items = array(pricing.items, join(p, 'items'), issues, 50);
    items?.forEach((item, i) => {
      const ip = join(join(p, 'items'), i);
      const o = object(item, ip, issues);
      if (!o) return (itemsShapeOk = false);
      checkKeys(o, PRICING_ITEM_FIELDS, ip, issues);
      text(o.service, join(ip, 'service'), issues, { max: 255, required: true });
      text(o.description, join(ip, 'description'), issues, { max: 2000, optional: true });
      text(o.unit, join(ip, 'unit'), issues, { max: 30, optional: true });
      for (const key of ['qty', 'rate', 'discount', 'tax'] as const) {
        if (o[key] !== undefined && (typeof o[key] !== 'number' || !Number.isFinite(o[key] as number))) {
          issues.error(join(ip, key), 'Must be a number.');
          itemsShapeOk = false;
        }
      }
    });
    if (!items) itemsShapeOk = false;
  }

  // The proposal calculation stays authoritative: default rows must be accepted by it as they are.
  if (itemsShapeOk) {
    let subtotalPaise = 0;
    try {
      const lines = normalizeProposalItems(pricing.items ?? []);
      subtotalPaise = lines.reduce((sum, line) => sum + Math.round(line.cost * 100), 0);
    } catch (e) {
      issues.semanticIssue(join(p, 'items'), e instanceof BadRequestException ? String(e.message) : 'Invalid pricing items.');
      subtotalPaise = Number.NaN;
    }
    const discount = pricing.discount;
    if (typeof discount === 'number' && Number.isFinite(subtotalPaise) && Math.round(discount * 100) > subtotalPaise) {
      issues.semanticIssue(join(p, 'discount'), `The discount cannot be greater than the default items' subtotal (${subtotalPaise / 100}).`);
    }
  }

  if (pricing.recurring !== undefined) {
    const list = array(pricing.recurring, join(p, 'recurring'), issues, 20);
    list?.forEach((row, i) => {
      const rp = join(join(p, 'recurring'), i);
      const o = object(row, rp, issues);
      if (!o) return;
      checkKeys(o, ['label', 'amount', 'period', 'note'], rp, issues);
      text(o.label, join(rp, 'label'), issues, { max: 120, required: true });
      amount(o.amount, join(rp, 'amount'), issues, true);
      oneOf(o.period, RECURRING_PERIODS, join(rp, 'period'), issues, true);
      text(o.note, join(rp, 'note'), issues, { max: 300, optional: true });
    });
  }

  if (pricing.additional_charges !== undefined) {
    const list = array(pricing.additional_charges, join(p, 'additional_charges'), issues, 20);
    list?.forEach((row, i) => {
      const ap = join(join(p, 'additional_charges'), i);
      const o = object(row, ap, issues);
      if (!o) return;
      checkKeys(o, ['label', 'description', 'amount_label'], ap, issues);
      text(o.label, join(ap, 'label'), issues, { max: 120, required: true });
      text(o.description, join(ap, 'description'), issues, { max: 500, optional: true });
      text(o.amount_label, join(ap, 'amount_label'), issues, { max: 120, optional: true });
    });
  }
}

/* ------------------------------------------------ variables ----------------------------------------------- */

/** Validates content.variables; returns the keys that can be used as placeholders (well-formed and unique). */
function validateVariables(raw: unknown, issues: Issues): Set<string> {
  const keys = new Set<string>();
  const p = 'variables';
  const list = array(raw, p, issues, MAX_TEMPLATE_VARIABLES);
  if (!list) return keys;
  const seen = new Set<string>();
  list.forEach((entry, i) => {
    const vp = join(p, i);
    const o = object(entry, vp, issues);
    if (!o) return;
    checkKeys(o, ['key', 'label', 'value'], vp, issues);
    const key = o.key;
    let keyOk = false;
    if (typeof key !== 'string') issues.error(join(vp, 'key'), 'Required.');
    else if (!TEMPLATE_VARIABLE_KEY_PATTERN.test(key)) {
      issues.error(join(vp, 'key'), 'Use 2–40 lower-case letters, digits or underscores, starting with a letter.');
    } else if (BUILT_IN_PLACEHOLDERS.includes(key)) issues.error(join(vp, 'key'), `{{${key}}} is a built-in placeholder.`);
    else if (seen.has(key)) issues.error(join(vp, 'key'), `{{${key}}} is declared twice.`);
    else keyOk = true;
    if (typeof key === 'string') seen.add(key);
    if (o.label === undefined || typeof o.label !== 'string') issues.error(join(vp, 'label'), 'Required.');
    else {
      if (o.label.length > TEMPLATE_VARIABLE_LABEL_MAX) issues.error(join(vp, 'label'), `At most ${TEMPLATE_VARIABLE_LABEL_MAX} characters are allowed.`);
      if (!o.label.trim()) issues.semanticIssue(join(vp, 'label'), 'Required.');
    }
    if (o.value === undefined || typeof o.value !== 'string') issues.error(join(vp, 'value'), 'Required.');
    else {
      if (o.value.length > TEMPLATE_VARIABLE_VALUE_MAX) issues.error(join(vp, 'value'), `At most ${TEMPLATE_VARIABLE_VALUE_MAX} characters are allowed.`);
      if (VARIABLE_VALUE_FORBIDDEN.test(o.value)) issues.error(join(vp, 'value'), 'One line of text without < > { or }.');
      if (!o.value.trim()) issues.semanticIssue(join(vp, 'value'), 'Required.');
    }
    if (keyOk) keys.add(key as string);
  });
  return keys;
}

/** The well-formed variables of `content` as key -> value (later duplicates and invalid entries ignored). */
export function templateVariableValues(content: unknown): Record<string, string> {
  const values: Record<string, string> = {};
  if (!isPlainObject(content) || !Array.isArray(content.variables)) return values;
  for (const entry of content.variables) {
    if (!isPlainObject(entry)) continue;
    const { key, value } = entry;
    if (typeof key !== 'string' || !TEMPLATE_VARIABLE_KEY_PATTERN.test(key) || BUILT_IN_PLACEHOLDERS.includes(key)) continue;
    if (typeof value !== 'string' || VARIABLE_VALUE_FORBIDDEN.test(value) || key in values) continue;
    values[key] = value;
  }
  return values;
}

const VARIABLE_PLACEHOLDER = /\{\{([a-z][a-z0-9_]*)\}\}/g;

/**
 * A copy of the content with every declared {{variable}} replaced by its value and without `variables`:
 * what proposals and the preview are made from. Built-in placeholders are kept for the fill step. Content without
 * variables is returned as an equal copy minus nothing (no key is added or changed).
 */
export function resolveTemplateVariables<T>(content: T): T {
  if (!isPlainObject(content)) return content;
  const values = templateVariableValues(content);
  const fill = (v: unknown): unknown => {
    if (typeof v === 'string') return v.replace(VARIABLE_PLACEHOLDER, (match, name: string) => (Object.prototype.hasOwnProperty.call(values, name) ? values[name] : match));
    if (Array.isArray(v)) return v.map(fill);
    if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]));
    return v;
  };
  const { variables: _variables, ...rest } = content as Record<string, unknown>;
  return fill(rest) as T;
}

/* ------------------------------------------------ document ------------------------------------------------ */

export function templateContentBytes(content: unknown): number {
  return Buffer.byteLength(JSON.stringify(content ?? null), 'utf8');
}

/**
 * Validates a template content document.
 * - draft:   structural issues are errors; semantic issues are returned as warnings.
 * - publish: both are errors.
 */
export function validateTemplateContent(content: unknown, mode: ValidationMode): TemplateContentValidation {
  const issues = new Issues();

  if (!isPlainObject(content)) {
    issues.error('$', 'Template content must be an object.');
  } else if (templateContentBytes(content) > MAX_TEMPLATE_CONTENT_BYTES) {
    issues.error('$', `Template content is too large (at most ${MAX_TEMPLATE_CONTENT_BYTES / 1024} KB).`);
  } else {
    checkKeys(content, ['style', 'cover', 'sections', 'blocks', 'pricing_defaults', 'variables'], '', issues);
    if (content.variables !== undefined) issues.variables = validateVariables(content.variables, issues);
    if (content.style !== undefined) validateStyle(content.style, issues);
    if (content.cover !== undefined) validateCover(content.cover, issues);
    if (content.pricing_defaults !== undefined) validatePricingDefaults(content.pricing_defaults, issues);

    const ctx: BlockContext = { paymentTables: [], pricingTables: [] };
    const blocks = object(content.blocks, 'blocks', issues);
    const blockIds = blocks ? Object.keys(blocks) : [];
    if (blocks) {
      if (blockIds.length > MAX_TEMPLATE_BLOCKS) issues.error('blocks', `At most ${MAX_TEMPLATE_BLOCKS} blocks are allowed.`);
      for (const id of blockIds) validateBlock(id, blocks[id], issues, ctx);
    }

    const sections = array(content.sections, 'sections', issues, MAX_TEMPLATE_BLOCKS + TEMPLATE_BUILT_IN_SECTIONS.length);
    if (sections) {
      const seen = new Set<string>();
      sections.forEach((id, i) => {
        const p = join('sections', i);
        if (typeof id !== 'string') return issues.error(p, 'Must be a section id.');
        if (seen.has(id)) issues.error(p, `"${id}" is listed twice.`);
        seen.add(id);
        const builtIn = (TEMPLATE_BUILT_IN_SECTIONS as readonly string[]).includes(id);
        if (!builtIn && !blockIds.includes(id)) issues.error(p, `"${id}" is not a block of this template.`);
      });
      if (!sections.some((id) => typeof id === 'string' && blockIds.includes(id))) {
        issues.semanticIssue('sections', 'Enable at least one content block.');
      }
    }

    // Counted over all blocks, enabled or not: a disabled block can be re-enabled in a proposal later.
    if (ctx.paymentTables.length > 1) issues.semanticIssue('blocks', 'Only one payment schedule block is allowed.');
    if (ctx.pricingTables.length > 1) issues.semanticIssue('blocks', 'Only one pricing table block is allowed.');

    // With the variables filled in, every field must still be within its limits (what proposals are made from)
    if (content.variables !== undefined && !Object.keys(issues.structural).length) {
      const resolved = validateTemplateContent(resolveTemplateVariables(content), 'draft');
      for (const [path, messages] of Object.entries(resolved.errors)) {
        for (const m of messages) issues.error(path, `With the document variables filled in: ${m}`);
      }
    }
  }

  if (mode === 'publish') {
    const errors: IssueMap = { ...issues.structural };
    for (const [path, messages] of Object.entries(issues.semantic)) (errors[path] ??= []).push(...messages);
    return { errors, warnings: {}, valid: Object.keys(errors).length === 0 };
  }
  return { errors: issues.structural, warnings: issues.semantic, valid: Object.keys(issues.structural).length === 0 };
}

/** Throws 400 with the JSON-path keyed errors when the content is not valid for the mode. */
export function assertValidTemplateContent(content: unknown, mode: ValidationMode): TemplateContentValidation {
  const result = validateTemplateContent(content, mode);
  if (!result.valid) {
    throw new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      message: mode === 'publish' ? 'The template cannot be published until these problems are fixed.' : 'Template content is invalid.',
      errors: result.errors,
    });
  }
  return result;
}

/** A new, empty template draft: valid to save, with warnings until blocks are added. */
export const blankTemplateContent = () => ({ sections: ['cover'], blocks: {} as Record<string, unknown> });

/* ------------------------------------------------- hashing ------------------------------------------------ */

/** JSON with object keys sorted at every level (array order kept): equal documents give equal strings. */
export function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (isPlainObject(v)) {
      return Object.keys(v)
        .sort()
        .reduce<Record<string, unknown>>((acc, key) => {
          if (v[key] !== undefined) acc[key] = sort(v[key]);
          return acc;
        }, {});
    }
    return v;
  };
  return JSON.stringify(sort(value));
}

export function templateContentSha256(content: unknown): string {
  return createHash('sha256').update(canonicalJson(content), 'utf8').digest('hex');
}
