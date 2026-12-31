# RBAC & Dynamic Dashboard release: production database runbook

> **Status: prepared for manual review only. Nothing in this folder has been run against production.**
>
> **Never run Prisma migration commands against production.** Production has no `_prisma_migrations` table and was
> never managed by `prisma migrate`. Do not run `prisma migrate deploy`, `migrate resolve`, `migrate dev`,
> `db push` or `migrate reset` against it, and do not create `_prisma_migrations`. The only supported way to apply
> this release's database part is running the SQL files below by hand in Hostinger phpMyAdmin.

## 1. What this release needs from the database

The release (multi-role follow-ups, dynamic RBAC Phases 6.1–6.7, the dynamic dashboard, SEO hardening and the expense
category PATCH fix) is almost entirely application code. Permissions are defined in code
(`src/core/utils/permission-catalog.ts`, 53 permissions including the new `VIEW_INFRASTRUCTURE`) and stored per role
in `roles.permissions` (JSON). **There is no permission catalogue table to update.**

| # | Change | Required? | File |
|---|---|---|---|
| 1 | `leads.created_by_id INT NULL` + index `leads_created_by_id_idx` + foreign key `leads_created_by_id_fkey` → `users.id` (ON DELETE RESTRICT, ON UPDATE CASCADE). RBAC Phase 6.3, lead creator ownership. Source: `prisma/migrations/20261230100000_add_lead_created_by/migration.sql`. | **Yes**, before the new backend goes live | `02_schema_migrations.sql` |
| 2 | Phase 6.4 behaviour-preserving grants: six new permissions appended to the existing ADMIN, PROJECT_MANAGER and SEO_MANAGER roles (11 additive changes: ADMIN 5, PROJECT_MANAGER 5, SEO_MANAGER 1). SALES_MANAGER does not exist in production and is not touched (see §5). | **Optional, needs a business go decision** (see §5) | `03_permission_and_role_data.sql` |

**Not repeated here (already released earlier, verified as prerequisites by 01 section A):**

- `20261219054024_add_user_roles`: applied to production on 2026-12-21 with `prisma/production/multi-role-user-roles/`.
- `20261222100000_add_users_employee_code`: package `prisma/production/employee-code/`.
- `20261223100000_add_proposal_templates`: package `prisma/production/proposal-templates/`.

No other schema change exists in the accumulated work: the only `schema.prisma` difference from the released
code is the `Lead.created_by_id` field and its relation (plus a comment on `UserRole`).

## 2. Files and execution order

| Order | File | Changes data? | Expected result |
|---|---|---|---|
| 0 | Backup (see §3) | no | |
| 1 | `01_pre_migration_checks.sql` | no (read-only) | A: all `OK` · B: `OK`/`INFO` · C: listing (**save it**) · D: 3 target roles, holdings 0; D4 SALES_MANAGER `INFO` (0 expected) · E: impact listing (review) |
| 2 | `02_schema_migrations.sql` | yes: one new, empty, nullable column + index + FK | 3 summary rows (column, index, foreign key) |
| 3 | `03_permission_and_role_data.sql` | yes: `roles.permissions` of 3 roles (**only if approved**) | 11 affected rows on a first run |
| 4 | Deploy the new backend, then the new frontend (existing Git push → Hostinger workflow) | | |
| 5 | `04_post_migration_verification.sql` | no (read-only) | B: `OK` (B06 `INFO` once new leads exist) · I: `OK` · G: as commented (if 03 ran) · L: compare with 01 C |
| — | `05a_rollback_role_grants.sql` | yes | only to undo 03 (see §7) |
| — | `05b_rollback_lead_created_by.sql` | yes (guarded) | only to undo 02 while no creator is recorded (see §7) |

Notes on the order:

- **02 must run before the new backend is deployed.** The new backend reads and writes `leads.created_by_id`; every
  lead query fails without it. The currently deployed backend keeps working after 02 (it never reads the column), so
  02 can run any time before the deployment.
- **03, if approved, runs in the same maintenance window**, straight after the backend deployment (or before it: the
  current backend ignores unknown identifiers). Between the deployment and 03, those three roles lack the behaviour
  listed in §5.
- 04 can run straight after 02/03 too; row B06 is `OK` (0) until the new backend creates leads.
- The rollback scripts are split into 05a and 05b (instead of one `05_rollback.sql`) so that one part can never be
  executed by accident together with the other in a single phpMyAdmin run.

## 3. Backup

**Required.** Before step 1, export at least the `leads`, `roles`, `user_roles` and `users` tables (phpMyAdmin →
database → Export → Custom → select tables → structure and data), or take the usual full Hostinger backup. 01 result
set C is also a textual record of every role's permissions.

## 4. How to run each file in phpMyAdmin

1. Open Hostinger hPanel → Databases → phpMyAdmin, and select the **production** database in the left tree.
2. Open the **SQL** tab, paste the whole content of one file, and click **Go**.
3. phpMyAdmin shows one result panel per `SELECT`. Read every panel; copy/export the output of 01 (especially C) and 04.
4. Never paste more than one file at a time. Stop at the first `STOP` or `FAIL`.
5. Do not tick "Enable foreign key checks" off (01 row B08 STOPs if they are off in the session).

## 5. Decision needed: 03 (Phase 6.4 grants)

The Phase 6.4 backend replaced role-name rules with six permissions. No role holds them until granted.

| Permission | Granted by 03 to | Behaviour it preserves |
|---|---|---|
| `VIEW_ALL_LEADS` | ADMIN | ADMIN keeps the all-lead **proposal lead picker** (ADMIN still has no lead pages) |
| `VIEW_ALL_CLIENTS` | PROJECT_MANAGER, SEO_MANAGER | full client selection lists |
| `MANAGE_ALL_PROJECT_TASKS` | ADMIN, PROJECT_MANAGER | edit any task field and delete tasks in accessible projects |
| `MODERATE_TASK_COMMENTS` | ADMIN, PROJECT_MANAGER | edit/delete others' task comments |
| `MODERATE_TASK_FILES` | ADMIN, PROJECT_MANAGER | delete others' task files |
| `REVIEW_TASKS` | ADMIN, PROJECT_MANAGER | review task files (together with MANAGE_PROJECTS) |

- Approved requirement: the Phase 6.4 brief asked for exactly this separate, not-applied mapping.
- **SALES_MANAGER is optional.** Production has never had a SALES_MANAGER role, so the mapping's two SALES_MANAGER
  grants (VIEW_ALL_LEADS, VIEW_ALL_CLIENTS) were removed from 03. 03 does not create the role and grants it nothing;
  a missing role cannot make 03 fail or stop half-way (each statement simply matches no row). The role may be
  created later through Role Management, where an administrator picks its permissions: `VIEW_LEADS`/`MANAGE_LEADS`
  for the lead pages, plus `VIEW_ALL_LEADS` to see every lead instead of only created/assigned ones, and
  `VIEW_ALL_CLIENTS` for the full client picker. 01 row D4 reports whether it exists (`INFO`, never a STOP); 04 and
  05a never touch it.
- Additive only: nothing is removed; no user, `user_roles` row, custom role or role name changes, and no role is created.
- 03 skips deleted roles, non-array permissions and permissions a role already holds; re-run safe.
- **Do not assume production matches local data.** Review 01 D1/D2 first: if a role was renamed, deleted or already
  holds one of these, review the mapping before running 03.
- If 03 is not run, grant these through Role Management later as needed.

## 6. Behaviour changes with NO SQL (review 01 section E with the business owner)

These implicit rules are removed **on purpose** (approved Phases 6.5–6.7); no SQL here replaces them, by decision
("no automatic replacement grants"). After the deployment, an administrator grants the explicit permission through
Role Management where a role should keep the access. 01 section E flags the affected roles (1 = affected).
SUPER_ADMIN rows can be ignored (system bypass); the CLIENT role keeps its portal routes through `@ClientAccess`.

| Column in 01 E | What changes | Grant to keep it |
|---|---|---|
| `loses_proposals_via_view_leads` | VIEW_LEADS no longer opens proposals (list, details, create, send) | VIEW_PROPOSALS or MANAGE_PROPOSALS |
| `loses_invoices_via_view_leads` | VIEW_LEADS no longer opens invoices/payments/invoice widgets | VIEW_INVOICES or MANAGE_INVOICES |
| `loses_expense_list_via_fin_reports` | VIEW_FINANCIAL_REPORTS no longer opens the expense list | VIEW_EXPENSES |
| `loses_expense_categories_via_settings` | MANAGE_SETTINGS no longer manages expense categories | MANAGE_EXPENSES |
| `loses_quarterly_revenue` | Quarterly Report shows revenue "—" without invoice read | VIEW_INVOICES or MANAGE_INVOICES |
| `loses_conversion` | lead/proposal conversion needs MANAGE_CLIENTS **and** MANAGE_PROJECTS | the missing one(s) |
| `loses_domain_read` | domain list/details/summary/alerts were open to every signed-in user | VIEW_INFRASTRUCTURE |
| `loses_dashboard_stats` | dashboard stat cards were open to every signed-in user | VIEW_DASHBOARD |

`VIEW_INFRASTRUCTURE` is new: it appears in Role Management automatically once the new backend is live, and no role
holds it until an administrator grants it.

## 7. Rollback and its limits

- **Application rollback (recommended path):** redeploy the previous backend and frontend commits. The database can stay
  as it is: the previous backend never reads `leads.created_by_id`, and ignores the new permission identifiers.
- **05a** removes only what 03 appended, only from those three roles (never from SALES_MANAGER). It would also remove an identifier someone later
  granted to those roles on purpose: compare with the saved 01 C first.
- **05b** drops the column only while **no lead has a recorded creator** (guarded: it stops with error #1242 otherwise,
  and #1054 if the column is already gone). Once the new backend has created leads, dropping the column would destroy
  who created them: **irreversible, refused**. Keep the column in that case.
- Nothing in this package deletes users, `user_roles` rows, roles, or data created after the migration.

## 8. What must be confirmed in production before running anything

01 checks all of these; do not proceed on any `STOP`:

- MariaDB 12.3.x (A1); `user_roles` with its unique key, `users.employee_code`, both proposal template tables (A2–A5).
- Every role stores a JSON array (A7); `user_roles` mirrors `users.role_id` (A8).
- `leads.created_by_id`, its index and constraint do **not** exist yet (B05–B07). If they do, 02 was run before:
  run 04; if B01–B07 are `OK`, nothing more is needed for 02.
- The three target roles of 03 (ADMIN, PROJECT_MANAGER, SEO_MANAGER) exist and hold none of the six permissions
  (D1, D2). SALES_MANAGER is not required (D4, `INFO`).

## 9. If a check says STOP / verification FAILs

- **A1:** phpMyAdmin is not connected to the production MariaDB. Stop.
- **A2–A5:** an earlier release's database package was not applied. Stop; apply and verify that package first.
- **A7/A8:** role data is not in the expected shape. Stop and review (do not edit data by hand without a plan).
- **B02–B04:** `leads`/`users` structure is unexpected. Stop; do not improvise.
- **B05–B07:** see §8. **B08:** open a new phpMyAdmin session and rerun 01.
- **04 FAIL in B:** compare with `prisma/production/lead-created-by/README.md`, "If verification fails"; 02 is re-run safe.
- **04 FAIL in I:** this release does not touch these rows; investigate before deploying further.

## 10. Sources

`02` and `05b` contain statements identical to `prisma/production/lead-created-by/`. `03` and `05a` contain the
statements of `prisma/production/rbac-phase64-permission-grants/` (tested on a throwaway MariaDB 12.3.4 built from the
production structure dump: 22/22 grant checks) **with every SALES_MANAGER statement or role-list entry removed**; the
remaining statements are unchanged. **For production, use this package, not `rbac-phase64-permission-grants/`:** that
package still lists SALES_MANAGER (a no-op today, but its rollback would strip a SALES_MANAGER role created later).
The new read-only queries in 01 (sections A, D4, E), 04 (section I) and the adjusted 04 G1/G2 role lists are plain
`information_schema`/`JSON_SEARCH` selects that were reviewed but not executed anywhere.
