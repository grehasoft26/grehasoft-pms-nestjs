-- =====================================================================================
-- Lead creator ownership (RBAC Phase 6.3): PRE-MIGRATION CHECKS (read-only)
--
-- Run in Hostinger phpMyAdmin on the production database BEFORE 02-migration.sql.
-- It changes nothing. It returns 1 result set, with no personal data (structure and counts only).
--
-- Every row must show status 'OK' or 'INFO'.
-- Any 'STOP' row: do not run 02-migration.sql. See README.md, "If a pre-check says STOP".
--
-- Written for production MariaDB 12.3.x. Row 01 STOPs on any other engine or version.
-- =====================================================================================

SELECT '01 server is MariaDB 12.3.x (production: 12.3.4-MariaDB-log)' AS check_name, VERSION() AS actual,
       '12.3.x-MariaDB' AS expected,
       IF(VERSION() LIKE '12.3.%' AND VERSION() LIKE '%MariaDB%', 'OK', 'STOP: unexpected database engine or version') AS status
UNION ALL
SELECT '02 leads exists and is InnoDB',
       COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', ENGINE)), 'missing'), 'leads=InnoDB',
       IF(SUM(ENGINE = 'InnoDB') = 1, 'OK', 'STOP')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads'
UNION ALL
SELECT '03 users exists and is InnoDB (foreign key target)',
       COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', ENGINE)), 'missing'), 'users=InnoDB',
       IF(SUM(ENGINE = 'InnoDB') = 1, 'OK', 'STOP')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'
UNION ALL
SELECT '04 users.id is a signed INT primary key (the foreign key needs the same type)',
       COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, '=', COLUMN_TYPE, ' ', COLUMN_KEY)), 'missing'),
       'id=int(11) PRI (any signed int display)',
       IF(SUM(DATA_TYPE = 'int' AND COLUMN_TYPE NOT LIKE '%unsigned%' AND COLUMN_KEY = 'PRI') = 1, 'OK', 'STOP')
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'id'
UNION ALL
SELECT '05 leads.created_by_id does not exist yet',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'STOP: leads.created_by_id already exists')
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id'
UNION ALL
SELECT '06 index name leads_created_by_id_idx is free',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'STOP: index leads_created_by_id_idx already exists')
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND INDEX_NAME = 'leads_created_by_id_idx'
UNION ALL
SELECT '07 constraint name leads_created_by_id_fkey is free',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'STOP: constraint leads_created_by_id_fkey already exists')
  FROM information_schema.TABLE_CONSTRAINTS
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'leads_created_by_id_fkey'
UNION ALL
SELECT '08 foreign key checks are ON in this session',
       @@SESSION.foreign_key_checks, '1',
       IF(@@SESSION.foreign_key_checks = 1, 'OK', 'STOP: foreign_key_checks is OFF')
UNION ALL
SELECT '09 leads rows (baseline; 03 row 08 must show the same number)',
       COUNT(*), 'any', 'INFO'
  FROM `leads`
UNION ALL
SELECT '10 leads rows with at least one assignment (they stay visible to their assignees)',
       COUNT(*), 'any', 'INFO'
  FROM `leads` l WHERE EXISTS (SELECT 1 FROM `lead_assignments` a WHERE a.lead_id = l.id);
