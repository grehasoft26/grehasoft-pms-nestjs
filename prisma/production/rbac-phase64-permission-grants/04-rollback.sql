-- RBAC Phase 6.4: permission grants for built-in roles. 04: ROLLBACK.
-- Removes ONLY the identifiers 02 appended, ONLY from the four roles 02 changed.
-- Every other permission and role is untouched. Re-run safe (no-op when the value is absent).
-- WARNING: if someone has since granted one of these identifiers to these roles on purpose through
-- Role Management, this also removes it. Compare with the saved 01 CHECK 3 output first.
-- Rolling back while the Phase 6.4 backend is deployed removes these roles' manager behaviour
-- (all leads, full client list, task manager powers, task-file reviews).

START TRANSACTION;

-- One statement per (role, permission). JSON_SEARCH returns the path of the one occurrence.
UPDATE roles SET permissions = JSON_REMOVE(permissions, JSON_UNQUOTE(JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS'))), updated_at = CURRENT_TIMESTAMP(3)
WHERE name IN ('ADMIN', 'SALES_MANAGER') AND JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS') IS NOT NULL;

UPDATE roles SET permissions = JSON_REMOVE(permissions, JSON_UNQUOTE(JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS'))), updated_at = CURRENT_TIMESTAMP(3)
WHERE name IN ('PROJECT_MANAGER', 'SALES_MANAGER', 'SEO_MANAGER') AND JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS') IS NOT NULL;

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
WHERE name IN ('ADMIN', 'PROJECT_MANAGER', 'SALES_MANAGER', 'SEO_MANAGER')
  AND (JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS') IS NOT NULL OR JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS') IS NOT NULL
    OR JSON_SEARCH(permissions, 'one', 'MANAGE_ALL_PROJECT_TASKS') IS NOT NULL OR JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_COMMENTS') IS NOT NULL
    OR JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_FILES') IS NOT NULL OR JSON_SEARCH(permissions, 'one', 'REVIEW_TASKS') IS NOT NULL);
