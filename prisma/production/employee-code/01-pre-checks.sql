-- =====================================================================================
-- Employee Code: PRE-MIGRATION CHECKS (read-only)
--
-- Run in Hostinger phpMyAdmin on the production database BEFORE 02-migration.sql.
-- It changes nothing. It returns 3 result sets with user ids, role names and dates only
-- (no names, usernames or email addresses).
--
-- Result 1 (go / no-go):
--   every row must show status 'OK' or 'INFO'.
--   Any 'STOP' row: do not run 02-migration.sql. See README.md, "If a pre-check says STOP".
-- Result 2 (staff per joining year): save it (screenshot or export).
-- Result 3 (review list): every staff user who will NOT get a code from 02 and why, and every
--   case where the HR record (employees.joining_date) disagrees with users.joining_date.
--   02 never guesses a date: these users stay without a code until reviewed.
--
-- "Staff" = not a CLIENT: no CLIENT primary role and no CLIENT row in user_roles.
-- Written for production MariaDB 12.3.x after the multi-role migration (user_roles exists).
-- =====================================================================================

-- Result 1: go / no-go
SELECT '01 server is MariaDB 12.3.x (production: 12.3.4-MariaDB-log)' AS check_name, VERSION() AS actual,
       '12.3.x-MariaDB' AS expected,
       IF(VERSION() LIKE '12.3.%' AND VERSION() LIKE '%MariaDB%', 'OK', 'STOP: unexpected database engine or version') AS status
UNION ALL
SELECT '02 users.employee_code does not exist yet',
       COUNT(*), '0',
       IF(COUNT(*) = 0, 'OK', 'STOP: the column already exists')
  FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'employee_code'
UNION ALL
SELECT '03 index name users_employee_code_key is free',
       COUNT(*), '0',
       IF(COUNT(*) = 0, 'OK', 'STOP: an index with this name exists')
  FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND INDEX_NAME = 'users_employee_code_key'
UNION ALL
SELECT '04 rollback copy users_employee_code_rollback_backup (exists only after an earlier 04)',
       COUNT(*), '0 on the first release; 1 when re-releasing after a rollback',
       IF(COUNT(*) = 0, 'OK', 'INFO: re-release; restore the codes with 06 after 02 (README)')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users_employee_code_rollback_backup'
UNION ALL
SELECT '05 multi-role migration done (user_roles exists)',
       COUNT(*), '1',
       IF(COUNT(*) = 1, 'OK', 'STOP: run the multi-role package first')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_roles'
UNION ALL
SELECT '06 users is InnoDB',
       COALESCE(MAX(ENGINE), 'missing'), 'InnoDB',
       IF(MAX(ENGINE) = 'InnoDB', 'OK', 'STOP')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'
UNION ALL
SELECT '07 users (all, including soft-deleted)', COUNT(*), 'info', 'INFO' FROM users
UNION ALL
SELECT '08 CLIENT users (no code; primary role or user_roles row)', COUNT(*), 'info', 'INFO'
  FROM users u LEFT JOIN roles r ON r.id = u.role_id
 WHERE r.name = 'CLIENT'
    OR EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')
UNION ALL
SELECT '09 staff users (including soft-deleted)', COUNT(*), 'info', 'INFO'
  FROM users u LEFT JOIN roles r ON r.id = u.role_id
 WHERE (r.name IS NULL OR r.name <> 'CLIENT')
   AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')
UNION ALL
SELECT '10 staff joining in 2026: 02 gives each GS-26-<id> (the code shown today)', COUNT(*), 'info = codes 02 assigns', 'INFO'
  FROM users u LEFT JOIN roles r ON r.id = u.role_id
 WHERE u.joining_date >= '2026-01-01' AND u.joining_date < '2027-01-01'
   AND (r.name IS NULL OR r.name <> 'CLIENT')
   AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')
UNION ALL
SELECT '11 of those, ids of 1000 or more (code gets 4+ digits, e.g. GS-26-1005)', COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'INFO: longer codes')
  FROM users u LEFT JOIN roles r ON r.id = u.role_id
 WHERE u.id >= 1000 AND u.joining_date >= '2026-01-01' AND u.joining_date < '2027-01-01'
   AND (r.name IS NULL OR r.name <> 'CLIENT')
   AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')
UNION ALL
SELECT '12 staff joining in another year: no code from 02 (see Result 3)', COUNT(*), 'info', IF(COUNT(*) = 0, 'OK', 'INFO: review')
  FROM users u LEFT JOIN roles r ON r.id = u.role_id
 WHERE u.joining_date IS NOT NULL AND (u.joining_date < '2026-01-01' OR u.joining_date >= '2027-01-01')
   AND (r.name IS NULL OR r.name <> 'CLIENT')
   AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')
UNION ALL
SELECT '13 staff without a joining date: no code from 02 (see Result 3)', COUNT(*), 'info', IF(COUNT(*) = 0, 'OK', 'INFO: review')
  FROM users u LEFT JOIN roles r ON r.id = u.role_id
 WHERE u.joining_date IS NULL
   AND (r.name IS NULL OR r.name <> 'CLIENT')
   AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')
UNION ALL
SELECT '14 staff whose HR record has a joining date in another year (ambiguous)', COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'INFO: review')
  FROM users u JOIN employees e ON e.user_id = u.id LEFT JOIN roles r ON r.id = u.role_id
 WHERE (u.joining_date IS NULL OR YEAR(e.joining_date) <> YEAR(u.joining_date))
   AND (r.name IS NULL OR r.name <> 'CLIENT')
   AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')
UNION ALL
SELECT '15 foreign key checks are ON in this session',
       @@SESSION.foreign_key_checks, '1',
       IF(@@SESSION.foreign_key_checks = 1, 'OK', 'INFO: OFF; not needed by this package')
UNION ALL
SELECT '16 roles named CLIENT',
       COUNT(*), '0 or 1', IF(COUNT(*) <= 1, 'OK', 'STOP: more than one CLIENT role')
  FROM roles WHERE name = 'CLIENT'
UNION ALL
SELECT '17 staff with a joining year outside 2000-2099: never get a code (see Result 3)', COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'INFO: review the date')
  FROM users u LEFT JOIN roles r ON r.id = u.role_id
 WHERE (u.joining_date < '2000-01-01' OR u.joining_date >= '2100-01-01')
   AND (r.name IS NULL OR r.name <> 'CLIENT')
   AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT');

-- Result 2: staff per joining year
SELECT COALESCE(CAST(YEAR(u.joining_date) AS CHAR), 'no date') AS joining_year,
       COUNT(*) AS staff_users,
       SUM(u.deleted_at IS NOT NULL) AS of_which_soft_deleted,
       IF(YEAR(u.joining_date) = 2026, 'GS-26-<id> from 02', 'no code from 02: review') AS plan
  FROM users u LEFT JOIN roles r ON r.id = u.role_id
 WHERE (r.name IS NULL OR r.name <> 'CLIENT')
   AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')
 GROUP BY YEAR(u.joining_date)
 ORDER BY YEAR(u.joining_date) IS NULL, YEAR(u.joining_date);

-- Result 3: review list (ids, roles and dates only)
SELECT u.id AS user_id,
       COALESCE(r.name, '(no role)') AS primary_role,
       IF(u.deleted_at IS NULL, 'active', 'soft-deleted') AS record,
       u.joining_date AS users_joining_date,
       e.joining_date AS hr_joining_date,
       CASE
         WHEN u.joining_date IS NULL AND e.joining_date IS NOT NULL THEN 'no users.joining_date; HR record has a date (not used): confirm the date, then enter it'
         WHEN u.joining_date IS NULL THEN 'no joining date: enter it in the user form (a code is assigned then)'
         WHEN u.joining_date < '2000-01-01' OR u.joining_date >= '2100-01-01' THEN 'joining year outside 2000-2099: correct the date (the app refuses it; no code)'
         WHEN YEAR(u.joining_date) <> 2026 AND e.joining_date IS NOT NULL AND YEAR(e.joining_date) <> YEAR(u.joining_date) THEN 'joining year not 2026, and the HR record has another year: confirm the date'
         WHEN YEAR(u.joining_date) <> 2026 THEN 'joining year not 2026: assigned only by the separately approved step 05'
         ELSE 'gets GS-26 code from 02, but the HR record has another year: confirm the date'
       END AS reason
  FROM users u
  LEFT JOIN roles r ON r.id = u.role_id
  LEFT JOIN employees e ON e.user_id = u.id
 WHERE (r.name IS NULL OR r.name <> 'CLIENT')
   AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')
   AND (u.joining_date IS NULL
        OR u.joining_date < '2026-01-01' OR u.joining_date >= '2027-01-01'
        OR (e.joining_date IS NOT NULL AND YEAR(e.joining_date) <> YEAR(u.joining_date)))
 ORDER BY u.id;
