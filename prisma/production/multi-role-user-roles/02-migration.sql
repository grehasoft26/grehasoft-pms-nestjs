-- =====================================================================================
-- Multi-role support: MIGRATION
--
-- Creates `user_roles` (all roles held by a user) and backfills one row per user from
-- users.role_id. Nothing else.
--
-- It matches prisma/schema.prisma model UserRole and
-- prisma/migrations/20261219054024_add_user_roles: same table, columns, types, index names and
-- foreign keys, with the same ON DELETE / ON UPDATE rules.
--
-- Additive only:
--   - no existing table, column, index or row is changed;
--   - users.role_id stays the primary role.
-- It does NOT touch the known unrelated drift: the seo_report* tables,
-- domains_domain_name_key and the invoice_services.updated_at default.
--
-- Safe to re-run:
--   - CREATE TABLE IF NOT EXISTS;
--   - the backfill inserts only the primary-role rows that are missing (NOT EXISTS).
--     The unique key (user_id, role_id) also makes duplicates impossible.
-- The backfill is a plain INSERT, not INSERT IGNORE: a bad row stops it with an error
-- instead of being skipped silently.
--
-- Do NOT record this in _prisma_migrations. Production has no such table; do not create one.
--
-- Run ONLY after:
--   1. a downloaded full database backup (README.md section 1);
--   2. 01-pre-checks.sql with no STOP row.
-- =====================================================================================

CREATE TABLE IF NOT EXISTS `user_roles` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` INTEGER NOT NULL,
    `role_id` INTEGER NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `user_roles_role_id_idx`(`role_id`),
    UNIQUE INDEX `user_roles_user_id_role_id_key`(`user_id`, `role_id`),
    PRIMARY KEY (`id`),
    CONSTRAINT `user_roles_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `user_roles_role_id_fkey` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE = InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Backfill: each user's current (primary) role becomes a user_roles row, if not already there.
INSERT INTO `user_roles` (`user_id`, `role_id`, `created_at`)
SELECT u.`id`, u.`role_id`, CURRENT_TIMESTAMP(3)
  FROM `users` u
 WHERE u.`role_id` IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM `user_roles` ur WHERE ur.`user_id` = u.`id` AND ur.`role_id` = u.`role_id`);
