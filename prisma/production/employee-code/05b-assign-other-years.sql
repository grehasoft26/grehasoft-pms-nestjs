-- =====================================================================================
-- Employee Code: ASSIGN codes to staff of other joining years
--
-- OPTIONAL and SEPARATELY APPROVED. Run only:
--   - after 02 and 03 passed and the dates in 01 Result 3 were reviewed and corrected
--     (through the user form, so users.joining_date is right),
--   - after 05a-preview-other-years.sql was run and its list approved,
--   - during a user-editing freeze (no users created or edited while it runs).
--
-- Gives exactly the codes 05a showed: per joining year, in joining-date then id order, after the
-- highest serial already issued for that year. Only empty codes are filled; staff without a
-- joining date, staff with a joining year outside 2000-2099 (01 row 17) and CLIENT users are
-- skipped. A second run finds nothing left to fill.
-- The unique index stops the statement (nothing is written) if a code would be duplicated.
-- Afterwards run 03-post-verification.sql again (row 10 then shows INFO: step 05 ran).
-- =====================================================================================

UPDATE users u
JOIN (
  SELECT p.user_id,
         CONCAT('GS-', p.yy, '-', LPAD(p.base + p.rn, GREATEST(3, LENGTH(p.base + p.rn)), '0')) AS code
    FROM (
      SELECT c.id AS user_id,
             DATE_FORMAT(c.joining_date, '%y') AS yy,
             ROW_NUMBER() OVER (PARTITION BY YEAR(c.joining_date) ORDER BY c.joining_date, c.id) AS rn,
             COALESCE((SELECT MAX(CAST(SUBSTRING(x.employee_code, 7) AS UNSIGNED))
                         FROM users x
                        WHERE x.employee_code LIKE CONCAT('GS-', DATE_FORMAT(c.joining_date, '%y'), '-%')), 0) AS base
        FROM users c
        LEFT JOIN roles r ON r.id = c.role_id
       WHERE c.employee_code IS NULL
         AND c.joining_date IS NOT NULL
         AND c.joining_date >= '2000-01-01' AND c.joining_date < '2100-01-01'  -- years the app accepts
         AND (r.name IS NULL OR r.name <> 'CLIENT')
         AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id WHERE ur.user_id = c.id AND cr.name = 'CLIENT')
    ) p
) a ON a.user_id = u.id
SET u.employee_code = a.code
WHERE u.employee_code IS NULL;

-- Result: codes per joining year after the assignment
SELECT SUBSTRING(employee_code, 4, 2) AS yy, COUNT(*) AS codes, MIN(employee_code) AS first_code, MAX(employee_code) AS last_code
  FROM users WHERE employee_code IS NOT NULL
 GROUP BY SUBSTRING(employee_code, 4, 2)
 ORDER BY yy;
