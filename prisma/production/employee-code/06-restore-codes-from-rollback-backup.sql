-- =====================================================================================
-- Employee Code: RESTORE the codes saved by 04-rollback.sql (re-release after a rollback)
--
-- Only when the feature is released again after 04-rollback.sql ran. ORDER:
--   01-pre-checks.sql (row 04 shows INFO: the rollback copy exists)
--   -> 02-migration.sql (adds the column again; gives 2026 staff GS-26-<id>)
--   -> THIS FILE, right after 02, during the user-editing freeze, before the new backend runs
--   -> 03-post-verification.sql
--   -> deploy the backend
--   -> after review: export users_employee_code_rollback_backup, then drop it by hand.
--
-- What it does: every user in the copy gets back exactly the code they had before the rollback
-- (CLIENT users too: their code stays hidden, as before). Users not in the copy keep what 02 gave.
--
-- Safety:
--   * Step 1 reads the copy and users.employee_code by column name. If the copy is missing
--     (#1146), a column is missing (#1054) or 02 was not run, phpMyAdmin stops there and nothing
--     is changed.
--   * A row of the copy is restored only if: its user still exists, the code has the format
--     GS-YY-NNN, the code appears once in the copy, the user appears once in the copy, and no
--     user outside the copy holds the code. Any other row is skipped and listed in step 4.
--   * Steps 2-3 run in one transaction. The unique index stays in place, so a duplicate code can
--     never be written; if any statement fails, phpMyAdmin stops before COMMIT and the
--     transaction is rolled back (nothing changed).
--   * Running it again changes nothing (every restorable user already has the saved code).
--   * The copy itself is never changed or dropped by this file.
--
-- Written for MariaDB 12.3.x / phpMyAdmin 5.2.2 (MariaDB allows reading `users` in a subquery
-- of an UPDATE of `users`).
-- =====================================================================================

-- Step 1 (read-only): validate the copy and show what will be restored
SELECT COUNT(*) AS rows_in_copy,
       SUM(b.employee_code IS NULL OR b.employee_code NOT REGEXP '^GS-[0-9]{2}-[0-9]{3,}$') AS malformed_codes,
       SUM((SELECT COUNT(*) FROM users_employee_code_rollback_backup d WHERE d.employee_code = b.employee_code) > 1) AS rows_with_duplicate_code,
       SUM((SELECT COUNT(*) FROM users_employee_code_rollback_backup d WHERE d.user_id = b.user_id) > 1) AS rows_with_repeated_user,
       SUM(NOT EXISTS (SELECT 1 FROM users t WHERE t.id = b.user_id)) AS users_no_longer_existing,
       (SELECT COUNT(*) FROM users WHERE employee_code IS NOT NULL) AS codes_in_users_before_restore
  FROM users_employee_code_rollback_backup b;

START TRANSACTION;

-- Step 2: free the restorable users' codes that 02 gave them, where the saved code differs
-- (only users whose saved code will be written back in step 3)
UPDATE users u
JOIN users_employee_code_rollback_backup b ON b.user_id = u.id
SET u.employee_code = NULL
WHERE u.employee_code IS NOT NULL
  AND u.employee_code <> b.employee_code
  AND b.employee_code REGEXP '^GS-[0-9]{2}-[0-9]{3,}$'
  AND (SELECT COUNT(*) FROM users_employee_code_rollback_backup d WHERE d.employee_code = b.employee_code) = 1
  AND (SELECT COUNT(*) FROM users_employee_code_rollback_backup d WHERE d.user_id = b.user_id) = 1
  AND NOT EXISTS (SELECT 1 FROM users o
                   WHERE o.employee_code = b.employee_code
                     AND o.id <> b.user_id
                     AND NOT EXISTS (SELECT 1 FROM users_employee_code_rollback_backup ob WHERE ob.user_id = o.id));

-- Step 3: write the saved codes back (only into empty codes, only codes no user holds)
UPDATE users u
JOIN users_employee_code_rollback_backup b ON b.user_id = u.id
SET u.employee_code = b.employee_code
WHERE u.employee_code IS NULL
  AND b.employee_code REGEXP '^GS-[0-9]{2}-[0-9]{3,}$'
  AND (SELECT COUNT(*) FROM users_employee_code_rollback_backup d WHERE d.employee_code = b.employee_code) = 1
  AND (SELECT COUNT(*) FROM users_employee_code_rollback_backup d WHERE d.user_id = b.user_id) = 1
  AND NOT EXISTS (SELECT 1 FROM users o WHERE o.employee_code = b.employee_code);

COMMIT;

-- Step 4 (read-only): result per row of the copy. Every row should show 'restored'.
-- Any other row: see README.md, "Restore after a rollback".
SELECT b.user_id,
       b.employee_code AS saved_code,
       u.employee_code AS code_now,
       CASE
         WHEN u.id IS NULL THEN 'skipped: user no longer exists'
         WHEN u.employee_code = b.employee_code THEN 'restored'
         WHEN b.employee_code IS NULL OR b.employee_code NOT REGEXP '^GS-[0-9]{2}-[0-9]{3,}$' THEN 'skipped: saved code has a wrong format'
         WHEN (SELECT COUNT(*) FROM users_employee_code_rollback_backup d WHERE d.employee_code = b.employee_code) > 1 THEN 'skipped: saved code appears more than once in the copy'
         WHEN (SELECT COUNT(*) FROM users_employee_code_rollback_backup d WHERE d.user_id = b.user_id) > 1 THEN 'skipped: user appears more than once in the copy'
         ELSE CONCAT('skipped: code held by user ', COALESCE((SELECT MIN(o.id) FROM users o WHERE o.employee_code = b.employee_code), '?'),
                     IF(u.employee_code IS NULL, ' (this user has no code now)', ''))
       END AS result
  FROM users_employee_code_rollback_backup b
  LEFT JOIN users u ON u.id = b.user_id
 ORDER BY (u.employee_code <=> b.employee_code), b.user_id;
