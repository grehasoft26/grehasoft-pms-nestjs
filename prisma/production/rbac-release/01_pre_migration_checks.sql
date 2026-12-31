-- =====================================================================================
-- RBAC & Dynamic Dashboard release: 01 PRE-MIGRATION CHECKS (read-only)
--
-- Run in Hostinger phpMyAdmin on the production database BEFORE 02 and 03.
-- It changes nothing. It returns several result sets (structure, counts, role permissions; no user
-- personal data). SAVE THE WHOLE OUTPUT: result set C is the baseline of every role's permissions.
--
--   A  Prerequisites from EARLIER releases (must already be in production)   -> every row OK
--   B  Lead creator column (02): go/no-go                                     -> every row OK or INFO
--   C  Baseline of every role's permissions (save it)                         -> listing
--   D  Optional Phase 6.4 grants (03): target roles and current holdings      -> review
--      (targets: ADMIN, PROJECT_MANAGER, SEO_MANAGER. SALES_MANAGER is OPTIONAL: production has none,
--       03 neither creates it nor grants to it; it may be created later through Role Management)
--   E  Behaviour-change impact (Phases 6.5-6.7, no SQL change): which roles   -> review with the
--      rely on a rule that the new backend removes                               business owner
--
-- Any 'STOP' row: do not continue. See README.md, "If a check says STOP".
-- Sections B and D reuse prisma/production/lead-created-by/01 and rbac-phase64-permission-grants/01
-- (tested on a throwaway MariaDB 12.3.4 built from the production structure dump).
-- =====================================================================================

-- ---------------------------------------------------------------- A. prerequisites (earlier releases)
-- The new backend also uses these. They were released before (multi-role 2026-12-21, employee code,
-- proposal templates). If one is missing, that earlier release's own package
-- (prisma/production/multi-role-user-roles, employee-code, proposal-templates) was not applied: STOP.
SELECT * FROM (
SELECT 'A1 server is MariaDB 12.3.x (production: 12.3.4-MariaDB-log)' AS check_name, VERSION() AS actual,
       IF(VERSION() LIKE '12.3.%' AND VERSION() LIKE '%MariaDB%', 'OK', 'STOP: unexpected database engine or version') AS status
UNION ALL
SELECT 'A2 table user_roles exists (multi-role release)',
       COUNT(*), IF(COUNT(*) = 1, 'OK', 'STOP: user_roles missing')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_roles'
UNION ALL
SELECT 'A3 unique key user_roles_user_id_role_id_key exists',
       COUNT(DISTINCT INDEX_NAME), IF(COUNT(DISTINCT INDEX_NAME) = 1, 'OK', 'STOP')
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_roles' AND INDEX_NAME = 'user_roles_user_id_role_id_key'
UNION ALL
SELECT 'A4 column users.employee_code exists (employee code release)',
       COUNT(*), IF(COUNT(*) = 1, 'OK', 'STOP: users.employee_code missing')
  FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'employee_code'
UNION ALL
SELECT 'A5 tables proposal_templates and proposal_template_versions exist (proposal templates release)',
       COUNT(*), IF(COUNT(*) = 2, 'OK', 'STOP: proposal template tables missing')
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('proposal_templates', 'proposal_template_versions')
UNION ALL
SELECT 'A6 table roles exists with a permissions column',
       COUNT(*), IF(COUNT(*) = 1, 'OK', 'STOP')
  FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'roles' AND COLUMN_NAME = 'permissions'
UNION ALL
SELECT 'A7 every non-deleted role stores its permissions as a JSON array (rows that do not)',
       COUNT(*), IF(COUNT(*) = 0, 'OK', 'STOP: a role has non-array permissions; review before 03')
  FROM `roles` WHERE deleted_at IS NULL AND (permissions IS NULL OR JSON_TYPE(permissions) <> 'ARRAY')
UNION ALL
SELECT 'A8 every user with a primary role has the matching user_roles row (rows missing)',
       COUNT(*), IF(COUNT(*) = 0, 'OK', 'STOP: user_roles does not mirror users.role_id')
  FROM `users` u
 WHERE u.role_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM `user_roles` ur WHERE ur.user_id = u.id AND ur.role_id = u.role_id)
UNION ALL
SELECT 'A9 user_roles rows (baseline; 04 row I6 must show the same number)',
       COUNT(*), 'INFO'
  FROM `user_roles`
) AS t;

-- ---------------------------------------------------------------- B. lead creator column (for 02)
SELECT * FROM (
SELECT 'B02 leads exists and is InnoDB' AS check_name,
       COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', ENGINE)), 'missing') AS actual, 'leads=InnoDB' AS expected,
       IF(SUM(ENGINE = 'InnoDB') = 1, 'OK', 'STOP') AS status
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads'
UNION ALL
SELECT 'B03 users exists and is InnoDB (foreign key target)',
       COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', ENGINE)), 'missing'), 'users=InnoDB',
       IF(SUM(ENGINE = 'InnoDB') = 1, 'OK', 'STOP')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'
UNION ALL
SELECT 'B04 users.id is a signed INT primary key (the foreign key needs the same type)',
       COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, '=', COLUMN_TYPE, ' ', COLUMN_KEY)), 'missing'),
       'id=int(11) PRI (any signed int display)',
       IF(SUM(DATA_TYPE = 'int' AND COLUMN_TYPE NOT LIKE '%unsigned%' AND COLUMN_KEY = 'PRI') = 1, 'OK', 'STOP')
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'id'
UNION ALL
SELECT 'B05 leads.created_by_id does not exist yet',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'STOP: leads.created_by_id already exists (see README)')
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id'
UNION ALL
SELECT 'B06 index name leads_created_by_id_idx is free',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'STOP: index leads_created_by_id_idx already exists')
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND INDEX_NAME = 'leads_created_by_id_idx'
UNION ALL
SELECT 'B07 constraint name leads_created_by_id_fkey is free',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'STOP: constraint leads_created_by_id_fkey already exists')
  FROM information_schema.TABLE_CONSTRAINTS
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'leads_created_by_id_fkey'
UNION ALL
SELECT 'B08 foreign key checks are ON in this session',
       @@SESSION.foreign_key_checks, '1',
       IF(@@SESSION.foreign_key_checks = 1, 'OK', 'STOP: foreign_key_checks is OFF')
UNION ALL
SELECT 'B09 leads rows (baseline; 04 row B08 must show the same number)',
       COUNT(*), 'any', 'INFO'
  FROM `leads`
UNION ALL
SELECT 'B10 leads rows with at least one assignment (they stay visible to their assignees)',
       COUNT(*), 'any', 'INFO'
  FROM `leads` l WHERE EXISTS (SELECT 1 FROM `lead_assignments` a WHERE a.lead_id = l.id)
) AS t;

-- ---------------------------------------------------------------- C. baseline of every role (SAVE IT)
SELECT id, name, deleted_at, updated_at, permissions
FROM roles
ORDER BY id;

-- ---------------------------------------------------------------- D. optional Phase 6.4 grants (for 03)
-- D1: the three target roles of 03 exist, are not deleted, and store a JSON array.
-- Expect 3 rows (ADMIN, PROJECT_MANAGER, SEO_MANAGER), each with is_deleted = 0 and json_type = 'ARRAY'.
-- Missing/renamed/deleted: 03 skips that role safely (0 rows), but review the decision before running 03.
SELECT id, name, deleted_at IS NOT NULL AS is_deleted, JSON_TYPE(permissions) AS json_type
FROM roles
WHERE name IN ('ADMIN', 'PROJECT_MANAGER', 'SEO_MANAGER')
ORDER BY id;

-- D2: which of the six Phase 6.4 permissions each role already holds (expect all 0 before 03 runs).
SELECT id, name,
  JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS')           IS NOT NULL AS has_view_all_leads,
  JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS')         IS NOT NULL AS has_view_all_clients,
  JSON_SEARCH(permissions, 'one', 'MANAGE_ALL_PROJECT_TASKS') IS NOT NULL AS has_manage_all_project_tasks,
  JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_COMMENTS')   IS NOT NULL AS has_moderate_task_comments,
  JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_FILES')      IS NOT NULL AS has_moderate_task_files,
  JSON_SEARCH(permissions, 'one', 'REVIEW_TASKS')             IS NOT NULL AS has_review_tasks
FROM roles
ORDER BY id;

-- D3: how many active users each target role reaches (primary or secondary), for the change record.
SELECT r.name,
  (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id AND u.deleted_at IS NULL) AS primary_users,
  (SELECT COUNT(*) FROM user_roles ur JOIN users u ON u.id = ur.user_id
     WHERE ur.role_id = r.id AND u.deleted_at IS NULL) AS user_roles_rows
FROM roles r
WHERE r.name IN ('ADMIN', 'PROJECT_MANAGER', 'SEO_MANAGER')
ORDER BY r.id;

-- D4: SALES_MANAGER is OPTIONAL (information only, never a STOP). Production has never had this role;
-- 03 does not create it and grants it nothing. It may be created later through Role Management, where
-- an administrator chooses its permissions (e.g. VIEW_ALL_LEADS for every lead, VIEW_ALL_CLIENTS for the
-- full client picker). Expected today: 0. If it shows 1, the role was created since: 03 still leaves it
-- untouched; give it its permissions through Role Management.
SELECT 'D4 SALES_MANAGER role present (optional; 03 never touches it)' AS check_name,
       COUNT(*) AS actual, 'INFO' AS status
  FROM roles WHERE name = 'SALES_MANAGER' AND deleted_at IS NULL;

-- ---------------------------------------------------------------- E. behaviour-change impact (review only)
-- The new backend removes these implicit rules ON PURPOSE (approved Phases 6.5-6.7). No SQL in this
-- package changes them: if a listed role should keep the access, an administrator grants the explicit
-- permission through Role Management after the deployment (see README.md, "Behaviour changes").
-- One row per non-deleted role; 1 = that role is affected by the change in that column.
SELECT id, name,
  -- 6.6: proposals need VIEW_PROPOSALS or MANAGE_PROPOSALS (VIEW_LEADS no longer opens them)
  (JSON_SEARCH(permissions, 'one', 'VIEW_LEADS') IS NOT NULL
   AND JSON_SEARCH(permissions, 'one', 'VIEW_PROPOSALS') IS NULL
   AND JSON_SEARCH(permissions, 'one', 'MANAGE_PROPOSALS') IS NULL)            AS loses_proposals_via_view_leads,
  -- 6.5: invoices/payments need VIEW_INVOICES or MANAGE_INVOICES (VIEW_LEADS no longer opens them)
  (JSON_SEARCH(permissions, 'one', 'VIEW_LEADS') IS NOT NULL
   AND JSON_SEARCH(permissions, 'one', 'VIEW_INVOICES') IS NULL
   AND JSON_SEARCH(permissions, 'one', 'MANAGE_INVOICES') IS NULL)             AS loses_invoices_via_view_leads,
  -- 6.6: the expense list needs VIEW_EXPENSES or MANAGE_EXPENSES (VIEW_FINANCIAL_REPORTS no longer)
  (JSON_SEARCH(permissions, 'one', 'VIEW_FINANCIAL_REPORTS') IS NOT NULL
   AND JSON_SEARCH(permissions, 'one', 'VIEW_EXPENSES') IS NULL
   AND JSON_SEARCH(permissions, 'one', 'MANAGE_EXPENSES') IS NULL)             AS loses_expense_list_via_fin_reports,
  -- 6.7: expense categories need MANAGE_EXPENSES (MANAGE_SETTINGS no longer)
  (JSON_SEARCH(permissions, 'one', 'MANAGE_SETTINGS') IS NOT NULL
   AND JSON_SEARCH(permissions, 'one', 'MANAGE_EXPENSES') IS NULL)             AS loses_expense_categories_via_settings,
  -- 6.7: the Quarterly Report's revenue needs invoice read access as well as MANAGE_SETTINGS
  (JSON_SEARCH(permissions, 'one', 'MANAGE_SETTINGS') IS NOT NULL
   AND JSON_SEARCH(permissions, 'one', 'VIEW_INVOICES') IS NULL
   AND JSON_SEARCH(permissions, 'one', 'MANAGE_INVOICES') IS NULL)             AS loses_quarterly_revenue,
  -- 6.7: lead/proposal conversion needs MANAGE_CLIENTS AND MANAGE_PROJECTS
  ((JSON_SEARCH(permissions, 'one', 'MANAGE_LEADS') IS NOT NULL OR JSON_SEARCH(permissions, 'one', 'MANAGE_PROPOSALS') IS NOT NULL)
   AND (JSON_SEARCH(permissions, 'one', 'MANAGE_CLIENTS') IS NULL OR JSON_SEARCH(permissions, 'one', 'MANAGE_PROJECTS') IS NULL))
                                                                               AS loses_conversion,
  -- 6.7: domain list/details need VIEW_INFRASTRUCTURE or MANAGE_INFRASTRUCTURE (was every signed-in user)
  (JSON_SEARCH(permissions, 'one', 'VIEW_INFRASTRUCTURE') IS NULL
   AND JSON_SEARCH(permissions, 'one', 'MANAGE_INFRASTRUCTURE') IS NULL)       AS loses_domain_read,
  -- 6.6: dashboard stat cards need VIEW_DASHBOARD (was every signed-in user)
  (JSON_SEARCH(permissions, 'one', 'VIEW_DASHBOARD') IS NULL)                  AS loses_dashboard_stats
FROM roles
WHERE deleted_at IS NULL
ORDER BY id;
