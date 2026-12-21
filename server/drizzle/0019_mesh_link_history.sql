CREATE TABLE `mesh_link_samples` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`site_id` text NOT NULL,
	`a_device_id` text NOT NULL,
	`b_device_id` text NOT NULL,
	`protocol` text NOT NULL,
	`at` text NOT NULL,
	`value` real NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`a_device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`b_device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mesh_link_samples_a_idx` ON `mesh_link_samples` (`a_device_id`,`at`);--> statement-breakpoint
CREATE INDEX `mesh_link_samples_b_idx` ON `mesh_link_samples` (`b_device_id`,`at`);--> statement-breakpoint
CREATE INDEX `mesh_link_samples_at_idx` ON `mesh_link_samples` (`at`);