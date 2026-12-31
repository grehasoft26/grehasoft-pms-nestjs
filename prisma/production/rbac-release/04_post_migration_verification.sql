-- =====================================================================================
-- RBAC & Dynamic Dashboard release: 04 POST-MIGRATION VERIFICATION (read-only)
--
-- Run in Hostinger phpMyAdmin on the production database right AFTER 02 (and after 03 if it was run).
-- It changes nothing. Result sets:
--   B  leads.created_by_id (02)                  -> every row OK or INFO (same checks as lead-created-by/03)
--   I  role and role-assignment integrity         -> every row OK
--   G  Phase 6.4 grants (03)                       -> only if 03 was run: compare with the comments
--   L  every role's permissions after the release -> compare with 01 result set C
-- Any 'FAIL': see README.md, "If verification fails".
-- =====================================================================================

-- ---------------------------------------------------------------- B. lead creator column
SELECT * FROM (
SELECT 'B01 leads.created_by_id is a nullable signed INT' AS check_name,
       COALESCE(MAX(CONCAT(COLUMN_TYPE, ' nullable=', IS_NULLABLE, ' default=', COALESCE(COLUMN_DEFAULT, 'NULL'))), 'missing') AS actual,
       'int(11) nullable=YES default=NULL' AS expected,
       IF(SUM(DATA_TYPE = 'int' AND COLUMN_TYPE NOT LIKE '%unsigned%' AND IS_NULLABLE = 'YES'
              AND (COLUMN_DEFAULT IS NULL OR COLUMN_DEFAULT = 'NULL')) = 1, 'OK', 'FAIL') AS status
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id'
UNION ALL
SELECT 'B02 index leads_created_by_id_idx on created_by_id (non-unique)',
       COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, ' non_unique=', NON_UNIQUE)), 'missing'), 'created_by_id non_unique=1',
       IF(COUNT(*) = 1 AND MAX(COLUMN_NAME) = 'created_by_id' AND MAX(NON_UNIQUE) = 1, 'OK', 'FAIL')
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND INDEX_NAME = 'leads_created_by_id_idx'
UNION ALL
SELECT 'B03 foreign key leads_created_by_id_fkey -> users, RESTRICT / CASCADE',
       COALESCE(MAX(CONCAT(REFERENCED_TABLE_NAME, ' delete=', DELETE_RULE, ' update=', UPDATE_RULE)), 'missing'),
       'users delete=RESTRICT update=CASCADE',
       IF(MAX(REFERENCED_TABLE_NAME) = 'users' AND MAX(DELETE_RULE) = 'RESTRICT' AND MAX(UPDATE_RULE) = 'CASCADE', 'OK', 'FAIL')
  FROM information_schema.REFERENTIAL_CONSTRAINTS
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'leads_created_by_id_fkey'
UNION ALL
SELECT 'B04 foreign key column mapping leads.created_by_id -> users.id',
       COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, '->', REFERENCED_TABLE_NAME, '.', REFERENCED_COLUMN_NAME)), 'missing'),
       'created_by_id->users.id',
       IF(COUNT(*) = 1 AND MAX(COLUMN_NAME) = 'created_by_id' AND MAX(REFERENCED_TABLE_NAME) = 'users'
          AND MAX(REFERENCED_COLUMN_NAME) = 'id', 'OK', 'FAIL')
  FROM information_schema.KEY_COLUMN_USAGE
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND CONSTRAINT_NAME = 'leads_created_by_id_fkey'
UNION ALL
SELECT 'B05 exactly one new column, index and foreign key mention created_by_id on leads',
       CONCAT((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id'), '/',
              (SELECT COUNT(DISTINCT INDEX_NAME) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id'), '/',
              (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id' AND REFERENCED_TABLE_NAME IS NOT NULL)),
       '1/1/1',
       IF(CONCAT((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id'), '/',
                 (SELECT COUNT(DISTINCT INDEX_NAME) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id'), '/',
                 (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id' AND REFERENCED_TABLE_NAME IS NOT NULL))
          = '1/1/1', 'OK', 'FAIL')
UNION ALL
SELECT 'B06 no lead was attributed to anyone (no backfill): rows with created_by_id set',
       COUNT(*), '0 right after 02 (grows only as leads are created by the new backend)',
       IF(COUNT(*) = 0, 'OK', 'INFO: non-zero is expected only if the new backend already created leads')
  FROM `leads` WHERE created_by_id IS NOT NULL
UNION ALL
SELECT 'B07 every set created_by_id points to an existing user',
       COUNT(*), '0',
       IF(COUNT(*) = 0, 'OK', 'FAIL')
  FROM `leads` l LEFT JOIN `users` u ON u.id = l.created_by_id
 WHERE l.created_by_id IS NOT NULL AND u.id IS NULL
UNION ALL
SELECT 'B08 leads rows (must equal 01 row B09)',
       COUNT(*), 'same as 01 row 09', 'INFO'
  FROM `leads`
) AS t;

-- ---------------------------------------------------------------- I. role and role-assignment integrity
-- These must hold before and after the release (the release changes no user, user_roles row or role name).
SELECT * FROM (
SELECT 'I1 every user with a primary role has the matching user_roles row (rows missing)' AS check_name,
       COUNT(*) AS actual, '0' AS expected, IF(COUNT(*) = 0, 'OK', 'FAIL') AS status
  FROM `users` u
 WHERE u.role_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM `user_roles` ur WHERE ur.user_id = u.id AND ur.role_id = u.role_id)
UNION ALL
SELECT 'I2 no user holds the CLIENT role together with another role (CLIENT is exclusive)',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'FAIL')
  FROM (SELECT ur.user_id
          FROM `user_roles` ur
         GROUP BY ur.user_id
        HAVING SUM(ur.role_id IN (SELECT id FROM `roles` WHERE name = 'CLIENT')) > 0 AND COUNT(*) > 1) x
UNION ALL
SELECT 'I3 no duplicate (user, role) pairs in user_roles',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'FAIL')
  FROM (SELECT user_id, role_id FROM `user_roles` GROUP BY user_id, role_id HAVING COUNT(*) > 1) d
UNION ALL
SELECT 'I4 every user_roles row points to an existing user and role',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'FAIL')
  FROM `user_roles` ur
  LEFT JOIN `users` u ON u.id = ur.user_id
  LEFT JOIN `roles` r ON r.id = ur.role_id
 WHERE u.id IS NULL OR r.id IS NULL
UNION ALL
SELECT 'I5 every non-deleted role still stores a JSON array',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'FAIL')
  FROM `roles` WHERE deleted_at IS NULL AND (permissions IS NULL OR JSON_TYPE(permissions) <> 'ARRAY')
UNION ALL
SELECT 'I6 user_roles rows (INFO: must equal 01 row A9; the release adds/removes none)',
       COUNT(*), 'unchanged', 'INFO'
  FROM `user_roles`
UNION ALL
SELECT 'I7 roles rows (INFO: must equal 01 result set C row count; the release adds/removes no role)',
       COUNT(*), 'unchanged', 'INFO'
  FROM `roles`
) AS t;

-- ---------------------------------------------------------------- G. Phase 6.4 grants (only if 03 ran)
-- G1: the expected grants. Expect every value = 1 for the listed role, and is_array = 1.
SELECT name, JSON_TYPE(permissions) = 'ARRAY' AS is_array,
  JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS')           IS NOT NULL AS view_all_leads,           -- expect 1: ADMIN
  JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS')         IS NOT NULL AS view_all_clients,         -- expect 1: PROJECT_MANAGER, SEO_MANAGER
  JSON_SEARCH(permissions, 'one', 'MANAGE_ALL_PROJECT_TASKS') IS NOT NULL AS manage_all_project_tasks, -- expect 1: ADMIN, PROJECT_MANAGER
  JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_COMMENTS')   IS NOT NULL AS moderate_task_comments,   -- expect 1: ADMIN, PROJECT_MANAGER
  JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_FILES')      IS NOT NULL AS moderate_task_files,      -- expect 1: ADMIN, PROJECT_MANAGER
  JSON_SEARCH(permissions, 'one', 'REVIEW_TASKS')             IS NOT NULL AS review_tasks              -- expect 1: ADMIN, PROJECT_MANAGER
FROM roles
WHERE name IN ('ADMIN', 'PROJECT_MANAGER', 'SEO_MANAGER')
ORDER BY id;
-- (3 rows. SALES_MANAGER does not exist in production and is not a target of 03.)

-- G2: no unexpected grant. Expect 0 rows.
SELECT name, 'VIEW_ALL_LEADS' AS permission FROM roles WHERE JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS') IS NOT NULL AND name NOT IN ('ADMIN')
UNION ALL SELECT name, 'VIEW_ALL_CLIENTS' FROM roles WHERE JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS') IS NOT NULL AND name NOT IN ('PROJECT_MANAGER', 'SEO_MANAGER')
UNION ALL SELECT name, 'MANAGE_ALL_PROJECT_TASKS' FROM roles WHERE JSON_SEARCH(permissions, 'one', 'MANAGE_ALL_PROJECT_TASKS') IS NOT NULL AND name NOT IN ('ADMIN', 'PROJECT_MANAGER')
UNION ALL SELECT name, 'MODERATE_TASK_COMMENTS' FROM roles WHERE JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_COMMENTS') IS NOT NULL AND name NOT IN ('ADMIN', 'PROJECT_MANAGER')
UNION ALL SELECT name, 'MODERATE_TASK_FILES' FROM roles WHERE JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_FILES') IS NOT NULL AND name NOT IN ('ADMIN', 'PROJECT_MANAGER')
UNION ALL SELECT name, 'REVIEW_TASKS' FROM roles WHERE JSON_SEARCH(permissions, 'one', 'REVIEW_TASKS') IS NOT NULL AND name NOT IN ('ADMIN', 'PROJECT_MANAGER');
-- Note: a custom role granted one of these deliberately through Role Management also appears here; that is expected.
-- The same applies to a SALES_MANAGER role created later through Role Management and given VIEW_ALL_LEADS/VIEW_ALL_CLIENTS.

-- G3: no duplicates were created. Expect 0 rows.
SELECT r.name, jt.p, COUNT(*) AS occurrences
FROM roles r, JSON_TABLE(r.permissions, '$[*]' COLUMNS (p VARCHAR(100) PATH '$')) jt
GROUP BY r.id, r.name, jt.p
HAVING COUNT(*) > 1;

-- ---------------------------------------------------------------- L. every role after the release
-- Compare with 01 result set C. Only identifiers appended by 03 (if run) may differ; every earlier value,
-- every custom role and every role name must be unchanged.
SELECT id, name, deleted_at, updated_at, permissions FROM roles ORDER BY id;
