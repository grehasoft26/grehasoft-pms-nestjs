-- =====================================================================================
-- Holidays Management: MIGRATION
--
-- Creates one new, empty table:
--   holidays   company holidays (Work Tracker > Holidays); every holiday applies to every employee
-- Nothing else: no existing table, column, index or row is changed, and no row is inserted.
-- No role or permission data is touched: MANAGE_HOLIDAYS is assigned later in Role Management (README.md A6).
--
-- It matches prisma/schema.prisma model Holiday and prisma/migrations/20261231100000_add_holidays:
-- the same columns, types, defaults, index names, CHECK constraint and foreign keys, with the same
-- ON DELETE / ON UPDATE rules. (The Prisma migration adds the foreign keys with ALTER TABLE afterwards;
-- here they are declared inside CREATE TABLE so that the statement is complete on its own. Names and
-- rules are identical.)
--
-- One active holiday per date:
--   active_date = holiday_date while the holiday is active, NULL once it is soft-deleted (deleted_at set).
--   UNIQUE INDEX holidays_active_date_key allows one ACTIVE holiday per date; NULLs never collide, so a
--   soft-deleted date can be used again. holidays_active_date_check keeps active_date in step with
--   deleted_at. It is written null-safe: a CHECK whose result is unknown (NULL) passes, so every branch
--   tests IS [NOT] NULL explicitly.
--
-- It does NOT touch the known unrelated drift: the seo_report* tables,
-- domains_domain_name_key and the invoice_services.updated_at default.
--
-- Safe to re-run: CREATE TABLE IF NOT EXISTS (an existing table is left exactly as it is;
-- 03-post-verification.sql then shows whether it matches).
--
-- Do NOT record this in _prisma_migrations. Production has no such table; do not create one.
--
-- Run ONLY after:
--   1. a downloaded full database backup (README.md A1);
--   2. 01-pre-checks.sql with no STOP row.
-- =====================================================================================

CREATE TABLE IF NOT EXISTS `holidays` (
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
    ),
    CONSTRAINT `holidays_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT `holidays_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE = InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
