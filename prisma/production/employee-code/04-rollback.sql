-- =====================================================================================
-- Employee Code: ROLLBACK (removes users.employee_code)
--
-- Only if the Employee Code release must be undone. ORDER MATTERS:
--   1. Redeploy the previous backend first (the new one reads users.employee_code and fails
--      without it). See README.md, "Rollback".
--   2. Then run this file in phpMyAdmin.
--
-- Step 1 copies every stored code into users_employee_code_rollback_backup. CREATE TABLE fails
-- (error 1050) if that table already exists; phpMyAdmin then stops and nothing is dropped, so an
-- older copy is never overwritten. Rename or export the old copy first.
-- Step 2 drops the index and the column. Nothing else in `users` changes.
-- =====================================================================================

CREATE TABLE `users_employee_code_rollback_backup` ENGINE=InnoDB AS
SELECT `id` AS `user_id`, `employee_code`, CURRENT_TIMESTAMP(3) AS `copied_at`
  FROM `users`
 WHERE `employee_code` IS NOT NULL;

ALTER TABLE `users`
  DROP INDEX `users_employee_code_key`,
  DROP COLUMN `employee_code`;

-- Result: column gone (0), copy rows (= codes before the rollback)
SELECT (SELECT COUNT(*) FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'employee_code') AS employee_code_columns_left,
       (SELECT COUNT(*) FROM `users_employee_code_rollback_backup`) AS codes_copied;
