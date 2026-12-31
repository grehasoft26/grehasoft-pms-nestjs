-- =====================================================================================
-- Multi-role support: RE-DEPLOY ONLY — restore eligible secondary roles from the rollback copy
--
-- Use only when re-deploying the multi-role release after a rollback (README.md Part C):
--   1. 02-migration.sql  (rebuilds user_roles with each user's CURRENT primary role);
--   2. this file;
--   3. 03-post-verification.sql.
-- Needs the copy made by the current 04a-rollback-copy.sql. A copy in an older format stops
-- this file with error #1054 (Unknown column 'primary_role_id_at_copy'), and nothing is restored.
--
-- A copied SECONDARY role (a row whose role is not the user's primary role at copy time) is
-- restored only when ALL of these hold:
--   - the user and the role still exist, and none of them is soft-deleted: not the user, not
--     the role, not the user's primary role. This matches the backend: a soft-deleted role
--     grants nothing, a soft-deleted primary role blocks login, and soft-deleted users cannot
--     log in. Deactivated users (is_active = 0) are NOT skipped: an admin can re-activate them;
--   - the copy was consistent for that user: it contains the user's primary-role row;
--   - the user's primary role today is the SAME as at copy time (users.role_id unchanged).
--     So a user whose primary role was changed or cleared while the previous backend was live
--     gets NO secondary role back. That covers a demoted ADMIN, and a user whose new primary
--     was previously one of their secondary roles;
--   - neither the role nor the user's primary role is CLIENT (CLIENT is exclusive);
--   - the row is not already there.
-- The copy-time primary-role row is never restored as a secondary role.
-- Users created while the previous backend was live are not in the copy: they keep only the
-- primary role that 02 gave them.
--
-- Safe to re-run: a second run inserts nothing (NOT EXISTS).
-- It never changes users or roles.
--
-- Result sets:
--   (1) summary: eligible_secondary_rows = eligible_rows_present, and status 'OK';
--   (2) users whose copied secondary roles were NOT restored, with the reason. Review it after
--       the re-deploy, and reassign roles in the app where still wanted. Contains user ids and
--       usernames: do not share outside the team;
--   (3) restored users whose user record changed since the copy (INFO only: logins also change
--       it).
--
-- Run it only BEFORE the multi-role backend goes live again. Once 03 is OK, save this output,
-- export the copy, then DROP TABLE `user_roles_rollback_backup`; BEFORE deploying the backend.
-- If the copy stayed and this file were run after the new backend is live, it would give back
-- a secondary role that an admin removed after the re-deploy.
-- =====================================================================================

INSERT INTO `user_roles` (`user_id`, `role_id`, `created_at`)
SELECT b.`user_id`, b.`role_id`, b.`created_at`
  FROM `user_roles_rollback_backup` b
  JOIN `users` u  ON u.`id` = b.`user_id`
  JOIN `roles` r  ON r.`id` = b.`role_id`
  JOIN `roles` pr ON pr.`id` = u.`role_id`
 WHERE b.`primary_role_id_at_copy` IS NOT NULL
   AND b.`role_id` <> b.`primary_role_id_at_copy`
   AND u.`role_id` = b.`primary_role_id_at_copy`
   AND EXISTS (SELECT 1 FROM `user_roles_rollback_backup` p
                WHERE p.`user_id` = b.`user_id` AND p.`role_id` = b.`primary_role_id_at_copy`)
   AND u.`deleted_at` IS NULL
   AND r.`deleted_at` IS NULL
   AND pr.`deleted_at` IS NULL
   AND r.`name` <> 'CLIENT'
   AND pr.`name` <> 'CLIENT'
   AND NOT EXISTS (SELECT 1 FROM `user_roles` ur WHERE ur.`user_id` = b.`user_id` AND ur.`role_id` = b.`role_id`);

-- Result set 1: summary
SELECT COUNT(*) AS copied_secondary_rows,
       COALESCE(SUM(x.skip_reason IS NULL), 0) AS eligible_secondary_rows,
       COALESCE(SUM(x.skip_reason IS NULL AND x.present_now), 0) AS eligible_rows_present,
       COALESCE(SUM(x.skip_reason IS NOT NULL), 0) AS secondary_rows_not_restored,
       IF(COALESCE(SUM(x.skip_reason IS NULL), 0) = COALESCE(SUM(x.skip_reason IS NULL AND x.present_now), 0), 'OK', 'FAIL') AS status
  FROM (SELECT CASE
                 WHEN u.`id` IS NULL THEN 'user no longer exists'
                 WHEN r.`id` IS NULL THEN 'role no longer exists'
                 WHEN u.`deleted_at` IS NOT NULL THEN 'user is soft-deleted'
                 WHEN NOT EXISTS (SELECT 1 FROM `user_roles_rollback_backup` p
                                   WHERE p.`user_id` = b.`user_id` AND p.`role_id` = b.`primary_role_id_at_copy`)
                   THEN 'copy not consistent for this user'
                 WHEN u.`role_id` IS NULL THEN 'primary role cleared since the copy'
                 WHEN u.`role_id` <> b.`primary_role_id_at_copy` THEN 'primary role changed since the copy'
                 WHEN pr.`deleted_at` IS NOT NULL THEN 'primary role is soft-deleted'
                 WHEN r.`deleted_at` IS NOT NULL THEN 'role is soft-deleted'
                 WHEN r.`name` = 'CLIENT' OR pr.`name` = 'CLIENT' THEN 'CLIENT is exclusive'
                 ELSE NULL
               END AS skip_reason,
               EXISTS (SELECT 1 FROM `user_roles` ur WHERE ur.`user_id` = b.`user_id` AND ur.`role_id` = b.`role_id`) AS present_now
          FROM `user_roles_rollback_backup` b
          LEFT JOIN `users` u  ON u.`id` = b.`user_id`
          LEFT JOIN `roles` r  ON r.`id` = b.`role_id`
          LEFT JOIN `roles` pr ON pr.`id` = u.`role_id`
         WHERE b.`primary_role_id_at_copy` IS NULL OR b.`role_id` <> b.`primary_role_id_at_copy`) x;

-- Result set 2: users whose copied secondary roles were NOT restored
SELECT x.user_id, x.username, x.skip_reason AS reason,
       x.primary_at_copy, x.primary_now,
       GROUP_CONCAT(x.role_label ORDER BY x.role_label SEPARATOR ', ') AS secondary_roles_not_restored
  FROM (SELECT b.`user_id` AS user_id, u.`username` AS username,
               COALESCE(r.`name`, CONCAT('role #', b.`role_id`)) AS role_label,
               COALESCE(cr.`name`, CONCAT('role #', b.`primary_role_id_at_copy`), '(none)') AS primary_at_copy,
               COALESCE(pr.`name`, '(none)') AS primary_now,
               CASE
                 WHEN u.`id` IS NULL THEN 'user no longer exists'
                 WHEN r.`id` IS NULL THEN 'role no longer exists'
                 WHEN u.`deleted_at` IS NOT NULL THEN 'user is soft-deleted'
                 WHEN NOT EXISTS (SELECT 1 FROM `user_roles_rollback_backup` p
                                   WHERE p.`user_id` = b.`user_id` AND p.`role_id` = b.`primary_role_id_at_copy`)
                   THEN 'copy not consistent for this user'
                 WHEN u.`role_id` IS NULL THEN 'primary role cleared since the copy'
                 WHEN u.`role_id` <> b.`primary_role_id_at_copy` THEN 'primary role changed since the copy'
                 WHEN pr.`deleted_at` IS NOT NULL THEN 'primary role is soft-deleted'
                 WHEN r.`deleted_at` IS NOT NULL THEN 'role is soft-deleted'
                 WHEN r.`name` = 'CLIENT' OR pr.`name` = 'CLIENT' THEN 'CLIENT is exclusive'
                 ELSE NULL
               END AS skip_reason
          FROM `user_roles_rollback_backup` b
          LEFT JOIN `users` u  ON u.`id` = b.`user_id`
          LEFT JOIN `roles` r  ON r.`id` = b.`role_id`
          LEFT JOIN `roles` pr ON pr.`id` = u.`role_id`
          LEFT JOIN `roles` cr ON cr.`id` = b.`primary_role_id_at_copy`
         WHERE b.`primary_role_id_at_copy` IS NULL OR b.`role_id` <> b.`primary_role_id_at_copy`) x
 WHERE x.skip_reason IS NOT NULL
 GROUP BY x.user_id, x.username, x.skip_reason, x.primary_at_copy, x.primary_now
 ORDER BY x.user_id;

-- Result set 3 (INFO): restored users whose user record changed since the copy
SELECT COUNT(DISTINCT b.`user_id`) AS restored_users_changed_since_copy_info
  FROM `user_roles_rollback_backup` b
  JOIN `users` u ON u.`id` = b.`user_id`
  JOIN `user_roles` ur ON ur.`user_id` = b.`user_id` AND ur.`role_id` = b.`role_id`
 WHERE b.`role_id` <> b.`primary_role_id_at_copy`
   AND u.`role_id` = b.`primary_role_id_at_copy`
   AND u.`updated_at` <> b.`user_updated_at_at_copy`;
