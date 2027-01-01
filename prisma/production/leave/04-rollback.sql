-- =====================================================================================
-- Leave requests: ROLLBACK (drop the two new tables)
--
-- ONLY valid while no leave request has ever been created: both tables must be EMPTY. After requests exist,
-- a rollback means redeploying the previous backend and LEAVING the tables in place (README.md Part B).
-- The previous backend never reads them.
--
-- Run it only AFTER the previous backend is live (the new backend reads these tables).
--
-- Guard (statement 1): the DROPs below run only if
--   - both tables exist   (otherwise error #1146 "Table ... doesn't exist");
--   - both are empty      (otherwise error #1242 "Subquery returns more than 1 row").
--   phpMyAdmin stops at the first error, so on either error nothing is dropped.
--
-- No other table is touched: the foreign keys point FROM these tables TO users (and from the history to
-- leave_requests), so dropping them cannot delete or change any user. leave_request_history is dropped first
-- because it references leave_requests. Role data is not touched by this file.
-- Before redeploying the previous backend, remove MANAGE_LEAVE from every role in Role Management
-- (README.md Part B): the previous backend does not know that permission, and saving a role that still
-- lists it would be refused there ("Unknown permission(s)").
--
-- Result sets:
--   (1) the guard, showing 'tables empty';
--   (2) tables_left = 0.
-- Running it again after a successful drop stops at the guard with #1146. That is harmless.
-- =====================================================================================

SELECT (SELECT 'tables empty'
        UNION ALL
        SELECT 'NOT EMPTY' FROM DUAL
         WHERE (SELECT COUNT(*) FROM `leave_requests`) + (SELECT COUNT(*) FROM `leave_request_history`) > 0
       ) AS rollback_guard;

DROP TABLE `leave_request_history`;

DROP TABLE `leave_requests`;

-- Wrapped in "SELECT * FROM ( ... ) AS t": phpMyAdmin switches the current database to the database of
-- the first table in a SELECT's FROM clause. Unwrapped (information_schema), DATABASE() would be
-- information_schema and this count would always be 0.
SELECT * FROM (
SELECT COUNT(*) AS tables_left
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('leave_requests', 'leave_request_history')
) AS t;
