# RBAC Phase 6.4: permission grants for built-in roles (production runbook)

The Phase 6.4 backend stops using role names for ordinary business access. Six new catalogue permissions
replace those role-name rules. **No role holds them until they are granted.** This package grants them to the
built-in roles that had the matching behaviour, so that every user keeps exactly what they had before.

It changes **only the `permissions` JSON (and `updated_at`) of four rows in `roles`**. It adds no column or table,
and changes no user, no `user_roles` row and no other role.

> **Status: for manual review only. Nothing here has been run against production or the local database.**
> Tested only on a throwaway MariaDB 12.3.4 built from the production structure dump, with synthetic roles.

> Never run Prisma migration commands against production. This is not a migration. Run the SQL files below
> by hand in phpMyAdmin.

## Timing

Deploy the Phase 6.4 backend and run `02-grants.sql` **in the same maintenance window**, with 02 run straight after
the deploy. Between the deploy and 02, admins, project managers, sales managers and SEO managers lose the
behaviour listed below. The backend reloads roles on every request, so the grants apply on the next request.
Nobody needs to log in again.

Running 02 **before** the deploy is also safe. The old backend ignores these identifiers. One exception:
role-management screens show the new identifiers as unknown until the Phase 6.4 backend (catalogue) is live.

## Mapping (reproduces the pre-6.4 behaviour exactly)

| Permission | Granted to | Replaces this role-name rule |
|---|---|---|
| `VIEW_ALL_LEADS` | SALES_MANAGER | `SUPER_ADMIN`/`SALES_MANAGER` see every lead (pages, assignments, follow-ups) |
| `VIEW_ALL_LEADS` | ADMIN | `ADMIN` saw every lead in the **proposal lead picker**. ADMIN has no VIEW_LEADS, so the leads pages stay closed to ADMIN, as before. |
| `VIEW_ALL_CLIENTS` | PROJECT_MANAGER, SALES_MANAGER, SEO_MANAGER | `SUPER_ADMIN`/`SEO_MANAGER`/`PROJECT_MANAGER`/`SALES_MANAGER` get the full client selection list |
| `MANAGE_ALL_PROJECT_TASKS` | ADMIN, PROJECT_MANAGER | `SUPER_ADMIN`/`ADMIN`/`PROJECT_MANAGER` edit any task field and delete tasks (in accessible projects) |
| `MODERATE_TASK_COMMENTS` | ADMIN, PROJECT_MANAGER | the same three roles edit or delete others' task comments |
| `MODERATE_TASK_FILES` | ADMIN, PROJECT_MANAGER | the same three roles delete others' task files |
| `REVIEW_TASKS` | ADMIN, PROJECT_MANAGER | the same three roles review task files |

- SUPER_ADMIN needs no grant: super admins pass every permission check through the existing system bypass.
- The old checks counted primary **and** secondary roles. Granting to the role therefore keeps both cases.
- Not granted on purpose:
  - TEAM_MEMBER, SALES_EXECUTIVE, SEO_EXECUTIVE and CLIENT never had these behaviours.
  - The CLIENT role cannot hold staff permissions.
  - No grants go to custom roles: give those through Role Management as needed.

**Do not assume that production matches local data.** Check 01's output: if a role has been renamed, deleted, or
already holds a permission, review the mapping before running 02. 02 skips deleted roles and permissions a role
already holds.

## Package contents

| File | Purpose | Changes data? |
|---|---|---|
| `01-pre-checks.sql` | Version; target roles exist and store a JSON array; baseline of every role (**save the output**); current holdings; user counts | No |
| `02-grants.sql` | 12 guarded `JSON_ARRAY_APPEND` updates in one transaction; re-run safe | Yes: 4 rows of `roles` |
| `03-post-verification.sql` | Expected flags per role; no unexpected holders; no duplicates; full listing to compare with 01 | No |
| `04-rollback.sql` | Removes exactly those identifiers from exactly those four roles | Yes: 4 rows of `roles` |

## Steps

1. Take a backup of the `roles` table (phpMyAdmin → `roles` → Export).
2. Run `01-pre-checks.sql` and save the output.
   - **Go:** CHECK 2 shows 4 rows with `is_deleted = 0` and `json_type = ARRAY`, and CHECK 4 shows zeros.
   - **Stop and review:** any missing or deleted role, a non-array, or an existing holding.
3. Run `02-grants.sql`. On a first run, expect **12 affected rows** in total.
4. Run `03-post-verification.sql`.
   - CHECK 1 must match the comments in the file.
   - CHECKS 2 and 3 must return no rows.
   - In CHECK 4, the only difference from the saved 01 output must be the appended identifiers.
5. As each affected role, check the behaviour in the app:
   - a sales manager sees all leads;
   - a project manager can edit task titles and delete a task in their project;
   - a project manager can review a task file;
   - a client picker shows all clients for PM, sales manager and SEO manager.

## Rollback

`04-rollback.sql` removes only the six identifiers, and only from ADMIN, PROJECT_MANAGER, SALES_MANAGER and SEO_MANAGER.

- If someone has since granted one of them to those roles on purpose, 04 removes that too. Compare with the saved 01 output first.
- MariaDB rewrites the JSON text: the values and their order are restored, but the spacing may differ.
- Rolling back while the Phase 6.4 backend is deployed removes those roles' manager behaviour.

## Test record (throwaway MariaDB 12.3.4, synthetic roles)

22/22 checks passed:

- 01 is read-only.
- 02 appends exactly the mapped values in order, leaves the other six roles byte-identical (including `updated_at`),
  and changes nothing when run a second time.
- A permission the role already holds is not duplicated, and a deleted role is not granted.
- 03 flags match the mapping.
- 02 then 04 restores the original arrays, and 04 leaves a custom role's own grant alone.
