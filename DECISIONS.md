# Decisions

Assumptions, spec corrections and design choices, newest phase last. Each entry says what was decided and why.
SPEC.md is updated whenever a decision changes the spec itself.

## Phase 1: Foundation

### Spec corrections

- **Phases are in §17, not §11.** §0 said "Build in the phases in §11", but §11 is Operations. SPEC.md now says §17.
- **Settings is a 9th workspace.** §3 says "8 workspaces" but lists nine. The eight feature workspaces are in the main nav,
  and Settings is pinned to the bottom of the sidebar. SPEC.md now says "8 workspaces plus Settings".
- **Core Services (§7.5) lands in Phase 12.** No phase in §17 names it. Its main output is generated DHCP/DNS/NTP config,
  which belongs with the Phase 12 exporters and config generators. Until then it's a stub page that says so.

### Stack

- **pnpm workspaces, no Turborepo.** `pnpm -r` is enough at this size, and it's one less tool.
- **UI kit:** Radix primitives (`radix-ui`) plus Tailwind v4, with small vendored components in `app/src/components/ui`
  (shadcn-style, but hand-written to keep only what's used). `cmdk` drives the command palette and `lucide-react` the icons.
- **Routing and data:** TanStack Router (code-based) and TanStack Query. Filter and sort state lives in the URL, so views
  can be bookmarked and saved.
- **Router typing relaxed.** Workspace pages come from a runtime registry (`/$workspace/$page`), so TanStack Router's global
  `Register` declaration is left out. Its strict path typing would reject paths it can't know at compile time. Route params
  are still typed per route.
- **SQLite via better-sqlite3 + Drizzle.** The driver is synchronous, which keeps transactions simple: one `mutate()` call
  is one real transaction covering the row write, audit row and search index. Migrations are generated SQL committed in
  `server/drizzle/`, and full-text search is a hand-written FTS5 migration.
- **Zod 4 everywhere.** Shared schemas validate requests (through `fastify-type-provider-zod`), generate the OpenAPI
  document and type the client.
- **TypeScript 6.0.** The typescript-eslint peer range is `<6.1`.
- **Fonts are bundled** with `@fontsource-variable` (Inter, JetBrains Mono). Nothing loads from a CDN.

### Data model

- **Metric base units are stored** (mm, g, W, and cents for money). Conversion happens only for display. The
  imperial/metric toggle is purely presentational, so the data never drifts.
- **IDs are UUIDv7, made monotonic** (a 12-bit counter in `rand_a`). Time-sortable IDs keep audit order exact even within one
  millisecond, and are safe to merge across plan branches and catalog packs.
- **Ports are the universal endpoint.** Patch panels, wall plates and keystones are devices with interfaces, so a cable
  (`links`) always joins interface to interface.
- **Passive ports have two faces.** A patch-panel port has a front (patch cord) and a rear (in-wall run). Links carry
  `aFace`/`bFace` (`front`, `rear` or null). An active port takes one cable, and a passive port takes one cable per face.
  The first schema allowed one cable per interface, which can't model a panel, and was changed before any release.
- **The whole schema ships in Phase 1** (catalog, build, network, power, security, docs, ops and system tables). Later
  phases add columns and indexes, not tables, so a Phase 1 database upgrades in place.
- ~~**Plan branches are overlay change sets** (`plan_branches`, `branch_changes`). `mutate()` already takes a `branchId`. Anything
  other than `main` returns 501 until Phase 10.~~ Replaced in Phase 10: a branch is a copy of the database (see Phase 10).

### Writes, audit and search

- **Every write goes through `mutate()`** (`server/src/core/mutate.ts`). In one transaction it writes the row, records an
  `audit_events` row (actor, before/after, changed keys, summary and a `txId` grouping multi-row operations such as
  decommission), and reindexes search. Live WebSocket events go out only after commit. This single choke point is what the
  timeline, branches, webhooks and lint-on-save will hook into.
- **Cascading deletes are audited explicitly.** A delete records rows removed by FK cascades too, so History stays complete.
- **The search index stores each hit's URL at write time**, so a search hit doesn't need a second lookup to be navigable.

### Auth and security

- **No `SESSION_SECRET`.** The plan mentioned one, but sessions are random opaque tokens stored as SHA-256 hashes, so
  there's nothing to sign and no secret to manage or leak. A stolen database doesn't yield usable session tokens.
- **Passwords are argon2id** (`@node-rs/argon2`, which ships prebuilt binaries). Unknown usernames are still hashed against
  a dummy hash, to keep timing uniform. Login is throttled at 10 failures per IP per 15 minutes (in memory).
- **Cookie:** `hn_session`, httpOnly, SameSite=Lax. `COOKIE_SECURE=true` behind HTTPS.
- **CSRF:** state-changing requests must come from the same origin (the `Origin` header has to match `Host`) on top of
  SameSite=Lax. There are no CSRF tokens to thread through forms.
- **Roles:** reads need Viewer and writes need Editor. Some routes raise this to Owner (users, site delete, display defaults).
  `AUTH_DISABLED=true` acts as a synthetic Owner. The last Owner can't be removed or demoted.
- **API docs (`/api/docs`) require login.** The OpenAPI document describes the whole data model, so it isn't public on a
  LAN. Swagger UI's online validator is disabled, so the docs page makes no external call.
- **Net guard:** at startup the server wraps `fetch` and `http(s).request` and blocks any non-LAN destination unless it's
  listed in `ALLOW_OUTBOUND_HOSTS` (empty by default). `/api/v1/health` reports the blocked count. The e2e test also asserts
  that the browser never leaves the app's origin.

### UI

- **The units toggle is per browser.** The owner sets the default in Settings → Display, and the top-bar toggle overrides it
  for that browser only (localStorage). Two people can read the same plan in their own units.
- **Built-ins register through the extension registries** (workspaces, pages, device tabs, widgets, commands in the app;
  lint rules, search providers, importers/exporters, event hooks in the server). The shell renders whatever is registered.
- **Stubbed pages say which phase they land in.** Device tabs for later phases (Access, Power, Security, …) are listed but
  disabled.

### Packaging

- **One image.** The Fastify server serves the built SPA (`STATIC_DIR`). Migrations run on boot, and the demo seed runs only
  when the database has no sites (`SEED_DEMO`, default true).
- **Build on `node:22-bookworm`, run on `node:22-bookworm-slim`.** better-sqlite3 13 always compiles with node-gyp (there are
  no prebuilt binaries), and the full image already has python3/make/g++. Both images are Debian bookworm, so the binary
  is ABI-compatible.
- **Runs as the non-root `node` user, with a named volume** (`homenet-data`), which works without permission fixes. The
  compose file shows how to use a host folder instead.
- **E2E runs against the production bundle**, with login on and a throwaway data dir, so it covers owner setup too.
  Playwright is pinned to the version of the preinstalled Chromium.

## Phase 2: Network core

### Data model

- **New columns, no new tables.** Phase 1 already created `vlans`, `subnets`, `dhcp_ranges`, `ip_assignments`,
  `firewall_policies`, `policy_exceptions`, `access_profiles` and `schedules`. Migration `0002_network_core` adds
  `vlans.role`, `vlans.internet`, `firewall_policies.ports`, `devices.poe_budget_w`, a unique VLAN ID per site and one
  policy cell per VLAN pair. It backfills `role`/`internet` for VLANs whose names match the starter template.
- **A VLAN's role drives policy, not its name.** Roles (management, trusted, servers, iot, iot_isolated, cameras, guest,
  dmz, other) feed the starter policy and the isolation rules, so renaming "IoT" to "Smart home" changes nothing.
- **Schedules hang off access profiles.** A schedule is a named set of weekly windows. A device uses one by setting its
  internet override to `scheduled`. Deleting a schedule puts those devices back to "inherit from VLAN".
- **Lint suppressions live in settings** (`<siteId>:lint.suppressions`, keyed by the finding's stable key with a reason).
  No table was needed, and a suppression ends by itself once the problem changes (the key changes with it).

### IPAM

- **IPv6 math uses BigInt everywhere**, in one shared module, so the browser calculator and the server's checks always
  agree. Counts that can overflow a Number (IPv6 sizes) travel as strings.
- **Strict parsing.** IPv4 rejects leading zeros (ambiguous: octal or decimal?), and IPv6 zone IDs (`%eth0`) are rejected
  because they're host-local. Addresses are stored in canonical form (RFC 5952 for IPv6), which makes duplicate checks
  exact.
- **A CIDR with host bits set is rejected with a suggestion** ("did you mean 10.0.20.0/24?") rather than silently fixed,
  because a typo in the prefix often means the wrong network. A bare IP used as an exception target is read as /32 or /128.
- **/31 and /32 have no network/broadcast** (RFC 3021), so all their addresses are usable. `prefixForHosts(2)` is /31.
- **Conflicts are blocked on write, not just reported:** overlapping subnets, duplicate addresses, network/broadcast
  addresses, gateways outside the subnet, pools outside the subnet or overlapping each other, and subnet edits that would
  strand existing IPs. Softer problems (a static inside a pool, a subnet nearly full) are lint findings instead.
- **"Next free" skips DHCP pools for statics** and starts from the bottom of the subnet; utilization counts pool space as
  allocated, because a pool's addresses aren't available for statics.
- **Carving places largest blocks first at the lowest aligned free address**, around existing subnets, then returns them
  in the order asked. That keeps the remaining free space in as few large blocks as possible.

### Policy and access

- **Defaults:** allow inside a VLAN, deny between VLANs, and internet per VLAN (allow unless set). The matrix only stores
  cells someone set; "default" cells show faded.
- **Precedence:** device exception > device override (internet) > matrix cell > default. Every access row names its
  source, so the UI can answer "why?".
- **Rows start connections.** The matrix says who may initiate; replies to allowed traffic are implied (stateful
  firewall), so the matrix isn't expected to be symmetric.
- **`limited` means allowed on listed ports only.** An allow exception with ports shows as `limited` too.
- **A device's VLAN comes from its IPs' subnets first, then from the switch port it's cabled to** (traced through patch
  panels). Devices with neither show "unknown" with a hint.
- **Port forward / NAT planning moves to Phase 9 (Exposure).** It belongs with the exposure inventory it feeds, and
  building it twice would mean two sources of truth. SPEC.md §7.3 notes this.

### Ports

- **Port VLAN config is normalized on every write:** access ports carry no tagged VLANs, routed/none ports carry none,
  the native VLAN is dropped from the tagged list, and VLANs must belong to the device's site.
- **PoE demand is the measured draw when known, else the 802.3 class allocation** (e.g. class 4 = 30 W), so budgets are
  conservative until real numbers exist.

### Lint engine

- **Cached per site and recomputed 250 ms after the last change**, then pushed over the WebSocket. Reads are instant, and
  a burst of edits (a bulk VLAN change) costs one run. A full run on the demo site takes about 15 ms.
- **A crashing rule becomes an `info` finding** naming the rule, instead of breaking the report.
- **Finding keys are stable** (`rule:entity:detail`), which is what makes suppressions and "this went away" possible.
- **Deferred rules:** naming conventions (Phase 12, with Core Services' hostname conventions) and certificate expiry
  (Phase 9). The build compatibility panel arrives with the Part Picker (Phase 4).

### UI

- **The Overview workspace's main page is now called "Dashboard"**, since the workspace has a second page (Issues) and
  "Overview → Overview" was ambiguous.
- **The address grid covers IPv4 subnets up to /22** (1,024 squares). Bigger and IPv6 subnets show the table only.
- **The faceplate selects like a file list:** click, Shift-click for a range, Ctrl/Cmd-click to toggle, then one dialog
  applies mode, native and tagged VLANs to all selected ports in a single audited change.
- **Device pages show their own findings in a banner**, matched on the finding's subject or any related object.

## Phase 3: Map

### Architecture

- **The server builds the graph; the browser lays it out.** `core/mapgraph.ts` decides _what_ is on each view and why
  (containers, channels, arrows, notes) from the same snapshot the lint engine uses, so a device's VLAN or a cable path
  means the same thing everywhere. Layout depends on the screen, collapsed containers and dragged positions, so ELK runs
  in the browser, in a Web Worker. Filtering, collapsing, path finding and the exporters are pure functions in `shared/`
  and are unit-tested there.
- **React Flow + ELK**, as the spec suggests. ELK's worker script is bundled as an app asset (`?url` import), so layout
  works offline and nothing is fetched. ELK lays out containers and their children in one pass (`INCLUDE_CHILDREN`);
  policy arrows are drawn but excluded from layout (`layout: false`) because they would tangle it, and mesh pairings are
  reversed for layout only so hubs sit above the devices paired to them.
- **Floating straight edges** (clipped to the box borders) instead of routed ones: they stay readable whatever the
  user drags, and the SVG export draws them the same way. Edge labels appear only at zoom ≥ 0.7.
- **Layout is stored in settings, not the audit log** (`map.layout.<view>` per site): dragged positions (relative to the
  container) and collapsed containers. It's presentation, not plan data, and a drag would flood the history. Saving
  still needs Editor; Viewers can rearrange and collapse locally without saving.
- **Overlays are a client registry** (`registries.mapOverlays`). An overlay's component renders in the side panel and
  pushes highlights (tones, dimming, badges) to the canvas, so extensions can add overlays the same way.

### Views

- **Top-down:** internet → modem/ONT → routers/firewalls at the top level, then one container per VLAN (VLAN ID, CIDR,
  gateway, DHCP range, device count), with gateway arrows from the router that holds each VLAN's gateway address. A
  device goes in the container of its first VLAN; devices with no VLAN known go in a "No VLAN known" container so
  they're visible rather than dropped. Empty VLANs are still shown.
- **A VLAN's device count is its membership in every view:** active devices with an address or a port in it. Routers
  and switches count in each VLAN they're in even though they're drawn once.
- **IoT devices with no IP and no cable** (Zigbee, Thread …) are summarized as "+N mesh" on their root hub in IP views
  and drawn on the IoT mesh view, where multi-hop routes (sensor → plug → hub) are shown and relaying devices are
  marked. Hubs are devices that something pairs to and that aren't paired to anything themselves.
- **Physical:** rooms (with their floor) contain racks; passive gear (patch panels, wall plates) is shown; parallel
  cables between the same two devices merge into one "N cables" edge listing each cable.
- **Logical L2/L3:** L2 devices (routers, switches, APs, anything with a cabled trunk), VLANs as nodes with their
  subnets, trunks labeled "native X · tagged …", gateways and allowed inter-VLAN paths. Leaf hosts are counted on
  their VLAN node rather than drawn.
- **Allowed inter-VLAN paths default to on in the logical view only**; on the top-down view they crossed everything,
  so they're a checkbox there.
- **Spare and retired devices are hidden by default** on every view (they aren't part of the running network); a
  checkbox shows them.

### Overlays and exports

- **Built now:** Issues (lint findings as coloured rings with counts) and Path (the cable path between two devices,
  through switches and patch panels, as planned).
- **Stubs:** live status, link utilization, traceroute and LAN throughput need the monitoring agent (Phase 14).
  Blast radius (§8.2) has no phase of its own in §17; it needs power data (Phase 7) and automations (Phase 16), so its
  stub says Phase 7 and it will grow with those phases.
- **Exports are built in the browser** from what's on screen: SVG (standalone, no external fonts), PNG (the SVG
  rasterized at 2×, capped for very large maps), draw.io (containers hold their children), Mermaid (nested subgraphs).
  Exports use a light theme so they print well.
- **Large-format printing** expands every container, waits for that layout, then prints the SVG on one landscape sheet
  (A3–A0, Tabloid, ARCH D/E) from a hidden same-origin iframe.

### Seed

- The demo now has a multi-hop Zigbee route (the door sensor pairs through the coffee-machine plug) with a battery
  level, and two Matter-over-Thread devices on the Home Assistant box, so the IoT view has something to show.

## Phase 4: Catalog & Part Picker

### Catalog

- **One definition per category drives everything.** `shared/src/catalog.ts` declares each category's spec fields
  (kind, unit, options, help). The spec form, server validation (`validateSpecs`), compare view, spec summaries and the
  pack format all derive from it, so a new category (or an extension's) is one `catalogCategories.register()` call.
  Unknown spec keys are rejected rather than silently stored.
- **Ports are port groups** (`{count, speed, media, poe, uplink, wan}`), not one field per speed. A 24×1G PoE+ +
  4×SFP+ switch is two groups, which keeps the compatibility engine's port maths uniform across switches, routers,
  NICs and APs.
- **The catalog is global** (no `site_id`), as planned in Phase 1. Builds and their placements are per site.
- **Packs are upserted by pack ID + item key.** Built-in packs in `catalog/` load on boot and reload only when their
  `version` changes. A pack never overwrites prices: it adds its typical price only to items that have none, so your
  price history stays yours. A newer pack version does overwrite spec edits to that pack's items; the item dialog says
  so and offers Duplicate to keep your own copy. Removing a pack deletes its items, except those a build uses, which
  become your own items.
- **Seed packs:** `core.generic` (60 generic parts with typical prices) and `core.homelab` (19 popular models, flagged
  "verify specs" and unpriced, because exact specs and prices change and I won't present them as checked).
- **Prices are manual entries** (store, amount, date, URL). The latest by date is the item's price. The opt-in price
  lookup extension is Phase 13 and stays off by default.

### Totals and power model

- **Power is at the wall.** A PoE switch's max draw includes its PoE budget, so devices powered by PoE are not added
  again (that double count made the demo look twice as hungry). PoE delivered is converted through ~90% PSU efficiency;
  at idle, PoE devices are assumed to draw 60% of their maximum. The totals panel labels power as "at the wall, PoE included".
- **Heat** is BTU/hr = W × 3.412; **energy cost** uses idle load × 730 h × the $/kWh in Settings → Display.
- **UPS load is scoped:** if a UPS line is placed in a rack or room, only lines in that rack/room count against it;
  otherwise the whole build does. Runtime is estimated from battery Wh at the idle load (~90% inverter efficiency, ~85% usable depth).
- **Port allocation is a heuristic, not a solver.** The router (or the first switch) is the root; other switches are
  linked fastest first, each taking the slowest free port that is fast enough on an already-placed switch, so a switch
  never links to itself. Endpoints then take ports, fastest first. That is enough to answer "do I have enough ports of
  the right speed/media" and "where is the bottleneck" without asking the user to wire the build.
- **Cable totals** come from per-line lengths for now; the floor planner provides real runs in Phase 6.

### Compatibility engine

- **A separate rule registry (`compatRules`) from the plan linter.** Lint rules read a site snapshot; compatibility
  rules read a build analysis (lines, ports, PoE, racks, VLANs). Both register the same way and a crashing rule turns
  into an info finding instead of breaking the panel.
- **14 built-in rules** cover every bullet in §6.2: PoE budget and standard, port count and bottlenecks, Wi-Fi
  backhaul, SFP form factor/speed, fiber type and connector, DAC length, copper category vs distance, rack fit,
  UPS capacity/runtime/outlets, IoT coordinators and border routers, cloud devices on no-internet VLANs, and NAS bays.
- **Fixes are data** (`add` a category, `edit` a line, or a link), so the panel can open the picker filtered to the
  right category, open the line, or navigate.

### Upgrade mode

- **"Owned" means active devices on the build's site.** Planned, spare and retired devices are not part of what you own
  today. Owned devices use their own fields (ports, PoE, power) over their catalog item's specs, since the device
  record is what you actually have.
- A line can **replace** an owned device; the replaced device drops out of the "after" picture.
- The panel shows today / after / change for cost, power and ports. Findings caused **only** by owned devices are
  listed separately as pre-existing, so the build's own problems aren't buried.

### Deferred

- ~~Actual cost and "send to project as BOM"~~: done in Phase 5.
- Cable totals from the floor planner: Phase 6.
- Real PDF export: Phase 11. The build page has a print stylesheet; "Print / save as PDF" uses the browser.
- Price lookup extension: Phase 13 (opt-in, off by default).
- Read-only share links: Phase 17.

## Phase 5: Projects

### BOM and money

- Costs on a BOM line are **per unit** (estimate and actual), and totals multiply by qty. That matches how receipts and
  catalog prices read.
- **Returned** lines drop out of every total. The **forecast** uses the actual cost where known and the estimate
  otherwise; remaining = budget − forecast. Vendors are grouped case-insensitively.
- Purchase dates fill themselves in as the status moves forward (ordered/shipped → ordered date; received/installed →
  received date). They stay editable.
- **Spend per year** counts a line in the year it was ordered, else received, else last updated.
- "Send build to project" copies each build line with its latest catalog price as the estimate. **Replace** (the
  default) removes the lines that came from that build and are still untouched (planned, nothing installed);
  **append** adds alongside. The Part Picker shows the actual cost from every project the build was sent to.
- The legacy `device_id` and `receipt_attachment_id` columns on `bom_lines` were dropped. Receipts are attachments
  owned by the line, and installed devices are listed in `installed_device_ids`. That took two migrations, because
  drizzle-kit asks a rename question with no TTY when columns are added and dropped together.

### Install flow

- Install is a dialog, not a side effect of the status select: each unit needs a device name, so a device line can
  only become `installed` through it. A partial install leaves the line `received`.
- The device is pre-filled from the catalog: type (passive kinds → patch panel / wall plate / keystone, an NVR camera
  → NVR), vendor, model, power, PoE, rack U, and ports. Switch and patch-panel copper ports are numbered `1…n`; other
  devices get `eth0…`, then `sfp1…`, `wan`. Purchase date and price come from the line.
- Leftovers either stay on the line for later or go to **Spares** (a `spares` row). The Spares page itself is Phase 7.
- Non-device lines (cable, tools, consumables) have no devices: marking them installed records them as used.

### Tasks, timeline, notes

- Dependencies live in `task_deps`, are written through `mutate()` (so they are audited) and are checked for cycles.
  Ordering is a stable topological sort that respects the manual order.
- The timeline is a hand-drawn SVG/HTML Gantt (no chart library): bars by status, diamonds for deliveries (expected
  vs received), a today line and dependency arrows. Undated tasks are listed instead of guessed.
- Assignees come from `GET /users/directory`, which exposes only id and display name.
- Notes and journal entries are Markdown (GFM). **Raw HTML is never rendered**; images render only from this app's
  attachment URLs (anything else shows as a link), so a pasted note cannot make the browser call out.

### Attachments

- Uploads are a raw request body (`application/octet-stream`) with the file name and type in the query string. No
  multipart parser is needed, and the size cap (`UPLOAD_MAX_MB`, 25 by default) is enforced while the body streams in.
- Files are stored under `DATA_DIR/uploads` by a generated id, never by the uploaded name. Downloads are served
  inline only for images and PDF; everything else is a download, with `nosniff` and a locked-down CSP.
- Journal entries can own attachments through the API; the UI attaches photos to the project and inserts them into
  Markdown.

### PATCH bodies keep omitted fields

- Zod 4's `.partial()` keeps `.default()`s, so every `*Update` schema since Phase 1 filled omitted keys with their
  create defaults. A PATCH of one field could reset others (a device's status, MACs and tags; a BOM line's qty; a
  task's dependencies). Found while writing the Phase 5 e2e test. All update schemas now go through `toPatch()`, which
  strips top-level defaults first, and a test asserts that every update schema parses `{}` to `{}`.

### Deferred

- Merging a project's plan branch: Phase 10 (plan branches). The header shows `main` until then.
- Embedded floor plan and rack views: see Phase 6 below (floor plan) and Phase 7 (racks). The tab lists the rooms,
  racks and devices the project touches.
- Tasks generated by the migration planner: Phase 10.
- The Spares page: Phase 7.

## Phase 6: Floor Planner

### Coordinates and floors

- Everything is in **millimetres in one plan space per site**, shared by every floor, so floors line up vertically
  without per-floor offsets. y points down (like screen and image coordinates). A floor's elevation and ceiling height
  give the z for cable maths.
- Rooms get an optional **polygon**. Dropping something on the plan finds the **smallest room outline that contains
  the point** (a closet inside a hall wins) and sets the item's room. Outside every outline the drop is refused with a
  hint to draw the room or an outdoor area, so a placed device always has a room.
- A device in a rack has no position of its own: it is drawn at, and cables start from, its rack. Dragging it moves
  the rack (placing it directly is a 409 that says so).
- Outlets get minimal CRUD and a position now; circuits, UPS and PDU mapping are the Power page (Phase 7). Only wall
  outlets are offered on the plan; UPS and PDU sockets live on their unit.
- The trace image is an attachment owned by the floor (`ownerType: 'floor'`), with its top-left corner and pixels per
  metre stored on the floor. A PDF is turned into a PNG of page 1 **in the browser** with the bundled pdf.js (no font,
  CMap or wasm URLs are set, so it never downloads anything). Calibration rescales px/m from one marked distance.

### Cable runs and length

- A run is the existing `link` plus an optional `cable_route`. The route stores only the **bends, grouped by floor**
  in travel order; the ends are the devices' current positions, so moving a device keeps its cables attached.
  Changing floor between segments is a climb. The editor snaps a click on a riser to the riser, so the climb is
  counted through it.
- Computed length = horizontal path at the run height + a drop at each end (run height − mount height) + climbs
  between floors (difference of the two floors' run heights) + slack + termination, **rounded up** to the cabling
  setting (1 ft by default). The run height is the room's ceiling (else the floor's) unless the route sets one.
- Default mount heights: APs and cameras at the ceiling (no drop), desk devices 750 mm, IoT 1200 mm, everything else
  (wall plates, keystones) 300 mm; racked gear at its U height. A device can override its mount height.
- New runs take slack = 2 × service loop and termination = 2 × per-end termination from the cabling defaults; both are
  editable per route.
- The server **recomputes `computedLengthMm` (and which conduits a run passes through) in the same transaction** as any
  write that can change it: route edits, placement and moves, mount height, bulk room changes, floor/room/rack edits,
  conduit and riser edits, and the cabling defaults. It writes only rows whose values changed, so the audit log stays
  readable. The measured length (`actualLengthMm`) is never touched, and the schedule and take-off prefer it when set.
- Deleting a cable deletes its route; "Unroute" deletes the route and keeps the cable and its last computed length.

### Checks

- **Conduit fill** follows NEC chapter 9: 53 % for one cable, 31 % for two, 40 % for three or more; raceways 40 %;
  trays 50 %. Risers use the conduit rule. Cable outside diameters are typical values per type (`CABLE_OD_MM`). A run
  counts as inside a conduit when its path stays within 100 mm of the conduit's path (300 mm around a riser).
- **Reach**: copper 100 m (Cat8 30 m), OM3 300 m, OM4 400 m, OS2 10 km, DAC 7 m, AOC 100 m. Copper over 100 m is
  already a Phase 2 rule; the new `cable.reach` rule covers the rest.
- **Near power**: flagged when a run is within 150 mm of a power line, at under 20°, for at least 1 m. Power lines are
  drawn as plan paths of kind `power`.
- Three lint rules were added (`cable.reach`, `cable.near-power`, `conduit.fill`), bringing the built-in rules to 32.
  The demo seed now has one deliberate floor plan finding: R-01 shares the office ceiling with a lighting circuit.

### Take-off

- It counts only **planned runs drawn on the plan** (installed runs too when asked), optionally for one floor. Cables
  without a route are reported as "not measured" rather than guessed.
- Bulk cable is bought in boxes: the matching catalog item's length when there is one (generic parts first), otherwise
  the box size setting (1000 ft); waste % applies. DAC/AOC are assemblies at standard lengths instead.
- Terminations: keystones at plates, plates grouped by port count, panel ports, RJ45 plugs where a run lands straight
  on a device (+20 % for mistakes), LC connectors for fiber. Patch cords: a rack-side cord per panel end and a desk-side
  cord per plate. Conduit in sticks (3 m metric, 10 ft imperial, or the catalog's length). About one tie per 0.5 m.
- **Push to BOM** writes lines keyed by `bom_lines.takeoff_key`. Pushing again updates untouched planned lines, adds
  new ones and removes planned lines the plan no longer needs; **ordered, received or installed lines are never
  changed**. A new project starts in Planning with the `cabling` tag.

### Editor

- A plain **SVG canvas** (no canvas library): the drawing is a pure component reused by export, so the SVG/PNG/print
  output matches the screen. Screen-constant sizes (markers, text, line widths) scale with the zoom.
- Snapping: a nearby point (wall ends, devices, risers, conduit bends), then a nearby wall/conduit/ceiling path, then
  the grid (10 cm or 6 in). Alt turns it off; Shift keeps lines at 45° steps.
- The canvas reports gestures as actions and the page makes the API calls, then refetches the plan, so the drawing
  always shows what the server computed (lengths, rooms, warnings). Optimistic updates were not worth the complexity.
- Layer visibility is a per-browser preference. The Wi-Fi heatmap layer is shown disabled until Phase 8.
- Export uses the light palette whatever the theme, with the trace image inlined as a data URL. PDF is the browser's
  print dialog (paper sizes as for the map) until the Phase 11 PDF work.

### Fixed along the way

- The display settings PUT merged the body through the create schema, so changing units reset the currency and theme
  to their defaults (same Zod 4 `.partial()` problem as Phase 5). It now uses `toPatch()`.
- `?includeInstalled=false` would have meant true (`z.coerce.boolean()` treats any non-empty string as true). Query
  booleans are now `'true' | 'false'`.

### Deferred

- Wi-Fi heatmap simulation, channel overlap and the 3D stacked-floor view: Phase 8.
- Real PDF export and print presets (§10.6): Phase 11. Print / save as PDF from the browser until then.
- A project-filtered floor plan embedded in the project page: with plan branches (Phase 10). The project's Places tab
  links to the planner, where its BOM lines can be dropped on the plan.
- Patch panel capacity in the take-off ("check the panel has room") becomes a real check with the Rack Builder in
  Phase 7, as does the Inventory cable table synced with the planner. _(Done in Phase 7.)_

## Phase 7: Rack, Cabling, Power

### Racks

- **Accessories are a separate `rack_items` table** (blank, shelf, cable manager, brush, vent, fan, other). Patch
  panels, UPSs and PDUs stay **devices**, because they have ports, outlets and lifecycle dates like any other gear.
- A device's depth and weight come from the device when set, else from its catalog item's specs. Accessories default
  from `RACK_ITEM_DEFAULTS` per kind. Unknown weights are counted and shown, not guessed.
- Placement (`POST /racks/place`, item moves, device moves) **refuses anything that doesn't fit** with a 409: overflow,
  overlap on a face, a device deeper than the rack, or two deep devices on opposite faces that clash in the middle.
  **Weight over the rack's rating is only a lint warning** (ratings are often conservative and missing).
- Placing a catalog item creates a **planned device** pre-filled from the catalog (the same path as the project install
  flow); placing a rack accessory from the catalog creates a rack item. Rails are refused (they aren't a U).
- Totals: U, weight, idle and max power and BTU/hr (W × 3.412). Power is per device the same as the Power page.

### Cabling

- The cable table is **links**, the same rows the Floor Planner draws, so there's one source of truth. Labels edit
  the link.
- **One-ended** means an installed cable lands on a passive port (patch panel, wall plate, keystone) whose other face
  is empty. Planned cables are ignored (they're expected to be half-done). **Unlabeled** only applies to runs
  (a rear face or a routed cable); unlabeled patch cords are normal.
- The patch panel map is per port: rear (the run and where it goes), front (the patch cord and switch port), and what's
  beyond the wall jack. Patching from the mapper creates a front-face link.
- Label sheets are SVG in millimetres (Letter and A4, two labels per cable), printed through the browser.
- The take-off's "patch panel ports used" line now shows each panel's free ports. Runs are links that already hold a
  specific port, so a run can't overflow a panel; the line is information, not a check.

### Power

- An outlet's `sourceId` is the UPS or PDU device that owns it (wall outlets have none). A new `battery` flag marks
  **surge-only** UPS outlets: they count toward the UPS's rated load but not its battery runtime, and a device on one
  isn't protected.
- A switch's PoE delivery is added to its own idle draw, and its max is the larger of its rated max and idle + PoE, so
  PoE devices aren't counted twice. A PoE-powered device is protected if the switch powering it is.
- **Runtime is an estimate**: battery Wh × an efficiency factor ÷ load, at typical and at peak draw, compared against
  a target (10 min by default, per UPS). Live NUT readings wait for the agent (Phase 14).
- `power.no-ups` warns for active devices that are marked **critical** or are core gear (router, firewall, switch,
  modem, server, NAS) and have no battery behind them.
- **Energy** uses typical (idle) draw × 730 h/month × the $/kWh from display settings. Time-of-use is a blended price:
  the peak price for the peak hours and the base price for the rest. Settings live under `global:power` (owner only).
- Energy by VLAN uses a device's primary VLAN (the first one it's on). Energy by project = devices the project installed
  plus remaining planned units × their catalog idle draw.

### Spares and lifecycle

- Spare counts change by **delta** (`POST /spares/:id/adjust`), applied inside the write transaction, so quick clicks
  and two people don't lose a step. Found by the e2e test: sending the new total from the page lost clicks.
- Dates are compared in **UTC whole days**. An expired warranty is a state on the row, not a reminder; an EOL date in
  the past is a warning; anything coming up within the reminder window (90 days by default) is info.
- Replacements go onto a project BOM as planned lines: the device's catalog item (or a described line), priced from the
  catalog or what was paid. They reuse the BOM's `takeoffKey` column with a `replace:<deviceId>` key, so adding twice
  is a no-op and a take-off push never touches them.
- Seed lifecycle dates are **relative to the seed day**, so the demo always has one warranty ending soon and one
  device past EOL.

### Deferred

- Live UPS readings (NUT): Phase 14, with the agent.
- Reminder notifications (rather than findings): Phase 9 alerts.
- Real PDF export of elevations and label sheets: Phase 11.
- A project-filtered rack view: done as a highlight of the project's devices on each rack in the Places tab; per-branch
  rack plans wait for plan branches (Phase 10).

## Phase 8: Wi-Fi & 3D

### Data

- **SSID → AP membership is an `apIds` JSON column** on `ssids`, replacing the unused `ssid_aps` join table (two
  migrations: add, then drop, because drizzle-kit's rename prompt needs a terminal). One row per SSID keeps the audit
  diff readable and merges cleanly in plan branches. Reads skip APs that have been deleted.
- **Radios are one row per AP and band** (`wifi_radios`, unique on device + band). An AP with no rows gets automatic
  defaults from its catalog bands (else 2.4 and 5 GHz): 20 MHz on 2.4 GHz, 80 MHz on 5 and 6 GHz, power from the
  model's default. Saving radios replaces the AP's set, so a band left out is removed.
- Wi-Fi settings live under `global:wifi` (owner only): regulatory domain (simplified `us`/`eu` channel lists), DFS
  allowed (off by default), coverage target (-67 dBm), the "hears each other" threshold (-82 dBm) and client height
  (1 m). Changing settings, and power settings, now **re-lints every site** (`refreshAll()`); before, the lint cache
  missed settings changes.

### Signal model (an estimate, not a survey)

- Received power = transmit power − free-space loss at 1 m − 10 × 2.2 × log10(distance), minus each wall crossed on the
  straight line by **material and band** (drywall 3/4/5 dB … metal 20/26/30 dB for 2.4/5/6 GHz). Where the line goes
  through a door or window, that opening's loss replaces the wall's. Each floor slab crossed costs 12/15/18 dB.
- Across floors only the target floor's walls are counted (the AP's own floor walls are usually above the slab's
  footprint at a steep angle), which keeps the model cheap and slightly optimistic.
- Ceiling-mounted APs hang 100 mm below the ceiling; the client is at the configured height.
- The heatmap is computed **in the browser** from the scene the server sends (the same shared code the server uses for
  conflicts and the planner), drawn on a canvas at ~250 mm cells and smoothed. Classes: excellent ≥ -60, good ≥ -67,
  fair ≥ -75, weak ≥ -85 dBm.
- A room is weak when less than 80% of it reaches the target. **Suggested moves** try each room centre on the AP's own
  floor (other APs staying put), score covered room area across all floors on a 600 mm grid, and suggest the best
  only if it gains at least 4 m².

### Channels

- Two APs **conflict** when either hears the other at or above the threshold on the same band: co-channel when they
  share a primary channel (or the same block at the same width), partial when their blocks overlap. Lint rule
  `wifi.channel-overlap` reports both.
- The **planner** is greedy: APs with the most neighbours first, each takes the candidate channel with the least overlap
  against already-placed neighbours. If overlap remains it retries the whole band at the next narrower width (80 → 40 →
  20 MHz); APs with no neighbours keep their width. 2.4 GHz is planned at 20 MHz on 1/6/11 (US) or 1/5/9/13 (EU); 6 GHz
  prefers PSC channels; DFS channels are used only when allowed. The planner shows a diff and nothing changes until
  "Apply".
- The seeded house has three 5 GHz APs that all hear each other and only two non-DFS 80 MHz blocks, so the plan narrows
  them to 40 MHz (36/44/149). With DFS allowed they stay at 80.

### Lint

- New rules: `wifi.channel-overlap` (warning), `wifi.ssid-vlan-missing` (warning: an AP broadcasts an SSID whose VLAN
  its uplink port doesn't carry; unknown uplinks are skipped), `wifi.open-network` (warning), `wifi.ssid-no-vlan`
  (info). 46 rules in total.
- The demo now has 11 planted findings. Tagging VLAN 60 on ap-upstairs' uplink fixes both the trunk mismatch and the
  Guest SSID finding; the channel overlap is fixed by the planner.

### Guest QR card

- Made entirely in the browser with the bundled `qrcode` library: a 90 × 60 mm SVG printed through a hidden iframe.
  The passphrase is typed at print time, kept only in component state and never sent or stored (§1: no secrets). The
  e2e test checks that it never appears in a request. Enterprise networks can't be joined by QR, so the card is
  refused for them.

### 3D view

- **Plain `three` instead of react-three-fiber** (§3 suggested r3f). The view is one static scene with orbit controls,
  so a declarative renderer adds a dependency without saving code. drei is avoided because some helpers fetch assets
  from CDNs. three.js loads only when the 3D tab opens (its own chunk).
- Floors are stacked by elevation (with a "spread floors" slider), walls extruded to their height and colored by
  material, rooms drawn as translucent slabs, devices as dots at their mount height, risers as shafts between their
  floors. Labels are canvas textures (no font files). If WebGL isn't available the tab says so.

### Deferred

- The QR card under Docs → Labels & Cards: Phase 11, with that page.
- Measured signal (site survey import) and live client counts: with integrations (Phase 16).
- Cable runs drawn in 3D: the risers show the vertical paths; full run polylines can follow if wanted.

## Phase 9: Security

### Data

- **Exposures reuse `nat_rules`** (entity `exposure`). A port forward is one kind of exposure, and the Phase 2 note
  already moved NAT planning here, so one table holds port forwards, tunnels, UPnP, DMZ hosts and public services, with
  `owner`, `reason`, `reviewDate` and `enabled`. Ports are text (`443`, `8000-8010`). A target is a device, a service
  or a plain address (for things outside the inventory). "Mark reviewed" sets the review date to today plus the
  review interval (180 days by default).
- New tables: `mac_sightings` (unique site + MAC), and uniques on `firmware_records.device_id` and
  `hardening_checks (device_id, check_key)`. `compliance_controls` gained a nullable `site_id`. drizzle-kit dropped
  `ON DELETE cascade` from the ALTER, so the migration SQL was fixed by hand.
- Security settings live under `global:security` (owner only): MAC allowlist mode, review interval and certificate
  warning window. Changing them re-lints every site.

### Hardening and scores

- 15 checks in `shared/security.ts`, each with a weight (1–3) and the device types it applies to. Seven are **answered
  from the plan**: credential reference set, firmware current, admin not reachable from untrusted VLANs, UPnP off (no
  UPnP exposure on the device), on the management VLAN, segmented, no internet for IoT that doesn't need it. Precedence:
  a stored "N/A" always wins; then the plan's answer; then the stored manual answer (used when the plan can't tell);
  else "not checked".
- **Device score** = 100 − 8 × weight per failed check − 3 × weight per unchecked one − 5 per live exposure (+10 if its
  review is overdue or it's missing an owner, reason or date) − 10 per expired certificate, −5 per expiring one. A
  device with nothing that applies has no score. Grades: A ≥ 90, B ≥ 80, C ≥ 70, D ≥ 60, else F.
- **VLAN score** = the mean of its devices minus policy issues: an untrusted VLAN (IoT, cameras, guest, DMZ) allowed into
  a sensitive one (management, trusted, servers) −15, a guest VLAN allowed anywhere but the internet −10, an isolated
  IoT VLAN with internet −10. These mirror `policy.untrusted-to-sensitive`; no second lint rule was added. The **site
  score** is the mean of device scores minus all VLAN issues. Every point lost carries a reason and a link.

### Access paths

- Built on the same effective-access model as the device Access tab, so both agree. Sources are the internet (from
  enabled exposures that target the device or its services), each VLAN (matrix cell or default, or same VLAN) and
  single devices with outbound exceptions. With a port, `limited` rules say "some ports" or "blocked" per port.
- Firewalls on the devices themselves aren't modelled, and UPnP is shown as a note (any device may open ports while it
  is on), not as a path.

### Certificates and firmware

- **Public details only.** A pasted PEM is parsed on the server with Node's `X509Certificate`, and only the names,
  issuer, dates and fingerprint are kept; the PEM itself isn't stored. Anything containing a private key is refused (§1:
  no secrets). Lint `security.cert-expiry`: error when expired, warning inside the warning window.
- **Firmware "latest" is typed in.** No online checks exist at all (not even opt-in) in this phase; versions compare by
  numeric and text tokens (a pre-release sorts lower, trailing zeros are equal). "Installed" is the device's own
  firmware field, so the device page and this page stay in step.

### MAC allowlist and alerts

- **Sightings are observations, not plan edits**: posting a lease/ARP table updates `mac_sightings` without audit rows
  and sends one live event. The paste parser understands dnsmasq leases, `arp -a`, `ip neigh` and Cisco-style tables.
  Agents (Phase 14) and integrations (Phase 16) will post to the same endpoint.
- A MAC is known when a device or one of its interfaces has it, or it's been approved. With allowlist mode on, each
  unknown MAC raises one alert; approving it, adding it as a device or forgetting it resolves the alert.
- **Alerts** also come from lint findings that need a nudge (certificate expiry, warranty, EOL, planned replacement):
  this is how Phase 7's reminders become notifications. They sync after every lint report and at startup, one per
  finding key, written as the system actor so they show in the audit log. An alert resolves itself when its cause goes
  away and is **never raised twice** for the same cause, so resolving one by hand keeps it quiet. The bell counts open
  alerts; acknowledged ones stay listed until resolved.

### Compliance

- The **home baseline** (HB-1…HB-15) lives in shared code; 13 controls are answered from evidence (inventory, MAC
  mode, policy matrix, exposures, hardening checks, firmware, certificates, Wi-Fi, UPS, lifecycle), two are manual.
  Per-site notes, manual statuses and custom controls are rows in `compliance_controls`. Custom frameworks are just a
  framework name on a control; the baseline's name is reserved. Export as Markdown or CSV.

### Lint

- New rules: `security.exposure-review`, `security.exposure-incomplete`, `security.firmware-outdated` (warnings),
  `security.cert-expiry` (error/warning), `security.service-unlisted` (info). 51 rules in total; the demo has 15
  planted findings.

### Deferred

- Online firmware lookups: none; if added later, opt-in and off by default.
- Certificate and MAC discovery by agents and integrations: Phases 14 and 16.
- The baseline's backup evidence: Config Backups, Phase 15. The Network Bible report: Phase 11.

## Phase 10: Branches & time

### A branch is a copy of the database, not an overlay

- **Changed from Phase 1.** The overlay plan meant every one of the ~200 reads in the server (lists, reports, the lint
  snapshot, the map, the floor plan…) would have to merge a branch's changes into main's rows, and get it right. Instead
  a branch is its own SQLite file: `DATA_DIR/branches/<id>.base.db` is main as it was when the branch was made, and
  `<id>.db` (a copy of it) takes the branch's edits. Both are made with `VACUUM INTO`, which is consistent and fast for a
  home-sized plan (a few MB). Every feature, including later phases', works on a branch with no change to its code.
- **Routing:** `app.db` is a proxy to the current request's database, held in AsyncLocalStorage (`core/dbctx.ts`). A
  `preValidation` hook (after the body is read, so the context covers the handler) picks the branch from
  `x-homenet-branch`. `app.mainDb` is always main. Routes that are always main: auth and users, the branch list and
  timeline, settings, alerts and health. A closed or unknown branch is a 409.
- `branch_changes` and `snapshots` (Phase 1 tables) are left in place, unused. Dropping a table in the same migration
  that adds one makes drizzle-kit ask about renames interactively, and empty tables cost nothing.
- Live events and audit rows carry the branch; the browser only refreshes for the branch on screen. The lint engine
  caches a report per branch and site, and only main's findings become alerts.
- Global settings (display, power, Wi-Fi, security) are main's: a branch reads the copy it was made with, and settings
  changes aren't part of a diff or merge. Templates, users, saved views and alerts live on main only.

### Diff and merge

- **Three-way, row by row**, over every plan table (registered entities and the service/task/project-build join
  tables). Users, sessions, saved views, alerts, MAC sightings, catalog prices and packs, templates and branches aren't
  compared. `createdAt`/`updatedAt` are ignored. A row changed on both sides is a conflict only when the same field
  changed to different values; one side's delete against the other's edit is a conflict; a row both sides created with
  the same key is a conflict.
- **Merge** replays the branch on main through one `mutate()` call, so it is one transaction and fully audited:
  creates and updates in foreign-key order, then deletes children first. Each conflict is resolved per row: keep main
  (the default) or take the branch. A field changed only on the branch is applied even when another field conflicts.
- **Keeping main keeps what it needs.** If main keeps a row the branch deleted (an edited port, say), the branch's delete
  of its parent (the switch) is skipped too, and the merge result says why, instead of cascading the kept row away.
- A merge that still breaks a foreign key or unique constraint (the branch adds a VLAN number main now has, say) fails as
  a whole with a 409 and a plain message. On success the branch is marked merged and its files are deleted.
- **Deletes are audited with what they cascade to.** `Mutator.delete` now does what `ON DELETE CASCADE / SET NULL`
  would, row by row through the mutator, before deleting. So deleting a room audits "room cleared" on each device in
  it, a branch's diff sees each removed port, and the timeline can undo it. (A few join-table cleanups that predate this
  are still raw deletes and aren't audited.)

### Migration planner

- Pure function over the diff (`shared/branch.ts`). Steps go in phases: places, VLANs, subnets and DHCP, firewall
  policy, devices, ports and VLAN tagging, cabling and power, addresses, Wi-Fi, services, other. A step depends on the
  steps that create what it references (an IP after its subnet and its device). Removals come last, children first.
- Titles say what to do ("Create VLAN 50 Cameras", "Move device nas-01", "Retag interface port 3", "Update DHCP pool");
  each step has a rollback ("Remove VLAN 50 Cameras", "Set back rackId to …").
- "Add tasks" puts the steps into a project as tasks numbered in order, chained with task dependencies, with the
  rollback in the task's rollback field and links to the device, room, rack or cable when it already exists on main. The
  project is then linked to the branch.

### Timeline

- **Rebuilt from the audit log, not snapshots.** For a moment T the server copies main (`VACUUM INTO`, under
  `DATA_DIR/timeline`, cleared at start), turns foreign keys off, and undoes every audit event after T, newest first
  (delete what was created, restore what was updated or deleted). The last three copies are cached. The scrubber
  picks the end of a day; the request carries `x-homenet-asof`, and the context is read-only: any write is a 409.
- The timeline is exact for audited changes. Things that aren't audited show as they are now: MAC sightings, alerts,
  catalog prices, settings, uploads, and the few unaudited join-table deletes above.
- The scrubber shows main only; switching to a branch disables it. While looking at the past, the UI hides edit
  controls (`can('editor')` is false) and a banner offers "Back to now".

### Templates

- **What's kept:** a device's model, type, specs, power, tags and notes with its ports (no name, serial, MACs,
  hostname, firmware, place, purchase dates or credential reference, and no VLAN assignments on ports); a site's VLANs
  with the policy between them (by VLAN number); a rack's size with its accessories; a build's lines; a project's goal,
  budget, tags, tasks with their dependencies, and BOM lines reset to planned.
- Templates live on main (shared by every branch). Saving reads the source on the current branch; applying writes to
  the current branch. A new device is "planned"; a new project is an "idea". Applying a VLAN set adds only the VLAN
  numbers the site doesn't have, and only policy cells that aren't set. Catalog references that no longer exist are
  dropped (build lines that need one are skipped).

### Seed

- The demo's history is spread over a month (the house set up 31 days ago, a backyard camera added 14 days ago, the NAS
  firmware updated 5 days ago) by moving audit timestamps back, so the scrubber has something to show. An open branch,
  "Garage cameras rollout", belongs to the Garage cameras project, and there are two templates.

### Deferred

- Exports that are plain links (CSV, Markdown, print) read main, not the branch on screen.
- Rebasing a branch onto a newer main, and branching from a branch.
- Merging settings.

## Phase 11: Docs

### PDFs are made on the server with pdfkit

- **Asked and decided:** one PDF engine on the server (pdfkit + svg-to-pdfkit + qrcode), not the browser's print dialog.
  The Bible and label sheets come from plain URLs and their layout doesn't depend on the browser, the user's print
  settings or margins. Diagrams the browser draws (map, floor plan, rack) are posted as SVG and placed on the chosen
  preset; reports (the Part Picker build) are posted as a table. Nothing leaves the machine.
- **Fonts:** pdfkit's built-in fonts are WinAnsi only and can't draw "→", "✓" or "½". The bundled DejaVu Sans, Sans
  Bold and Sans Mono TTFs (the `dejavu-fonts-ttf` package; Bitstream Vera licence) cover them. Every SVG font family
  maps to DejaVu, so printed diagrams use DejaVu rather than Inter.
- **SVG safety:** posted SVG with `<script>`, `<foreignObject>` or an http(s) `href` is refused, so rendering can never
  fetch anything.
- The browser's large-format print stays on the map, floor plan and rack menus for plotter sizes (A0–ARCH E), and the
  Part Picker keeps "Browser print". The presets cover Letter, A4, Tabloid (added: the old rack print used it), A3,
  poster (18 × 24 in) and "tape-to-the-rack" (5.5 × 8.5 in, the rack's default).
- **Title block:** title, subtitle, site, date and revision. The revision defaults to `r<number of audited changes for
the site>`, so it moves whenever the plan does and two printouts can be told apart. It can be typed instead.
- **Legend** comes from Standards (or a default of planned/active/uplink/PoE when none is set), printed beside the title
  block, on by default for diagrams and off for reports.

### Network Bible

- **Generated on each request, never stored.** That is how it "regenerates whenever the plan changes": there's no copy
  to go stale. It follows the branch or past moment on screen like every other read.
- Sections: what to try first, restart order, what each box does, Wi-Fi, who to call, and runbook titles. Restart order
  is by device type (UPS/PDU → modem/ONT → router/firewall → switches → APs → NAS → servers → small computers → hubs),
  active devices only. "What each box does" is a plain sentence per type plus "On battery backup" when a UPS outlet feeds
  it.
- **Wi-Fi passwords aren't stored (§1),** so the printed guide leaves a line per network to write them in by hand. A
  network counts as guest when its VLAN's role is guest or its name contains "guest"; it is left out unless "Include guest
  Wi-Fi" is ticked.

### Wiki

- `[[Page title]]` links pages (backlinks are worked out on read); `[[device:nas-01]]` (also `service:`, `project:`,
  `vlan:`, `ssid:`, `rack:`, `room:`) links an entity by name. On save, entity refs in the body are resolved and stored in
  the page's `links`, which is how a device's Wiki tab finds its pages. Removing the text removes the implied link;
  links added explicitly through the API stay. Unresolved refs show as "(missing page)".
- Slugs are unique per site (new unique index); a title change moves the slug only if the slug was still the one made
  from the old title. Titles are unique per site, ignoring case. Search in the page list is a simple "every word
  appears" match over title, body and tags; pages are also in the global FTS search.

### Journal, contacts and standards

- A journal entry belongs to a project, a device, or just the site. The project journal's `POST /journal` now also
  takes a device or site; Docs → Journal and the device Journal tab read `GET /journal`.
- Contacts gained download/upload speeds, a reminder window (days), and a call order (the Bible lists contacts in that
  order). Text that reads like a secret (`password:`, `pw=`, `PIN:`, `api key:` …) is refused in the account reference
  and notes. A renewal inside its window is a `docs.contact-renewal` warning and an alert.
- Standards are one global setting (like the other settings, main only). The naming rule checks case (kebab, snake,
  lowercase or none) and a required prefix per device type, and ignores client gadgets by default. It is **off until
  someone sets a convention**, so a fresh install isn't flooded with naming findings; the demo seed turns it on. Cable
  colours and conventions are reference text for now; no check reads them.

### Labels

- Sheets: Avery 5160, 5167, 5163, 5371 (Letter) and L7160, L7651, C32011 (A4), from the published templates. "Skip"
  starts part-way down a used sheet; "copies" repeats each label; "outlines" draws borders for plain paper or a test
  print.
- Asset QR codes point at the address the request came in on (`http://host:port/inventory/devices/<id>`), so phones on
  the LAN can open them. Cable labels come in pairs, one per end, each naming the far end. Patch labels cover every
  port of the chosen panels and wall plates, with what each is patched to.
- The guest Wi-Fi card's password is typed on the page and sent only with the print request. It is printed on the card
  and not saved, logged or audited. The preview never sends it.

### Smaller changes

- `ErrorBox` now shows validation details ("accountRef: Store a reference…") instead of only "Some fields are invalid".
  This affects every form.
- Wiki and journal links inside Markdown navigate inside the app instead of reloading the page.

## Phase 12: Import / Export and Core Services

No question was asked this phase; the assumptions are below.

### Everything is previewed, and preview and apply are stateless

- Every import is two calls with the same body: `…/preview` parses and matches and changes nothing, and `…/apply`
  parses again and applies the rows picked from the preview. Nothing is kept on the server between them, so there's no
  import session to expire or clean up, and a plan that changed between the two is matched afresh.
- Each row is applied inside its own savepoint, so one bad row (a duplicate name, an address in use) is reported and
  skipped without losing the rest. The whole apply is still one audited change set.
- Exporters return their files as JSON for the preview and the same files as a download (one file as is, several as a
  zip). The zip writer is ~60 lines of stored (uncompressed) entries with a CRC; it saves a dependency, and configs are
  small.

### Backup and restore

- **The backup is generic.** The tables in a site's backup are found from the schema: every branch-able table that is
  reachable from `sites` by foreign keys, parents first. A table added in a later phase is backed up without touching
  this code. Users, sessions, API tokens, audit history and the MAC sightings log are left out; catalog items the site
  uses travel with it; global settings (standards, Wi-Fi, power, cabling, security) are included and applied on
  restore only when asked. Uploaded files are embedded as base64 unless "Include uploaded files" is off.
- **Restore always adds, never replaces.** Replacing a live site from a file is the kind of mistake that can't be
  undone; adding one is. When the file's site id already exists here, every id in the file is remapped (including ids
  inside JSON columns and JSON object keys) and the site gets "(restored)" on its name. The user can delete whichever
  copy they don't want.
- Catalog items map onto existing ones by id, then pack key, then vendor + model, so restoring onto an install with the
  same seed pack adds nothing. Rows are fitted to the current columns (a file from an older or newer version restores
  what it can); a reference to something outside the file is cleared, or the row skipped when the column is required,
  with a warning. It runs in one transaction with deferred foreign keys; files written for a failed restore are removed.
- The file records the number of migrations the exporting install had applied; a file from a newer schema restores with
  a warning rather than a refusal.

### Discovery: nmap and DHCP leases

- Formats: nmap XML (`-oX`), dnsmasq leases, ISC `dhcpd.leases` (the last lease per address wins; expired and free
  leases are dropped; `host` blocks count as reservations), Kea's lease CSV (state 0 only), and plain "MAC IP name"
  lines (the parser the MAC allowlist already used). The format is detected from the text unless one is picked.
- The nmap XML reader is a small attributes-only parser written for this, not an XML dependency: nmap's output is
  regular, and it copes with a scan cut off mid-file.
- A host matches a device by MAC (on the device or one of its ports), then IP, then host name. An update only adds:
  the MAC, a missing host name, OS or vendor, and addresses the plan doesn't have. A new device's type is guessed from
  open ports, vendor and name (RTSP → camera, 9100 → printer …) and can be changed per row. Open ports go into the new
  device's notes rather than becoming services, since a port is not a service the user has described.
- Address kind: "reservation" when the file says so (ISC `host` blocks), "dynamic" inside a DHCP pool or for any other
  lease, and "static" for an nmap hit outside the pools. MACs in the file are recorded as sightings for the MAC allowlist by default, which also
  raises the unknown-MAC alerts.

### CSV

- The column mapping is guessed from the header (names, labels and common aliases such as "Serial No", "Kind",
  "Location") and can be changed column by column; the preview re-runs on each change. Delimiters (comma, semicolon,
  tab) and a BOM are handled; quoting follows RFC 4180.
- Rows match existing devices by serial, then MAC, then name. An update writes only cells that have a value (it never
  blanks a field), merges tags, and sets type and status only when those columns are mapped. Rooms and racks are matched
  by name; an unknown one is a warning and the device is left unplaced.
- Only a missing name blocks a row. Bad cells (a price that isn't a number, a date it can't read) are reported and that
  field is left empty. Apply reports every row's problems, including skipped rows.
- The "Devices (CSV)" exporter writes exactly these columns, so an export edited in a spreadsheet re-imports.

### Exporters and config generators

- All exporters read one **export plan** built from the live plan (or the branch / moment on screen): VLANs, subnets
  with gateway, DNS, NTP, domain, DHCP ranges and server, hosts with their addresses, interfaces, links, the policy
  matrix, racks, services and SSIDs. Planned and active devices are included; spares and retired ones are not.
- **Domain:** sites gained a DNS domain (default `lan` when empty) and subnets an optional per-subnet domain; every
  generator also takes a domain option for one-off exports.
- **DNS records** come from static and reservation addresses only (dynamic addresses change). Names are made DNS-safe
  and unique; A and AAAA records share a name.
- **Firewall rules** follow the plan's policy: established/related allowed, "limited" cells become per-port accepts,
  then the cell's accept or drop, and a final drop between the plan's VLANs, because the plan's default between VLANs is
  deny while RouterOS and others forward by default. OpenWrt zones for IoT, cameras, guest and DMZ reject input to the
  router except DHCP and DNS. The interface to hang VLANs on (the MikroTik bridge, the OpenWrt bridge device, the OPNsense/pfSense parent
  interface) is an option with a common default.
- Generators write what the plan knows and say what they assume in a comment header. They are a starting point to
  review, not something to paste into a live router blind; the page says so.
- **Pi-hole:** v6 `pihole.toml` keys by default; v5's `custom.list` and `04-pihole-static-dhcp.conf` as an option.
- **OPNsense / pfSense:** an XML fragment of VLANs, interfaces, DHCP static maps, Unbound host overrides and filter
  rules to merge into a config backup; the two differ in the Unbound format, which is chosen by the variant option.
- **NetBox:** one CSV per object type in import order (sites, manufacturers, roles, device types, racks, devices,
  interfaces, VLANs, prefixes, IP addresses, cables) plus a README, with NetBox 4.0/4.1 headers. NetBox 4.2 moved MAC
  addresses off interfaces; the README says which column to drop. Cables through patch panels are left out because
  NetBox models those as front/rear ports, which the plan doesn't map one to one.
- **Ansible:** YAML (or INI) with groups per type, VLAN, room and tag; `ansible_host` is the device's address in the plan.
- **draw.io stays on the Map's export menu,** which has the laid-out positions; Import/Export offers Mermaid (the
  logical view) for docs that render it. Markdown docs are one file plus, optionally, the wiki as `wiki/<slug>.md`.
- Wi-Fi passphrases and device credentials are never stored, so no export can contain them.

### Core Services

- Services gained `provides` (DNS, DHCP, NTP, reverse proxy, VPN, sign-in). Subnets gained NTP servers, a DHCP server
  (a device in the same site) and a DNS domain.
- Who serves a subnet: an address on a device resolves to that device, or to a service on it marked with the role (so
  "Pi-hole" rather than "pihole"). **A gateway address no device holds is assumed to be the first router or firewall**,
  the same rule the map uses; DNS or NTP handed out at that address resolve the same way. DHCP is the chosen server,
  else a DHCP service on a device in the subnet, else the gateway (and a DHCP service on it). Assumed answers are
  labelled. A public address is "internet"; a private one not in the plan is "not in the plan".
- "What breaks": every non-retired device in the subnets a provider serves (for DHCP, only clients with dynamic or
  reserved addresses), and services that depend on a provider's service, transitively. Power comes from the host
  device's outlet (UPS-backed or not).
- New lint rules (57 in all): `core.dns-unknown` and `core.dns-blocked` (the policy stops the VLAN reaching its DNS
  server on 53/udp; default deny between VLANs applies) are warnings, `core.provider-dynamic` (a provider on a dynamic
  address) a warning, and `core.dhcp-missing` (a DHCP range nothing serves) info. A single DNS server is shown on the
  page but isn't a lint finding: most homes have one.
- **Naming:** Standards gained a pattern for new names (`{prefix}{room}-{n}` by default; tokens `{prefix}`, `{type}`,
  `{room}`, `{floor}`, `{n}`, `{nn}`), and the device wizard has "Suggest a name". The suggestion is unique in the site
  and follows the standard's case. The non-conforming check shipped in Phase 11.

### Seed

- The demo site's domain is `home.arpa`; services are marked (Pi-hole and Unbound DNS, Kea DHCP, OPNsense NTP,
  Traefik reverse proxy, WireGuard VPN); guests get the firewall's resolver; every subnet's NTP is its gateway.
- Two findings are planted: the DMZ is handed Pi-hole for DNS but the policy blocks it, and the IPv6 trusted subnet
  lists a DNS address no device holds. The demo now has nineteen planted findings.

### Deferred

- Importing NetBox or Ansible files, and applying generated configs to a router over its API, are left to the
  integrations of Phase 16.

## Phase 13: Extensions

### Isolation

- **UI runs in sandboxed iframes** (your choice at the start of the phase). Each page, device tab and widget is an
  iframe with `sandbox="allow-scripts"`, so it has an opaque origin: it can't read the app's cookies, storage or DOM.
  Its files are served from `/ext/<id>/…` with a CSP of `sandbox allow-scripts; default-src 'none'; connect-src 'none'`
  (plus `'self'` for scripts, styles, images and fonts, and inline code), so it can't make any network request. It
  reaches the plan only by postMessage to the app, which checks that the message came from that frame's window and
  forwards the call to `POST /api/v1/extensions/:id/ui`, where the permissions are checked. Map overlays and commands
  are declarative: the extension's backend returns highlights or `{ message, navigate }`, and the app draws them.
- `/ext/` and `/ext-sdk/` are public (no session): an opaque-origin frame's requests don't carry the SameSite=Lax
  cookie. They serve only the files of enabled extensions and hold no plan data; the plan is behind the bridge.
  Module scripts from an opaque origin are CORS requests, so those responses carry `Access-Control-Allow-Origin: *`.
- **Backends run in their own Node process**, forked with `--permission`, read access to the bootstrap and the
  extension's folder only, a 96 MB heap and an empty environment. The permission model blocks file reads elsewhere,
  all writes, child processes, worker threads, native addons and the inspector. It doesn't cover the network in Node
  22, so the bootstrap locks `net`, `tls`, `http2`, `dgram`, `dns` (module functions and resolver prototypes) and the
  global `fetch`/`WebSocket`/`EventSource` before the extension's code loads. Tests prove each of these fails.
- A worker thread was the other option; a process was chosen because the permission model applies per process and a
  crash or out-of-memory can't take the server with it.
- **Crash → disabled**, with the reason shown and kept (`last_error`). **Timeout → the call fails and the process
  restarts**; three timeouts in ten minutes disable it. Errors thrown by an extension are reported as 502 (504 for a
  timeout) with its message, so they don't read as server faults.

### Permissions and data

- Six permissions: `plan:read`, `plan:write`, `catalog:read`, `catalog:write`, `alerts`, `network`, each with a label
  and a risk level shown at install. Approval is **all or nothing** at install; an update that asks for more is held
  (state "needs approval", disabled) until the owner approves. Managing extensions needs the **owner** role, since it
  runs code on the server.
- **Writes go through the app's own API.** The backend's `plan.create/update` and `catalog.addPrice` become in-process
  requests (`app.inject`) to the normal routes with a random per-run token (`x-homenet-extension`) that never leaves
  the server. The request acts as an editor named "Extension <name>", so the change is validated, audited, searchable
  and live like a user's. Writable entities: devices, services, journal entries and wiki pages.
- Backend calls read and write **main**. Frames, exporters and overlays read the plan version on screen (branch or
  past moment), because they run inside the user's request.
- The plan an extension sees leaves out device **credential references**; secrets are never stored anyway.
- **Network:** only with the `network` permission, only to the hosts of the http(s) URLs in the setting the manifest
  names (`networkSetting`), through the server with the net guard bypassed for that one request. Redirects are
  followed by hand (three at most) and each hop is checked; no cookies or authorization headers are passed; 10 s and
  1 MB limits.
- **Settings** use a small JSON Schema subset (string, number, integer, boolean, list of strings) so the management
  page can draw the form. They're stored in plain text, so values that look like passwords or keys are refused (the
  same check as elsewhere).
- **Storage:** a key/value store per extension in the settings table (scope `ext:<id>`). Uninstall asks whether to keep
  its data: kept, the settings and storage stay and a reinstall picks them up; deleted, both go and its open alerts are
  resolved. Plan changes it made always stay (they're in the audit log).

### Runtime

- **Lint rules are asynchronous** (they run in another process) but the engine is synchronous. The registered rule
  returns the findings it has for this exact plan (keyed by a SHA-1 of the snapshot it would send), else its last
  findings while it asks the extension; when the answer changes the report, the engine refreshes and the counts
  update live. On the read-only timeline extension rules return nothing.
- Exporters register into the same exporter registry and appear on Import / Export with the built-ins.
- **Event hooks:** the app now dispatches every committed change to `serverRegistries.eventHooks` (nothing did
  before). An extension's hook batches main-branch changes for a second.
- **Jobs** are timers (every 5 minutes at least); they start when the extension is enabled.
- **Sources:** an upload is staged (token, 30 minutes) so the owner sees the permissions before anything is written,
  then copied to `DATA_DIR/extensions/<id>`. Bundled examples (`extensions/`) and the dev folder
  (`EXTENSIONS_DEV_DIR`) are used in place; the manifest on disk is the source of truth, read on every start.
- **Hot reload:** the dev folder is watched; a change reloads the manifest, restarts the backend and bumps a revision
  that frames carry in their URL, so they reload too. Open browsers hear about it through a live `extension` event.
- Contribution ids are `<extension id>:<id>` (a slash would break the exporter routes).

### Examples

- **Devices per VLAN** (widget, no backend): a device is on a VLAN when one of its addresses is in a subnet of it.
- **DNS hygiene**: fixed addresses (static or reservation) with no name (warning), names DNS won't accept (warning),
  and one name on two devices in the same domain (error); a device answering on several addresses under one name is
  fine. The name is the address's DNS name, else the device's hostname; the domain is the subnet's, else the site's,
  else `home.arpa`. Patch panels, wall plates and keystones are skipped (a setting). Generates Unbound
  `local-data`/`local-data-ptr` lines and a map overlay of unnamed devices.
- **Price lookup** (opt-in twice: install it, then list pages): lines of `item | URL`; the item is matched by id, then
  model, then name. Prices are read from schema.org JSON-LD, then microdata, then Open Graph/product meta tags, with
  both decimal styles (`1,299.00` and `1.299,00`). Daily job, a "Check prices now" command and a status page.
- The seed installs none of them, so the demo's lint counts don't change.

### Deferred

- Catalog categories, compatibility rules, importers, node renderers, integrations, agent collectors/actions and AI
  tools become extension points with the phases that build them.
- Signing extensions. Everything is local and the owner approves each install.

## Phase 14: Agent: monitoring

### Identity and transport

- **Ed25519 signed requests** (your choice at the start of the phase), not mTLS: no CA to run and nothing breaks
  behind a TLS-terminating reverse proxy. Pairing trades a one-time code (8 characters, 30 minutes, only its SHA-256
  stored) for the agent's public key; the agent pins the server's public key from the reply. Each request signs
  `HOMENET-AGENT-1, method, path, timestamp, sha256(body)`; the server refuses unknown or revoked keys, a clock more
  than 5 minutes off, and a signature it has already seen in that window (an in-memory set, so a restart forgets it,
  but the timestamp check still bounds a replay to 5 minutes). Replies that carry jobs are signed by the server
  (`HOMENET-SERVER-1, agentId, timestamp, sha256(body)`), so a proxy or a spoofed server can't give an agent work.
- The signed path is the request path **without** the server's base URL, so the agent works behind a proxy that
  strips a prefix.
- The server's key is `DATA_DIR/agent-server.key` (0600). It isn't in the database or app backups: restoring a
  backup on a new server means pairing agents again, which is the safe default.
- **HTTPS polling, not a WebSocket:** the agent polls every 5 s for jobs and reports every `reportSec` (60 s by
  default). It needs no inbound port, survives proxies and restarts trivially, and 5 s is fast enough for tests a
  person starts. `--insecure` accepts a self-signed certificate; the signatures still protect the content.
- The agent ignores proxies and redirects, so it talks only to the URL it was paired with. Revoked → it exits
  (code 3) and the service manager doesn't restart it. On Windows the state folder is limited to SYSTEM and
  Administrators (ProgramData is readable by all users by default).

### Collection

- **Reports are observations, not plan edits:** they're stored as the agent's latest state plus time series and are
  not audited. Only approved auto-fill changes go through `mutate()` (audited as the user who approved them).
- **Auto-fill** only fills gaps or proposes corrections; it never deletes (a missing port may just be unplugged).
  Items have stable keys, so "ignore" sticks until the reported value changes. Addresses are added as `static`
  (the agent can't tell DHCP from static reliably; you can edit the kind). Containers become services hosted on the
  device; certificates on local ports become certificate records.
- **Certificates:** the agent opens a TLS hello to its own listening TCP ports on loopback (at most 32, every 6 h) and
  keeps only the public certificate. On by default because it never leaves the host; one switch turns it off.
- **ARP:** on by default and passive (reads the neighbour table, sends nothing). Entries become MAC sightings at most
  every 15 minutes per agent unless the table changes, which feeds the Phase 9 MAC allowlist.
- **Reachability** (off by default) pings the site's devices that have no agent, using the system `ping` (no raw
  sockets, so no root needed); the results drive the live status overlay.
- **WAN probe** (off by default, it contacts the internet): a TCP connect to each target (default `1.1.1.1:53`,
  `9.9.9.9:53`), so no ICMP privilege is needed. With several probing agents the site is "down" for a minute only if
  all of them failed. An outage is consecutive failed samples; a gap of more than 10 minutes in samples isn't counted
  as an outage (the agent was off).
- **Speed test** downloads a URL you choose (15 s or 500 MB at most). There's no built-in third-party speed-test
  service because that would be an outbound call you didn't configure.
- **Utilization** uses the busier direction of the agent's NIC counters against the slowest of the NIC's speed, the
  planned port speed and the far end's speed; a cable is matched to a NIC by port name on the agent's device.

### Metrics, alerts, notifications

- Raw samples are kept `retentionDays` (14), hourly avg/min/max `rollupDays` (365). Charts use raw samples up to
  2 days and rollups beyond, downsampled to ~400 points.
- **Alerts** (offline, sustained CPU, memory, disk per mount, temperature, UPS on battery/low, stale backup, WAN
  down/loss/latency) are recomputed every 30 s and use the Phase 9 alerts table (source `agent` or `wan`), so they
  show in the bell. An alert resolves itself when its condition clears. If you resolve one by hand while the
  condition still holds, it stays quiet until the condition clears and comes back.
- **Notifications:** ntfy, Gotify, a webhook and SMTP, each off by default. Tokens and passwords are environment
  variable **names** (§1: never store secrets); the settings page shows whether each named variable is set, never its
  value. Delivery uses the raw fetch (these are destinations you configured), with a 10 s timeout.
- **Prometheus** `/metrics` is off by default and unauthenticated when on (scrapers don't log in). It serves only
  the latest values.
- **Charts** use Apache ECharts (§2), tree-shaken to line/bar charts with the SVG renderer.

### Data placement

- Agents, their state, jobs, metrics and WAN samples describe the real network, so they live on **main only**: not
  copied into plan branches, not in the timeline, and not in app backups (they're bulky and pairings are tied to
  the server key). Their API paths are served from main whatever branch is on screen.

### Seed

- Two demo agents (pve-01 and the Pi-hole) with a day of 5-minute samples, a week of rollups, a day of WAN samples with
  a 9-minute outage, a throughput test, a traceroute to Home Assistant, four speed tests and a report with auto-fill
  differences (a newer Proxmox version, an undocumented SFP+ port, a certificate). No program runs them and their
  keys have no private half, so a few minutes after first start they show as offline, which also demonstrates the
  offline alert.

### Deferred

- Active discovery (ARP/ping/mDNS sweeps) with an approval queue, and Control actions (§15), come with later phases;
  `controlEnabled` exists on the agent row and stays false.
- Scheduled iperf3 runs: tests run on request and their history is kept.
- 32-bit ARM builds (older Raspberry Pi OS): only arm64 is built.

## Phase 15: Agent: control & ops

The one question this phase: how config backups reach device credentials. **Answer: the agent pulls.** A chosen
agent on the LAN connects to the device with credentials kept only in its host's `credentials.json`; the server
stores a credential _reference_ (a name) and the masked config. This keeps §1 ("never store secrets") intact: a
stolen database or app backup holds no device password, key or token.

### Control

- **Two switches, both required:** the host's own `actions.json` (what the agent may do; reported to the server as
  names only, never script paths) and "Allow control", which an owner sets per agent. The server refuses a job the
  reported allowlist doesn't permit, and the agent checks every job again against its file before running it, so a
  compromised server still can't make it run anything unlisted. There is no arbitrary command.
- Jobs arrive in server-signed poll replies (Phase 14), so a proxy can't inject actions.
- Names (services, containers, script ids) must be plain identifiers; `"*"` allows any such name, and shell
  metacharacters are always refused. Scripts run by absolute path with fixed arguments and a timeout.
- Reboot and shutdown wait `delaySec` (default 5 s) so the agent can report the result first.
- Only owners send actions (the playbook acts as an owner). Each action, and each discovery sweep, is an audit entry
  (`agent_action`) naming who asked, what, and the job.

### Discovery

- On request only, from an agent whose `actions.json` has `"discovery": true`, over private IPv4 ranges no larger
  than /22 (1022 addresses). It uses ping, one mDNS query and the ARP cache. There's no port scanning: that's what
  the Phase 12 nmap import is for.
- Results are merged by MAC (or IP when there's none) and matched against the plan with the Phase 12 discovery
  importer's rules (MAC, then IP, then name). Known hosts update MAC sightings (feeding the MAC allowlist alerts).
  Unknown ones go to the approval queue with a proposed name and a type hint from mDNS services.
- Approving creates the device with its MAC and IP through the normal audited write. "Ignore" is sticky: the host
  stays ignored on later sweeps until restored.

### Config backups

- **Credentials** live in `credentials.json` next to `actions.json`. The agent refuses the file if group or others
  can read it, or (when running as root) if root doesn't own it. Each credential is bound to one `host`, and can
  limit which SSH commands it may run. File pulls need the exact path listed in `actions.json` `files`, and the
  agent's own folder (with these two files and its key) is always refused.
- **Where pulls go:** LAN addresses only (private, loopback or link-local). The name is resolved once and that IP is
  dialled, so DNS rebinding can't redirect a pull. No proxies and no redirects; 60 s and 4 MB at most.
- **Trust on first use:** the first SSH host key or TLS leaf certificate is pinned (`SHA256:…`). A later mismatch
  fails the pull until an owner clicks Unpin. Changing a target's host, port or method clears the pin. HTTPS doesn't
  require a CA-valid certificate (most devices are self-signed); the pin is the check.
- **Masking happens twice:** on the agent before upload, and again on the server with the same rules (passwords,
  secrets, keys, PSKs, SNMP communities, tokens, private-key blocks), plus per-target extra patterns. Masking is
  idempotent, so the two passes agree.
- **Versions:** the config is normalized (line endings, trailing blanks, per-target "ignore" lines such as
  timestamps) and hashed. If it's unchanged, only the pull time is recorded. Otherwise it becomes a new version, with
  at most 200 kept per target. Diffs use Myers' algorithm. Past 2000 edits the diff gives up on the shortest script
  and shows the block as replaced, which keeps a huge rewrite cheap.
- **Unexpected changes:** a change while a maintenance window covers the device (or the whole site) is marked
  _planned_. Any other change after the first version raises a `config-change` alert.
- Presets (MikroTik, Cisco IOS, OPNsense, pfSense, OpenWrt, EdgeOS, generic SSH/HTTPS/file) fill in the method, port,
  command or path and the lines to ignore. Vendor APIs that need more than one request belong to integrations
  (Phase 16).

### Maintenance windows and incidents

- A window covers the whole site, or only chosen devices. A device-scoped window mutes only alerts about those
  devices, so an alert with no device (WAN down, say) is muted only by a site-wide window.
- While muted, a condition neither raises a new alert nor resolves an open one, and notifications skip it. When the
  window ends, the next evaluation raises or resolves as usual.
- Incident stats cover the last 90 days (plus any still open). Mean time to resolve counts closed incidents only.
  Incidents have a `journalEntryId` field, but there's no picker for it in the UI yet.

### Power-loss playbook

- **Tiers** follow §11: modem/ONT → firewall/router → switches/APs/PDUs → DNS/DHCP → NAS → hypervisors/servers →
  the rest. A device that hosts a DNS or DHCP service (directly or in a VM or container) moves up to the DNS/DHCP
  tier. "Requires" service dependencies, mapped to their host devices, order devices within and across tiers. An
  owner can override a device's tier or leave it out.
- **Shutdown is the boot order reversed**, but network gear (tiers 0–2) is left on: it uses little power and keeps
  the agents reachable until the UPS gives out.
- **Boot steps:** a device powers on by itself, is woken with Wake-on-LAN by an agent that allows `wol`, or is a
  manual step. The plan warns about devices with no remote way to power on.
- **Runs:** a checklist (sends nothing; people tick steps off) or automatic (sends allowlisted shutdown/WoL actions
  stage by stage). A step whose action the host doesn't allow is marked failed with the reason, and the run moves on.
  One run at a time per site.
- **Automation** on UPS readings is **off by default**. When on, it triggers once per outage when the charge or
  runtime drops below its threshold. Auto-boot follows only an automatic shutdown, `bootDelaySec` after every UPS is
  back on line.

### Backup coverage (3-2-1)

- The live data counts as one copy, and each plan lists its backup copies (where, what medium, off-site or not).
  Config backups count as one copy on this server ("Backup server"). The status is `ok` (3+ copies, 2+ media, one
  off-site, fresh), `partial`, `stale` (newest evidence older than the plan's limit) or `none`.
- Evidence is the newer of an agent backup watch (Phase 14) and a date entered by hand. A restore untested for 180
  days is listed as a gap, but on its own doesn't stop a row being `ok`.
- Devices of types that usually hold data or config (router, firewall, switch, NAS, servers, hypervisors, mini PCs,
  SBCs, NVRs, IoT hubs) are listed even with no plan, so gaps show up.

### Data placement

- `/api/v1/ops/*` is served from main whatever branch is on screen: these describe the real network.
- Config targets, backup plans, incidents and maintenance windows are audited entities and are in app backups.
  Config versions, the discovery queue and playbook runs are not: versions can be pulled again, and the others are
  history of the live network. Playbook runs aren't branched.

### Seed

- pve-01's host allows shutdown, Wake-on-LAN, two services, a `vzdump-now` script and discovery, and control is on.
- The core switch has three config versions: the first, a planned change inside a past maintenance window (VLAN 40),
  and an unplanned one (Winbox opened to the LAN) with its alert. The firewall has one version. Neither target holds
  a credential.
- There's an upcoming NAS maintenance window, an incident matching the demo WAN outage and an older one, and three
  backup plans that leave gaps on purpose (no off-site copy, a stale weekly snapshot, an untested restore). Three
  unknown hosts are in the discovery queue.

### Deferred

- Scheduled discovery sweeps (they run on request).
- Wake-on-LAN across subnets (the magic packet is a broadcast from the agent's own LAN; use an agent on that LAN).
- Linking an incident to a journal entry from the UI.

## Phase 16: Integrations

The phase's one question: how does the server get data from Home Assistant, firewalls and controllers without
holding their secrets? **Answer: a LAN agent fetches** (with paste/upload as the no-agent path).

### Fetching

- **The server never contacts an integrated system.** An integration names an agent, a host, a port and a
  _credential reference_. Each sync queues an `integration-fetch` job. The agent looks the reference up in its own
  `credentials.json` (same file, permissions check and host binding as config backups), runs that kind's fixed list of
  read-only requests, masks secrets, and sends the responses back. With no agent, someone pastes or uploads the same
  responses; the page lists each one with the URL or command that produces it.
- **Fixed, read-only requests per kind.** The server sends a kind, not URLs, so a compromised server can't use an
  agent's credential to call arbitrary endpoints. Logins exist only to get a session for reads, and the agent logs
  out afterwards where the API allows it. pfSense runs only `cat /conf/config.xml` over SSH. SNMP walks only the
  system, interface, bridge and LLDP subtrees.
- **No "Allow control" needed.** Fetches are reads, like config pulls. What limits them is the host's
  `credentials.json`: a kind that needs a credential fails without one. Docker reads the agent host's own Unix socket.
- **First-use pinning.** The TLS certificate or SSH host key seen on the first successful fetch is pinned. Changing
  the host or port drops the pin; an owner can also unpin.
- **Limits:** 8 MB per response and 16 MB per fetch on the agent; the result and paste endpoints accept 20 MB bodies.
- **Only normalized data is stored** (`integration_state.data`). The raw bundle is masked a second time on the
  server, parsed, and dropped; it's stripped from the stored job result too.
- **Schedules:** each kind has a default interval (OPNsense and pfSense 6 h, NUT 1 min, Pi-hole 15 min, …), editable;
  0 means on request only. The ops tick queues due fetches only for agents that are online.
- **gosnmp** (BSD-2) was added to the agent for SNMP v2c/v3; the rest uses the standard library plus `x/crypto/ssh`
  and `x/net/websocket` (Home Assistant's registries are only on its WebSocket API).

### Proposals, not writes

- Reconcile compares the normalized data with the plan and returns **matches**, **proposals** and **drift**. Nothing
  is written until someone ticks proposals and applies them.
- **Matching** is by MAC, then IP, then name or hostname (short form). A matched device gets a `device.update`
  proposal that only fills empty fields (vendor, model, serial, hostname, OS) and adds missing MACs and IPs; it never
  overwrites what the plan says. Minor items (HA devices with no protocol or MAC) aren't proposed.
- **Proposal ids are stable** (`kind:key`), so a choice to **ignore** one is kept on the integration row and holds on
  later syncs until someone restores it.
- **Dependencies:** a proposal lists what it needs (a pool needs its subnet, which needs its VLAN; a cable needs both
  devices). Ticking it ticks those; applying sorts by kind and then by need. Each proposal is applied in its own
  audited `mutate()`, so one that fails validation (a VID or CIDR now taken) is reported as skipped with the reason and
  the rest still apply. The existing validators (`checkSubnet`, `checkRange`, `assertVidFree`, `checkSsid`) were
  exported for this rather than duplicated.
- **Cables** come from LLDP neighbours, controller uplinks and client ports. Applying one creates any missing port by
  name on either device. Mesh links aren't cables; they show on the IoT map and device pages.
- **Applied to main.** `/api/v1/integrations/*` is main-only like ops: integrations describe the real network. To
  stage changes in a branch, use Import/Export instead.

### Drift and live data

- **Firewall drift** maps each plan VLAN to a firewall network (by tag, else by subnet), evaluates the rules
  first-match for each VLAN pair, and compares with the policy matrix: passing what the plan denies, passing
  everything where it allows only some ports, or blocking what it allows.
- **Live facts** per device (online, firmware, battery, mesh neighbours, DNS counts, UPS, monitors, automations, port
  counters and rates) come from the latest data of every integration that matches the device. Port rates are counter
  deltas between two syncs.
- **Blast radius** (`/devices/:id/blast-radius`) walks cables, power, IoT hubs and service dependencies, then adds
  Home Assistant automations that use any affected device. It's branch-aware; automations come from main.
- **NUT and the playbook:** a reading counts as live for max(3 min, 3 × the sync interval). It's matched to a plan
  UPS by the UPS's `nutName`, else to the integration's device when that is a UPS. Integration readings join agent
  readings in the playbook, deduplicated by name and device.
- **Uptime Kuma** monitors attach to devices by host, IP or URL. Drift lists monitors that are down and critical
  active devices that no monitor watches.
- Clients with a MAC (DHCP leases, controller clients, switch forwarding tables over SNMP, Pi-hole's network table)
  become MAC sightings, so unknown-MAC alerts (Phase 9) see them.
- **Mesh:** Zigbee neighbour tables come from ZHA. Zigbee2MQTT devices are imported with their protocol and hub,
  without neighbour links. (Z-Wave and Thread links were added after Phase 17; see "Mesh maps" there.)

### Extensions

- An extension can contribute an integration kind with its own requests and parser. These kinds are **paste-only**:
  the agent runs only built-in fetchers, so an extension can't widen what an agent's credentials are used for.

### Seed

- OPNsense (pasted): the plan's LAN, Servers and IoT networks plus a Lab VLAN, subnet, pool and reservation to
  propose, and an "Allow IoT to anything" rule that drifts from the matrix. The root password hash in the config is
  masked before storage.
- Home Assistant (agent): plan IoT devices matched by name, a new motion sensor to propose, batteries (the door
  sensor at 18%), a Zigbee mesh and three automations that show in ha-green's blast radius.
- NUT (agent): the rack UPS on line power, with `nutName` `rack-ups` set on the plan UPS. The demo agent is never
  online, so the reading goes stale after 15 minutes, as a real one would.

### Deferred

- Writing back to integrated systems (pushing firewall rules, creating Kuma monitors).
- Fetching extension-contributed kinds through an agent.

## Phase 17: AI, API & polish

### Phase question

- **Assistant: tool calling with a fallback** (the user's answer). The assistant calls the same plan tools as MCP
  through the OpenAI `tools` API and cites what they returned. When a model rejects tools (in **auto** mode) the
  server packs a plan summary into the prompt instead; that answer can't propose changes. **tools** and **context**
  force one path.

### API tokens

- Tokens are `hnp_` + 32 random bytes (base64url), shown once; only the SHA-256 and the first characters are stored.
  SHA-256 rather than argon2 because a token is high-entropy and is checked on every request.
- Scopes map to roles (read → Viewer, write → Editor, admin → Owner); a token acts with the highest role its scopes
  grant, **capped at its user's current role**. `mcp` grants no REST role, only `/mcp`.
- An API token can't list, create or revoke tokens, so a leaked token can't mint a longer-lived one.
- With `AUTH_DISABLED=true` bearer headers are ignored (everyone is already Owner).

### Webhooks

- Destinations must be LAN hosts or in `ALLOW_OUTBOUND_HOSTS`, the same net guard as everything else; credentials in
  the URL are refused. Redirects aren't followed (a LAN URL can't bounce to the internet).
- **No stored secret:** each webhook's signing key is `HMAC(app.secret, "webhook:" + id)`, derived on use from the
  key file in `DATA_DIR`. The owner can copy it; rotating `app.secret` rotates every key.
- Signature: `sha256=` + hex HMAC-SHA256 of `"<unix ts>.<body>"`, with the timestamp in its own header so receivers
  can reject replays.
- Events come off the change bus **after** `mutate()` commits, matched to an event by the audit row, and every
  matching webhook gets a row in `webhook_deliveries`; a rolled-back write never sends one. Main only: branch edits
  don't fire webhooks, `branch.merged` does. Retries at 10 s, 60 s and 5 min, then `failed`; the last 200 deliveries
  per webhook are kept. `backup.finished` and `branch.merged` were added to the spec's event list.

### Share links, kiosk and family page

- A share link is a token in the URL (`?share=`). The app moves it to `sessionStorage` and strips it from the address
  bar, then sends it as `x-homenet-share`. The server allows only GETs on the shared view's allowlist (each view
  names the endpoints it reads), on the link's site, before expiry and while not revoked. Everything else is 403, so
  a guest can't widen a view by calling the API directly. Branches and the timeline are off in share mode.
- The share shell asks for nothing a share can't read (the site comes from `/share/me`, not `/sites`); the e2e test
  fails on any refused call other than its own deliberate probe.
- **What guests see** (tightened after Phase 17, from a sweep of every shared view): write buttons are gated on
  the Editor role (the rack page's New rack was the one that wasn't), exports made in the browser (SVG, PNG,
  draw.io, Mermaid, browser print) stay, and **Print to PDF** is hidden because it's a POST. Saved views belong to an
  account, so `/views` is denied to every share link (a guest has no user, so the list wasn't filtered) and the
  Views menu is hidden. The floor plan's read-only cabling defaults (`/settings/cabling`) are readable.
- A third scope, **kiosk**, opens `/kiosk` only. `&eink=1` switches to a white, greyscale, high-contrast stylesheet with
  no animation, transitions or shadows, for e-ink panels that refresh slowly.
- The **family page** (`/status`) is off by default; when on, it answers without a login, for one site, in plain words.
  "Your device" is matched by the request's IP against the plan's IP assignments.
- **Proxy headers are no longer trusted by default** (changed after Phase 17). Phase 1 set Fastify's
  `trustProxy: true`, so any client could set its own address with `X-Forwarded-For`: enough to ask the family page
  about another device and, worse, to dodge the 10-failures-per-IP login throttle by changing the header on every
  try. `TRUST_PROXY` (default off) takes `true` or a list of proxy IPs/CIDRs; the CSRF Origin check now uses
  `req.host`, which follows the same setting, instead of reading `X-Forwarded-Host` itself. Hop counts aren't offered
  (Fastify's types don't take them). Upgrading behind a proxy: set `TRUST_PROXY` to its address, or every client
  shares the proxy's address for throttling and the family page.

### MCP and plan tools

- `POST /mcp` implements MCP's Streamable HTTP transport with JSON responses only (no SSE stream, no sessions):
  `initialize`, `ping`, `tools/list`, `tools/call`, notifications. GET/DELETE return 405. Protocol versions
  2025-06-18, 2025-03-26 and 2024-11-05 are accepted.
- Nine tools (search, list/get device, network summary, access paths, blast radius, lint issues, catalog search,
  propose changes). Read tools return compact JSON plus a `citations` list of `{type, id, label, url}`.
- **`propose_changes` replays through REST.** It creates a branch, then sends each change to the normal route
  (`/api/v1/devices`, `/vlans`, …) with `app.inject` on that branch, so validation, audit, lint and branch routing are
  the same as a person's edit. Later changes can refer to earlier ones with `"$ref:<name>"` (whole-string values
  only, so text that happens to contain `$ref:` is left alone). Any refusal drops the whole branch and reports which
  change failed and why. Injected requests carry a one-time random grant bound to that branch; the auth hook refuses
  it on any other branch, path outside `/api/v1`, or main-only route.
- Proposals need Editor or Owner. An MCP token uses its **account's** role for this check (an mcp-only token has no
  REST role of its own), so a Viewer's token can read but not propose.

### AI assistant

- The endpoint must be a LAN host (or in `ALLOW_OUTBOUND_HOSTS`); it's checked on save and by the net guard at call
  time. Settings are off by default; the seed fills in an example Ollama URL but leaves it disabled.
- An API key, if the endpoint needs one, is read from an environment variable whose **name** is stored, never the key.
- The tool loop stops at `maxToolCalls` (default 8); tool results are truncated to 16 kB; tool errors go back to the
  model as results so it can recover. `siteId` is injected by the server, so a model can't read another site.
- Citations shown are the ones the model names in its answer; if it names none, every object the tools returned.

### App backups

- One ZIP per backup: `homenet.db` (SQLite online backup API, consistent while running), `uploads/` (optional) and
  `manifest.json` (app version, time, rows per table). Filenames include a short id, so two backups in one second
  don't collide.
- The scheduler checks every 5 minutes and runs after the chosen hour, daily or weekly; retention keeps the newest N
  successful backups and never deletes one that's running. The folder defaults to `DATA_DIR/backups`; a NAS share is
  mounted into the container and named here, rather than the app mounting SMB/NFS itself (no credentials stored).
- **Restore test:** unzip to a temp folder (every CRC checked, paths that would escape refused), `PRAGMA
integrity_check`, run the migrations on the copy, compare row counts with the manifest. It never opens the live DB.
- **Real restores are offline** (stop, replace, start; README). Swapping the database under a running server would
  break open connections, branch DBs and the WS hub, and an in-app restore button would be a one-click way to lose
  data. Site-level JSON restore (Phase 12) remains the in-app path.

### Closet mode

- Inventory › Closet. The QR scanner uses the browser's built-in `BarcodeDetector` (no bundled decoder); asset labels
  hold the device page URL, and `deviceIdFromQr` also accepts a bare id. Browsers without it (Firefox, desktop
  Safari) fall back to search. Camera access needs HTTPS or `localhost`, so on a LAN IP it works only behind TLS.
- Quick edits are limited to status and notes; anything bigger opens the device page.

### Implementation notes

- Chromium's `scrollIntoView` now returns a Promise. An arrow-function effect that returned it made React treat the
  Promise as a cleanup and crash on unmount; effects that call it use a block body.
- `Field` doesn't link its label to the input, so every input on the new pages has an `aria-label`.

### Seed

- A disabled "Home Assistant" webhook on the LAN for device, alert and backup events; assistant settings pointing at
  `http://ollama.lan:11434/v1` (disabled); the family page's contact line (page off). No tokens or share links: those
  are secrets the owner creates and copies once.

### Deferred

- SSE streaming for MCP and the chat; MCP resources and prompts.
- Per-view share links for Wi-Fi and Docs.
- Mounting SMB/NFS from inside the app.

## After Phase 17

### Mesh maps (Z-Wave and Thread)

- **One link model for all three meshes.** Integration links gain `protocol` (zigbee, zwave or thread) and the
  quality each mesh reports: Zigbee LQI (0–255), Z-Wave RSSI (dBm), Thread link quality (0–3). The UI shows the native
  unit ("LQI 220", "−61 dBm", "LQ 2/3") rather than mapping them onto one made-up scale, which would suggest a
  precision none of them has.
- **IoT map:** reported links are a new `radio` edge kind, dotted and coloured per protocol, labelled with the
  quality. They're added by the map route from every integration's latest data and only between devices already on
  the map. They don't feed the layout (`layout: false`): the plan's pairings decide where devices sit, and radio links
  change from one sync to the next, so letting them move the map would make it jump. The plan's pairing edges stay,
  so the map shows planned against reported side by side.
- **Z-Wave has routes, not neighbour tables.** Z-Wave JS reports each node's last working route (LWR) and
  next-to-last (NLWR) to the controller: node → repeaters → controller. Each hop becomes a link. The RSSI shown for a
  hop is `repeater_rssi[i]` for hops into a repeater and the route's `rssi` for the last hop, so it's approximate
  (Z-Wave JS doesn't report every hop's RSSI in both directions); values outside −128…−1 (its "not available"
  codes) are dropped. Only the LWR is drawn; the NLWR is kept in the bundle for later.
- **Getting Z-Wave routes:** `zwave_js/subscribe_node_statistics` is the only read that returns them. The agent
  subscribes, takes the first event (sent straight away), and unsubscribes. A node that sends nothing within five
  seconds is noted and the rest of the Z-Wave fetch is skipped, since a timed-out read leaves the connection unsafe to
  reuse. Each node counts against the existing sub-request cap (300).
- **Thread needs the border router's REST API.** Home Assistant doesn't expose Thread neighbour tables, but the
  OpenThread Border Router does (`GET /diagnostics`, `GET /node`; port 8081 in the HA add-on). It's off unless the
  new `otbrPort` option is set. The agent reads it on the same address it already resolved for HA, over plain HTTP and
  **without** HA's token, since the OTBR REST API takes none and shouldn't receive one. Routers link through
  `Route.RouteData` entries with a nonzero link quality (both directions, keeping the lower); sleepy children come
  from `ChildTable`.
- **Matching Thread nodes to devices** needs Matter diagnostics (`matter/node_diagnostics`), which give each Matter
  device's extended address (`mac_address`). The border router itself is matched through `/node` to the HA device
  with an `otbr` identifier. Routers that can't be matched are counted in a note rather than guessed at.
- **Untested against live systems.** The formats come from the Z-Wave JS, Matter server and ot-br-posix sources and
  docs; the fixtures in `shared/src/integrations.test.ts` follow them. Pasting the responses (Integrations › paste)
  lets a mismatch be seen and reported without an agent.
- **Seed (mesh):** ha-green is also the border router; the Nanoleaf bulb and the Eve plug are Thread routers, the Eve
  reaching the border router through the bulb (LQ 2/3). There's no Z-Wave device in the demo plan, so Z-Wave is
  covered by unit tests only.

### Encrypted app backups

- **Passphrase from `BACKUP_PASSPHRASE`, never stored.** A passphrase kept in the database would sit inside every
  backup it protects. The setting is only an `encrypt` switch; it can't be turned on while the variable is empty, and a
  scheduled backup with encryption on but no passphrase fails loudly rather than quietly writing plaintext. One fixed
  variable name (not a configurable one, as the assistant's API key has) keeps the setting from pointing at other
  secrets in the environment.
- **AES-256-GCM, key from scrypt** (N=2^17, r=8, p=1: 128 MiB, a fraction of a second per backup). Node's built-in
  crypto, so no new dependency. The salt, IV and scrypt parameters are in a 40-byte header that's authenticated as
  additional data, and decrypting refuses parameters that would make scrypt eat the machine. The ZIP is encrypted
  whole, so file names and the manifest's row counts are hidden too.
- **Restore test** decrypts in memory with the same variable; downloads are the encrypted file as-is. A real restore
  decrypts with `server/dist/decrypt-backup.js` (in the image), which writes to a file or to stdout so the host can
  redirect it without volume permission trouble, then follows the plain ZIP steps. Encrypting the ZIP after building it
  keeps the restore path identical for both kinds.
- Existing plain backups stay as they are and still test and restore; turning encryption off again is allowed.

### Mesh health checks

- Four lint rules (category IoT) read the integrations' last sync: weak link, chokepoint, battery device behind a
  router that can go dark, and reported-versus-planned mismatch. The graph work is a pure function in
  `shared/src/mesh-health.ts`; the rules in `server/src/lint/mesh.ts` are the only ones that need the database as well
  as the snapshot, so they register with the full lint context. A sync publishes an entity event, so the report
  refreshes after every sync.
- **Thresholds:** Zigbee LQI under 80, Z-Wave RSSI under −85 dBm, Thread link quality 1 (of 3). Vendors and forums
  disagree on exact figures; these sit where links usually start dropping messages. A weak link is a warning only when
  it's some device's only path to the hub; a weak link with other paths is info.
- **Hubs** are the roots of the plan's pairing chains plus devices of type `iot_hub`. A mesh with no hub among its
  reported devices gets no reach checks: guessing the hub would invent chokepoints.
- **Chokepoint:** a router whose removal cuts devices off from every hub. Warning at three or more devices, info
  below, since one sensor behind one router is normal in a small home.
- **"A plug that gets switched off" is not the risk it sounds like:** a smart plug keeps powering its own radio when its
  relay is off, so it keeps routing. The real risk is a bulb on a wall switch, which loses power entirely. The rule
  flags battery devices whose only path runs through a light (an HA `light.` entity) or through a router whose
  entities are all unavailable right now. The integration parser now keeps each device's HA entity domains for this.
- **Mismatch** flags a different protocol than planned (warning), a device on a mesh with no IoT details (info), and a
  planned hub the device can't reach over the reported links (warning). A device routing through a router other than
  its planned hub is normal mesh behaviour and is not flagged.
- **Seed:** the bedroom bulb is now a ZHA router, and the battery front-door sensor reaches the coordinator only
  through it at LQI 62: a weak-link warning, a battery-path warning and a chokepoint. The Nanoleaf bulb is a
  chokepoint for the Eve plug on Thread. The demo now has 23 planted findings.

### Link history

- Each sync that carries mesh links records one sample per reported link pair in `mesh_link_samples` (site, both
  devices, protocol, time, value in the mesh's own unit: Zigbee LQI, Z-Wave RSSI in dBm, Thread link quality 0–3).
  Agent metrics have their own rollups, but those rows are keyed by agent, and a radio link belongs to two devices, so
  it gets its own small table. Samples are kept 90 days and pruned hourly; the rows cascade when a device is deleted.
- Only pairs matched to plan devices are kept: an unmatched neighbour has no device page to show it on.
- **Trend:** the median of the last day against the median of the first day of the window (7 days by default).
  Medians, so one bad sync (a microwave, a closed door) doesn't make a trend. "Worse" means a drop of at least 30 LQI,
  6 dB or one Thread step; under two days of history the trend is "too new".
- The device page's Live data tab shows a Radio links card (sparkline, current value, trend). The API is
  `GET /integrations/devices/:id/mesh-history?days=` (1–90), thinned to at most 200 points per link.
- A fifth IoT rule, `iot.mesh-link-worsening` (info), names links that got worse this week, e.g. "Zigbee link A ↔ B
  fell from LQI 130 to LQI 62 this week".
- **Seed:** seven days of hourly samples; the bedroom bulb ↔ front door link slides from about 130 to 62, the rest
  wobble. The demo now has 24 planted findings.

### WireGuard VPN planner

- **Where it lives:** Network › VPN, with two new tables (`vpn_tunnels`, `vpn_peers`) that go through `mutate()` like
  everything else, so they get audit, search, branches and the timeline. The old WireGuard _service_ on the firewall
  stays: it says what runs there; the tunnel says how it's planned.
- **The tunnel in the policy matrix:** WireGuard on OPNsense/pfSense is its own interface, so firewall rules treat it as
  a zone. The tunnel names a VLAN that stands for that zone (the demo adds "VPN", VID 80, with the tunnel's subnet).
  This keeps one source of truth for what's allowed: the matrix. A VLAN is used rather than a new zone concept so the
  matrix, access profiles and Core Services need no changes.
- **What "can reach" means:** the firewall applies the zone's row to every peer alike, while each peer's plan lists what
  it should reach. A VLAN the zone may reach but the peer doesn't list is a warning ("is that intended?"), one finding per
  peer naming every such VLAN. A split tunnel's own routes don't make this safe: the peer controls its config, so the
  firewall is what counts. The fix is to narrow the zone row or add per-peer rules on the firewall (by tunnel address).
  A listed VLAN the policy denies is a warning too.
- **Other checks:** tunnel subnet overlapping a LAN (error; a subnet in the zone VLAN or with exactly the tunnel's range is
  the tunnel itself), peer address outside the tunnel, reserved, the server's own or reused (error), another house's LAN
  overlapping ours, the tunnel or another site's (error: the classic two-houses-on-192.168.1.0/24), DNS servers not routed
  into a peer's tunnel or blocked by the policy (warning), a full tunnel into a zone without internet (warning), no
  tunnel VLAN to check against (info), and no UDP port forward for the listen port under Security › Exposure (info).
- **Addresses:** the server takes the first usable address; peers get the next free one unless one is given.
- **Configs and keys:** wg-quick format. Private keys are never stored or asked for; the config says
  `<sam-phone private key (kept in: …)>` using the credential reference. Public keys are not secret and may be stored
  (validated as a 32-byte base64 key; a private key has the same shape, so the form says "public key only"). Names are
  stripped of line breaks before they go into config comments, so a name can't inject config lines. Preshared keys
  aren't modelled.
- **Seed:** "Home VPN" on fw-01 (10.0.80.0/24, DNS on Pi-hole), with sam-phone (split: Trusted, Servers), work-laptop
  (full: Trusted, Servers, IoT) and parents-house (another site with 192.168.178.0/24 behind it, reaching Servers for
  photo backups). The VPN row allows IoT, so the phone and the parents' house each get an "is that intended?" finding.
  The demo now has 26 planted findings.

### Handover pack

- **Separate from the Network Bible:** the Bible stays the fuller reference. The handover pack is shorter, written for
  someone who has never opened the app, and adds what the Bible lacks: floor-plan snippets, light meanings and where the
  passwords are kept. Both share the "internet is down" and "who to call" sections (now exported from `shared/docs.ts`),
  so they can't drift apart.
- **Restart order** comes from the power-loss playbook's boot stages, but stops at the network tiers: a house-sitter needs
  the internet back, not the NAS. A note says the later steps are only for when everything lost power.
- **Light meanings** are a new `lights` list on each device (light, looks like, means, "all fine" flag). The "all fine"
  row is what the restart table shows under "Ready when". Devices with none fall back to a generic line for their type.
- **Where things are:** each floor gets an SVG snippet of its room outlines with numbered markers matching the tables.
  A device's position comes from the device, then its rack, then the middle of its room. The same SVG is drawn in the
  PDF (svg-to-pdfkit) and the preview, so they match.
- **Never a password:** the pack has fields for where passwords are kept, not for passwords. Its own notes are refused
  (400) if they look like a secret ("password: …", a PIN, a long key), using the same check as wiki pages plus a few
  phrases. Per-device locations come from the existing credential reference field.
- **Settings** (intro, password locations, notes, guest Wi-Fi on or off) are a per-site setting, not audited, like the
  other docs settings. The demo says passwords are in "the Vaultwarden family vault".

### New-device checklist

- **What opens one:** approving a host from discovery and creating a device from an integration proposal (Home
  Assistant and the rest) set `devices.onboarding` (source, label, date, steps done). Anyone with edit rights can open
  one for any device from its action menu. It closes itself once every step that applies is done, or by hand.
- **Steps that apply:** VLAN and address only for devices with an IP of their own (not Zigbee, Z-Wave, Thread, BLE
  or 433 MHz devices behind a hub); cloud or local for IoT, cameras, recorders, TVs and printers; default password
  for devices with an admin login (the same list as the hardening check); firmware for everything but passive gear.
- **"The usual approval flow":** the same shape as integration proposals. Answers are turned into changes on the
  server (`onboardingChanges`, pure, in shared), shown with what they do, and applied only when ticked, each in its
  own audited transaction. The server recomputes the changes from the answers when applying, so a stale preview
  can't apply something that no longer fits. Branch-aware: on a plan branch the changes land on the branch.
- **VLAN and address together:** moving VLAN means a new address, so a move is one change that releases the old
  addresses and, for a fixed address, adds the next free one outside the DHCP pools (or the one typed in, checked
  against the subnet, the gateway, the pools and other devices). On DHCP no address is invented: the device gets one
  from the new VLAN. On the same VLAN, a fixed address keeps one outside the pool (changing its kind) or replaces a
  pool lease. Moving also says to connect it to an SSID or switch port on that VLAN; ports and SSIDs aren't changed.
- **Suggestions:** cameras and recorders on a Cameras VLAN, IoT, TVs and printers on IoT, servers on Servers,
  network gear on Management, computers and phones on Trusted (falling back by role when the plan has no such VLAN);
  a DHCP reservation for things others connect to, DHCP for clients.
- **Recording, not doing:** the app can't change a password or flash firmware. "Changed" marks the default-password
  hardening check as passed (with where the login is kept, checked for anything that looks like a password);
  "not changed yet" marks it failed and the step stays open. Firmware records the installed and newest versions;
  if they differ the step stays open until it's updated. An answer that matches the plan is a change with nothing
  to do: applying it ticks the step.
- **Cloud or local** sets the IoT details' cloud dependency and local control, creating them (Wi-Fi for IoT devices,
  Ethernet otherwise) for a device that had none. It doesn't add firewall rules; the policy matrix stays the one
  place for those.
- **Seed:** cam-backyard has an open checklist from "Home Assistant"; the suggestions move it to Cameras with a
  reservation.

### Wi-Fi survey

- **Readings are plan rows.** `wifi_readings` (floor, optional room, x/y on the plan in mm, band, dBm, optional AP,
  SSID, BSSID, survey name, time, source) go through `mutate()` like everything else, so they are audited, searchable,
  branch-aware and in backups. Clearing a survey deletes its rows in one transaction.
- **CSV import is preview first.** The server parses (`parseSurveyCsv`, pure, in shared) and returns every row with
  its problems; nothing is saved until Import. Columns are matched by common header names (location/room/place,
  signal/rssi/dbm, x/y with m/cm/mm/ft from the header or guessed from the size, band/frequency/channel, bssid,
  ssid). A row without x/y goes to the middle of the named room. Positive signal values are taken as negative dBm.
  The AP comes from an exact BSSID, else the same first five octets if only one AP matches (radios often add one to
  the last octet), else the AP's name. **I couldn't check WiFiman's export columns offline**, so the importer leans
  on aliases and the preview rather than a fixed format; a file it can't read says which column it's missing.
- **What is fitted:** one factor per wall material that scales its table loss (`loss × (1 + factor)`), and one
  offset per band for everything the model doesn't know (AP transmit power, phone antenna, furniture). Ridge
  regression on prediction errors, pulling each value toward 0 (no change), so a material crossed by few readings
  barely moves. A material needs at least 10 dB of crossings in the readings to get a factor, and a fit needs at
  least 3 readings. Factors are clamped to −0.8…+1.5 and offsets to ±15 dB, so a bad reading can't turn a wall
  into a mirror or a brick into a vault. The fit always starts from the table losses, not the current calibration,
  so re-fitting doesn't compound.
- **Applied on demand, per site.** The fit is shown (each factor, RMS error before and after) and stored as a site
  setting only when someone with edit rights clicks Apply. The heatmap, coverage, AP moves and the 3D view then use
  it; Reset deletes the setting.
- **Shown next to the prediction, not blended in.** The floor plan draws each reading as a dot in the measured
  signal's colour with the measured and predicted values, and the panel says how far off the predictions are on
  average. Interpolating readings into the heatmap would hide where the model is wrong.
- **Seed:** an 18-reading "Walkthrough 2026-12-14", generated from the demo plan with drywall 40 % and concrete
  30 % lossier than the table and 5 GHz 3 dB weaker, plus small deterministic noise, so the fit has something real to
  find.

### Phone app and offline copy

- **Two halves.** A service worker keeps the app (HTML, scripts, styles, fonts, icons) so it opens with no
  connection; the data comes from TanStack Query's own cache, saved to IndexedDB with `dehydrate` and restored with
  `hydrate` before the first render. Pages read their data the way they always do, so no page has an offline
  version to keep in step. No new dependency: the service worker is a hand-written script and a 30-line Vite plugin
  fills in the build's file list and a content hash as its version (Workbox would be most of a megabyte of tooling
  for the same thing).
- **What's kept:** the answers behind the device page (detail with ports, IPs, connections), the device list, racks
  and their elevations, patch-panel maps, rooms, floors, links, the site list, display settings and who you are.
  Not the audit log, security, monitoring, backups or anything else: the ask was the pages needed at the rack. A
  sync fetches all of it for the open site (four requests at a time), so pages never opened still work; after that,
  kept answers are saved as they arrive (live updates refresh them), and a full sync runs on start, reconnect and site
  switch when the copy is over ten minutes old.
- **Per browser, opt-in, on when installed.** Plan data in a browser's storage shouldn't appear on a shared desktop
  because someone once opened the app there, so a normal tab keeps nothing until asked. The installed app (display
  mode standalone) is on by default, because that's the phone this is for. Share links and the kiosk and family
  pages never keep anything. Logging out, the session ending (any 401) and turning it off delete the copy. There
  are no secrets to leak: the plan has none (credential references only).
- **Main only.** A branch's answers share query keys with main's, so the copy is only saved on main in the present,
  and isn't restored when the browser last had a branch open for that site.
- **Offline means read-only.** `can('editor')` is false while offline, so the edit controls go; mutations fail at once
  (`networkMode: 'always'`) rather than being queued and sent later, because an edit replayed hours afterwards over
  someone else's changes is worse than one that never happened.
- **"Offline" includes a server that doesn't answer.** The phone may have Wi-Fi with no route to the server (the
  network being fixed). A request that never reaches the server marks the app offline and a health check every ten
  seconds brings it back. Page loads wait three seconds for the server before opening the saved app. The live socket
  waits for the connection instead of retrying (and logging an error) every few seconds.
- **A new build drops the copy** (its version is in the copy), since a page may expect a different answer shape; the
  next sync refills it.
- **HTTPS is required for install and offline start** (browsers only run service workers on secure origins, and
  `localhost`). The app doesn't terminate TLS itself; the README points to a reverse proxy, and the page says so when
  it isn't on HTTPS. Over HTTP the copy is still kept and used once the page has loaded.
- **Icons** are the favicon's house on a full-bleed square, rendered to PNG (192, 512, a maskable 512 with the mark in
  the safe zone, and a 180 Apple touch icon) and committed, so the build needs no image tooling.

### Home Assistant add-on

- **One image, two starts.** The add-on is the normal image with a different command (`node server/dist/addon.js`),
  built from the published image (`build.yaml`), so there's one thing to test. It's amd64 only: the owner's Home
  Assistant runs on a PC, and an emulated arm64 build would make each release take far longer. The entry reads
  `/data/options.json`, maps the options to the usual environment variables, chowns `/data` to the node user and drops
  root before starting the server: the Supervisor starts add-ons as root and owns the folder.
- **Who's trusted.** The ingress path and `X-Remote-User-*` headers are believed only from the Supervisor's proxy
  address (`INGRESS_PROXY`, set by the entry to 172.30.32.2) and only with a path in the Supervisor's format. The same
  headers from anyone else (including through port 8080) are ignored, so they can't be used to sign in.
- **Home Assistant users become HomeNet users** (`ha:<id>`, display name kept in step, a random password nobody knows)
  so the audit log, roles and disabling work as for anyone else. The default role is owner because the panel is
  admin-only (`panel_admin: true`); the `ha_users_role` option lowers it. A disabled `ha:` user is refused.
- **Cross-site check under ingress.** The page's origin is Home Assistant's, so the usual Origin check would refuse
  every change. Through ingress, writes instead need the app's own `X-HomeNet-Client: 1` header, which a page on another
  site can't add to a cross-origin request without a CORS preflight HomeNet never grants.
- **First-run setup is refused on the direct port** in the add-on, so whoever reaches port 8080 first can't make
  themselves the owner. HomeNet accounts for the direct port are made by an owner on the Users page.
- **The base path comes from the server.** The app is built with relative asset URLs, and the server writes the
  ingress path into the page's `<base>` tag (sent `no-cache`). The router, API client, websocket and hand-built links
  read it from there (`lib/base.ts`), so one build serves both `/` and `/api/hassio_ingress/<token>/`. The live
  websocket now uses the user the auth hook found, instead of looking up the session cookie again.
- **What doesn't work in the sidebar.** Extensions' frames are sandboxed with an opaque origin, so they can't carry
  Home Assistant's ingress cookie: they're for the direct port. The service worker is off under ingress (Home
  Assistant's frontend owns that scope). Links that leave the browser (agents, kiosks, share links) use `public_url`, or
  this host on port 8080.
- **Backups are cold.** Home Assistant stops the add-on while it copies `/data`, so SQLite is never copied mid-write.
- **A separate public add-on repository.** The store install needs a public repository and a public image, and this
  source repository stays private. So [homenet-addons](https://github.com/TheScissorsGuy/homenet-addons) holds only
  what Home Assistant reads, generated from `homeassistant/` by `pnpm addon:sync` (one source of truth, no hand edits
  there). The image is public; it contains the built app, not this repository. `pnpm addon:local` covers anyone with
  the source but no published image: a local add-on that Home Assistant builds on the device.

### Portable app

- **A zip with Node.js inside, not an installer.** Unzip, double-click `HomeNet.cmd`: no admin rights, nothing
  registered, removed by deleting the folder. It ships the official Node.js 22 binary (downloaded from nodejs.org and
  checked against its SHA-256 list) and the same server, app and agent files as the Docker image, in the same layout.
- **Built on Linux for Windows.** better-sqlite3 13 ships every platform's binary in its package, and argon2 has one
  package per platform, so the build keeps only the target's and fetches the target's argon2 package. It deletes
  better-sqlite3's `build/` folder, which holds a binary compiled for the build machine and would be loaded first. It
  fails if any native binary but the target's two is left. Dependencies are deployed hoisted, because zips extracted on
  Windows lose symlinks.
- **Data in the user's app-data folder** (`%LOCALAPPDATA%\HomeNet`), so an update is "replace the folder" and can't
  lose the plan. A `data` folder next to the launcher switches to keeping it there, for a USB stick.
- **One copy at a time.** Starting it again finds the running copy (by its health check) and opens the browser. If
  another program has port 8080, it takes the next free port up to 8099 and says so; a port set in `homenet.env` is
  never changed silently.
- **Listens on the network** (as in Docker) so phones, agents and kiosks work. Windows asks once through its firewall
  prompt, and `HOST=127.0.0.1` in `homenet.env` keeps HomeNet to the PC. First-run setup happens in the browser the
  launcher opens, so the person at the PC creates the owner.
- **Unsigned.** SmartScreen warns the first time; the readme says how to get past it. Signing needs a code-signing
  certificate, which is the owner's to buy; it belongs with the desktop app.
- **Tested on real Windows in CI.** This repo's dev box is Linux, so the Portable workflow unzips the Windows build on a
  Windows runner, starts it, and checks health, the data folder, the app page, first-run setup and the second-start
  path. The Linux build is checked here with the full browser test suite.
- **Then a desktop app (Electron)**, below.

### Desktop app

- **Electron shows HomeNet; plain Node.js runs it.** The installer carries the portable build, and the app starts its
  `node.exe` on `portable.js` as a child process, as `HomeNet.cmd` does. The server keeps the same tested native
  binaries (better-sqlite3 has no Electron prebuilds in its package, so running it inside Electron would mean
  rebuilding it per Electron version), a server crash can't take the window down, and the data folder, settings, port
  and "already running" logic are the portable app's, so the two share data and never both run. Cost: about 80 MB for
  a second runtime in a 515 MB install.
- **IPC, not signals or log scraping.** Windows can't send a child process SIGTERM, so the desktop app asks the
  launcher to shut down over Node's IPC channel (it closes the database cleanly), and kills it only after 10 s. The
  launcher also stops when the channel closes, so a crashed desktop app can't leave a server holding the port. The
  launcher reports `ready`, `already-running` or `error` the same way, so the window shows the real reason a start
  failed.
- **Closing the window hides it to the tray.** HomeNet is a server for phones, agents and kiosks as well as a window,
  so the window closing shouldn't stop it. The first time, a notification says it's still running. Quit is in the tray
  and the menu (Ctrl+Q). Without a tray (some Linux desktops), closing quits.
- **Local-first inside the window too.** The window may only load from the HomeNet server it started (HTTP and its
  websocket); every other request is cancelled. Links to other sites open in the default browser, and same-site pop-ups
  open as app windows. Permissions are limited to what the app uses (clipboard, camera for QR scanning, full screen,
  notifications) and only for HomeNet's pages. Spellcheck stays on only where it uses the system's dictionaries (Linux
  Electron would download them). No auto-update, which would call out to a server, and no crash reporting. The window
  runs sandboxed with context isolation and no Node.js access, and needs no preload script: the start-up page's
  buttons are `homenet-desktop://` links that the main process handles.
- **127.0.0.1, not localhost, in the window**, because `localhost` can resolve to IPv6 first on Windows while the
  server listens on IPv4.
- **Per-user one-click NSIS installer.** No admin rights, installs to the user's own Programs folder, and uninstalling
  leaves `%LOCALAPPDATA%\HomeNet` alone. Squirrel (electron-winstaller) isn't used, so its install script is turned off.
- **Built and tested on Windows in CI.** electron-builder needs Windows tools to stamp the icon and version into the
  .exe, so the installer is built on a Windows runner from the Linux-built portable zip. The job installs it silently,
  drives the installed app through Chromium's remote-debugging port with Playwright (its Electron launcher attaches
  Node's debugger to the main process, which crashes Electron on Windows; started normally the app is fine) (`desktop/test/smoke.mjs`: first-run page, health, data folder, a request to
  the internet refused, second start hands over, `--quit` stops it and the server) and uninstalls it. `--quit` goes to the
  running copy over Electron's single-instance channel, and is also there for scripts and future updates. Here, the Linux build passes
  the same smoke test under Xvfb, plus the crash page, Try again, and joining a running portable copy.
- **Unsigned for now.** Code signing needs a certificate, which is the owner's to buy; until then SmartScreen warns on
  first install, as it does for the portable zip. macOS (which needs signing and notarisation) is deferred.
- **The Electron package's download is skipped on install.** electron-builder downloads the Electron build it packages,
  so `pnpm install` doesn't fetch a second copy, and the Docker image's install leaves the desktop package out.

## Network Sheet

- **What "Network Map layout with services and VLANs" means here.** The Map already draws the topology, so this is
  its companion: documentation rather than wiring. One page with a card per VLAN listing every device on it (address,
  model, services), and panels for the internet connection, core services, Wi-Fi and remote access. It's made to be
  printed and taped up in the network closet or put in the handover folder.
- **Where a device goes.** The VLAN of its first static IPv4 address (else any address); a device with no address uses
  its access port's VLAN, or the switch port it plugs into. The rest (mesh radios, the modem on the WAN side, devices
  not set up yet) go on a "Not on a VLAN" card instead of being hidden. Patch panels, wall plates and keystones are
  cabling, not network, and are left off; retired and spare devices too. Planned devices are drawn dashed and can be
  hidden.
- **Services sit on the box they run on.** A container in a VM on a host is listed on the host, because that's the
  address someone will look for.
- **The server gathers, the browser lays out.** `/network-sheet` returns the plan facts; `shared/netsheet.ts` groups
  and draws them, so the page's options are instant and the same SVG goes to the screen, PNG and the print presets
  (which add the title block). Cards are packed into columns, each into the shortest, so the page stays compact.
- **No secrets.** Wi-Fi security type but never the passphrase; ISP name, plan, speed and support number but not the
  account number; VPN tunnel and peer count but not keys. A test checks the response carries none of those fields.
- **Always drawn light.** It's meant for paper, so the page shows the printable version rather than following the app
  theme.

## Guided First Plan

- **Built from what's already there.** VLANs come from the §7.3 starter template, the switch, PoE, AP and UPS numbers
  from the Part Picker's sizing assistant, parts and typical prices from the built-in generic catalog, and the
  firewall rules from the starter policy. The plan is a starting point to edit, not a separate model.
- **Every choice says why.** Each VLAN and part line carries its reason, and the reasoning list shows the arithmetic, so
  someone new to networking learns what each piece is for.
- **VLANs by need.** Management and Trusted always; Servers with self-hosting; IoT with any smart devices; IoT-NoInternet
  when some must stay offline or there are lots; Cameras with cameras or a doorbell; Guest when asked. Each gets
  `10.0.<vid>.0/24`, gateway `.1` and a DHCP pool `.100–.250`, the same scheme as the demo.
- **Switching for homes.** One 8-port PoE switch while the PoE fits, plus an unmanaged 8-port desk switch when the
  wired devices need more ports (up to 16 in all); past that a 24-port PoE switch. A 24-port switch for seven devices
  would add about $300 for room most homes never use. Cameras record to an NVR unless there's a NAS to record to.
- **Cabling estimate.** One run per AP and camera and for three in four wired devices (the rest sit by the switch),
  ~15 m each plus 4 m per extra floor, plus 10% waste. A patch panel past six runs.
- **AP spots.** With rooms drawn on a floor, the APs are spread along its longer side and named after the room each
  lands in (a spot between rooms moves to the nearest one). It's a first guess; the heatmap is where to check it.
  Without a floor plan, the page gives the per-floor count and mounting advice.
- **Budget cuts.** Over budget, optional lines (own modem, UPS, NAS, cabinet, tools) are suggested for leaving out,
  biggest first, until it fits; then "balanced" instead of "performance"; then splitting it into projects.
- **Prices are estimates.** They're the catalog's typical prices, not live quotes (no outbound calls), and the page
  says so. US dollars, matching the owner's market.
- **Creating is additive.** VLANs that exist (by VID) and policy cells that are set are left alone; the build is new
  each time. Previewing needs no rights; creating needs Editor. The answers are kept per site so the page reopens
  where it was left.

## Camera & NVR planner

- **One row per camera.** `camera_views` is keyed by the camera's device id (like `iot_details`) and goes when the
  camera does. A camera without a row still shows, with a default view facing up the plan and its catalog resolution,
  flagged "aim not set".
- **Heading is a compass on the plan.** 0° is up the drawing, 90° to the right, so it matches what you see rather than
  real north.
- **Sight lines are 2-D.** One ray per degree across the field of view, each stopped by the first wall; doors, windows
  and openings are gaps in the wall, so a camera sees through them. Hits within 150 mm are ignored so a camera mounted on
  a wall isn't blocked by it. Mounting height, tilt, light and glare aren't modelled, and the page says so.
- **Range means "faces still clear"**, default 12 m, not the furthest the camera picks up anything.
- **Coverage on a 500 mm grid** inside each drawn room. Blind spots are the unseen cells in rooms a camera partly sees,
  and in outdoor areas (where people come and go); a room no camera points at isn't covered in crosses.
- **Bitrate estimate.** About 1 Mbps per megapixel at 15 fps in H.265, 1.7× that in H.264, and frame rate counting
  as (fps/15)^0.8. A typed bitrate wins. Motion recording uses the share of the day it records, default 20%.
  Storage is in drive-sized GB (10⁹ bytes) and drives are counted at 8 TB, with "more for a mirror".
- **Recorders** are NVRs, NASes, servers, hypervisors, mini PCs and SBCs (a Pi can run Frigate) on the same site. Channel
  and bay limits come from the catalog specs when the device is linked to a catalog item.
- **VLAN and PoE from the plan.** The VLAN is the one of the camera's first address's subnet; the feed follows the
  camera's cable through patch panels and wall plates to the first active port and reads that port's PoE flag.
- **Floor Planner layer** is a toggle (`?cameras=1`) next to the Wi-Fi heatmap, read-only; the numbers are on
  Security › Cameras. Saving needs Editor.

## Bandwidth planner

- **A tree from the router.** Cable traces between active ports (through patch panels and wall plates) are walked
  breadth first from the router that faces the modem/ONT; a second path between the same switches is treated as a
  spare (as spanning tree would). The modem/ONT cable is the internet connection, measured against the ISP contact's
  plan speeds, not a LAN link.
- **Wi-Fi without data.** Nothing records which AP a device joins, so a device with no cable whose type can be wireless
  is put on the nearest AP on its floor (else the first AP). Zigbee, Z-Wave and Thread devices go through their hub and
  aren't counted. Phones and laptops are rarely in a home inventory, so the page takes counts of them per type, shared
  evenly round the APs; the demo has 4 phones, 3 laptops and a tablet.
- **Busy-time load = Σ peak × share busy, but at least the biggest single device**, capped at everything at full peak.
  The expected value alone would average one 4K stream down to 15 Mbps; the floor keeps it at 25 where the TV's port
  is concerned. Camera streams to the recorder are always on and go only as far as the paths from camera and recorder
  meet.
- **Profiles are busy-evening guesses** (4K stream 25 Mbps, desktop 100 Mbps because downloads take what they get,
  video calls a few Mbps each way), editable per site and stored in settings; "Defaults" puts them back.
- **AP capacity is one number** (600 Mbps by default): what a Wi-Fi 5/6 AP realistically delivers to all its clients
  together, up and down sharing the airtime. Radio standard, channel width and signal strength aren't modelled.
- **Unknown port speeds count as 1 Gbps** and say so. Thresholds: 70% warns, 100% is over.

## Backup internet planner

- **Connections are their own table (`wan_links`)**, not more fields on the ISP contact: a backup often has no
  contact (a prepaid 5G plan, a phone hotspot), and one contact can sell two lines. Each points at the device it comes
  in on (modem, ONT, router), which is how its UPS is found. With no rows yet, the main connection is read from the
  first ISP contact and the modem/ONT so the page is useful at once; editing it saves it.
- **Three scenarios, four outcomes.** ISP down, power out, both; each is online, slower (the backup covers less than
  the busy-evening demand from the bandwidth planner), needs someone to switch (manual failover), or offline. "Slower"
  is a share of demand, not a judgement of the speed.
- **Battery runtime is the weakest link.** In a power cut the internet lasts as long as the shortest idle runtime of the
  UPSes behind the connection's device, the router, the active switches and the APs. One of them on no UPS means
  offline at once; an unknown runtime (a UPS without capacity data) leaves the time unknown rather than guessed.
  If the main modem has no UPS but the backup's device does, the power scenario falls back to the backup.
- **DNS counts as the internet.** If a device that answers DNS (from Core Services) has no UPS, the power scenario is
  offline even with the line up: to the household, names that don't resolve look like no internet. The demo's Pi-hole
  is on a surge-only outlet, so the demo shows this.
- **Data allowance from the month's use.** Days on a capped backup = cap ÷ (monthly use ÷ 30). The use is the main
  connection's "data used" field (the ISP's app shows it); when it's empty, a typical US household's 600 GB a month.
  Busy-time Mbps would overstate a day's use many times over, so it isn't used for this.
- **Area outages are notes, not maths.** Fiber and cable usually survive a local power cut if the ONT/modem has power;
  cell towers usually have batteries. These are shown as notes per connection type; nothing is fetched to check.
- **Demo:** FiberNet on the ISP modem (on the UPS, 450 GB a month) and a planned 5G router as a manual backup with a
  100 GB allowance and no UPS, which brings up three recommendations: automatic failover, the UPS for the 5G router
  and the UPS for the Pi-hole.

## Subscriptions & renewals

- **Own table, not contacts.** Contacts already carry a renewal date, but a household has many more plans than
  contacts, and most (streaming, cloud storage) have no support number worth keeping. A subscription can point at a
  contact and at the device it's for.
- **Internet is counted, not entered twice.** Connections with a cost on Network › Backup Internet are added to the
  totals as read-only rows (renewal = the ISP contact's contract date); the subscription categories leave out
  "internet" and the form says where it goes. A connection whose device is still planned isn't paid for yet and isn't
  counted.
- **Money as a monthly figure.** Yearly ÷ 12, quarterly ÷ 3, weekly × 52 ÷ 12, in whole cents, USD (the household is
  in the US). The year total is the month × 12. Trials, paused and cancelled plans stay out of the totals; trials show
  as "would add".
- **Renewal dates roll forward.** An auto-renewing plan whose stored date has passed has renewed: the next date is
  worked out by whole cycles from it, keeping the billing day (the 31st goes to the 28th in February and back to the
  31st in March), so nobody has to update dates every month.
- **What reminds, and what doesn't.** A reminder (lint finding → alert under the bell → notifiers) goes for a free
  trial ending, a quarterly or yearly renewal within the plan's reminder window (default 7 days), anything that won't
  renew by itself (a domain) coming up or lapsed, and a trial that ended with no decision. Monthly and weekly charges
  that renew by themselves don't remind (that would be several alerts a month for everyday plans); they're in the next
  30 days' list. Reminders are "info" until something has lapsed, then "warning".
- **Checks are suggestions, never automatic:** a plan for a device that's retired or a spare, two active plans in a
  category where that's usually a forgotten one (cloud storage, backup, VPN, music), a plan with no cost, and a
  yearly/quarterly or non-renewing plan with no date.
- **"Paid with" is a name.** It's for "which card is this on?" ("Joint Visa"); the API refuses anything with six or
  more digits in a row, so a card or account number can't be saved by mistake. The manage/cancel link is opened by the
  browser only; the server never fetches it.
- **Demo:** ten plans covering each case: a yearly smart-home plan renewing in 5 days, a domain that lapses in 20
  days, a VPN trial ending in 3, two cloud-storage plans, a router add-on for the retired router, and a cancelled one.

## Deals

- **Price checks are opt-in, owner-only and narrow.** They're the only internet calls the server makes by itself, so
  they're off by default (also in the demo), only the Owner can turn them on, and the page says what that does. Only
  the product pages someone added as watches are fetched, each at most once per interval (24 hours by default, 6 hours
  at the shortest), one at a time a few seconds apart, with an honest User-Agent, no cookies, a 15 s timeout and the
  first 3 MB of the page.
- **No reaching into the LAN.** A watch URL must be http(s) with no user name or password. Its host is refused if it's
  a local name or a private, loopback or link-local address, again after DNS (a public name pointing at 10.x is
  refused), and again on each of at most three redirects, which are followed by hand. So a watch can't be used to make
  the server call the router's admin page.
- **Reading the price: schema.org only, no scraping per shop.** JSON-LD Product/Offer data first (including @graph,
  AggregateOffer's lowPrice and priceSpecification), then microdata, then Open Graph product tags. These are what shops
  publish for search engines, so it works across shops without per-shop rules that break. A page without them, or one
  that blocks automated requests (403), is recorded as an error with the reason; prices can still be typed in on the
  catalog item.
- **USD only.** The household is in the US. A price with no currency is taken as USD; a page priced only in another
  currency is an error rather than a wrong number.
- **One price history: the catalog's.** A check adds a catalog price row for that store only when the price changed,
  so Part Picker and builds see the same history, and nothing grows by one row a day for an unchanged price. Watches
  and prices are global (like the catalog) and live on main only.
- **Stats from the history:** the latest price and the change from the one before, the lowest ever, the 90-day high
  (and how far below it today is), and the typical price (the median of the last 180 days). "Lowest seen" needs at
  least two prices.
- **The target alert** (under the bell, through the notifiers) is raised once per price: checking again at the same
  price doesn't repeat it, even if someone resolved it by hand; it resolves itself when the price goes back above the
  target, the target changes, or the watch is turned off or deleted.
- **Bill check is all typed in.** There's no list of providers' prices to fetch, and no such list would be right for a
  given address. An offer names what it replaces (a subscription, or else the dearest active bill in its category,
  internet connections included). The first-year saving counts only the promo months (at most 12) and takes off the
  upfront cost; past the promo it assumes today's price. The headline adds the best live offer per bill. Notes say when
  an offer is slower than the connection now, costs more, is ending within 14 days, or has expired (still listed,
  not counted). The offer's link is opened by the browser only.
- **Demo:** two watches on homelab parts with a few months of hand-typed prices (the shops are example.com and
  example.net, which never answer) and four offers: a cheaper four-line phone plan, the ISP's loyalty price, a slower
  cable promo with an install fee, and an expired music plan.

## Insurance report

- **What counts:** active and spare devices. Planned ones aren't owned yet, retired ones are gone; patch panels, wall
  plates and keystones are part of the building, which the policy covers separately. Spares are listed with their
  quantity, valued from the catalog when they're linked to an item.
- **Two figures, no depreciation.** "Price paid" is what was recorded on the device. "Replacement cost" is today's
  catalog price (USD) for the linked catalog item, else the price paid. Most US home policies pay replacement cost;
  working out actual cash value is the insurer's job and depends on the policy, so the report doesn't guess it. Items
  with no value are counted and called out, because they make the totals low.
- **Claim-ready** means a serial number, a value, and at least one receipt or photo. A missing purchase date is
  listed but doesn't count against it: the receipt carries the date.
- **Receipts are device attachments.** Devices became an attachment owner (alongside projects, BOM lines, journal
  entries and floors) instead of a new table. The files live in the data volume like the others and are removed when
  the device is deleted. They're attached from the report itself.
- **Policy details** (holder, insurer, policy number, a cover note) are a site setting, printed on the cover. A policy
  number isn't a secret, but no account numbers or logins are asked for.
- **Formats:** the PDF uses the printed-guide layout (summary, by room, a table per room, spares, still to record); the
  CSV has one row per item for the insurer's spreadsheet. Both are built on request and never sent anywhere.
- **Demo:** serial numbers and prices on the closet gear, the TV, the desktop and a camera, the two access points
  linked to the generic Wi-Fi 6 catalog item (so their value comes from the catalog), and policy details. Receipts
  aren't seeded (they're files), so the demo starts at 0% claim-ready.
- **Fixed along the way (Deals):** the settings change took the schema's `.partial()`, which keeps defaults, so
  changing "how often" switched price checks back off. Settings changes now go through the existing `toPatch()`
  helper, which drops the defaults, as the other settings routes do.

## Family problem reports

- **Where:** a "Something not working?" button on the family page (`/status`). It's on by default but only appears
  while the family page itself is on, which stays off until the owner turns it on; Settings › Kiosk & Family has a
  switch to hide it.
- **The only public write.** Anyone on the LAN who can open the family page can send a report, so the endpoint takes a
  problem from a fixed list (no internet, slow, Wi-Fi, one device, something else) plus three short optional fields
  (where, name, note; 60/40/300 characters, 4 KB body), and is limited to 3 reports per address every 15 minutes and 20
  an hour for the whole house, in memory. The reply says only that it was received, never anything about the
  incident. The visitor's address isn't stored; it's only used to match their device, as the family page already does.
- **A report is an incident.** Reports land in the existing incident log rather than a new inbox, so they get the
  downtime and time-to-resolve stats. A report of the same problem within 2 hours of an open family incident joins it
  (adding the reporter's device), so three people saying "no internet" make one incident with three reports. A
  different problem opens its own incident.
- **One alert per incident**, not per report, warning severity with source `family:report`, so the bell, notifiers and
  `alert.raised` webhooks fire once. Closing the incident (setting its end time, e.g. "Resolved now") resolves it.
- **First look:** the incident's cause starts as a note from what the family page showed at that moment ("the
  internet line was up: look at their device or its Wi-Fi first"; "the monitor agrees: …"), and that snapshot is kept
  with each report. The owner overwrites the cause with the real one.
- **The name is remembered** in the browser (localStorage) so the next report is quicker; nothing else is kept on the
  phone.
- **Demo:** a closed incident from last week with two joined reports (Sam and Alex, Wi-Fi upstairs) and its fix.
  Seeded as plain rows, like the other demo incidents, so it adds no audit entries.

## Security advisories

- **Sources are files first.** CISA's Known Exploited Vulnerabilities (KEV) catalog as its JSON file, or a vendor CSV
  with flexible column names (vendor, product, affected, fixed, severity or CVSS score, exploited, title, url). A KEV
  import replaces the previous KEV catalog (entries CISA dropped go); CSV imports add or update. The daily KEV
  download (one GET of `cisa.gov`'s fixed feed URL, nothing sent about the network) is off until the owner turns it
  on, per the no-outbound-by-default rule. NVD and vendor APIs aren't queried: they'd need per-device lookups that
  reveal the inventory.
- **Advisories are global** (about products, not sites) and stored straight from the import: thousands of KEV rows
  would flood the audit log and search. Dismissals are ordinary audited entities. All advisory routes are main-only,
  like Deals: they're about the real devices, not a plan branch.
- **Matching:** vendor names are normalised (company suffixes, punctuation, a few aliases such as UBNT → Ubiquiti);
  the product must match the device's model or OS name (short names like "U6+" only exactly); "Multiple Products"
  style entries match on vendor alone and are only ever "check". The installed version is the device's firmware
  field, else the version in its OS string ("OPNsense 25.7"). Affected ranges accept `<`, `<=`, `>`, `>=`, `=`,
  `A - B`, `7.14.x`, with alternatives split by `||`, `;` or `,`. Active, planned and spare devices are matched;
  retired ones aren't.
- **Two outcomes, no guessing:** _affected_ when the version is in range or below the fix; _check_ when it can't be
  told (no version recorded, or KEV, which lists no versions). Devices outside the range or past the fix aren't
  listed. False positives are dismissed per device with a reason (patched, not affected, risk accepted).
- **Alerts:** one per in-use device, not per advisory, so a big KEV import can't bury the bell: for affected matches,
  or "check" matches of an exploited advisory that names the product. Error severity when an affected one is
  exploited or critical, else warning. They follow firmware edits, dismissals and imports, and resolve themselves; an
  alert resolved by hand comes back on the next change, since dismissing is how a match is silenced.
- **Not in the security score yet:** the score is about configuration; advisories are shown beside it on the device's
  Security tab instead.
- **Demo:** four made-up advisories (ids `DEMO-…`, titles marked "demo advisory") so nothing passes for a real CVE:
  RouterOS below the fix (sw-core affected), U6+ (one AP past the fix, one with no firmware), an exploited camera flaw
  with no versions (one camera dismissed as not affected), and a vendor-wide TP-Link notice.
- **Fixed along the way:** the Family reports commit failed CI on a type error in the limiter's constructor (it took
  the `as const` literal type). The local gate missed it because `pnpm -s` hid tsc's output and a pipe hid the exit
  code; the gate now checks exit codes.

## Gas prices extension (US)

- **An extension, not a core feature**, as asked. It's bundled with the examples and offered on Connect › Extensions,
  not installed. Installing it asks for `network` (high risk) and `location`.
- **Source: Google's Places API (New)**, `fuelOptions` on gas stations. It's the one sanctioned API with US pump
  prices; GasBuddy has no public API, and scraping its pages would break their terms. It needs the user's own Google
  Maps Platform key with the Places API (New) turned on. Google bills it at its Enterprise rate after a monthly free
  allowance, so results are kept 30 minutes by default (`cacheMinutes`) and a grade change reuses them. Requests
  carry a field mask asking only for id, name, address, location and fuel prices.
- **Nothing is sent until you press a button.** No scheduled job. With no key in the environment it fails before any
  request, with a message saying which variable to set.
- **Location goes through the app.** The frame is sandboxed with an opaque origin and can't use the Geolocation API.
  A new bridge call, `location.get`, is answered by the app (never the server) for an extension with the new
  `location` permission. The browser asks the user, and the app rounds the position to 3 decimals (about 110 m)
  before the frame sees it. Browsers share a position only over HTTPS or on localhost. Over plain http on the LAN it
  says so, and you type a ZIP code or town instead: that's a Text Search, and has no distances.
- **Keys come from the environment, not settings (§1).** A manifest `credentials` entry names a text setting holding an
  environment variable's name. Settings validation accepts only `HOMENET_EXT_[A-Z0-9_]+` there, so a pasted key, or
  `SESSION_SECRET`, is refused. `host.fetch` adds the header for the first allowed host only (not across a redirect to
  another host) and replaces the value with `***` in the reply's body and headers. The extension process never has
  it. The secret-looking-text check alone would have let a raw `AIza…` key through, which is why the name check exists.
- **The saving per fill-up** = (reference price − station price) × gallons − (extra miles × 2 ÷ mpg) × station price.
  Searching by position, the reference is the nearest station with that grade. Searching by place there are no
  distances, so the reference is the dearest listed and no driving cost is taken off; the page says so. Distances are
  straight-line, not road miles, so a real trip costs a little more than shown. Prices older than 3 days are flagged.
- **The price log** (up to 200 entries, kept in the extension's own storage) works without a key. It accepts `3.299`,
  `$3.29` and the pump's `3.29 9/10`. Dates can't be in the future, and it shows the cheapest of each grade in the last 7
  days.
- **No `<form>`** in the page: the frame sandbox has no `allow-forms`, so a submit is blocked before any handler runs
  (the e2e test caught it). Noted in extensions/README.md for extension authors.
- The UI kit gained input, select, label and `.form-row` styles (`.form-row`, not `.row`, which an example already
  uses). It also gained `homenet.location()`, and `host.fetch` takes a `credential` option.
