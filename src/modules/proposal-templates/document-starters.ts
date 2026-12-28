/* ------------------------------------------------------------------------------------------------------------
 * Starter blueprints recreated from five hand-made Grehasoft proposal PDFs (Aura Uniforms, KSFE, S & G Massage
 * Clinics, Falcon Bottled Water, Meral Exports). Registered in starter-blueprints.ts (STARTERS).
 *
 * - The wording is transcribed EXACTLY from the PDFs, including their mistakes and inconsistencies (e.g. Aura's
 *   S & G / Canada references, "Embroidary", "PAHSE"; S & G's ₹12,000 vs ₹10,000; KSFE's Kakkaanad / Ernakulam).
 *   Do not "correct" it here: a starter is the original document as an editable template.
 * - The client's name on the cover is {{client_company}} (filled from the CRM). Every other client-specific
 *   reference in the text (short names, places, offices, products, websites, dates) is a document variable
 *   ({{key}}, content.variables) whose value is the original wording, so the documents read exactly as before and
 *   an administrator changes a reference in one place (or edits the text directly). Meral has none.
 * - Amounts are display text (rate cards, examples, packages, summaries in TABLE / RICH_TEXT blocks) and are never
 *   summed. Only Aura has proposal pricing (PRICING_TABLE over its default rows, ₹37,750); the other proposals'
 *   amount is entered by the salesperson (fill_selected_services).
 * - Layout: cover, cover letter, then one continuous flow (page_break_before: false after the first content
 *   block), as in the PDFs.
 * - Characters the PDF font cannot draw: "📜" before S & G's "TERMS & CONDITIONS" (a decorative icon) is left out;
 *   Falcon's "↑" arrows are kept (drawn with the Symbol font).
 * ------------------------------------------------------------------------------------------------------------ */

import type { StarterBlueprint } from './starter-blueprints';

const p = (s: string) => `<p>${s}</p>`;
const ul = (items: string[]) => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
const ol = (items: string[]) => `<ol>${items.map((i) => `<li>${i}</li>`).join('')}</ol>`;
const b = (s: string) => `<b>${s}</b>`;
const i = (s: string) => `<i>${s}</i>`;

type Extra = Record<string, unknown>;

/** A structured rich-text block (continuous flow unless page_break_before is given). */
const rich = (title: string, html: string, extra: Extra = {}, data: Extra = {}) => ({
  type: 'RICH_TEXT',
  title,
  page_break_before: false,
  ...extra,
  data: { html, format: 'structured', ...data },
});

const table = (title: string, data: Extra, extra: Extra = {}) => ({
  type: 'TABLE',
  title,
  page_break_before: false,
  ...extra,
  data,
});

const row = (...cells: string[]) => ({ cells });

/** A document variable: {{key}} in the text, `value` (the original wording) filled in when a proposal is created. */
const variable = (key: string, label: string, value: string) => ({ key, label, value });

const coverLetter = (html: string) => rich('Cover Letter', html, { page_break_before: true, hide_title: true });

const STYLE = { template: 'corporate', typography: { fontFamily: 'Poppins' } };
const NO_PRICING_DEFAULTS = { currency: 'INR', items: [], discount: 0, fill_selected_services: true };

const GREHASOFT_LINES = (color: string, size = 'medium') => [
  { text: b('GREHASOFT,'), size, color },
  { text: b('VISMAYA BUILDING, INFOPARK PAHSE 1,'), size, color },
  { text: b('KAKKANADU, KOCHI, KERALA.'), size, color },
];

/* ================================================== Aura ================================================== */

const AURA_BLUE = '#0450F4';
const AURA_SUBHEADING = '#006CC0';
const auraHeading = { title_level: 3, title_color: AURA_SUBHEADING, title_underline: true };

const AURA_CONTENT = {
  style: STYLE,
  variables: [
    variable('client_short_name', 'Client name (body text)', 'Aura Uniforms'),
    variable('client_location', 'Client location (Contact Us page)', 'Sharjah'),
    variable('overview_client_name', 'Client name in the Project Overview (as in the original document)', 'S & G Therapeutic Mobile Massage'),
    variable('overview_client_region', 'Client region in the Project Overview (as in the original document)', 'Canada'),
  ],
  cover: {
    place: 'Kochi',
    design: {
      title: 'Website Development Proposal',
      title_color: '#040448',
      title_underline: false,
      label_color: '#040448',
      label_underline: false,
      prepared_for: [{ text: b('{{client_company}}'), size: 'large', color: '#18B428' }],
      prepared_by: [
        ...GREHASOFT_LINES(AURA_BLUE),
        { text: `${b('Website:')} www.grehasoft.com`, size: 'medium', color: AURA_BLUE },
        { text: `${b('Email:')} grehasoft@gmail.com, info@grehasoft.com`, size: 'medium', color: AURA_BLUE },
      ],
      date_format: 'DD-MM-YYYY',
      date_color: AURA_BLUE,
    },
  },
  sections: [
    'cover',
    'b_cover_letter',
    'b_project_overview',
    'b_scope_of_work',
    'b_estimated_cost',
    'b_additional_charges',
    'b_estimated_timeline',
    'b_maintenance_cost',
    'b_terms',
  ],
  blocks: {
    b_cover_letter: coverLetter(
      p('Dear Sir,') +
        p(
          'Thank you for considering GrehaSoft for your website development needs. As discussed, we have reviewed the reference website and are pleased to submit a proposal for your consideration:',
        ) +
        p(
          'At GrehaSoft, we understand the challenges of finding the right partner for branding, website development, and software solutions. Our top priority is client satisfaction, and we assure you that our team will deliver the best solutions using the latest technologies.',
        ) +
        p('We also commit to providing dedicated support during our office hours, ensuring that all your queries are addressed promptly.') +
        p('Thank you for considering us as your partner. We look forward to the opportunity to collaborate with you.') +
        p('Best regards,') +
        p(`${b('Raji T. Skariah')}<br/>Grehasoft<br/>+91 89215 40 183|+91 98950 72 145<br/>info@grehasoft.com | grehasoft@gmail.com`),
    ),
    b_project_overview: rich(
      'Project Overview:',
      p(
        "To develop a user-friendly, professional, and SEO-optimized website that enhances the client's online presence, improves visibility, and facilitates efficient product and order management.",
      ) +
        p(
          `We propose to design and develop a ${b('modern, professional, and high-converting WordPress website')} for ${i('{{overview_client_name}}')}, focused on:`,
        ) +
        ul([
          `Generating ${b('booking enquiries')}`,
          `Building ${b('trust and credibility')}`,
          'Showcasing services clearly',
          `Supporting ${b('insurance-based clients ({{overview_client_region}})')}`,
        ]),
      { page_break_before: true, title_level: 1, title_color: AURA_BLUE, title_underline: true },
    ),
    b_scope_of_work: rich(
      'Scope of Work',
      '<h3>Website Features</h3>' +
        ol([
          `${b('Device Independence:')}Fully Responsive design to ensure seamless performance on desktops, tablets, and mobile devices.`,
          `${b('SEO friendliness:')} Incorporate SEO-friendly URLs, images, and design for improved search engine rankings.`,
          `${b('Social Media Integration:')} Links and social sharing buttons for easy promotion of products on social media platforms`,
        ]) +
        '<h3>1. Proposed Website Structure & Pages</h3>' +
        p(b('1. Home')) +
        ul([
          'Introduction to {{client_short_name}}',
          'Highlight key products and services',
          'Corporate, safety, medical, hotel and other uniforms',
          'T-shirt printing & embroidery highlights',
          'Industries served',
          'Why Choose Us',
          'Featured products',
          'WhatsApp & Email enquiry CTA',
        ]) +
        p(b('2. About Us')) +
        ul(['Company introduction', 'Our experience and expertise', 'Quality & customization', 'Mission and vision', 'Why choose {{client_short_name}}']) +
        p(b('3. Products')) +
        p('Main product category page with links to individual product pages:') +
        ol([
          'Safety Uniforms (Safety jackets, coverall, safety shoes, Helmet)',
          'Corporate Uniforms (Corporate/Executive Uniforms, Executive Shoes)',
          'Medical Uniforms (Scrub suit / Nurse Uniform, Doctor Coat, Reception Uniform)',
          'Hotel/Hospitality Uniforms (Housekeeping, Front office, Chef Coat, Restaurant Uniform, Cafeteria Uniform)',
          'Salon/Spa Uniforms',
          'Security Uniforms',
          'Uniform Materials – all types',
          'School/nursery/university uniforms',
          'Summer camp / Winter kits',
        ]) +
        p('Each product page will include:') +
        ul(['Product overview', 'Features / options', 'Customization details', b('WhatsApp Enquiry'), b('Email Enquiry')]) +
        p(b('4. Services')) +
        p('Main Services page with links to individual services pages with WhatsApp and Email Enquiry:') +
        ul(['T-Shirt Printing', 'Embroidery', 'Custom Uniforms', 'Promotional and Branding Solutions']) +
        p(b('6. Industries We Serve')) +
        ul([
          'Corporate & Offices',
          'Construction & Industrial',
          'Healthcare',
          'Hotels & Hospitality',
          'Restaurants',
          'Salons & Spas',
          'Security Companies',
          'Schools & Institutions',
          'Sports & Events',
        ]) +
        p(b('7. Contact Us')) +
        ul(['Company contact details', '{{client_location}} location', 'Email', 'WhatsApp', 'Google Map', 'Enquiry form', b('Send Enquiry / WhatsApp Us')]) +
        p(b('8. Privacy Policy')) +
        ul(['Website privacy information', 'Enquiry form data usage', 'Contact information handling']),
      { title_level: 1, title_color: AURA_BLUE, title_underline: true },
      { heading_color: AURA_SUBHEADING, heading_underline: true },
    ),
    b_estimated_cost: {
      type: 'PRICING_TABLE',
      title: '2. Estimated Cost',
      page_break_before: false,
      ...auraHeading,
      data: {
        show_line_detail: false,
        show_tax_column: false,
        labels: {
          service: 'Service',
          description: 'Description',
          cost: 'Cost (INR)',
          subtotal: 'Total Estimated Cost',
          grand_total: 'Grand Total',
        },
        hide_zero_discount: true,
        currency: '₹',
        amount_format: 'plain',
        table_style: 'document',
        span_empty_description: true,
      },
    },
    b_additional_charges: table(
      'Additional Charges',
      {
        columns: [
          { label: 'Item', width: 20 },
          { label: 'Description', width: 22 },
          { label: 'Cost (INR)', width: 58 },
        ],
        rows: [
          row(
            b('Domain & Hosting'),
            'Purchase and setup of domain and hosting',
            ul([
              'The client may choose to independently purchase the domain name and share the relevant login credentials with us for website configuration and deployment.',
              'Alternatively, Grehasoft can facilitate the domain registration on the client’s behalf. The hosting/server space will be provided through our reseller hosting infrastructure, where the website will be securely hosted, maintained, and managed.',
              'The combined estimated cost for domain registration and hosting services starts at ₹5,000 per year. The pricing may vary slightly based on your specific website requirements.',
            ]),
          ),
          row(
            b('SSL Certificate'),
            'Secure Sockets Layer (SSL) installation for security',
            'If integrating a free SSL certificate, no additional cost is required. However, if the client prefers a paid SSL certificate for enhanced security, they will need to purchase it at their own expense.',
          ),
        ],
        header_style: 'bold',
        border: 'pink',
      },
      auraHeading,
    ),
    b_estimated_timeline: rich(
      '3. Estimated Timeline',
      ul([
        b('Website Design & Development: 2 - 3 weeks'),
        b('Testing & Final Review: 1 week'),
        b('Deployment & Launch: Upon final approval'),
      ]),
      auraHeading,
    ),
    b_maintenance_cost: rich(
      '4. Maintenance Cost:',
      p(
        'Maintenance Service includes Security updates, Plugin and theme updates, Content updates, Backup and disaster recovery, User management, etc.',
      ) +
        p(
          `${b('If opting for yearly advance payment - ₹ 25,000')}<br/>${b('If opting Quarterly advance payment – ₹ 7,000')}<br/>${b('If opting Monthly payment – ₹ 3,000')}`,
        ) +
        p(
          '* If the client does not opt for any maintenance plan, and if any maintenance requirements come, it will be charged as per the functionality or based on the time required to do the work. (Rs. 500/hr.)',
        ),
      { ...auraHeading, subtitle: '(* If required by the client only applicable)' },
    ),
    b_terms: {
      type: 'TERMS_LIST',
      title: 'TERMS AND CONDITIONS:',
      page_break_before: false,
      title_level: 2,
      title_color: '#FF0000',
      title_underline: true,
      data: {
        format: 'structured',
        numbered: true,
        clauses: [
          {
            title: 'Payment Terms:',
            body: ul([
              b(
                i(
                  'An upfront payment of 50% of the total website development cost is required upon acceptance of this proposal and prior to the commencement of work. Payment of the advance will be deemed as acceptance of the proposal and its terms.',
                ),
              ),
              'The remaining 50% is to be paid after delivering the work or after making the website live.',
              `If payment is not made within 15 days after the due date or after the final invoice has been issued, ${b('Grehasoft')} reserves the right to withhold delivery of the agreed-upon work.`,
            ]),
          },
          {
            title: 'Project Scope & Costs:',
            body: ul([
              'The above costs are based on the current requirements provided by the client and may vary if the requirements or scope change.',
              'New requirements or any additional features or functionalities not listed in this scope will be charged separately.',
              'If any purchases are required for the development (such as website domain name, server, theme, images, etc.), they will incur additional charges.',
            ]),
          },
          {
            title: 'Scope Limitation',
            body:
              p('This package includes:') +
              ul(['Information website only', 'No custom systems (tracking, booking, dashboards)']) +
              p(`Any additional features will be ${b('Quoted separately')}`),
          },
          {
            title: 'Design & Banner Images Policy',
            body: ul([
              'The project includes standard design using royalty-free or AI-generated images.',
              `A maximum of:${ul(['One Banner Image Variations (Homepage)', '2 Section Image Changes (Other Pages)'])}`,
            ]),
          },
          {
            title: 'Client-Provided Images',
            body: ul([
              `If the client is not satisfied with provided images, they must:${ul([
                'Provide their own images/logos/content in proper format',
                'Ensure they have rights to use those images',
              ])}`,
              'The developer is not responsible for sourcing premium/licensed images',
            ]),
          },
          {
            title: 'Design',
            body: ul([
              'Number of initial design will be 1 under this proposal',
              'Number of modifications/rework for initial design: 2 times (beyond that, the modification will be chargeable)',
            ]),
          },
          {
            title: 'Client Responsibilities:',
            body: ul([
              'All relevant information or data for the website design & development should be supplied by the Client.',
              'Content creation costs assume the client provides basic information; extensive content development may increase costs.',
              `The company/brand logo should be provided in clear ${b('.jpg / .png / .pdf')} format.`,
              'If no logo is available and the client requests a logo design, additional charges will apply.',
            ]),
          },
          {
            title: 'E-Commerce Website Requirements:',
            body: ul([
              'For e-commerce websites, the Client must provide the list of products to be added, including details and images of categories, subcategories, products, prices, etc.',
              'Grehasoft will add all products or one product in each category/subcategory based on the amount paid and the Client’s requirements.',
              'The remaining products can be added by the Client, for which Grehasoft will provide necessary instructions and guidelines.',
              'If the Client wants Grehasoft to add more than the standard number of products, an additional charge of INR 75 per product will apply.',
              'For payment integration, Grehasoft can assist in registering for a payment gateway, but the Client must provide the required credentials or APIs.',
            ]),
          },
          {
            title: 'If any third-party tools or integrations are required:',
            body: ul([
              'Third-party integrations (e.g., CRM, marketing tools) may incur additional subscription costs not included in the quotation.',
              'For SSL certificates, integration of free SSL comes at no extra cost; however, paid SSL certificates must be purchased by the client.',
            ]),
          },
          {
            title: 'Multimedia & Content Embeds:',
            body: ul([
              'For adding videos to the website, the Client must provide the YouTube URL(s) to be embedded.',
              'The Client may either share existing URLs or upload videos to their own YouTube channel.',
            ]),
          },
          {
            title: 'Legal & Copyright Compliance:',
            body: ul([
              'We shall not be responsible for any data or non-licensed image usage on the website.',
              'All images must be copyrighted either by the Client or sourced from licensed stock photography sites.',
              'Any harm, threat, or other negative circumstances affecting users of the product/service is the sole responsibility of the Client/Company and not Grehasoft.',
            ]),
          },
          {
            title: 'Project Timeline and Communication:',
            body: ul(['The execution of deliverables will be impacted by the time the Client takes to approve or provide feedback on submitted work.']),
          },
          {
            title: 'Portfolio Rights:',
            body: ul([
              'Grehasoft may mention the Company name in their client list, portfolio, case studies, and PR activities. No confidential data will be shared.',
            ]),
          },
          {
            title: 'Proposal Validity:',
            body: ul([`This proposal is valid for a period of ${b('three (3) months')} from the date of submission.`]),
          },
          {
            title: 'Support & Availability:',
            body: p(`Support will be available via Phone, WhatsApp, Botim, Email, Messenger, etc., on all working days between ${b('9:00 AM to 6:00 PM IST')}.`),
          },
        ],
        closing: {
          heading: 'WISHING YOU A GREAT DAY!!',
          signatory_html: p(`${b('RAJI T SKARIAH')}<br/>${b('+91 89215 40 183|+91 98950 72 145')}<br/>${b('info@grehasoft.com | grehasoft@gmail.com')}`),
          show_date: true,
        },
      },
    },
  },
  pricing_defaults: {
    currency: 'INR',
    items: [
      { service: 'Website Theme Integration', description: 'Setting up and customizing theme for responsiveness and performance', qty: 1, rate: 5000 },
      { service: 'Home page', description: 'Custom design of the home page with banners, Section highlights, and a clean UI.', qty: 1, rate: 5000 },
      { service: 'Sub Pages', description: 'About us, Services, Products, Industry We Serve, Contact Us\n1250 x 5', qty: 5, rate: 1250 },
      {
        service: 'Services Page',
        description:
          'Detailed pages Tshirt Printing, Embroidary, Custom Uniforms, Promotional and Branding Solutions with WhatsApp Enquiry and Email Enquiry\n1500x4)',
        qty: 4,
        rate: 1500,
      },
      { service: 'Product Pages (14 pages)', description: 'Detailed product pages with WhatsApp Enquiry and Email Enquiry (9x1500)', qty: 9, rate: 1500 },
      { service: 'Legal Page', description: 'Privacy Policy', qty: 1, rate: 1000 },
      { service: 'Contact Forms, Enquiry Form Integration & WhatsApp Chat Integration', description: '', qty: 1, rate: 1000 },
    ],
    discount: 0,
    fill_selected_services: false,
  },
};

/* ================================================== KSFE ================================================== */

const KSFE_NAVY = '#001C5C';
const KSFE_GREEN = '#00AC50';
const ksfeHeading = { title_level: 1, title_color: KSFE_NAVY, title_underline: true };
const ksfeRich = (title: string, html: string, extra: Extra = {}) =>
  rich(title, html, { ...ksfeHeading, ...extra }, { heading_color: KSFE_NAVY });

const KSFE_CONTENT = {
  style: STYLE,
  variables: [
    variable('client_short_name', 'Client name (body text)', 'KSFE'),
    variable('client_office', 'Client office', 'Regional Office'),
    variable('client_region', 'Client region', 'Ernakulam'),
    variable('client_address', 'Client address (cover, Prepared For)', 'REGIONAL OFFICE, KAKKAANAD.'),
    variable('scheme_name', 'Scheme name (Objective)', 'Chitty'),
    variable('scheme_name_closing', 'Scheme name (Closing note, as written)', 'chitty'),
    variable('branch_count', 'Number of branches', '42'),
  ],
  cover: {
    place: 'Kochi',
    design: {
      title: 'Facebook & Instagram\nLead Generation Proposal',
      title_color: KSFE_GREEN,
      title_underline: true,
      label_color: '#404040',
      label_underline: true,
      prepared_for: [
        { text: b('{{client_company}}'), size: 'large', color: KSFE_NAVY },
        { text: '{{client_address}}', size: 'large', color: KSFE_NAVY },
      ],
      prepared_by: [
        ...GREHASOFT_LINES(AURA_BLUE),
        { text: 'Website: www.grehasoft.com', size: 'small', color: KSFE_GREEN },
        { text: 'Email: grehasoft@gmail.com, info@grehasoft.com', size: 'small', color: KSFE_GREEN },
      ],
      date_format: 'DD-MM-YYYY',
      date_color: AURA_BLUE,
    },
  },
  sections: [
    'cover',
    'b_cover_letter',
    'b_objective',
    'b_campaign_strategy',
    'b_advertisement_platforms',
    'b_scope_of_services',
    'b_lead_management',
    'b_access_requirements',
    'b_advertising_budget',
    'b_estimated_cost',
    'b_creative_rates',
    'b_meta_budget',
    'b_campaign_charges',
    'b_charge_examples',
    'b_monthly_illustration',
    'b_closing_note',
    'b_terms',
  ],
  blocks: {
    b_cover_letter: coverLetter(
      p('Dear Sir,') +
        p(
          'With reference to our recent discussions regarding Facebook and Instagram Lead Generation Campaigns for {{client_short_name}} {{client_office}}, {{client_region}}, we are pleased to submit the following proposal for your kind consideration.',
        ) +
        p(
          'At Grehasoft, we are committed to providing professional digital marketing services focused on generating quality enquiries through strategic online advertising. Based on the requirements discussed, we have proposed a centralized Meta Ads campaign approach to support lead generation efforts across all branches under {{client_short_name}} {{client_office}}, {{client_region}}.',
        ) +
        p(
          'While lead generation results may vary depending on market conditions and other factors, we assure you of our sincere efforts in planning, executing, monitoring, and optimizing the campaigns using industry best practices and the latest digital advertising techniques.',
        ) +
        p('We look forward to the opportunity to work with {{client_short_name}} and contribute to the success of your lead generation initiatives.') +
        p('Thanking you,') +
        p('Yours faithfully,') +
        p(`${b('Raji T. Skariah')}<br/>Grehasoft<br/>91 98954 80 145 | +91 89215 40 183<br/>info@grehasoft.com | grehasoft@gmail.com`),
    ),
    b_objective: ksfeRich(
      'Objective',
      p(
        'To generate enquiries for {{client_short_name}} {{scheme_name}} Schemes through Facebook and Instagram advertisements covering all {{branch_count}} branches under {{client_short_name}} {{client_office}} {{client_region}}.',
      ),
      { page_break_before: true },
    ),
    b_campaign_strategy: ksfeRich(
      'Campaign Strategy',
      p(
        'A centralized Facebook and Instagram Lead Generation Campaign will be implemented through the {{client_short_name}} {{client_office}} {{client_region}} Facebook and Instagram accounts.',
      ) +
        p('Interested customers will be able to submit their details through Meta Lead Forms and select their preferred branch.') +
        '<h3>Lead Form Details</h3>' +
        p(i('The lead form may collect:')) +
        ul([b('Name'), b('Mobile Number'), b('Preferred Branch')]) +
        p(i('Additional fields may be included based on {{client_short_name}} requirements.')),
    ),
    b_advertisement_platforms: ksfeRich(
      'Advertisement Platforms',
      p('Advertisements will be displayed across:') +
        ul(['Facebook Feed', 'Facebook Reels', 'Facebook Stories', 'Instagram Feed', 'Instagram Reels', 'Instagram Stories']),
    ),
    b_scope_of_services: ksfeRich(
      'Scope of Services',
      p('Grehasoft will provide:') +
        ul([
          'Campaign setup and configuration',
          'Facebook and Instagram lead generation advertisements',
          'Lead form creation and management',
          'Creative preparation (Poster or Reel Video using AI)',
          'Advertisement monitoring and optimization',
          'Comment monitoring on campaign posts',
          'Monthly campaign performance report',
        ]),
    ),
    b_lead_management: ksfeRich(
      'Lead Management',
      p("Leads generated through Meta Lead Forms will be available through Meta's lead management system.") +
        p(
          'CRM integration, branch allocation, lead routing, follow-up process, workflow automation, and customer conversion activities shall be handled by {{client_short_name}} through its existing systems.',
        ),
    ),
    b_access_requirements: ksfeRich(
      'Access Requirements',
      p('{{client_short_name}} shall provide the required access to:') +
        ul(['Facebook Page', 'Instagram Account', 'Meta Advertising Account']) +
        p(i('Ownership of all digital assets shall remain with {{client_short_name}}.')),
    ),
    b_advertising_budget: ksfeRich(
      'Advertising Budget',
      p("Advertising expenditure shall be paid directly by {{client_short_name}} to Meta Platforms through {{client_short_name}}'s advertising account."),
    ),
    b_estimated_cost: ksfeRich('Estimated Cost', '<h3>Creative Development</h3>'),
    b_creative_rates: table(
      'Creative Development rates',
      {
        columns: [
          { label: 'Service', width: 50 },
          { label: 'Cost', width: 50 },
        ],
        rows: [row('Static Advertisement Poster', b('₹ 300 per creative')), row('AI Video / Reel Advertisement', b('₹ 300 per creative'))],
        header_style: 'plain',
        header_align: 'center',
        border: 'double',
      },
      { hide_title: true },
    ),
    b_meta_budget: rich(
      'Meta Advertising Budget',
      p(`${b('Note:')} ${i('Minor revisions are included. Extensive revisions or repeated changes beyond three correction rounds may incur additional charges.')}`) +
        '<h3>Meta Advertising Budget</h3>' +
        p("Advertising budget shall be paid directly by {{client_short_name}} to Meta Platforms through {{client_short_name}}'s advertising account.") +
        p(`Recommended Minimum Advertising Budget:  ${b('₹ 1,800 per week')}`) +
        p('Monthly Advertisement Budget: ₹1,800 × 4 weeks = ₹7,200 per month') +
        p(`(* ${i('Actual advertising budget may be increased based on campaign requirements and lead generation targets.')})`) +
        '<h3>Campaign Management Charges</h3>',
      { hide_title: true },
      { heading_color: KSFE_NAVY },
    ),
    b_campaign_charges: table(
      'Campaign Management Charges',
      {
        columns: [
          { label: 'Service', width: 45 },
          { label: 'Charges', width: 55 },
        ],
        rows: [
          row('Meta Ads Campaign Setup & Management', b('₹ 1,500 or 20% of actual advertising spend, whichever is higher')),
          row('Campaign Monitoring & Optimization', b('₹ 500 per week')),
        ],
        header_style: 'plain',
        header_align: 'center',
        border: 'double',
      },
      { hide_title: true },
    ),
    b_charge_examples: table(
      'Examples of ₹ 1,500 or  20% of actual advertising spend, whichever is higher',
      {
        columns: [
          { label: 'Monthly Ad Spend', align: 'right' },
          { label: 'Campaign Fee (20%)', align: 'right' },
          { label: 'Applicable Charge', align: 'right' },
        ],
        rows: [row('₹ 7,200', '₹ 1,440', '₹ 1,500'), row('₹ 10,000', '₹ 2,000', '₹ 2,000'), row('₹ 25,000', '₹ 5,000', '₹ 5,000')],
        header_style: 'plain',
        header_align: 'center',
        border: 'dotted',
        text_color: '#7030A0',
        header_color: '#7030A0',
      },
      { title_level: 3, title_color: '#7030A0' },
    ),
    b_monthly_illustration: table(
      'Monthly Cost Illustration (Minimum Budget)',
      {
        columns: [
          { label: 'Item', width: 60 },
          { label: 'Amount', width: 40, align: 'right' },
        ],
        rows: [
          row('Meta Advertising Budget', '₹ 7,200'),
          row('Campaign Setup & Management', '₹ 1,500'),
          row('Campaign Monitoring & Optimization', '₹ 1,500'),
          row('One Poster / AI Reel Creative', '₹ 300'),
          { cells: ['Total', '₹ 10,500'], total: true },
        ],
        header_style: 'plain',
        header_align: 'center',
        border: 'double',
      },
      { title_level: 3, title_color: KSFE_NAVY },
    ),
    b_closing_note: rich(
      'Closing note',
      p(
        'We look forward to supporting {{client_short_name}} {{client_office}} {{client_region}} in generating quality {{scheme_name_closing}} enquiries through targeted Facebook and Instagram advertising campaigns.',
      ),
      { hide_title: true },
    ),
    b_terms: {
      type: 'TERMS_LIST',
      title: 'TERMS AND CONDITIONS:',
      page_break_before: false,
      title_level: 2,
      title_color: '#FF0000',
      title_underline: true,
      data: {
        format: 'structured',
        numbered: true,
        clauses: [
          'Agreed amounts for services should be paid on or before the 5th of every month in advance.',
          'For discontinuation of services, one (1) month prior intimation is to be given.',
          'If any other purchasing/paid listing/ads etc. is required it will be charged extra.',
          'We shall not be responsible for any non-licensed image usage or content by the client himself.',
          'Clients must provide necessary access to their Facebook and Instagram accounts for management and advertising purposes.',
          'Clients are responsible for providing accurate information and materials for content creation and advertising campaigns.',
          "Clients must adhere to Facebook's and LinkedIn terms of service and community guidelines.",
          'We will make reasonable efforts to provide quality services, but we do not guarantee specific results or outcomes as the social media algorithms are not predictable completely.',
          'We are not liable for any losses or damages incurred as a result of factors beyond our control, including changes to social media algorithms or policies.',
          'New service requirements will be charged extra at a mutually agreed cost.',
          'We reserve the right to modify these terms and conditions at any time. Clients will be notified of any changes, and continued use of our services constitutes acceptance of the revised terms.',
          'Portfolio Rights: Grehasoft may mention the Company name in their client list, portfolio, case studies, and PR activities. No confidential data will be shared.',
          'Proposal Validity: This proposal is valid for a period of three (3) months from the date of submission.',
          'Please contact us with any questions or concerns regarding our services or terms.',
          'By engaging our services, clients agree to abide by these terms and conditions.',
          'Support & Availability: Support will be available via Phone, WhatsApp, Botim, Email, Messenger, etc., on all working days between 9:00 AM to 6:00 PM IST.',
        ].map((text) => ({ body: p(text) })),
        closing: {
          heading: 'WISHING YOU A GREAT DAY!!',
          signatory_html: p(
            `${b('RAJI T SKARIAH')}<br/>${b('GREHASOFT,')}<br/>${b('91 98954 80 145 | +91 89215 40 183|')}<br/>${b('info@grehasoft.com | grehasoft@gmail.com')}`,
          ),
          show_place: true,
          show_date: true,
        },
      },
    },
  },
  pricing_defaults: NO_PRICING_DEFAULTS,
};

/* ================================================== S & G ================================================= */

const SG_GREEN = '#00AC50';
const SG_GREY = '#404040';
const sgHeading = { title_level: 1, title_color: '#000000' };
const sgRich = (title: string, html: string, extra: Extra = {}) => rich(title, html, { ...sgHeading, ...extra }, { heading_color: SG_GREY });

const SG_CONTENT = {
  style: STYLE,
  variables: [variable('client_services', "Client's services (Local SEO)", 'massage therapy and wellness')],
  cover: {
    place: 'Kochi',
    design: {
      title: 'Social Media Lead Generation Proposal',
      title_color: SG_GREEN,
      title_underline: true,
      label_color: '#1F2937',
      label_underline: true,
      prepared_for: [{ text: b('{{client_company}}'), size: 'large', color: '#2C20E8' }],
      prepared_by: [
        ...GREHASOFT_LINES(SG_GREEN),
        { text: `${b('Website:')} www.grehasoft.com`, size: 'medium', color: SG_GREEN },
        { text: `${b('Email:')} grehasoft@gmail.com, info@grehasoft.com`, size: 'medium', color: SG_GREEN },
      ],
      date_format: 'DD-MM-YYYY',
      date_color: AURA_BLUE,
    },
  },
  sections: [
    'cover',
    'b_cover_letter',
    'b_social_setup',
    'b_content_ads',
    'b_gbp_setup',
    'b_local_seo',
    'b_investment_summary',
    'b_investment_totals',
    'b_meta_budget',
    'b_key_benefits',
    'b_terms_intro',
    'b_terms',
  ],
  blocks: {
    b_cover_letter: coverLetter(
      p('Dear Sir,') +
        p('With reference to the communication we had, the following proposal is submitted for your kind consideration.') +
        p(
          "We understand that finding the right agency for your brand promotions can be challenging. At GrehaSoft, we're confident in delivering the best results based on our experience and past projects.",
        ) +
        p(
          'While we cannot guarantee specific leads or search engine rankings, we assure you that we will strive for optimal results using the most up-to-date methods available.',
        ) +
        p('Typically, we observe a 10-30% monthly increase in leads and *quality traffic.') +
        p('Best regards,') +
        p(`${b('Raji T. Skariah')}<br/>Grehasoft<br/>+91 89215 40 183 | +91 98954 80 145<br/>info@grehasoft.com | grehasoft@gmail.com`),
    ),
    b_social_setup: sgRich(
      '1. Social Media Setup & Marketing Foundation',
      '<h3>One-Time Setup – ₹2,000</h3>' +
        p("Grehasoft will establish and professionally configure the client's social media marketing presence across:") +
        ul(['Facebook', 'Instagram', 'LinkedIn']) +
        '<h3>Scope of Work</h3>' +
        p(b('Social Media Page & Profile Setup')) +
        ul([
          'Facebook Business Page creation/setup',
          'Instagram Business Profile setup',
          'LinkedIn Business Page setup',
          'Professional profile picture/logo placement',
          'Cover/banner image setup',
          'Basic page/profile optimization',
          'Business information, contact details and service information',
          'Website and contact information integration',
        ]) +
        p(b('WhatsApp Business Integration')) +
        ul(['Business WhatsApp connection with relevant social media platforms', 'WhatsApp contact/button integration', 'Basic WhatsApp Business configuration']) +
        p(b('Meta Business Setup')) +
        ul(['Meta Business Portfolio creation', 'Meta advertising account setup', 'Basic business asset configuration', 'Facebook/Instagram asset connection']),
      { page_break_before: true },
    ),
    b_content_ads: sgRich(
      '2. Social Media Content & Meta Ads Management',
      '<h3>Monthly Package – ₹12,000/month</h3>' +
        p("Grehasoft will manage the client's social media content and Meta advertising campaigns with a consistent weekly posting frequency.") +
        '<h3>Monthly Content</h3>' +
        p(b('8 Social Media Posters + 2 Ai Reels per month')) +
        p('Posting frequency:') +
        p(b('Approximately 2 content pieces per week')) +
        p(
          'Content will be created around relevant services, customer awareness, educational topics, promotional content, brand positioning and engagement.',
        ) +
        '<h3>Meta Ads Management</h3>' +
        p(`Up to ${b('2 Meta advertising campaigns per month')}, including:`) +
        ul([
          'Campaign planning',
          'Campaign creation and setup',
          'Audience targeting',
          'Ad set configuration',
          'Ad creative integration',
          'Campaign monitoring',
          'Basic optimization',
          'Performance monitoring',
          'Monthly campaign report',
        ]) +
        '<h3>Important Note Regarding Meta Advertising Budget</h3>' +
        p(b('Meta advertising charges are NOT included in the above ₹10,000 monthly professional fee.')) +
        p("The advertising budget paid directly to Meta will be decided and funded by the client according to the client's preferred advertising budget.") +
        p('The client has complete control over how much they wish to spend on Meta advertising.') +
        p(
          `Grehasoft's ₹10,000/month fee covers the ${b('content creation (Posters & Reels), campaign setup, management, monitoring, optimization and reporting services only.')}`,
        ),
    ),
    b_gbp_setup: sgRich(
      '3. Google Business Profile / Google Maps Setup',
      '<h3>One-Time Setup – ₹5,000</h3>' +
        p("Grehasoft will establish and optimize the client's Google Business Profile to improve its professional presentation and local search visibility.") +
        '<h3>Scope of Work</h3>' +
        ul([
          'Google Business Profile setup',
          'Business information configuration',
          'Business category selection',
          'Business description optimization',
          'Contact information setup',
          'Website integration',
          'Service information setup',
          'Business hours configuration',
          'Profile image/logo setup',
          'Cover image setup',
          'Google Maps integration',
          'Profile optimization',
          'Verification assistance/process coordination',
        ]),
    ),
    b_local_seo: sgRich(
      '4. Local SEO & Google Business Profile SEO',
      '<h3>Monthly Local SEO – ₹5,000/month</h3>' +
        p("Ongoing Local SEO will focus on improving the client's visibility in Google Search and Google Maps for relevant local searches.") +
        '<h3>Scope of Work</h3>' +
        ul([
          'Google Business Profile optimization',
          'Google Maps SEO',
          'Local keyword research',
          'Local search optimization',
          'Business Profile content optimization',
          'Service/category optimization',
          'Google Business Profile updates',
          'Local relevance and visibility improvements',
          'Local citation/directory optimization where applicable',
          'Review/ratings strategy recommendations',
          'Competitor/local search analysis',
          'Ongoing SEO monitoring',
          'Monthly performance reporting',
        ]) +
        p(
          "The objective is to strengthen the client's local online presence and improve opportunities to appear when potential customers search for relevant {{client_services}} services in the target service areas.",
        ),
    ),
    b_investment_summary: table(
      'INVESTMENT SUMMARY',
      {
        columns: [
          { label: 'Service', width: 58 },
          { label: 'Frequency', width: 16 },
          { label: 'Professional Fee', width: 26, align: 'right' },
        ],
        rows: [
          row('Social Media Setup – Facebook, Instagram & LinkedIn', 'One Time', '₹2,000'),
          row('Social Media Content + Meta Ads Management', 'Monthly', '₹12,000/month'),
          row('Google Business Profile / Google Maps Setup', 'One Time', '₹5,000'),
          row('Local SEO / Google Business Profile / Google Maps SEO', 'Monthly', '₹5,000/month'),
        ],
        header_style: 'bold',
        header_align: 'center',
        border: 'double',
      },
      sgHeading,
    ),
    b_investment_totals: rich(
      'Investment totals',
      '<h3>One-Time Setup Investment</h3>' + p(b('₹7,000')) + '<h3>Recurring Monthly Investment</h3>' + p(b('₹17,000/month')),
      { hide_title: true },
      { heading_color: SG_GREY },
    ),
    b_meta_budget: sgRich(
      'META ADVERTISING BUDGET',
      p(`The Meta advertising budget is ${b('not included')} in the above pricing.`) +
        p('The client will directly fund the Meta advertising account with the amount they choose to spend.') +
        p(
          "For example, if the client chooses to spend $X per month on Meta advertising, that amount will be paid towards Meta advertising separately from Grehasoft's professional service fee.",
        ) +
        p(
          `There is ${b('no fixed minimum advertising budget included in this proposal')}. The advertising budget can be decided based on the client's marketing objectives and available budget.`,
        ),
    ),
    b_key_benefits: sgRich(
      'KEY BENEFITS',
      p("Through this engagement, Grehasoft will help establish and strengthen the client's digital presence across:") +
        p(b('Facebook + Instagram + LinkedIn +  Google Search + Google Maps')) +
        p('The combined strategy is designed to support:') +
        ul([
          'Brand awareness',
          'Social media presence',
          'Customer enquiries',
          'Lead generation through Meta campaigns',
          'Google Maps visibility',
          'Local search visibility',
          'Online reputation and trust',
          'Consistent digital content',
          'Long-term local SEO growth',
        ]),
    ),
    b_terms_intro: rich(
      'TERMS & CONDITIONS',
      ol([
        "The above fees are Grehasoft's professional service charges. The agreed service fee and initial ad budget must be paid in advance before the commencement of the campaign.",
        'Meta advertising spend is separate and is paid by the client.',
        "Google/Meta platform charges, if any, are not included in Grehasoft's professional fees.",
        'SEO results depend on competition, search demand, website quality, Google algorithm changes and other external factors. Specific rankings cannot be guaranteed.',
      ]),
      { title_level: 2, title_color: SG_GREEN, title_underline: true },
    ),
    b_terms: {
      type: 'TERMS_LIST',
      title: 'Terms & Conditions (clauses)',
      page_break_before: false,
      hide_title: true,
      data: {
        format: 'structured',
        numbered: true,
        clauses: [
          { title: 'Duration & Commitment', body: p('The SMM is planned in structured phases. Any early termination requires a minimum of one (1) month intimation.') },
          {
            title: 'Scope of Work',
            body: p(
              'This proposal includes only the agreed services (poster/reels creatives, campaign setup, ad management, and optimization). Any additional services (video production, extra creatives, landing pages, etc.) will be charged separately upon mutual agreement.',
            ),
          },
          {
            title: 'Client Responsibilities',
            body: ul([
              'Provide accurate business information, package details, photographs, service details, offers and other materials required for content creation, account verification.',
              'Share necessary approvals on time and access to Facebook and Instagram accounts (or Business Manager access)',
              'Ensure timely follow-up on generated leads',
              'Content will be prepared based on the information and materials provided by the client and the agreed marketing strategy.',
            ]),
          },
          {
            title: 'Content & Compliance',
            body: p(
              'The client is responsible for ensuring that all provided content (images, videos, logos, claims, etc.) is legally compliant and does not violate copyright, trademark, or advertising regulations.',
            ),
          },
          {
            title: 'Platform Policies',
            body: p(
              'All campaigns will comply with Meta (Facebook & Instagram) advertising policies. The agency is not responsible for ad rejections due to policy violations related to client content or business category.',
            ),
          },
          {
            title: 'Performance Disclaimer',
            body: p(
              'While we implement best practices to achieve optimal results, we do not guarantee a fixed number of leads or conversions, as performance depends on multiple factors including market demand, competition, audience behavior, and platform algorithms.',
            ),
          },
          {
            title: 'Lead Quality Disclaimer',
            body: p(
              'The agency is responsible for generating leads, but conversion into bookings/sales depends on the client’s internal sales process and follow-up efficiency.',
            ),
          },
          {
            title: 'Ad Account & Data Ownership',
            body: p('All ad accounts, data, and leads generated will remain the property of the client. The agency will only have access for campaign management purposes.'),
          },
          {
            title: 'Delays & Approvals',
            body: p(
              'Any delays in approvals, content submission, or payments from the client side may impact campaign timelines and performance. The agency will not be held responsible for such delays.',
            ),
          },
          {
            title: 'Force Majeure',
            body: p(
              'The agency shall not be liable for any failure or delay in performance due to circumstances beyond control, including platform outages, policy changes, or unforeseen events.',
            ),
          },
          { title: 'Confidentiality', body: p('Both parties agree to maintain confidentiality of sensitive business information shared during the engagement.') },
          {
            title: 'Portfolio Rights',
            body: p(
              'The agency reserves the right to showcase the client’s brand name, creatives, and campaign results in its portfolio, case studies, and marketing materials. No confidential information will be disclosed.',
            ),
          },
          {
            title: 'Modification of Terms',
            body: p(
              'The agency reserves the right to update these terms. Clients will be notified of any changes, and continued engagement will be considered acceptance of the revised terms.',
            ),
          },
          { title: 'Proposal Validity', body: p('This proposal is valid for 30 days from the date of submission.') },
          {
            title: 'Support & Communication',
            body: p('Support will be provided via Phone, WhatsApp, Email, or other agreed channels on working days between 9:00 AM – 6:00 PM IST.'),
          },
          {
            title: 'Acceptance of Terms',
            body:
              p('By approving this proposal and initiating payment, the client agrees to all the above terms and conditions.') +
              p(b(i('For any queries or clarifications, please feel free to contact us.'))),
          },
        ],
        closing: {
          heading: 'WISHING YOU A GREAT DAY!!',
          signatory_html: p('Raji T. Skariah<br/>+91 89215 40183 | +91 98954 80145<br/>info@grehasoft.com | grehasoft@gmail.com'),
          show_place: true,
          show_date: true,
        },
      },
    },
  },
  pricing_defaults: NO_PRICING_DEFAULTS,
};

/* ================================================= Falcon ================================================= */

const FALCON_NAVY = '#001C5C';
const falconHeading = { title_level: 1, title_color: FALCON_NAVY };
const falconRich = (title: string, html: string, extra: Extra = {}) => rich(title, html, { ...falconHeading, ...extra });

const FALCON_CONTENT = {
  style: STYLE,
  variables: [
    variable('client_brand', 'Client brand name', 'Falcon Bottled Water'),
    variable('client_short_name', 'Client short name', 'Falcon'),
    variable('client_website', 'Client website (cover)', 'https://falconbottledwater.com'),
    variable('client_city', 'Client city (search example)', 'Dubai'),
    variable('client_country', 'Client country (confidentiality note)', 'U.A.E.'),
    variable('baseline_period', 'Baseline period', 'August 2026'),
  ],
  cover: {
    place: 'Kochi',
    design: {
      title: '{{client_brand}} — SEO · AEO · GEO · GBP Proposal',
      title_color: '#00B448',
      title_underline: true,
      label_color: '#1F2937',
      label_underline: true,
      prepared_for: [
        { text: b('{{client_company}}'), size: 'large', color: '#08AC18' },
        { text: 'Website: {{client_website}}', size: 'small', color: '#1F2937' },
      ],
      prepared_by: [{ text: b('Grehasoft, Infopark, Kochi, Kerala, India'), size: 'large', color: '#0044F0' }],
      date_format: 'DD-MM-YYYY',
      date_color: AURA_BLUE,
    },
  },
  sections: [
    'cover',
    'b_cover_letter',
    'b_intro',
    'b_overview',
    'b_goal',
    'b_baseline',
    'b_problem',
    'b_strategy',
    'b_pricing_terms',
    'b_why_grehasoft',
    'b_contact',
    'b_terms',
  ],
  blocks: {
    b_cover_letter: coverLetter(
      p(b('Dear Sir,')) +
        p('With reference to our discussion, we are pleased to submit the following SEO, AEO, GEO & GBP proposal for your kind consideration.') +
        p(
          'As your trusted digital partner for website development, we understand your business goals and the importance of strengthening your online visibility in a competitive market. Our objective is to enhance your website’s search engine presence, attract relevant visitors, and improve the overall digital reach of your brand.',
        ) +
        p(
          'At Grehasoft, we follow ethical, result-oriented SEO and AI visibility strategies aligned with Google’s latest best practices and evolving search technologies. We avoid black-hat or shortcut methods that may produce quick, temporary gains but can negatively impact long-term search performance and website credibility.',
        ) +
        p(
          'While no agency can ethically guarantee specific Google rankings or a fixed number of leads, we are committed to delivering the best possible results through consistent optimization, high-quality strategies, and continuous performance improvements. Based on our experience across various industries, businesses typically experience gradual improvement in quality website traffic and online visibility over time.',
        ) +
        p(
          'Our focus is not merely on increasing visitor numbers, but on attracting quality traffic — visitors who are genuinely relevant to your business and more likely to convert into potential customers. Meaningful traffic helps improve engagement and contributes positively to long-term SEO performance.',
        ) +
        p(
          'We sincerely appreciate the opportunity to continue our association with your esteemed organization and look forward to supporting your continued digital growth.',
        ) +
        p('Thank you for your trust and consideration.') +
        p('Warm Regards,<br/>Team Grehasoft'),
    ),
    b_intro: rich(
      'Introduction',
      p(
        i(
          'This proposal is a confidential, actionable engagement plan combining SEO, AEO, Generative/Local Engine Optimization (GEO) and full Google Business Profile (GBP) management to convert impressions into measurable leads for {{client_brand}}',
        ),
      ),
      { page_break_before: true, hide_title: true },
      { text_color: FALCON_NAVY },
    ),
    b_overview: falconRich(
      'Overview',
      p(
        `{{client_short_name}}'s website shows strong organic visibility through website SEO works. (${i('27.8K monthly impressions, multiple #1–#3 positions for branded queries')}).  ${i('But local lead volume is below potential because local and GBP (Google Map) signals are not ranking.')} For a water delivery business, GBP performance directly drives calls, orders and repeat customers.`,
      ),
    ),
    b_goal: falconRich(
      'Goal',
      p(
        'Convert existing impressions into a 2–3x increase in calls, WhatsApp orders and quote requests by aligning website SEO with AEO/GEO tactics and by taking full ownership of GBP management.',
      ),
    ),
    b_baseline: falconRich(
      'Current baseline ({{baseline_period}}) — key data points',
      p(
        [
          b('Metric Value Notes'),
          'Organic impressions - 27,800  - ↑ 17.3% month over a month',
          'Organic clicks - 797 - ↑ 7.5% month over a month',
          'Top branded CTR - 32%–36%  - Very healthy for brand terms',
          'Non-branded local keywords - Positions 8–13 Low CTR; key leakage in GBP',
          'Average engagement time - 32s - Low dwell time — conversion opportunity',
          'Domain Authority – 14; Improving but needs local signals',
        ].join('<br/>'),
      ),
    ),
    b_problem: falconRich(
      'Problem statement',
      p(
        '{{client_short_name}} is visible in organic search for several branded and category keywords but is not capturing local intent at scale. Customers searching for "water delivery near me", "5 gallon water" or "bottled water delivery {{client_city}}" often rely on the Google local pack and GBP to call, request quotes or place WhatsApp orders. The current GBP (Google Business/Map Profile) is not ranking for many high‑intent local queries; this project transfers GBP management to Grehasoft, aligns website SEO with AEO/GEO signals, and deploys conversion optimization to increase lead volume.',
      ),
    ),
    b_strategy: falconRich(
      'Strategy overview',
      ol([
        `${b('SEO (Search Engine Optimization):')} strengthen non‑branded and long‑tail rankings, improve CTR and on‑page conversion paths.`,
        `${b('AEO (Answer Engine Optimization):')} structure content to be cited by ChatGPT/Gemini/Perplexity and to capture featured snippets and People‑Also‑Ask answers.`,
        `${b('GEO (Generative/Local Engine Optimization):')} build consistent external factual signals (citations, directories, local content) that generative engines and local maps trust.`,
        `${b('GBP Management:')} full takeover and daily management of Google Business Profile including categories, services, posts, photos, Q&A, reviews, messaging and tracking.`,
      ]),
    ),
    b_pricing_terms: falconRich(
      'Pricing and engagement terms',
      p(
        `${b('Monthly fee: ₹23,000')} (inclusive of: ${b('SEO + AEO + GEO + GBP')})<br/>${b('Minimum commitment: 6 months recommended')} to achieve local pack and AEO placement.<br/>${b('Payment terms: advance monthly, payable on or before the 5th')} of each month. Additional paid items (${i('third‑party services')}) will be billed separately upon approval.`,
      ),
    ),
    b_why_grehasoft: falconRich(
      'Why Grehasoft',
      p(
        'Grehasoft combines technical SEO expertise, modern web architecture understanding, and long-term digital growth strategies to help businesses strengthen their online presence.',
      ) +
        p('Our focus is on sustainable growth through ethical SEO practices, continuous optimization, AI search readiness, and data-driven performance improvements.') +
        p(
          'As {{client_brand}}’s website development partner, we already understand your digital ecosystem and business goals, enabling us to implement more effective and business-focused SEO strategies.',
        ),
    ),
    b_contact: falconRich(
      'Contact Information',
      p(
        `${b('Address:')} Grehasoft, Vismaya Building, Infopark Phase 1, Kakkanad, Kochi, Kerala.<br/>${b('Website:')} www.grehasoft.com<br/>${b('Email:')} info@grehasoft.com, grehasoft@gmail.com<br/>${b('Phone / WhatsApp:')} +91 8921540183`,
      ) +
        p(
          i(
            'This proposal contains confidential business recommendations prepared exclusively for {{client_brand}}, {{client_country}} The contents are intended solely for evaluation and strategic discussion and should not be shared with third parties without prior written consent from Grehasoft.',
          ),
        ) +
        p(b(i('We look forward to becoming your long-term digital growth partner.'))),
      { title_color: '#000000' },
    ),
    b_terms: rich(
      'Terms & Conditions',
      ul([
        `Agreed service charges shall be paid in advance on or before the ${b('5th of every month')}.`,
        `For discontinuation of services, ${b('one (1) month prior written notice')} must be provided.`,
        'Any paid services such as advertisements, premium listings, paid tools, or third-party purchases will be charged additionally upon client approval.',
        'Grehasoft shall not be responsible for any copyright or licensing issues relating to content, images, or materials independently uploaded or used by the client.',
        'SEO activities will be carried out using relevant keywords and strategies intended to improve website visibility and search engine performance.',
        'The company/brand logo should be provided in high-quality PNG, JPG, PDF, or vector format.',
      ]) +
        '<h4>Client Requirements</h4>' +
        p('For effective SEO execution, the client shall provide:') +
        ol([
          'Administrative/backend access to the website (if required).',
          'Permission to implement SEO-related optimizations.',
          'Access to analytics and performance data (if available).',
          'Authorization to use company-approved images, logos, and marketing materials.',
          'Adequate information regarding products/services to be promoted.',
        ]) +
        '<h4>Important SEO Disclaimer</h4>' +
        p('The client acknowledges the following:') +
        ol([
          'Search engines may update their algorithms and policies at any time, which may impact rankings and visibility.',
          'Due to keyword competitiveness and external factors, specific rankings (#1 position or top 10 rankings) cannot be guaranteed.',
          'Grehasoft strictly follows ethical SEO practices and will never engage in black-hat techniques or practices that violate Google guidelines.',
          'Any website modifications made by third parties may affect SEO performance, for which Grehasoft cannot be held responsible.',
          'Product/service liabilities remain solely the responsibility of the client organization.',
          'AI-powered search visibility and GEO readiness depend on multiple external platform factors, algorithms, and evolving technologies; therefore, specific placement or visibility within AI-generated responses cannot be guaranteed.',
        ]) +
        ul([
          'Additional requirements beyond the agreed scope shall be charged separately upon mutual agreement.',
          'Advertising costs on platforms such as Google, Meta (Facebook/Instagram), LinkedIn, or other third-party platforms shall be borne directly by the client.',
          'Support will be available during working hours through Phone, WhatsApp, Email, Messenger, Botim, etc.',
        ]),
      { title_level: 1, title_color: '#FF0000', title_underline: true },
      { heading_color: '#000000' },
    ),
  },
  pricing_defaults: NO_PRICING_DEFAULTS,
};

/* ================================================== Meral ================================================= */

/*
 * The Logo & Branding Proposal (recreated from the Meral Exports PDF). Its look is a fixed document design
 * (style.document_design 'logo_branding', drawn by the renderer's LogoBrandingDesign): the content holds only
 * the text. The packages are PACKAGE blocks (title, deliverables, price, working days as separate fields); the
 * empty paragraphs in the cover letter are the original document's blank lines.
 */
const meralHeading = { title_level: 2, title_color: '#000000' };
const LOGO_BRANDING_BLUE = '#0753F6';
const blank = (count = 1) => p('').repeat(count);
const meralPackage = (title: string, deliverables: string[], price: string, workingDays: string, extra: Extra = {}) => ({
  type: 'PACKAGE',
  title,
  page_break_before: false,
  ...extra,
  data: { deliverables_heading: 'Deliverables', deliverables, price, working_days: workingDays },
});

const MERAL_CONTENT = {
  style: { ...STYLE, document_design: 'logo_branding' },
  cover: {
    place: 'Kochi',
    design: {
      // The colours are the original document's (the fixed design draws the cover with these)
      title: 'Logo & Branding Proposal',
      title_color: '#00B050',
      title_underline: true,
      label_color: '#05044A',
      label_underline: true,
      prepared_for: [{ text: '{{client_company}}', size: 'large', color: '#1AB728' }],
      prepared_by: [
        ...GREHASOFT_LINES(LOGO_BRANDING_BLUE),
        { text: `${b('Website:')} www.grehasoft.com`, size: 'medium', color: LOGO_BRANDING_BLUE },
        { text: `${b('Email:')} grehasoft@gmail.com, info@grehasoft.com`, size: 'medium', color: LOGO_BRANDING_BLUE },
      ],
      date_format: 'DD-MM-YYYY',
      date_color: LOGO_BRANDING_BLUE,
    },
  },
  sections: ['cover', 'b_cover_letter', 'b_logo_package', 'b_basic_branding', 'b_complete_branding', 'b_add_ons', 'b_terms'],
  blocks: {
    b_cover_letter: coverLetter(
      blank(4) +
        p('Dear Sir,') +
        blank() +
        p('With reference to our discussion, we are pleased to submit the following Logo Design & Branding proposal for your kind consideration.') +
        blank(2) +
        p(
          'We understand that creating a strong brand identity is essential for building credibility and recognition in today’s competitive market. At GrehaSoft, we focus on designing professional, memorable, and meaningful logos that reflect your brand values and create a lasting impression. Our branding approach ensures consistency across all platforms, including digital, print, and social media.',
        ) +
        blank() +
        p(
          'Our design process is based on understanding your business, and industry positioning. We emphasize clarity, scalability, and versatility so that your logo performs effectively across websites, social media, business stationery, and marketing materials.',
        ) +
        blank() +
        p(
          'We follow a structured design approach with concept development, revisions, and final delivery in multiple formats suitable for both print and digital use. Our goal is to create a timeless brand identity that enhances brand recall, builds trust, and supports your overall marketing efforts.',
        ) +
        blank(3) +
        p('Thank you for the opportunity given to us to associate with you. We look forward to creating a strong and impactful brand identity for your business.') +
        blank() +
        p('Warm Regards,<br/>Team GrehaSoft'),
    ),
    b_logo_package: meralPackage(
      '1. Logo Design Package',
      [
        'Custom logo concepts (2–3 options)',
        'Logo revisions (up to 3 rounds)',
        'Final logo in multiple formats (JPG, PNG, PDF, SVG)',
        'High-resolution files for print & digital use',
        'Color and monochrome versions',
        'Transparent background files',
      ],
      '₹5000',
      '4–7 working days',
      { page_break_before: true },
    ),
    b_basic_branding: meralPackage(
      '2. Basic Branding Package',
      [
        'Logo Design (3 concepts + revisions)',
        'Color palette selection',
        'Font/Typography selection',
        'Business Card Design',
        'Letterhead Design',
        'Email Signature Design',
        'Social Media Profile DP & Cover Design',
        'Basic Brand Guidelines PDF',
      ],
      '₹15000',
      '5–10 working days',
    ),
    b_complete_branding: meralPackage(
      '3. Complete Branding Package',
      [
        'Logo Design (5 concepts + revisions)',
        'Brand color palette',
        'Typography system',
        'Business Card Design',
        'Letterhead Design',
        'Envelope Design',
        'Email Signature',
        'Social Media Kit (FB, Insta, LinkedIn covers)',
        'WhatsApp DP & Banner',
        'Brand Guidelines Document',
        'Logo usage rules',
      ],
      '₹20,000',
      '7–10 working days',
    ),
    b_add_ons: rich(
      '4. Optional Add-ons (If Required)',
      ul([
        'Additional logo concept — ₹1,000',
        'Extra revision — ₹500',
        'Social media post templates (6 designs) — ₹2,000',
        'Brand guideline detailed document — ₹5,000',
      ]),
      meralHeading,
    ),
    b_terms: {
      type: 'TERMS_LIST',
      title: 'TERMS AND CONDITIONS:',
      page_break_before: false,
      title_level: 2,
      title_color: '#FF0000',
      title_underline: true,
      data: {
        format: 'structured',
        numbered: true,
        clauses: [
          b(
            '50% advance payment is required to initiate the project. The remaining 50% shall be paid upon final approval before delivery of source files.',
          ),
          'Initial logo concepts will be shared within the agreed timeline. Revisions will be provided as per the package selected. Additional revisions will be charged extra.',
          'The client must provide complete business details, brand preferences, color choices (if any), and reference samples before starting the design process.',
          'Any major change in concept after approval of initial design direction will be treated as a new requirement and may be charged additionally.',
          'Final deliverables will be provided in standard formats such as JPG, PNG, PDF, and vector formats (AI/SVG) as applicable to the selected package.',
          'Source files will be shared only after full and final payment is completed.',
          'Once the logo is finalized and approved, further modifications will be treated as a new task and charged separately.',
          b(
            'The client is responsible for verifying spelling, content, and details before final approval. We will not be responsible for errors approved in the final design.',
          ),
          'We reserve the right to showcase the completed logo/branding in our portfolio unless otherwise agreed in writing.',
          'If the project is paused for more than 15 days due to lack of client response, the timeline may be extended accordingly.',
          'If the project is cancelled after work has commenced, the advance amount is non-refundable.',
          'Any additional branding materials not included in the package will be charged separately at mutually agreed cost.',
          'Final logo ownership rights will be transferred to the client after full payment.',
          b(
            'We shall not be responsible for trademark availability. Client is advised to verify trademark/legal availability before finalizing the logo.',
          ),
        ].map((text) => ({ body: p(text) })),
        closing: {
          heading: 'WISHING YOU A GREAT DAY!!',
          // Bold: the phone and email lines (Word's synthetic bold of Poppins Light in the original)
          signatory_html: p(
            `RAJI T SKARIAH<br/>GREHASOFT<br/>${b('91 98954 80 145 | +91 89215 40 183|')}<br/>${b('info@grehasoft.com | grehasoft@gmail.com')}`,
          ),
          show_date: false,
        },
      },
    },
  },
  pricing_defaults: NO_PRICING_DEFAULTS,
};

/* ================================================ registry ================================================ */

export const DOCUMENT_STARTER_KEYS = {
  aura: 'aura-website-development',
  ksfe: 'ksfe-meta-ads',
  sg: 'sg-social-media-marketing',
  falcon: 'falcon-seo-aeo-geo-gbp',
  meral: 'meral-logo-branding',
} as const;

export const DOCUMENT_STARTERS: readonly StarterBlueprint[] = [
  {
    key: DOCUMENT_STARTER_KEYS.aura,
    name: 'Aura Uniforms – Website Development Proposal',
    description:
      'The Aura Uniforms website proposal: cover letter, overview, scope and page structure, itemised pricing (₹37,750), additional charges, timeline, maintenance and 15 terms.',
    content: AURA_CONTENT,
  },
  {
    key: DOCUMENT_STARTER_KEYS.ksfe,
    name: 'KSFE – Digital Marketing / Meta Ads Proposal',
    description:
      'The KSFE Facebook & Instagram lead generation proposal: objective, strategy, scope, rate tables and examples (display only), cost illustration and 16 terms.',
    content: KSFE_CONTENT,
  },
  {
    key: DOCUMENT_STARTER_KEYS.sg,
    name: 'S&G Massage Clinics – Social Media Marketing Proposal',
    description:
      'The S & G social media lead generation proposal: setup, content & Meta ads, Google Business Profile, local SEO, investment summary (display only) and terms.',
    content: SG_CONTENT,
  },
  {
    key: DOCUMENT_STARTER_KEYS.falcon,
    name: 'Falcon Bottled Water – SEO / AEO / GEO / GBP Proposal',
    description:
      'The Falcon Bottled Water SEO, AEO, GEO & GBP proposal: overview, goal, baseline, strategy, pricing terms (display only), contact information and terms.',
    content: FALCON_CONTENT,
  },
  {
    key: DOCUMENT_STARTER_KEYS.meral,
    name: 'Logo & Branding Proposal',
    description:
      'Logo design and branding proposal in a fixed document design: cover letter, three packages (deliverables, price and working days), optional add-ons, 14 terms and closing.',
    service_key: 'logo-branding',
    crm_services: ['Logo', 'Logo Design', 'Branding', 'Brand Identity'],
    content: MERAL_CONTENT,
  },
];
