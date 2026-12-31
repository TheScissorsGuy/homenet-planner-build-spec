CREATE TABLE `family_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`incident_id` text,
	`problem` text NOT NULL,
	`who` text,
	`place` text,
	`note` text,
	`device_id` text,
	`status` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`incident_id`) REFERENCES `incidents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `family_reports_site_idx` ON `family_reports` (`site_id`);--> statement-breakpoint
CREATE INDEX `family_reports_incident_idx` ON `family_reports` (`incident_id`);