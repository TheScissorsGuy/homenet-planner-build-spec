<!-- Source of truth for the build. Kept current: corrections and direction changes are made here and logged in DECISIONS.md. -->

# HomeNet Planner — Build Spec for Claude Code

A self-hosted app to **design, build, document, secure and run** a home network. It covers parts selection and projects, floor plans and cabling, topology, IP/VLAN planning, racks, IoT, security, monitoring, docs, integrations, a device agent and an extension system.

---

## 0. How to work
- **Plan first.** Use plan mode to propose the architecture, data model and folder layout, then wait for my approval.
- **Build in the phases in §17.** Finish and verify each phase (it builds, the tests pass, and I can click through it) before starting the next. Don't build ahead. Do design the data model and extension registries so later phases plug in without rewrites.
- If something is ambiguous, ask me **one** focused question. Otherwise, make a reasonable assumption and log it in `DECISIONS.md`.
- Keep the code clean, typed and production-ready. Explain what each major module does and why.
- Commit after each working milestone with a clear message.
- Treat this spec as the source of truth. If you change direction, update the spec and `DECISIONS.md`.

## 1. Hard constraints
- **Local-first and privacy-first:** no cloud services, telemetry or CDNs, and no runtime calls to external services **unless a feature is explicitly opt-in and off by default** (e.g. firmware version checks, price lookups). Bundle all assets and fonts. The app has to work on a LAN with no internet access.
- **Self-hosted:** a single `docker compose up` brings up the whole thing. Data and uploads live in a mounted volume.
- **Auth:** single-user by default, with optional local accounts (argon2-hashed) and roles: Owner, Editor, Viewer. Login can be turned off with an env var for setups behind a reverse proxy.
- **Never store secrets:** device credentials aren't stored. Allow only a "credential reference" text field (e.g. "Vaultwarden: Switch-Core").
- **Units:** an imperial/metric toggle, used everywhere (cable lengths, rack depth, floor plans).

## 2. Stack (propose changes in plan mode with reasons)
- **Frontend:** Vite + React + TypeScript, Tailwind, and a lightweight component library. Dark mode is the default.
- **Diagrams:** React Flow (@xyflow/react) + ELK.js for the topology maps. Use Konva (or a comparable canvas library) for the floor planner and rack builder. Use Three.js (react-three-fiber) only for the optional 3D house view.
- **Charts:** Apache ECharts
- **Backend:** Node + Fastify + TypeScript, with a REST API documented by OpenAPI, plus WebSocket for live status
- **Storage:** SQLite through Drizzle ORM, with migrations. Uploads (floor plans, photos, receipts) go on disk in the data volume.
- **Validation:** Zod schemas shared between the client and server
- **Agent:** Go, as a single static binary for Windows and Linux on amd64 and arm64
- **Tests:** Vitest for unit tests (IP math, compatibility engine, cable math, lint rules) and Playwright for smoke tests
- **Repo:** a monorepo with `app/`, `server/`, `shared/`, `agent/`, `sdk/`, `extensions/` and `catalog/`

---

## 3. App structure: consolidated navigation
Everything lives in **8 workspaces plus Settings** and a few global tools, so you never hunt for a feature.

```
🏠 Overview      Health, status, alerts, quick actions
🛠️ Build          Part Picker · Projects · Floor Planner · Rack Builder · Catalog · Deals
🌐 Network       Map · IP Plan · VLANs & Policy · Wi-Fi · Core Services
📦 Inventory     Devices · New devices · Services · Cabling · Power & UPS · Spares · Lifecycle
🛡️ Security      Exposure · Access Paths · Hardening · Certificates & Firmware · Advisories · Cameras · Compliance
📡 Operations    Live Monitor · WAN/ISP · Config Backups · Incidents & Maintenance · Power-Loss Playbook · Backups
📚 Docs          Wiki/Runbooks · Journal · Network Bible · Handover pack · Labels & Cards · Contacts · Subscriptions · Insurance report · Standards
🔌 Connect       Integrations · Import/Export · Agents · Extensions · API & Webhooks · AI Assistant
⚙️ Settings      Sites · Users & Sharing · Audit Log · App Backup · Display/Kiosk
```
**Global, on every page:** the Ctrl+K search/command palette, a plan branch switcher (§10.2), a timeline scrubber (§10.3), an alerts bell, a site switcher, and a "Closet mode" toggle.

### The lifecycle that ties it all together
```
Catalog item → added to a Build → Project BOM (planned → ordered → received)
  → Installed = becomes an Inventory Device (pre-filled from catalog specs, placed on floor plan/rack)
  → Monitored by an Agent/integration → Maintained (journal, backups, firmware)
  → Retired (history kept)
```
Each stage feeds the next automatically. Nothing gets typed twice.

---

## 4. Core data model (expand as needed)
- **Site** → **Floor** → **Room/Area**, plus **Rack** locations
- **CatalogItem:** category, vendor, model, specs (a typed JSON schema per category), prices (store, price, date, URL), notes, your own rating, image, and whether it's a generic or exact model
- **Build:** a named set of catalog items with quantities, room/rack assignments and notes. It's either a full design or an "upgrade from current".
- **Project:** goal, status, budget, linked builds, BOM lines, tasks, timeline, plan branch, journal entries and attachments
- **BOMLine:** catalog item, quantity, estimated and actual cost, vendor, order #, status (planned / ordered / shipped / received / installed / returned) and receipt attachment
- **Device:** name, type, catalog item link, vendor/model/serial, MACs, hostname, OS/firmware, location (room + x/y on the floor plan), rack position, power (idle/max W), PoE class/draw, purchase date/price, warranty/EOL dates, tags, status (planned / active / spare / retired), photo, credential reference, notes
- **Interface/Port:** name, speed, media (RJ45/SFP/SFP+/SFP28/Wi-Fi), PoE capability and standard, mode (access/trunk), native and tagged VLANs, MAC, IPs, linked port
- **Link/Cable:** endpoints (port / patch panel port / keystone / wall plate), cable type (Cat5e/6/6a/fiber OM3/OM4/OS2/DAC/coax), routed path, computed and actual length, label, color, conduit, status
- **CableRoute:** a floor-plan path with segments, vertical drops, slack and conduit membership
- **VLAN**, **Subnet** (v4/v6, gateway, DNS, DHCP ranges), **IPAssignment** (static / reservation / dynamic, DNS name)
- **SSID:** bands, security, VLAN, isolation, and the APs that broadcast it
- **Service:** host device, kind (OS/VM/container/app/service), version, listening ports/protocols, exposure (local / LAN / VLAN-wide / internet), web UI URL, dependencies on other services, nested host (e.g. a container inside a VM inside a Proxmox node)
- **AccessProfile:** derived from the VLAN policy, with overrides for internet access, outbound destinations, inbound sources, remote access and schedules
- **IoTDetails:** protocol (Wi-Fi/Zigbee/Z-Wave/Thread/Matter/BLE/433MHz), parent hub/coordinator/border router, cloud dependency (none/optional/required), local control, integration, battery level
- **Rack**, **RackItem**, **UPS**, **PDU**, **Outlet** (and which device plugs into which outlet)
- **FirewallPolicy:** the VLAN × VLAN matrix and per-device exceptions; **PortForward/NAT rule**
- **Certificate**, **FirmwareRecord**, **HardeningCheck**, **ComplianceControl**
- **WikiPage**, **JournalEntry**, **Incident**, **MaintenanceWindow**, **Contact/Vendor**
- **Agent**, **Metric**, **Alert**, **AuditEvent**, **Extension**, **ApiToken**, **Webhook**
- **PlanBranch:** a named branch with a parent, a change set, and merge status

---

## 5. 🏠 Overview
- A **health score** for the whole network, with a breakdown (security, capacity, backups, lint issues, uptime)
- Live status tiles: WAN up/down, latency, devices online/offline, active alerts
- Summary charts: devices by type, VLAN and IoT protocol; cloud dependency mix; subnet utilization; PoE budget per switch; power draw and **monthly energy cost**; rack fill
- **Capacity forecast:** free switch ports, IP headroom per subnet, rack U left, PoE headroom, with "you'll run out of X after N more devices"
- Open projects with budget progress, upcoming warranty/EOL/certificate expiries, low IoT batteries, overdue backups
- Quick actions: add a device, start a project, run a scan, open the floor planner

---

## 6. 🛠️ Build: design and buy (the part picker, done better)

### 6.1 Catalog
- A local, user-editable component catalog in categories: Modem/ONT, Router/Firewall, Switch, Access Point, Server/NAS, SBC (Pi etc.), Mini PC, Storage/Drives, NIC, SFP/Transceiver, DAC/AOC, Cable (bulk/patch), Keystone/Wall plate/Patch panel, Conduit/Raceway, Rack, Rack accessories (shelves, blanks, cable managers, rails), UPS, PDU, IoT hubs/coordinators/border routers, Smart devices, Cameras/NVR, Tools/Consumables
- **Typed specs per category** (e.g. a switch has port counts by speed/media, PoE standard and budget, layer 2/3, fanless, U height, depth, power). Specs drive the compatibility checks.
- Ships with a **seed catalog** of common generic items, plus a handful of popular homelab models marked "verify specs"
- **Catalog packs:** import and export as JSON so catalogs can be shared or versioned in git
- Manual price entries with **price history per item**. An **optional, opt-in price lookup extension** (off by default) can fetch prices from URLs you add.
- Compare items side by side, spec by spec

### 6.1a Guided First Plan
- A short questionnaire (floors and area, walls, internet connection and speed, people, wired devices, smart home, cameras and doorbell, self-hosting, guest Wi-Fi, UPS, quality tier, budget) that produces a starter network: which VLANs to make (from the §7.3 template, each with a reason, a /24, gateway and DHCP pool), how many access points per floor and, where the floor has rooms drawn, which rooms they go in, a parts list from the generic catalog with typical prices, and how it compares with the budget, with what to leave out first. "Create this plan" adds the missing VLANs, subnets, pools and starter policy, and puts the parts in a Part Picker build. Answers are kept per site *(added after Phase 17; see DECISIONS.md)*

### 6.2 Part Picker / Build editor
- A PCPartPicker-style build list: category slots, add items with quantities, assign each to a room or rack, and add notes
- **Live totals:** cost (estimated and actual), power (idle/max), PoE draw vs budget, port counts used vs available by speed/media, rack U, weight, heat (BTU/hr), monthly energy cost (from your $/kWh), cable totals from the floor planner
- A **compatibility engine** with errors, warnings and notes, each explained in plain English and linked to the fix. Rules include:
  - PoE: total budget, per-port class, and standard mismatches (af/at/bt, passive 24V)
  - Not enough ports of the right speed/media; uplink speed bottlenecks
  - SFP/SFP+ form factor and speed mismatches; fiber type (MM/SM) and connector mismatches; DAC length limits
  - Copper category vs speed and distance (e.g. 10GBASE-T over Cat6 beyond about 55 m → Cat6a)
  - Rack fit: width, depth (front and rear clearance), U height, rails, weight limit
  - UPS: VA/W capacity, runtime target, outlet count
  - IoT: Zigbee/Z-Wave devices without a coordinator, Thread/Matter devices without a border router, cloud-required devices planned for a no-internet VLAN
  - Wi-Fi: AP standard vs backhaul port speed, and PoE needs of the AP
  - NAS drive bay count, drive form factor, and the number of power outlets
- A **sizing assistant**: given the devices you plan to connect, it recommends the switch port count, PoE ports and wattage, UPS VA and AP count
- **Upgrade mode:** start from your current inventory and add or replace parts. It shows a diff and checks compatibility against what you already own.
- Clone and compare builds side by side, export them (Markdown/CSV/PDF), and share them through a read-only link
- Send a build to a project as its BOM in one click

*(Phase 4 ships all of 6.1 and 6.2 except: the price lookup extension (Phase 13, opt-in), ~~actual cost and "send to project as BOM"~~ (done in Phase 5), cable totals from the floor planner (Phase 6 computes them in the planner's materials take-off, which pushes to a project BOM; builds still use cable lengths entered per line), ~~real PDF export~~ (done in Phase 11: Part Picker → Print to PDF) and read-only share links (Phase 17). See DECISIONS.md.)*

### 6.3 Projects
Each project is a full page:
- **Header:** goal, status (Idea → Planning → Ordered → In progress → Done), dates, tags, linked plan branch
- **BOM tab:** lines from builds or added by hand. Each line tracks its purchase status (planned / ordered / shipped / received / installed / returned), vendor, order #, estimated vs actual cost and receipt attachments.
- **Budget tab:** budget vs estimate vs actual, spend by category and vendor (charts), and the remaining budget
- **Tasks tab:** a checklist or Kanban with dependencies, assignees (for multi-user), due dates, and links to devices, rooms and cables. The **migration planner** (§10.2) can generate ordered tasks with rollback notes.
- **Timeline tab:** a simple Gantt view of tasks and deliveries
- **Floor plan / Rack tabs:** embedded views filtered to what this project touches
- **Notes & journal tab:** markdown with photos and attachments
- **Install flow:** marking BOM items "installed" turns them into Inventory devices, pre-filled from catalog specs and placed at their assigned room/rack position. Any leftovers go to Spares.
- **Merge:** finishing a project offers to merge its plan branch into the main plan
- A project index with a status board, total spend per year, and a filter by status or tag

*(Phase 5 ships all of 6.3 except: merging the plan branch (Phase 10, plan branches; projects work on `main` until then), the embedded floor plan and rack views (a project-filtered floor plan comes with plan branches in Phase 10 and the rack view in Phase 7; the tab lists the rooms, racks and devices the project touches and links to the Floor Planner, where BOM lines can be dropped on the plan), the migration planner's generated tasks (Phase 10), and the Spares page (Phase 7; spares rows are already created by the install flow). See DECISIONS.md.)*

### 6.4 Floor Planner (layout and cabling)
- **Draw the house:** walls (with a material for each, which drives the Wi-Fi simulation), doors, windows, rooms with names and ceiling heights. You can also trace over an uploaded image or PDF. Calibrate scale by marking one known distance.
- **Multiple floors**, aligned vertically, with **risers/chases** marked for vertical runs between floors
- **Place everything:** devices, APs, cameras, network closet, rack, wall plates/keystones, power outlets, smart devices. Drag from the inventory or from a project BOM.
- **Cable routing tool:** draw runs that snap to walls, ceiling paths, raceways and conduits. Vertical drops are added automatically from ceiling heights and jack heights. Each run's length is calculated as path + drops + service-loop slack + termination allowance, then rounded up. Runs show both computed and measured ("actual") length.
- **Conduit/raceway paths** with fill-capacity checks
- **Auto cable schedule:** run ID, from/to, type, computed length, label and color
- **Materials take-off:** total bulk cable by type, the number of boxes/spools to buy (e.g. 1000 ft boxes, with leftover shown), plus keystones, wall plates, patch panel ports, patch cords by length, RJ45/fiber connectors, velcro, and conduit. **Push it to a project BOM** with one click.
- Cable distance limit warnings (100 m copper, fiber budgets) and checks for runs alongside power lines
- **Wi-Fi heatmap simulation:** per AP, using a simple path-loss model with wall attenuation by material, per band. It shows coverage, weak spots and suggested AP moves, plus channel overlap warnings between nearby APs.
- **Wi-Fi survey:** real signal readings taken around the house, imported from a phone app's CSV (such as WiFiman) or typed in per room, are shown on the floor plan next to the predicted heatmap with the prediction at each spot. A fit from the readings adjusts the wall loss per material (and a small per-band offset); it is applied to later predictions only when the owner or an editor chooses, and can be reset.
- **Layers** you can toggle: network, power, Wi-Fi heatmap, IoT mesh, cameras, cabling, labels
- **3D stacked-floor view** (optional) showing devices and cable risers
- Export as PNG/SVG/PDF with print presets (§10.6)

*(Phases 6 and 8 ship all of 6.4; real PDF export with print presets arrived in Phase 11. Phase 8 added the Wi-Fi heatmap (an estimate: free-space loss with exponent 2.2, wall and slab loss by material and band, computed in the browser), room coverage, suggested AP moves, channel overlap warnings, and the 3D view, built on plain three.js rather than react-three-fiber. See DECISIONS.md.)*

### 6.5 Rack Builder
- Visual front and rear elevations, with each U numbered and depth shown
- Drag from inventory, a build or the catalog. Blanks, shelves, cable managers, patch panels, PDUs and UPSs are first-class items.
- Collision, depth and weight checks, plus running totals for U, weight, power and BTU/hr
- A **patch panel mapper** linking each panel port to a wall jack (from the floor planner) and a switch port
- Export as PNG/SVG/PDF

*(Phase 7 ships all of 6.5. Accessories (blanks, shelves, cable managers, brushes, vents, fans) are rack items; patch panels, PDUs and UPSs are devices so they keep ports and outlets. Weight over the rack's rating is a lint warning rather than a refusal. Real PDF export with print presets arrived in Phase 11. See DECISIONS.md.)*

---

## 7. 🌐 Network: how it's wired and addressed

### 7.1 Map (all topology views)
- **Top-down network map (the primary view):** Internet → modem/ONT → router/firewall → each VLAN/subnet as a labeled, color-coded container → switches/APs → devices. Edges show physical links (port, speed) and logical paths (trunks, inter-VLAN routing allowed by policy). Each container shows its VLAN ID, CIDR, gateway, DHCP range and device count. Containers collapse and expand, and an "expand all" mode prints at large-format size.
- **Physical**, **Logical L2/L3** and **IoT mesh** (Zigbee/Thread/Z-Wave) views
- **Overlays:** live status (green/red), link utilization coloring, **traceroute path** between two devices, **LAN throughput results** (from agent iperf3 tests), and **blast radius** (§8.2) *(Phase 3 ships Issues and a planned cable-path overlay; Phase 14 adds live status, utilization, traceroute and throughput from agents; blast radius comes with power data; see DECISIONS.md)*
- Auto-layout with ELK, manual positions that are saved, filters (VLAN/type/location/tag), click-through to devices, export to SVG/PNG/draw.io/Mermaid
- **Network Sheet:** the whole network on one printable page. A card per VLAN (CIDR, gateway, DHCP range, internet access, its Wi-Fi) listing each device with its address, model and the services it runs, plus panels for the internet connection, core services (gateway, DNS, DHCP, NTP, reverse proxy), Wi-Fi networks and remote access (VPN, open ports). No passwords. Export to SVG/PNG, or PDF through the print presets *(added after Phase 17; see DECISIONS.md)*

### 7.2 IP Plan (IPAM)
- A subnet calculator (v4/v6), a supernet carving planner (block/treemap view), per-subnet address grids, "next free IP", reservations
- Conflict detection: duplicates, IPs outside their subnet, overlapping subnets, DHCP ranges that overlap statics
- An **IPv6 readiness checklist** per VLAN and device

### 7.3 VLANs & Policy
- VLAN list with consistent colors, plus a starter template: Management, Trusted, Servers, IoT, IoT-NoInternet, Cameras, Guest, DMZ
- **Firewall policy matrix** (VLAN × VLAN: allow / deny / limited, with notes) and per-device exceptions
- **Access profiles:** each device's effective inbound and outbound access
- **Port forward / NAT planner**, linked to services and to the Exposure page *(built with Exposure in Phase 9; see DECISIONS.md)*
- **Parental/time schedules:** internet access windows per device or group
- **Switch port configuration:** a faceplate graphic per switch, colored by VLAN, showing trunk/access, PoE and link state. Includes trunk consistency checks along each path.

### 7.4 Wi-Fi
- SSIDs → VLANs, bands, security, APs, channels/width/power
- **Guest Wi-Fi QR card** generator (also under Docs → Labels & Cards)
- The heatmap and channel overlap views live in the Floor Planner; this page links to them

*(Phase 8 ships all of 7.4, plus a channel planner and Wi-Fi settings (regulatory domain, DFS, coverage target, client height). Phase 11 added the card to Docs → Labels & Cards as a server-made PDF on card stock. The card's passphrase is typed at print time and never stored (§1). See DECISIONS.md.)*

### 7.5 Core Services
- **DNS/NTP/DHCP dependency map:** which devices and services rely on your Pi-hole, DHCP server, NTP source, reverse proxy and so on, showing what silently breaks if one goes down
- **Hostname conventions:** define naming patterns per type or location. The app suggests names for new devices and flags non-conforming ones.
- Config generators (dnsmasq, Pi-hole, hosts file, MikroTik, OpenWrt, OPNsense/pfSense) live under Connect → Import/Export
- *(Phase 12 ships all of 7.5. Services are marked with the roles they provide (DNS, DHCP, NTP, reverse proxy, VPN, sign-in); subnets gained NTP servers, a DHCP server and a DNS domain, and sites a DNS domain. A gateway address no device holds is taken to be the first router or firewall, and DHCP falls back to the gateway; both are shown as "assumed". Four lint rules cover unknown or blocked DNS, providers on dynamic addresses and DHCP ranges nobody serves. Naming checks shipped in Phase 11; Phase 12 adds the pattern for new names and "Suggest a name" in the device wizard. See DECISIONS.md.)*

### 7.6 VPN (WireGuard)
- **Remote access as part of the plan:** tunnels (server device, endpoint, listen port, tunnel subnet, DNS for peers) and peers (phones, laptops, travel routers, another house), each with the VLANs it should reach and split or full tunnel
- **Checked against the plan:** the tunnel's VLAN in the policy matrix is compared with each peer's planned reach ("this peer can reach the IoT VLAN, is that intended?"), plus address clashes (tunnel vs LAN, another house's LAN vs ours), DNS the peer can't reach, full tunnels without internet and a missing UDP port forward
- **Configs:** wg-quick files for the server and each peer, with placeholders where private keys go (§1: keys are never stored; a credential reference says where each is kept)
- *(Added after Phase 17. See DECISIONS.md.)*

### 7.7 Bandwidth
- **Busy-time load** on the internet connection (against the ISP plan's down/up speeds), on every cable between active ports (against the slower port's speed) and on each access point's shared airtime, with the bottlenecks called out (70% warns, 100% is over)
- **Demand from the plan:** a busy-evening profile per device type (peak down/up and share of the evening busy, editable), camera streams to their recorder from the camera planner, and the household's Wi-Fi devices that aren't in the inventory (counts of phones, laptops, tablets, TVs)
- *(Added after Phase 17. See DECISIONS.md.)*

### 7.8 Backup internet
- **Internet connections** per site: main and backup (fiber, cable, DSL, fixed wireless, satellite, 5G, 4G), with speeds, data allowance, monthly use, cost, the modem/ONT/router each comes in on, the ISP contact, and whether the router switches over by itself or someone has to
- **Three outages:** the ISP goes down, the power goes out, both. For each: online, slower, needs someone to switch, or offline; how much of a busy evening the connection covers, how long it lasts on battery (the weakest UPS on the modem → router → switches → APs path), how long a backup's allowance lasts, and what stops working (cloud-only devices, important devices without a UPS)
- **DNS counts:** a DNS server without a UPS makes a power cut look like no internet. Recommendations follow from the findings, and the power-cut outlook shows on the Power-Loss Playbook
- With no connection on record, the main one is read from the ISP contact and the modem/ONT
- *(Added after Phase 17. See DECISIONS.md.)*

---

## 8. 📦 Inventory: what you own

### 8.1 Devices
- A table with filters, saved views and bulk edit; an add-device wizard; move and decommission flows that show what each change affects; clone; templates
- The device page has tabs: Overview · Ports · IPs · Connections · Services · Access · Power · IoT · Security · Monitoring · Backups · Wiki · Journal · History
- **Per-device wiki/runbook** and a **maintenance journal** (dated entries)
- **Pi-hole/AdGuard query stats** and **Home Assistant battery level** shown here when those integrations are connected
- **New-device checklist:** a device approved from discovery or created by an integration (such as a new Home Assistant device) gets a short checklist: which VLAN, a fixed address or not, cloud or local, default password changed (and where the login is kept, never the password), firmware up to date. Suggestions come from the device type. Each answer becomes a plan change that is previewed and applied only when ticked, each one audited, like integration proposals. Any device can be put through it from its action menu.

### 8.2 Services
- Everything that runs anywhere: OS, VMs, containers, apps. Nested host trees (Proxmox → VM → Docker → container), exposure level, web UI links, dependencies.
- **Blast-radius simulator:** pick any device or service and see everything downstream that would fail (network paths, DNS/DHCP, power via UPS/PDU, service dependencies, automations). It's also available as a map overlay.

### 8.3 Cabling
- A cable table synced with the Floor Planner (one source of truth), a patch panel view, label printing, and checks for cables connected at only one end or unlabeled

### 8.4 Power & UPS
- Outlet mapping, UPS load and runtime (an estimate, or live readings from NUT), alerts for critical devices not on a UPS
- **Energy cost:** per device, rack, VLAN and project, from a $/kWh setting (optionally time-of-use)

### 8.5 Spares
- Spare SFPs, cables, PSUs, Pis and drives, with quantities and locations, linked to the devices they'd replace. "Low spares" warnings.

### 8.6 Lifecycle
- Purchase date and age, warranty expiry, vendor EOL date, planned replacement, and reminders. Any of these can be added to a project as a "replacement" BOM.

*(Phase 7 ships 8.3–8.6 except live UPS readings from NUT, which arrive with the agent (Phase 14); runtime is estimated from the battery's Wh and the load on battery-backed outlets. Reminders are lint findings on Overview → Issues and the Lifecycle page; notifications come with alerts in Phase 9. See DECISIONS.md.)*

---

## 9. 🛡️ Security
- **Exposure audit:** everything reachable from the internet (port forwards, tunnels, UPnP, DMZ, public services), each with an owner, a reason and a review date
- **Access paths ("who can reach X?"):** pick a target device/service/port and see every device and VLAN that can reach it, with the path and the policy rule that allows it
- **Hardening checklists** per device type (default password changed, UPnP off, admin UI not exposed to IoT, SSH keys only, auto-updates, etc.), tracked per device
- **Security score** per device and per VLAN, with the reasons behind it, rolling up to the Overview health score
- **MAC allowlist mode:** any MAC seen by agents or integrations that isn't in the inventory raises an alert
- **Certificates:** an internal TLS certificate tracker (manual entry, or agent/integration discovery), with expiry warnings
- **Firmware/versions:** current vs latest for each device. Latest versions can be entered by hand; optional opt-in checks are off by default.
- **Advisories:** known vulnerabilities matched to devices. Advisories come from an imported CISA Known Exploited Vulnerabilities (KEV) JSON file or a vendor CSV (vendor, product, affected and fixed versions), or from a daily KEV download from cisa.gov that is off until the owner turns it on. A device matches on vendor, then product against its model or OS, then installed firmware against the affected range: *affected* (in range or below the fix) or *check* (product matches, version unknown); devices past the fix aren't listed. Each match can be dismissed per device (patched, not affected, risk accepted) with a note. One alert per in-use device that is affected, or may be hit by an exploited advisory naming its product. *(Added after Phase 17. See DECISIONS.md.)*
- **Cameras:** each camera's aim (heading, field of view, range) on the floor plan, drawn as a view cone stopped by walls and seen through doors and windows, with blind spots per room on a Floor Planner layer; storage and bandwidth per recorder (NVR, NAS or server) from resolution, codec, frame rate, continuous or motion recording, and days kept; and checks that each camera is on the Cameras VLAN, can't reach the internet, is cabled to a PoE port and has a recorder
- **Compliance:** a CIS-style home baseline checklist. Controls map to evidence in the app (policy matrix, backups, hardening checks), and it can export a report. Lets you add your own frameworks/controls.

*(Phase 9 ships all of §9. MACs come from a pasted DHCP lease or ARP table until agents (Phase 14) and integrations (Phase 16) post them; certificates are entered by hand or from a pasted public PEM. Firmware "latest" is entered by hand and there are no online checks. Backup evidence arrives with Config Backups (Phase 15). Alerts from lint reminders and unknown MACs show in the top bar. See DECISIONS.md.)*

---

## 10. Cross-cutting features

### 10.1 Linting / validation engine
A modular rules engine that runs on save. Results appear on the Overview, inline next to the problem, and in the build compatibility panel. It includes every check mentioned in this spec (IP conflicts, VLAN/trunk consistency, PoE, rack, IoT placement, cloud-dependency vs VLAN, orphaned objects, missing UPS, duplicate MAC/hostname, naming conventions, cable limits, expiring certificates). Extensions can add rules. *(Phase 2 ships the network, inventory, PoE, rack, IoT, power, cable and policy rules; naming conventions arrived with Standards in Phase 11 (and Core Services' DNS/DHCP rules in Phase 12), certificate expiry with Security in Phase 9, and the build compatibility panel with the Part Picker in Phase 4, which runs its own compatibility rule registry over a build rather than the plan.)*

### 10.2 Plan branches & migration planner
- Git-style branches of the whole plan: create, edit, **diff** against main (devices, IPs, VLANs, links, rules) and **merge** (resolving conflicts if needed). Projects can own a branch.
- The **migration planner** turns a diff into an ordered checklist (respecting dependencies, e.g. create the VLAN → tag the trunks → move the device → update DHCP) with rollback steps, and can push it to a project's tasks
- *(Phase 10: a branch is a full copy of the plan's database rather than an overlay of changes; see DECISIONS.md. Diff and merge are row by row and three-way, with each conflict resolved as "keep main" or "take branch". Settings and other app-wide data aren't branched.)*

### 10.3 Timeline & audit log
- A **full audit log** of every edit: who, what, and before/after values
- A **timeline scrubber** that shows the network (maps, inventory, IP plan) as it was on any past date, built from the audit log and snapshots
- *(Phase 10: the timeline is rebuilt from the audit log alone by undoing the changes after the chosen moment; no snapshots are stored. The past is read-only and shows main.)*

### 10.4 Templates
- Save and reuse your own templates for devices, VLAN sets, racks, builds and projects
- *(Phase 10: templates keep the shape and leave out instance details such as names, serials, MACs, places and purchase state.)*

### 10.5 Closet / mobile mode
- Big touch targets, a QR scanner (camera) to jump to a device, quick status and edits, and port lookup. For use on a tablet or phone at the rack.
- **Works on a phone without a connection:** the app installs to a phone's home screen and keeps a copy of the device (ports, IPs, connections), rack and patch-panel pages on the phone, so they stay readable in a basement with no signal or when the network being fixed is the one that's down. The copy is read-only, of main only, kept per browser (on by default once installed), and deleted on logout. Settings › Offline & Install turns it on, updates it, and offers the install button.
- **Home Assistant add-on:** installs from Home Assistant's add-on store, opens in its sidebar through ingress with the Home Assistant user signed in (a HomeNet user per HA user, role set by an option), keeps its data in the add-on's folder and in Home Assistant backups, and keeps its own port for agents, kiosks, share links and the phone app. A workflow publishes the image the add-on installs (amd64 only); a local add-on can be built from a checkout instead.
- **Portable app:** a Windows x64 zip (and a Linux x64 tar.gz) with Node.js inside: unzip, double-click `HomeNet.cmd`, and the browser opens HomeNet. Data in the user's app-data folder (or a `data` folder next to the launcher), settings in `homenet.env`, the next free port if 8080 is taken, and a second start opens the running copy. Built by `pnpm portable` and checked on Windows by a workflow that attaches the zips to each release.
- **Desktop app:** a Windows installer (per user, no admin) for HomeNet in its own window with a tray icon. Closing the window keeps HomeNet running for other devices; the tray opens it, copies the network address, opens the data folder, starts it with Windows and quits (stopping the server cleanly). It runs the portable app's server and shares its data and settings; one copy runs at a time. The window only talks to the HomeNet server: other links open in the browser, other requests are refused. A start-up failure shows the reason, the log and Try again. Built and tested on Windows by the same workflow and attached to each release.
- *(Phase 17: Inventory › Closet. The scanner uses the browser's `BarcodeDetector` and reads the asset labels Docs prints (device page URLs or ids); where the browser lacks it, the big search box does the same job. Quick edits are status and notes. See DECISIONS.md.)*

### 10.6 Print presets
- Letter/A4, A3, poster and a "tape-to-the-rack" size, with title blocks, legend, date and revision. Applies to every diagram, rack view, floor plan and report.
- *(Phase 11: PDFs are made on the server with pdfkit. The browser posts what it drew (map, floor plan, rack) as SVG, or a report as a table; Tabloid was added; the revision defaults to the plan's change count ("r482"); the legend comes from Standards. The browser's large-format print stays for plotter sizes (A0–ARCH E). See DECISIONS.md.)*

---

## 11. 📡 Operations
- **Live Monitor:** agent and integration status, metrics charts per device, alerts, and the live map overlays
- **WAN/ISP monitor:** uptime, latency, packet loss, scheduled speed tests (local tooling or an agent), and an outage log with durations
- **LAN throughput tests:** scheduled iperf3 runs between agents, with results over time and on the map
- **Config backups (Oxidized-style):** pull configs from switches, routers and firewalls on a schedule over SSH/API, store them versioned, show diffs, and alert on unexpected changes
- **Incidents:** log outages with the cause, fix, duration and devices affected; link them to journal entries
- **Maintenance windows:** schedule planned work and mute alerts during it
- **Power-loss playbook:** a shutdown order when the UPS gets low (via NUT/agents) and a boot order with dependencies when power returns (modem → firewall → switches → DNS/DHCP → NAS → hypervisors → services). It can run automatically through agent actions if you enable that.
- **Backup coverage (3-2-1):** which devices and services are backed up, where, when last, and how many copies/off-site. Flags any gaps.

*(Phase 14 ships Live Monitor, WAN/ISP and LAN throughput: iperf3 and traceroute run on request between agents and show on the map; speed tests run on request or every N minutes from an agent, downloading a URL you choose. Throughput "over time" is the test history, not a schedule. See DECISIONS.md, Phase 14.)*

*(Phase 15 ships config backups, incidents, maintenance windows, the power-loss playbook and backup coverage. Configs are pulled by an agent on the LAN (SSH, HTTPS or a file on its host) with credentials kept in that host's local credentials file, so the server never holds a device secret. Secrets are masked before storage, and versions are kept per distinct config (200 at most) with line diffs. A change inside a maintenance window covering the device is marked planned; any other change raises an alert. Maintenance windows cover the whole site or chosen devices. Incidents are linked to devices and optionally to a journal entry. The playbook runs as a checklist or automatically through agent actions; automatic runs on UPS thresholds are off by default. Backup coverage counts the live data as one copy, and the config backups on this server as one copy on another medium. See DECISIONS.md, Phase 15.)*

---

## 12. 📚 Docs
- **Wiki/Runbooks:** markdown pages linked to devices, services and projects, with full-text search and templates (e.g. "How to restore the NAS")
- **Journal:** a global view of all maintenance journal entries
- **Network Bible PDF:** a generated, plain-English emergency guide for family or a house-sitter covering how to reboot things in order, ISP contacts, what each box does, Wi-Fi details (guest only, if you choose), and who to call. It regenerates whenever the plan changes.
- **Handover pack ("If I'm not around"):** one printable PDF for a non-technical reader: what to do when the internet stops, the restart order with what each box's lights look like when it's ready, floor-plan snippets showing where the equipment is, what the lights mean, ISP and support contacts, and where the passwords are kept (a place, never a password). Built from the plan on every download; the owner adds a short note, the password locations and other notes, and per-device light meanings live on the device.
- **Labels & Cards:** QR asset labels (each links to its device page), cable labels, patch panel labels and guest Wi-Fi QR cards, on printable sheets for common label sizes
- **Contacts & Vendors:** ISP and vendor support info, account/contract references (no passwords), plan speeds, renewal dates with reminders
- **Subscriptions & renewals:** everything paid for regularly (streaming, cloud storage, camera and smart-home plans, domains, phone plans) with cost and cycle, next renewal, how it's paid (a name, never a card number) and where to cancel; the monthly and yearly total (internet connections counted from Backup Internet), the next 30 days' charges, spend by category, reminders as alerts (a free trial about to charge, a quarterly or yearly renewal, something that lapses unless renewed) and checks (a plan for a retired device, two plans of the same kind, a missing cost or date). *(Added after Phase 17. See DECISIONS.md.)*
- **Deals:** price watches on catalog parts at a shop (with a target price): the price history from the catalog, today's price against the usual, the lowest seen and the 90-day high, and an alert when it reaches the target. Optional price checks fetch only the watched shop pages and read the price the shop publishes as schema.org product data; they are off by default, only the Owner can turn them on, and pages on the LAN are refused. Bill check compares offers the household has seen (a phone plan, the ISP's loyalty price) with what it pays now, from Subscriptions and the internet connections: the saving a month and in the first year after any upfront cost, with notes for a short promo, a slower plan or an expired offer. *(Added after Phase 17. See DECISIONS.md.)*
- **Family problem reports:** "Something not working?" on the family page: pick what's wrong (no internet, slow, Wi-Fi, one device, something else), optionally where and who. It opens an incident (or joins the open one for the same problem from the last 2 hours) with the reporter's device and what the status page showed, a first-look note as the cause, and one alert for the bell and notifiers, resolved when the incident is closed. Only while the family page is on; rate-limited; switchable. *(Added after Phase 17. See DECISIONS.md.)*
- **Insurance report:** the network's contents for the home insurer: each active or spare device (patch panels, wall plates and keystones count as the building) with its make and model, serial number, room, purchase date, price paid and replacement cost (today's catalog price for a linked catalog item, else the price paid), plus the spares; totals by room, the policy details on the cover, and what's still missing for a claim (serial, value, purchase date, receipt or photo). Receipts and photos are files attached to the device. As a page, a PDF and a CSV. *(Added after Phase 17. See DECISIONS.md.)*
- **Standards:** your diagram legend, color, icon and naming conventions. The app applies them, and the naming checks use them.
- *(Phase 11 ships all of §12. The Bible is generated on each request rather than stored, so it is always current; Wi-Fi passwords aren't stored, so it leaves a line to write them in. Naming checks are off until a convention is set. Renewal reminders are a lint warning plus an alert. See DECISIONS.md.)*

---

## 13. 🔌 Connect

### 13.1 Integrations (all local, each one optional)
- **Home Assistant:** import devices/entities, Zigbee/Thread/Z-Wave mesh maps, battery levels, and the automations that depend on each device (shown in the blast radius)
- **OPNsense/pfSense:** import VLANs, DHCP and firewall rules, and show drift against the plan
- **UniFi / Omada** local controllers
- **Proxmox and Docker hosts:** VMs and containers become Services automatically
- **SNMP + LLDP:** poll switches for port status and counters, and read the neighbor tables to **auto-build the cable/topology map** (with approval before anything changes)
- **Pi-hole / AdGuard:** per-device DNS stats
- **NUT:** live UPS data
- **Uptime Kuma:** sync monitors, or use the built-in ping/HTTP checks
- *(Phase 16 ships all of 13.1 as Connect › Integrations. The server never contacts these systems. Either a paired LAN agent fetches each kind's fixed, read-only requests, using a credential named in its host's `credentials.json` (TLS certificate or SSH key pinned on first use), or someone pastes or uploads the same responses. Secrets are masked on the agent and again on the server, and only the normalized result is kept. Changes to the plan arrive as proposals: devices, IoT details, VLANs, subnets, DHCP pools, reservations, SSIDs, services, and cables from LLDP/uplinks. They're applied to main only when ticked; what a proposal needs is ticked with it. Ignored proposals stay hidden on later syncs. OPNsense/pfSense firewall rules show drift against the policy matrix. Mesh maps cover Zigbee (ZHA neighbour tables), Z-Wave (Z-Wave JS routes, with per-hop RSSI) and Thread (the border router's REST diagnostics, matched to devices through Matter diagnostics); the reported links appear on the IoT map as radio links labelled with their quality, and the mesh health checks (Issues) flag weak links, chokepoint routers, battery devices whose only path runs through a bulb or an unavailable router, and differences from the planned pairings. Each sync also keeps the links' quality for 90 days (link history): the device page shows a sparkline and trend per radio link, and Issues names links that got worse this week. NUT readings feed the power-loss playbook. Kuma monitors attach to the devices they watch. Extensions can add paste-only kinds. See agent/README.md and DECISIONS.md, Phase 16.)*

### 13.2 Import / Export
- JSON full backup/restore, CSV with column mapping, nmap XML, DHCP lease files
- Exporters: Ansible inventory, NetBox-compatible export, draw.io/Mermaid, Markdown documentation, and config generators (dnsmasq, Pi-hole, hosts, MikroTik, OpenWrt, OPNsense/pfSense)
- Everything is previewed before you download or apply it
- *(Phase 12 ships all of 13.2. Restore always adds a site (with new ids when it already exists) instead of replacing one. draw.io stays on the Map's export menu, which has the layout; Import/Export has Mermaid. The NetBox export is CSV for NetBox 4's bulk import, one file per object type in import order. Generated configs assume the plan's default-deny between VLANs and are meant to be reviewed, not pasted blind. See DECISIONS.md.)*

### 13.3 Agents: see §15

### 13.4 Extensions: see §16

### 13.5 API, webhooks & MCP
- API tokens scoped by permission
- Outbound webhooks on events (device changes, alerts, lint results, project status)
- An **MCP server** exposing the plan as tools (search devices, query access paths, propose changes on a branch) so Claude or a local assistant can read and edit it. Writes only ever go to a branch, never straight to main.

### 13.6 AI Assistant (local)
- Connects to a **local LLM endpoint** (Ollama or any OpenAI-compatible URL on your LAN). No cloud by default.
- Chat about the plan: "Which IoT devices can reach the internet?", "What breaks if the NAS dies?", "Plan a camera VLAN and give me a parts list."
- Answers cite the objects they used. Proposed changes land on a plan branch for you to review.
- *(Phase 17 ships 13.5 and 13.6. Tokens have read/write/admin/mcp scopes, never act above their user's role, and can't manage tokens. Webhooks go to LAN URLs only (or `ALLOW_OUTBOUND_HOSTS`), are HMAC-signed and retried three times; `backup.finished` and `branch.merged` were added to the events. MCP is `POST /mcp` (Streamable HTTP, JSON responses) with nine tools; `propose_changes` replays each change through the REST API on a new branch, so writes never reach main. The assistant uses the same tools through the OpenAI tools API; for models without tool support it falls back to a packed plan summary and can answer but not propose changes. An endpoint API key, if needed, is read from an environment variable the owner names. See DECISIONS.md, Phase 17.)*

---

## 14. ⚙️ Settings
- **Sites:** multiple sites (a second home, or documenting client sites), each with its own plan and a shared catalog
- **Users & Sharing:** local users and roles, plus **read-only share links** with expiry (for a friend or contractor), scoped to the whole site or one view
- **Audit Log** viewer
- **App Backup:** scheduled backups of the DB and uploads to a path or NAS share, with retention and a **restore test** button
- **Display:** theme, units, energy $/kWh, currency
- **Kiosk mode:** a read-only status dashboard for a wall display or e-ink panel
- **Family status page:** one simple page that says "Internet OK / ISP down / Wi-Fi issue / your device," on a shareable LAN URL
- *(Phase 17: share links cover the whole site or one view (network map, racks, floor plan, devices, IP plan) and may call only that view's read endpoints; a third scope opens the kiosk. Kiosk is `/kiosk` with a kiosk share link, `&eink=1` for e-ink panels. The family page is `/status`, off by default, open to the LAN without a login once on, and finds "your device" by the visitor's IP. App backups are ZIPs (online SQLite backup, uploads, manifest) to `DATA_DIR/backups` or a mounted folder, daily or weekly, keeping the newest N; the restore test unzips into a scratch folder, checks integrity, migrates the copy and compares row counts, never touching the live database. Restoring for real is stop, replace, start (README). Backups can be encrypted (AES-256-GCM, scrypt key from the `BACKUP_PASSPHRASE` env var, never stored); the restore test decrypts in memory and a bundled CLI decrypts for a real restore. See DECISIONS.md, Phase 17 and After Phase 17.)*

---

## 15. Device agent (Windows + Linux)
- **Build:** a single Go binary. Runs as a Windows service or a systemd unit, on amd64 and arm64 (Raspberry Pi included). Install scripts are provided (PowerShell and shell), and the README explains every step.
- **Pairing:** a one-time code from the app, then a per-agent identity (mTLS client cert or a signed token). Agents can be revoked from the UI.
- **Connection:** outbound only, over HTTPS/WebSocket to the app. LAN only, with no relay.
- **Monitoring (read-only, on by default):** system info, CPU/RAM/disk/temperature, interfaces, listening ports, services and containers, heartbeat. It auto-fills device records (showing a diff for approval first). It can also run iperf3 tests and traceroutes, collect certificates from local services, and report backup job status.
- **Discovery (opt-in):** ARP/ping/mDNS scans, feeding new devices to an approval queue and the MAC allowlist alerts
- **Control (off by default, opt in per agent):** an allowlist of named actions only (restart service/container, reboot, Wake-on-LAN, graceful shutdown for the power playbook, pre-approved scripts by ID). Each command is signed by the server, checked against the agent's local config, and recorded in the audit log. No arbitrary shell.
- **Metrics retention** is configurable, and the server optionally exposes a Prometheus `/metrics` endpoint
- **Alerts** go to in-app notifications and optionally ntfy, Gotify, webhooks or SMTP

*(Phase 14 ships build, pairing, the connection, monitoring, auto-fill, retention, Prometheus and alerts. The identity is an Ed25519 key per agent: every request is signed, and replies that carry jobs are signed by the server. The connection is HTTPS polling (every 5 s), not a WebSocket. Discovery is passive for now (ARP cache → MAC sightings, and opt-in pings of known devices); active ARP/ping/mDNS scans with an approval queue, and Control actions, come later. See agent/README.md and DECISIONS.md, Phase 14.)*

*(Phase 15 ships Discovery and Control. Discovery sweeps run on request, from an agent whose host allows them, over private IPv4 ranges of /22 or smaller (ping, one mDNS query, the ARP cache). Known hosts update last-seen and MAC sightings; unknown ones go to an approval queue. Control needs both the host's local `actions.json` and "Allow control" set by an owner on the agent. The server queues a job only if the host's reported allowlist permits it, and the agent checks the job again against its own file before running it. Jobs reach the agent in server-signed replies. Script paths stay on the host; the server sees only ids and labels. See agent/README.md and DECISIONS.md, Phase 15.)*

## 16. Extensions (plugin system)
- **Package:** `manifest.json` (id, version, minimum app version, permissions, entry points, settings JSON schema) plus frontend and/or backend bundles
- **Extension points:** workspace pages, device tabs, dashboard widgets, map overlays and node renderers, catalog categories and spec schemas, compatibility rules, lint rules, importers/exporters/config generators, integrations, event hooks, scheduled jobs, agent collectors/actions, command palette actions, AI assistant tools
- **The core uses the same registries**, so the built-in features are effectively first-party extensions
- **Permissions** are declared in the manifest and approved on install. Backend extensions are isolated (worker/process) with timeouts, and an extension that crashes is disabled without taking down the app.
- **Management UI:** install from a file or folder, enable/disable, configure, update, uninstall (keeping or deleting its data)
- **Developer kit:** the `@homenet/extension-sdk` typed package, a `create-extension` scaffold, hot reload in dev mode, and docs. **Example extensions:** (1) a devices-per-VLAN widget, (2) a lint rule plus a config generator, (3) the opt-in price lookup, (4) a gas price finder (US).
- Local files only, with no remote marketplace

*(Phase 13 ships the runtime, permissions (`plan:read`, `plan:write`, `catalog:read`, `catalog:write`, `alerts`, `network`), the management UI, the SDK, the scaffold, hot reload and the three examples. Extension points today: pages, device tabs, dashboard widgets, palette commands, map overlays, lint rules, exporters/config generators, event hooks and scheduled jobs. Catalog categories, compatibility rules, importers, node renderers, integrations, agent collectors and AI tools become extension points with the phases that build them (14–17). UI runs in sandboxed iframes; backends in a separate sandboxed Node process. See DECISIONS.md, Phase 13.)*

- **Gas prices example (US):** a Build page that finds the cheapest gas near you, either from the browser's location or from a ZIP code or town. For each station it shows what a fill-up there saves against the nearest one, after the gas burned driving the extra distance. Prices come from Google's Places API (New) with the user's own key, and only when they press Search. It also keeps a log of prices you've seen yourself, which works without a key. It added two opt-in platform pieces: a `location` permission (the app asks the browser and passes the frame a position rounded to about 110 m) and manifest `credentials` (the server adds a key read from a `HOMENET_EXT_…` environment variable to the extension's requests; the key is never stored and the extension never sees it). *(Added after Phase 17. See DECISIONS.md.)*

---

## 17. Phases
Each phase has to pass the Definition of Done before the next one starts.

| # | Phase | Delivers |
|---|---|---|
| 1 | **Foundation** | Monorepo, Docker Compose, full schema + migrations, API skeleton, extension registries, app shell with all 8 workspaces stubbed, global search, audit log, sites/floors/rooms, Devices + Services CRUD (wizard, move, decommission), seed data |
| 2 | **Network core** | IPAM (+tests), VLANs, policy matrix, access profiles, switch port faceplates, lint engine v1 |
| 3 | **Map** | Top-down map first, then the physical/logical/IoT views, filters, exports |
| 4 | **Catalog & Part Picker** | Catalog + seed data + packs, build editor, compatibility engine (+tests), sizing assistant, compare/upgrade mode |
| 5 | **Projects** | Project pages, BOM purchase tracking, budget, tasks/Kanban/timeline, the install flow into Inventory |
| 6 | **Floor Planner** | Walls/rooms/floors, placement, cable routing + length math (+tests), conduits, cable schedule, materials take-off → BOM |
| 7 | **Rack, Cabling, Power** | Rack builder, patch panel mapper, cable table sync, UPS/PDU/outlets, energy cost, spares, lifecycle |
| 8 | **Wi-Fi & 3D** | SSIDs, heatmap simulation, channel planning, optional 3D view |
| 9 | **Security** | Exposure, access paths, hardening, scores, certificates, firmware, compliance, MAC allowlist |
| 10 | **Branches & time** | Plan branches, diff/merge, migration planner, timeline scrubber, templates |
| 11 | **Docs** | Wiki, journal, Network Bible PDF, labels and cards, contacts, standards, print presets |
| 12 | **Import/Export** | JSON/CSV/nmap/leases, all exporters and config generators |
| 13 | **Extensions** | Runtime, permissions, management UI, SDK, scaffold, examples |
| 14 | **Agent: monitoring** | Pairing, auth, builds, metrics, auto-fill, live overlays, alerts, WAN monitor, iperf3/traceroute |
| 15 | **Agent: control & ops** | Action allowlist, discovery, power-loss playbook, config backups, backup coverage, incidents, maintenance windows |
| 16 | **Integrations** | Home Assistant, OPNsense/pfSense, UniFi/Omada, Proxmox/Docker, SNMP/LLDP, Pi-hole/AdGuard, NUT, Uptime Kuma |
| 17 | **AI, API & polish** | Local LLM assistant, MCP server, API tokens and webhooks, closet mode, kiosk, family status page, share links, app backups with restore test, final README |

## 18. Definition of done (every phase)
- `docker compose up --build` works from a clean clone
- Type checks, lint and tests are green, with all new math, compatibility and lint logic unit-tested
- No unexpected outbound network requests (verify in browser dev tools and the server logs)
- README and `DECISIONS.md` are updated, along with this spec if anything changed
- Seed data exercises the new features, so I can click through them right away
