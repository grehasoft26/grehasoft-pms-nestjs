# Multi-role users: production database migration runbook

This package adds one table, `user_roles`, to the production database and backfills it from `users.role_id`. It also describes the backend and frontend deployment that depends on it.

**Production target (confirmed in phpMyAdmin):**

- MariaDB `12.3.4-MariaDB-log`, x86_64.
- InnoDB, `utf8mb4_unicode_ci`.

The package was tested on a throwaway MariaDB 12.3.4 database. That database was built from production's real structure, all 57 tables, filled with made-up rows only. No production data was used.

> **Never run Prisma migration commands against production.**
> Production has no `_prisma_migrations` table and was never managed by `prisma migrate`.
> Do **not** run `prisma migrate deploy`, `prisma migrate resolve`, `prisma migrate dev`, `prisma db push` or `prisma migrate reset` against it, and do not create `_prisma_migrations`.
> The only supported way to apply this change is running the SQL files below by hand in phpMyAdmin.

## Package contents

| File | Part of | Purpose | Changes data? |
|---|---|---|---|
| `01-pre-checks.sql` | Normal procedure | Go/no-go checks and baseline numbers | No (read-only) |
| `02-migration.sql` | Normal procedure | Creates `user_roles` and adds one row per user from `users.role_id` | Yes (adds only) |
| `03-post-verification.sql` | Normal procedure | Checks structure, keys, backfill, CLIENT rule and integrity | No (read-only) |
| `04a-rollback-copy.sql` | Rollback only | Copies `user_roles` to `user_roles_rollback_backup`, with each user's primary role at copy time. Run **before** switching backends | Yes (new copy table) |
| `04b-rollback-drop.sql` | Rollback only | Drops `user_roles`. **Required** after every rollback. Refuses if the copy is missing, in an old format, or does not match `user_roles` | Yes (drops `user_roles`) |
| `05-restore-secondary-roles-from-copy.sql` | Re-deploy after a rollback | Brings back secondary roles from the copy, only for users whose primary role did not change | Yes (adds only) |

`CHANGES-FROM-ORIGINAL.md` explains what changed compared with the first version of this package, and why.

The structure created by `02-migration.sql` is the same as `prisma/schema.prisma` (model `UserRole`) and `prisma/migrations/20261219054024_add_user_roles`:

- the same columns, types and nullability;
- the same primary key, unique key `user_roles_user_id_role_id_key` and index `user_roles_role_id_idx`;
- the same foreign keys: `user_id` → `users.id` (ON DELETE CASCADE) and `role_id` → `roles.id` (ON DELETE RESTRICT), both ON UPDATE CASCADE.

After the migration, comparing the test copy with the Prisma schema showed nothing left for `user_roles`. Only the known, unrelated production drift remains:

- the 6 missing `seo_report*` tables;
- the extra `domains_domain_name_key` index;
- the `invoice_services.updated_at` default.

This package does not touch that drift.

## How to read the results

Every check returns a row with `check_name`, `actual`, `expected` and `status`.

| Status | Where | Meaning | What to do |
|---|---|---|---|
| `OK` | 01, 03 | Check passed | Continue |
| `INFO` | 01, 03 | Information to record, not a failure | Note the value; continue |
| `STOP` | 01, 04a | An unsafe condition was found | **Do not continue.** See "If a pre-check says STOP" or Part B |
| `FAIL` | 03, 05 | The result is not as expected | Do not deploy the backend. See "If a post-check says FAIL" or Part C |
| `COMPARE` | 03 row 13 | Must equal a value printed by 01 | Compare by eye; it must be identical |

phpMyAdmin stops at the first SQL error, and nothing after the error runs. An error message, such as `#1452` or `#1146`, is never a success.

Some files stop **on purpose** with an error, as a guard. Each case is listed with its file:

| Error | File | Meaning |
|---|---|---|
| `#1146` Table ... doesn't exist | 03 | `user_roles` does not exist, so none of the checks ran. Expected only after a rollback. Otherwise run 01 and report |
| `#1146` | 04b | The rollback copy is missing (04a was skipped), or `user_roles` was already dropped. Nothing was dropped by this run |
| `#1146` | 05 | The rollback copy is missing. Nothing was restored |
| `#1050` Table ... already exists | 04a | A rollback copy already exists. See Part B |
| `#1054` Unknown column 'primary_role_id_at_copy' | 04b, 05 | The copy was made by an older version of 04a. Nothing was dropped or restored. See Part B |
| `#1242` Subquery returns more than 1 row | 04b | The copy does not match `user_roles` (row count or role assignments differ). Nothing was dropped. See Part B |

An error that is **not** a guard:

| Error | File | Meaning |
|---|---|---|
| `#1109` Unknown table 'user_roles' in information_schema | 03 | An old version of 03 was pasted, which phpMyAdmin runs inside `information_schema`. Nothing was checked. Use the 03 from this package |

---

# Part A: normal migration procedure

## A1. Backup (required, before anything else)

1. **Hostinger hPanel:** go to Databases, then Backups, and generate a new backup of the production database. Wait until it appears in the list.
2. **phpMyAdmin export:**
   1. Select the production database, then choose **Export**, then **Custom**.
   2. Format: SQL. Select all tables. Choose structure **and** data, and tick "Add DROP TABLE".
   3. Output: "Save output to a file", with gzip compression.
   4. Save it as `pms-prod-before-multi-role-YYYYMMDD-HHMM.sql.gz`, and keep a copy off the server.
3. **Check the export:**
   - its size is plausible, not a few KB;
   - opening it shows `CREATE TABLE \`users\`` and `CREATE TABLE \`roles\``.
4. **Optional:** in the app, take a full backup from Admin → Backup System, and download it.

**Do not continue without a downloaded, checked backup.**

## A2. Before you start

- Pick a quiet time. The SQL takes seconds.
- **Freeze user and role editing** from A3 (01) until the new backend is live and its smoke tests (A7, backend part) have passed.
  - Tell all admins not to create, edit, deactivate or delete users or roles in that window.
  - Why: after 02 has run, the previous backend is still live. It changes `users.role_id` but never `user_roles`, so an edit there leaves a stale row. Example: an ADMIN demoted in that window would keep an ADMIN row, which the new backend would then grant.
- In phpMyAdmin, select the **production database** in the left panel, and check its name at the top of the page. Every file uses the currently selected database.
- Run each file in its own **SQL** tab: paste the whole file, then click **Go**.
- Do not restore any backup while you are between A3 and the backend deployment (A6).

### phpMyAdmin settings (once, before A3)

Hostinger's phpMyAdmin is version **5.2.2** (confirmed). The whole package was tested on MariaDB 12.3.4 with the official phpMyAdmin 5.2.2 release, and gave the same results as on 5.2.3 (see CHANGES-FROM-ORIGINAL.md). Hostinger can still set its own defaults, so check the settings below yourself; do not assume them.

phpMyAdmin's defaults hide part of the results. Change them before running any file:

1. **Settings → Main panel → Browse mode:**
   - **Number of rows** (`MaxRows`): 500 or more. The default, 25, shows only the first 25 rows of a result. 05's list of users not restored can be longer. Its page navigation runs the whole 05 file again (harmless, it inserts nothing the second time, but avoid it).
   - **Limit column characters** (`LimitChars`): 1000 or more. The default, 50, cuts values off with `...`, so many `actual` and `expected` values in 01 and 03 cannot be compared.
2. **SQL tab: keep "Enable foreign key checks" ticked** for every file. Unticking it turns foreign key checks off for that run only; 01's row 10 cannot see it. Tested: with it unticked, 02 inserted a row for a role that does not exist and reported success.
3. When you run 04b, phpMyAdmin asks you to confirm the `DROP TABLE`. Click **OK**: the guard at the start of 04b still decides whether anything is dropped.

What phpMyAdmin shows for each file (tested with phpMyAdmin 5.2.2 and 5.2.3; identical):

| File | Result sets, in order | On success |
|---|---|---|
| 01 | 2 (17 checks, then users per role) | No `STOP` row (except row 03 in Part C) |
| 02 | none: one message per statement | "N rows inserted" for the `INSERT`, N = 01 row 13 |
| 03 | 2 (13 checks, then one row per role) | See A5 |
| 04a | 1 | `status` = `OK` |
| 04b | 2 (guard, then outcome) | See Part B |
| 05 | 3 (summary, users not restored, INFO) | See Part C |

On an SQL error, phpMyAdmin shows a red box with `#nnnn - message`, and nothing after the failing statement runs.

### Database privileges

The phpMyAdmin database user needs **SELECT, INSERT, CREATE and DROP** on the production database. Tested on MariaDB 12.3.4:

| Privilege | Used by |
|---|---|
| SELECT | All files |
| CREATE | 02, 04a |
| INSERT | 02, 04a (its `CREATE TABLE … AS SELECT` inserts rows), 05 |
| DROP | 04b. Without it, 04b passes its guard, then stops with `#1142`, and nothing is dropped |

REFERENCES is **not** needed: MariaDB creates the foreign keys without it.

To check before A3 (read-only): run `SHOW GRANTS FOR CURRENT_USER();` in the SQL tab. Look for `ALL PRIVILEGES`, or all four privileges above, `ON` the production database.

## A3. Run `01-pre-checks.sql`

It returns **2 result sets**. Save both, as screenshots or exports.

**Result 1: go/no-go**

| Row | Check | Expected on production |
|---|---|---|
| 01 | server is MariaDB 12.3.x | `12.3.4-MariaDB-log`, OK |
| 02 | `user_roles` does not exist yet | `0`, OK |
| 03 | no leftover `user_roles_rollback_backup` | `0`, OK |
| 04 | users / roles are InnoDB | `roles=InnoDB,users=InnoDB`, OK |
| 05 | key column types are signed INT | `roles.id=int(11),users.id=int(11),users.role_id=int(11)`, OK (any signed `int` display passes; `unsigned` is STOP) |
| 06 | users / roles collation | both `utf8mb4_unicode_ci`, OK |
| 07 | existing FK, exactly `users_role_id_fkey` on `users.role_id → roles.id` | `users_role_id_fkey(role_id->roles.id)`, OK |
| 08 | no `user_roles_*` constraint name in use | `0`, OK |
| 09 | users whose `role_id` points to a missing role | `0`, OK |
| 10 | foreign key checks on | `1`, OK |
| 11 | exactly one role named `CLIENT` | `1`, OK |
| 12 | users in total (including soft-deleted) | a number (INFO) |
| 13 | users with a `role_id`: **rows the backfill will insert** | a number (INFO). **Write it down** |
| 14 | users without a `role_id` | a number (INFO). They get no row, which is unchanged behaviour |
| 15 | soft-deleted users with a role | a number (INFO). They get a row, as the app expects |
| 16 | users whose primary role is soft-deleted | a number (INFO). They get a row; a deleted role grants nothing |
| 17 | `users.role_id` fingerprint | a value like `9/40/1456218715` (INFO). **Write it down exactly** |

**Result 2: users per primary role** (`role_id`, `role_name`, `role_state`, `users_with_this_primary_role`). This records how many users hold each primary role today. Keep it to compare with 03.

**Go** only when no row says `STOP`.

### If a pre-check says STOP

Do **not** run `02-migration.sql`. Save the output, and act as follows:

| Row | Meaning | Manual action |
|---|---|---|
| 01 | The server is not MariaDB 12.3.x (wrong database or server, or the engine was upgraded) | Check that the right server and database are selected. The package was tested on MariaDB 12.3.4 only. Report the version before continuing |
| 02 | `user_roles` already exists, from an earlier attempt or a manual change | Do not re-create it. Run `03-post-verification.sql`, and report the output before doing anything else |
| 03 | A rollback copy from an earlier rollback exists | If you are re-deploying after a rollback, this is expected: follow Part C, which needs the copy. Otherwise export `user_roles_rollback_backup`, decide whether it is still needed, and drop it only after it is exported |
| 04, 05 | Unexpected table engine or column type | Stop and report. The foreign keys cannot be created safely |
| 07 | The primary-role foreign key is not exactly `users_role_id_fkey (users.role_id → roles.id)`. The `actual` column shows what was found: `none` (missing), another constraint name, another target table or column, the name on another column, or more than one entry separated by `\|` (duplicate or unexpected extra foreign key) | Do not migrate. Production is expected to have exactly this key, so a difference means the schema changed outside the known history. Save the output and check it with the read-only query below. Repairing the key is a separate, reviewed schema change, and is **not** part of this package. Re-run 01 after any repair |
| 08 | A constraint called `user_roles_*` already exists elsewhere | Stop and report |
| 09 | Users point to a role that no longer exists | List them (see below) and correct `users.role_id` through the app or after review. Re-run 01 |
| 10 | Foreign key checks are OFF in this session | Log out of phpMyAdmin, log in again, and re-run 01 |

To list the users behind row 09 (read-only; the output contains user ids and usernames, so do not share it outside the team):

```sql
SELECT u.id, u.username, u.role_id
  FROM users u LEFT JOIN roles r ON r.id = u.role_id
 WHERE u.role_id IS NOT NULL AND r.id IS NULL;
```

To inspect the foreign keys behind row 07 (read-only, structure only, no personal data):

```sql
SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
  FROM information_schema.KEY_COLUMN_USAGE
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND REFERENCED_TABLE_NAME IS NOT NULL;
```

On production (structure read on 2026-12-21) this lists exactly three keys:

- `users_client_id_fkey` (client_id → clients.id);
- `users_department_id_fkey` (department_id → departments.id);
- `users_role_id_fkey` (role_id → roles.id).

An `INFO` on row 06 or 11 is not blocking, but tell the developer before continuing.

## A4. Run `02-migration.sql`

(02's header says to run it only after "a downloaded full database backup (README.md section 1)". That is A1 in this runbook.)

Expected result: phpMyAdmin reports success for both statements:

- the `CREATE TABLE`;
- the `INSERT`, with **N rows inserted**, where N = row 13 from A3.

There must be no error message.

If it fails:

| Error | Meaning | What to do |
|---|---|---|
| `#1452` (foreign key constraint fails) | A user points to a missing role. 01 row 09 should have caught this | The INSERT is all-or-nothing, so **no rows were inserted**. The empty table now exists. Fix the user (see A3), then run **02 again**: it is safe to re-run. Then run 03. Do not run 01 again: its row 02 will now say STOP, because the table exists |
| `#1142` / `#1044` (command denied) | The phpMyAdmin user lacks the CREATE or INSERT privilege (see "Database privileges" in A2) | Stop. Check the database user's privileges in hPanel |
| anything else | Unexpected | Stop and report the exact message. The old backend is unaffected |

## A5. Run `03-post-verification.sql`

It returns **2 result sets**. If it stops with `#1146` instead, `user_roles` does not exist and nothing was checked. Do not deploy the backend.

**Result 1** (right after the migration, every row must be OK):

| Row | Check | Expected |
|---|---|---|
| 01 | table exists, InnoDB | `InnoDB`, OK |
| 02 | table collation | `utf8mb4_unicode_ci`, OK |
| 03 | columns | `id int(11) NOT NULL auto_increment, user_id int(11) NOT NULL, role_id int(11) NOT NULL, created_at datetime(3) NOT NULL`, OK |
| 04 | `created_at` default | `current_timestamp(3)`, OK |
| 05 | indexes | `PRIMARY(id) \| user_roles_role_id_idx(role_id) \| user_roles_user_id_role_id_key UNIQUE(user_id,role_id)`, OK |
| 06 | foreign keys | `user_roles_role_id_fkey(role_id->roles.id ON DELETE RESTRICT ON UPDATE CASCADE) \| user_roles_user_id_fkey(user_id->users.id ON DELETE CASCADE ON UPDATE CASCADE)`, OK |
| 07 | **primary-role assignments preserved:** users with a role but no matching row | `0`, OK |
| 08 | row count = users with a role | `N rows / N users` (N = A3 row 13), OK |
| 09 | secondary (non-primary) rows | `0`, OK |
| 10 | rows for users without a role | `0`, OK |
| 11 | **CLIENT exclusivity:** CLIENT combined with another role | `0`, OK |
| 12 | **foreign-key integrity:** duplicates, or rows pointing to a missing user or role | `0`, OK |
| 13 | `users.role_id` fingerprint | **identical** to A3 row 17 (COMPARE) |

**Result 2:** for every role, `users_with_this_primary_role` must equal `user_roles_rows`. Both must also equal the numbers in Result 2 of 01.

How these prove the requirements:

- **Primary roles preserved:** row 07 = 0; Result 2 counts are equal; and the row 13 fingerprint is unchanged, which proves `users.role_id` itself was not modified.
- **CLIENT exclusivity:** row 11 = 0.
- **Foreign-key integrity:** rows 06 and 12 OK. Rows 07 and 10 also show that no row is missing or extra.

### If a post-check says FAIL

- Do **not** deploy the backend.
- Save the output.
- The old backend ignores `user_roles`, so production keeps working.
- To undo, run `04a-rollback-copy.sql` then `04b-rollback-drop.sql` (Part B2). There is no need to redeploy anything first, because the new backend was never live.
- Then report the failure.

Exception: a FAIL **only on row 07** may be repaired by running `02-migration.sql` again, which adds only the missing primary rows, and then 03 again. This applies **only when all of these hold**:

- it is the first migration (A4/A5), and the new backend has never been live;
- the row 07 FAIL comes from 02 itself not completing, for example after a `#1452` in A4 that was then fixed;
- the editing freeze (A2) has been kept since 01 ran: no user or role was edited in the app.

In every other case, re-running 02 is **not** a repair:

- If any user's role was changed in the previous app after 02 ran, `user_roles` still holds the old role. Re-running 02 adds the new primary row but keeps the old one, so a removed role (for example ADMIN) would be granted again. Tested.
- The same applies to a `user_roles` table left in place while the previous backend was live.

There, the only supported path is the rollback in Part B2 (04a, then 04b), followed by Part C. Part C rebuilds every primary row from today's `users.role_id`, and handles the copy that 04a leaves behind: 01's row 03 would otherwise STOP.

## A6. Deploy the backend, then the frontend

hbuilds deploys automatically on every push to `main`, so **merging is deploying**.

1. **Backend:** merge `feature/multi-role-support` into `main` in `grehasoft-pms-nestjs`, then push.
   - Confirm in the hbuilds deploy log that `npm install`/`npm ci` ran. This runs `prisma generate` through the `@prisma/client` postinstall. The new code needs the `UserRole` model in the generated client.
   - Confirm that **no** `prisma migrate` or `prisma db push` command runs.
   - Run the backend smoke tests (A7). When they pass, the new backend is live: **end the editing freeze** (A2).
2. **Frontend:** merge `feature/multi-role-support` into `main` in `grehasoft-pms-react`, then push. The User Management label commits on the feature branch are identical to the ones already on `main` (`e4acb15`), so they merge without conflicts. Run the frontend smoke tests (A7).

The order matters:

- The database goes first: the new backend reads `user_roles` on every authenticated request.
- The backend goes before the frontend: the new frontend sends `roles`/`primary_role`, which the old backend ignores.

## A7. Production smoke tests

Use real production accounts. Never create the local `t_*` test users in production. Deleting a user is a soft delete, so any temporary test user should be deactivated afterwards.

**Backend:**

- [ ] The API responds, and the hbuilds log shows no startup errors.
- [ ] Super admin logs in. `GET /api/v1/users/me/` shows `role_name`, `roles`/`role_names` (one entry each for now) and `effective_permissions`.
- [ ] One user of each role in use (team member, project manager, sales, SEO, client) logs in and sees the same pages as before.

**Frontend** (hard refresh with Ctrl+F5):

- [ ] Single-role users land where they did before:
  - team member: `/tasks`;
  - client: `/client/dashboard`.
- [ ] The Users page shows role chips, with the primary role marked.
- [ ] Editing a user without touching roles keeps the roles unchanged.
- [ ] Give a test staff user a second role, and check it works. Remove it again.
- [ ] A CLIENT user's form shows CLIENT only. Client users still land in the client portal and cannot open staff pages.
- [ ] A non-super ADMIN does not see SUPER_ADMIN or ADMIN in the role list.
- [ ] Admin → Backup System: a new backup completes. New backups include `user_roles`.

**Afterwards:** run `03-post-verification.sql` again.

- Rows 08 and 09 may now show INFO, and row 13 changes whenever a primary role is changed.
- Rows 07, 10, 11 and 12 must stay OK.

---

# Part B: rollback (only if something goes wrong)

**Why `user_roles` must always be removed on a rollback:**

- The previous backend changes `users.role_id` (the primary role), but never `user_roles`.
- If `user_roles` stayed in place, its rows would go stale. When the multi-role backend is deployed again, it grants every role in `user_roles`.
- So a user demoted while the previous backend was live (for example from ADMIN) would get the old role back.
- A code-only rollback that leaves `user_roles` in place is therefore **not** supported.

**Never drop `user_roles` while the new backend is running:** every authenticated request would fail.

## B1. The new backend is live, and must be undone

1. **Freeze user and role editing.** Tell all admins not to create, edit or deactivate users or roles until step 4 is done.
2. While the **new backend is still live**, run `04a-rollback-copy.sql`, **immediately before** the switch. Check that `status` = `OK`, and save the output.
3. Switch the backend to the previous version: revert the merge on `main`, or redeploy the last good hbuilds version. Confirm that it is live.
4. Run `04b-rollback-drop.sql` straight away (**required**). Check the result (see below).
5. End the freeze. From now on, user and role edits in the app change `users.role_id` only.

If the frontend must also be undone, redeploy the previous frontend build after step 3.

## B2. A post-check failed, and the new backend was never deployed

Run `04a-rollback-copy.sql`, then `04b-rollback-drop.sql`. There is nothing to switch, and nothing to redeploy.

## B3. Other situations

| Situation | What to do |
|---|---|
| Only the frontend must be undone | Redeploy the previous frontend build. An old frontend works with the new backend through the legacy single `role` field. Role changes for users with several roles are then rejected with a 400 until the new frontend returns. `user_roles` stays in place, because the new backend is still live |
| Last resort: restore the A1 backup | **Everything written after the backup is lost.** Follow "Restoring the A1 backup" below, in that order |

### Restoring the A1 backup (last resort)

The A1 backup was taken before `user_roles` existed. It must not be restored while `user_roles` is still there:

- Importing the export drops and re-creates `users` and `roles`. But `user_roles` points to both with foreign keys.
- With foreign key checks on, the import stops at `users` with `#1451 Cannot delete or update a parent row`. phpMyAdmin stops at that error, so the tables before it are already replaced: the database is **half restored**. Tested.
- With foreign key checks off, the import completes, but `user_roles` stays behind with stale rows. Tested.

Order:

1. **Freeze user and role editing.**
2. If the new backend is live, **switch to the previous backend** and confirm it is live (B1 step 3).
3. Run `04a-rollback-copy.sql` (status `OK`). If the new backend was live, it is better to run 04a just **before** step 2, as in B1.
4. Run `04b-rollback-drop.sql`. `user_roles` is gone afterwards.
5. **Restore the A1 backup.** Prefer the hPanel restore (Databases → Backups). Otherwise import the A1 export in phpMyAdmin, with "Enable foreign key checks" ticked.
6. Run `01-pre-checks.sql`:
   - row 02 must be OK;
   - row 03 says STOP, because `user_roles_rollback_backup` was created after the backup and is not touched by it.
   Keep that copy until you decide on a re-deploy (Part C), or export and drop it.
7. End the freeze.

## `04a-rollback-copy.sql`

It creates `user_roles_rollback_backup`, a plain copy without keys. The copy holds:

- every `user_roles` row: `id`, `user_id`, `role_id`, `created_at`;
- for each row, taken at the same moment:
  - `primary_role_id_at_copy`, the user's primary role (`users.role_id`);
  - `user_updated_at_at_copy`, the user's `updated_at`, for reporting only;
- `copied_at`, when the copy was made.

05 uses the primary-role snapshot to decide whose secondary roles may come back.

Expected result: one row where:

- `user_roles_rows` = `copy_rows`;
- `user_roles_checksum` = `copy_checksum`;
- `users_out_of_sync_at_copy` = 0;
- `status` = `OK`.

A user counted in `users_out_of_sync_at_copy` has no row for their own primary role. That user will not get secondary roles back in 05.

If it stops with `#1050 Table already exists`, a copy from an earlier rollback is still there. Export it, then drop it (`DROP TABLE user_roles_rollback_backup;`), then run 04a again. This error is deliberate: it stops the file from silently keeping an old copy.

## `04b-rollback-drop.sql`

It returns 2 result sets.

**Result 1: guard.** It must show `rollback_copy_guard` = `copy matches user_roles`. Before dropping anything, the guard stops the file with an error if the copy is:

| Error | Cause | What to do |
|---|---|---|
| `#1146` | The copy is missing, because 04a was skipped | Run 04a, then 04b again. Do this only if the freeze has held since the switch; otherwise see the note below |
| `#1054` | The copy was made by an older version of 04a, without the primary-role snapshot | Export and drop that copy, run the current 04a, then 04b again. The same freeze condition applies |
| `#1242` | The copy does not match `user_roles`: the row count or the role assignments differ. So roles were changed after 04a ran, and the freeze was not kept | Export and drop the copy, run 04a again, then 04b again. The same freeze condition applies |

On any of these errors, nothing is dropped.

Re-taking the copy is safe only while the freeze still holds: no user or role has been edited since the switch. If users were edited under the previous backend before the copy was re-taken, do not run 05 at the re-deploy. Re-assign secondary roles by hand instead.

The guard compares exactly, not with a checksum: every live `(user_id, role_id)` pair must be in the copy, every copied pair must be live, and the row counts must be equal. So a role moved from one user to another is also caught. The guard has a limit: it proves that the copied role **assignments** equal the live table. They cannot prove **when** the primary-role snapshot was taken. That is why 04a must run before the switch, and the freeze must hold until 04b has run.

**Result 2: outcome.**

- `user_roles_tables_left` = 0;
- `copy_present` = 1;
- `users_rows` and `roles_rows` are unchanged;
- `users_role_fingerprint` equals row 17 of a fresh `01-pre-checks.sql` run.

04b drops **only** `user_roles`. The foreign keys point from `user_roles` to `users`/`roles`, so no user or role row can be deleted or changed by this. Secondary roles are no longer in effect; the copy keeps them.

Running 04b again after a successful drop stops at the guard with `#1146`, because `user_roles` is gone. That is harmless.

After a rollback:

- `01-pre-checks.sql` row 03 says STOP while the copy exists. That is expected.
- `03-post-verification.sql` stops with `#1146`, because `user_roles` does not exist.
- **Keep the copy** until the re-deploy (Part C) is done.

# Part C: re-deploying the multi-role release after a rollback

The data in `user_roles_rollback_backup` was correct only at the moment of the rollback. While the previous backend was live, primary roles may have changed, been cleared, or been given to new users. So the re-deploy does **not** reuse old rows as they are:

- primary-role rows are rebuilt from today's `users.role_id`;
- secondary roles come back only for users whose primary role did not change.

Steps:

1. **A1: backup**, as for the first migration.
2. **Freeze user and role editing** until the new backend is live and its smoke tests have passed (step 8). Until then the previous backend is live, and its edits would not reach `user_roles`.
3. Run `01-pre-checks.sql`. Row 03 says STOP, because the copy exists; that is expected **in this procedure only**. Every other row must be OK or INFO, as in A3, and row 02 must be OK. Note row 13, row 17 and Result 2.
4. Run `02-migration.sql`: no error, N rows inserted (N = row 13). Each user gets exactly one row, for their **current** primary role.
5. Run `05-restore-secondary-roles-from-copy.sql`, once. Check its result (see below), and **save Result 2**.
6. Run `03-post-verification.sql`:
   - rows 01–07 and 10–12 must be OK;
   - rows 08 and 09 are INFO if secondary roles were restored;
   - row 13 must equal row 17 from step 3.
7. Export `user_roles_rollback_backup`, then `DROP TABLE user_roles_rollback_backup;`. Do this **before** step 8: if the copy stayed, a later run of 05 could give back a role that an admin removed after the re-deploy.
8. Deploy the backend, then the frontend (A6), and run the smoke tests (A7). End the freeze once the backend smoke tests have passed.
9. Go through 05's Result 2 list with the team. Re-assign in the app any secondary role that is still wanted.

## `05-restore-secondary-roles-from-copy.sql`

It restores a copied **secondary** role only when **all** of these hold:

- the user and the role still exist;
- nothing involved is soft-deleted: not the user, not the role, and not the user's primary role;
- the copy holds the user's primary-role row;
- the user's primary role today is the **same** as at copy time;
- neither the role nor the user's primary role is CLIENT;
- the row is not already there.

So these users get **no** secondary role back:

- a user whose primary role was changed while the previous backend was live, for example a demoted ADMIN;
- a user whose new primary role was previously one of their secondary roles;
- a user whose primary role was cleared;
- a soft-deleted user, whether deleted before the copy or during the rollback;
- a user whose primary role is soft-deleted. That user cannot log in, and secondary roles grant nothing without an active primary role.

A soft-deleted role is never restored, even when the user's other secondary roles are. A role can be soft-deleted during a rollback: the previous backend allows it as soon as no active user has it as their primary role.

**Deactivated users** (`is_active = 0`, not deleted) **are** restored like any other user, because an admin can re-activate them in the app.

The role a user had as primary at copy time is never restored as a secondary role. Users created while the previous backend was live are not in the copy, so they keep only the primary role that 02 gave them.

It returns 3 result sets:

| Result | Columns | Expected |
|---|---|---|
| 1, summary | `copied_secondary_rows`, `eligible_secondary_rows`, `eligible_rows_present`, `secondary_rows_not_restored`, `status` | `eligible_secondary_rows` = `eligible_rows_present`, and `status` = `OK`. `FAIL` means an eligible row is missing: do not deploy, and report |
| 2, not restored | `user_id`, `username`, `reason`, `primary_at_copy`, `primary_now`, `secondary_roles_not_restored` | One row per user whose copied secondary roles were not restored, with the reason. Empty if all were restored. It contains user ids and usernames, so **do not share it outside the team** |
| 3, INFO | `restored_users_changed_since_copy_info` | The number of restored users whose `updated_at` changed since the copy. Information only: a login also changes it |

The reasons in Result 2:

- `primary role changed since the copy`;
- `primary role cleared since the copy`;
- `copy not consistent for this user`;
- `user is soft-deleted`;
- `primary role is soft-deleted`;
- `role is soft-deleted`;
- `CLIENT is exclusive`;
- `user no longer exists`;
- `role no longer exists`.

A user can appear on more than one row, once per reason. For example, one secondary role may be skipped as `role is soft-deleted` while the user's other secondary roles are restored.

It stops before restoring anything if:

- the copy is missing: `#1146`;
- the copy was made by an older 04a: `#1054`.

Running it twice inserts nothing the second time. It never changes `users` or `roles`.

## Exact production execution order (summary)

1. A1: backup, downloaded and checked.
2. A2: phpMyAdmin settings (rows ≥ 500, column characters ≥ 1000, foreign key checks ticked); `SHOW GRANTS FOR CURRENT_USER();` shows SELECT, INSERT, CREATE, DROP.
3. **Freeze user and role editing** (until step 7).
4. `01-pre-checks.sql`: no STOP; note row 13, row 17 and Result 2.
5. `02-migration.sql`: no error; N rows inserted.
6. `03-post-verification.sql`: all OK; row 13 = 01 row 17; Result 2 equal.
7. Backend merge/push, then backend smoke tests. **End the freeze.**
8. Frontend merge/push, then frontend smoke tests.
9. `03-post-verification.sql` again, as a final integrity check.

Rollback (`04a` → switch → `04b`, Part B) and re-deploy after a rollback (01 → 02 → `05` → 03 → drop the copy → deploy, Part C) are **not** part of the normal procedure.
