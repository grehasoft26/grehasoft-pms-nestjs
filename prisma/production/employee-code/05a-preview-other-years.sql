-- =====================================================================================
-- Employee Code: PREVIEW of step 05 (read-only)
--
-- OPTIONAL and SEPARATELY APPROVED. Shows the codes 05b-assign-other-years.sql would give to
-- staff who have a joining date but no code yet (joining years other than 2026, after their
-- dates were reviewed with 01 Result 3). Changes nothing.
--
-- Rule (approved): per joining year, in joining-date order then user id, starting after the
-- highest serial already issued for that year (soft-deleted users included). Staff without a
-- joining date, or with a joining year outside 2000-2099, are not numbered. CLIENT users never are.
-- =====================================================================================

SELECT p.user_id, p.primary_role, p.record, p.joining_date,
       CONCAT('GS-', p.yy, '-', LPAD(p.base + p.rn, GREATEST(3, LENGTH(p.base + p.rn)), '0')) AS planned_code
  FROM (
    SELECT c.id AS user_id,
           COALESCE(r.name, '(no role)') AS primary_role,
           IF(c.deleted_at IS NULL, 'active', 'soft-deleted') AS record,
           c.joining_date,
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
 ORDER BY p.joining_date, p.user_id;
