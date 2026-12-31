-- =====================================================================================
-- RBAC & Dynamic Dashboard release: 05b ROLLBACK of 02 (leads.created_by_id) - GUARDED, usually NOT needed
--
-- Recommended rollback: redeploy the previous backend and LEAVE this column in place. The previous backend
-- never reads it and the nullable column does not affect its lead inserts. Nothing else is required.
--
-- This script drops the column ONLY while NO lead has a recorded creator. Once the new backend has created
-- leads, dropping it would destroy who created them (irreversible), so the guard refuses: in that case keep
-- the column (see README.md, "Rollback").
-- Run it only AFTER the previous backend is live (the new backend writes this column).
-- Statements identical to prisma/production/lead-created-by/04-rollback.sql:
-- =====================================================================================
--
-- Guard (statement 1): the statements below run only if
--   - the column exists          (otherwise error #1054 "Unknown column");
--   - no lead has a creator set  (otherwise error #1242 "Subquery returns more than 1 row").
--   phpMyAdmin stops at the first error, so on either error nothing is removed.
--
-- Then it drops the foreign key, the index and the column, in that order. No row of `leads` or of
-- any other table is deleted or changed (only the always-NULL column goes).
--
-- Result sets: (1) the guard, showing 'no creator recorded'; (2) objects_left = 0.
-- Running it again after a successful rollback stops at the guard with #1054. That is harmless.
-- =====================================================================================

SELECT (SELECT 'no creator recorded'
        UNION ALL
        SELECT 'CREATORS RECORDED' FROM DUAL
         WHERE (SELECT COUNT(*) FROM `leads` WHERE `created_by_id` IS NOT NULL) > 0
       ) AS rollback_guard;

ALTER TABLE `leads` DROP FOREIGN KEY `leads_created_by_id_fkey`;
DROP INDEX `leads_created_by_id_idx` ON `leads`;
ALTER TABLE `leads` DROP COLUMN `created_by_id`;

-- Wrapped in "SELECT * FROM ( ... ) AS t" so phpMyAdmin keeps the production database selected.
SELECT * FROM (
SELECT (SELECT COUNT(*) FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'created_by_id')
     + (SELECT COUNT(*) FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND INDEX_NAME = 'leads_created_by_id_idx')
     + (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
         WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'leads_created_by_id_fkey') AS objects_left
) AS t;
