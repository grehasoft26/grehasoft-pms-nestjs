-- =====================================================================================
-- Leave requests: PRE-MIGRATION CHECKS (read-only)
--
-- Run in Hostinger phpMyAdmin on the production database BEFORE 02-migration.sql.
-- It changes nothing. It returns 1 result set, with no personal data (structure and counts only).
--
-- Every row must show status 'OK' or 'INFO'.
-- Any 'STOP' row: do not run 02-migration.sql. See README.md, "If a pre-check says STOP".
--
-- Written for production MariaDB 12.3.x. Row 01 STOPs on any other engine or version.
--
-- Wrapped in "SELECT * FROM ( ... ) AS checks": phpMyAdmin switches the current database to the
-- database of the first table in a SELECT's FROM clause. Unwrapped, that could be information_schema,
-- and DATABASE() would resolve there.
-- =====================================================================================

SELECT * FROM (
SELECT '01 server is MariaDB 12.3.x (production: 12.3.4-MariaDB-log)' AS check_name, VERSION() AS actual,
       '12.3.x-MariaDB' AS expected,
       IF(VERSION() LIKE '12.3.%' AND VERSION() LIKE '%MariaDB%', 'OK', 'STOP: unexpected database engine or version') AS status
UNION ALL
SELECT '02 leave_requests and leave_request_history do not exist yet',
       COUNT(*), '0',
       IF(COUNT(*) = 0, 'OK', 'STOP: a leave table already exists')
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('leave_requests', 'leave_request_history')
UNION ALL
SELECT '03 users exists and is InnoDB (foreign key target)',
       COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', ENGINE)), 'missing'), 'users=InnoDB',
       IF(SUM(ENGINE = 'InnoDB') = 1, 'OK', 'STOP')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'
UNION ALL
SELECT '04 users.id is a signed INT primary key (foreign keys need the same type)',
       COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME, '=', COLUMN_TYPE, ' ', COLUMN_KEY)), 'missing'),
       'id=int(11) PRI (any signed int display)',
       IF(SUM(DATA_TYPE = 'int' AND COLUMN_TYPE NOT LIKE '%unsigned%' AND COLUMN_KEY = 'PRI') = 1, 'OK', 'STOP')
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'id'
UNION ALL
SELECT '05 holidays exists (the Holidays release; leave days skip company holidays)',
       COUNT(*), '1', IF(COUNT(*) = 1, 'OK', 'STOP: run the Holidays package first')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays'
UNION ALL
SELECT '06 no constraint name already taken (leave_request*)',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'STOP: a leave_request* constraint already exists')
  FROM information_schema.TABLE_CONSTRAINTS
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME LIKE 'leave\_request%'
UNION ALL
SELECT '07 foreign key checks are ON in this session',
       @@SESSION.foreign_key_checks, '1',
       IF(@@SESSION.foreign_key_checks = 1, 'OK', 'STOP: foreign_key_checks is OFF')
UNION ALL
SELECT '08 CHECK constraints are enforced (check_constraint_checks = 1)',
       @@SESSION.check_constraint_checks, '1',
       IF(@@SESSION.check_constraint_checks = 1, 'OK', 'STOP: check_constraint_checks is OFF')
UNION ALL
SELECT '09 users table collation',
       COALESCE(MAX(TABLE_COLLATION), 'missing'), 'utf8mb4_unicode_ci',
       IF(MAX(TABLE_COLLATION) = 'utf8mb4_unicode_ci', 'OK', 'INFO: differs; not blocking (integer keys only, the new tables set their own collation)')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'
UNION ALL
SELECT '10 employees table present (right database selected; not changed by this package)',
       COUNT(*), '1', IF(COUNT(*) = 1, 'OK', 'STOP: wrong database selected?')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees'
UNION ALL
SELECT '11 _prisma_migrations does not exist (production is managed by hand)',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'INFO: unexpected; do not use it, report it')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '_prisma_migrations'
UNION ALL
SELECT '12 tables in this database (note it; 03 must show this number + 2)',
       COUNT(*), 'note this number', 'INFO'
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
) AS checks
ORDER BY check_name;
