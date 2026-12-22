-- =====================================================================================
-- Employee Code: MIGRATION
--
-- Run in Hostinger phpMyAdmin on the production database, only after 01-pre-checks.sql
-- showed no STOP row, during the user-editing freeze (nobody creates or edits users).
--
-- 1. Adds users.employee_code VARCHAR(20) NULL with the unique index users_employee_code_key
--    (identical to prisma/migrations/20261222100000_add_users_employee_code).
-- 2. Backfill, approved rule: staff whose users.joining_date is in 2026 keep the code they are
--    shown today, GS-26-<id> (three digits; ids of 1000 and above keep every digit).
--    Soft-deleted staff are included so their numbers are never issued again.
--    Staff = no CLIENT primary role and no CLIENT row in user_roles.
--    Nobody else gets a code here: other years and undated staff are reviewed first (01, Result 3).
--
-- Runs as one ALTER and one UPDATE. If the ALTER fails (column or index exists), phpMyAdmin
-- stops and the UPDATE does not run. The UPDATE only fills empty codes, so running it again
-- changes nothing.
-- =====================================================================================

ALTER TABLE `users`
  ADD COLUMN `employee_code` VARCHAR(20) NULL,
  ADD UNIQUE INDEX `users_employee_code_key` (`employee_code`);

UPDATE `users` u
LEFT JOIN `roles` r ON r.`id` = u.`role_id`
SET u.`employee_code` = CONCAT('GS-26-', IF(u.`id` < 1000, LPAD(u.`id`, 3, '0'), u.`id`))
WHERE u.`employee_code` IS NULL
  AND u.`joining_date` >= '2026-01-01' AND u.`joining_date` < '2027-01-01'
  AND (r.`name` IS NULL OR r.`name` <> 'CLIENT')
  AND NOT EXISTS (
    SELECT 1 FROM `user_roles` ur JOIN `roles` cr ON cr.`id` = ur.`role_id`
    WHERE ur.`user_id` = u.`id` AND cr.`name` = 'CLIENT'
  );

-- Summary (compare with 01 row 10: codes_assigned must equal it)
SELECT COUNT(*) AS codes_assigned,
       MIN(`employee_code`) AS first_code,
       MAX(`employee_code`) AS last_code
  FROM `users` WHERE `employee_code` IS NOT NULL;
