CREATE TABLE `floors` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`level` integer DEFAULT 0 NOT NULL,
	`elevation_mm` integer DEFAULT 0 NOT NULL,
	`ceiling_height_mm` integer DEFAULT 2440 NOT NULL,
	`plan_image` text,
	`scale_px_per_m` real,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `floors_site_idx` ON `floors` (`site_id`);--> statement-breakpoint
CREATE TABLE `racks` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`room_id` text,
	`name` text NOT NULL,
	`u_height` integer DEFAULT 12 NOT NULL,
	`depth_mm` integer DEFAULT 600 NOT NULL,
	`width_in` integer DEFAULT 19 NOT NULL,
	`max_weight_g` integer,
	`pos_x` real,
	`pos_y` real,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `racks_site_idx` ON `racks` (`site_id`);--> statement-breakpoint
CREATE TABLE `rooms` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`floor_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'room' NOT NULL,
	`ceiling_height_mm` integer,
	`polygon` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`floor_id`) REFERENCES `floors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `rooms_site_idx` ON `rooms` (`site_id`);--> statement-breakpoint
CREATE INDEX `rooms_floor_idx` ON `rooms` (`floor_id`);--> statement-breakpoint
CREATE TABLE `sites` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`address` text,
	`timezone` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `catalog_items` (
	`id` text PRIMARY KEY NOT NULL,
	`category` text NOT NULL,
	`vendor` text,
	`model` text,
	`name` text NOT NULL,
	`is_generic` integer DEFAULT false NOT NULL,
	`verify_specs` integer DEFAULT false NOT NULL,
	`specs` text DEFAULT '{}' NOT NULL,
	`rating` integer,
	`image` text,
	`pack_id` text,
	`tags` text DEFAULT '[]' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `catalog_category_idx` ON `catalog_items` (`category`);--> statement-breakpoint
CREATE TABLE `catalog_packs` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`version` text,
	`source` text,
	`imported_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `catalog_prices` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`store` text NOT NULL,
	`price_cents` integer NOT NULL,
	`currency` text DEFAULT 'USD' NOT NULL,
	`observed_at` text NOT NULL,
	`url` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `catalog_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `catalog_prices_item_idx` ON `catalog_prices` (`item_id`);--> statement-breakpoint
CREATE TABLE `attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text,
	`owner_type` text NOT NULL,
	`owner_id` text NOT NULL,
	`filename` text NOT NULL,
	`mime` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`path` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `attachments_owner_idx` ON `attachments` (`owner_type`,`owner_id`);--> statement-breakpoint
CREATE TABLE `bom_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`catalog_item_id` text,
	`description` text,
	`qty` integer DEFAULT 1 NOT NULL,
	`est_cost_cents` integer,
	`actual_cost_cents` integer,
	`vendor` text,
	`order_no` text,
	`status` text DEFAULT 'planned' NOT NULL,
	`room_id` text,
	`rack_id` text,
	`device_id` text,
	`receipt_attachment_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`catalog_item_id`) REFERENCES `catalog_items`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `bom_lines_project_idx` ON `bom_lines` (`project_id`);--> statement-breakpoint
CREATE TABLE `build_items` (
	`id` text PRIMARY KEY NOT NULL,
	`build_id` text NOT NULL,
	`catalog_item_id` text NOT NULL,
	`qty` integer DEFAULT 1 NOT NULL,
	`room_id` text,
	`rack_id` text,
	`replaces_device_id` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`build_id`) REFERENCES `builds`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`catalog_item_id`) REFERENCES `catalog_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`rack_id`) REFERENCES `racks`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `build_items_build_idx` ON `build_items` (`build_id`);--> statement-breakpoint
CREATE TABLE `builds` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'design' NOT NULL,
	`share_token` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `builds_site_idx` ON `builds` (`site_id`);--> statement-breakpoint
CREATE TABLE `project_builds` (
	`project_id` text NOT NULL,
	`build_id` text NOT NULL,
	PRIMARY KEY(`project_id`, `build_id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`build_id`) REFERENCES `builds`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `project_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`title` text NOT NULL,
	`status` text DEFAULT 'todo' NOT NULL,
	`assignee_user_id` text,
	`start_date` text,
	`due_date` text,
	`sort` integer DEFAULT 0 NOT NULL,
	`rollback` text,
	`links` text DEFAULT '[]' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `project_tasks_project_idx` ON `project_tasks` (`project_id`);--> statement-breakpoint
CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`goal` text,
	`status` text DEFAULT 'idea' NOT NULL,
	`start_date` text,
	`due_date` text,
	`budget_cents` integer,
	`branch_id` text,
	`tags` text DEFAULT '[]' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `projects_site_idx` ON `projects` (`site_id`);--> statement-breakpoint
CREATE TABLE `task_deps` (
	`task_id` text NOT NULL,
	`depends_on_task_id` text NOT NULL,
	PRIMARY KEY(`task_id`, `depends_on_task_id`),
	FOREIGN KEY (`task_id`) REFERENCES `project_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`depends_on_task_id`) REFERENCES `project_tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `cable_routes` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`segments` text DEFAULT '[]' NOT NULL,
	`slack_mm` integer DEFAULT 0 NOT NULL,
	`conduit_ids` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `conduits` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`floor_id` text,
	`name` text NOT NULL,
	`kind` text DEFAULT 'conduit' NOT NULL,
	`inner_diameter_mm` real,
	`path` text DEFAULT '[]' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`floor_id`) REFERENCES `floors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `devices` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`catalog_item_id` text,
	`vendor` text,
	`model` text,
	`serial` text,
	`hostname` text,
	`os` text,
	`firmware` text,
	`macs` text DEFAULT '[]' NOT NULL,
	`room_id` text,
	`pos_x` real,
	`pos_y` real,
	`rack_id` text,
	`rack_u` integer,
	`rack_units` integer,
	`rack_face` text,
	`power_idle_w` real,
	`power_max_w` real,
	`poe_class` integer,
	`poe_draw_w` real,
	`purchase_date` text,
	`purchase_price_cents` integer,
	`warranty_until` text,
	`eol_date` text,
	`tags` text DEFAULT '[]' NOT NULL,
	`photo` text,
	`credential_ref` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`catalog_item_id`) REFERENCES `catalog_items`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`rack_id`) REFERENCES `racks`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `devices_site_idx` ON `devices` (`site_id`);--> statement-breakpoint
CREATE INDEX `devices_room_idx` ON `devices` (`room_id`);--> statement-breakpoint
CREATE INDEX `devices_rack_idx` ON `devices` (`rack_id`);--> statement-breakpoint
CREATE TABLE `interfaces` (
	`id` text PRIMARY KEY NOT NULL,
	`device_id` text NOT NULL,
	`name` text NOT NULL,
	`speed_mbps` integer,
	`media` text DEFAULT 'rj45' NOT NULL,
	`poe_capable` integer DEFAULT false NOT NULL,
	`poe_standard` text DEFAULT 'none' NOT NULL,
	`mode` text DEFAULT 'access' NOT NULL,
	`native_vlan_id` text,
	`tagged_vlan_ids` text DEFAULT '[]' NOT NULL,
	`mac` text,
	`sort` integer DEFAULT 0 NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `interfaces_device_idx` ON `interfaces` (`device_id`);--> statement-breakpoint
CREATE TABLE `iot_details` (
	`device_id` text PRIMARY KEY NOT NULL,
	`protocol` text NOT NULL,
	`parent_device_id` text,
	`cloud_dependency` text DEFAULT 'none' NOT NULL,
	`local_control` integer DEFAULT true NOT NULL,
	`integration` text,
	`battery_pct` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `links` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`a_interface_id` text NOT NULL,
	`b_interface_id` text NOT NULL,
	`a_face` text,
	`b_face` text,
	`cable_type` text DEFAULT 'cat6' NOT NULL,
	`route_id` text,
	`computed_length_mm` integer,
	`actual_length_mm` integer,
	`label` text,
	`color` text,
	`status` text DEFAULT 'installed' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`a_interface_id`) REFERENCES `interfaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`b_interface_id`) REFERENCES `interfaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`route_id`) REFERENCES `cable_routes`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `links_site_idx` ON `links` (`site_id`);--> statement-breakpoint
CREATE INDEX `links_a_idx` ON `links` (`a_interface_id`);--> statement-breakpoint
CREATE INDEX `links_b_idx` ON `links` (`b_interface_id`);--> statement-breakpoint
CREATE TABLE `service_deps` (
	`service_id` text NOT NULL,
	`depends_on_service_id` text NOT NULL,
	`kind` text DEFAULT 'requires' NOT NULL,
	PRIMARY KEY(`service_id`, `depends_on_service_id`),
	FOREIGN KEY (`service_id`) REFERENCES `services`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`depends_on_service_id`) REFERENCES `services`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `services` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'app' NOT NULL,
	`host_device_id` text,
	`parent_service_id` text,
	`version` text,
	`ports` text DEFAULT '[]' NOT NULL,
	`exposure` text DEFAULT 'lan' NOT NULL,
	`web_url` text,
	`tags` text DEFAULT '[]' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`host_device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `services_site_idx` ON `services` (`site_id`);--> statement-breakpoint
CREATE INDEX `services_host_idx` ON `services` (`host_device_id`);--> statement-breakpoint
CREATE INDEX `services_parent_idx` ON `services` (`parent_service_id`);--> statement-breakpoint
CREATE TABLE `spares` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`catalog_item_id` text,
	`description` text NOT NULL,
	`qty` integer DEFAULT 1 NOT NULL,
	`min_qty` integer DEFAULT 0 NOT NULL,
	`location` text,
	`replaces_device_ids` text DEFAULT '[]' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`catalog_item_id`) REFERENCES `catalog_items`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `access_profiles` (
	`device_id` text PRIMARY KEY NOT NULL,
	`overrides` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `dhcp_ranges` (
	`id` text PRIMARY KEY NOT NULL,
	`subnet_id` text NOT NULL,
	`start` text NOT NULL,
	`end` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`subnet_id`) REFERENCES `subnets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `firewall_policies` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`src_vlan_id` text NOT NULL,
	`dst_vlan_id` text NOT NULL,
	`action` text DEFAULT 'deny' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`src_vlan_id`) REFERENCES `vlans`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`dst_vlan_id`) REFERENCES `vlans`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ip_assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`subnet_id` text,
	`interface_id` text,
	`device_id` text,
	`address` text NOT NULL,
	`kind` text DEFAULT 'static' NOT NULL,
	`dns_name` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`subnet_id`) REFERENCES `subnets`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`interface_id`) REFERENCES `interfaces`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ip_site_idx` ON `ip_assignments` (`site_id`);--> statement-breakpoint
CREATE INDEX `ip_device_idx` ON `ip_assignments` (`device_id`);--> statement-breakpoint
CREATE TABLE `nat_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`kind` text DEFAULT 'port_forward' NOT NULL,
	`external_port` text,
	`protocol` text DEFAULT 'tcp' NOT NULL,
	`target_device_id` text,
	`target_address` text,
	`target_port` text,
	`service_id` text,
	`owner` text,
	`reason` text,
	`review_date` text,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`service_id`) REFERENCES `services`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `policy_exceptions` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`device_id` text,
	`direction` text DEFAULT 'outbound' NOT NULL,
	`target_type` text NOT NULL,
	`target` text NOT NULL,
	`ports` text DEFAULT '[]' NOT NULL,
	`action` text DEFAULT 'allow' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `schedules` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`target_type` text NOT NULL,
	`target_ids` text DEFAULT '[]' NOT NULL,
	`windows` text DEFAULT '[]' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ssid_aps` (
	`ssid_id` text NOT NULL,
	`device_id` text NOT NULL,
	PRIMARY KEY(`ssid_id`, `device_id`),
	FOREIGN KEY (`ssid_id`) REFERENCES `ssids`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ssids` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`bands` text DEFAULT '[]' NOT NULL,
	`security` text DEFAULT 'wpa3' NOT NULL,
	`vlan_id` text,
	`client_isolation` integer DEFAULT false NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`vlan_id`) REFERENCES `vlans`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `subnets` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`vlan_id` text,
	`cidr` text NOT NULL,
	`family` integer DEFAULT 4 NOT NULL,
	`gateway` text,
	`dns` text DEFAULT '[]' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`vlan_id`) REFERENCES `vlans`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `subnets_site_idx` ON `subnets` (`site_id`);--> statement-breakpoint
CREATE TABLE `vlans` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`vid` integer NOT NULL,
	`name` text NOT NULL,
	`purpose` text,
	`color` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `vlans_site_idx` ON `vlans` (`site_id`);--> statement-breakpoint
CREATE TABLE `outlets` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`source_type` text DEFAULT 'wall' NOT NULL,
	`source_id` text,
	`label` text NOT NULL,
	`device_id` text,
	`room_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `outlets_device_idx` ON `outlets` (`device_id`);--> statement-breakpoint
CREATE TABLE `pdus` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`device_id` text,
	`outlet_count` integer DEFAULT 8 NOT NULL,
	`max_amps` real,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ups` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`device_id` text,
	`va` integer,
	`watts` integer,
	`battery_wh` real,
	`runtime_target_min` integer,
	`nut_name` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `certificates` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`common_name` text NOT NULL,
	`sans` text DEFAULT '[]' NOT NULL,
	`issuer` text,
	`not_before` text,
	`not_after` text,
	`fingerprint` text,
	`service_id` text,
	`device_id` text,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`service_id`) REFERENCES `services`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `compliance_controls` (
	`id` text PRIMARY KEY NOT NULL,
	`framework` text NOT NULL,
	`control_key` text NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`evidence_type` text,
	`status` text DEFAULT 'todo' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `firmware_records` (
	`id` text PRIMARY KEY NOT NULL,
	`device_id` text NOT NULL,
	`current` text,
	`latest` text,
	`checked_at` text,
	`source` text DEFAULT 'manual' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `hardening_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`device_id` text NOT NULL,
	`check_key` text NOT NULL,
	`status` text DEFAULT 'todo' NOT NULL,
	`notes` text,
	`checked_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `contacts` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`kind` text DEFAULT 'vendor' NOT NULL,
	`name` text NOT NULL,
	`phone` text,
	`email` text,
	`url` text,
	`account_ref` text,
	`plan` text,
	`renewal_date` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `incidents` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`title` text NOT NULL,
	`started_at` text NOT NULL,
	`ended_at` text,
	`cause` text,
	`fix` text,
	`device_ids` text DEFAULT '[]' NOT NULL,
	`journal_entry_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `journal_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`device_id` text,
	`project_id` text,
	`date` text NOT NULL,
	`body` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `journal_device_idx` ON `journal_entries` (`device_id`);--> statement-breakpoint
CREATE TABLE `maintenance_windows` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`title` text NOT NULL,
	`starts_at` text NOT NULL,
	`ends_at` text NOT NULL,
	`mute_alerts` integer DEFAULT true NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `wiki_pages` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`title` text NOT NULL,
	`slug` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`links` text DEFAULT '[]' NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `agents` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`device_id` text,
	`name` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`version` text,
	`last_seen` text,
	`cert_fingerprint` text,
	`control_enabled` integer DEFAULT false NOT NULL,
	`revoked` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `alerts` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text,
	`severity` text DEFAULT 'warning' NOT NULL,
	`source` text NOT NULL,
	`entity_type` text,
	`entity_id` text,
	`message` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`resolved_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `alerts_status_idx` ON `alerts` (`status`);--> statement-breakpoint
CREATE TABLE `metrics` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`device_id` text,
	`agent_id` text,
	`metric` text NOT NULL,
	`ts` text NOT NULL,
	`value` real NOT NULL,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `metrics_lookup_idx` ON `metrics` (`device_id`,`metric`,`ts`);--> statement-breakpoint
CREATE TABLE `api_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`scopes` text DEFAULT '[]' NOT NULL,
	`last_used_at` text,
	`expires_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `audit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`ts` text NOT NULL,
	`actor_id` text,
	`actor_name` text NOT NULL,
	`site_id` text,
	`branch_id` text DEFAULT 'main' NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`op` text NOT NULL,
	`before` text,
	`after` text,
	`changed_keys` text DEFAULT '[]' NOT NULL,
	`summary` text NOT NULL,
	`tx_id` text
);
--> statement-breakpoint
CREATE INDEX `audit_entity_idx` ON `audit_events` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `audit_ts_idx` ON `audit_events` (`ts`);--> statement-breakpoint
CREATE INDEX `audit_site_idx` ON `audit_events` (`site_id`,`ts`);--> statement-breakpoint
CREATE TABLE `branch_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`op` text NOT NULL,
	`patch` text,
	`ts` text NOT NULL,
	FOREIGN KEY (`branch_id`) REFERENCES `plan_branches`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `branch_changes_idx` ON `branch_changes` (`branch_id`,`entity_type`,`entity_id`);--> statement-breakpoint
CREATE TABLE `extensions` (
	`id` text PRIMARY KEY NOT NULL,
	`version` text NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`manifest` text NOT NULL,
	`settings` text DEFAULT '{}' NOT NULL,
	`granted_permissions` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `plan_branches` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`parent_branch_id` text DEFAULT 'main' NOT NULL,
	`base_event_id` text,
	`status` text DEFAULT 'open' NOT NULL,
	`created_by` text,
	`merged_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `saved_views` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`page` text NOT NULL,
	`name` text NOT NULL,
	`state` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`id` text PRIMARY KEY NOT NULL,
	`scope` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`ts` text NOT NULL,
	`last_event_id` text,
	`data` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`display_name` text,
	`password_hash` text NOT NULL,
	`role` text DEFAULT 'viewer' NOT NULL,
	`disabled` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);--> statement-breakpoint
CREATE TABLE `webhooks` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`events` text DEFAULT '[]' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
