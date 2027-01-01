-- Employee leave (Work Tracker > Leave): leave_requests and its audit trail leave_request_history.
-- Employees apply from the Desktop Tracker (PENDING); MANAGE_LEAVE users approve, reject or cancel in the PMS, or add
-- approved leave directly. Additive only: no existing table, column or row changes.
-- CreateTable
CREATE TABLE `leave_requests` (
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
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `leave_request_history` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `leave_request_id` INTEGER NOT NULL,
    `from_status` VARCHAR(20) NULL,
    `to_status` VARCHAR(20) NOT NULL,
    `actor_id` INTEGER NULL,
    `note` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `leave_request_history_leave_request_id_created_at_idx`(`leave_request_id`, `created_at`),
    INDEX `leave_request_history_actor_id_idx`(`actor_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `leave_requests` ADD CONSTRAINT `leave_requests_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `leave_requests` ADD CONSTRAINT `leave_requests_reviewed_by_id_fkey` FOREIGN KEY (`reviewed_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `leave_requests` ADD CONSTRAINT `leave_requests_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `leave_request_history` ADD CONSTRAINT `leave_request_history_leave_request_id_fkey` FOREIGN KEY (`leave_request_id`) REFERENCES `leave_requests`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `leave_request_history` ADD CONSTRAINT `leave_request_history_actor_id_fkey` FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- AddCheckConstraint
-- Allowed values, date order and day count. A half day covers exactly one date and counts 0.5.
-- (Separate statements: phpMyAdmin's SQL editor cannot parse a CHECK inside CREATE TABLE.)
ALTER TABLE `leave_requests` ADD CONSTRAINT `leave_requests_values_check` CHECK (
    `status` IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')
    AND `source` IN ('DESKTOP_TRACKER', 'PMS')
    AND `day_type` IN ('FULL', 'HALF')
    AND `end_date` >= `start_date`
    AND `days` > 0
    AND (`day_type` = 'FULL' OR (`start_date` = `end_date` AND `days` = 0.5))
);

-- AddCheckConstraint
ALTER TABLE `leave_request_history` ADD CONSTRAINT `leave_request_history_status_check` CHECK (
    `to_status` IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')
    AND (`from_status` IS NULL OR `from_status` IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'))
);
