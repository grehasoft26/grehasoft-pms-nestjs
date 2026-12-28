-- =====================================================================================
-- Proposal Template Management: MIGRATION
--
-- Creates two new, empty tables:
--   proposal_templates          one row per template; holds the single editable draft
--   proposal_template_versions  published versions; never updated or deleted by the application
-- Nothing else: no existing table, column, index or row is changed, and no row is inserted.
-- Starter templates are NOT seeded (not here, not at backend startup).
--
-- It matches prisma/schema.prisma models ProposalTemplate / ProposalTemplateVersion and
-- prisma/migrations/20261223100000_add_proposal_templates: the same tables, columns, types,
-- defaults, index names and foreign keys, with the same ON DELETE / ON UPDATE rules.
-- (The Prisma migration adds the foreign keys with ALTER TABLE afterwards; here they are declared
-- inside CREATE TABLE so that each statement is complete on its own. Names and rules are identical.)
--
-- It does NOT touch the known unrelated drift: the seo_report* tables,
-- domains_domain_name_key and the invoice_services.updated_at default.
--
-- Safe to re-run: CREATE TABLE IF NOT EXISTS (an existing table is left exactly as it is;
-- 03-post-verification.sql then shows whether it matches).
--
-- On MariaDB, JSON is stored as LONGTEXT with an automatic json_valid() CHECK constraint.
-- That is expected and is what Prisma uses for every existing Json column (e.g. proposals.builder_config).
--
-- Do NOT record this in _prisma_migrations. Production has no such table; do not create one.
--
-- Run ONLY after:
--   1. a downloaded full database backup (README.md A1);
--   2. 01-pre-checks.sql with no STOP row.
-- =====================================================================================

CREATE TABLE IF NOT EXISTS `proposal_templates` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(150) NOT NULL,
    `service_key` VARCHAR(80) NOT NULL,
    `description` TEXT NULL,
    `crm_services` JSON NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT false,
    `archived_at` DATETIME(3) NULL,
    `draft_content` JSON NULL,
    `draft_revision` INTEGER NOT NULL DEFAULT 0,
    `draft_updated_at` DATETIME(3) NULL,
    `draft_updated_by_id` INTEGER NULL,
    `created_by_id` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `proposal_templates_name_key`(`name`),
    UNIQUE INDEX `proposal_templates_service_key_key`(`service_key`),
    INDEX `proposal_templates_is_active_archived_at_idx`(`is_active`, `archived_at`),
    INDEX `proposal_templates_draft_updated_by_id_idx`(`draft_updated_by_id`),
    INDEX `proposal_templates_created_by_id_idx`(`created_by_id`),
    PRIMARY KEY (`id`),
    CONSTRAINT `proposal_templates_draft_updated_by_id_fkey` FOREIGN KEY (`draft_updated_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT `proposal_templates_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE = InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `proposal_template_versions` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `template_id` INTEGER NOT NULL,
    `version_number` INTEGER NOT NULL,
    `schema_version` SMALLINT NOT NULL DEFAULT 1,
    `content` JSON NOT NULL,
    `content_sha256` CHAR(64) NOT NULL,
    `change_notes` VARCHAR(500) NULL,
    `published_by_id` INTEGER NULL,
    `published_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `proposal_template_versions_published_by_id_idx`(`published_by_id`),
    UNIQUE INDEX `proposal_template_versions_template_id_version_number_key`(`template_id`, `version_number`),
    PRIMARY KEY (`id`),
    CONSTRAINT `proposal_template_versions_template_id_fkey` FOREIGN KEY (`template_id`) REFERENCES `proposal_templates`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT `proposal_template_versions_published_by_id_fkey` FOREIGN KEY (`published_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE = InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
