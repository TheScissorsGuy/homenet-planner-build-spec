CREATE TABLE `camera_views` (
	`device_id` text PRIMARY KEY NOT NULL,
	`heading_deg` real DEFAULT 0 NOT NULL,
	`fov_deg` real DEFAULT 100 NOT NULL,
	`range_mm` integer DEFAULT 12000 NOT NULL,
	`resolution_mp` real DEFAULT 4 NOT NULL,
	`codec` text DEFAULT 'h265' NOT NULL,
	`fps` integer DEFAULT 15 NOT NULL,
	`bitrate_kbps` integer,
	`record_mode` text DEFAULT 'continuous' NOT NULL,
	`motion_pct` integer DEFAULT 20 NOT NULL,
	`retention_days` integer DEFAULT 30 NOT NULL,
	`recorder_device_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`recorder_device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null
);
