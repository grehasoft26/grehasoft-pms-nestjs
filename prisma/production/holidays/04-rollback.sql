-- =====================================================================================
-- Holidays Management: ROLLBACK (drop the new table)
--
-- ONLY valid while no holiday has ever been created: the table must be EMPTY (soft-deleted rows count:
-- they are history). After holidays exist, a rollback means redeploying the previous backend and
-- LEAVING the table in place (README.md Part B). The previous backend never reads it.
--
-- Run it only AFTER the previous backend is live (the new backend reads this table).
--
-- Guard (statement 1): the DROP below runs only if
--   - the table exists   (otherwise error #1146 "Table ... doesn't exist");
--   - it is empty        (otherwise error #1242 "Subquery returns more than 1 row").
--   phpMyAdmin stops at the first error, so on either error nothing is dropped.
--
-- No other table is touched: the foreign keys point FROM holidays TO users, so dropping it cannot
-- delete or change any user. No other table references holidays. Role data is not touched by this file.
-- Before redeploying the previous backend, remove MANAGE_HOLIDAYS from every role in Role Management
-- (README.md Part B): the previous backend does not know that permission, and saving a role that still
-- lists it would be refused there ("Unknown permission(s)").
--
-- Result sets:
--   (1) the guard, showing 'table empty';
--   (2) tables_left = 0.
-- Running it again after a successful drop stops at the guard with #1146. That is harmless.
-- =====================================================================================

SELECT (SELECT 'table empty'
        UNION ALL
        SELECT 'NOT EMPTY' FROM DUAL
         WHERE (SELECT COUNT(*) FROM `holidays`) > 0
       ) AS rollback_guard;

DROP TABLE `holidays`;

-- Wrapped in "SELECT * FROM ( ... ) AS t": phpMyAdmin switches the current database to the database of
-- the first table in a SELECT's FROM clause. Unwrapped (information_schema), DATABASE() would be
-- information_schema and this count would always be 0.
SELECT * FROM (
SELECT COUNT(*) AS tables_left
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'holidays'
) AS t;
