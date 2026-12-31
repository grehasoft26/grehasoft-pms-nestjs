# Changes from the original SQL package

The first version of this package was written on 2026-12-19 and had four SQL files: 01, 02, 03 and a single `04-rollback.sql`. It was revised on 2026-12-21, after two things:

- a fresh read-only, structure-only inspection of production;
- tests on MariaDB 12.3.4, the confirmed production version.

The table it creates is **unchanged**: same columns, keys, indexes and foreign keys, matching `prisma/schema.prisma`. What changed is how safely it is applied, checked and undone.

## 1. Backfill: `INSERT IGNORE` → plain `INSERT … WHERE NOT EXISTS`

**Before:**

```sql
INSERT IGNORE INTO user_roles (...) SELECT id, role_id, ... FROM users WHERE role_id IS NOT NULL;
```

**After:**

```sql
INSERT INTO user_roles (...) SELECT u.id, u.role_id, ... FROM users u
 WHERE u.role_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.role_id = u.role_id);
```

**Why:**

- On MariaDB, `IGNORE` downgrades more than duplicate-key errors: a row that breaks a foreign key also becomes a warning and is silently skipped.
- The test showed it: with one user pointing to a missing role, the original statement inserted 7 of 8 rows and reported success. That user would have had no roles at all after the release.

**Now:**

- The same situation stops with `#1452 Cannot add or update a child row`.
- The statement is all-or-nothing: tested, 0 rows inserted. Nothing is half-done.
- After the data is fixed, re-running 02 completes normally.
- Re-runs stay safe: `NOT EXISTS` adds only missing primary-role rows, and the unique key `(user_id, role_id)` still blocks any duplicate.

## 2. Invalid references are detected at every stage

| Stage | Check |
|---|---|
| Before (01) | Row 09 STOPs when a `users.role_id` points to a missing role. Row 10 STOPs when foreign key checks are off in the session; with checks off, the database would not validate the new keys |
| During (02) | The plain INSERT fails loudly (`#1452`) instead of skipping |
| After (03) | Row 07 (user without its primary-role row), row 10 (rows for users without a role) and row 12 (duplicates, or rows pointing to a missing user/role) |

Production already has the foreign key `users_role_id_fkey`, so an invalid role reference is not expected. The checks are there in case data was ever imported with foreign key checks off.

## 3. Explicit engine and collation

`CREATE TABLE` now states `ENGINE = InnoDB` and `COLLATE utf8mb4_unicode_ci`:

- **Collation:** MariaDB 12.3's server default collation is `utf8mb4_uca1400_ai_ci`. Every production table uses `utf8mb4_unicode_ci`. Stating it keeps the new table consistent and equal to the Prisma migration.
- **Engine:** InnoDB is required for the foreign keys.

Post-check row 02 verifies the collation.

## 4. Pre-checks (01)

- Row 01 now **validates** the server: it must be MariaDB 12.3.x (production: `12.3.4-MariaDB-log`), otherwise STOP. It previously only displayed the version and said "10.x". Tested: OK on 12.3.4, STOP on MariaDB 10.11.
- Row 05's expected text says "signed INT" instead of assuming the `int(11)` display. The check itself is unchanged (signed `int`; tested: `unsigned` gives STOP).
- Row 07 verifies the exact foreign key through `information_schema.KEY_COLUMN_USAGE`: constraint `users_role_id_fkey` on `users.role_id → roles.id`, and nothing else.
  - It looks at every foreign key on `users.role_id`, every foreign key from `users` to `roles`, and any constraint named `users_role_id_fkey`.
  - Anything other than exactly that one key is **STOP**. It previously gave only INFO.
  - Tested STOP cases: missing; wrong name; wrong target column; wrong target table; the right name on another column; a duplicate key on `role_id`; an extra key from `users` to `roles`. The production structure still gives OK.
- New rows:
  - 03: no leftover rollback copy;
  - 06: collation;
  - 07: the existing `users_role_id_fkey` foreign key (see above);
  - 10: foreign key checks ON;
  - 11: exactly one `CLIENT` role;
  - 15: soft-deleted users with a role;
  - 16: users whose primary role is soft-deleted;
  - 17: a **fingerprint of `users.role_id`** (count, sum and checksum), to prove after the migration that no primary role changed.
- Statuses are now `OK` / `INFO` / `STOP`. Informational rows are no longer shown as `OK`, so `OK` always means a check passed.
- Rows are numbered, so the runbook can refer to them.

## 5. Post-verification (03)

- New rows:
  - 02: collation;
  - 04: `created_at` default `current_timestamp(3)`;
  - 12: duplicates or rows pointing to a missing user/role;
  - 13: the `users.role_id` fingerprint, which must equal 01 row 17.
- Row 03 now also checks `auto_increment` on `id`.
- Rows that legitimately change after go-live (08 and 09, once secondary roles exist) report `INFO` instead of a warning, so 03 can be re-run at any time. Rows 07, 10, 11 and 12 must always be OK.
- The test confirmed that it catches:
  - CLIENT combined with another role;
  - a row pointing to a missing user;
  - a user missing its primary-role row.

## 6. Rollback split into copy (04a) and drop (04b)

**Before:** one file that ran `CREATE TABLE IF NOT EXISTS user_roles_rollback_backup AS SELECT …`, then `DROP TABLE user_roles`. Two defects:

1. **Stale copy:** if a copy from an earlier rollback existed, `IF NOT EXISTS` silently kept the **old** copy. The drop then destroyed the current data.
2. **No checkpoint:** copying and dropping ran in one go, so there was no point to compare row counts before data was removed.

**Now:**

- **04a** creates the copy **without** `IF NOT EXISTS`, so an existing copy stops it with `#1050`.
  - The copy also records each user's primary role and `updated_at` at copy time, plus `copied_at` (see section 8, issue 2).
  - It prints the row counts and checksums of the table and the copy, the number of users out of sync at copy time, and an `OK`/`STOP` status.
  - It must run while the new backend is still live, immediately **before** the switch to the previous backend.
- **04b** runs separately, after the switch. It is **required** after every rollback (see section 8, issue 1).
  - It starts with a guard. The guard stops **before** dropping anything if the copy:
    - is missing: `#1146`;
    - has the old format: `#1054`;
    - does not match `user_roles` exactly (row count, and every `(user_id, role_id)` pair in both directions): `#1242`.
    - Tested: all rows kept in each case.
  - It drops only `user_roles`, then prints the remaining `users`/`roles` row counts and the `users.role_id` fingerprint.
  - The foreign keys point from `user_roles` to `users`/`roles`, so the drop cannot delete or change users or roles (tested: full before/after snapshots identical).

Correction: an earlier version of this document said the first 04b guard (copy exists) "closes the last path to dropping `user_roles` without a copy". That overstated it:

- That guard proved only that **a** copy existed, not that it was current.
- The current guard also compares the row count and the role assignments.
- It still cannot prove **when** the primary-role snapshot in the copy was taken (section 8, issue 3).

## 7. New: `05-restore-secondary-roles-from-copy.sql`

The original package had no way back after a rollback: re-applying 02 restores only primary roles. File 05 copies **secondary** roles back from `user_roles_rollback_backup` after 02 has been re-run.

It restores a copied row only when all of these hold:

- the user and the role still exist;
- neither the user, the role nor the user's primary role is soft-deleted (see section 8, issue 5). Deactivated users (`is_active = 0`) stay eligible;
- the copy holds the user's primary-role row;
- the user's primary role today equals the primary role at copy time;
- the row is not the copy-time primary role itself;
- neither the role nor the user's primary role is CLIENT;
- the row is not already there.

It reports:

- a summary, with `OK`/`FAIL`;
- each user whose copied secondary roles were not restored, with the reason;
- an INFO count of restored users whose `updated_at` changed.

It is safe to re-run: the second run inserts nothing. It must run only **before** the multi-role backend goes live again. After that, the copy is exported and dropped.

## 8. Issues found in the rollback/redeploy review (2026-12-21), and their fixes

### Issue 1 (high): a code-only rollback left stale roles that a re-deploy would grant again

**Problem:**

- The README allowed rolling back only the backend and "stopping there", with `user_roles` left in place.
- The previous backend changes `users.role_id` but never `user_roles`, so the table goes stale.
- The multi-role backend grants every active role in `user_roles`. After a re-deploy, a user demoted while the previous backend was live (for example from ADMIN) would get the old role back.
- 03 detects this only partly. The README's "re-run 02" advice added the new primary row but kept the stale ones.

**Fix:**

- A rollback of a live new backend is now always: freeze editing, then 04a (before the switch), then the switch, then 04b (required).
- The re-deploy rebuilds primary roles from today's `users.role_id` (02), and restores only eligible secondary roles (05).
- The "re-run 02" advice is limited to the first migration.

**Tested:** the demoted ADMIN ends with TEAM_MEMBER only.

### Issue 2 (medium): 05 restored a user's old primary role as a secondary role

**Problem:**

- 05 copied back every row of the copy, including the row for the user's primary role at copy time.
- A user whose primary role changed during the rollback therefore kept the old primary as a secondary role. A demoted ADMIN regained ADMIN.

**Fix:**

- 04a now records `primary_role_id_at_copy`.
- 05 never restores that role, and restores nothing for a user whose primary role changed or was cleared. It reports those users instead.
- `updated_at` is captured, but used only for reporting, not as a condition. A login also changes it (`users.last_login`), so gating on it would block almost every user.

### Issue 3 (low): the 04b guard did not check that the copy was current

**Problem:** the guard only read the copy, so an old or incomplete copy passed.

**Fix:** the guard now also stops with `#1242` unless the copy matches `user_roles` exactly: the same row count, and every `(user_id, role_id)` pair present in both. (The first version of this fix used a checksum; see issue 4.)

**Limitation (documented in the README):**

- An exact match proves that the copied **assignments** match. They do not prove **when** the primary-role snapshot was taken.
- The procedure covers this: 04a runs immediately before the switch, and user and role editing stays frozen until 04b has run.
- If a copy has to be re-taken after old-backend edits, 05 must not be used. Secondary roles are then reassigned by hand.

### Issue 4 (high, found in the focused 04b test on 2026-12-21): the checksum guard missed swapped assignments

**Problem:**

- The first version of the issue 3 fix compared `BIT_XOR(CRC32(CONCAT(user_id, ':', role_id)))` of the copy and of `user_roles`.
- CRC32 is linear over XOR for strings of equal length. When two users swap roles (for example `3:2` and `9:8` become `3:8` and `9:2`), the XOR stays the same.
- Tested: with ADMIN moved from one user to another after 04a, the guard passed and `user_roles` was dropped, both through phpMyAdmin and through the mariadb client.

**Fix:** the guard now compares exactly, with no checksum. It stops with `#1242` if the row counts differ, if a live `(user_id, role_id)` pair is missing from the copy, or if a copied pair is missing from `user_roles`.

**Tested:** both swap cases, and a copy whose duplicate row hides a missing pair, now stop with `#1242` and nothing is dropped.

### Issue 5 (medium, found in the soft-delete review on 2026-12-21): 05 restored roles the backend treats as inactive

**Problem:**

- 05 joined `users` and `roles` by id, but did not check `deleted_at`. It therefore restored:
  - secondary roles that are soft-deleted;
  - secondary roles of soft-deleted users;
  - secondary roles of users whose primary role is soft-deleted.
- It counted those rows as eligible, and did not report them.
- A role can realistically be soft-deleted during a rollback:
  - the previous backend's `RolesService.remove()` refuses a role only while an active user has it as their **primary** role;
  - the multi-role backend also counts `user_roles`, so it would have refused.
- The restored rows grant nothing today:
  - `getActiveRoles()` ignores deleted roles, and ignores every secondary role when the primary role is deleted;
  - deleted users and users on a deleted primary role cannot log in.
- But they create a state the multi-role backend never creates:
  - such a user counts as multi-role, so single-role edits are rejected;
  - account protection reads the deleted role's permissions;
  - the access would come back if the role or user were ever restored directly in the database.
- 03 does not detect these rows.

**Fix:**

- The 05 INSERT also requires `u.deleted_at IS NULL`, `r.deleted_at IS NULL` and `pr.deleted_at IS NULL`.
- Result sets 1 and 2 use the same rules, and report three new reasons: `user is soft-deleted`, `primary role is soft-deleted` and `role is soft-deleted`.
- Deactivated users (`is_active = 0`) are deliberately **not** skipped: an admin can re-activate them in the app, and the backend keeps their roles.

### Issue 6 (high, found in the production readiness audit on 2026-12-21): 03 failed in phpMyAdmin with `#1109`

**Problem:**

- 03 was correct in the mariadb client, but in phpMyAdmin it failed at once with `#1109 Unknown table 'user_roles' in information_schema`. Nothing was verified.
- Cause, in phpMyAdmin 5.2.3 and in 5.2.2, the version Hostinger runs (source and test):
  - before running a pasted SQL text, phpMyAdmin parses the **first** statement and collects the tables in the top-level `FROM` of its **first** `SELECT` branch;
  - if that is exactly one table and it is qualified with a database name, phpMyAdmin switches the session to that database (`USE`, visible as `Init DB` in the server log);
  - 03's row 01 read `FROM information_schema.TABLES`, so the session switched to `information_schema`. Every later unqualified `user_roles` then pointed there.
- 01 is not affected: its first branch has no table, so phpMyAdmin keeps the selected database (tested).

**Fix (03 only; 01, 02, 04a, 04b and 05 are unchanged):**

- Row 01, the first `SELECT` branch, now has **no `FROM`**. It reads `information_schema.TABLES` only inside scalar subqueries, which phpMyAdmin does not inspect. The result is the same: actual engine, expected `InnoDB`, `OK`/`FAIL`.
- A comment above row 01 explains this, so a later edit does not bring the problem back.
- The other `information_schema` reads (rows 02–06) are unchanged. They sit in later `UNION ALL` branches or in derived tables, which phpMyAdmin also does not inspect.
- `#1109` is added to the README's error table, in case an old copy of 03 is pasted.

**Tested:** see "phpMyAdmin execution" below. The previous 03 fails every phpMyAdmin stage (`Init DB information_schema`, then `#1109`); the corrected 03 keeps the selected database and shows exactly the statuses of the mariadb client run.

## 9. Runbook corrections from the production readiness audit (2026-12-21)

All of these are README changes. Each one was tested on the throwaway MariaDB 12.3.4 or the scratch phpMyAdmin 5.2.3.

1. **Editing freeze in Part A.** The freeze now runs from 01 until the new backend is live and its backend smoke tests (A7) have passed.
   - Tested: an ADMIN demoted under the old backend after 02 ran gave 03 row 07 FAIL. Re-running 02 then added the new primary row but kept the stale ADMIN row, which the new backend would grant.
2. **"Re-run 02" limited** (A5, row 07). It applies only while all of these hold:
   - this is the first migration, and the new backend has never been live;
   - row 07 fails because 02 did not complete (for example after a fixed `#1452`);
   - the freeze has held since 01.
   Otherwise the supported repair is Part B2 (04a, 04b) followed by Part C.
3. **Part C freeze end point.** The freeze ends once the new backend is live and its backend smoke tests have passed, not after 05.
4. **Last-resort restore order** (B3, new section "Restoring the A1 backup"). The order is now: freeze; switch to the previous backend; 04a; 04b; restore the backup; 01 (row 02 OK, row 03 STOP because the copy remains); end the freeze.
   - Tested: restoring a backup over a database that still has `user_roles`:
     - with foreign key checks on, stops at `users` with `#1451`, and leaves the database half restored;
     - with foreign key checks off, succeeds but leaves a stale `user_roles` behind.
5. **phpMyAdmin settings** (A2, new section). Before running 01:
   - raise "Number of rows per page" (`MaxRows`) to at least 500;
   - raise "Number of characters to display" (`LimitChars`) to at least 1000;
   - keep "Enable foreign key checks" ticked on the SQL tab.
   - Tested:
     - with the defaults, 05's report of 35 users showed only 25, and 9–11 cells per file were cut at 50 characters;
     - with the runbook settings, every row and value was shown;
     - with the foreign key checkbox unticked, 02 inserted a row pointing to a missing role and reported success.
   - The README also lists, per file, the number of result sets phpMyAdmin shows.
6. **Privileges, typo and the 02 header.**
   - A2 now lists exactly the privileges needed: `SELECT`, `INSERT`, `CREATE` and `DROP`. `REFERENCES` is **not** needed. The earlier list in this document was wrong.
   - The A4 wording now names the missing privilege.
   - The typo "SQL tab run" is fixed.
   - 02's header says to run it only after "a downloaded full database backup (README.md section 1)". The README now notes that this means A1. **02 itself was not changed**, because the file was frozen for this change.

## Test evidence (MariaDB 12.3.4, production structure + made-up rows)

**Package suite:** 50 of 50 checks passed.

- The 39 original checks, plus 11 for the corrected rows 01, 05 and 07 of the pre-checks:
  - 3 OK on the production structure;
  - 7 foreign-key STOP cases;
  - 1 unsigned-column STOP.
- 49 of them run in the suite script; the 50th, row 01 STOP on an unexpected version, ran separately on MariaDB 10.11.
- After the fixes in section 8, the suite was re-run against the updated files: 49 of 49 in the script.
- Final re-run after issue 6 and the section 9 corrections, against the package files: 49 of 49 in the script. The 10.11 check was not repeated, because 01 did not change.

Covered:

- pre-checks on the original structure;
- migration;
- post-verification;
- comparison with `schema.prisma`: only the known unrelated drift remains;
- second run and re-run with secondary roles present;
- detection of unsafe data;
- `users`/`roles` unchanged, with full row snapshots;
- the 04b guard;
- rollback copy and drop;
- re-apply after rollback;
- restore from the copy;
- a failed backfill and its recovery;
- a side-by-side demonstration of the original `INSERT IGNORE` skipping a row.

**02 failure-recovery test:** 20 of 20 checks, plus 2 INFO observations. (An earlier report counted these 22 lines as 22 checks.) Run on a fresh throwaway copy, before and after the section 8 fixes.

1. A controlled invalid role reference was added in the middle of the user list. 01 row 09 reports STOP.
2. 02 fails with `#1452`. The `CREATE TABLE` persists, and **0** partial rows remain.
3. 03 then shows rows 01–06 OK and row 07 FAIL. 01 row 02 says STOP.
4. After the user was corrected, re-running 02 inserts each primary row exactly once. A third run changes nothing.
5. 03 rows 01–12 are OK. The row 13 fingerprint and the per-role counts match.

**Rollback/redeploy scenario:** 40 of 40 checks, on a fresh throwaway copy.

1. **Normal migration and new-backend period.**
   - Normal migration: 01, 02 and 03 OK.
   - Secondary roles were then assigned as the new backend does.
2. **04a.**
   - `OK`: counts, checksums, 0 users out of sync. The snapshot equals `users` for every row.
   - A second run is refused with `#1050`.
3. **Freeze violation and 04b.**
   - Simulated: an ADMIN row was removed after 04a. 04b is rejected with `#1242` and nothing is dropped.
   - The copy was re-taken, and 04b then passed.
   - `users`/`roles` are unchanged (full snapshots), and the fingerprint is unchanged.
   - A 04b re-run stops with `#1146`.
4. **Previous-backend period** (changes to `users.role_id` only):
   - an ADMIN demoted to TEAM_MEMBER;
   - a PROJECT_MANAGER with ADMIN and TEAM_MEMBER secondaries moved to SALES_MANAGER;
   - a user whose new primary was their previous secondary;
   - a primary cleared;
   - a user created;
   - a primary changed X → Y → X;
   - a login only;
   - a staff user changed to CLIENT.
5. **Re-deploy.**
   - 01: only row 03 STOP, as expected.
   - 02 rebuilt exactly one current-primary row per user.
   - 05:
     - 3 eligible rows restored, with their original `created_at`;
     - 5 rows for 4 users not restored, each reported with the right reason;
     - 2 INFO.
6. **Final assignments** match the expected result exactly:
   - no ADMIN except the one user whose primary is ADMIN;
   - no former primary restored;
   - the new user and the CLIENT user have only their primary role.
7. **Idempotency, verification and unsafe inputs.**
   - A second run of 05 and of 02 changes nothing.
   - 03: rows 01–07 and 10–12 OK, rows 08/09 INFO, row 13 = the current fingerprint.
   - 05 refuses an old-format copy (`#1054`) and a missing copy (`#1146`).
   - 05 skips a user whose copy lacks the primary row, with the reason `copy not consistent for this user`.
   - 04b refuses an old-format copy (`#1054`).

**Focused 04a test:** 28 of 28 checks.

- With editing frozen, the copy has every row once, with identical `id`, `user_id`, `role_id` and `created_at`.
- Every row's `primary_role_id_at_copy` equals `users.role_id`, and its `user_updated_at_at_copy` equals `users.updated_at`. All rows share one `copied_at`.
- Users with several roles, users with only a primary role, a CLIENT user, a soft-deleted user, and a user on a soft-deleted role were all copied correctly. A user whose primary role was cleared has no rows, and none are copied.
- Counts and checksums are equal, and `users_out_of_sync_at_copy` = 0.
- With inconsistent data (a cleared primary that left a row, and a primary with no row of its own), it counts 2 users out of sync, and the cleared user's row has `primary_role_id_at_copy` = NULL.
- A second run stops with `#1050`, and the copy is not overwritten, even after the source changed.
- `users`, `roles`, `user_roles` and the table structures are unchanged.
- `copied_at` is `timestamp(3)`: that is the type MariaDB gives `CREATE TABLE … AS SELECT CURRENT_TIMESTAMP(3)`. It has no default and no ON UPDATE, and nothing updates the copy.

**Focused 04b test, through phpMyAdmin:** 61 of 61 checks.

- Each case was submitted as **one paste** through phpMyAdmin 5.2.3's SQL tab endpoint (`route=/import`, the request that **Go** sends), and again through the mariadb client.
- **Matching copy:** `user_roles` dropped; copy, `users` and `roles` unchanged. phpMyAdmin shows the guard row and the post-drop row `0 | 1 | 14 | 10 | fingerprint`. The fingerprint equals 01 row 17 before and after the drop.
- **Guard failures:** in each one, phpMyAdmin reported the error and did not run the `DROP TABLE`. `user_roles` still existed, with byte-identical contents, definition and AUTO_INCREMENT. The cases:
  - extra row: `#1242`;
  - missing row: `#1242`;
  - same count, changed role: `#1242`;
  - two swap cases: `#1242`;
  - duplicate pair in the copy: `#1242`;
  - copy missing: `#1146`;
  - old-format copy: `#1054`.
- **`user_roles` already dropped:** `#1146`, and the copy is unchanged.
**05 soft-delete scenario (issue 5):** 17 of 17 checks with the corrected 05, on a fresh throwaway copy. The same scenario with the previous 05 failed 5 checks: it restored 4 rows and reported none of them. The full sequence ran: migration, then 04a, then 04b, then changes under the previous backend, then 02, then 05.

- Under the previous backend:
  - a secondary-only role was soft-deleted;
  - one user was soft-deleted;
  - one user was deactivated;
  - one primary role was changed.
- The seed also had a user deleted before the copy and a user on a soft-deleted primary role.
- 3 rows were restored:
  - the active secondary role of a user whose other secondary role was deleted;
  - the secondary role of the deactivated user;
  - the secondary role of an unchanged user, with its original `created_at`.
- 7 skipped assignments were reported, each with the right reason:
  - `role is soft-deleted`;
  - `user is soft-deleted` ×2;
  - `primary role is soft-deleted`;
  - `primary role changed since the copy`;
  - `CLIENT is exclusive` ×2.
- Summary: 10 copied, 3 eligible = 3 present, 7 not restored, `OK`.
- No secondary row remains on a deleted role, a deleted user or a deleted primary.
- A second run inserts nothing.
- 03: rows 01–07 and 10–12 OK, rows 08/09 INFO.

**phpMyAdmin execution (issue 6 and section 9):** on a scratch phpMyAdmin 5.2.3 (the version XAMPP ships) against the throwaway MariaDB 12.3.4. Each file was submitted as **one paste** to the SQL tab endpoint, with "Enable foreign key checks" ticked. The server's general log was used to see which database phpMyAdmin selected.

- **Focused 03 test:** 24 of 24 checks with the corrected 03, at three points: after 02; after 04b; during the re-deploy, after 02 and after 05.
  - At every point, phpMyAdmin kept the selected database and showed 2 result sets (13 + 10 rows). Its statuses were identical to a mariadb client run, and row 13 showed the current fingerprint.
  - After 04b, 03 stops with the documented `#1146 Table '…user_roles' doesn't exist`.
  - The previous 03 failed 14 of the same checks, with `Init DB information_schema` and `#1109`.
- **Full sequence:** 44 users, including 30 bulk users, and 10 roles, one of them soft-deleted. Run twice: 23 of 23 checks with phpMyAdmin's default settings, 28 of 28 with the runbook settings.

  | Stage | File | What phpMyAdmin showed |
  |---|---|---|
  | Part A | 01 | 2 result sets (17 + 10 rows); 11 OK, 6 INFO; = client run |
  | | 02 | no result set, "43 rows inserted" (= 01 row 13) |
  | | 03 | 2 result sets (13 + 10 rows); 12 OK, COMPARE = 01 row 17; = client run |
  | Rollback | 04a | 1 result set, OK |
  | | 04b | 2 result sets: `copy matches user_roles`, then the outcome row with the 01 fingerprint; `user_roles` dropped, copy kept |
  | | 03 | `#1146`, no result set, as documented |
  | Re-deploy | 01 | 2 result sets (17 + 10 rows); only row 03 STOP (the copy); = client run |
  | | 02 | no result set, "43 rows inserted" |
  | | 03 | 2 result sets; 12 OK, COMPARE; = client run |
  | | 05 | 3 result sets, "3 rows inserted"; summary 38 copied, 3 eligible, 3 present, 35 not restored, OK; 3 expected rows restored, including the deactivated user's |
  | | 03 | 2 result sets; rows 01–07 and 10–12 OK, 08/09 INFO, COMPARE; = client run |
  | | 05 again | 3 result sets, "0 rows inserted" |

  - Default settings: 05's report showed 25 of its 35 rows, and 9–11 cells per file were cut. Runbook settings: every row and value shown.
  - The selected database never changed.
- **Privileges** (a throwaway account, the full sequence per privilege set):
  - `SELECT, INSERT, CREATE, DROP`: every file runs.
  - Adding `REFERENCES` changes nothing.
  - Without `DROP`: 04b stops with `#1142` after its guard; nothing is dropped.
  - Without `CREATE`: 02 and 04a stop with `#1142`.
  - Without `INSERT`: 02, 04a and 05 stop with `#1142`.
- **sql_mode:** identical results in each of these modes:
  - the server default;
  - strict mode with `ONLY_FULL_GROUP_BY`;
  - with `ANSI_QUOTES`, `PIPES_AS_CONCAT` and `NO_BACKSLASH_ESCAPES`;
  - an empty `sql_mode`;
  - `explicit_defaults_for_timestamp = 0` (this only adds a zero default to 04a's `copied_at` column).

**Final re-run against the package files** (after issue 6 and section 9; 01, 02, 04a, 04b and 05 byte-identical to the previous run):

| Suite | Result |
|---|---|
| Focused 04a | 28 / 28 |
| Focused 04b (phpMyAdmin and client) | 61 / 61 |
| 05 soft-delete scenario | 17 / 17 |
| 02 failure recovery | 20 / 20, plus 2 INFO |
| Package suite (idempotency, schema comparison, unsafe data) | 49 / 49 |
| Rollback/redeploy scenario | 40 / 40 |
| Focused 03 through phpMyAdmin | 24 / 24 |
| Full sequence through phpMyAdmin, default settings | 23 / 23 |
| Full sequence through phpMyAdmin, runbook settings | 28 / 28 |
| Privilege matrix (5 privilege sets) | as listed above |
| sql_mode matrix (5 variants) | identical to the server default |

**phpMyAdmin 5.2.2, the Hostinger version** (confirmed for Hostinger after the runs above):

- **Release:** the official phpMyAdmin 5.2.2 release (`phpMyAdmin-5.2.2-all-languages.zip` from files.phpmyadmin.net). Its SHA-256 matched the published checksum, `6b99534f72ffb1d7275f50d23ca4141e1495c97d7cadb73a41d6dc580ed5ce29`.
- **Source comparison with 5.2.3:**
  - These parts are byte-identical:
    - the code that decides which database to switch to (sql-parser `Utils/Query.php`);
    - the analysis of the first statement (`ParseAnalyze`);
    - the import, which splits the paste into statements and stops at the first error (`ImportSql`, `Import`, `ImportController`).
  - The changes between the versions do not touch these paths:
    - `SQL_NO_CACHE` handling;
    - the session cookie;
    - the collation of the privilege lookup;
    - an error level on PHP 8.4;
    - page navigation and sort links;
    - parser fixes for index hints on JOINs, `UNIQUE KEY` in ALTER, and `OVER`.
- **Tests:** the whole package was tested on a fresh throwaway MariaDB 12.3.4 with phpMyAdmin 5.2.2:

  | Suite | 5.2.2 | 5.2.3 |
  |---|---|---|
  | Full sequence through phpMyAdmin, default settings | 23 / 23 | 23 / 23 |
  | Full sequence through phpMyAdmin, runbook settings | 28 / 28 | 28 / 28 |
  | Focused 03 through phpMyAdmin | 24 / 24 | 24 / 24 |
  | Focused 04b (phpMyAdmin and client) | 61 / 61 | 61 / 61 |
  | Control: previous 03 | 14 FAIL (`#1109`) | 14 FAIL (`#1109`) |

- **Result: 5.2.2 behaves identically to 5.2.3.**
  - Compared line by line, the four 03 and full-sequence logs match exactly: every status, result-set count, row count, error code, cut-off cell and selected database is the same.
  - The 04b log differs only in three places:
    - the test port;
    - a copy checksum that includes the copy time;
    - the wording of phpMyAdmin's success message.
  - 03's database detection works the same way in both versions, so the fix works on 5.2.2.
  - In 04b, every guard error stops the paste before the `DROP TABLE`.

## Remaining limitations and operational risks

- **The new backend requires the table.** Once the new backend is live, dropping `user_roles` breaks every authenticated request. 04b runs only after the switch to the previous backend (README Part B).
- **Every stage relies on an editing freeze.** No user or role may be edited:
  - from 01 until the new backend is live and its backend smoke tests have passed;
  - from 04a until 04b;
  - during the re-deploy, until the new backend is live again.
  - The 04b guard catches changes to role assignments after 04a.
  - It cannot catch a copy re-taken after primary-role edits under the previous backend. In that case, 05 must not be used.
- **DDL is not transactional.** If 02's INSERT fails, the (empty) table already exists. 01 then reports STOP on row 02 by design. Follow README A4: fix the data, then re-run 02, not 01.
- **Some secondary roles are deliberately not restored after a rollback:**
  - roles assigned after 04a ran;
  - every secondary role of a user whose primary role changed while the previous backend was live;
  - soft-deleted roles, and every secondary role of soft-deleted users or of users on a soft-deleted primary role.
  - 05's Result 2 lists the affected users so they can be reassigned by hand.
- **05 must run only before the re-deploy.** After 03 is OK, the copy is exported and dropped before the backend goes live. Otherwise a later 05 run could restore a role removed after the re-deploy.
- **The `users.role_id` fingerprint (01 row 17, 03 row 13, 04b) is an XOR of CRC32 values.** It detects added, removed and changed primary roles, but **not** two users swapping primary roles when their `id:role_id` strings have the same length (CRC32 is linear over XOR; the count and sum are unchanged too). The per-role counts in Result 2 of 01 and 03 do not catch a swap either. This does not affect the migration itself, because 02 and 04b never write `users`; the fingerprint is supporting evidence only. 01 and 03 were left unchanged. The 04a status check uses the same kind of checksum, but only to confirm the copy it has just made from the same table; the 04b guard no longer relies on a checksum.
- **Hostinger phpMyAdmin configuration not verified.** Hostinger runs phpMyAdmin 5.2.2 (confirmed), and the package was tested on the official 5.2.2 release (see Test evidence). Hostinger's own configuration defaults could not be tested. They must be checked by hand before A3 (README A2, "phpMyAdmin settings"):
  - whether "Enable foreign key checks" is ticked on the SQL tab;
  - the display limits: rows per page (`MaxRows`) and column characters (`LimitChars`).
- **phpMyAdmin behaviour assumed.** The package relies on four things:
  - phpMyAdmin stops at the first error (its default);
  - "Enable foreign key checks" stays ticked;
  - phpMyAdmin chooses the database only from the first `SELECT` branch's `FROM` (issue 6). 01 and 03 keep that branch free of tables. A future edit that puts a `FROM information_schema…` there would bring `#1109` back; the comment in 03 warns about this. If another phpMyAdmin version behaves differently, the symptom is `#1109` or `#1146` on a file that should succeed. That is a loud failure, not a wrong result.
  - the database user has `SELECT`, `INSERT`, `CREATE` and `DROP`, checked with `SHOW GRANTS FOR CURRENT_USER();`. Hostinger normally grants these on its own database. A missing one stops the file with `#1142`. Without `DROP`, 04b stops after its guard and drops nothing. Without `INSERT`, 02 stops after creating the empty table, which is the README A4 situation.
- **Production data was not inspected.** Only structure was read. Data problems (row 09) can only be seen when 01 runs in production.
- **Unrelated production drift remains**, and this package does not touch it: the missing `seo_report*` tables, `domains_domain_name_key` and the `invoice_services.updated_at` default. The multi-role code adds no new dependency on the missing tables.
- **Prisma commands must never be used on production** (see README). The production database has no `_prisma_migrations` history.
