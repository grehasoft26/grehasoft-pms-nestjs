-- RBAC Phase 6.4: permission grants for built-in roles. 01: PRE-CHECKS (read-only).
-- Run in phpMyAdmin on the production database. Changes nothing.
-- SAVE THE OUTPUT OF CHECK 3: it is the record of every role's permissions before 02 runs.

-- CHECK 1: server version. Expect MariaDB 10.5 or later (production: 12.3.x).
SELECT VERSION() AS server_version;

-- CHECK 2: the four target roles exist, are not deleted, and store a JSON array.
-- Expect 4 rows, each with is_deleted = 0 and json_type = 'ARRAY'.
-- If a role is missing, renamed or deleted, STOP and review the mapping in README.md.
SELECT id, name, deleted_at IS NOT NULL AS is_deleted, JSON_TYPE(permissions) AS json_type
FROM roles
WHERE name IN ('ADMIN', 'PROJECT_MANAGER', 'SALES_MANAGER', 'SEO_MANAGER')
ORDER BY id;

-- CHECK 3: baseline of every role's permissions (save this output).
SELECT id, name, deleted_at, updated_at, permissions
FROM roles
ORDER BY id;

-- CHECK 4: which of the six new permissions each role already holds (expect all 0 before 02 runs).
SELECT id, name,
  JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS')           IS NOT NULL AS has_view_all_leads,
  JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS')         IS NOT NULL AS has_view_all_clients,
  JSON_SEARCH(permissions, 'one', 'MANAGE_ALL_PROJECT_TASKS') IS NOT NULL AS has_manage_all_project_tasks,
  JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_COMMENTS')   IS NOT NULL AS has_moderate_task_comments,
  JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_FILES')      IS NOT NULL AS has_moderate_task_files,
  JSON_SEARCH(permissions, 'one', 'REVIEW_TASKS')             IS NOT NULL AS has_review_tasks
FROM roles
ORDER BY id;

-- CHECK 5: how many active users each target role reaches (primary or secondary), for the change record.
SELECT r.name,
  (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id AND u.deleted_at IS NULL) AS primary_users,
  (SELECT COUNT(*) FROM user_roles ur JOIN users u ON u.id = ur.user_id
     WHERE ur.role_id = r.id AND u.deleted_at IS NULL) AS user_roles_rows
FROM roles r
WHERE r.name IN ('ADMIN', 'PROJECT_MANAGER', 'SALES_MANAGER', 'SEO_MANAGER')
ORDER BY r.id;
