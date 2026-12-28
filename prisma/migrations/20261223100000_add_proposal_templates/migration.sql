-- CreateTable
CREATE TABLE `proposal_templates` (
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
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `proposal_template_versions` (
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
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `proposal_templates` ADD CONSTRAINT `proposal_templates_draft_updated_by_id_fkey` FOREIGN KEY (`draft_updated_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `proposal_templates` ADD CONSTRAINT `proposal_templates_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `proposal_template_versions` ADD CONSTRAINT `proposal_template_versions_template_id_fkey` FOREIGN KEY (`template_id`) REFERENCES `proposal_templates`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `proposal_template_versions` ADD CONSTRAINT `proposal_template_versions_published_by_id_fkey` FOREIGN KEY (`published_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

