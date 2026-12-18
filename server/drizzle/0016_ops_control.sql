CREATE TABLE `backup_plans` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`subject_type` text NOT NULL,
	`subject_id` text NOT NULL,
	`copies` text DEFAULT '[]' NOT NULL,
	`schedule` text DEFAULT '' NOT NULL,
	`max_age_hours` integer DEFAULT 26 NOT NULL,
	`watch_agent_id` text,
	`watch_name` text,
	`last_run_at` text,
	`restore_tested_at` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `backup_plans_site_idx` ON `backup_plans` (`site_id`);--> statement-breakpoint
CREATE INDEX `backup_plans_subject_idx` ON `backup_plans` (`subject_id`);--> statement-breakpoint
CREATE TABLE `config_target_state` (
	`target_id` text PRIMARY KEY NOT NULL,
	`last_attempt_at` text,
	`last_success_at` text,
	`last_change_at` text,
	`last_job_id` text,
	`last_status` text,
	`last_error` text,
	FOREIGN KEY (`target_id`) REFERENCES `config_targets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `config_targets` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`device_id` text NOT NULL,
	`name` text NOT NULL,
	`preset` text DEFAULT 'ssh' NOT NULL,
	`method` text NOT NULL,
	`agent_id` text,
	`host` text DEFAULT '' NOT NULL,
	`port` integer DEFAULT 22 NOT NULL,
	`command` text DEFAULT '' NOT NULL,
	`path` text DEFAULT '' NOT NULL,
	`credential_ref` text DEFAULT '' NOT NULL,
	`every_hours` integer DEFAULT 24 NOT NULL,
	`ignore` text DEFAULT '[]' NOT NULL,
	`mask` text DEFAULT '[]' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`fingerprint` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `config_targets_site_idx` ON `config_targets` (`site_id`);--> statement-breakpoint
CREATE INDEX `config_targets_device_idx` ON `config_targets` (`device_id`);--> statement-breakpoint
CREATE TABLE `config_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`target_id` text NOT NULL,
	`device_id` text,
	`pulled_at` text NOT NULL,
	`hash` text NOT NULL,
	`content` text NOT NULL,
	`bytes` integer NOT NULL,
	`lines` integer NOT NULL,
	`added` integer DEFAULT 0 NOT NULL,
	`removed` integer DEFAULT 0 NOT NULL,
	`expected` integer DEFAULT false NOT NULL,
	`window_id` text,
	`job_id` text,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_id`) REFERENCES `config_targets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `config_versions_target_idx` ON `config_versions` (`target_id`,`pulled_at`);--> statement-breakpoint
CREATE TABLE `discovered_hosts` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`key` text NOT NULL,
	`mac` text,
	`ip` text,
	`hostname` text,
	`services` text DEFAULT '[]' NOT NULL,
	`type_hint` text,
	`agent_id` text,
	`first_seen` text NOT NULL,
	`last_seen` text NOT NULL,
	`seen_count` integer DEFAULT 1 NOT NULL,
	`status` text DEFAULT 'new' NOT NULL,
	`device_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `discovered_hosts_site_key_uq` ON `discovered_hosts` (`site_id`,`key`);--> statement-breakpoint
CREATE INDEX `discovered_hosts_status_idx` ON `discovered_hosts` (`site_id`,`status`);--> statement-breakpoint
CREATE TABLE `playbook_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`kind` text NOT NULL,
	`mode` text NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`trigger` text DEFAULT 'manual' NOT NULL,
	`state` text NOT NULL,
	`started_by` text,
	`started_at` text NOT NULL,
	`finished_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `playbook_runs_site_idx` ON `playbook_runs` (`site_id`,`started_at`);--> statement-breakpoint
ALTER TABLE `maintenance_windows` ADD `device_ids` text DEFAULT '[]' NOT NULL;