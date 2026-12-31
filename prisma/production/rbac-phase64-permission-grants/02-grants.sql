-- RBAC Phase 6.4: permission grants for built-in roles. 02: GRANTS.
-- Run only after 01-pre-checks.sql passed and its CHECK 3 output was saved.
-- Re-run safe: each statement appends one permission to one role only if the role is not deleted,
-- stores a JSON array, and does not already hold that permission. No other role or value is touched.
-- Expected affected rows on a first run: 12 in total (or fewer if some grants already exist).

START TRANSACTION;

-- ADMIN: all-lead proposal picker; task manager powers and task-file reviews (previously by role name)
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'VIEW_ALL_LEADS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'ADMIN' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'MANAGE_ALL_PROJECT_TASKS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'ADMIN' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'MANAGE_ALL_PROJECT_TASKS') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'MODERATE_TASK_COMMENTS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'ADMIN' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_COMMENTS') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'MODERATE_TASK_FILES'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'ADMIN' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_FILES') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'REVIEW_TASKS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'ADMIN' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'REVIEW_TASKS') IS NULL;

-- PROJECT_MANAGER: full client picker list; task manager powers and task-file reviews
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'VIEW_ALL_CLIENTS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'PROJECT_MANAGER' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'MANAGE_ALL_PROJECT_TASKS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'PROJECT_MANAGER' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'MANAGE_ALL_PROJECT_TASKS') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'MODERATE_TASK_COMMENTS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'PROJECT_MANAGER' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_COMMENTS') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'MODERATE_TASK_FILES'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'PROJECT_MANAGER' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'MODERATE_TASK_FILES') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'REVIEW_TASKS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'PROJECT_MANAGER' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'REVIEW_TASKS') IS NULL;

-- SALES_MANAGER: every lead; full client picker list
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'VIEW_ALL_LEADS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'SALES_MANAGER' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'VIEW_ALL_LEADS') IS NULL;
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'VIEW_ALL_CLIENTS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'SALES_MANAGER' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS') IS NULL;

-- SEO_MANAGER: full client picker list
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'VIEW_ALL_CLIENTS'), updated_at = CURRENT_TIMESTAMP(3)
WHERE name = 'SEO_MANAGER' AND deleted_at IS NULL AND JSON_TYPE(permissions) = 'ARRAY' AND JSON_SEARCH(permissions, 'one', 'VIEW_ALL_CLIENTS') IS NULL;

COMMIT;
