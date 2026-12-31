# Holidays Management: production database runbook

This package adds one new, empty table to the production database:

- `holidays`: company holidays (Work Tracker → Holidays). Every holiday applies to every employee.

It changes **no existing table, column, index or row**. It inserts no rows, and it touches no role or permission data.

> **Status: for manual review only. Nothing here has been run against production.**

> **Never run Prisma migration commands against production.**
> Production has no `_prisma_migrations` table and was never managed by `prisma migrate`.
> Do **not** run `prisma migrate deploy`, `prisma migrate resolve`, `prisma migrate dev`, `prisma db push` or `prisma migrate reset` against it, and do not create `_prisma_migrations`.
> The only supported way to apply this change is to run the SQL files below by hand in phpMyAdmin.

## Package contents

| File | Purpose | Changes data? |
|---|---|---|
| `01-pre-checks.sql` | Go/no-go checks and one baseline number | No (read-only) |
| `02-migration.sql` | Creates the `holidays` table, then adds its CHECK constraint (2 statements) | Yes (one new, empty table) |
| `03-post-verification.sql` | Checks columns, types, defaults, indexes, the CHECK constraint, foreign keys, and that nothing else changed | No (read-only) |
| `04-rollback.sql` | Drops the table, **only while it is empty** (guarded) | Yes (drops the new table) |

`02-migration.sql` matches `prisma/schema.prisma` (model `Holiday`) and `prisma/migrations/20261231100000_add_holidays` exactly:

- **Columns:**
  - `id`, `holiday_date` (DATE), `active_date` (DATE NULL), `name` (VARCHAR 150), `description` (TEXT NULL);
  - `created_by_id`, `updated_by_id` (INT NULL);
  - `created_at` (DATETIME(3), default now), `updated_at` (DATETIME(3)), `deleted_at` (DATETIME(3) NULL).
- **Indexes:**
  - `holidays_active_date_key` (UNIQUE);
  - `holidays_holiday_date_idx`;
  - `holidays_created_by_id_idx`;
  - `holidays_updated_by_id_idx`.
- **CHECK constraint `holidays_active_date_check`.**
- **Foreign keys:**
  - `holidays_created_by_id_fkey` and `holidays_updated_by_id_fkey` → `users.id`;
  - both ON DELETE SET NULL, ON UPDATE CASCADE. Deleting a user never deletes a holiday.

There is one difference in form only. The names and rules are identical, and `SHOW CREATE TABLE` gives the same result for both (see "How the package was tested").

- **The Prisma migration** declares the CHECK inside `CREATE TABLE` and adds the foreign keys with `ALTER TABLE`.
- **02** declares the foreign keys inside `CREATE TABLE` and adds the CHECK with a second statement, `ALTER TABLE … ADD CONSTRAINT IF NOT EXISTS`.

The reason is phpMyAdmin's SQL editor. Its parser does not understand a `CHECK` inside `CREATE TABLE`, and it marks it with false warnings ("A symbol name was expected! A reserved keyword can not be used as a column name without backquotes" near `CHECK`, then "Unexpected beginning of statement" near `deleted_at`). MariaDB itself accepts both forms. With the CHECK in its own statement, every file in this package shows **no editor warnings** (checked with phpMyAdmin 5.2.3's own parser, sql-parser 5.11.1).

### One active holiday per date (and soft delete)

- **Deleting a holiday is a soft delete.** `deleted_at` is set; the row stays as history.
- **`active_date` follows the holiday's state:**
  - while the holiday is active, it equals `holiday_date`;
  - when the holiday is soft-deleted, it becomes `NULL`.
- **The UNIQUE index on `active_date`:**
  - allows only **one active holiday per date**;
  - ignores soft-deleted rows, because `NULL`s never collide. A deleted date can therefore be added again.
- **`holidays_active_date_check`** keeps `active_date` consistent with `deleted_at`, so the database refuses an inconsistent row even if it is written by hand.
- **No generated column is used**, so backups (mysqldump) and the application's category restore insert the table like any other.

### Weekly offs

- Sundays and the second Saturday of each month are weekly offs.
- This is an application rule (`holiday-calendar.util.ts`) and is not stored in the database.
- A holiday can still be added on a weekly off, after a confirmation in the UI.
- The API marks such a holiday `deducts_working_day: false`, so a future report does not count that day twice.

### How the package was tested (local only, never production)

The test used a throwaway **MariaDB 12.3.4** (the production version) on a local port. Its database was built from the **production structure dump** with synthetic rows only. Results: 40 checks passed, 0 failed. Every file was also checked with phpMyAdmin 5.2.3's own SQL parser: no editor warnings.

1. `01` ran: every row OK (row 11 INFO).
2. `02` ran twice without errors (re-run safe; the second run gives only Note 1826). A table created without its CHECK (a run stopped after the first statement) got the CHECK when 02 was run again.
3. `03` ran: rows 01–09 OK, row 10 `0 / 0`, row 11 = 01 row 11 + 1.
4. After 02, `01` correctly says STOP on rows 02 (table exists) and 05 (constraint names taken).
5. The Prisma migration file was applied to a second copy of the same structure:
   - `SHOW CREATE TABLE holidays` was **identical** to the table 02 created;
   - `03` passed on it too;
   - `prisma migrate diff` (database → `schema.prisma`) shows **no difference for `holidays`**.
6. Constraint behaviour:
   - a second active holiday on the same date is refused (`#1062`);
   - several soft-deleted rows on one date are allowed;
   - re-adding a soft-deleted date works;
   - all three inconsistent combinations are refused by the CHECK (`#4025`);
   - an unknown user id is refused (`#1452`);
   - deleting a user sets `created_by_id` / `updated_by_id` to NULL.
7. `users` and `roles` were unchanged throughout (checksums).
8. `04` ran three times:
   - with rows, it stopped at the guard (`#1242`) and dropped nothing;
   - on the empty table, it dropped it (`tables_left` = 0);
   - a third run stopped at the guard (`#1146`);
   - `01` was then all OK again.
9. The backend's holidays service was run against the migrated test database through the real Prisma client:
   - dates were stored and returned unchanged;
   - a duplicate date, including a real unique-index race (P2002), gave 409;
   - soft delete and re-adding a date worked, as did the weekly-off confirmation.

The known, unrelated production drift is not touched:

- the `seo_report*` tables;
- `domains_domain_name_key`;
- the `invoice_services.updated_at` default.

## How to read the results

| Status | Where | Meaning | What to do |
|---|---|---|---|
| `OK` | 01, 03 | Check passed | Continue |
| `INFO` | 01, 03 | Information to record | Note the value; continue |
| `STOP` | 01 | Unsafe condition | **Do not run 02.** See "If a pre-check says STOP" |
| `FAIL` | 03 | Structure is not as expected | **Do not deploy the backend.** See "If a post-check says FAIL" |
| `COMPARE` | 03 row 11 | Must equal 01 row 11 + 1 | Compare by eye |

phpMyAdmin stops at the first SQL error, and nothing after the error runs. An error message is never a success, except the deliberate guards in 04 (see Part B).

---

# Part A: normal procedure

## A1. Backup (required)

1. **Hostinger hPanel:** go to Databases → Backups and generate a new backup of the production database. Wait until it is listed.
2. **phpMyAdmin export:**
   - Export → Custom → SQL, all tables, structure **and** data, with gzip.
   - Save it as `pms-prod-before-holidays-YYYYMMDD-HHMM.sql.gz`, and keep a copy off the server.
   - Check that its size is plausible.

**Do not continue without a downloaded, checked backup.**

## A2. Before you start

- **Select the right database.** In phpMyAdmin, select the **production database** in the left panel and check its name. Every file uses the selected database.
- **Browse settings.** Go to Settings → Main panel → Browse mode and set:
  - **Number of rows**: 100 or more;
  - **Limit column characters**: 1000 or more. 03 compares long strings, and the default (50) cuts them off.
- **Foreign key checks.** In the SQL tab, keep **"Enable foreign key checks" ticked** for every file.
- **One file per tab.** Run each file in its own SQL tab: paste the whole file, then click **Go**.
- **Privileges needed:**
  - **SELECT** for 01 and 03;
  - **CREATE and ALTER** for 02 (ALTER adds the CHECK constraint);
  - **DROP** for 04 only.
- **No editing freeze is needed.** Nothing in the running application reads or writes this table until the new backend is deployed.

## A3. Run `01-pre-checks.sql`

| Row | Check | Expected on production |
|---|---|---|
| 01 | MariaDB 12.3.x | `12.3.4-MariaDB-log`, OK |
| 02 | `holidays` does not exist | `0`, OK |
| 03 | `users` is InnoDB | `users=InnoDB`, OK |
| 04 | `users.id` is a signed INT primary key | `id=int(11) PRI`, OK |
| 05 | no `holidays_*` constraint name in use | `0`, OK |
| 06 | foreign key checks on | `1`, OK |
| 07 | CHECK constraints enforced | `1`, OK |
| 08 | `users` collation | `utf8mb4_unicode_ci`, OK (INFO is not blocking) |
| 09 | `employees` exists (right database selected) | `1`, OK |
| 10 | no `_prisma_migrations` | `0`, OK |
| 11 | number of tables | a number (INFO). **Write it down** |

**Go** only when no row says `STOP`.

### If a pre-check says STOP

| Row | Meaning | Action |
|---|---|---|
| 01 | Not MariaDB 12.3.x: wrong server, or an upgraded engine | Check the selected server and database. Report the version before continuing |
| 02, 05 | The table or a constraint name already exists, from an earlier attempt or a manual change | Do not run 02 again. Run `03-post-verification.sql` and report its output |
| 03, 04 | Unexpected engine or key type on `users` | Stop and report; the foreign keys cannot be created safely |
| 06 | Foreign key checks are OFF in this session | Log out of phpMyAdmin, log in again, and re-run 01 |
| 07 | CHECK constraints are not enforced in this session | Log out and in again, then re-run 01. If it persists, stop and report |
| 09 | `employees` not found | The wrong database is selected. Select the production database and re-run 01 |

## A4. Run `02-migration.sql`

Paste the whole file into one SQL tab and click **Go**. The editor shows no warnings.

Expected: two successful statements, `CREATE TABLE` and then `ALTER TABLE` (the CHECK constraint). No error and no rows inserted.

If 02 is run a second time, it changes nothing. MariaDB may show a **Note 1826** "Duplicate CHECK constraint name". That note is expected and is not an error.

| Error | Meaning | What to do |
|---|---|---|
| `#1005` / `#150` (foreign key error) | `users.id` is not what 01 checked | Stop. Run 03 and report. Nothing was created; 02 can be re-run after the cause is fixed |
| `#1142` / `#1044` (command denied) | Missing CREATE or ALTER privilege | Stop. Check the database user's privileges in hPanel. If the table was created but the CHECK was not, re-run the **whole** 02 after fixing the privilege: the table is kept and the CHECK is added |
| anything else | Unexpected | Stop and report the exact message. The running application is unaffected |

## A5. Run `03-post-verification.sql`

Every row from 01 to 09 must be `OK`. Then:

- row 10 must show `0 / 0`;
- row 11 must equal 01 row 11 + 1.

| Row | Checks |
|---|---|
| 01 | The table exists, InnoDB, `utf8mb4_unicode_ci` |
| 02 | Every column, in order, with type and nullability |
| 03 | Defaults: only `created_at=current_timestamp(3)` |
| 04 | Every index with its exact name, uniqueness and columns (`holidays_active_date_key` UNIQUE) |
| 05 | The two foreign keys, with their exact names, targets and ON DELETE SET NULL / ON UPDATE CASCADE |
| 06–07 | The CHECK constraint `holidays_active_date_check` exists and ties `active_date` to `deleted_at` and `holiday_date` |
| 08 | No other table references `holidays` |
| 09 | `_prisma_migrations` was not created |

### If a post-check says FAIL

- Do **not** deploy the backend.
- Save the output and report it.
- The running application is unaffected, because it does not use this table.
- While the table is still empty, it can be removed with `04-rollback.sql`.

## A6. Deploy, then assign the permission

1. **Backend:** merge to `main` and push; the backend deploys automatically.
   - In the deploy log, confirm that `npm install`/`npm ci` ran. This regenerates the Prisma client through the `@prisma/client` postinstall.
   - Confirm that **no** `prisma migrate` or `prisma db push` command ran.
2. **Frontend:** merge to `main` and push. The new menu group **Work Tracker** contains:
   - the existing Work Tracking and Work Reports pages, which are unchanged;
   - the new **Holidays** page.
3. **Permission:**
   - **Viewing needs no permission.** Every staff user can view holidays immediately. Client-portal users cannot see the page or the API.
   - **The new permission `MANAGE_HOLIDAYS`** (Add / Edit / Delete holidays) appears in Role Management under "HR".
   - **Super admins can manage holidays immediately.**
   - **Other roles:** to let another role manage holidays, add `MANAGE_HOLIDAYS` to that role in **Role Management**. Users holding it through any of their roles (primary or additional) can manage holidays.
   - This is a normal, audited role edit. **No SQL touches `roles.permissions`**, and no role is granted anything automatically.
4. **No holidays exist after deployment.** None are seeded; add them in Work Tracker → Holidays.

## A7. Smoke tests

- [ ] The API responds, and the deploy log shows no startup errors.
- [ ] As any staff user, `GET /api/v1/holidays` returns the current year with `holidays: []`.
- [ ] As a staff user **without** `MANAGE_HOLIDAYS`, the Holidays page shows the list without Add/Edit/Delete. `POST /api/v1/holidays` returns **403**.
- [ ] As a CLIENT portal user, `GET /api/v1/holidays` returns **403**, and the page is not in the menu.
- [ ] As a user with `MANAGE_HOLIDAYS`:
  - add a holiday on a weekday;
  - add one on a Sunday (a confirmation appears);
  - edit one;
  - delete one;
  - re-add the deleted date.
- [ ] Adding a second holiday on an existing active date shows "A holiday already exists on DD-MM-YYYY".
- [ ] Work Tracking, Work Reports and the Desktop Tracker behave exactly as before.
- [ ] Admin → Backup System: a new backup completes, and the explorer lists "Holidays".
- [ ] Run `03-post-verification.sql` again. Rows 01–09 must still be OK.

---

# Part B: rollback

## B1. Before any holiday exists (table empty)

1. Remove `MANAGE_HOLIDAYS` from every role in Role Management. The previous backend does not know this permission, and saving a role that still lists it would be refused there with "Unknown permission(s)".
2. Redeploy the previous backend and frontend, and confirm they are live. The new backend reads this table.
3. Run `04-rollback.sql`.
   - Result 1 must show `table empty`.
   - Result 2 must show `tables_left` = `0`.
4. Optionally, run `01-pre-checks.sql`. Every row is OK again.

The guard in 04 stops the file **before** dropping anything if:

- the table is not empty (`#1242 Subquery returns more than 1 row`). Soft-deleted rows count, because they are history;
- the table does not exist (`#1146`), for example on a second run after a successful drop. This is harmless.

## B2. After holidays exist

**Do not drop the table.** Follow steps 1 and 2 of B1, then leave `holidays` in place:

- the previous backend never reads it;
- no other table references it;
- it keeps the holiday history until the feature is deployed again.

If the table must be removed later anyway:

1. Take a backup (A1).
2. Export `holidays` on its own.
3. Empty the table with `DELETE FROM holidays;`. This is a deliberate, irreversible step.
4. Run `04-rollback.sql`.
