# Lead creator ownership (RBAC Phase 6.3): production database runbook

This package adds **one nullable column** to the existing `leads` table, with an index and a foreign key:

- `leads.created_by_id INT NULL`: the user who created the lead;
- index `leads_created_by_id_idx`;
- foreign key `leads_created_by_id_fkey` → `users.id`, ON DELETE RESTRICT, ON UPDATE CASCADE.

It changes **no existing row, no other column and no other table**. It inserts nothing and touches no role or permission data.

> **Status: for manual review only. Nothing here has been run against production.**

> **Never run Prisma migration commands against production.**
> Production has no `_prisma_migrations` table and was never managed by `prisma migrate`.
> Do **not** run `prisma migrate deploy`, `prisma migrate resolve`, `prisma migrate dev`, `prisma db push` or `prisma migrate reset` against it, and do not create `_prisma_migrations`.
> The only supported way to apply this change is running the SQL files below by hand in phpMyAdmin.

## Why (approved decision D1)

A user who creates a lead must be able to see it even when nobody is assigned to it. Before this change, a lead had no creator column, so a non-manager who created a lead without assigning themselves lost sight of it.

The new backend:

- sets `created_by_id` from the logged-in user when a lead is created;
- ignores any creator value sent in a request;
- never changes `created_by_id` on update.

Visibility for staff who are not super admins or sales managers becomes **created by me OR assigned to me**. Sales managers and super admins still see every lead. CLIENT users still see none.

## Package contents

| File | Purpose | Changes data? |
|---|---|---|
| `01-pre-checks.sql` | Go/no-go checks and two baseline counts | No (read-only) |
| `02-migration.sql` | Adds the column, index and foreign key | Yes (one new, empty column) |
| `03-post-verification.sql` | Checks type, nullability, index, foreign key rules, and that no lead was attributed | No (read-only) |
| `04-rollback.sql` | Removes the foreign key, index and column, **only while no lead has a creator recorded** (guarded) | Yes (drops the new column) |

`02-migration.sql` matches `prisma/schema.prisma` (model `Lead`, field `created_by_id`, relation `CreatedLeads`) and `prisma/migrations/20261230100000_add_lead_created_by/migration.sql`. It uses the same names and rules. The only difference is that 02 adds `IF NOT EXISTS` so it is re-run safe.

## Historical leads: no backfill

Every lead that exists when 02 runs keeps `created_by_id = NULL`.

- **Why no backfill:** the creator of an existing lead is not recorded anywhere: not on the lead, not in `lead_assignments` (an assignment is not authorship), and there is no audit log for leads. Guessing (for example "the first assignee" or "an admin") would attribute leads to a user falsely and grant that user access they never had.
- **Effect:** existing leads stay visible exactly as before: to their assignees, to sales managers and to super admins. 01 row 10 counts how many existing leads have at least one assignee. Existing leads with **no** assignee were, and remain, visible only to sales managers and super admins. A manager can assign them if someone else needs access.
- **If the business later wants historical owners**, that needs a separate, explicit decision listing which user owns which leads, delivered as its own reviewed SQL. Nothing in this package does it.

## Creators who leave

Staff users are soft-deleted (`users.deleted_at`) and deactivated (`is_active`), never hard-deleted by the application, so ownership is kept. A soft-deleted or inactive user cannot log in, so their ownership grants nothing. Their leads remain visible to assignees and managers.

`ON DELETE RESTRICT` means a user who created leads **cannot be hard-deleted** while those leads exist; ownership is never silently cleared or transferred. The only hard delete in the application is removing a CLIENT portal user. CLIENT users cannot create leads, so this applies only if an account that once created leads as staff was later turned into a CLIENT portal user; that delete would then be refused with a database error.

## Order of operations

1. Take the usual production backup.
2. Run `01-pre-checks.sql`. Every row must be `OK` or `INFO`. Note rows 09 and 10.
3. Run `02-migration.sql`. Expect 3 summary rows (column, index, foreign key).
4. Run `03-post-verification.sql`. Every row must be `OK` (row 08 `INFO` must equal 01 row 09).
5. Deploy the new backend. **The new backend must not go live before step 3:** it reads and writes `leads.created_by_id`, and every lead query would fail without the column.

The previous backend keeps working after step 3, because it never reads the column, and the nullable column does not affect its inserts. So steps 2–4 can run any time before the deployment.

## How to read the results

- `01`: one result set, 10 rows. Row 01 STOPs on anything but MariaDB 12.3.x. Rows 05–07 STOP if the column, index or constraint already exists (the package was run before; see below).
- `02`: three summary rows. A second run changes nothing; phpMyAdmin may show notes such as "Duplicate column name", which are not errors.
- `03`: one result set, 8 rows. Row 06 is `OK` (0) right after 02. It turns `INFO` only once the new backend has created leads.
- `04`: the guard, then `objects_left = 0`.

## If a pre-check says STOP

- **Row 01:** you are not on the production MariaDB 12.3.x server. Stop and check which server phpMyAdmin is connected to.
- **Rows 02–04:** the `leads` or `users` structure is not what this package expects. Stop; do not improvise.
- **Rows 05–07:** the change was already (partly) applied. Run `03-post-verification.sql`. If every row is `OK`, nothing more is needed. If not, stop and review; `02` is re-run safe and will add only what is missing.
- **Row 08:** foreign key checks are off in this session. Open a new phpMyAdmin session and run 01 again.

## If verification fails

Do not deploy the new backend. Keep the output and review it. If the column must be removed, use `04-rollback.sql` (safe at this point, because no lead has a creator yet).

## Rollback

- **Before the new backend creates any lead:** run `04-rollback.sql` after the previous backend is live. It drops the foreign key, index and column, and refuses (error `#1242`, nothing removed) if any lead has a creator recorded.
- **After the new backend has created leads:** do **not** drop the column. That would erase who created those leads, and their creators would lose access to their unassigned leads. Redeploy the previous backend and leave the column in place; the previous backend ignores it. The previous backend's visibility rule is assignment-only, so creators who are not assigned lose access until the new backend returns. Leads the previous backend creates during that time get no creator (NULL).

## How the package was tested (local only)

Testing used a throwaway local MariaDB **12.3.4** server (its own data directory, port 3307), never production and never the XAMPP development database:

1. A throwaway database was built from the production **structure** dump (2026-12-21) plus the multi-role `02-migration.sql`, with synthetic rows only (2 users, 3 leads, 1 assignment).
2. `01` ran: 8 × OK, 2 × INFO (3 leads, 1 with an assignment).
3. `02` ran without errors. No lead row changed, and every `created_by_id` was NULL. A second run made no error and created no duplicate index or foreign key.
4. `03` ran: every row OK. After the migration, `01` rows 05–07 correctly STOP.
5. The foreign key refused an unknown user (`#1452`). With a creator set, deleting that user was refused (`#1451`) and ownership was kept. `03` then showed row 06 `INFO`, with every other row OK.
6. `04` ran three times:
   - with a creator recorded, it stopped at the guard (`#1242`) and removed nothing;
   - with no creator, it removed all three objects (`objects_left = 0`), and all lead rows remained;
   - a third run stopped at the guard (`#1054`).
7. The Prisma `migration.sql` was applied to a second throwaway database built the same way. `SHOW CREATE TABLE leads` was **identical** for both, and `03` passes against the Prisma-created column too.
8. Both throwaway databases were dropped and the server was stopped.

The known, unrelated production drift is not touched:

- the `seo_report*` tables;
- `domains_domain_name_key`;
- the `invoice_services.updated_at` default.
