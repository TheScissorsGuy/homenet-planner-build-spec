CREATE TABLE `agent_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`kind` text NOT NULL,
	`params` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`result` text,
	`group_id` text,
	`peer_agent_id` text,
	`not_before` text,
	`requested_by` text,
	`sent_at` text,
	`finished_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_jobs_agent_idx` ON `agent_jobs` (`agent_id`,`status`);--> statement-breakpoint
CREATE INDEX `agent_jobs_site_idx` ON `agent_jobs` (`site_id`,`kind`);--> statement-breakpoint
CREATE TABLE `agent_pairings` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`device_id` text,
	`name` text,
	`code_hash` text NOT NULL,
	`expires_at` text NOT NULL,
	`used_at` text,
	`agent_id` text,
	`created_by` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_pairings_codeHash_unique` ON `agent_pairings` (`code_hash`);--> statement-breakpoint
CREATE TABLE `agent_state` (
	`agent_id` text PRIMARY KEY NOT NULL,
	`report` text,
	`report_at` text,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `metric_rollups` (
	`agent_id` text NOT NULL,
	`device_id` text,
	`metric` text NOT NULL,
	`hour` text NOT NULL,
	`avg` real NOT NULL,
	`min` real NOT NULL,
	`max` real NOT NULL,
	`count` integer NOT NULL,
	PRIMARY KEY(`agent_id`, `metric`, `hour`)
);
--> statement-breakpoint
CREATE INDEX `metric_rollups_device_idx` ON `metric_rollups` (`device_id`,`metric`,`hour`);--> statement-breakpoint
CREATE TABLE `wan_samples` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`site_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`ts` text NOT NULL,
	`loss` real NOT NULL,
	`rtt_ms` real,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `wan_samples_site_idx` ON `wan_samples` (`site_id`,`ts`);--> statement-breakpoint
ALTER TABLE `agents` ADD `public_key` text;--> statement-breakpoint
ALTER TABLE `agents` ADD `hostname` text;--> statement-breakpoint
ALTER TABLE `agents` ADD `platform` text;--> statement-breakpoint
ALTER TABLE `agents` ADD `arch` text;--> statement-breakpoint
ALTER TABLE `agents` ADD `config` text;--> statement-breakpoint
ALTER TABLE `agents` ADD `autofill_ignored` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
CREATE INDEX `metrics_agent_idx` ON `metrics` (`agent_id`,`metric`,`ts`);--> statement-breakpoint
CREATE INDEX `metrics_ts_idx` ON `metrics` (`ts`);