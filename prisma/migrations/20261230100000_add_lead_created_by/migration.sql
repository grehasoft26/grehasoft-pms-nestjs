-- AlterTable
ALTER TABLE `leads` ADD COLUMN `created_by_id` INTEGER NULL;

-- CreateIndex
CREATE INDEX `leads_created_by_id_idx` ON `leads`(`created_by_id`);

-- AddForeignKey
ALTER TABLE `leads` ADD CONSTRAINT `leads_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

