# Leave requests: production database runbook

This package adds two new, empty tables to the production database:

- `leave_requests`: employee leave. Employees apply in the **Desktop Tracker** (status `PENDING`). Users with `MANAGE_LEAVE` approve, reject or cancel requests in the PMS (Work Tracker → Leave), or add approved leave directly.
- `leave_request_history`: every status change of a request (from/to status, who, when, note).

It changes **no existing table, column, index or row**. It inserts no rows, and it touches no role or permission data.

> **Status: for manual review only. Nothing here has been run against production.**

> **Never run Prisma migration commands against production.**
> Production has no `_prisma_migrations` table and was never managed by `prisma migrate`.
> Do **not** run `prisma migrate deploy`, `prisma migrate resolve`, `prisma migrate dev`, `prisma db push` or `prisma migrate reset` against it, and do not create `_prisma_migrations`.
> The only supported way to apply this change is to run the SQL files below by hand in phpMyAdmin.

**Prerequisite:** the Holidays package must already be applied (`holidays` table). Leave days skip company holidays. Pre-check row 05 verifies this.

## Order of work (details in Part A)

1. Take a **complete production database backup** and download it (A1).
2. Run `01-pre-checks.sql` (A3). Stop if any row says `STOP`.
3. Run `02-migration.sql` (A4).
4. Run `03-post-verification.sql` (A5).
5. **Verify the result:** rows 01–13 `OK`, row 14 `0 / 0`, row 15 = 01 row 12 + 2. Stop if any row says `FAIL`.
6. Only then deploy the **backend**, then the **frontend** (A6). The new backend must not go live before the tables exist.
7. Assign **`MANAGE_LEAVE`** to the intended roles in Role Management (A6).

`04-rollback.sql` is not part of the normal order (Part B).

## Package contents

| File | Purpose | Changes data? |
|---|---|---|
| `01-pre-checks.sql` | Go/no-go checks and one baseline number | No (read-only) |
| `02-migration.sql` | Creates both tables, then adds their CHECK constraints (4 statements) | Yes (two new, empty tables) |
| `03-post-verification.sql` | Checks columns, types, defaults, indexes, CHECK constraints, foreign keys, and that nothing else changed | No (read-only) |
| `04-rollback.sql` | Drops both tables, **only while they are empty** (guarded) | Yes (drops the new tables) |

`02-migration.sql` matches `prisma/schema.prisma` (models `LeaveRequest` and `LeaveRequestHistory`) and `prisma/migrations/20261231160000_add_leave_requests`. On a test server, `SHOW CREATE TABLE` was **identical** for the tables created by 02 and by the Prisma migration.

- **`leave_requests`:**
  - columns: `id`, `user_id`, `start_date` / `end_date` (DATE), `day_type` (`FULL`/`HALF`, default `FULL`), `days` (DECIMAL(5,1): working days, 0.5 for a half day), `reason` (TEXT; optional for the employee, stored as an empty string when not given), `status` (default `PENDING`), `source` (`DESKTOP_TRACKER`/`PMS`, default `DESKTOP_TRACKER`), `review_note`, `reviewed_by_id`, `reviewed_at`, `created_by_id`, `created_at`, `updated_at`;
  - indexes: `(user_id, start_date)`, `(status, start_date)`, `(start_date, end_date)`, `reviewed_by_id`, `created_by_id`;
  - foreign keys to `users.id`: `user_id` ON DELETE CASCADE; `reviewed_by_id` and `created_by_id` ON DELETE SET NULL (all ON UPDATE CASCADE);
  - CHECK `leave_requests_values_check`: known status, source and day type; `end_date >= start_date`; `days > 0`; a half day is exactly one date and counts 0.5.
- **`leave_request_history`:**
  - columns: `id`, `leave_request_id`, `from_status` (NULL for the first entry), `to_status`, `actor_id`, `note`, `created_at`;
  - indexes: `(leave_request_id, created_at)`, `actor_id`;
  - foreign keys: `leave_request_id` → `leave_requests.id` ON DELETE CASCADE; `actor_id` → `users.id` ON DELETE SET NULL;
  - CHECK `leave_request_history_status_check`: known statuses only.

Users are soft-deleted by the application. The ON DELETE rules only matter for a hard delete made by hand.

Form difference: the Prisma migration adds the foreign keys with `ALTER TABLE`; 02 declares them inside `CREATE TABLE`. Both add the CHECK constraints with their own `ALTER TABLE … ADD CONSTRAINT` statement, because phpMyAdmin's SQL editor cannot parse a `CHECK` inside `CREATE TABLE`. Every file in this package shows **no editor warnings** (checked with phpMyAdmin 5.2.3's own parser, sql-parser 5.11.1).

### Business rules (enforced by the backend, not the database)

- Working days only: Sundays, the second Saturday of each month and active company holidays are not counted. A request with no working day is refused.
- Employees: today or later; at most 60 calendar days; a half day is one date; no overlap with their own pending or approved leave; not before the joining date (when recorded).
- Employees can cancel their own **pending** requests. `MANAGE_LEAVE` users approve or reject pending requests and cancel pending or approved ones.
- Every change is written to `leave_request_history` in the same transaction.

### How the package was tested (local only, never production)

The test used a throwaway **MariaDB 12.3.4** (the production version) on a local port. Its database was built from the **production structure dump** plus the Holidays package, with synthetic rows only. Results: **43 checks passed, 0 failed**.

1. `01`: every row OK (row 12 INFO). Without the `holidays` table, row 05 says STOP.
2. `02` ran three times without errors (re-runs give only Notes 1050 and 1826). A run that stopped after the two CREATE TABLEs was completed by running the whole 02 again.
3. `03`: rows 01–13 OK, row 14 `0 / 0`, row 15 = 01 row 12 + 2. 03 also passed on the tables created by the Prisma migration.
4. After 02, `01` correctly says STOP on rows 02 (tables exist) and 06 (constraint names taken).
5. Constraint behaviour:
   - valid full-day and half-day rows are accepted; the defaults are `FULL` / `PENDING` / `DESKTOP_TRACKER`;
   - an unknown status, source or day type, reversed dates, 0 days, a half day over two dates and a half day of 1 day are refused (`#4025`);
   - an unknown employee or request is refused (`#1452`);
   - deleting a reviewer sets `reviewed_by_id`, `created_by_id` and `actor_id` to NULL; deleting a request deletes its history.
6. `users`, `roles` and `holidays` were unchanged (checksums).
7. `04` ran three times: with rows it stopped at the guard (`#1242`) and dropped nothing; on empty tables it dropped both (`tables_left` = 0); a third run stopped at the guard (`#1146`). `01` was then all OK again, and `holidays` was untouched.

The known, unrelated production drift is not touched: the `seo_report*` tables, `domains_domain_name_key` and the `invoice_services.updated_at` default.

## How to read the results

| Status | Where | Meaning | What to do |
|---|---|---|---|
| `OK` | 01, 03 | Check passed | Continue |
| `INFO` | 01, 03 | Information to record | Note the value; continue |
| `STOP` | 01 | Unsafe condition | **Do not run 02.** See "If a pre-check says STOP" |
| `FAIL` | 03 | Structure is not as expected | **Do not deploy the backend.** See "If a post-check says FAIL" |
| `COMPARE` | 03 row 15 | Must equal 01 row 12 + 2 | Compare by eye |

phpMyAdmin stops at the first SQL error, and nothing after the error runs. An error message is never a success, except the deliberate guards in 04 (see Part B).

---

# Part A: normal procedure

## A1. Backup (required)

1. **Hostinger hPanel:** go to Databases → Backups and generate a new backup of the production database. Wait until it is listed.
2. **phpMyAdmin export:** Export → Custom → SQL, all tables, structure **and** data, with gzip. Save it as `pms-prod-before-leave-YYYYMMDD-HHMM.sql.gz`, keep a copy off the server, and check that its size is plausible.

**Do not continue without a downloaded, checked backup.**

## A2. Before you start

- **Select the right database** in the left panel and check its name. Every file uses the selected database.
- **Browse settings:** Settings → Main panel → Browse mode: **Number of rows** 100 or more; **Limit column characters** 1000 or more (03 compares long strings).
- **Foreign key checks:** keep **"Enable foreign key checks" ticked** for every file.
- **One file per tab:** paste the whole file into its own SQL tab, then click **Go**.
- **Privileges:** SELECT for 01 and 03; CREATE and ALTER for 02; DROP for 04 only.
- **No editing freeze is needed.** Nothing in the running application uses these tables until the new backend is deployed.

## A3. Run `01-pre-checks.sql`

| Row | Check | Expected on production |
|---|---|---|
| 01 | MariaDB 12.3.x | `12.3.4-MariaDB-log`, OK |
| 02 | the leave tables do not exist | `0`, OK |
| 03 | `users` is InnoDB | `users=InnoDB`, OK |
| 04 | `users.id` is a signed INT primary key | `id=int(11) PRI`, OK |
| 05 | `holidays` exists | `1`, OK |
| 06 | no `leave_request*` constraint name in use | `0`, OK |
| 07 | foreign key checks on | `1`, OK |
| 08 | CHECK constraints enforced | `1`, OK |
| 09 | `users` collation | `utf8mb4_unicode_ci`, OK (INFO is not blocking) |
| 10 | `employees` exists (right database selected) | `1`, OK |
| 11 | no `_prisma_migrations` | `0`, OK |
| 12 | number of tables | a number (INFO). **Write it down** |

**Go** only when no row says `STOP`.

### If a pre-check says STOP

| Row | Meaning | Action |
|---|---|---|
| 01 | Not MariaDB 12.3.x | Check the selected server and database. Report the version before continuing |
| 02, 06 | A table or constraint name already exists (earlier attempt or manual change) | Do not run 02 again. Run `03-post-verification.sql` and report its output |
| 03, 04 | Unexpected engine or key type on `users` | Stop and report; the foreign keys cannot be created safely |
| 05 | `holidays` is missing | Apply the Holidays package first (`prisma/production/holidays`) |
| 07 | Foreign key checks are OFF | Log out of phpMyAdmin, log in again, and re-run 01 |
| 08 | CHECK constraints are not enforced | Log out and in again, then re-run 01. If it persists, stop and report |
| 10 | `employees` not found | The wrong database is selected. Select the production database and re-run 01 |

## A4. Run `02-migration.sql`

Paste the whole file into one SQL tab and click **Go**. The editor shows no warnings.

Expected: four successful statements (two `CREATE TABLE`, two `ALTER TABLE`). No error and no rows inserted.

Running 02 again changes nothing. MariaDB may show **Note 1050** ("Table already exists") and **Note 1826** ("Duplicate CHECK constraint name"). These notes are expected and are not errors.

| Error | Meaning | What to do |
|---|---|---|
| `#1005` / `#150` (foreign key error) | `users.id` is not what 01 checked | Stop. Run 03 and report. 02 can be re-run after the cause is fixed |
| `#1142` / `#1044` (command denied) | Missing CREATE or ALTER privilege | Stop and fix the privilege in hPanel, then re-run the **whole** 02: existing tables are kept and what is missing is added |
| anything else | Unexpected | Stop and report the exact message. The running application is unaffected |

## A5. Run `03-post-verification.sql`

Rows 01 to 13 must be `OK`. Row 14 must show `0 / 0`; row 15 must equal 01 row 12 + 2.

| Row | Checks |
|---|---|
| 01 | Both tables exist, InnoDB, `utf8mb4_unicode_ci` |
| 02, 07 | Every column, in order, with type and nullability |
| 03, 08 | Defaults (`FULL`, `PENDING`, `DESKTOP_TRACKER`, `current_timestamp(3)`) |
| 04, 09 | Every index with its exact name and columns |
| 05, 10 | Every foreign key with its exact name, target and ON DELETE / ON UPDATE rule |
| 06, 11 | The CHECK constraints and their rules |
| 12 | No other table references the leave tables |
| 13 | `_prisma_migrations` was not created |

### If a post-check says FAIL

Do **not** deploy the backend. Save the output and report it. The running application is unaffected. While the tables are still empty, they can be removed with `04-rollback.sql`.

## A6. Deploy, then assign the permission

1. **Backend:** merge to `main` and push; it deploys automatically. In the deploy log, confirm that `npm install`/`npm ci` ran (it regenerates the Prisma client) and that **no** `prisma migrate` or `prisma db push` ran.
2. **Frontend:** merge to `main` and push. Work Tracker gains a **Leave** page, visible only to users with `MANAGE_LEAVE` (and super admins).
3. **Permission `MANAGE_LEAVE`** ("Manage leave", category HR) appears in Role Management. Super admins can manage leave immediately. To let another role review leave, add `MANAGE_LEAVE` to it in Role Management (any of a user's roles counts). **No SQL touches `roles.permissions`.**
4. **Desktop Tracker:** employees get Apply Leave and My Requests with the next tracker release (planned as 1.2.0). It is released separately, after this deployment; the tracker has no auto-update. Tracker 1.1.1 keeps working without leave. A tracker with leave against a backend without these routes shows "Leave requests are not available on the server yet."
5. **Employees need no permission** to apply: every signed-in staff user can apply for and see **their own** leave in the tracker. Client-portal users are refused.

## A7. Smoke tests

- [ ] The API responds, and the deploy log shows no startup errors.
- [ ] Once the tracker with leave is released, as an ordinary employee: Leave Requests → Apply Leave → Review Request shows the working-day count → Submit. My Requests shows it as **Pending**.
- [ ] As a user **without** `MANAGE_LEAVE`: `GET /api/v1/leave/requests` returns **403**, and Work Tracker shows no Leave page.
- [ ] As a CLIENT portal user: `GET /api/v1/leave/me/requests` returns **403**.
- [ ] As a user with `MANAGE_LEAVE`: Work Tracker → Leave lists the request; approve it with a note. In the tracker, **Refresh** shows **Approved** and the note.
- [ ] Reject another request, cancel an approved one, add leave for an employee; each shows in the tracker after Refresh, with history in the PMS detail view.
- [ ] Submitting overlapping dates is refused; a Sunday-only request is refused ("No leave is needed").
- [ ] Tracking (Start/Stop, breaks, Today's Work), Work Tracking and Work Reports behave exactly as before.
- [ ] Admin → Backup System: a new backup completes, and the explorer lists "Leave Requests" and "Leave Request History".
- [ ] Run `03-post-verification.sql` again. Rows 01–13 must still be OK.

---

# Part B: rollback

## B1. Before any leave request exists (tables empty)

1. Remove `MANAGE_LEAVE` from every role in Role Management (the previous backend does not know it and would refuse to save a role listing it).
2. Redeploy the previous backend and frontend, and confirm they are live.
3. Run `04-rollback.sql`. Result 1 must show `tables empty`; result 2 must show `tables_left` = `0`.
4. Optionally run `01-pre-checks.sql`: every row is OK again.

The guard in 04 stops **before** dropping anything if a table is not empty (`#1242`) or does not exist (`#1146`, e.g. a second run; harmless).

## B2. After leave requests exist

**Do not drop the tables.** Follow steps 1 and 2 of B1 and leave both tables in place: the previous backend never reads them, no other table references them, and they keep the leave history until the feature is deployed again. A tracker with leave then shows "Leave requests are not available on the server yet"; tracking is unaffected.

If the tables must be removed later anyway: take a backup (A1), export both tables, empty them (`DELETE FROM leave_request_history; DELETE FROM leave_requests;`, a deliberate, irreversible step), then run `04-rollback.sql`.
