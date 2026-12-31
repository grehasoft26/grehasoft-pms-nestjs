-- =====================================================================================
-- Multi-role support: PRE-MIGRATION CHECKS (read-only)
--
-- Run in Hostinger phpMyAdmin on the production database BEFORE 02-migration.sql.
-- It changes nothing. It returns 2 result sets and no personal data (counts, role names only).
--
-- Result 1 (go / no-go):
--   every row must show status 'OK' or 'INFO'.
--   Any 'STOP' row: do not run 02-migration.sql. See README.md, "If a pre-check says STOP".
-- Result 2 (users per primary role):
--   save it (screenshot or export). 03-post-verification.sql must show the same numbers.
--
-- Written for production MariaDB 12.3.x. Row 01 STOPs on any other engine or version: the
-- package was tested on MariaDB 12.3.4 only.
-- =====================================================================================

-- Result 1: go / no-go
SELECT '01 server is MariaDB 12.3.x (production: 12.3.4-MariaDB-log)' AS check_name, VERSION() AS actual,
       '12.3.x-MariaDB' AS expected,
       IF(VERSION() LIKE '12.3.%' AND VERSION() LIKE '%MariaDB%', 'OK', 'STOP: unexpected database engine or version') AS status
UNION ALL
SELECT '02 user_roles table does not exist yet',
       COUNT(*), '0',
       IF(COUNT(*) = 0, 'OK', 'STOP: user_roles already exists')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_roles'
UNION ALL
SELECT '03 no leftover rollback copy (user_roles_rollback_backup)',
       COUNT(*), '0',
       IF(COUNT(*) = 0, 'OK', 'STOP: an earlier rollback copy exists')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_roles_rollback_backup'
UNION ALL
SELECT '04 users and roles exist and are InnoDB',
       COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', ENGINE) ORDER BY TABLE_NAME), 'missing'), 'roles=InnoDB,users=InnoDB',
       IF(SUM(ENGINE = 'InnoDB') = 2, 'OK', 'STOP')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('users', 'roles')
UNION ALL
SELECT '05 users.id, users.role_id, roles.id are signed INT (foreign keys need the same type)',
       COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '.', COLUMN_NAME, '=', COLUMN_TYPE) ORDER BY TABLE_NAME, COLUMN_NAME), 'missing'),
       'all three signed INT (shown as int or int(11))',
       IF(SUM(DATA_TYPE = 'int' AND COLUMN_TYPE NOT LIKE '%unsigned%') = 3, 'OK', 'STOP')
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND ((TABLE_NAME = 'users' AND COLUMN_NAME IN ('id', 'role_id')) OR (TABLE_NAME = 'roles' AND COLUMN_NAME = 'id'))
UNION ALL
SELECT '06 users / roles table collation',
       COALESCE(GROUP_CONCAT(CONCAT(TABLE_NAME, '=', TABLE_COLLATION) ORDER BY TABLE_NAME), 'missing'),
       'roles=utf8mb4_unicode_ci,users=utf8mb4_unicode_ci',
       IF(SUM(TABLE_COLLATION = 'utf8mb4_unicode_ci') = 2, 'OK', 'INFO: differs; not blocking (integer keys only)')
  FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('users', 'roles')
UNION ALL
SELECT '07 existing FK users.role_id -> roles.id named users_role_id_fkey',
       COALESCE(GROUP_CONCAT(CONCAT(CONSTRAINT_NAME, '(', COLUMN_NAME, '->', REFERENCED_TABLE_NAME, '.', REFERENCED_COLUMN_NAME, ')')
                             ORDER BY CONSTRAINT_NAME SEPARATOR ' | '), 'none'),
       'users_role_id_fkey(role_id->roles.id)',
       IF(COALESCE(GROUP_CONCAT(CONCAT(CONSTRAINT_NAME, '(', COLUMN_NAME, '->', REFERENCED_TABLE_NAME, '.', REFERENCED_COLUMN_NAME, ')')
                                ORDER BY CONSTRAINT_NAME SEPARATOR ' | '), 'none') = 'users_role_id_fkey(role_id->roles.id)',
          'OK', 'STOP: primary-role foreign key missing, renamed, remapped or duplicated')
  FROM information_schema.KEY_COLUMN_USAGE
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND REFERENCED_TABLE_NAME IS NOT NULL
   AND (COLUMN_NAME = 'role_id' OR REFERENCED_TABLE_NAME = 'roles' OR CONSTRAINT_NAME = 'users_role_id_fkey')
UNION ALL
SELECT '08 no constraint name already taken (user_roles_*)',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'STOP')
  FROM information_schema.TABLE_CONSTRAINTS
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME LIKE 'user\_roles\_%'
UNION ALL
SELECT '09 users whose role_id points to a missing role',
       COUNT(*), '0', IF(COUNT(*) = 0, 'OK', 'STOP: invalid role references')
  FROM users u LEFT JOIN roles r ON r.id = u.role_id
 WHERE u.role_id IS NOT NULL AND r.id IS NULL
UNION ALL
SELECT '10 foreign key checks are ON in this session',
       @@SESSION.foreign_key_checks, '1',
       IF(@@SESSION.foreign_key_checks = 1, 'OK', 'STOP: foreign_key_checks is OFF')
UNION ALL
SELECT '11 exactly one role named CLIENT',
       COUNT(*), '1', IF(COUNT(*) = 1, 'OK', 'INFO: check role names before continuing')
  FROM roles WHERE name = 'CLIENT'
UNION ALL
SELECT '12 users (all, including soft-deleted)', COUNT(*), 'info', 'INFO' FROM users
UNION ALL
SELECT '13 users with a role_id = rows the backfill will insert', COUNT(*), 'note this number', 'INFO'
  FROM users WHERE role_id IS NOT NULL
UNION ALL
SELECT '14 users without a role_id (get no row; unchanged)', COUNT(*), 'info', 'INFO'
  FROM users WHERE role_id IS NULL
UNION ALL
SELECT '15 soft-deleted users with a role_id (get a row, as in the app)', COUNT(*), 'info', 'INFO'
  FROM users WHERE deleted_at IS NOT NULL AND role_id IS NOT NULL
UNION ALL
SELECT '16 users whose primary role is soft-deleted (get a row; it grants nothing)', COUNT(*), 'info', 'INFO'
  FROM users u JOIN roles r ON r.id = u.role_id WHERE r.deleted_at IS NOT NULL
UNION ALL
SELECT '17 users.role_id fingerprint (must be identical in 03)',
       CONCAT(COUNT(*), '/', COALESCE(SUM(role_id), 0), '/', COALESCE(BIT_XOR(CRC32(CONCAT(id, ':', COALESCE(role_id, '-')))), 0)),
       'note this value', 'INFO'
  FROM users;

-- Result 2: users per primary role (save it; compare with 03-post-verification.sql)
SELECT r.id AS role_id, r.name AS role_name, IF(r.deleted_at IS NULL, 'active', 'soft-deleted') AS role_state,
       COUNT(u.id) AS users_with_this_primary_role
  FROM roles r LEFT JOIN users u ON u.role_id = r.id
 GROUP BY r.id, r.name, r.deleted_at
 ORDER BY r.id;
