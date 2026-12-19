-- Catch-up: schema objects that were added to schema.prisma without a migration
--   employees.phone                    (commit f2ec16c)
--   invoice_description_templates      (commit 1fe0ca5)
--   invoice_services                   (commit faae205)
-- Generated with `prisma migrate diff --from-migrations <the 11 earlier migrations>
-- --to-schema-datamodel <schema.prisma at HEAD>`; fresh installations need it so the invoice
-- template module has its tables.
--
-- EXISTING DATABASES: these objects usually exist already (created by `db push` or by hand).
-- Do NOT let `migrate deploy` run this file there (CREATE TABLE would fail). Verify the objects
-- match this definition column by column, then record it with
--   prisma migrate resolve --applied 20261020090000_catch_up_invoice_templates_employee_phone
-- See prisma/runbooks/RENEWAL_MIGRATION_RUNBOOK.md.

-- AlterTable
ALTER TABLE `employees` ADD COLUMN `phone` VARCHAR(20) NULL;

-- CreateTable
CREATE TABLE `invoice_description_templates` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(150) NOT NULL,
    `description` TEXT NOT NULL,
    `rate` DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `invoice_description_templates_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_services` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `template_id` INTEGER NOT NULL,
    `name` VARCHAR(200) NOT NULL,
    `description` TEXT NULL,
    `rate` DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `invoice_services_template_id_idx`(`template_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `invoice_services` ADD CONSTRAINT `invoice_services_template_id_fkey` FOREIGN KEY (`template_id`) REFERENCES `invoice_description_templates`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
