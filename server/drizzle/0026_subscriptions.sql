CREATE TABLE `subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`category` text DEFAULT 'other' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`contact_id` text,
	`device_id` text,
	`cost_cents` integer,
	`cycle` text DEFAULT 'monthly' NOT NULL,
	`renews_on` text,
	`auto_renew` integer DEFAULT true NOT NULL,
	`remind_days` integer DEFAULT 7 NOT NULL,
	`paid_with` text,
	`manage_url` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`contact_id`) REFERENCES `contacts`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `subscriptions_site_idx` ON `subscriptions` (`site_id`);