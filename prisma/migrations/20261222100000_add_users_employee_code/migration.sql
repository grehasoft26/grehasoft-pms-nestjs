-- AlterTable: permanent Employee Code (GS-YY-NNN), one per user, unique.
ALTER TABLE `users` ADD COLUMN `employee_code` VARCHAR(20) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `users_employee_code_key` ON `users`(`employee_code`);

-- Backfill (approved rule): only staff whose joining date is in 2026 keep the code they were already shown,
-- GS-26-<id> (three digits, more for ids of 1000 and above). Soft-deleted staff are included so their numbers
-- are never issued again. Staff = no CLIENT primary role and no CLIENT row in user_roles.
-- Staff with another joining year or no joining date are left NULL and must be reviewed first
-- (see prisma/production/employee-code/). Safe to run more than once: only NULL codes are set.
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
