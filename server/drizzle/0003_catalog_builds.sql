ALTER TABLE `catalog_items` ADD `pack_item_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `catalog_pack_key_idx` ON `catalog_items` (`pack_id`,`pack_item_key`);--> statement-breakpoint
ALTER TABLE `build_items` ADD `vlan_id` text REFERENCES vlans(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `build_items` ADD `length_mm` integer;--> statement-breakpoint
ALTER TABLE `builds` ADD `options` text;