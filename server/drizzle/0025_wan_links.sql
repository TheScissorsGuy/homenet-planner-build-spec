CREATE TABLE `wan_links` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`role` text DEFAULT 'primary' NOT NULL,
	`kind` text DEFAULT 'other' NOT NULL,
	`contact_id` text,
	`device_id` text,
	`down_mbps` real,
	`up_mbps` real,
	`data_cap_gb` real,
	`usage_gb` real,
	`monthly_cost_cents` integer,
	`failover` text DEFAULT 'automatic' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`contact_id`) REFERENCES `contacts`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `wan_links_site_idx` ON `wan_links` (`site_id`);