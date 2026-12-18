ALTER TABLE `extensions` ADD `source` text DEFAULT 'installed' NOT NULL;--> statement-breakpoint
ALTER TABLE `extensions` ADD `path` text;--> statement-breakpoint
ALTER TABLE `extensions` ADD `last_error` text;