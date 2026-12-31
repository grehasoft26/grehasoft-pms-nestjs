-- =====================================================================================
-- Holidays Management: POST-MIGRATION VERIFICATION (read-only)
--
-- Run in phpMyAdmin right after 02-migration.sql (and again after the backend deployment).
-- It changes nothing. It returns 1 result set, with no personal data (structure and counts only).
--
-- Right after the migration every row must show 'OK' (row 10 is INFO, row 11 is COMPARE).
-- Any 'FAIL': do not deploy the backend. See README.md, "If a post-check says FAIL".
--
-- The expected values were taken from the table Prisma creates from prisma/schema.prisma
-- (migration 20261231100000_add_holidays). Type names are normalised so that 'int' and 'int(11)'
-- both pass.
--
-- Wrapped in "SELECT * FROM ( ... ) AS checks": phpMyAdmin switches the current database to the
-- database of the first table in a SELECT's FROM clause. Unwrapped, that was information_schema,
-- so DATABASE() and `holidays` would resolve there (#1109).
-- =====================================================================================

SELECT * FROM (
SELECT '01 holidays exists, InnoDB, utf8mb4_unicode_ci' AS check_name,
       COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', ENGINE, ',', TABLE_COLLATION)), 'missing') AS actual,
       'holidays=InnoDB,utf8mb4_unicode_ci' AS expected,
       IF(COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', ENGINE, ',', TABLE_COLLATION)), '') =
          'holidays=InnoDB,utf8mb4_unicode_ci', 'OK', 'FAIL') AS status
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays'
UNION ALL
SELECT '02 holidays columns', c.actual, c.expected, IF(c.actual = c.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, ' ',
                  CASE WHEN DATA_TYPE = 'int' THEN DATA_TYPE ELSE COLUMN_TYPE END,
                  IF(IS_NULLABLE = 'YES', ' NULL', ' NOT NULL'),
                  IF(EXTRA LIKE '%auto_increment%', ' AUTO_INCREMENT', ''))
                ORDER BY ORDINAL_POSITION SEPARATOR ', '), 'missing') AS actual,
               'id int NOT NULL AUTO_INCREMENT, holiday_date date NOT NULL, active_date date NULL, name varchar(150) NOT NULL, description text NULL, created_by_id int NULL, updated_by_id int NULL, created_at datetime(3) NOT NULL, updated_at datetime(3) NOT NULL, deleted_at datetime(3) NULL' AS expected
          FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays') c
UNION ALL
SELECT '03 column defaults (non-NULL ones)', c.actual, c.expected, IF(c.actual = c.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, '=', LOWER(REPLACE(COLUMN_DEFAULT, '''', ''))) ORDER BY ORDINAL_POSITION SEPARATOR ', '), 'none') AS actual,
               'created_at=current_timestamp(3)' AS expected
          FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays'
           AND COLUMN_DEFAULT IS NOT NULL AND UPPER(COLUMN_DEFAULT) <> 'NULL') c
UNION ALL
SELECT '04 holidays indexes (one active holiday per date: holidays_active_date_key)', i.actual, i.expected, IF(i.actual = i.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(idx ORDER BY BINARY idx SEPARATOR ' | '), 'none') AS actual,
               'PRIMARY UNIQUE(id) | holidays_active_date_key UNIQUE(active_date) | holidays_created_by_id_idx(created_by_id) | holidays_holiday_date_idx(holiday_date) | holidays_updated_by_id_idx(updated_by_id)' AS expected
          FROM (SELECT CONCAT(INDEX_NAME, IF(MAX(NON_UNIQUE) = 0, ' UNIQUE', ''), '(', GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX), ')') AS idx
                  FROM information_schema.STATISTICS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays'
                 GROUP BY INDEX_NAME) s) i
UNION ALL
SELECT '05 foreign keys (names, columns, targets, rules)', f.actual, f.expected, IF(f.actual = f.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(CONCAT(rc.CONSTRAINT_NAME, '(', k.COLUMN_NAME, '->', k.REFERENCED_TABLE_NAME, '.', k.REFERENCED_COLUMN_NAME,
                                          ' ON DELETE ', rc.DELETE_RULE, ' ON UPDATE ', rc.UPDATE_RULE, ')')
                                   ORDER BY BINARY rc.CONSTRAINT_NAME SEPARATOR ' | '), 'none') AS actual,
               'holidays_created_by_id_fkey(created_by_id->users.id ON DELETE SET NULL ON UPDATE CASCADE) | holidays_updated_by_id_fkey(updated_by_id->users.id ON DELETE SET NULL ON UPDATE CASCADE)' AS expected
          FROM information_schema.REFERENTIAL_CONSTRAINTS rc
          JOIN information_schema.KEY_COLUMN_USAGE k
            ON k.CONSTRAINT_SCHEMA = rc.CONSTRAINT_SCHEMA AND k.CONSTRAINT_NAME = rc.CONSTRAINT_NAME AND k.TABLE_NAME = rc.TABLE_NAME
         WHERE rc.CONSTRAINT_SCHEMA = DATABASE() AND rc.TABLE_NAME = 'holidays') f
UNION ALL
SELECT '06 CHECK constraint holidays_active_date_check present (table level)',
       COALESCE(GROUP_CONCAT(CONCAT(CONSTRAINT_NAME, ' ', LEVEL)), 'missing'), 'holidays_active_date_check Table',
       IF(COALESCE(GROUP_CONCAT(CONCAT(CONSTRAINT_NAME, ' ', LEVEL)), '') = 'holidays_active_date_check Table', 'OK', 'FAIL')
  FROM information_schema.CHECK_CONSTRAINTS
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays'
UNION ALL
SELECT '07 CHECK clause ties active_date to deleted_at and holiday_date',
       IF(MAX(CHECK_CLAUSE) IS NULL, 'missing', 'clause found'), 'clause found',
       IF(MAX(CHECK_CLAUSE) LIKE '%deleted_at% is null%'
          AND MAX(CHECK_CLAUSE) LIKE '%active_date% is not null%'
          AND MAX(CHECK_CLAUSE) LIKE '%active_date% = %holiday_date%'
          AND MAX(CHECK_CLAUSE) LIKE '%deleted_at% is not null%', 'OK', 'FAIL')
  FROM information_schema.CHECK_CONSTRAINTS
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays' AND CONSTRAINT_NAME = 'holidays_active_date_check'
UNION ALL
SELECT '08 no other table references holidays',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'FAIL')
  FROM information_schema.KEY_COLUMN_USAGE
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME = 'holidays' AND TABLE_NAME <> 'holidays'
UNION ALL
SELECT '09 _prisma_migrations was not created',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'FAIL: do not use it; report it')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '_prisma_migrations'
UNION ALL
SELECT '10 rows: total / active (0 / 0 right after the migration; nothing is seeded)',
       CONCAT((SELECT COUNT(*) FROM `holidays`), ' / ', (SELECT COUNT(*) FROM `holidays` WHERE `deleted_at` IS NULL)),
       '0 / 0 right after the migration', 'INFO'
UNION ALL
SELECT '11 tables in this database (must equal 01 row 11 + 1)',
       COUNT(*), '01 row 11 + 1', 'COMPARE'
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
) AS checks
ORDER BY check_name;
