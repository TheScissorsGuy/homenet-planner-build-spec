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
- **Plan branches are overlay change sets** (`plan_branches`, `branch_changes`). `mutate()` already takes a `branchId`. Anything
  other than `main` returns 501 until Phase 10.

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
