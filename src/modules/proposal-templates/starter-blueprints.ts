/* ------------------------------------------------------------------------------------------------------------
 * Built-in starter blueprints (Proposal Template Management, Phase 3).
 *
 * A blueprint is template content (schema version 1, see template-content.ts): data an admin can start a new
 * template from. Blueprints are NOT stored in the database and NOT created at startup: the admin UI reads them
 * (GET /proposal-templates/starters) and sends the content it chooses to POST /proposal-templates.
 *
 * "Standard Website" expresses today's website proposal as typed blocks:
 * - the Builder defaults (frontend defaultBuilderConfig.ts): cover page fields, cover letter, deliverables and
 *   the 50 / 30 / 20 payment terms;
 * - the PDF's fallbacks for empty sections (generate_proposal_pdf.py draw_project_overview / draw_scope_of_work);
 * - the three hardcoded policy pages (draw_additional_charges, draw_maintenance_cost, draw_terms_conditions),
 *   word for word.
 * Pricing rows are not part of the blueprint: like today, a proposal gets one row per selected service
 * (fill_selected_services) and its totals are calculated by the proposal rules.
 * ------------------------------------------------------------------------------------------------------------ */

import { DOCUMENT_STARTERS } from './document-starters';

export interface StarterBlueprint {
  key: string;
  name: string;
  description: string;
  content: Record<string, unknown>;
  /**
   * Suggested template metadata, pre-filled (and editable) when an administrator creates a template from the
   * starter: the template's service key and the CRM services it is mapped to (so it is suggested when those
   * services are selected for a new proposal). Nothing is created automatically.
   */
  service_key?: string;
  crm_services?: string[];
}

export const STANDARD_WEBSITE_STARTER_KEY = 'standard-website';

/** The legacy cover letter (defaultBuilderConfig.cover_letter / draw_cover_letter fallback), unchanged. */
const COVER_LETTER_HTML =
  '<p>Dear Sir/Madam,</p>' +
  '<p>Thank you for considering Grehasoft for your website development needs. As discussed, we have reviewed your requirements and are pleased to submit this proposal for your consideration.</p>' +
  '<p>At Grehasoft, we understand the challenges of finding the right technology partner for branding, website development, digital marketing, and software solutions. Our top priority is client satisfaction, and we are committed to delivering high-quality, scalable, and future-ready solutions using the latest technologies and industry best practices.</p>' +
  '<p>Throughout the project, our experienced team will work closely with you to ensure that every requirement is understood and implemented with precision. We are also committed to providing dedicated support during our working hours, ensuring that your queries and concerns are addressed promptly and professionally.</p>' +
  '<p>Thank you for considering Grehasoft as your technology partner. We look forward to the opportunity to collaborate with you and build a successful long-term business relationship.</p>' +
  '<p>Best Regards,</p>' +
  '<p>Raji T. Skariah<br/>Grehasoft<br/>+91 89215 40 183 | +91 98950 72 145<br/>info@grehasoft.com | grehasoft@gmail.com</p>';

/** The legacy terms and conditions page (draw_terms_conditions), unchanged; numbers come from `numbered: true`. */
const TERMS_CLAUSES: { title: string; body: string }[] = [
  {
    title: 'Payment Terms',
    // The legacy page prints the payment terms here; {{payment_schedule}} prints the same lines from b_payment
    body: 'The payment for the project is scheduled as follows:<br/>{{payment_schedule}}',
  },
  {
    title: 'Project Scope & Costs',
    body:
      '• The costs outlined in this proposal are based on the requirements discussed. Any changes, additions, or modifications to the scope of work after the commencement of the project will be treated as extra work and charged separately.<br/>' +
      '• In case of scope changes, a revised quote will be provided for approval before implementation.',
  },
  {
    title: 'Scope Limitation',
    body: '• Information Website only.<br/>• No custom systems.<br/>• Additional features will be quoted separately.',
  },
  {
    title: 'Design & Banner Images Policy',
    body:
      '• Royalty-free images will be utilized for website design.<br/>' +
      '• AI-generated images may be used to enhance the website aesthetics.<br/>' +
      '• Homepage banner revisions are limited to the revision cycle.<br/>' +
      '• Section image revisions will be handled as part of the overall design revisions.',
  },
  {
    title: 'Client Provided Images',
    body:
      '• The client must provide high-quality images and assets.<br/>' +
      '• Grehasoft is not responsible for the poor rendering of low-resolution or poor-quality client-provided images.<br/>' +
      '• Any necessary edits or replacements of client-provided images must be supplied by the client.',
  },
  {
    title: 'Design',
    body:
      '• One initial design concept will be presented to the client.<br/>' +
      '• Up to two free revisions are included in the project cost.<br/>' +
      '• Additional revisions beyond the two free rounds are chargeable.',
  },
  {
    title: 'Client Responsibilities',
    body:
      '• The client must provide all content, text, logos, branding assets, images, and other materials in a timely manner.<br/>' +
      '• Delays in providing materials or feedback will result in corresponding delays in the project timeline.<br/>' +
      '• The client must verify and approve milestones promptly to ensure progress.',
  },
  {
    title: 'E-Commerce Website Requirements',
    body:
      '• Client provides the product list, description, pricing, and images.<br/>' +
      '• For e-commerce websites, initial upload includes a maximum of 50 products. Extra products will be charged at ₹75 per product.',
  },
  {
    title: 'Third-Party Integrations',
    body:
      '• Third-party integrations such as CRM integrations and marketing tools will be configured as per requirements.<br/>' +
      '• All third-party subscription costs (e.g., APIs, CRM licenses, premium tools) are to be borne directly by the client.<br/>' +
      '• SSL integration is included. Premium SSL certificates must be purchased separately by the client.',
  },
  {
    title: 'Multimedia & Content Embeds',
    body:
      '• Multimedia content like videos should be uploaded by the client to third-party platforms (e.g., YouTube).<br/>' +
      '• Grehasoft will embed these videos on the website using YouTube URLs provided by the client.',
  },
  {
    title: 'Legal & Copyright Compliance',
    body:
      '• The client is responsible for obtaining necessary licenses and permissions for all content, text, images, and logos supplied to Grehasoft.<br/>' +
      '• Grehasoft is not liable for any copyright infringement or legal issues arising from client-provided materials.<br/>' +
      '• The website will include standard copyright notice and disclaimer unless otherwise specified.',
  },
  {
    title: 'Project Timeline & Communication',
    body:
      '• The project timeline is dependent on prompt communication and feedback from the client.<br/>' +
      '• Approvals for designs or milestones must be provided within 3 business days. Delays in communication will extend the project timeline.',
  },
  {
    title: 'Portfolio Rights',
    body:
      '• Grehasoft reserves the right to showcase the completed website, design, and case study in its portfolio, website, marketing materials, and social media channels unless otherwise agreed in writing.',
  },
  {
    title: 'Proposal Validity',
    body: '• This proposal remains valid for three (3) months from submission.',
  },
  {
    title: 'Support & Availability',
    body: '• Support channels: Phone, WhatsApp, Botim, Email, Messenger.<br/>• Support Hours: 9:00 AM – 6:00 PM IST.<br/>• Working Days only.',
  },
];

const STANDARD_WEBSITE_CONTENT = {
  style: { template: 'corporate' },
  cover: {
    subtitle: 'Business Proposal',
    showSubtitle: true,
    preparedByCompany: 'Grehasoft Smart IT Solutions',
    preparedByAddress: 'Kochi, Kerala',
    preparedByEmail: 'info@grehasoft.com',
    preparedByWebsite: 'www.grehasoft.com',
    place: 'Kochi',
  },
  // The legacy default section order; b_payment is kept but disabled (its percentages print inside the terms,
  // as today: the legacy PDF has no separate payment page)
  sections: [
    'cover',
    'b_cover_letter',
    'b_project_overview',
    'b_scope_of_work',
    'b_website_structure',
    'b_deliverables',
    'b_pricing',
    'b_additional_charges',
    'b_maintenance',
    'b_maintenance_note',
    'b_terms',
  ],
  blocks: {
    // The legacy cover letter page has no heading
    b_cover_letter: { type: 'RICH_TEXT', title: 'Cover Letter', hide_title: true, data: { html: COVER_LETTER_HTML } },
    b_project_overview: {
      type: 'RICH_TEXT',
      title: 'Project Overview',
      data: { html: '<p>Provide a brief outline of the project objectives and scope here.</p>' },
    },
    b_scope_of_work: {
      type: 'RICH_TEXT',
      title: 'Scope of Work',
      data: { html: '<p>Outline the features, architecture, and constraints of the work to be completed here.</p>' },
    },
    // No default content exists today (the legacy page prints only its heading): left for the admin to write
    b_website_structure: { type: 'RICH_TEXT', title: 'Proposed Website Structure & Pages', data: { html: '' } },
    b_deliverables: {
      type: 'MILESTONE_TABLE',
      title: 'Project Deliverables & Milestones',
      layout: 'table',
      data: {
        kind: 'delivery',
        rows: [
          { phase: 'Phase 1: Wireframes', timeline: 'Week 1', details: 'Initial layout mockups, user flow, and design review.' },
          { phase: 'Phase 2: Core Development', timeline: 'Week 2-3', details: 'Frontend UI elements, backend database, and REST APIs.' },
          { phase: 'Phase 3: UAT & Launch', timeline: 'Week 4', details: 'Unit testing, client acceptance testing, server deployment.' },
        ],
      },
    },
    b_pricing: {
      type: 'PRICING_TABLE',
      title: 'Financial Investment',
      data: { show_line_detail: true, show_tax_column: false },
    },
    b_payment: {
      type: 'MILESTONE_TABLE',
      title: 'Payment Terms & Schedule',
      layout: 'table',
      data: {
        kind: 'payment',
        rows: [
          { label: 'Advance', percent: 50, due: 'payable immediately to kick off the development.' },
          { label: 'Development Milestone', percent: 30, due: 'payable upon completion of core modules.' },
          { label: 'Final Deployment', percent: 20, due: 'payable prior to launching the production workspace.' },
        ],
      },
    },
    // Display only, never added to the proposal total
    b_additional_charges: {
      type: 'PACKAGE_CARDS',
      title: 'Additional Charges',
      layout: 'table',
      locked: true,
      data: {
        packages: [
          {
            name: '1. Domain & Hosting',
            price_label: 'Starts from ₹5,000 per year.',
            features: [
              'The client may independently purchase the domain name and provide the login credentials for deployment.',
              'Alternatively, Grehasoft can register the domain on behalf of the client.',
              "Website hosting will be provided through Grehasoft's reseller hosting infrastructure.",
              'The website will be securely deployed, maintained and hosted.',
            ],
          },
          {
            name: '2. SSL Certificate',
            price_label: '-',
            bullets: false, // the legacy SSL description is two plain lines
            features: [
              'If a free SSL certificate is used, no additional charge applies.',
              'If the client requires a premium SSL certificate, it must be purchased separately by the client.',
            ],
          },
        ],
      },
    },
    b_maintenance: {
      type: 'RICH_TEXT',
      title: '3. Maintenance Cost',
      subtitle: '(* If required by the client only)', // grey, under the heading, as on the legacy page
      locked: true,
      data: {
        html:
          '<p>Maintenance services include:<br/>• Security Updates<br/>• Plugin Updates<br/>• Theme Updates<br/>• Content Updates<br/>• Backup & Disaster Recovery<br/>• User Management</p>' +
          '<p><b>Pricing</b><br/>• Yearly Advance: ₹25,000<br/>• Quarterly Advance: ₹7,000<br/>• Monthly: ₹3,000</p>',
      },
    },
    b_maintenance_note: {
      type: 'CALLOUT',
      title: 'Maintenance Note',
      hide_title: true, // the legacy note has no heading
      page_break_before: false,
      locked: true,
      data: {
        tone: 'note',
        text:
          'If the client does not opt for any maintenance plan, future maintenance requests will be charged based on functionality or development time at ₹500/hour.',
      },
    },
    b_terms: {
      type: 'TERMS_LIST',
      title: 'TERMS AND CONDITIONS',
      locked: true,
      data: {
        numbered: true,
        clauses: TERMS_CLAUSES,
        closing: {
          heading: 'WISHING YOU A GREAT DAY!!',
          signatory_html: '<b>RAJI T. SKARIAH</b><br/>+91 89215 40 183 | +91 98950 72 145<br/>info@grehasoft.com | grehasoft@gmail.com',
          show_date: true,
        },
      },
    },
  },
  pricing_defaults: { currency: 'INR', items: [], discount: 0, fill_selected_services: true },
};

const STARTERS: readonly StarterBlueprint[] = [
  {
    key: STANDARD_WEBSITE_STARTER_KEY,
    name: 'Standard Website',
    description:
      "Today's website proposal as blocks: cover letter, overview, scope, structure, deliverables, pricing, additional charges, maintenance and terms.",
    content: STANDARD_WEBSITE_CONTENT,
  },
  // Recreated from five hand-made proposal PDFs, word for word (document-starters.ts)
  ...DOCUMENT_STARTERS,
];

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** Every starter blueprint (fresh copies: callers may change them). */
export function listStarterBlueprints(): StarterBlueprint[] {
  return STARTERS.map(clone);
}

/** One starter blueprint by key (a fresh copy), or undefined. */
export function getStarterBlueprint(key: string): StarterBlueprint | undefined {
  const starter = STARTERS.find((s) => s.key === key);
  return starter ? clone(starter) : undefined;
}
