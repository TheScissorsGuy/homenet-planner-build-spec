ALTER TABLE `bom_lines` ADD `url` text;--> statement-breakpoint
ALTER TABLE `bom_lines` ADD `build_id` text REFERENCES builds(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `bom_lines` ADD `ordered_at` text;--> statement-breakpoint
ALTER TABLE `bom_lines` ADD `expected_at` text;--> statement-breakpoint
ALTER TABLE `bom_lines` ADD `received_at` text;--> statement-breakpoint
ALTER TABLE `bom_lines` ADD `installed_qty` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `bom_lines` ADD `spares_qty` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `bom_lines` ADD `installed_device_ids` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `bom_lines` ADD `notes` text;--> statement-breakpoint
CREATE INDEX `journal_project_idx` ON `journal_entries` (`project_id`);