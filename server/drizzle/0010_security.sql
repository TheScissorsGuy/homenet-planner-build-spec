CREATE TABLE `mac_sightings` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`mac` text NOT NULL,
	`ip` text,
	`hostname` text,
	`source` text DEFAULT 'manual' NOT NULL,
	`first_seen` text NOT NULL,
	`last_seen` text NOT NULL,
	`seen_count` integer DEFAULT 1 NOT NULL,
	`approved` integer DEFAULT false NOT NULL,
	`note` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mac_sightings_site_mac_uq` ON `mac_sightings` (`site_id`,`mac`);--> statement-breakpoint
CREATE INDEX `mac_sightings_site_idx` ON `mac_sightings` (`site_id`);--> statement-breakpoint
ALTER TABLE `compliance_controls` ADD `site_id` text REFERENCES sites(id) ON DELETE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX `firmware_records_device_uq` ON `firmware_records` (`device_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `hardening_checks_device_key_uq` ON `hardening_checks` (`device_id`,`check_key`);