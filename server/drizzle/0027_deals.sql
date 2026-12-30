CREATE TABLE `price_watches` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`store` text NOT NULL,
	`url` text NOT NULL,
	`target_cents` integer,
	`enabled` integer DEFAULT true NOT NULL,
	`last_checked_at` text,
	`last_price_cents` integer,
	`last_status` text,
	`last_error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `catalog_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `price_watches_item_idx` ON `price_watches` (`item_id`);--> statement-breakpoint
CREATE TABLE `offers` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`provider` text,
	`category` text DEFAULT 'other' NOT NULL,
	`monthly_cents` integer NOT NULL,
	`upfront_cents` integer,
	`term_months` integer,
	`down_mbps` real,
	`subscription_id` text,
	`url` text,
	`valid_until` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`subscription_id`) REFERENCES `subscriptions`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `offers_site_idx` ON `offers` (`site_id`);