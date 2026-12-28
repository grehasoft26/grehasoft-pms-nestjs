# Proposal Template Management: production database runbook

This package adds two new, empty tables to the production database:

- `proposal_templates`: one row per template, holding the single editable draft;
- `proposal_template_versions`: published versions, which the application never updates or deletes.

It changes **no existing table, column, index or row**, inserts no rows, and touches no role or permission data.

> **Status: for manual review only. Nothing here has been run against production.**

> **Never run Prisma migration commands against production.**
> Production has no `_prisma_migrations` table and was never managed by `prisma migrate`.
> Do **not** run `prisma migrate deploy`, `prisma migrate resolve`, `prisma migrate dev`, `prisma db push` or `prisma migrate reset` against it, and do not create `_prisma_migrations`.
> The only supported way to apply this change is running the SQL files below by hand in phpMyAdmin.

## Package contents

| File | Purpose | Changes data? |
|---|---|---|
| `01-pre-checks.sql` | Go/no-go checks and one baseline number | No (read-only) |
| `02-migration.sql` | Creates the two tables | Yes (two new, empty tables) |
| `03-post-verification.sql` | Checks columns, types, defaults, indexes, foreign keys and that nothing else changed | No (read-only) |
| `04-rollback.sql` | Drops both tables, **only while both are empty** (guarded) | Yes (drops the two new tables) |

`02-migration.sql` matches `prisma/schema.prisma` (models `ProposalTemplate` and `ProposalTemplateVersion`) and `prisma/migrations/20261223100000_add_proposal_templates`:

- the same columns, types, nullability and defaults;
- the same index names: `proposal_templates_name_key`, `proposal_templates_service_key_key`, `proposal_templates_is_active_archived_at_idx`, `proposal_templates_draft_updated_by_id_idx`, `proposal_templates_created_by_id_idx`, `proposal_template_versions_template_id_version_number_key` and `proposal_template_versions_published_by_id_idx`;
- the same foreign keys:
  - `draft_updated_by_id`, `created_by_id` and `published_by_id` → `users.id`, ON DELETE SET NULL;
  - `template_id` → `proposal_templates.id`, ON DELETE RESTRICT (a published template cannot be deleted);
  - all ON UPDATE CASCADE.

The only difference in form: the Prisma migration adds the foreign keys with `ALTER TABLE` after creating the tables, while 02 declares them inside `CREATE TABLE`. Names and rules are identical.

### How the package was tested (local only)

Testing used a local MariaDB 10.11 (XAMPP), never production:

1. A throwaway database was built with copies of the `users`, `proposals` and `proposal_items` structures.
2. `01` ran: every row was OK except row 01, which correctly says STOP on 10.11 (it requires 12.3.x).
3. `02` ran twice, without errors (re-run safe).
4. `03` ran: every row was OK.
5. `SHOW CREATE TABLE` for both tables was **identical** to the tables the Prisma migration created in the development database. `03` also passes against the Prisma-created tables.
6. `04` ran three times:
   - with a row present, it stopped at the guard (`#1242`) and dropped nothing;
   - with empty tables, it dropped both;
   - a third run stopped at the guard (`#1146`).
7. The throwaway database was then dropped.

Production runs MariaDB 12.3.4. The SQL uses only features both versions share. 01 row 01 protects against running on anything else.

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
| `COMPARE` | 03 row 13 | Must equal 01 row 11 + 2 | Compare by eye |

phpMyAdmin stops at the first SQL error, and nothing after the error runs. An error message is never a success, except the deliberate guards in 04 (see Part B).

---

# Part A: normal procedure

## A1. Backup (required)

1. **Hostinger hPanel:** go to Databases, then Backups, and generate a new backup of the production database. Wait until it is listed.
2. **phpMyAdmin export:**
   - Export → Custom → SQL, all tables, structure **and** data, with gzip.
   - Save it as `pms-prod-before-proposal-templates-YYYYMMDD-HHMM.sql.gz`, and keep a copy off the server.
   - Check that its size is plausible.

**Do not continue without a downloaded, checked backup.**

## A2. Before you start

- In phpMyAdmin, select the **production database** in the left panel and check its name. Every file uses the selected database.
- Settings → Main panel → Browse mode:
  - **Number of rows**: 100 or more;
  - **Limit column characters**: 1000 or more. 03 compares long strings; the default (50) cuts them off.
- In the SQL tab, keep **"Enable foreign key checks" ticked** for every file.
- Run each file in its own SQL tab: paste the whole file, then click **Go**.
- Privileges needed:
  - **SELECT and CREATE** (01–03);
  - **DROP**, for 04 only.
  - REFERENCES is not needed on MariaDB.
- No editing freeze is needed. Nothing in the running application reads or writes these tables until the new backend is deployed.

## A3. Run `01-pre-checks.sql`

| Row | Check | Expected on production |
|---|---|---|
| 01 | MariaDB 12.3.x | `12.3.4-MariaDB-log`, OK |
| 02 | `proposal_templates` does not exist | `0`, OK |
| 03 | `proposal_template_versions` does not exist | `0`, OK |
| 04 | `users` is InnoDB | `users=InnoDB`, OK |
| 05 | `users.id` is a signed INT primary key | `id=int(11) PRI`, OK |
| 06 | no `proposal_template*` constraint name in use | `0`, OK |
| 07 | foreign key checks on | `1`, OK |
| 08 | `users` collation | `utf8mb4_unicode_ci`, OK (INFO is not blocking) |
| 09 | `proposals` exists (right database selected) | `1`, OK |
| 10 | no `_prisma_migrations` | `0`, OK |
| 11 | number of tables | a number (INFO). **Write it down** |

**Go** only when no row says `STOP`.

### If a pre-check says STOP

| Row | Meaning | Action |
|---|---|---|
| 01 | Not MariaDB 12.3.x: wrong server, or an upgraded engine | Check the selected server and database. Report the version before continuing |
| 02, 03 | A table already exists, from an earlier attempt or a manual change | Do not run 02 again. Run `03-post-verification.sql` and report its output |
| 04, 05 | Unexpected engine or key type on `users` | Stop and report; the foreign keys cannot be created safely |
| 06 | A constraint with that name already exists | Stop and report |
| 07 | Foreign key checks are OFF in this session | Log out of phpMyAdmin, log in again, and re-run 01 |
| 09 | `proposals` not found | The wrong database is selected. Select the production database and re-run 01 |

## A4. Run `02-migration.sql`

Expected: two successful statements (the two `CREATE TABLE`s), no error, no rows inserted.

| Error | Meaning | What to do |
|---|---|---|
| `#1005` / `#150` (foreign key error) | `users.id` is not what 01 checked | Stop. Run 03 and report. If `proposal_templates` was created but `proposal_template_versions` was not, 02 can be re-run after the cause is fixed; it skips existing tables |
| `#1142` / `#1044` (command denied) | Missing CREATE privilege | Stop. Check the database user's privileges in hPanel |
| anything else | Unexpected | Stop and report the exact message. The running application is unaffected |

## A5. Run `03-post-verification.sql`

Every row from 01 to 11 must be `OK`. Then:

- row 12 must show `0 / 0`;
- row 13 must equal 01 row 11 + 2.

| Row | Checks |
|---|---|
| 01–02 | Both tables exist, InnoDB, `utf8mb4_unicode_ci` |
| 03–04 | Every column, in order, with type and nullability. JSON shows as `json` (MariaDB stores it as LONGTEXT with a `json_valid` CHECK, as for every existing JSON column) |
| 05 | Defaults: `is_active=0`, `draft_revision=0`, `schema_version=1`, `created_at`/`published_at=current_timestamp(3)` |
| 06–07 | Every index, with its exact name, uniqueness and columns |
| 08 | The four foreign keys, with their exact names, targets and ON DELETE / ON UPDATE rules |
| 09 | No other table references the new tables: proposals are not linked |
| 10 | `proposals` / `proposal_items` have no new column |
| 11 | `_prisma_migrations` was not created |

### If a post-check says FAIL

- Do **not** deploy the backend.
- Save the output and report it.
- The running application is unaffected, because it does not use these tables.
- While both tables are still empty, they can be removed with `04-rollback.sql`.

## A6. Deploy the backend, then grant the permission

1. **Backend:** merge to `main` and push. hbuilds deploys automatically.
   - In the deploy log, confirm that `npm install`/`npm ci` ran. This regenerates the Prisma client through the `@prisma/client` postinstall.
   - Confirm that **no** `prisma migrate` or `prisma db push` command ran.
2. **Permission:**
   - The new permission `MANAGE_PROPOSAL_TEMPLATES` appears in the Roles page, under "Clients & Sales".
   - SUPER_ADMIN can use the template API immediately.
   - To let ADMIN manage templates, a **super admin** adds the permission to the ADMIN role in the Roles page. An ADMIN cannot grant it, because role managers can only delegate permissions they hold.
   - This is a normal, audited role edit. **No SQL touches `roles.permissions`.**
3. **No templates exist after deployment.** None are seeded. Proposal creation is unchanged until templates are created, published and activated, and until the later phases connect them to proposals.

## A7. Smoke tests (backend)

- [ ] The API responds, and the hbuilds log shows no startup errors.
- [ ] As super admin, `GET /api/v1/proposal-templates` returns `[]`.
- [ ] As super admin, `GET /api/v1/proposal-templates/options` returns `[]`.
- [ ] As a SALES_MANAGER, `GET /api/v1/proposal-templates/options` returns `[]`, but `GET /api/v1/proposal-templates` returns **403**.
- [ ] As a CLIENT, both return **403**.
- [ ] Existing proposals still open, preview and download as PDF exactly as before. Creating a proposal works as before.
- [ ] Admin → Backup System: a new backup completes. The explorer lists "Proposal Templates" and "Proposal Template Versions" (0 records).
- [ ] Run `03-post-verification.sql` again. Rows 01–11 must still be OK.

---

# Part B: rollback

## B1. Before any template exists (both tables empty)

1. If the new backend is live, redeploy the previous backend first and confirm it is live. The new backend reads these tables.
2. Run `04-rollback.sql`.
   - Result 1 must show `both tables empty`.
   - Result 2 must show `tables_left` = `0`.
3. Optionally, run `01-pre-checks.sql`. Rows 02 and 03 are OK again.

The guard in 04 stops the file **before** dropping anything if:

| Error | Meaning |
|---|---|
| `#1242` Subquery returns more than 1 row | A table has rows: templates were created. **Do not drop.** Follow B2 |
| `#1146` Table ... doesn't exist | A table is missing (already dropped, or never created). Nothing was dropped by this run |

## B2. After templates exist

**Do not drop the tables.** Templates and their published versions would be lost.

- Roll back by redeploying the previous backend, and **leave the tables in place**.
- The previous backend never reads them.
- No proposal references them: each proposal keeps its own `builder_config` snapshot.
- A later re-deploy of the new backend finds the templates again, unchanged.

If the tables must still be removed later, export both first (phpMyAdmin → Export, structure and data), and make that a separate, reviewed decision.

## B3. Restoring the A1 backup (last resort)

The A1 export does not contain the new tables. Importing it re-creates the tables it contains, and leaves `proposal_templates` and `proposal_template_versions` untouched. Nothing else references them, so the import does not fail because of them. Run 03 afterwards; it still describes the two tables.

---

# Part C: PDF renderer for typed blocks (Phase 3): deployment and rollback

Phase 3 is **code only**: no SQL, no table change, no data change. It adds:

- the typed block renderer in `scripts/generate_proposal_pdf.py`;
- `GET /api/v1/proposal-templates/starters`, with the built-in "Standard Website" blueprint as data. Nothing is inserted.
- `POST /api/v1/proposal-templates/:id/preview_pdf`, a read-only preview with sample data.

## C1. When block rendering is used

- The renderer switches to typed blocks **only** when a proposal's `builder_config` contains `content_schema`.
- Every existing proposal lacks `content_schema`, so it renders through the **unchanged** legacy path. That path keeps the same sections, order and fixed pages; the legacy-parity tests compare page text with the pre-Phase-3 renderer.
- In Phase 3, only the template **preview** sends `content_schema`. **No proposal is created with blocks**, and template-based proposal creation is not enabled; that is Phase 5.

## C2. Deployment requirement (for Phase 5)

The backend that **creates** proposals with typed blocks (Phase 5) must never run with a renderer that predates Phase 3. Phase 3 ships the renderer first, so this holds as long as the phases are deployed in order. `scripts/` is deployed with the backend (`nest build` copies it to `dist/scripts`), so no separate step is needed.

## C3. Rollback implications

| Rolled back to | Effect |
|---|---|
| Before Phase 3, while no proposal has blocks (the state after Phase 3) | **Safe.** Legacy proposals render the same with either renderer. Only the template preview and starters endpoints disappear |
| Before Phase 3, after Phase 5 created proposals with blocks | **Not safe for those proposals.** The old renderer does not know block ids: it skips them and appends the legacy fixed pages, so their PDFs would **omit the template content** and show the legacy policy pages instead. Nothing fails or errors, and the stored proposals are unchanged, so redeploying the newer backend restores their PDFs. Avoid this rollback once block proposals exist, or roll back only to a backend that includes Phase 3 |

A renderer that meets content it cannot render (an unknown block type, or a newer `content_schema`) refuses with a `TEMPLATE_BLOCK_ERROR` instead of silently printing a partial PDF.

## C4. Phase 4 additions (Admin UI): still code only

Phase 4 adds the Admin UI (frontend) and three **optional** display keys. The backend validator (`template-content.ts`) and the Python renderer accept them together:

- `hide_title`: a block without its printed heading;
- `subtitle`: a grey line under the heading;
- `bullets: false` on a package: features print as plain lines.

The keys are additive. Content without them renders exactly as before, and the legacy path is untouched. The Standard Website starter uses them, so that its PDF matches the legacy pages.

Deploy the backend (validator and renderer) **before or with** the frontend. Do not roll the backend back past Phase 4 once a saved template uses these keys: an older validator would reject that template's next save, and an older renderer would reject its preview with `TEMPLATE_BLOCK_ERROR`. Stored data is never changed.

There is still no SQL, and nothing is seeded or granted. A super admin grants `MANAGE_PROPOSAL_TEMPLATES` on the Roles page (step 8 below); until then, only super admins see **CRM › Proposal Templates**.

---

## Exact production order (summary)

1. A1: backup, downloaded and checked.
2. A2: phpMyAdmin settings; production database selected.
3. `01-pre-checks.sql`: no STOP. Note row 11.
4. `02-migration.sql`: no error.
5. `03-post-verification.sql`: rows 01–11 OK; row 12 `0 / 0`; row 13 = 01 row 11 + 2.
6. Backend merge/push (hbuilds). Confirm that no Prisma migrate command ran.
7. Smoke tests (A7).
8. A super admin grants `MANAGE_PROPOSAL_TEMPLATES` to the roles that need it, in the Roles page.
