-- =====================================================================================
-- Multi-role support: ROLLBACK, step 1 of 2 — snapshot user_roles BEFORE switching backends
--
-- WHEN: while the NEW backend is still live, IMMEDIATELY before switching back to the previous
-- backend (README.md Part B). From this moment until 04b-rollback-drop.sql has finished,
-- FREEZE all user and role editing in the app (no admin edits of users or roles).
--
-- What it does:
--   - creates the table user_roles_rollback_backup. It holds every user_roles row (id, user_id,
--     role_id, created_at), plus a snapshot taken at the same moment:
--       primary_role_id_at_copy  the user's users.role_id (primary role) at copy time
--       user_updated_at_at_copy  the user's users.updated_at at copy time (reporting only)
--       copied_at                when the copy was made
--   - changes nothing in user_roles, users or roles.
--
-- 05-restore-secondary-roles-from-copy.sql uses the primary-role snapshot to restore secondary
-- roles only for users whose primary role did not change while the previous backend was live.
--
-- It is deliberately NOT "IF NOT EXISTS": if a copy from an earlier rollback still exists, this
-- stops with error #1050 ("Table already exists") instead of silently keeping the old copy.
-- In that case, export the old copy first, then drop it, then run this again.
--
-- Result set (1): copy_rows = user_roles_rows, matching checksums, and status 'OK'.
-- users_out_of_sync_at_copy should be 0. Users counted there will not get secondary roles back.
-- =====================================================================================

CREATE TABLE `user_roles_rollback_backup` AS
SELECT ur.`id`, ur.`user_id`, ur.`role_id`, ur.`created_at`,
       u.`role_id`     AS `primary_role_id_at_copy`,
       u.`updated_at`  AS `user_updated_at_at_copy`,
       CURRENT_TIMESTAMP(3) AS `copied_at`
  FROM `user_roles` ur
  LEFT JOIN `users` u ON u.`id` = ur.`user_id`;

SELECT (SELECT COUNT(*) FROM `user_roles`) AS user_roles_rows,
       (SELECT COUNT(*) FROM `user_roles_rollback_backup`) AS copy_rows,
       (SELECT COALESCE(BIT_XOR(CRC32(CONCAT(`user_id`, ':', `role_id`))), 0) FROM `user_roles`) AS user_roles_checksum,
       (SELECT COALESCE(BIT_XOR(CRC32(CONCAT(`user_id`, ':', `role_id`))), 0) FROM `user_roles_rollback_backup`) AS copy_checksum,
       (SELECT COUNT(DISTINCT b.`user_id`) FROM `user_roles_rollback_backup` b
         WHERE b.`primary_role_id_at_copy` IS NULL
            OR NOT EXISTS (SELECT 1 FROM `user_roles_rollback_backup` p
                            WHERE p.`user_id` = b.`user_id` AND p.`role_id` = b.`primary_role_id_at_copy`)) AS users_out_of_sync_at_copy,
       IF((SELECT COUNT(*) FROM `user_roles`) = (SELECT COUNT(*) FROM `user_roles_rollback_backup`)
          AND (SELECT COALESCE(BIT_XOR(CRC32(CONCAT(`user_id`, ':', `role_id`))), 0) FROM `user_roles`)
            = (SELECT COALESCE(BIT_XOR(CRC32(CONCAT(`user_id`, ':', `role_id`))), 0) FROM `user_roles_rollback_backup`),
          'OK', 'STOP: copy differs') AS status;
