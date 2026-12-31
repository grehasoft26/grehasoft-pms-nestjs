-- CreateTable
-- Company holidays (Work Tracker > Holidays). Every holiday applies to every employee.
-- Soft delete: deleted_at. active_date = holiday_date while the holiday is active, NULL once it is soft-deleted;
-- its UNIQUE index allows one ACTIVE holiday per date and lets a soft-deleted date be used again (NULLs never
-- collide). holidays_active_date_check keeps active_date in step with deleted_at. It is written null-safe: a CHECK
-- whose result is unknown (NULL) passes, so every branch tests IS [NOT] NULL explicitly.
CREATE TABLE `holidays` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `holiday_date` DATE NOT NULL,
    `active_date` DATE NULL,
    `name` VARCHAR(150) NOT NULL,
    `description` TEXT NULL,
    `created_by_id` INTEGER NULL,
    `updated_by_id` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,

    UNIQUE INDEX `holidays_active_date_key`(`active_date`),
    INDEX `holidays_holiday_date_idx`(`holiday_date`),
    INDEX `holidays_created_by_id_idx`(`created_by_id`),
    INDEX `holidays_updated_by_id_idx`(`updated_by_id`),
    PRIMARY KEY (`id`),
    CONSTRAINT `holidays_active_date_check` CHECK (
        (`deleted_at` IS NULL AND `active_date` IS NOT NULL AND `active_date` = `holiday_date`)
        OR (`deleted_at` IS NOT NULL AND `active_date` IS NULL)
    )
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `holidays` ADD CONSTRAINT `holidays_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `holidays` ADD CONSTRAINT `holidays_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
