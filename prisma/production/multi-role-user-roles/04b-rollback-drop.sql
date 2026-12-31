-- =====================================================================================
-- Multi-role support: ROLLBACK, step 2 of 2 — remove user_roles (REQUIRED after a rollback)
--
-- WHEN: right after the previous backend is confirmed live (README.md Part B), still within
-- the editing freeze that started at 04a.
--
-- Why it is required:
--   - the previous backend changes users.role_id but never user_roles;
--   - rows left in place would go stale, and a later re-deploy of the multi-role backend would
--     grant them again (for example a demoted ADMIN).
--   - Dropping the table removes that risk. The snapshot made by 04a stays in
--     user_roles_rollback_backup.
--
-- Guard (statement 1): the DROP below runs only if the copy
--   - exists                  (otherwise error #1146 "Table ... doesn't exist");
--   - is the current format   (otherwise error #1054 "Unknown column 'primary_role_id_at_copy'");
--   - matches user_roles      (otherwise error #1242 "Subquery returns more than 1 row"):
--     the same row count, and exactly the same (user_id, role_id) pairs: every live pair is in
--     the copy and every copied pair is live (an exact comparison, not a checksum, so a role
--     moved from one user to another is also caught).
--   phpMyAdmin stops at the first error, so on any of these errors nothing is dropped.
--   #1242 means the multi-role backend changed role assignments after 04a ran (the freeze was
--   not kept). See README.md Part B for what to do.
--   Limitation: the guard proves the copied ASSIGNMENTS equal the live table. It cannot prove
--   WHEN the primary-role snapshot was taken. That is why 04a must run before the switch, and
--   editing must stay frozen until this file has run.
--
-- What it then does:
--   - drops ONLY user_roles, with its own two foreign keys and indexes;
--   - users and roles are not touched: the foreign keys point FROM user_roles TO users/roles,
--     so dropping user_roles cannot delete or change any user or role.
--
-- Result sets:
--   (1) the guard, showing 'copy matches user_roles';
--   (2) user_roles_tables_left = 0, copy_present = 1, users_rows / roles_rows unchanged, and
--       users_role_fingerprint (compare with row 17 of a fresh 01-pre-checks.sql run).
-- Running it again after a successful drop stops at the guard with #1146 (user_roles is gone).
-- That is harmless.
-- =====================================================================================

SELECT (SELECT 'copy matches user_roles'
        UNION ALL
        SELECT 'MISMATCH' FROM DUAL
         WHERE (SELECT COUNT(*) FROM `user_roles`)
            <> (SELECT COUNT(*) FROM `user_roles_rollback_backup` WHERE `primary_role_id_at_copy` IS NULL OR `primary_role_id_at_copy` IS NOT NULL)
            OR EXISTS (SELECT 1 FROM `user_roles` ur
                        WHERE NOT EXISTS (SELECT 1 FROM `user_roles_rollback_backup` b
                                           WHERE b.`user_id` = ur.`user_id` AND b.`role_id` = ur.`role_id`))
            OR EXISTS (SELECT 1 FROM `user_roles_rollback_backup` b
                        WHERE NOT EXISTS (SELECT 1 FROM `user_roles` ur
                                           WHERE ur.`user_id` = b.`user_id` AND ur.`role_id` = b.`role_id`))
       ) AS rollback_copy_guard;

DROP TABLE IF EXISTS `user_roles`;

SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_roles') AS user_roles_tables_left,
       (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_roles_rollback_backup') AS copy_present,
       (SELECT COUNT(*) FROM users) AS users_rows,
       (SELECT COUNT(*) FROM roles) AS roles_rows,
       (SELECT CONCAT(COUNT(*), '/', COALESCE(SUM(role_id), 0), '/', COALESCE(BIT_XOR(CRC32(CONCAT(id, ':', COALESCE(role_id, '-')))), 0)) FROM users) AS users_role_fingerprint;
