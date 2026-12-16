CREATE TABLE `wifi_radios` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`device_id` text NOT NULL,
	`band` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`channel` integer,
	`width_mhz` integer DEFAULT 20 NOT NULL,
	`tx_power_dbm` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `wifi_radios_device_band` ON `wifi_radios` (`device_id`,`band`);--> statement-breakpoint
ALTER TABLE `ssids` ADD `ap_ids` text DEFAULT '[]' NOT NULL;