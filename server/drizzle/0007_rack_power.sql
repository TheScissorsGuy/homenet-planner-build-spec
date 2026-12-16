CREATE TABLE `rack_items` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`rack_id` text NOT NULL,
	`kind` text DEFAULT 'blank' NOT NULL,
	`label` text,
	`catalog_item_id` text,
	`rack_u` integer NOT NULL,
	`rack_units` integer DEFAULT 1 NOT NULL,
	`rack_face` text DEFAULT 'front' NOT NULL,
	`depth_mm` integer,
	`weight_g` integer,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`rack_id`) REFERENCES `racks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`catalog_item_id`) REFERENCES `catalog_items`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `rack_items_rack_idx` ON `rack_items` (`rack_id`);--> statement-breakpoint
ALTER TABLE `devices` ADD `depth_mm` integer;--> statement-breakpoint
ALTER TABLE `devices` ADD `weight_g` integer;--> statement-breakpoint
ALTER TABLE `devices` ADD `critical` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `devices` ADD `replace_on` text;--> statement-breakpoint
ALTER TABLE `outlets` ADD `battery` integer DEFAULT true NOT NULL;