ALTER TABLE `devices` ADD `poe_budget_w` real;--> statement-breakpoint
ALTER TABLE `firewall_policies` ADD `ports` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `fw_cell_uq` ON `firewall_policies` (`src_vlan_id`,`dst_vlan_id`);--> statement-breakpoint
ALTER TABLE `vlans` ADD `role` text;--> statement-breakpoint
ALTER TABLE `vlans` ADD `internet` text DEFAULT 'allow' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `vlans_site_vid_uq` ON `vlans` (`site_id`,`vid`);--> statement-breakpoint
-- Backfill: VLANs named like the starter template get its role and internet access.
UPDATE `vlans` SET `role` = 'management', `internet` = 'limited' WHERE `role` IS NULL AND lower(`name`) = lower('Management');--> statement-breakpoint
UPDATE `vlans` SET `role` = 'trusted', `internet` = 'allow' WHERE `role` IS NULL AND lower(`name`) = lower('Trusted');--> statement-breakpoint
UPDATE `vlans` SET `role` = 'servers', `internet` = 'allow' WHERE `role` IS NULL AND lower(`name`) = lower('Servers');--> statement-breakpoint
UPDATE `vlans` SET `role` = 'iot', `internet` = 'allow' WHERE `role` IS NULL AND lower(`name`) = lower('IoT');--> statement-breakpoint
UPDATE `vlans` SET `role` = 'iot_isolated', `internet` = 'deny' WHERE `role` IS NULL AND lower(`name`) = lower('IoT-NoInternet');--> statement-breakpoint
UPDATE `vlans` SET `role` = 'cameras', `internet` = 'deny' WHERE `role` IS NULL AND lower(`name`) = lower('Cameras');--> statement-breakpoint
UPDATE `vlans` SET `role` = 'guest', `internet` = 'allow' WHERE `role` IS NULL AND lower(`name`) = lower('Guest');--> statement-breakpoint
UPDATE `vlans` SET `role` = 'dmz', `internet` = 'allow' WHERE `role` IS NULL AND lower(`name`) = lower('DMZ');
