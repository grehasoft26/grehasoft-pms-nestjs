-- =====================================================================================
-- Lead creator ownership (RBAC Phase 6.3): POST-MIGRATION VERIFICATION (read-only)
--
-- Run in Hostinger phpMyAdmin on the production database right AFTER 02-migration.sql.
-- It changes nothing. 1 result set, structure and counts only (no personal data).
-- Every row must show 'OK' or 'INFO'. Any 'FAIL': see README.md, "If verification fails".
-- =====================================================================================

SELECT * FROM (
SELECT '01 leads.created_by_id is a nullable signed INT' AS check_name,
       COALESCE(MAX(CONCAT(COLUMN_TYPE, ' nullable=', IS_NULLABLE, ' default=', COALESCE(COLUMN_DEFAULT, 'NULL'))), 'missing') AS actual,
       'int(11) nullable=YES default=NULL' AS expected,
       IF(SUM(DATA_TYPE = 'int' AND COLUMN_TYPE NOT LIKE '%unsigned%' AND IS_NULLABLE = 'YES'
              AND (COLUMN_DEFAULT IS NULL OR COLUMN_DEFAULT = 'NULL')) = 1, 'OK', 'FAIL') AS status
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id'
UNION ALL
SELECT '02 index leads_created_by_id_idx on created_by_id (non-unique)',
       COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, ' non_unique=', NON_UNIQUE)), 'missing'), 'created_by_id non_unique=1',
       IF(COUNT(*) = 1 AND MAX(COLUMN_NAME) = 'created_by_id' AND MAX(NON_UNIQUE) = 1, 'OK', 'FAIL')
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND INDEX_NAME = 'leads_created_by_id_idx'
UNION ALL
SELECT '03 foreign key leads_created_by_id_fkey -> users, RESTRICT / CASCADE',
       COALESCE(MAX(CONCAT(REFERENCED_TABLE_NAME, ' delete=', DELETE_RULE, ' update=', UPDATE_RULE)), 'missing'),
       'users delete=RESTRICT update=CASCADE',
       IF(MAX(REFERENCED_TABLE_NAME) = 'users' AND MAX(DELETE_RULE) = 'RESTRICT' AND MAX(UPDATE_RULE) = 'CASCADE', 'OK', 'FAIL')
  FROM information_schema.REFERENTIAL_CONSTRAINTS
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'leads_created_by_id_fkey'
UNION ALL
SELECT '04 foreign key column mapping leads.created_by_id -> users.id',
       COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, '->', REFERENCED_TABLE_NAME, '.', REFERENCED_COLUMN_NAME)), 'missing'),
       'created_by_id->users.id',
       IF(COUNT(*) = 1 AND MAX(COLUMN_NAME) = 'created_by_id' AND MAX(REFERENCED_TABLE_NAME) = 'users'
          AND MAX(REFERENCED_COLUMN_NAME) = 'id', 'OK', 'FAIL')
  FROM information_schema.KEY_COLUMN_USAGE
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND CONSTRAINT_NAME = 'leads_created_by_id_fkey'
UNION ALL
SELECT '05 exactly one new column, index and foreign key mention created_by_id on leads',
       CONCAT((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id'), '/',
              (SELECT COUNT(DISTINCT INDEX_NAME) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id'), '/',
              (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id' AND REFERENCED_TABLE_NAME IS NOT NULL)),
       '1/1/1',
       IF(CONCAT((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id'), '/',
                 (SELECT COUNT(DISTINCT INDEX_NAME) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id'), '/',
                 (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id' AND REFERENCED_TABLE_NAME IS NOT NULL))
          = '1/1/1', 'OK', 'FAIL')
UNION ALL
SELECT '06 no lead was attributed to anyone (no backfill): rows with created_by_id set',
       COUNT(*), '0 right after 02 (grows only as leads are created by the new backend)',
       IF(COUNT(*) = 0, 'OK', 'INFO: non-zero is expected only if the new backend already created leads')
  FROM `leads` WHERE created_by_id IS NOT NULL
UNION ALL
SELECT '07 every set created_by_id points to an existing user',
       COUNT(*), '0',
       IF(COUNT(*) = 0, 'OK', 'FAIL')
  FROM `leads` l LEFT JOIN `users` u ON u.id = l.created_by_id
 WHERE l.created_by_id IS NOT NULL AND u.id IS NULL
UNION ALL
SELECT '08 leads rows (must equal 01 row 09)',
       COUNT(*), 'same as 01 row 09', 'INFO'
  FROM `leads`
) AS t;
