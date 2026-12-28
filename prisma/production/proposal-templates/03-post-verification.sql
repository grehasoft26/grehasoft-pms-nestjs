-- =====================================================================================
-- Proposal Template Management: POST-MIGRATION VERIFICATION (read-only)
--
-- Run in phpMyAdmin right after 02-migration.sql (and again after the backend deployment).
-- It changes nothing. It returns 1 result set, with no personal data (structure and counts only).
--
-- Right after the migration every row must show 'OK' (row 12 is INFO, row 13 is COMPARE).
-- Any 'FAIL': do not deploy the backend. See README.md, "If a post-check says FAIL".
--
-- The expected values were taken from the tables Prisma creates from prisma/schema.prisma
-- (local MariaDB, migration 20261223100000_add_proposal_templates). Type names are normalised so
-- that 'int' and 'int(11)' both pass, and JSON passes whether shown as 'json' or as MariaDB's
-- 'longtext' (MariaDB stores JSON as LONGTEXT with a json_valid CHECK).
--
-- The checks are wrapped in "SELECT * FROM ( ... ) AS checks": phpMyAdmin switches the current
-- database to the database of the first table in a SELECT's FROM clause. Unwrapped, that was
-- information_schema, so DATABASE() and `proposal_templates` resolved there (#1109).
-- =====================================================================================

SELECT * FROM (
SELECT '01 both tables exist, InnoDB' AS check_name,
       COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', ENGINE) ORDER BY BINARY TABLE_NAME), 'missing') AS actual,
       'proposal_template_versions=InnoDB,proposal_templates=InnoDB' AS expected,
       IF(COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', ENGINE) ORDER BY BINARY TABLE_NAME), '') =
          'proposal_template_versions=InnoDB,proposal_templates=InnoDB', 'OK', 'FAIL') AS status
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('proposal_templates', 'proposal_template_versions')
UNION ALL
SELECT '02 table collation',
       COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', TABLE_COLLATION) ORDER BY BINARY TABLE_NAME), 'missing'),
       'proposal_template_versions=utf8mb4_unicode_ci,proposal_templates=utf8mb4_unicode_ci',
       IF(COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', TABLE_COLLATION) ORDER BY BINARY TABLE_NAME), '') =
          'proposal_template_versions=utf8mb4_unicode_ci,proposal_templates=utf8mb4_unicode_ci', 'OK', 'FAIL')
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('proposal_templates', 'proposal_template_versions')
UNION ALL
SELECT '03 proposal_templates columns', c.actual, c.expected, IF(c.actual = c.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, ' ',
                  CASE WHEN DATA_TYPE IN ('int', 'smallint') THEN DATA_TYPE
                       WHEN DATA_TYPE IN ('json', 'longtext') THEN 'json'
                       ELSE COLUMN_TYPE END,
                  IF(IS_NULLABLE = 'YES', ' NULL', ' NOT NULL'),
                  IF(EXTRA LIKE '%auto_increment%', ' AUTO_INCREMENT', ''))
                ORDER BY ORDINAL_POSITION SEPARATOR ', '), 'missing') AS actual,
               'id int NOT NULL AUTO_INCREMENT, name varchar(150) NOT NULL, service_key varchar(80) NOT NULL, description text NULL, crm_services json NULL, is_active tinyint(1) NOT NULL, archived_at datetime(3) NULL, draft_content json NULL, draft_revision int NOT NULL, draft_updated_at datetime(3) NULL, draft_updated_by_id int NULL, created_by_id int NULL, created_at datetime(3) NOT NULL, updated_at datetime(3) NOT NULL' AS expected
          FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposal_templates') c
UNION ALL
SELECT '04 proposal_template_versions columns', c.actual, c.expected, IF(c.actual = c.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, ' ',
                  CASE WHEN DATA_TYPE IN ('int', 'smallint') THEN DATA_TYPE
                       WHEN DATA_TYPE IN ('json', 'longtext') THEN 'json'
                       ELSE COLUMN_TYPE END,
                  IF(IS_NULLABLE = 'YES', ' NULL', ' NOT NULL'),
                  IF(EXTRA LIKE '%auto_increment%', ' AUTO_INCREMENT', ''))
                ORDER BY ORDINAL_POSITION SEPARATOR ', '), 'missing') AS actual,
               'id int NOT NULL AUTO_INCREMENT, template_id int NOT NULL, version_number int NOT NULL, schema_version smallint NOT NULL, content json NOT NULL, content_sha256 char(64) NOT NULL, change_notes varchar(500) NULL, published_by_id int NULL, published_at datetime(3) NOT NULL' AS expected
          FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposal_template_versions') c
UNION ALL
SELECT '05 column defaults (non-NULL ones)', c.actual, c.expected, IF(c.actual = c.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '.', COLUMN_NAME, '=', LOWER(REPLACE(COLUMN_DEFAULT, '''', ''))) ORDER BY BINARY TABLE_NAME, ORDINAL_POSITION SEPARATOR ', '), 'none') AS actual,
               'proposal_template_versions.schema_version=1, proposal_template_versions.published_at=current_timestamp(3), proposal_templates.is_active=0, proposal_templates.draft_revision=0, proposal_templates.created_at=current_timestamp(3)' AS expected
          FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('proposal_templates', 'proposal_template_versions')
           AND COLUMN_DEFAULT IS NOT NULL AND UPPER(COLUMN_DEFAULT) <> 'NULL') c
UNION ALL
SELECT '06 proposal_templates indexes', i.actual, i.expected, IF(i.actual = i.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(idx ORDER BY BINARY idx SEPARATOR ' | '), 'none') AS actual,
               'PRIMARY UNIQUE(id) | proposal_templates_created_by_id_idx(created_by_id) | proposal_templates_draft_updated_by_id_idx(draft_updated_by_id) | proposal_templates_is_active_archived_at_idx(is_active,archived_at) | proposal_templates_name_key UNIQUE(name) | proposal_templates_service_key_key UNIQUE(service_key)' AS expected
          FROM (SELECT CONCAT(INDEX_NAME, IF(MAX(NON_UNIQUE) = 0, ' UNIQUE', ''), '(', GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX), ')') AS idx
                  FROM information_schema.STATISTICS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposal_templates'
                 GROUP BY INDEX_NAME) s) i
UNION ALL
SELECT '07 proposal_template_versions indexes', i.actual, i.expected, IF(i.actual = i.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(idx ORDER BY BINARY idx SEPARATOR ' | '), 'none') AS actual,
               'PRIMARY UNIQUE(id) | proposal_template_versions_published_by_id_idx(published_by_id) | proposal_template_versions_template_id_version_number_key UNIQUE(template_id,version_number)' AS expected
          FROM (SELECT CONCAT(INDEX_NAME, IF(MAX(NON_UNIQUE) = 0, ' UNIQUE', ''), '(', GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX), ')') AS idx
                  FROM information_schema.STATISTICS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposal_template_versions'
                 GROUP BY INDEX_NAME) s) i
UNION ALL
SELECT '08 foreign keys (names, columns, targets, rules)', f.actual, f.expected, IF(f.actual = f.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(CONCAT(rc.CONSTRAINT_NAME, '(', k.COLUMN_NAME, '->', k.REFERENCED_TABLE_NAME, '.', k.REFERENCED_COLUMN_NAME,
                                          ' ON DELETE ', rc.DELETE_RULE, ' ON UPDATE ', rc.UPDATE_RULE, ')')
                                   ORDER BY BINARY rc.CONSTRAINT_NAME SEPARATOR ' | '), 'none') AS actual,
               'proposal_template_versions_published_by_id_fkey(published_by_id->users.id ON DELETE SET NULL ON UPDATE CASCADE) | proposal_template_versions_template_id_fkey(template_id->proposal_templates.id ON DELETE RESTRICT ON UPDATE CASCADE) | proposal_templates_created_by_id_fkey(created_by_id->users.id ON DELETE SET NULL ON UPDATE CASCADE) | proposal_templates_draft_updated_by_id_fkey(draft_updated_by_id->users.id ON DELETE SET NULL ON UPDATE CASCADE)' AS expected
          FROM information_schema.REFERENTIAL_CONSTRAINTS rc
          JOIN information_schema.KEY_COLUMN_USAGE k
            ON k.CONSTRAINT_SCHEMA = rc.CONSTRAINT_SCHEMA AND k.CONSTRAINT_NAME = rc.CONSTRAINT_NAME AND k.TABLE_NAME = rc.TABLE_NAME
         WHERE rc.CONSTRAINT_SCHEMA = DATABASE() AND rc.TABLE_NAME IN ('proposal_templates', 'proposal_template_versions')) f
UNION ALL
SELECT '09 no other table references the new tables (proposals are not linked)',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'FAIL')
  FROM information_schema.KEY_COLUMN_USAGE
 WHERE CONSTRAINT_SCHEMA = DATABASE()
   AND REFERENCED_TABLE_NAME IN ('proposal_templates', 'proposal_template_versions')
   AND TABLE_NAME NOT IN ('proposal_templates', 'proposal_template_versions')
UNION ALL
SELECT '10 proposals table structure unchanged (no template column)',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'FAIL')
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('proposals', 'proposal_items') AND COLUMN_NAME LIKE '%template%'
UNION ALL
SELECT '11 _prisma_migrations was not created',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'FAIL: do not use it; report it')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '_prisma_migrations'
UNION ALL
SELECT '12 rows: templates / versions (0 / 0 right after the migration; nothing is seeded)',
       CONCAT((SELECT COUNT(*) FROM `proposal_templates`), ' / ', (SELECT COUNT(*) FROM `proposal_template_versions`)),
       '0 / 0 right after the migration', 'INFO'
UNION ALL
SELECT '13 tables in this database (must equal 01 row 11 + 2)',
       COUNT(*), '01 row 11 + 2', 'COMPARE'
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
) AS checks
ORDER BY check_name;
