-- =====================================================================================
-- Leave requests: POST-MIGRATION VERIFICATION (read-only)
--
-- Run in phpMyAdmin right after 02-migration.sql (and again after the backend deployment).
-- It changes nothing. It returns 1 result set, with no personal data (structure and counts only).
--
-- Right after the migration every row must show 'OK' (row 14 is INFO, row 15 is COMPARE).
-- Any 'FAIL': do not deploy the backend. See README.md, "If a post-check says FAIL".
--
-- The expected values were taken from the tables Prisma creates from prisma/schema.prisma
-- (migration 20261231160000_add_leave_requests). Type names are normalised so that 'int' and 'int(11)'
-- both pass.
--
-- Wrapped in "SELECT * FROM ( ... ) AS checks": phpMyAdmin switches the current database to the
-- database of the first table in a SELECT's FROM clause. Unwrapped, that would be information_schema,
-- so DATABASE() and the leave tables would resolve there (#1109).
-- =====================================================================================

SELECT * FROM (
SELECT '01 both tables exist, InnoDB, utf8mb4_unicode_ci' AS check_name,
       COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', ENGINE, ',', TABLE_COLLATION) ORDER BY BINARY TABLE_NAME SEPARATOR ' | '), 'missing') AS actual,
       'leave_request_history=InnoDB,utf8mb4_unicode_ci | leave_requests=InnoDB,utf8mb4_unicode_ci' AS expected,
       IF(COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', ENGINE, ',', TABLE_COLLATION) ORDER BY BINARY TABLE_NAME SEPARATOR ' | '), '') =
          'leave_request_history=InnoDB,utf8mb4_unicode_ci | leave_requests=InnoDB,utf8mb4_unicode_ci', 'OK', 'FAIL') AS status
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('leave_requests', 'leave_request_history')
UNION ALL
SELECT '02 leave_requests columns', c.actual, c.expected, IF(c.actual = c.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, ' ',
                  CASE WHEN DATA_TYPE = 'int' THEN DATA_TYPE ELSE COLUMN_TYPE END,
                  IF(IS_NULLABLE = 'YES', ' NULL', ' NOT NULL'),
                  IF(EXTRA LIKE '%auto_increment%', ' AUTO_INCREMENT', ''))
                ORDER BY ORDINAL_POSITION SEPARATOR ', '), 'missing') AS actual,
               'id int NOT NULL AUTO_INCREMENT, user_id int NOT NULL, start_date date NOT NULL, end_date date NOT NULL, day_type varchar(10) NOT NULL, days decimal(5,1) NOT NULL, reason text NOT NULL, status varchar(20) NOT NULL, source varchar(20) NOT NULL, review_note text NULL, reviewed_by_id int NULL, reviewed_at datetime(3) NULL, created_by_id int NULL, created_at datetime(3) NOT NULL, updated_at datetime(3) NOT NULL' AS expected
          FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leave_requests') c
UNION ALL
SELECT '03 leave_requests column defaults (non-NULL ones)', c.actual, c.expected, IF(c.actual = c.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, '=', REPLACE(COLUMN_DEFAULT, '''', '')) ORDER BY ORDINAL_POSITION SEPARATOR ', '), 'none') AS actual,
               'day_type=FULL, status=PENDING, source=DESKTOP_TRACKER, created_at=current_timestamp(3)' AS expected
          FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leave_requests'
           AND COLUMN_DEFAULT IS NOT NULL AND UPPER(COLUMN_DEFAULT) <> 'NULL') c
UNION ALL
SELECT '04 leave_requests indexes', i.actual, i.expected, IF(i.actual = i.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(idx ORDER BY BINARY idx SEPARATOR ' | '), 'none') AS actual,
               'PRIMARY UNIQUE(id) | leave_requests_created_by_id_idx(created_by_id) | leave_requests_reviewed_by_id_idx(reviewed_by_id) | leave_requests_start_date_end_date_idx(start_date,end_date) | leave_requests_status_start_date_idx(status,start_date) | leave_requests_user_id_start_date_idx(user_id,start_date)' AS expected
          FROM (SELECT CONCAT(INDEX_NAME, IF(MAX(NON_UNIQUE) = 0, ' UNIQUE', ''), '(', GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX), ')') AS idx
                  FROM information_schema.STATISTICS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leave_requests'
                 GROUP BY INDEX_NAME) s) i
UNION ALL
SELECT '05 leave_requests foreign keys (names, columns, targets, rules)', f.actual, f.expected, IF(f.actual = f.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(CONCAT(rc.CONSTRAINT_NAME, '(', k.COLUMN_NAME, '->', k.REFERENCED_TABLE_NAME, '.', k.REFERENCED_COLUMN_NAME,
                                          ' ON DELETE ', rc.DELETE_RULE, ' ON UPDATE ', rc.UPDATE_RULE, ')')
                                   ORDER BY BINARY rc.CONSTRAINT_NAME SEPARATOR ' | '), 'none') AS actual,
               'leave_requests_created_by_id_fkey(created_by_id->users.id ON DELETE SET NULL ON UPDATE CASCADE) | leave_requests_reviewed_by_id_fkey(reviewed_by_id->users.id ON DELETE SET NULL ON UPDATE CASCADE) | leave_requests_user_id_fkey(user_id->users.id ON DELETE CASCADE ON UPDATE CASCADE)' AS expected
          FROM information_schema.REFERENTIAL_CONSTRAINTS rc
          JOIN information_schema.KEY_COLUMN_USAGE k
            ON k.CONSTRAINT_SCHEMA = rc.CONSTRAINT_SCHEMA AND k.CONSTRAINT_NAME = rc.CONSTRAINT_NAME AND k.TABLE_NAME = rc.TABLE_NAME
         WHERE rc.CONSTRAINT_SCHEMA = DATABASE() AND rc.TABLE_NAME = 'leave_requests') f
UNION ALL
SELECT '06 leave_requests CHECK clause (statuses, sources, day types, date order, half day = one date, 0.5)',
       IF(MAX(CHECK_CLAUSE) IS NULL, 'missing', CONCAT(MAX(CONSTRAINT_NAME), ' ', MAX(LEVEL))), 'leave_requests_values_check Table',
       IF(COUNT(*) = 1 AND MAX(LEVEL) = 'Table'
          AND MAX(CHECK_CLAUSE) LIKE '%status% in (''PENDING'',''APPROVED'',''REJECTED'',''CANCELLED'')%'
          AND MAX(CHECK_CLAUSE) LIKE '%source% in (''DESKTOP_TRACKER'',''PMS'')%'
          AND MAX(CHECK_CLAUSE) LIKE '%day_type% in (''FULL'',''HALF'')%'
          AND MAX(CHECK_CLAUSE) LIKE '%end_date% >= %start_date%'
          AND MAX(CHECK_CLAUSE) LIKE '%days% > 0%'
          AND MAX(CHECK_CLAUSE) LIKE '%days% = 0.5%', 'OK', 'FAIL')
  FROM information_schema.CHECK_CONSTRAINTS
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'leave_requests' AND CONSTRAINT_NAME = 'leave_requests_values_check'
UNION ALL
SELECT '07 leave_request_history columns', c.actual, c.expected, IF(c.actual = c.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, ' ',
                  CASE WHEN DATA_TYPE = 'int' THEN DATA_TYPE ELSE COLUMN_TYPE END,
                  IF(IS_NULLABLE = 'YES', ' NULL', ' NOT NULL'),
                  IF(EXTRA LIKE '%auto_increment%', ' AUTO_INCREMENT', ''))
                ORDER BY ORDINAL_POSITION SEPARATOR ', '), 'missing') AS actual,
               'id int NOT NULL AUTO_INCREMENT, leave_request_id int NOT NULL, from_status varchar(20) NULL, to_status varchar(20) NOT NULL, actor_id int NULL, note text NULL, created_at datetime(3) NOT NULL' AS expected
          FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leave_request_history') c
UNION ALL
SELECT '08 leave_request_history column defaults (non-NULL ones)', c.actual, c.expected, IF(c.actual = c.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, '=', LOWER(REPLACE(COLUMN_DEFAULT, '''', ''))) ORDER BY ORDINAL_POSITION SEPARATOR ', '), 'none') AS actual,
               'created_at=current_timestamp(3)' AS expected
          FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leave_request_history'
           AND COLUMN_DEFAULT IS NOT NULL AND UPPER(COLUMN_DEFAULT) <> 'NULL') c
UNION ALL
SELECT '09 leave_request_history indexes', i.actual, i.expected, IF(i.actual = i.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(idx ORDER BY BINARY idx SEPARATOR ' | '), 'none') AS actual,
               'PRIMARY UNIQUE(id) | leave_request_history_actor_id_idx(actor_id) | leave_request_history_leave_request_id_created_at_idx(leave_request_id,created_at)' AS expected
          FROM (SELECT CONCAT(INDEX_NAME, IF(MAX(NON_UNIQUE) = 0, ' UNIQUE', ''), '(', GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX), ')') AS idx
                  FROM information_schema.STATISTICS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leave_request_history'
                 GROUP BY INDEX_NAME) s) i
UNION ALL
SELECT '10 leave_request_history foreign keys (names, columns, targets, rules)', f.actual, f.expected, IF(f.actual = f.expected, 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(CONCAT(rc.CONSTRAINT_NAME, '(', k.COLUMN_NAME, '->', k.REFERENCED_TABLE_NAME, '.', k.REFERENCED_COLUMN_NAME,
                                          ' ON DELETE ', rc.DELETE_RULE, ' ON UPDATE ', rc.UPDATE_RULE, ')')
                                   ORDER BY BINARY rc.CONSTRAINT_NAME SEPARATOR ' | '), 'none') AS actual,
               'leave_request_history_actor_id_fkey(actor_id->users.id ON DELETE SET NULL ON UPDATE CASCADE) | leave_request_history_leave_request_id_fkey(leave_request_id->leave_requests.id ON DELETE CASCADE ON UPDATE CASCADE)' AS expected
          FROM information_schema.REFERENTIAL_CONSTRAINTS rc
          JOIN information_schema.KEY_COLUMN_USAGE k
            ON k.CONSTRAINT_SCHEMA = rc.CONSTRAINT_SCHEMA AND k.CONSTRAINT_NAME = rc.CONSTRAINT_NAME AND k.TABLE_NAME = rc.TABLE_NAME
         WHERE rc.CONSTRAINT_SCHEMA = DATABASE() AND rc.TABLE_NAME = 'leave_request_history') f
UNION ALL
SELECT '11 leave_request_history CHECK clause (known statuses only)',
       IF(MAX(CHECK_CLAUSE) IS NULL, 'missing', CONCAT(MAX(CONSTRAINT_NAME), ' ', MAX(LEVEL))), 'leave_request_history_status_check Table',
       IF(COUNT(*) = 1 AND MAX(LEVEL) = 'Table'
          AND MAX(CHECK_CLAUSE) LIKE '%to_status% in (''PENDING'',''APPROVED'',''REJECTED'',''CANCELLED'')%'
          AND MAX(CHECK_CLAUSE) LIKE '%from_status% is null%', 'OK', 'FAIL')
  FROM information_schema.CHECK_CONSTRAINTS
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'leave_request_history' AND CONSTRAINT_NAME = 'leave_request_history_status_check'
UNION ALL
SELECT '12 no other table references the leave tables',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'FAIL')
  FROM information_schema.KEY_COLUMN_USAGE
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IN ('leave_requests', 'leave_request_history')
   AND TABLE_NAME NOT IN ('leave_requests', 'leave_request_history')
UNION ALL
SELECT '13 _prisma_migrations was not created',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'FAIL: do not use it; report it')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '_prisma_migrations'
UNION ALL
SELECT '14 rows: requests / history (0 / 0 right after the migration; nothing is seeded)',
       CONCAT((SELECT COUNT(*) FROM `leave_requests`), ' / ', (SELECT COUNT(*) FROM `leave_request_history`)),
       '0 / 0 right after the migration', 'INFO'
UNION ALL
SELECT '15 tables in this database (must equal 01 row 12 + 2)',
       COUNT(*), '01 row 12 + 2', 'COMPARE'
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
) AS checks
ORDER BY check_name;
