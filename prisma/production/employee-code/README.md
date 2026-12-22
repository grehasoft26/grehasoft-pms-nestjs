# Employee Code: production SQL package

Adds the permanent Employee Code (`GS-YY-NNN`) to `users`. The production database has no
`_prisma_migrations` table, so Prisma migrations are never run there. Run these reviewed files in
Hostinger phpMyAdmin instead. Each file is pasted whole into the SQL tab of the production database.

**Prerequisite:** the multi-role package (`../multi-role-user-roles/`) is already applied (`user_roles` exists).

| File | Changes data | When |
|---|---|---|
| `01-pre-checks.sql` | no | before 02 |
| `02-migration.sql` | yes: adds the column and index, backfills 2026 staff | release |
| `03-post-verification.sql` | no | after 02, and after 05b |
| `04-rollback.sql` | yes: removes the column (after copying the codes) | only to undo the release |
| `05a-preview-other-years.sql` | no | optional, separately approved |
| `05b-assign-other-years.sql` | yes: numbers staff of other joining years | optional, separately approved |
| `06-restore-codes-from-rollback-backup.sql` | yes: puts back the codes saved by 04 | only when re-releasing after 04 |

`02-migration.sql` is **one-time**. It adds the column and the index in one `ALTER TABLE`. If the column already exists (02 ran before), that statement fails with `#1060 Duplicate column name` and phpMyAdmin stops before the backfill. Nothing is changed. Never edit 02 to make it re-runnable: use 03 to check an existing installation.

## Rules applied (approved 2026-12-22)

- The code belongs to the user, not to a role: one code per user, multi-role included. Changing the primary role never changes it.
- YY is the year of `users.joining_date` (the user form). The HR record (`employees.joining_date`) does not drive it.
- CLIENT users never get a code. A staff member who becomes CLIENT keeps the stored code **and the joining date**; the API hides the code. If they become staff again, the same code is shown again.
- Joining Date is required for staff only (any role other than CLIENT). Users without a role and CLIENT users may have none. When a user without a role, or a CLIENT, is given a staff role, a Joining Date is required.
- Only joining years 2000–2099 are accepted (`Joining Date must be between 2000-01-01 and 2099-12-31.`). Staff with a stored year outside that range get no code until the date is corrected (01 row 17).
- New codes take the highest serial stored for that year + 1. Soft-deleted users count, so their numbers are not issued again. Each year starts at 001.
- **Known limitation (accepted, no counter table):** when the user holding the highest serial of a year moves to another year, or that code is corrected by a Super Admin, the old highest number is no longer stored and can be issued again to the next new user of that year. Numbers in the middle of a year are never reused. The unique index guarantees that two users never hold the same code at the same time.
- **Backfill (02):** only staff whose joining date is in 2026 get a code. It is the code they are shown today, `GS-26-<id>`. Ids of 1000 and above keep every digit, e.g. `GS-26-1005`. Nobody else gets a code, and no date is invented.
- **Other joining years (05):** numbered only after their dates are reviewed and the step is approved. Per year, numbering follows joining-date then id order, after the highest serial already in use.

## Release order

1. **Freeze user editing.** Nobody creates or edits users until step 6.
2. **Run `01-pre-checks.sql`.**
   - Result 1 must have no `STOP`.
   - Save Results 2 and 3 (export or screenshot).
   - Result 3 is the review list: ids, roles and dates only.
3. **Run `02-migration.sql`.** Its summary `codes_assigned` must equal 01 row 10.
4. **Run `03-post-verification.sql`.**
   - Rows 01–08 and 10 must be `OK`; rows 09 and 11 are `INFO`. Right after 02, row 05 must be `OK` (no CLIENT has a code).
   - When 03 is run again later, row 05 may show `INFO`: staff changed to CLIENT keep their code, hidden. CLIENT users are left out of row 06.
   - Row 09 must equal 01 row 10.
   - Row 11 must equal 01 rows 12 + 13.
5. **Deploy the backend, then the frontend.** The backend must not run before step 3: it reads `users.employee_code`.
6. **Smoke test:**
   - open Users: the Employee Code column is filled for 2026 staff;
   - open a user's details;
   - open Work Tracking and Reports (codes shown, no `GS-26-7` style values);
   - create a test staff user only if a test account is allowed.
7. **End the freeze.**

## Review list (01 Result 3) and step 05

Staff listed there have no code after 02. For each one:

- **No joining date:** enter it in the user form. A code is assigned automatically on save.
- **HR record disagrees:** confirm which date is right and correct `users.joining_date` in the user form.
- **Joining year not 2026:** wait for step 05.

Step 05, only with separate approval:

1. Freeze user editing.
2. Run `05a-preview-other-years.sql` (read-only) and approve its list.
3. Run `05b-assign-other-years.sql`. It writes exactly the previewed codes.
4. Run `03-post-verification.sql`: row 10 becomes `INFO: step 05 ran`.

Run 05 soon after the release. Until then, a new backdated user of such a year gets the next number at once, ahead of older colleagues.

## If a pre-check says STOP

- **Rows 02 / 03 (column or index exists):** the migration already ran. Run 03 instead.
- **Row 05 (no `user_roles`):** apply the multi-role package first.
- **Row 01 / 06 / 16:** unexpected server or schema. Stop and investigate.

## If verification fails

Do not deploy the backend. Note the failing row and its `actual` value.

- **Row 05 right after 02 (a CLIENT has a code):** 02 must never give a CLIENT a code. Run `UPDATE users SET employee_code = NULL WHERE id = <id>` for that id only, after review. (Later runs of 03: row 05 `INFO` is expected, do not clear those codes.)
- **Anything else:** use `04-rollback.sql` and investigate.

## Rollback

1. **Redeploy the previous backend first.** The new backend fails without the column.
2. **Run `04-rollback.sql`.**
   - It copies every stored code into `users_employee_code_rollback_backup`, then drops the index and the column. No other `users` data changes.
   - If the copy table already exists it stops with `#1050` before dropping anything.
   - Keep `users_employee_code_rollback_backup`: it is needed to re-release without losing codes.

## Restore after a rollback (re-release)

The copy from 04 holds every code that existed (2026 backfill, codes issued by the app, step 05, hidden CLIENT codes). 02 alone would only re-apply the 2026 rule, so codes issued later would change. Order:

1. **Freeze user editing.** The previous backend is still running.
2. **Run `01-pre-checks.sql`.** Row 04 shows `INFO: re-release`. No `STOP` rows.
3. **Run `02-migration.sql`.** Column and index are added again; 2026 staff get `GS-26-<id>`.
4. **Run `06-restore-codes-from-rollback-backup.sql`** right away.
   - Step 1 fails (`#1146` / `#1054`) and nothing changes if the copy or the column is missing.
   - Steps 2–3 run in one transaction: users in the copy get exactly their saved code back; users not in the copy keep what 02 gave them. The unique index stays in place, so duplicates are impossible.
   - Step 4 lists every row of the copy. Every row should say `restored`. A `skipped` row (user deleted, malformed or duplicated code, code held by a user not in the copy) is left for review; a Super Admin can correct that user's code through the API.
   - Running 06 again changes nothing.
5. **Run `03-post-verification.sql`.** Rows 08 and 10 may show `INFO` (codes issued later than the backfill). Row 05 may show `INFO` (hidden CLIENT codes restored).
6. **Deploy the backend, then the frontend.** Smoke test, end the freeze.
7. **After review:** export `users_employee_code_rollback_backup`, then drop it by hand (`DROP TABLE users_employee_code_rollback_backup;`). Until it is dropped, a new 04 refuses to run (`#1050`).

## Backups

- **A FULL restore of a backup made before this release** recreates `users` without the column. The backend then adds the column and index back and re-applies the 2026 rule. The restore result reports this as `employee_code_restore`. Other years must then be numbered again with step 05.
- **A CATEGORY (JSON) restore** keeps the codes in the snapshot when the snapshot has them.

## Tested

The package was tested on a throwaway MariaDB 12.3.4, through the mariadb client and through phpMyAdmin 5.2.2 (the Hostinger version): 62/62 checks.

- The database was built from the production structure (2026-12-21 dump), plus the multi-role migration and synthetic users only.
- Covered:
  - 01 values and review list;
  - 02 codes, including soft-deleted, no-role and id ≥ 1000 users, with no other column changed;
  - the second run of 02 is refused;
  - the unique index rejects duplicates;
  - 03 detects 5 broken states;
  - 05a/05b numbering, including codes issued meanwhile and 999 → 1000;
  - rollback and re-apply;
  - restore after rollback (06): exact codes back, including app-issued, other-year and hidden CLIENT codes; skipped rows reported; second run changes nothing; a missing copy stops before any change;
  - 03 rows 05/06 with a hidden CLIENT code;
  - 01 row 17 and 05a/05b skip joining years outside 2000–2099;
  - the Prisma migration file gives the same result;
  - Prisma schema vs. database: no difference on `users`.
- Hostinger defaults (foreign-key-check setting, display row limit) still need a manual look.
- All result sets are small, except 01 Result 3 / 03 Result 2. Show all rows before reading those.
