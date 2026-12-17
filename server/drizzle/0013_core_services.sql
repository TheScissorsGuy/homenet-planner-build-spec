ALTER TABLE `sites` ADD `domain` text;--> statement-breakpoint
ALTER TABLE `services` ADD `provides` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `subnets` ADD `ntp` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `subnets` ADD `dhcp_server_id` text REFERENCES devices(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `subnets` ADD `domain` text;