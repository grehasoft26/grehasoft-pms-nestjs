-- =====================================================================================
-- Leave requests: MIGRATION
--
-- Creates two new, empty tables:
--   leave_requests          employee leave (applied from the Desktop Tracker, reviewed in Work Tracker > Leave)
--   leave_request_history   every status change of a request (who, when, from/to, note)
-- Nothing else: no existing table, column, index or row is changed, and no row is inserted.
-- No role or permission data is touched: MANAGE_LEAVE is assigned later in Role Management (README.md A6).
--
-- It matches prisma/schema.prisma models LeaveRequest / LeaveRequestHistory and
-- prisma/migrations/20261231160000_add_leave_requests: the same columns, types, defaults, index names,
-- CHECK constraints and foreign keys, with the same ON DELETE / ON UPDATE rules. Only the form differs, and
-- SHOW CREATE TABLE gives the same result:
--   - the Prisma migration adds the foreign keys with ALTER TABLE;
--   - this file declares them inside CREATE TABLE.
-- Both add the CHECK constraints with their own ALTER TABLE statement, because phpMyAdmin's SQL editor cannot
-- parse a CHECK inside CREATE TABLE.
--
-- Four statements: CREATE TABLE leave_requests, CREATE TABLE leave_request_history, then one
-- ALTER TABLE ... ADD CONSTRAINT (CHECK) per table.
--
-- Foreign keys:
--   leave_requests.user_id         -> users.id  ON DELETE CASCADE   (a deleted user's leave goes with the user)
--   leave_requests.reviewed_by_id  -> users.id  ON DELETE SET NULL
--   leave_requests.created_by_id   -> users.id  ON DELETE SET NULL
--   leave_request_history.leave_request_id -> leave_requests.id ON DELETE CASCADE
--   leave_request_history.actor_id -> users.id  ON DELETE SET NULL
--   (users are soft-deleted by the application; these rules only matter for a hard delete by hand.)
--
-- It does NOT touch the known unrelated drift: the seo_report* tables,
-- domains_domain_name_key and the invoice_services.updated_at default.
--
-- Safe to re-run: CREATE TABLE IF NOT EXISTS (an existing table is left exactly as it is) and
-- ADD CONSTRAINT IF NOT EXISTS (an existing CHECK is kept). If the first run stopped part-way, running the
-- whole file again adds what is missing. 03-post-verification.sql then shows whether it matches.
--
-- Do NOT record this in _prisma_migrations. Production has no such table; do not create one.
--
-- Run ONLY after:
--   1. a downloaded full database backup (README.md A1);
--   2. 01-pre-checks.sql with no STOP row.
-- =====================================================================================

CREATE TABLE IF NOT EXISTS `leave_requests` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` INTEGER NOT NULL,
    `start_date` DATE NOT NULL,
    `end_date` DATE NOT NULL,
    `day_type` VARCHAR(10) NOT NULL DEFAULT 'FULL',
    `days` DECIMAL(5, 1) NOT NULL,
    `reason` TEXT NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    `source` VARCHAR(20) NOT NULL DEFAULT 'DESKTOP_TRACKER',
    `review_note` TEXT NULL,
    `reviewed_by_id` INTEGER NULL,
    `reviewed_at` DATETIME(3) NULL,
    `created_by_id` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `leave_requests_user_id_start_date_idx`(`user_id`, `start_date`),
    INDEX `leave_requests_status_start_date_idx`(`status`, `start_date`),
    INDEX `leave_requests_start_date_end_date_idx`(`start_date`, `end_date`),
    INDEX `leave_requests_reviewed_by_id_idx`(`reviewed_by_id`),
    INDEX `leave_requests_created_by_id_idx`(`created_by_id`),
    PRIMARY KEY (`id`),
    CONSTRAINT `leave_requests_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `leave_requests_reviewed_by_id_fkey` FOREIGN KEY (`reviewed_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT `leave_requests_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE = InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `leave_request_history` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `leave_request_id` INTEGER NOT NULL,
    `from_status` VARCHAR(20) NULL,
    `to_status` VARCHAR(20) NOT NULL,
    `actor_id` INTEGER NULL,
    `note` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `leave_request_history_leave_request_id_created_at_idx`(`leave_request_id`, `created_at`),
    INDEX `leave_request_history_actor_id_idx`(`actor_id`),
    PRIMARY KEY (`id`),
    CONSTRAINT `leave_request_history_leave_request_id_fkey` FOREIGN KEY (`leave_request_id`) REFERENCES `leave_requests`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `leave_request_history_actor_id_fkey` FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE = InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Allowed values, date order and day count. A half day covers exactly one date and counts 0.5.
-- Written so that no branch can be unknown (NULL): every column it tests is NOT NULL.
-- The tables are empty at this point, so these statements cannot fail on existing rows.
-- IF NOT EXISTS keeps the file safe to re-run: on a second run MariaDB only adds a Note 1826, not an error.
ALTER TABLE `leave_requests`
    ADD CONSTRAINT IF NOT EXISTS `leave_requests_values_check` CHECK (
        `status` IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')
        AND `source` IN ('DESKTOP_TRACKER', 'PMS')
        AND `day_type` IN ('FULL', 'HALF')
        AND `end_date` >= `start_date`
        AND `days` > 0
        AND (`day_type` = 'FULL' OR (`start_date` = `end_date` AND `days` = 0.5))
    );

ALTER TABLE `leave_request_history`
    ADD CONSTRAINT IF NOT EXISTS `leave_request_history_status_check` CHECK (
        `to_status` IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')
        AND (`from_status` IS NULL OR `from_status` IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'))
    );
