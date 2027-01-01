/**
 * Canonical permission catalog and built-in role names.
 *
 * PERMISSION_DEFINITIONS is the single source of truth for permission identifiers.
 * It covers every name used by the backend guards (@Permissions), prisma/seed.ts and
 * existing role records. Role create/update accepts only these identifiers, and the
 * role-management UI renders its checkboxes from GET /api/v1/permissions.
 * A consistency test (permission-catalog.spec.ts) fails if a guard or the seed uses a
 * name missing here. Identifiers are stable; never rename one that roles already store.
 *
 * BUILT_IN_ROLE_NAMES are the seeded roles whose NAMES drive authorization or behaviour
 * (backend services compare role names; the frontend portal registry routes by role name).
 * Their names are immutable and reserved; see RolesService.
 */

export const PERMISSION_CATEGORIES = [
  'Dashboard',
  'Projects & Tasks',
  'Clients & Sales',
  'Finance',
  'Reminders',
  'SEO',
  'HR',
  'Credentials',
  'Administration',
] as const;

export type PermissionCategory = (typeof PERMISSION_CATEGORIES)[number];

export interface PermissionDefinition {
  id: string;
  label: string;
  category: PermissionCategory;
  description: string;
}

export const PERMISSION_DEFINITIONS: readonly PermissionDefinition[] = [
  { id: 'VIEW_DASHBOARD', label: 'View dashboard', category: 'Dashboard', description: 'Open the main dashboard.' },

  { id: 'VIEW_PROJECTS', label: 'View projects', category: 'Projects & Tasks', description: 'See projects and their details.' },
  { id: 'MANAGE_PROJECTS', label: 'Manage projects', category: 'Projects & Tasks', description: 'Create, edit and delete projects, members and milestones; create tasks and manage task types. Also needed (with Review task files) to review task files, and lists project managers for the project form. Converting a lead or proposal to a project needs this and Manage clients.' },
  { id: 'VIEW_TASKS', label: 'View tasks', category: 'Projects & Tasks', description: 'See tasks.' },
  { id: 'MANAGE_TASKS', label: 'Manage tasks', category: 'Projects & Tasks', description: 'Legacy: not used for any access decision. Creating tasks needs Manage projects; editing any task field and deleting tasks need Manage all tasks in accessible projects; assignees may always update the status and progress of their own tasks.' },
  // RBAC Phase 6.4: task manager powers, formerly tied to the SUPER_ADMIN / ADMIN / PROJECT_MANAGER role names.
  // None of them widens project access: they apply only inside projects the user can already open.
  {
    id: 'MANAGE_ALL_PROJECT_TASKS',
    label: 'Manage all tasks in accessible projects',
    category: 'Projects & Tasks',
    description:
      'Edit any field of any task (title, dates, priority, assignees, board order) and delete tasks, in projects you can access. Without it, only the status and progress of tasks assigned to you can be changed.',
  },
  {
    id: 'MODERATE_TASK_COMMENTS',
    label: "Moderate other users' task comments",
    category: 'Projects & Tasks',
    description: 'Edit or delete comments written by other users on tasks in projects you can access. Everyone can edit and delete their own comments.',
  },
  {
    id: 'MODERATE_TASK_FILES',
    label: "Delete other users' task files",
    category: 'Projects & Tasks',
    description: 'Delete files uploaded by other users to tasks in projects you can access. Everyone can delete files they uploaded.',
  },
  {
    id: 'REVIEW_TASKS',
    label: 'Review task files',
    category: 'Projects & Tasks',
    description: 'Approve or request changes on files uploaded to tasks, in projects you can access (also needs Manage projects).',
  },

  { id: 'VIEW_CLIENTS', label: 'View clients', category: 'Clients & Sales', description: 'See client records.' },
  {
    id: 'VIEW_ALL_CLIENTS',
    label: 'View all clients in client pickers',
    category: 'Clients & Sales',
    description:
      'Client selection lists (invoices, expenses, SEO) show every client. Works together with View clients, which is still needed to open client data.',
  },
  { id: 'MANAGE_CLIENTS', label: 'Manage clients', category: 'Clients & Sales', description: 'Create, edit and delete clients. Converting a lead or proposal to a project needs this and Manage projects.' },
  {
    id: 'MANAGE_CLIENT_PORTAL',
    label: 'Manage client portal accounts',
    category: 'Clients & Sales',
    description: 'Create client portal accounts, reset their passwords, activate/deactivate, rename, delete and invite them, and view their audit trail.',
  },
  { id: 'VIEW_LEADS', label: 'View leads', category: 'Clients & Sales', description: 'See CRM leads you created or are assigned to.' },
  {
    id: 'VIEW_ALL_LEADS',
    label: 'View all leads',
    category: 'Clients & Sales',
    description:
      'See every lead, not only the ones you created or are assigned to: in the leads pages (also needs View leads) and in the proposal lead picker (also needs Manage proposals). Does not allow editing leads.',
  },
  { id: 'MANAGE_LEADS', label: 'Manage leads', category: 'Clients & Sales', description: 'Create, edit, assign and follow up leads, with the lead assignee picker (eligible staff names only). Converting a lead to a project also needs Manage clients and Manage projects.' },
  { id: 'VIEW_PROPOSALS', label: 'View proposals', category: 'Clients & Sales', description: 'See proposals.' },
  { id: 'MANAGE_PROPOSALS', label: 'Manage proposals', category: 'Clients & Sales', description: 'Create, edit, send and delete proposals, with the proposal lead picker and active proposal template options. Converting a proposal to a project also needs Manage clients and Manage projects.' },
  {
    id: 'MANAGE_PROPOSAL_TEMPLATES',
    label: 'Manage proposal templates',
    category: 'Clients & Sales',
    description: 'Create, edit, publish, activate and archive company-wide proposal templates.',
  },

  { id: 'VIEW_INVOICES', label: 'View invoices', category: 'Finance', description: 'See invoices and invoice payments (list, details, summary, PDFs and receipts). Invoice templates need Manage invoices.' },
  { id: 'MANAGE_INVOICES', label: 'Manage invoices', category: 'Finance', description: 'Create and edit invoices and invoice templates.' },
  { id: 'VIEW_EXPENSES', label: 'View expenses', category: 'Finance', description: 'See expenses and expense categories.' },
  { id: 'MANAGE_EXPENSES', label: 'Manage expenses', category: 'Finance', description: 'Create, edit and delete expenses, and manage expense categories (the Expense Categories page).' },
  { id: 'VIEW_FINANCIAL_REPORTS', label: 'View financial reports', category: 'Finance', description: 'See the financial dashboard and reports.' },

  { id: 'VIEW_REMINDERS', label: 'View reminders', category: 'Reminders', description: 'See reminders.' },
  { id: 'MANAGE_REMINDERS', label: 'Manage reminders', category: 'Reminders', description: 'Create, edit and complete reminders.' },

  { id: 'MANAGE_SEO', label: 'Manage SEO (legacy)', category: 'SEO', description: 'Legacy SEO permission kept for existing roles. For staff outside the SEO roles it gives read access to SEO daily logs, tasks, reminders and targets.' },
  { id: 'VIEW_SEO_DASHBOARD', label: 'View SEO dashboard', category: 'SEO', description: 'Open the SEO dashboard. For staff outside the SEO roles it also gives read access to all SEO data (websites, keywords, daily logs, tasks, reminders and targets).' },
  { id: 'VIEW_SEO_WEBSITES', label: 'View SEO websites', category: 'SEO', description: 'See SEO websites.' },
  { id: 'MANAGE_SEO_WEBSITES', label: 'Manage SEO websites', category: 'SEO', description: 'Create and edit SEO websites.' },
  { id: 'VIEW_SEO_ACTIVITIES', label: 'View SEO activities', category: 'SEO', description: 'See SEO activities.' },
  { id: 'MANAGE_SEO_ACTIVITIES', label: 'Manage SEO activities', category: 'SEO', description: 'Log and edit SEO activities.' },
  { id: 'IMPORT_SEO_ACTIVITIES', label: 'Import SEO activities', category: 'SEO', description: 'Bulk-import SEO activities.' },
  { id: 'MANAGE_SEO_TARGETS', label: 'Manage SEO targets', category: 'SEO', description: 'Set monthly SEO targets.' },
  { id: 'VIEW_SEO_TASKS', label: 'View SEO tasks', category: 'SEO', description: 'See SEO tasks.' },
  { id: 'MANAGE_SEO_TASKS', label: 'Manage SEO tasks', category: 'SEO', description: 'Create and assign SEO tasks.' },
  { id: 'VIEW_SEO_REMINDERS', label: 'View SEO reminders', category: 'SEO', description: 'See SEO reminders.' },
  { id: 'MANAGE_SEO_REMINDERS', label: 'Manage SEO reminders', category: 'SEO', description: 'Create and edit SEO reminders.' },
  { id: 'VIEW_SEO_REPORTS', label: 'View SEO reports', category: 'SEO', description: 'See SEO reports. Also gives read access to the SEO website list (report website picker).' },
  { id: 'MANAGE_SEO_REPORTS', label: 'Manage SEO reports', category: 'SEO', description: 'Create and edit SEO reports. Also gives read access to the SEO website list (report website picker).' },
  { id: 'PUBLISH_SEO_REPORTS', label: 'Publish SEO reports', category: 'SEO', description: 'Publish SEO reports to clients.' },
  { id: 'EXPORT_SEO_REPORTS', label: 'Export SEO reports', category: 'SEO', description: 'Export SEO reports.' },

  { id: 'GENERATE_HR_DOCS', label: 'Generate HR documents', category: 'HR', description: 'Generate HR documents such as letters.' },
  { id: 'MANAGE_HOLIDAYS', label: 'Manage holidays', category: 'HR', description: 'Add, edit and delete company holidays (Work Tracker > Holidays). Every staff member can view holidays without this permission.' },
  { id: 'MANAGE_LEAVE', label: 'Manage leave', category: 'HR', description: 'View every employee\'s leave requests, approve, reject or cancel them, and add leave for an employee (Work Tracker > Leave). Employees apply for their own leave from the Desktop Tracker without this permission.' },

  { id: 'MANAGE_CREDENTIALS', label: 'Manage credentials', category: 'Credentials', description: 'Manage credential records and replace stored secrets. Also gives read access to server and website-credential records (no secrets), within your projects.' },
  { id: 'REVEAL_CREDENTIALS', label: 'Reveal credentials', category: 'Credentials', description: 'Reveal stored credentials through authorized endpoints. Also gives read access to server and website-credential records (no secrets), within your projects.' },
  { id: 'VIEW_CREDENTIAL_AUDIT', label: 'View credential audit', category: 'Credentials', description: 'View credential access and permission-change audit records.' },

  { id: 'MANAGE_USERS', label: 'Manage users', category: 'Administration', description: 'Create, edit, deactivate users and assign roles. Includes reading the role and department lists used by the user form.' },
  { id: 'MANAGE_ROLES', label: 'Manage roles', category: 'Administration', description: 'Create, edit and delete roles and their permissions.' },
  { id: 'MANAGE_DEPARTMENTS', label: 'Manage departments', category: 'Administration', description: 'Create and edit departments.' },
  { id: 'MANAGE_SETTINGS', label: 'Manage settings', category: 'Administration', description: 'System settings: work tracking and work reports, and the dashboard Quarterly Report (company project and task totals; its invoice revenue also needs View invoices or Manage invoices).' },
  { id: 'VIEW_INFRASTRUCTURE', label: 'View infrastructure', category: 'Administration', description: 'Read-only infrastructure: the domain list and domain details, the infrastructure summary, and domain expiry notifications, within your projects. Grants no changes.' },
  { id: 'MANAGE_INFRASTRUCTURE', label: 'Manage infrastructure', category: 'Administration', description: 'Servers, domains and credentials. Includes the read access of View infrastructure.' },
  { id: 'MANAGE_BACKUPS', label: 'Manage backups', category: 'Administration', description: 'Create, download and restore system backups.' },
];

export const KNOWN_PERMISSIONS: readonly string[] = PERMISSION_DEFINITIONS.map((p) => p.id);

export type KnownPermission = string;

const KNOWN_PERMISSION_SET: ReadonlySet<string> = new Set(KNOWN_PERMISSIONS);

export const isKnownPermission = (value: string): value is KnownPermission => KNOWN_PERMISSION_SET.has(value);

/**
 * The only permissions the CLIENT role may hold (client portal users). Staff permissions are
 * refused when the CLIENT role is created or edited (RolesService), and ignored for CLIENT users
 * when access is resolved (role-access.util: getActiveRolePermissions / getEffectiveAccess), so a
 * CLIENT never gains staff access through role data. Client portal routes are authorized by
 * @ClientAccess, not by these permissions.
 */
export const CLIENT_ROLE_ALLOWED_PERMISSIONS = ['VIEW_DASHBOARD'] as const;

const CLIENT_ROLE_ALLOWED_SET: ReadonlySet<string> = new Set(CLIENT_ROLE_ALLOWED_PERMISSIONS);

export const isClientRoleAllowedPermission = (value: string): boolean => CLIENT_ROLE_ALLOWED_SET.has(String(value).toUpperCase());

/** Permission that controls role management (backend guards and the frontend Roles page). */
export const ROLE_MANAGEMENT_PERMISSION = 'MANAGE_ROLES';

/**
 * Credential Vault permissions. Only super admins may grant or revoke them: through role
 * create/update (RolesService) and through user role assignment (UsersService).
 */
export const CREDENTIAL_PERMISSIONS = ['MANAGE_CREDENTIALS', 'REVEAL_CREDENTIALS', 'VIEW_CREDENTIAL_AUDIT'] as const;

const CREDENTIAL_PERMISSION_SET: ReadonlySet<string> = new Set(CREDENTIAL_PERMISSIONS);

export const isCredentialPermission = (value: string): boolean => CREDENTIAL_PERMISSION_SET.has(String(value).toUpperCase());

/** Credential permissions (upper-cased, unique) in a role's stored permissions; [] for non-arrays. */
export const credentialPermissionsIn = (permissions: unknown): string[] =>
  Array.isArray(permissions)
    ? [...new Set(permissions.filter((p): p is string => typeof p === 'string').map((p) => p.toUpperCase()).filter(isCredentialPermission))]
    : [];

/**
 * Invoice and invoice-payment access.
 * - Read (list, details, PDF/receipt download, analytics, next number, payments, receipts): VIEW_INVOICES or
 *   MANAGE_INVOICES, explicitly assigned. RBAC Phase 6.5 retired the legacy VIEW_LEADS implication: VIEW_LEADS
 *   is a leads permission only and grants no invoice or payment access.
 * - Write (create, edit, delete, preview, email, payments, secure links): MANAGE_INVOICES only.
 */
export const INVOICE_READ_PERMISSIONS = ['MANAGE_INVOICES', 'VIEW_INVOICES'] as const;
export const INVOICE_WRITE_PERMISSIONS = ['MANAGE_INVOICES'] as const;

/**
 * Dashboard Quarterly Report (RBAC Phase 6.7): the report needs MANAGE_SETTINGS; its invoice revenue figure is
 * computed and returned only when the user can also read invoices (INVOICE_READ_PERMISSIONS). Without invoice
 * read access the revenue is null and no invoice query runs.
 */
export const QUARTERLY_REPORT_PERMISSION = 'MANAGE_SETTINGS';

/**
 * Infrastructure reads (RBAC Phase 6.7): the domain list, domain details and the infrastructure summary need
 * VIEW_INFRASTRUCTURE or MANAGE_INFRASTRUCTURE (manage includes view, as for the other features), then the
 * existing project scope of InfrastructureService applies. Writes keep requiring MANAGE_INFRASTRUCTURE.
 * Server records and credential metadata keep their own rules (credential-access.util).
 */
export const INFRASTRUCTURE_READ_PERMISSIONS = ['VIEW_INFRASTRUCTURE', 'MANAGE_INFRASTRUCTURE'] as const;

/**
 * Lead and proposal conversion (RBAC Phase 6.7): converting creates a client (when needed) and a project, so it
 * needs BOTH MANAGE_CLIENTS and MANAGE_PROJECTS, on top of the route's own lead/proposal permission and the
 * record scope of the service.
 */
export const CONVERSION_REQUIRED_PERMISSIONS = ['MANAGE_CLIENTS', 'MANAGE_PROJECTS'] as const;

/**
 * Proposal access (Proposal Builder Phase 0).
 * - Read (list, details, PDF download): VIEW_PROPOSALS or MANAGE_PROPOSALS, explicitly assigned.
 * - Write (create, edit, delete, live preview, send, convert to project): MANAGE_PROPOSALS only.
 * RBAC Phase 6.6 retired the legacy VIEW_LEADS implication (VIEW_LEADS is a leads permission only).
 * CLIENT users reach only the list, details and PDF download (@ClientAccess), scoped to their own client's
 * proposals that are not drafts (ProposalsService).
 */
export const PROPOSAL_READ_PERMISSIONS = ['VIEW_PROPOSALS', 'MANAGE_PROPOSALS'] as const;
export const PROPOSAL_WRITE_PERMISSIONS = ['MANAGE_PROPOSALS'] as const;

/**
 * Proposal templates (Proposal Template Management).
 * - Management (list, read drafts and versions, edit, publish, activate, archive, delete): MANAGE_PROPOSAL_TEMPLATES only.
 *   MANAGE_PROPOSALS is deliberately not enough: SALES_MANAGER holds it and must not rewrite company-wide templates.
 * - Active template options and service lookup (no content): proposal writers or template managers.
 * No route is client-accessible.
 */
export const PROPOSAL_TEMPLATE_MANAGE_PERMISSION = 'MANAGE_PROPOSAL_TEMPLATES';
export const PROPOSAL_TEMPLATE_OPTION_PERMISSIONS = [...PROPOSAL_WRITE_PERMISSIONS, PROPOSAL_TEMPLATE_MANAGE_PERMISSION] as const;

/** Invoice templates and their services: every read and write needs MANAGE_INVOICES (no read-only alternative). */
export const INVOICE_TEMPLATE_PERMISSION = 'MANAGE_INVOICES';

/**
 * Holidays (Work Tracker > Holidays): every staff user may read them (client-portal users never); adding, editing and
 * deleting need this permission, granted to any role through Role Management.
 */
export const HOLIDAY_MANAGE_PERMISSION = 'MANAGE_HOLIDAYS';

/**
 * Leave (Work Tracker > Leave): every staff user applies for, lists and cancels their OWN pending leave (Desktop
 * Tracker, no permission); viewing everyone's leave, approving, rejecting, cancelling and adding leave need this.
 */
export const LEAVE_MANAGE_PERMISSION = 'MANAGE_LEAVE';

export const BUILT_IN_ROLE_NAMES = [
  'SUPER_ADMIN',
  'ADMIN',
  'PROJECT_MANAGER',
  'TEAM_MEMBER',
  'SALES_MANAGER',
  'SALES_EXECUTIVE',
  'CLIENT',
  'SEO_MANAGER',
  'SEO_EXECUTIVE',
] as const;

const BUILT_IN_ROLE_SET: ReadonlySet<string> = new Set(BUILT_IN_ROLE_NAMES);

/** True for built-in role names (case-insensitive, like the roles.name collation). */
export const isBuiltInRoleName = (name: string | null | undefined): boolean =>
  !!name && BUILT_IN_ROLE_SET.has(String(name).trim().toUpperCase());

/**
 * Privileged built-in roles: only super admins may assign them, or change the role of a
 * user who holds one (UsersService). Names are immutable built-ins, so name checks are safe.
 */
export const PRIVILEGED_ROLE_NAMES = ['SUPER_ADMIN', 'ADMIN'] as const;

const PRIVILEGED_ROLE_SET: ReadonlySet<string> = new Set(PRIVILEGED_ROLE_NAMES);

export const isPrivilegedRoleName = (name: string | null | undefined): boolean =>
  !!name && PRIVILEGED_ROLE_SET.has(String(name).trim().toUpperCase());
