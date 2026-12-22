-- =====================================================================================
-- Employee Code: POST-MIGRATION VERIFICATION (read-only)
--
-- Run in Hostinger phpMyAdmin right after 02-migration.sql (and again after the optional
-- step 05). It changes nothing. Ids, role names, dates and codes only.
--
-- Result 1: every row must show 'OK' (rows 08-11 may show INFO). Any 'FAIL': stop and see
--           README.md, "If verification fails". Do not deploy the backend.
--           Row 05 must be 'OK' right after 02. When this file is run again later, row 05 may
--           show INFO: a staff user changed to CLIENT keeps the stored code, hidden (it comes back
--           if the user becomes staff again). CLIENT users are left out of row 06 for the same reason.
-- Result 2: staff still without a code (same users as 01, Result 3, unless step 05 ran).
-- =====================================================================================

-- Result 1
SELECT '01 users.employee_code exists: varchar(20), nullable' AS check_name,
       COALESCE((SELECT CONCAT(c.COLUMN_TYPE, IF(c.IS_NULLABLE = 'YES', ' NULL', ' NOT NULL'))
                   FROM information_schema.COLUMNS c
                  WHERE c.TABLE_SCHEMA = DATABASE() AND c.TABLE_NAME = 'users' AND c.COLUMN_NAME = 'employee_code'), 'missing') AS actual,
       'varchar(20) NULL' AS expected,
       IF((SELECT COUNT(*) FROM information_schema.COLUMNS c
            WHERE c.TABLE_SCHEMA = DATABASE() AND c.TABLE_NAME = 'users' AND c.COLUMN_NAME = 'employee_code'
              AND c.COLUMN_TYPE = 'varchar(20)' AND c.IS_NULLABLE = 'YES') = 1, 'OK', 'FAIL') AS status
UNION ALL
SELECT '02 unique index users_employee_code_key on (employee_code) only',
       COALESCE((SELECT GROUP_CONCAT(CONCAT(s.COLUMN_NAME, IF(s.NON_UNIQUE = 0, ' unique', ' NOT unique')) ORDER BY s.SEQ_IN_INDEX)
                   FROM information_schema.STATISTICS s
                  WHERE s.TABLE_SCHEMA = DATABASE() AND s.TABLE_NAME = 'users' AND s.INDEX_NAME = 'users_employee_code_key'), 'missing'),
       'employee_code unique',
       IF(COALESCE((SELECT GROUP_CONCAT(CONCAT(s.COLUMN_NAME, IF(s.NON_UNIQUE = 0, ' unique', ' NOT unique')) ORDER BY s.SEQ_IN_INDEX)
                      FROM information_schema.STATISTICS s
                     WHERE s.TABLE_SCHEMA = DATABASE() AND s.TABLE_NAME = 'users' AND s.INDEX_NAME = 'users_employee_code_key'), '') = 'employee_code unique',
          'OK', 'FAIL')
UNION ALL
SELECT '03 every code has the format GS-YY-NNN',
       (SELECT COUNT(*) FROM users WHERE employee_code IS NOT NULL AND employee_code NOT REGEXP '^GS-[0-9]{2}-[0-9]{3,}$'),
       '0', IF((SELECT COUNT(*) FROM users WHERE employee_code IS NOT NULL AND employee_code NOT REGEXP '^GS-[0-9]{2}-[0-9]{3,}$') = 0, 'OK', 'FAIL')
UNION ALL
SELECT '04 no duplicate codes',
       (SELECT COUNT(*) - COUNT(DISTINCT employee_code) FROM users WHERE employee_code IS NOT NULL),
       '0', IF((SELECT COUNT(*) - COUNT(DISTINCT employee_code) FROM users WHERE employee_code IS NOT NULL) = 0, 'OK', 'FAIL')
UNION ALL
SELECT '05 CLIENT users with a stored (hidden) code',
       (SELECT COUNT(*) FROM users u LEFT JOIN roles r ON r.id = u.role_id
         WHERE u.employee_code IS NOT NULL
           AND (r.name = 'CLIENT'
                OR EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT'))),
       '0 right after 02 (later: former staff changed to CLIENT keep a hidden code)',
       IF((SELECT COUNT(*) FROM users u LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.employee_code IS NOT NULL
              AND (r.name = 'CLIENT'
                   OR EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT'))) = 0,
          'OK', 'INFO: expected later; must be OK right after 02')
UNION ALL
SELECT '06 every coded staff user has a joining date in the code year (YY); CLIENT users excluded',
       (SELECT COUNT(*) FROM users u LEFT JOIN roles r ON r.id = u.role_id
         WHERE u.employee_code IS NOT NULL
           AND (u.joining_date IS NULL OR SUBSTRING(u.employee_code, 4, 2) <> DATE_FORMAT(u.joining_date, '%y'))
           AND (r.name IS NULL OR r.name <> 'CLIENT')
           AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')),
       '0',
       IF((SELECT COUNT(*) FROM users u LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.employee_code IS NOT NULL
              AND (u.joining_date IS NULL OR SUBSTRING(u.employee_code, 4, 2) <> DATE_FORMAT(u.joining_date, '%y'))
              AND (r.name IS NULL OR r.name <> 'CLIENT')
              AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')) = 0,
          'OK', 'FAIL')
UNION ALL
SELECT '07 every 2026 staff user has a code',
       (SELECT COUNT(*) FROM users u LEFT JOIN roles r ON r.id = u.role_id
         WHERE u.employee_code IS NULL
           AND u.joining_date >= '2026-01-01' AND u.joining_date < '2027-01-01'
           AND (r.name IS NULL OR r.name <> 'CLIENT')
           AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')),
       '0',
       IF((SELECT COUNT(*) FROM users u LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.employee_code IS NULL
              AND u.joining_date >= '2026-01-01' AND u.joining_date < '2027-01-01'
              AND (r.name IS NULL OR r.name <> 'CLIENT')
              AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')) = 0,
          'OK', 'FAIL')
UNION ALL
SELECT '08 backfilled 2026 codes equal the code shown before (GS-26-<id>)',
       (SELECT COUNT(*) FROM users
         WHERE employee_code LIKE 'GS-26-%'
           AND employee_code <> CONCAT('GS-26-', IF(id < 1000, LPAD(id, 3, '0'), id))),
       '0 (right after 02; new users created later count up instead)',
       IF((SELECT COUNT(*) FROM users
            WHERE employee_code LIKE 'GS-26-%'
              AND employee_code <> CONCAT('GS-26-', IF(id < 1000, LPAD(id, 3, '0'), id))) = 0, 'OK', 'INFO: expected once new 2026 users exist')
UNION ALL
SELECT '09 codes assigned (compare with 01 row 10)',
       (SELECT COUNT(*) FROM users WHERE employee_code IS NOT NULL), '= 01 row 10', 'INFO'
UNION ALL
SELECT '10 codes for other joining years (only after the approved step 05)',
       (SELECT COUNT(*) FROM users WHERE employee_code IS NOT NULL AND employee_code NOT LIKE 'GS-26-%'),
       '0 right after 02',
       IF((SELECT COUNT(*) FROM users WHERE employee_code IS NOT NULL AND employee_code NOT LIKE 'GS-26-%') = 0, 'OK', 'INFO: step 05 ran')
UNION ALL
SELECT '11 staff still without a code (see Result 2)',
       (SELECT COUNT(*) FROM users u LEFT JOIN roles r ON r.id = u.role_id
         WHERE u.employee_code IS NULL
           AND (r.name IS NULL OR r.name <> 'CLIENT')
           AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')),
       '= 01 rows 12 + 13', 'INFO';

-- Result 2: staff without a code
SELECT u.id AS user_id,
       COALESCE(r.name, '(no role)') AS primary_role,
       IF(u.deleted_at IS NULL, 'active', 'soft-deleted') AS record,
       u.joining_date AS users_joining_date,
       IF(u.joining_date IS NULL, 'no joining date', 'joining year not 2026') AS reason
  FROM users u LEFT JOIN roles r ON r.id = u.role_id
 WHERE u.employee_code IS NULL
   AND (r.name IS NULL OR r.name <> 'CLIENT')
   AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = u.id AND cr.name = 'CLIENT')
 ORDER BY u.id;
