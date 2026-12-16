CREATE TABLE `openings` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`wall_id` text NOT NULL,
	`kind` text DEFAULT 'door' NOT NULL,
	`offset_mm` real NOT NULL,
	`width_mm` integer DEFAULT 810 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`wall_id`) REFERENCES `walls`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `openings_wall_idx` ON `openings` (`wall_id`);--> statement-breakpoint
CREATE TABLE `plan_paths` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`floor_id` text NOT NULL,
	`kind` text DEFAULT 'power' NOT NULL,
	`name` text,
	`points` text NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`floor_id`) REFERENCES `floors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `plan_paths_floor_idx` ON `plan_paths` (`floor_id`);--> statement-breakpoint
CREATE TABLE `risers` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'riser' NOT NULL,
	`x` real NOT NULL,
	`y` real NOT NULL,
	`bottom_floor_id` text NOT NULL,
	`top_floor_id` text NOT NULL,
	`inner_diameter_mm` real,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`bottom_floor_id`) REFERENCES `floors`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`top_floor_id`) REFERENCES `floors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `risers_site_idx` ON `risers` (`site_id`);--> statement-breakpoint
CREATE TABLE `walls` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`floor_id` text NOT NULL,
	`a` text NOT NULL,
	`b` text NOT NULL,
	`thickness_mm` integer DEFAULT 120 NOT NULL,
	`material` text DEFAULT 'drywall' NOT NULL,
	`height_mm` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`floor_id`) REFERENCES `floors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `walls_floor_idx` ON `walls` (`floor_id`);--> statement-breakpoint
ALTER TABLE `floors` ADD `plan_image_x_mm` real;--> statement-breakpoint
ALTER TABLE `floors` ADD `plan_image_y_mm` real;--> statement-breakpoint
ALTER TABLE `bom_lines` ADD `takeoff_key` text;--> statement-breakpoint
ALTER TABLE `cable_routes` ADD `run_height_mm` integer;--> statement-breakpoint
ALTER TABLE `cable_routes` ADD `termination_mm` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `conduits` ADD `inner_area_mm2` real;--> statement-breakpoint
ALTER TABLE `devices` ADD `mount_height_mm` integer;--> statement-breakpoint
ALTER TABLE `outlets` ADD `pos_x` real;--> statement-breakpoint
ALTER TABLE `outlets` ADD `pos_y` real;