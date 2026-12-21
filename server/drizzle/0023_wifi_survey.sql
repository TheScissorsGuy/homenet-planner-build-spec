CREATE TABLE `wifi_readings` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`floor_id` text NOT NULL,
	`room_id` text,
	`x` real NOT NULL,
	`y` real NOT NULL,
	`band` text NOT NULL,
	`dbm` real NOT NULL,
	`ap_id` text,
	`ssid` text,
	`bssid` text,
	`label` text,
	`taken_at` text,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`floor_id`) REFERENCES `floors`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`ap_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `wifi_readings_site_idx` ON `wifi_readings` (`site_id`);