-- =====================================================================================
-- Proposal Template Management: ROLLBACK (drop the two new tables)
--
-- ONLY valid while no template has ever been created: both tables must be EMPTY.
-- After templates exist, a rollback means redeploying the previous backend and LEAVING the tables
-- in place (README.md Part B). The previous backend never reads them, and existing proposals do
-- not reference them (each proposal keeps its own builder_config snapshot).
--
-- Run it only AFTER the previous backend is live (the new backend reads these tables).
--
-- Guard (statement 1): the DROPs below run only if
--   - both tables exist   (otherwise error #1146 "Table ... doesn't exist");
--   - both are empty      (otherwise error #1242 "Subquery returns more than 1 row").
--   phpMyAdmin stops at the first error, so on either error nothing is dropped.
--
-- Then it drops the child table first (it references the parent), then the parent.
-- No other table is touched: the foreign keys point FROM these tables TO users, so dropping them
-- cannot delete or change any user. No other table references them.
--
-- Result sets:
--   (1) the guard, showing 'both tables empty';
--   (2) tables_left = 0.
-- Running it again after a successful drop stops at the guard with #1146. That is harmless.
-- =====================================================================================

SELECT (SELECT 'both tables empty'
        UNION ALL
        SELECT 'NOT EMPTY' FROM DUAL
         WHERE (SELECT COUNT(*) FROM `proposal_templates`) > 0
            OR (SELECT COUNT(*) FROM `proposal_template_versions`) > 0
       ) AS rollback_guard;

DROP TABLE `proposal_template_versions`;
DROP TABLE `proposal_templates`;

-- Wrapped in "SELECT * FROM ( ... ) AS t": phpMyAdmin switches the current database to the database of
-- the first table in a SELECT's FROM clause. Unwrapped (information_schema), DATABASE() would be
-- information_schema and this count would always be 0.
SELECT * FROM (
SELECT COUNT(*) AS tables_left
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('proposal_templates', 'proposal_template_versions')
) AS t;
