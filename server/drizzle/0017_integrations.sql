CREATE TABLE `integration_state` (
	`integration_id` text PRIMARY KEY NOT NULL,
	`last_attempt_at` text,
	`last_success_at` text,
	`last_job_id` text,
	`last_status` text,
	`last_error` text,
	`data` text,
	`data_at` text,
	`data_source` text,
	FOREIGN KEY (`integration_id`) REFERENCES `integrations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `integrations` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`device_id` text,
	`agent_id` text,
	`transport` text DEFAULT 'https' NOT NULL,
	`host` text DEFAULT '' NOT NULL,
	`port` integer DEFAULT 0 NOT NULL,
	`credential_ref` text DEFAULT '' NOT NULL,
	`options` text DEFAULT '{}' NOT NULL,
	`every_min` integer DEFAULT 60 NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`fingerprint` text,
	`ignored` text DEFAULT '[]' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `integrations_site_idx` ON `integrations` (`site_id`);