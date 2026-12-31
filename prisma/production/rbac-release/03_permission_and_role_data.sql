-- =====================================================================================
-- RBAC & Dynamic Dashboard release: 03 PERMISSION AND ROLE DATA (OPTIONAL, needs a go decision)
--
-- WHAT: the Phase 6.4 behaviour-preserving grants. The Phase 6.4 backend replaced role-name rules
-- (e.g. "PROJECT_MANAGER may delete any task") with six catalogue permissions. No role holds them
-- until granted. This script appends them to the three EXISTING production roles that had the matching
-- behaviour, so those users keep exactly what they had before:
--   ADMIN            VIEW_ALL_LEADS, MANAGE_ALL_PROJECT_TASKS, MODERATE_TASK_COMMENTS, MODERATE_TASK_FILES, REVIEW_TASKS
--   PROJECT_MANAGER  VIEW_ALL_CLIENTS, MANAGE_ALL_PROJECT_TASKS, MODERATE_TASK_COMMENTS, MODERATE_TASK_FILES, REVIEW_TASKS
--   SEO_MANAGER      VIEW_ALL_CLIENTS
--
-- SALES_MANAGER: production has no SALES_MANAGER role (it was never created), so this script neither
-- creates it nor grants anything to it. The Phase 6.4 mapping's SALES_MANAGER grants (VIEW_ALL_LEADS,
-- VIEW_ALL_CLIENTS) were removed from this production script on purpose. If a SALES_MANAGER role is
-- created later through Role Management, choose its permissions there (VIEW_ALL_LEADS for every lead,
-- VIEW_ALL_CLIENTS for the full client picker); nothing in this package touches it.
-- The mapping was required by the approved Phase 6.4 brief ("Prepare a separate permission-grant
-- mapping for existing built-in roles so their current behaviour can be preserved ... without applying
-- them"). It is ADDITIVE ONLY: it appends identifiers to roles.permissions; it removes nothing, changes
-- no user, no user_roles row, no custom role, and no other role. It creates and renames no role.
--
-- DECISION: run it only if the business wants those three roles to keep their pre-release behaviour.
-- If it is NOT run, after the deployment those roles lose: the all-lead proposal picker (ADMIN),
-- the full client picker list (PROJECT_MANAGER, SEO_MANAGER), editing/deleting any task in their projects, moderating others' task
-- comments/files, and task-file reviews. Super admins are unaffected (system bypass).
--
-- NOT included on purpose (approved Phase 6.5-6.7 decisions: no automatic replacement grants):
-- VIEW_PROPOSALS/MANAGE_PROPOSALS for VIEW_LEADS holders, VIEW_INVOICES, VIEW_EXPENSES, MANAGE_EXPENSES,
-- MANAGE_CLIENTS/MANAGE_PROJECTS for conversion, VIEW_INFRASTRUCTURE, VIEW_DASHBOARD. Review 01 section E
-- and grant those through Role Management if needed.
--
-- WHEN: in the same maintenance window as the backend deployment (straight after it), or before it
-- (the currently deployed backend ignores unknown identifiers; its role screens show them as unknown).
-- Run only after 01 passed and its result sets C and D were saved.
--
-- Statements identical to prisma/production/rbac-phase64-permission-grants/02-grants.sql (22/22 checks
-- passed on a throwaway MariaDB 12.3.4), minus its two SALES_MANAGER statements. Re-run safe: each
-- statement appends one permission to one role only if the role is not deleted, stores a JSON array, and
-- does not already hold it. A role that is missing simply matches no row: no statement can fail because a
-- role does not exist, so the transaction cannot stop half-way for that reason.
-- Expected affected rows on a first run: 11 in total (ADMIN 5, PROJECT_MANAGER 5, SEO_MANAGER 1),
-- fewer if some grants already exist. More than 11 is impossible (each statement matches at most the one
-- non-deleted role of that name).
-- =====================================================================================

START TRANSACTION;

-- ADMIN: all-lead proposal picker; task manager powers and task-file reviews (previously by role name)
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'VIEW_ALL_LEADS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'ADMIN' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'MANAGE_ALL_PROJECT_TASKS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'ADMIN' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'MANAGE_ALL_PROJECT_TASKS') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'MODERATE_TASK_COMMENTS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'ADMIN' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_COMMENTS') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'MODERATE_TASK_FILES'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'ADMIN' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_FILES') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'REVIEW_TASKS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'ADMIN' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'REVIEW_TASKS') IS NULL;

-- PROJECT_MANAGER: full client picker list; task manager powers and task-file reviews
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'VIEW_ALL_CLIENTS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'PROJECT_MANAGER' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'MANAGE_ALL_PROJECT_TASKS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'PROJECT_MANAGER' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'MANAGE_ALL_PROJECT_TASKS') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'MODERATE_TASK_COMMENTS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'PROJECT_MANAGER' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_COMMENTS') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'MODERATE_TASK_FILES'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'PROJECT_MANAGER' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_FILES') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'REVIEW_TASKS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'PROJECT_MANAGER' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'REVIEW_TASKS') IS NULL;

-- SEO_MANAGER: full client picker list
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'VIEW_ALL_CLIENTS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'SEO_MANAGER' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS') IS NULL;

COMMIT;
