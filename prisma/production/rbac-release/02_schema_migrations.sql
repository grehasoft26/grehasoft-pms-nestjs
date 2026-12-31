-- =====================================================================================
-- RBAC & Dynamic Dashboard release: 02 SCHEMA MIGRATIONS
--
-- The release needs exactly ONE schema change: leads.created_by_id (RBAC Phase 6.3, lead creator
-- ownership). Every other change in this release is application code; permissions are code-defined
-- and stored in roles.permissions (JSON), so no catalogue table changes.
--
-- Run in Hostinger phpMyAdmin on the production database AFTER 01 shows no STOP, and BEFORE the new
-- backend is deployed (the new backend reads and writes leads.created_by_id; every lead query fails
-- without it). The currently deployed backend keeps working after this script (it never reads the
-- column, and the nullable column does not affect its inserts).
--
-- Source of truth: prisma/migrations/20261230100000_add_lead_created_by/migration.sql
-- (same names, types and rules; IF NOT EXISTS added so a re-run changes nothing). Statements are
-- identical to prisma/production/lead-created-by/02-migration.sql (tested on a throwaway MariaDB 12.3.4).
-- Already-applied migrations (user_roles, employee_code, proposal templates) are NOT repeated here.
-- =====================================================================================
--
-- Adds ONE nullable column to `leads`, one index and one foreign key to `users`:
--   - leads.created_by_id INT NULL
--   - index leads_created_by_id_idx
--   - foreign key leads_created_by_id_fkey -> users.id, ON DELETE RESTRICT, ON UPDATE CASCADE
-- Identical to prisma/migrations/20261230100000_add_lead_created_by/migration.sql.
--
-- NO BACKFILL: every existing lead keeps created_by_id = NULL. Their creator was never recorded,
-- and assigning them to an arbitrary user would grant that user access falsely. Existing leads stay
-- visible exactly as before (assignees, sales managers, super admins). See README.md.
--
-- No other table, column, index or row is changed.
--
-- Re-run safe: every statement uses IF NOT EXISTS, so a second run changes nothing (it may show
-- notes such as "Duplicate column name"; those are notes, not errors).
-- Result set: the new column, index and foreign key (3 rows).
-- =====================================================================================

ALTER TABLE `leads` ADD COLUMN IF NOT EXISTS `created_by_id` INTEGER NULL;

CREATE INDEX IF NOT EXISTS `leads_created_by_id_idx` ON `leads`(`created_by_id`);

ALTER TABLE `leads` ADD CONSTRAINT `leads_created_by_id_fkey` FOREIGN KEY IF NOT EXISTS (`created_by_id`)
  REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Wrapped in "SELECT * FROM ( ... ) AS t" so phpMyAdmin keeps the production database selected.
SELECT * FROM (
SELECT 'column' AS kind, CONCAT(COLUMN_NAME, ' ', COLUMN_TYPE, ' nullable=', IS_NULLABLE) AS detail
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id'
UNION ALL
SELECT 'index', CONCAT(INDEX_NAME, ' on ', COLUMN_NAME)
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND INDEX_NAME = 'leads_created_by_id_idx'
UNION ALL
SELECT 'foreign key', CONCAT(CONSTRAINT_NAME, ' -> ', REFERENCED_TABLE_NAME, ' delete=', DELETE_RULE, ' update=', UPDATE_RULE)
  FROM information_schema.REFERENTIAL_CONSTRAINTS
 WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'leads_created_by_id_fkey'
) AS t;
