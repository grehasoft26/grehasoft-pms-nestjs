-- =====================================================================================
-- RBAC & Dynamic Dashboard release: 05a ROLLBACK of 03 (Phase 6.4 role grants) - only if 03 was run
--
-- Usually NOT needed. Rolling the application back means redeploying the previous backend/frontend;
-- the previous backend ignores these identifiers, so they can simply stay. Run this only if the business
-- explicitly wants the three roles' stored permissions restored to the 01 result set C baseline.
--
-- Removes ONLY the identifiers 03 appended, ONLY from the three roles 03 changed (ADMIN, PROJECT_MANAGER,
-- SEO_MANAGER). It never touches SALES_MANAGER: production has no such role, and if one is created later
-- through Role Management its permissions are a deliberate choice, not something 03 added. Every other permission,
-- role, user and user_roles row is untouched. Re-run safe (no-op when the value is absent).
-- WARNING: if someone has since granted one of these identifiers to these roles ON PURPOSE through Role
-- Management, this also removes it. Compare with the saved 01 result set C first.
-- WARNING: running it while the new backend is deployed removes those roles' manager behaviour
-- (all-lead proposal picker, full client list, task manager powers, task-file reviews).
-- Statements identical to prisma/production/rbac-phase64-permission-grants/04-rollback.sql, with
-- SALES_MANAGER removed from every role list.
-- =====================================================================================

START TRANSACTION;

-- One statement per (role, permission). JSON_SEARCH returns the path of the one occurrence.
UPDATE roles SET permissions = JSON_REMOVE(permissions, JSON_UNQUOTE(JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS'))), updated_at = CURRENT_TIMESTAMP(3)
WHERE name IN ('ADMIN') AND JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS') IS NOT NULL;

UPDATE roles SET permissions = JSON_REMOVE(permissions, JSON_UNQUOTE(JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS'))), updated_at = CURRENT_TIMESTAMP(3)
WHERE name IN ('PROJECT_MANAGER', 'SEO_MANAGER') AND JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS') IS NOT NULL;

UPDATE roles SET permissions = JSON_REMOVE(permissions, JSON_UNQUOTE(JSON_SEARCH(permissions, 'one', 'MANAGE_ALL_PROJECT_TASKS'))), updated_at = CURRENT_TIMESTAMP(3)
WHERE name IN ('ADMIN', 'PROJECT_MANAGER') AND JSON_SEARCH(permissions, 'one', 'MANAGE_ALL_PROJECT_TASKS') IS NOT NULL;

UPDATE roles SET permissions = JSON_REMOVE(permissions, JSON_UNQUOTE(JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_COMMENTS'))), updated_at = CURRENT_TIMESTAMP(3)
WHERE name IN ('ADMIN', 'PROJECT_MANAGER') AND JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_COMMENTS') IS NOT NULL;

UPDATE roles SET permissions = JSON_REMOVE(permissions, JSON_UNQUOTE(JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_FILES'))), updated_at = CURRENT_TIMESTAMP(3)
WHERE name IN ('ADMIN', 'PROJECT_MANAGER') AND JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_FILES') IS NOT NULL;

UPDATE roles SET permissions = JSON_REMOVE(permissions, JSON_UNQUOTE(JSON_SEARCH(permissions, 'one', 'REVIEW_TASKS'))), updated_at = CURRENT_TIMESTAMP(3)
WHERE name IN ('ADMIN', 'PROJECT_MANAGER') AND JSON_SEARCH(permissions, 'one', 'REVIEW_TASKS') IS NOT NULL;

COMMIT;

-- Verify: expect 0 rows.
SELECT name FROM roles
WHERE name IN ('ADMIN', 'PROJECT_MANAGER', 'SEO_MANAGER')
  AND (JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS') IS NOT NULL OR JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS') IS NOT NULL
    OR JSON_SEARCH(permissions, 'one', 'MANAGE_ALL_PROJECT_TASKS') IS NOT NULL OR JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_COMMENTS') IS NOT NULL
    OR JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_FILES') IS NOT NULL OR JSON_SEARCH(permissions, 'one', 'REVIEW_TASKS') IS NOT NULL);
