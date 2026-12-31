CREATE TABLE `advisories` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`ref` text NOT NULL,
	`vendor` text NOT NULL,
	`product` text NOT NULL,
	`title` text NOT NULL,
	`summary` text,
	`severity` text DEFAULT 'unknown' NOT NULL,
	`affected` text,
	`fixed` text,
	`exploited` integer DEFAULT false NOT NULL,
	`ransomware` integer DEFAULT false NOT NULL,
	`published` text,
	`due_date` text,
	`action` text,
	`url` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `advisories_uq` ON `advisories` (`source`,`ref`,`vendor`,`product`);--> statement-breakpoint
CREATE TABLE `advisory_dismissals` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`advisory_id` text NOT NULL,
	`device_id` text NOT NULL,
	`reason` text NOT NULL,
	`note` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`advisory_id`) REFERENCES `advisories`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `advisory_dismissals_uq` ON `advisory_dismissals` (`advisory_id`,`device_id`);