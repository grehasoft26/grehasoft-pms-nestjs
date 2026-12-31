-- =====================================================================================
-- Multi-role support: POST-MIGRATION VERIFICATION (read-only)
--
-- Run right after 02-migration.sql, BEFORE deploying the new backend. It changes nothing.
-- It returns 2 result sets, with no personal data.
--
-- Result 1: every row must show 'OK' (or 'INFO' where noted).
-- Row 13 must show EXACTLY the fingerprint that 01-pre-checks.sql printed in its row 17.
-- Result 2: users_with_this_primary_role must equal user_roles_rows on every line, and must
-- equal the numbers that 01-pre-checks.sql printed.
--
-- Re-runnable at any time. Once the new backend is in use and secondary roles are assigned:
--   - row 08 becomes INFO, and rows 08 and 09 can differ;
--   - row 13 changes whenever a user's primary role changes.
-- Row 11 (CLIENT combined) must stay 0 forever.
-- =====================================================================================

-- Result 1
-- Row 01 reads information_schema only inside subqueries, on purpose: phpMyAdmin switches the
-- session to the database of the first table in the first SELECT, and information_schema there
-- would make every later `user_roles` reference fail with #1109.
SELECT '01 user_roles exists and is InnoDB' AS check_name,
       (SELECT COALESCE(MAX(ENGINE), 'missing') FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_roles') AS actual,
       'InnoDB' AS expected,
       IF((SELECT MAX(ENGINE) FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_roles') = 'InnoDB', 'OK', 'FAIL') AS status
UNION ALL
SELECT '02 table collation', COALESCE(MAX(TABLE_COLLATION), 'missing'), 'utf8mb4_unicode_ci',
       IF(MAX(TABLE_COLLATION) = 'utf8mb4_unicode_ci', 'OK', 'FAIL')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_roles'
UNION ALL
SELECT '03 columns', cols,
       'id int(11) NOT NULL auto_increment, user_id int(11) NOT NULL, role_id int(11) NOT NULL, created_at datetime(3) NOT NULL',
       IF(cols = 'id int(11) NOT NULL auto_increment, user_id int(11) NOT NULL, role_id int(11) NOT NULL, created_at datetime(3) NOT NULL', 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(TRIM(CONCAT(COLUMN_NAME, ' ', COLUMN_TYPE, IF(IS_NULLABLE = 'NO', ' NOT NULL', ' NULL'), ' ', EXTRA))
                                     ORDER BY ORDINAL_POSITION SEPARATOR ', '), 'missing') AS cols
          FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_roles') c
UNION ALL
SELECT '04 created_at default', COALESCE(MAX(COLUMN_DEFAULT), 'none'), 'current_timestamp(3)',
       IF(LOWER(MAX(COLUMN_DEFAULT)) = 'current_timestamp(3)', 'OK', 'FAIL')
  FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_roles' AND COLUMN_NAME = 'created_at'
UNION ALL
SELECT '05 indexes', idx, 'PRIMARY(id) | user_roles_role_id_idx(role_id) | user_roles_user_id_role_id_key UNIQUE(user_id,role_id)',
       IF(idx = 'PRIMARY(id) | user_roles_role_id_idx(role_id) | user_roles_user_id_role_id_key UNIQUE(user_id,role_id)', 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(i ORDER BY i SEPARATOR ' | '), 'missing') AS idx FROM (
          SELECT CONCAT(INDEX_NAME, IF(NON_UNIQUE = 0 AND INDEX_NAME <> 'PRIMARY', ' UNIQUE', ''), '(', GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX), ')') AS i
            FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_roles'
           GROUP BY INDEX_NAME, NON_UNIQUE) x) y
UNION ALL
SELECT '06 foreign keys', fks,
       'user_roles_role_id_fkey(role_id->roles.id ON DELETE RESTRICT ON UPDATE CASCADE) | user_roles_user_id_fkey(user_id->users.id ON DELETE CASCADE ON UPDATE CASCADE)',
       IF(fks = 'user_roles_role_id_fkey(role_id->roles.id ON DELETE RESTRICT ON UPDATE CASCADE) | user_roles_user_id_fkey(user_id->users.id ON DELETE CASCADE ON UPDATE CASCADE)', 'OK', 'FAIL')
  FROM (SELECT COALESCE(GROUP_CONCAT(CONCAT(rc.CONSTRAINT_NAME, '(', k.COLUMN_NAME, '->', k.REFERENCED_TABLE_NAME, '.', k.REFERENCED_COLUMN_NAME,
                                   ' ON DELETE ', rc.DELETE_RULE, ' ON UPDATE ', rc.UPDATE_RULE, ')') ORDER BY rc.CONSTRAINT_NAME SEPARATOR ' | '), 'missing') AS fks
          FROM information_schema.REFERENTIAL_CONSTRAINTS rc
          JOIN information_schema.KEY_COLUMN_USAGE k
            ON k.CONSTRAINT_SCHEMA = rc.CONSTRAINT_SCHEMA AND k.CONSTRAINT_NAME = rc.CONSTRAINT_NAME AND k.TABLE_NAME = rc.TABLE_NAME
         WHERE rc.CONSTRAINT_SCHEMA = DATABASE() AND rc.TABLE_NAME = 'user_roles') z
UNION ALL
SELECT '07 users with a role_id but no matching primary row',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'FAIL')
  FROM users u LEFT JOIN user_roles ur ON ur.user_id = u.id AND ur.role_id = u.role_id
 WHERE u.role_id IS NOT NULL AND ur.id IS NULL
UNION ALL
SELECT '08 rows = users with a role_id (compare with 01 row 13)',
       CONCAT((SELECT COUNT(*) FROM user_roles), ' rows / ', (SELECT COUNT(*) FROM users WHERE role_id IS NOT NULL), ' users'), 'equal',
       IF((SELECT COUNT(*) FROM user_roles) = (SELECT COUNT(*) FROM users WHERE role_id IS NOT NULL), 'OK',
          'INFO: differs; expected only after secondary roles are assigned')
UNION ALL
SELECT '09 secondary (non-primary) rows',
       COUNT(*), '0 right after the migration', IF(COUNT(*) = 0, 'OK', 'INFO: secondary roles assigned')
  FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.role_id <> u.role_id
UNION ALL
SELECT '10 rows for users without a role_id',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'FAIL')
  FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE u.role_id IS NULL
UNION ALL
SELECT '11 users with CLIENT combined with another role',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'FAIL')
  FROM (SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id
         GROUP BY ur.user_id HAVING SUM(r.name = 'CLIENT') > 0 AND COUNT(*) > 1) c
UNION ALL
SELECT '12 duplicate (user_id, role_id) rows or rows pointing to a missing user/role',
       (SELECT COUNT(*) FROM (SELECT user_id, role_id FROM user_roles GROUP BY user_id, role_id HAVING COUNT(*) > 1) d)
     + (SELECT COUNT(*) FROM user_roles ur LEFT JOIN users u ON u.id = ur.user_id LEFT JOIN roles r ON r.id = ur.role_id WHERE u.id IS NULL OR r.id IS NULL),
       '0',
       IF((SELECT COUNT(*) FROM (SELECT user_id, role_id FROM user_roles GROUP BY user_id, role_id HAVING COUNT(*) > 1) d)
        + (SELECT COUNT(*) FROM user_roles ur LEFT JOIN users u ON u.id = ur.user_id LEFT JOIN roles r ON r.id = ur.role_id WHERE u.id IS NULL OR r.id IS NULL) = 0, 'OK', 'FAIL')
UNION ALL
SELECT '13 users.role_id fingerprint (must equal 01 row 17)',
       CONCAT(COUNT(*), '/', COALESCE(SUM(role_id), 0), '/', COALESCE(BIT_XOR(CRC32(CONCAT(id, ':', COALESCE(role_id, '-')))), 0)),
       'same as 01-pre-checks row 17', 'COMPARE'
  FROM users;

-- Result 2: compare with Result 2 of 01-pre-checks.sql
SELECT r.id AS role_id, r.name AS role_name,
       (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS users_with_this_primary_role,
       (SELECT COUNT(*) FROM user_roles ur WHERE ur.role_id = r.id) AS user_roles_rows
  FROM roles r ORDER BY r.id;
