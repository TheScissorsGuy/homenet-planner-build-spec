ALTER TABLE `contacts` ADD `down_mbps` real;--> statement-breakpoint
ALTER TABLE `contacts` ADD `up_mbps` real;--> statement-breakpoint
ALTER TABLE `contacts` ADD `remind_days` integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE `contacts` ADD `call_order` integer DEFAULT 100 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `wiki_site_slug_uq` ON `wiki_pages` (`site_id`,`slug`);