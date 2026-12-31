-- RBAC Phase 6.4: permission grants for built-in roles. 03: POST-VERIFICATION (read-only).

-- CHECK 1: the expected grants. Expect every value = 1 for the listed role, and is_array = 1.
SELECT name, JSON_TYPE(permissions) = 'ARRAY' AS is_array,
  JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS')           IS NOT NULL AS view_all_leads,           -- expect 1: ADMIN, SALES_MANAGER
  JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS')         IS NOT NULL AS view_all_clients,         -- expect 1: PROJECT_MANAGER, SALES_MANAGER, SEO_MANAGER
  JSON_SEARCH(permissions, 'one', 'MANAGE_ALL_PROJECT_TASKS') IS NOT NULL AS manage_all_project_tasks, -- expect 1: ADMIN, PROJECT_MANAGER
  JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_COMMENTS')   IS NOT NULL AS moderate_task_comments,   -- expect 1: ADMIN, PROJECT_MANAGER
  JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_FILES')      IS NOT NULL AS moderate_task_files,      -- expect 1: ADMIN, PROJECT_MANAGER
  JSON_SEARCH(permissions, 'one', 'REVIEW_TASKS')             IS NOT NULL AS review_tasks              -- expect 1: ADMIN, PROJECT_MANAGER
FROM roles
WHERE name IN ('ADMIN', 'PROJECT_MANAGER', 'SALES_MANAGER', 'SEO_MANAGER')
ORDER BY id;

-- CHECK 2: no unexpected grant. Expect 0 rows.
SELECT name, 'VIEW_ALL_LEADS' AS permission FROM roles WHERE JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS') IS NOT NULL AND name NOT IN ('ADMIN', 'SALES_MANAGER')
UNION ALL SELECT name, 'VIEW_ALL_CLIENTS' FROM roles WHERE JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS') IS NOT NULL AND name NOT IN ('PROJECT_MANAGER', 'SALES_MANAGER', 'SEO_MANAGER')
UNION ALL SELECT name, 'MANAGE_ALL_PROJECT_TASKS' FROM roles WHERE JSON_SEARCH(permissions, 'one', 'MANAGE_ALL_PROJECT_TASKS') IS NOT NULL AND name NOT IN ('ADMIN', 'PROJECT_MANAGER')
UNION ALL SELECT name, 'MODERATE_TASK_COMMENTS' FROM roles WHERE JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_COMMENTS') IS NOT NULL AND name NOT IN ('ADMIN', 'PROJECT_MANAGER')
UNION ALL SELECT name, 'MODERATE_TASK_FILES' FROM roles WHERE JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_FILES') IS NOT NULL AND name NOT IN ('ADMIN', 'PROJECT_MANAGER')
UNION ALL SELECT name, 'REVIEW_TASKS' FROM roles WHERE JSON_SEARCH(permissions, 'one', 'REVIEW_TASKS') IS NOT NULL AND name NOT IN ('ADMIN', 'PROJECT_MANAGER');
-- Note: a custom role granted one of these deliberately through Role Management also appears here; that is expected.

-- CHECK 3: no duplicates were created. Expect 0 rows.
SELECT r.name, jt.p, COUNT(*) AS occurrences
FROM roles r, JSON_TABLE(r.permissions, '$[*]' COLUMNS (p VARCHAR(100) PATH '$')) jt
GROUP BY r.id, r.name, jt.p
HAVING COUNT(*) > 1;

-- CHECK 4: every role's permissions after the change; compare with the saved 01 CHECK 3 output.
-- Only the listed identifiers should have been appended; every earlier value must be unchanged.
SELECT id, name, deleted_at, updated_at, permissions FROM roles ORDER BY id;
