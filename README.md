# HomeNet Planner

A self-hosted, local-first app to **design, build, document, secure and run** a home network.
Everything runs on your LAN: no cloud services, no telemetry, no CDNs, and no outbound calls at runtime unless you
turn on an opt-in feature (notifiers, extensions with network permission, Deals price checks, the KEV advisory
download), all off by default.

> **Status: all 17 phases built.** Working today: app shell with every workspace, global search, sites, floors,
> rooms and racks, devices (wizard, ports and cabling, clone, move with impact preview, decommission), services
> (nested host tree, dependencies, exposure), audit log and history, and local accounts with roles. Phase 2 adds IPAM
> (subnets, address grids, DHCP pools, next free IP, calculator, carving planner, IPv6 readiness), VLANs with a starter
> template, the VLAN×VLAN policy matrix with per-device exceptions and schedules, effective access per device, switch
> port faceplates with bulk VLAN edits, and a plan linter (57 rules as of Phase 12) shown on Overview → Issues, the dashboard and device
> pages. Phase 3 adds the network map: top-down, physical, logical L2/L3 and IoT mesh views with ELK auto-layout, saved
> manual positions, collapsible containers, filters, Issues and Path overlays, and SVG/PNG/draw.io/Mermaid export plus
> large-format printing. Phase 4 adds the component catalog (22 categories with typed specs, a seed pack of generic
> parts plus homelab models marked "verify specs", JSON packs, price history, side-by-side compare) and the Part
> Picker: builds with quantities, room/rack/VLAN placement, live totals (cost, power, heat, energy, PoE, ports, rack U,
> weight, cable, UPS runtime), a 14-rule compatibility engine with one-click fixes, a sizing assistant, upgrade mode
> (diff against what you own), clone/compare, and Markdown/CSV/print export. Phase 5 adds Projects: a status board with
> spend per year, and per project a BOM with purchase tracking, actual cost and receipts, a budget view, tasks as a
> checklist or Kanban with dependencies, a timeline (Gantt) of tasks and deliveries, notes and a journal in Markdown
> with photos, "send build to project", and an install flow that turns received parts into Inventory devices
> pre-filled from the catalog (leftovers to Spares). Phase 6 adds the Floor Planner: walls with materials, doors,
> windows and room outlines on every floor, a traced image or PDF calibrated from one known distance, placement by
> drag and drop (inventory or a project BOM), cable runs routed through risers, conduits and ceiling paths with
> computed lengths (path + drops + climbs + slack + termination, rounded up) next to measured ones, conduit and riser
> fill checks, reach and near-power warnings, layers, a cable schedule with CSV, a materials take-off that pushes to a
> project BOM, and SVG/PNG/print export. Phase 7 adds the Rack Builder (front, rear and side elevations, drag from
> inventory, a build or the catalog, accessories such as blanks and cable managers, collision/depth/weight checks,
> running U, weight, power and BTU/hr totals, a patch panel mapper, SVG/PNG/print export), the Cabling page (one
> cable table shared with the Floor Planner, inline labels, label sheets for printing, one-ended and unlabeled checks),
> Power & UPS (outlet mapping, battery vs surge-only outlets, UPS load and runtime estimate, critical gear without a
> battery, energy cost per device/rack/VLAN/project with optional time-of-use), Spares (stock, minimums, the devices
> each would replace) and Lifecycle (age, warranty, EOL, planned replacement, reminders, replacements added to a
> project BOM). Phase 8 adds Wi-Fi: SSIDs mapped to VLANs, bands, security and APs (with a check that each AP's
> uplink carries the SSID's VLAN), per-AP radios (channel, width, power), a channel planner that keeps APs that hear
> each other apart, a printable guest Wi-Fi QR card made in the browser, and in the Floor Planner a coverage heatmap
> per band (path loss with wall attenuation by material), room coverage, weak spots, suggested AP moves, channel
> overlap warnings and an optional 3D stacked-floor view. Phase 9 adds Security: an exposure audit (port forwards,
> tunnels, UPnP, DMZ and public services, each with an owner, reason and review date, plus public services nothing
> records), "who can reach X?" access paths with the hops and the rule that allows each source, hardening checklists
> per device type (answered from the plan where it can be), scores per device, VLAN and site with the reasons (on the
> Overview too), a MAC allowlist that raises an alert for unknown MACs from a pasted lease or ARP table, a certificate
> tracker (public PEM read locally, private keys refused) with expiry warnings, firmware current vs latest (typed in;
> nothing is checked online), a CIS-style home baseline mapped to evidence with custom frameworks and Markdown/CSV
> export, and alerts in the top bar (acknowledge, resolve, auto-resolve). Phase 10 adds plan branches (a copy of the
> whole plan to try changes on, picked in the top bar; diff against main with per-row conflict resolution; merge; a
> migration planner that orders the changes with dependencies and rollback steps, as Markdown or as project tasks),
> the timeline scrubber (the plan as it was at the end of any past day, read-only, rebuilt from the audit log), and
> templates for devices, VLAN sets, racks, builds and projects. Phase 11 adds Docs: a wiki of Markdown runbooks
> (templates such as "How to restore the NAS", `[[Page]]` links with backlinks, `[[device:nas-01]]` links that put the
> page on the device's Wiki tab, search), a site-wide journal (and a device Journal tab), contacts & vendors with
> account references (passwords refused), plan speeds and renewal reminders, Standards (naming rules checked on the
> Issues page, the diagram legend, cable colours, conventions), the Network Bible (a plain-English emergency guide PDF
> built from the plan on every download), label sheets for common Avery sizes (asset labels with a QR code to the device
> page, cable labels for both ends, patch panel labels, guest Wi-Fi cards), and print presets (Letter, A4, Tabloid, A3,
> poster, tape-to-the-rack) with a title block, date, plan revision and legend for the map, floor plan, rack and Part
> Picker report. PDFs are made on the server with pdfkit and a bundled font. Phase 12 adds Import / Export: a full JSON
> backup of one site or all (with uploaded files) and a restore that always adds the site alongside, never over, what's
> there; device import from nmap XML scans and DHCP lease files (dnsmasq, ISC, Kea, or plain MAC/IP/name lines), matched
> by MAC, IP, then name, with a per-row create/update/skip choice; CSV import with a guessed, editable column mapping
> and per-row errors; exporters for Markdown docs, a devices CSV that round-trips, an Ansible inventory, NetBox CSVs
> and Mermaid; and config generators for dnsmasq, Pi-hole, a hosts file, MikroTik RouterOS, OpenWrt UCI and
> OPNsense/pfSense, each previewed file by file before you copy or download it. Network › Core Services shows who
> answers DNS, DHCP, NTP and routing for each subnet, what each provider runs on, whether it's on a UPS and what breaks
> if it stops, and the device wizard can suggest a name from the naming standard. Phase 13 adds Extensions: install
> one from a zip or a folder after approving the permissions it asks for, then enable/disable, configure, update or
> uninstall it (keeping or deleting its data) on Connect › Extensions. An extension can add pages, device tabs,
> dashboard widgets, palette commands, map overlays, lint rules, exporters, change-event hooks and scheduled jobs. Its
> backend runs in its own sandboxed Node process (no files, no network, no child processes; a crash disables it, the app
> keeps running) and its UI in sandboxed frames that reach the plan only through the app. There's a typed SDK, a
> `create-extension` scaffold, hot reload from a dev folder, and three examples: devices per VLAN, DNS hygiene (a lint
> rule plus an Unbound generator) and the opt-in price lookup. Phase 14 adds the monitoring agent: a single Go binary
> for Linux and Windows (amd64/arm64, Raspberry Pi included) that you pair with a one-time code on Connect › Agents and
> install with one command from this server. It signs every request with its own Ed25519 key, reports CPU, memory,
> disks, temperature, traffic, ports, services, containers, certificates, a NUT UPS and backup freshness, and proposes
> device changes you approve as a diff. Operations › Live Monitor shows status, charts and alerts; WAN / ISP shows
> uptime, latency, loss, outages and speed tests from the opt-in WAN probe; agents run iperf3 and traceroute tests on
> request; the map gains live status, link utilization, traceroute and throughput overlays; and alerts can go to ntfy,
> Gotify, a webhook or email (all off by default), with an optional Prometheus endpoint. Phase 15 adds control and
> operations. An agent can act only when its host's own `actions.json` allows it **and** an owner turns on "Allow
> control": reboot, shutdown, Wake-on-LAN, restarting a named service or container, or a pre-approved script by id,
> each re-checked on the host and recorded in the audit log. Agents can sweep private LAN ranges (ping, mDNS, ARP);
> unknown hosts land in Connect › Discovered hosts for approval. Operations › Config Backups pulls configs from
> switches, routers and firewalls through a LAN agent over SSH, HTTPS or a local file, with credentials that stay in that
> host's `credentials.json` (the server stores only a reference name and the masked config), and shows versions,
> diffs and alerts for changes outside a maintenance window. Incidents & Maintenance logs outages (downtime, time to
> resolve) and schedules windows that mute alerts. The Power-Loss Playbook works out shutdown and boot order from
> roles and dependencies and runs as a checklist or through agent actions (UPS-triggered automation is off by
> default). Backups scores 3-2-1 coverage and flags gaps. Phase 16 adds Connect › Integrations for Home Assistant,
> OPNsense, pfSense, UniFi, Omada, Proxmox, Docker, SNMP/LLDP, Pi-hole, AdGuard Home, NUT and Uptime Kuma. A LAN agent
> fetches each system's fixed, read-only requests with a credential from its host's `credentials.json`, or you paste
> or upload the same responses. Nothing changes the plan until you approve it: new devices, VLANs, subnets, pools,
> reservations, SSIDs, services, IoT details and LLDP cables arrive as proposals you tick and apply (what a proposal
> needs is ticked with it). Firewall configs show drift against the policy matrix; Uptime Kuma monitors attach to the
> devices they watch and flag critical devices nothing watches. Mesh health checks on Issues flag weak radio links, chokepoint routers and battery devices stuck behind a bulb, and each sync keeps the links' quality so a device page shows a link that has been getting worse for a week. Network › VPN plans WireGuard remote access (peers, tunnel subnet, split or full tunnel), checks each peer's planned reach against the firewall policy, and generates configs with placeholders where the private keys go. Docs › Handover pack prints an "If I'm not around" guide for a partner or house-sitter: restart order, floor-plan snippets of where each box is, what the lights mean, who to call and where the passwords are kept (never the passwords). Inventory › New devices walks each device that turns up from discovery or an integration through a short checklist (VLAN, fixed address, cloud or local, default password, firmware); each answer becomes a plan change you tick before it's applied. Build › Guided First Plan asks a few questions about the home (floors, walls, internet, people, smart devices, cameras, budget) and suggests a starter network: VLANs with their subnets, how many access points and which rooms they go in, and a parts list with typical prices against the budget; one click creates the VLANs and a Part Picker build from it. Network › Bandwidth works out how busy the internet connection, each cable and each access point get at the busiest time of the evening, from a demand profile per device type, the camera streams and the household's phones and laptops, and points out the bottleneck (say, a TV on a 100 Mbps port, or an AP with too many devices). Network › Backup Internet records the main and backup connections and says what happens when the ISP goes down, when the power goes out and when both do: still online or not, how fast, how long on the UPS or the backup's data allowance, what stops working, and what would help (such as putting the DNS server on the UPS); the Power-Loss Playbook shows the power-cut part. Build › Deals watches part prices at the shops you name (history, the usual price, the lowest seen, an alert at your target price; checking the shop pages is off until the owner turns it on) and checks offers you've seen against what you pay now: the saving a month and over the first year, with notes for a short promo, a slower plan or an expired offer. Docs › Insurance Report lists the network gear for the home insurer (serial numbers, rooms, prices paid and replacement cost, with the receipts and photos attached to each device) as a page, a PDF and a CSV, and says what's still missing before a claim. Docs › Subscriptions lists every plan the household pays for with what it comes to a month and a year (internet included), the charges in the next 30 days, reminders under the bell when a free trial is about to charge, a yearly plan renews or a domain is about to lapse, and plans that look unneeded (one for a retired device, two cloud-storage plans). Security › Cameras shows what each camera sees on the floor plan and where the blind spots are, how much storage and bandwidth the recordings need on each NVR or NAS (and how many drives), and flags cameras off the camera VLAN, with internet access, without PoE or with nothing recording them. Network › Network Sheet puts the whole network on one printable page: a card per VLAN with each device's address, model and services, plus the internet connection, DNS and DHCP, Wi-Fi and remote access, with no passwords. Security › Advisories matches known vulnerabilities to your devices: import CISA's Known Exploited Vulnerabilities catalog or a vendor's CSV (or turn on a daily KEV download), and each device whose model or OS and installed firmware fall in an advisory's range is listed as affected, or as one to check when the version can't be told, with the fix and what to do; dismiss what doesn't apply, and affected devices get an alert under the bell. Network › Wi-Fi › Survey imports signal readings from a phone app's CSV (such as WiFiman) or typed in per room, shows them on the floor-plan heatmap next to the prediction, and fits the wall losses to them so later predictions get closer to what the house really does.
> Device pages gain a Live
> data tab (battery, Zigbee/Z-Wave/Thread mesh neighbours, DNS stats, UPS, monitors, automations, port counters), the map gains a blast
> radius overlay that counts Home Assistant automations, and NUT readings feed the power-loss playbook. Phase 17 adds
> the API and AI layer and the finishing touches: API tokens scoped by permission, signed webhooks on plan, alert and
> backup events, an MCP server that exposes the plan as tools, and a local AI assistant (Ollama or any
> OpenAI-compatible LAN endpoint) whose answers cite the objects they used and whose proposed changes land on a plan
> branch for review. Read-only share links (whole site or one view, with expiry), a kiosk page for a wall display or
> e-ink panel, a family status page on the LAN ("is the internet down?"), scheduled app backups to a folder or NAS
> share with retention and a restore-test button, and closet mode (big touch targets, QR label scanner, quick status
> and notes, port lookup). See [Connect, sharing and backups](#connect-sharing-and-backups) below,
> [SPEC.md](SPEC.md) §17 for the roadmap and
> [DECISIONS.md](DECISIONS.md) for why things are the way they are.

## Run it

```bash
docker compose up --build
```

Open <http://localhost:8080>. On first start it seeds a demo two-floor house and asks you to create the owner account.
Data (`homenet.db` and uploads) lives in the `homenet-data` volume. Updates run migrations automatically on boot.

Already run Home Assistant? Install the [Home Assistant add-on](#home-assistant-add-on) instead: no Compose needed.
No Docker at all? Install the [desktop app](#desktop-app-for-windows), or use the [portable app](#portable-app-for-windows):
unzip and double-click.

### Configuration

All config is environment variables, set in `docker-compose.yml` or a `.env` file next to it.

| Variable                 | Default            | What it does                                                                                   |
| ------------------------ | ------------------ | ---------------------------------------------------------------------------------------------- |
| `AUTH_DISABLED`          | `false`            | `true` skips login entirely; everyone is treated as Owner. Only for a trusted single-user LAN. |
| `SEED_DEMO`              | `true`             | Seed the demo house when the database has no sites. `false` starts with one empty site.        |
| `COOKIE_SECURE`          | `false`            | Set `true` when serving over HTTPS (e.g. behind a reverse proxy).                              |
| `BACKUP_PASSPHRASE`      | (empty)            | Passphrase for encrypted app backups. Never stored; see _App backups_.                         |
| `TRUST_PROXY`            | `false`            | Behind a reverse proxy, its IP or CIDR (comma-separated), or `true` for any. See _Privacy_.    |
| `LOG_LEVEL`              | `info`             | `trace` … `fatal`, or `silent`.                                                                |
| `PORT` / `HOST`          | `8080` / `0.0.0.0` | Listen address inside the container.                                                           |
| `DATA_DIR`               | `/data`            | Database and uploads. `DB_FILE` overrides the database path.                                   |
| `ALLOW_OUTBOUND_HOSTS`   | _(empty)_          | Comma-separated non-LAN hosts the server may contact. Empty means none (see _Privacy_).        |
| `CATALOG_DIR`            | `<app>/catalog`    | Folder of built-in catalog packs loaded on boot (see [catalog/README.md](catalog/README.md)).  |
| `UPLOAD_MAX_MB`          | `25`               | Largest attachment (receipt, photo, file) accepted, in MB. Files live in `DATA_DIR/uploads`.   |
| `EXTENSIONS_ENABLED`     | `true`             | `false` installs and lists extensions but never runs them.                                     |
| `EXTENSIONS_DEV_DIR`     | _(empty)_          | A folder of extensions under development: offered on Connect › Extensions and hot-reloaded.    |
| `EXTENSIONS_BUNDLED_DIR` | `<app>/extensions` | The examples offered (not installed) on Connect › Extensions. Empty offers none.               |
| `AGENT_DIR`              | `<app>/agent`      | Where the agent binaries (`dist/`) and install scripts (`scripts/`) are served from.           |
| `PUBLIC_URL`             | _(empty)_          | The address agents, kiosks and share links use, if not the one in the browser's address bar.   |
| `INGRESS_PROXY`          | _(empty)_          | Home Assistant add-on only (set for you): the ingress proxy's IP, trusted to sign users in.    |
| `HA_USERS_ROLE`          | `owner`            | Home Assistant add-on only: the role a Home Assistant user gets on their first visit.          |

The AI assistant's API key, if its endpoint needs one, is also an environment variable: you type the variable's
**name** on Connect › AI Assistant, never the key. App backups go to `DATA_DIR/backups` unless you set a folder.

### Accounts and roles

With auth on (the default), the first visit creates the **Owner**. The Owner adds users in Settings → Users & Sharing.

| Role   | Can                                                                    |
| ------ | ---------------------------------------------------------------------- |
| Viewer | Read everything                                                        |
| Editor | Read and change the plan                                               |
| Owner  | Everything, plus users, site deletion, display defaults and extensions |

Device credentials are **never stored**. A device has only a _credential reference_, a note such as
`Vaultwarden: Switch-Core` that says where the secret lives.

### Privacy

- All fonts, icons and scripts are bundled. The UI loads nothing from outside the server.
- The server wraps `fetch` and `http(s)` and blocks non-LAN destinations unless they're in `ALLOW_OUTBOUND_HOSTS`.
  `GET /api/v1/health` reports `outboundBlocked`, the number of attempts it has blocked.
- The end-to-end test fails if the browser makes any request outside the app's origin.
- **Agents** connect only to this server; it never connects to them. Their WAN probe and speed test contact the
  internet and are **off** until you turn them on per agent. Alert channels (ntfy, Gotify, webhook, SMTP) are off until
  you configure them; their tokens and passwords are read from environment variables you name, never stored. The
  `/metrics` endpoint for Prometheus is off by default and has no login when on. See [agent/README.md](agent/README.md).
- **Control** is off twice over: an agent does nothing but report until its host has an `actions.json` and an owner
  turns on "Allow control". Config backups never send a password, key or token to this server: the agent reads them
  from a `credentials.json` (mode 0600) on its own host, connects only to LAN addresses, pins the device's host key or
  certificate on first use, and masks secrets in the config before uploading it; the server masks again.
- **Security advisories** are imported from files. The optional daily KEV download is off until the owner turns it
  on; it is one GET of CISA's public JSON file and sends nothing about your network.
- **Integrations** follow the same rules as config backups. The server never contacts Home Assistant, a firewall or a
  controller itself. A LAN agent runs only each kind's fixed read-only requests, with a credential from its own
  `credentials.json`, pins the TLS certificate or SSH key on first use, and masks secrets before upload. The server
  masks again and keeps only the parsed result. An integration with no agent is paste-only.
- **Reverse proxies.** `X-Forwarded-For`, `-Host` and `-Proto` are ignored unless they come from a proxy named in
  `TRUST_PROXY`. Otherwise any client could choose its own address and slip past the login throttle or ask the
  family page about someone else's device.
- **API, webhooks and the assistant.** Webhooks and the assistant's endpoint must be LAN hosts (or in
  `ALLOW_OUTBOUND_HOSTS`); the assistant is off until an owner points it at a model and turns it on, and the demo
  webhook is seeded disabled. Tokens and share links are shown once and stored only as SHA-256 hashes; webhook signing
  keys are derived from `DATA_DIR/app.secret`, not stored. The family status page is off by default.
- Extensions can't reach the network either. One that asks for the `network` permission (shown as high risk when you
  install it) may fetch only from the hosts of the addresses you type into its settings, through the server.
- An extension's API key is never stored. Its settings name a `HOMENET_EXT_…` environment variable, and the server
  adds the value to the extension's requests to its allowed hosts. The extension never sees the key, and any echo of
  it in a reply is blanked out. Location (the `location` permission) is read by the app only when you press the
  extension's button, after the browser asks you, and is rounded to about 110 m.
- The **Gas prices** example (Build › Gas prices once installed) searches Google's Places API only when you press
  Search, and only with your own key in `HOMENET_EXT_GOOGLE_PLACES_KEY`. Without a key it sends nothing; its price
  log still works.

## Connect, sharing and backups

### API tokens

Connect › API & Webhooks makes tokens (`hnp_…`, shown once) with scopes **read** (Viewer), **write** (Editor),
**admin** (Owner) and **mcp**. A token never acts above its user's own role, can't make more tokens, and expires
after 90 days unless you choose otherwise. Send it as `Authorization: Bearer hnp_…`; the OpenAPI docs are at
`/api/docs`. With `AUTH_DISABLED=true` tokens aren't needed and bearer headers are ignored.

```bash
curl -H "Authorization: Bearer $HOMENET_TOKEN" http://homenet.lan:8080/api/v1/devices
```

### Webhooks

A webhook POSTs JSON to a LAN URL on the events you tick (`device.created`, `device.updated`, `device.deleted`,
`alert.raised`, `alert.resolved`, `lint.changed`, `project.status`, `branch.merged`, `backup.finished`). Failures
retry after 10 s, 1 min and 5 min; the page shows recent deliveries with a retry and a test button. Each request
carries `x-homenet-event`, `x-homenet-delivery`, `x-homenet-timestamp` and
`x-homenet-signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<body>">`, keyed with the webhook's secret (Copy
secret). To check it:

```js
const want = 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
const ok = crypto.timingSafeEqual(Buffer.from(want), Buffer.from(req.headers['x-homenet-signature']));
// also reject timestamps more than a few minutes old
```

### MCP server

`POST /mcp` speaks MCP over Streamable HTTP (JSON responses) with a token that has the **mcp** scope. Tools:
`search_plan`, `list_devices`, `get_device`, `network_summary`, `access_paths`, `blast_radius`, `lint_issues`,
`search_catalog` and `propose_changes`. Every result lists the objects it used. `propose_changes` needs an
Editor or Owner account and **only ever writes to a new plan branch**; review and merge it on Build › Branches. A
client config:

```json
{
  "mcpServers": {
    "homenet": {
      "type": "http",
      "url": "http://homenet.lan:8080/mcp",
      "headers": { "Authorization": "Bearer hnp_…" }
    }
  }
}
```

### AI assistant

Connect › AI Assistant talks to a model on your LAN: [Ollama](https://ollama.com) (`http://ollama.lan:11434/v1`) or
any OpenAI-compatible server (LM Studio, llama.cpp, vLLM). Nothing is sent anywhere else, and it's off until an owner
enables it. Models with tool calling use the same tools as MCP: answers link the devices, VLANs and pages they cite,
and a request such as "Plan a camera VLAN and give me a parts list" becomes a branch with a **Review branch**
button. In **auto** mode a model without tool support gets a packed summary of the plan instead; it can answer but
not propose changes. Try "Which IoT devices can reach the internet?" or "What breaks if the NAS dies?".

### Share links, kiosk and family page

- **Share links** (Settings › Users & Sharing): a read-only link to the whole site or one view (network map, racks, floor
  plan, devices or IP plan), with an expiry, revocable at any time. Visitors see a read-only shell and can call only the
  read endpoints that view needs.
- **Kiosk** (Settings › Kiosk & Family): a kiosk link opens `/kiosk`, a full-screen dashboard for a wall display
  (internet, Wi-Fi, health score, devices online/offline, alerts, UPS) that refreshes itself. Add `&eink=1` for a high-contrast,
  no-animation layout for e-ink panels.
- **Family page**: when turned on, `http://homenet.lan:8080/status` answers anyone on the LAN without a login, in plain
  words: is the internet up, is Wi-Fi OK, is _my_ device OK (matched by the visitor's IP), and who to ask.
  "Something not working?" lets them say what's wrong (and where, and who they are). It opens an incident on
  Operations › Incidents with what the page showed at the time, raises one alert, and joins further reports of the same
  problem to it; closing the incident clears the alert. Limited to a few reports per device; switch it off in
  Settings › Kiosk & Family.

### App backups

Settings › App Backup makes a ZIP of the database (an online SQLite backup), the uploads and a manifest, daily or
weekly at an hour you pick, keeping the newest N. Set the folder to a NAS share mounted into the container (e.g.
`- /mnt/nas/homenet-backups:/backups` in `docker-compose.yml`, folder `/backups`). **Restore test** unzips a backup
into a scratch folder, checks every CRC, runs `PRAGMA integrity_check`, applies migrations to the copy and compares
row counts with the manifest; it never touches the live database (it can run after every backup). To restore for
real, stop, replace, start. Download the ZIP (or take it from the backup folder), unzip it on the host into
`./restore`, then:

```bash
docker compose stop homenet
```

```bash
docker compose run --rm --no-deps -v "$PWD/restore:/restore:ro" --entrypoint sh homenet \
  -c 'rm -rf /data/homenet.db /data/homenet.db-wal /data/homenet.db-shm /data/uploads && cp -r /restore/. /data/ && rm /data/manifest.json'
```

```bash
docker compose start homenet
```

**Encrypted backups.** Set `BACKUP_PASSPHRASE` (a `.env` file next to `docker-compose.yml` works; don't commit it),
restart, and tick _Encrypt with BACKUP_PASSPHRASE_. Backups are then `homenet-….zip.enc`: AES-256-GCM with a key
derived by scrypt (N=2^17, r=8), the parameters and salt in a 40-byte authenticated header. The passphrase is read from
the environment and never written to the database, the backup or the logs. The restore test decrypts in memory, and
downloads stay encrypted. **Keep the passphrase somewhere other than the server**: lose it and the backups are
unreadable. To restore one, copy the `.enc` file next to `docker-compose.yml`, decrypt it to a plain ZIP from there, then
unzip and restore as above. `--user` lets the tool read the file whoever owns it, and the passphrase comes from the same
`BACKUP_PASSPHRASE` the compose file passes in:

```bash
docker compose run --rm --no-deps -T --user "$(id -u):$(id -g)" -v "$PWD:/in:ro" --entrypoint node homenet \
  server/dist/decrypt-backup.js /in/homenet-20260101-030000-abc123.zip.enc - > backup.zip
```

Migrations bring an older backup up to date on start. (Site-level JSON export/import lives on Import / Export.)

### Closet mode

Toggle closet mode in the top bar, or open Inventory › Closet on a phone. It has big touch targets, a QR scanner
for the asset labels printed from Docs (uses the browser's `BarcodeDetector`; on browsers without it, type the
name), quick status changes and notes, and a port lookup (pick the device, type a port name or number → what's on that port and where the
cable goes).

### Phone app and offline copy

Settings › Offline & Install puts HomeNet on a phone's home screen (the browser's install button, or Share › Add to Home
Screen on iPhone) and keeps a copy of every device with its ports, IPs and connections, every rack and patch panel,
and the rooms they're in, on that phone. With no connection (a basement with no signal, or the network you're fixing
being the one that's down) those pages still open, read-only, with an **Offline** chip in the top bar. The copy updates
while you use the app, and in full when it starts or reconnects (if the copy is over ten minutes old); it's on by default in the installed app and off in a
normal browser tab until you tick it. Logging out or turning it off deletes it. It's only ever of main, never a branch.

Browsers only install a site, and open it with no connection, over **HTTPS** (or on `localhost`). Put HomeNet behind a
reverse proxy with a certificate (Caddy, Traefik, Nginx Proxy Manager) and set `COOKIE_SECURE=true`. Over plain HTTP the
copy is still kept, but the app needs a connection to start.

### Home Assistant add-on

HomeNet installs from Home Assistant's add-on store and opens in its sidebar:

1. Settings › Add-ons › Add-on Store › ⋮ › **Repositories**, add `https://github.com/TheScissorsGuy/homenet-addons`.
2. Install **HomeNet Planner**, start it, and turn on **Show in sidebar**.

Home Assistant signs you in: each Home Assistant user who opens the panel gets a HomeNet user (`ha:<id>`) with the
add-on's **Role for Home Assistant users** (owner by default; the panel is admin-only). Data lives in the add-on's own
folder and goes into Home Assistant backups (the add-on stops for a moment while one is taken). The add-on's options
cover the demo house, that role, a public URL, the backup passphrase, the upload limit and the log level;
[the add-on's docs](homeassistant/homenet_planner/DOCS.md) explain each.

Port 8080 stays open for the things that can't go through Home Assistant: monitoring agents, kiosk and family pages,
share links and the phone app. There, people sign in with HomeNet accounts. Inside the sidebar, extensions' panels
don't show and the API docs are best opened on the port.

**Publishing it.** This source repository stays private. The public add-on repository,
[TheScissorsGuy/homenet-addons](https://github.com/TheScissorsGuy/homenet-addons), holds only what Home Assistant reads
(`repository.yaml`, its README and the `homenet_planner/` add-on), all generated from `homeassistant/` here. The add-on
installs the image `ghcr.io/thescissorsguy/homenet-planner:<version>`, which must be public too (GitHub › Packages ›
homenet-planner › Package settings › Change visibility). For a release:

1. Bump `version` in `homeassistant/homenet_planner/config.yaml` and the tags in `build.yaml`, and add a line to its
   `CHANGELOG.md`.
2. Commit, then push a `v<version>` tag here (or publish a GitHub release with that tag, or run Actions › Image › Run
   workflow, which takes the version from `config.yaml`). The **Image** workflow (`.github/workflows/image.yml`)
   builds the image for amd64 and pushes it. Wait for it to finish, so Home Assistant never offers a version it can't
   download.
3. `pnpm addon:sync ../homenet-addons` (a checkout of the add-on repository), then commit and push there.

Without a published image, `pnpm addon:local` writes a local add-on to `dist/ha-addon/` that Home Assistant builds on
the device: copy it into the `/addons` share and it appears under **Local add-ons**.

### Portable app (for Windows)

HomeNet as a program on a PC, without Docker: a zip with Node.js inside. Unzip it anywhere, double-click
**HomeNet.cmd**, and your browser opens HomeNet (a Linux build, with `homenet.sh`, is made the same way). The console
window shows the address, including the one phones and monitoring agents use; leave it open while you use HomeNet and
close it to stop. Starting it again while it's running just opens the browser.

- **Data** lives in `%LOCALAPPDATA%\HomeNet` (Linux: `~/.local/share/homenet`), so replacing the program folder for an
  update keeps it. Make a folder named `data` next to `HomeNet.cmd` to keep the data with the program instead (a USB
  stick).
- **Settings** go in `homenet.env` in the data folder, created on first start with the common ones explained; any
  variable from [Configuration](#configuration) works there.
- **Port**: 8080, or the next free one up to 8099 if another program has it (it says so).
- **First start on Windows**: the zip isn't signed, so SmartScreen asks (More info › Run anyway), and the firewall asks
  about Node.js: allow private networks for phones and agents, or cancel to keep HomeNet to this PC.

Build it with `pnpm portable` (Windows x64; add `--target linux-x64` for Linux) into `dist/portable/`. The **Portable**
workflow builds both, starts the Windows one on a Windows machine to check it, and attaches both to each `v*` release.

### Desktop app (for Windows)

The same HomeNet as the portable app, as an installed program with its own window and a tray icon. Run
`HomeNet-Planner-Setup-<version>-x64.exe` from a release: it installs for your Windows user only (no admin prompt) and adds
Start menu and desktop shortcuts.

- **Closing the window keeps HomeNet running** in the tray, so phones, agents and kiosks can still reach it. The tray
  icon opens it again, copies the address phones use, opens the data folder, turns **Start with Windows** on or off, and
  quits. Quitting stops the server cleanly.
- **Data and settings** are the portable app's: `%LOCALAPPDATA%\HomeNet` and `homenet.env` there, so you can switch
  between the two. Only one runs at a time: if the portable app is already running, the desktop app shows it (and
  leaves it running when you quit). Uninstalling never removes your data.
- **The window only talks to HomeNet.** Links to other sites open in your browser, and any other request from the window
  is refused. There's no auto-update or crash reporting; get new versions from the releases page.
- **`"HomeNet Planner.exe" --quit`** stops the running app and its server cleanly, for scripts.
- **First install:** the installer isn't signed yet, so SmartScreen asks (More info › Run anyway). The firewall
  question about Node.js is the same as the portable app's.

Build it with `pnpm desktop` (on Windows for the installer; on Linux it makes an unpacked app for testing) into
`dist/desktop/`. The **Portable** workflow builds the installer on Windows, installs it, runs
`desktop/test/smoke.mjs` against it, uninstalls it, and attaches it to each `v*` release.

## Develop

Requirements: Node 22+, pnpm 10 (`corepack enable`), and a C/C++ toolchain with python3 for better-sqlite3.

Install dependencies:

```bash
pnpm install
```

Start the API on :8080 (`AUTH_DISABLED` skips login during development):

```bash
AUTH_DISABLED=true pnpm --filter @homenet/server dev
```

In a second terminal, start Vite on :5173 (it proxies `/api` and `/ws` to the API):

```bash
pnpm --filter @homenet/app dev
```

`pnpm dev` runs both at once. Other scripts:

| Command                       | Does                                                                     |
| ----------------------------- | ------------------------------------------------------------------------ |
| `pnpm typecheck`              | `tsc` in every package                                                   |
| `pnpm lint`                   | ESLint (flat config)                                                     |
| `pnpm test`                   | Vitest unit and API tests (shared + server)                              |
| `pnpm build`                  | Build the SPA (`app/dist`) and the server bundle (`server/dist`)         |
| `pnpm e2e`                    | Playwright smoke test against the built bundle (run `pnpm build` first)  |
| `pnpm db:generate`            | Generate a migration after editing `server/src/db/schema`                |
| `pnpm seed`                   | Seed the demo data into `DATA_DIR`                                       |
| `pnpm create-extension <dir>` | Scaffold an extension (see [extensions/README.md](extensions/README.md)) |
| `pnpm pack-extension <dir>`   | Zip an extension folder for "Install from zip"                           |

To run the e2e test against a running container instead, use a fresh volume and set the base URL:

```bash
E2E_BASE_URL=http://localhost:8080 pnpm e2e
```

**CI** (`.github/workflows/ci.yml`) runs on every push and pull request: typecheck, lint, Prettier and the unit
tests; gofmt, vet, tests and the cross-build for the agent; the e2e suite against the built bundle; and a Docker build
that must start and answer `/api/v1/health`. CI downloads packages and Chromium; the app itself still makes no
outbound calls.

API docs (OpenAPI + Swagger UI) are at `/api/docs` once you're signed in.

## Architecture

```
app/         Vite + React SPA (TanStack Router/Query, Tailwind v4, Radix)
server/      Fastify API, SQLite via Drizzle, WebSocket live updates
shared/      Zod schemas, DTO types, enums, units, the Registry class (used by app and server)
sdk/         @homenet/extension-sdk: types, the frame UI kit (sdk/ui) and the scaffold/pack scripts (sdk/bin)
e2e/         Playwright smoke test
extensions/  The example extensions and the guide to writing one
agent/       The Go monitoring agent, its install scripts and README
catalog/     Built-in catalog packs (JSON), loaded on boot
```

### How a write flows

1. The client calls `POST/PATCH/DELETE /api/v1/...`. Fastify checks the session and role, and validates the body against
   the shared Zod schema.
2. The route's service function runs inside **`mutate()`** (`server/src/core/mutate.ts`), one SQLite transaction that
   - writes the row(s),
   - records an `audit_events` row per change (actor, before/after, changed keys, summary, and a `txId` grouping
     multi-row operations), and
   - updates the FTS5 search index.
3. After commit, the event bus publishes `{entity, id, op}`, and `/ws` pushes it to connected browsers.
4. The browser invalidates the matching TanStack Query caches, so every open tab updates live.
5. The lint engine hears the same events, re-checks the site after a 250 ms quiet period, caches the report and pushes a
   `{type: 'lint'}` event, so Issues and the inline banners refresh on their own.

Because every write goes through that one function, the audit log, History tabs, search and live updates come for free.
The lint engine (Phase 2), plan branches and the timeline (Phase 10) hook in there, and webhooks in a later phase will too.

**Which database a request uses.** `app.db` is a proxy to the database chosen for the current request (held in
AsyncLocalStorage by `core/dbctx.ts`): main; a plan branch, which is its own SQLite file selected by the
`x-homenet-branch` header; or a read-only copy of main as it was, selected by `x-homenet-asof`. Routes don't know the
difference. Accounts, settings, alerts, templates and the branch list itself always use main (`app.mainDb`).

### Major modules

**Server (`server/src`)**

- `config.ts`: env → typed config. This is the only configuration surface.
- `db/`: Drizzle schema for **every phase** (grouped by domain: place, catalog, build, inventory, network, power,
  security, docs, ops, system), the migration runner, and the demo seed.
- `core/mutate.ts`: the write choke point described above.
- `core/entities.ts`: the entity registry. It maps an entity type to its table, label, site, search document and URL,
  which lets audit, search and generic CRUD work for any table.
- `core/crud.ts`: generic list/get/create/update/delete routes for simple entities, built on `mutate()`.
- `core/auth.ts`: password hashing (argon2id), hashed session tokens, and the login throttle.
- `core/net-guard.ts`: the outbound-request guard.
- `core/advisories.ts`: security advisories: storing imports, the opt-in KEV download, matching per site and one alert per device.
- `core/pricewatch.ts`: Deals price checks (off by default): a safe fetch of the watched shop pages, the price history and the target alert.
- `core/search.ts`: FTS5 query building plus the search-provider registry.
- `core/registry.ts`: server extension points (lint rules, search providers, importers, exporters, event hooks).
- `extensions/`: the extension runtime. `manager.ts` installs, approves, enables and runs extensions and registers
  their contributions; `process.ts` runs a backend in its own Node process under the permission model, with call
  timeouts; `bootstrap.mjs` is that process's entry (it locks the network and relays calls); `host.ts` answers the
  extension's calls (plan, catalog, alerts, storage, fetch), checking its approved permissions. Routes are in
  `modules/extensions.ts`; frame files are served at `/ext/<id>/…` with a sandboxing CSP.
- `agents/`: the monitoring agent's server side. `keys.ts` holds the server's Ed25519 key (`DATA_DIR/agent-server.key`)
  and signature checks; `service.ts` pairs, authenticates, ingests reports (state, metrics, WAN samples, ARP
  sightings), hands out jobs, computes auto-fill and the live/series/WAN views; `monitor.ts` raises and clears alerts,
  rolls metrics up hourly and prunes them; `notify.ts` delivers alerts. Routes are in `modules/agents.ts`; the agent's
  own endpoints are `/api/v1/agent/*` (signed), downloads are `/dl/agent/*`. `ops.ts` (Phase 15) handles control
  actions, discovery results and the approval queue, config pulls and versions, maintenance-window muting, backup
  coverage and the power-loss playbook runs; its routes are in `modules/ops.ts` (`/api/v1/ops/*`).
  `integrations.ts` (Phase 16) queues `integration-fetch` jobs on schedule or on request, masks and parses the
  responses (or a paste) into normalized data kept in `integration_state`, never the raw responses. It reconciles them
  with the plan into proposals and drift, applies approved proposals through `mutate()` on main, and serves device
  facts, automations and UPS readings. Its routes are in `modules/integrations.ts` (`/api/v1/integrations/*`, plus
  `/api/v1/devices/:id/blast-radius`).
- `core/access-tokens.ts`, `core/webhooks.ts`, `core/status.ts` (Phase 17): API tokens (hashed, scoped), the
  webhook queue with signing and retries, and the kiosk and family status. Share links are checked in `app.ts` against
  each view's read allowlist. Routes: `modules/connect.ts`. `core/appbackup.ts` is scheduled app backups, retention,
  download and the restore test; `core/backup-crypto.ts` encrypts them and `decrypt-backup.ts` is the restore CLI.
- `core/plantools.ts` (Phase 17): the plan tools shared by MCP and the assistant. `propose_changes` creates a branch
  and replays each change through the REST API on that branch with a one-time, branch-bound internal grant, so the
  usual validation, audit and lint apply; any refusal drops the branch. `core/assistant.ts` is the OpenAI-compatible
  chat loop with tool calls, the packed-context fallback and citations; `modules/ai.ts` serves `/mcp` (JSON-RPC) and
  `/api/v1/assistant/*`.
- `core/ws.ts`: the authenticated WebSocket hub.
- `core/ingress.ts`: Home Assistant ingress: believes the ingress path and user headers only from the proxy's address,
  and makes (or updates) the `ha:<id>` user. `addon.ts` is the add-on's entry: options to environment, hand `/data`
  to the node user, drop root, start the server.
- `portable.ts`: the portable app's entry: picks the data folder, reads `homenet.env`, finds a free port (or the copy
  already running), starts the server and opens the browser. `portable/build.mjs` assembles the zip: Node.js from
  nodejs.org (SHA-256 checked), the server with flat dependencies and only the target's native binaries. Started by the
  desktop app with an IPC channel, it reports `ready` (with the address and data folder) and stops when asked or when
  the desktop app goes away.
- `desktop/`: the Electron app. `server.ts` runs the bundled Node.js on `portable.js` as a child process; `main.ts`
  owns the window, menus, tray, single-instance lock and quit; `urls.ts` decides which links stay in the window and
  which requests are allowed (only the HomeNet server). `scripts/dist.mjs` packages it around a portable build with
  electron-builder (NSIS installer on Windows).
- `core/snapshot.ts`: loads one site into indexed in-memory maps (devices, ports, links, VLANs, subnets, IPs, …).
  Lint rules, access analysis and faceplates read this instead of issuing their own queries.
- `core/topology.ts`: cable tracing. It follows a port's cable through patch panels and wall plates (front ↔ rear) to
  the active device at the far end, and reports the hops, link state and total length.
- `core/access.ts`: effective access per device. Precedence is exception > device override > matrix cell > default
  (allow inside a VLAN, deny between VLANs); internet access comes from the VLAN unless the device overrides it.
- `core/mapgraph.ts`: builds the map's semantic graph for each view from the snapshot: which VLAN container a device
  sits in, cable channels through patch panels, gateway and allowed-policy arrows, rooms and racks, IoT pairings.
- `core/catalog-packs.ts`: catalog pack import/export. Items are upserted by pack + key, and built-in packs reload
  only when their version changes.
- `core/build-report.ts`: assembles a build (lines with latest prices, the site's racks and VLANs, and for upgrade
  builds the owned devices) and runs the shared totals and compatibility engine on it.
- `core/cabling.ts`: where cable lengths come from. It finds where each run's ends are (a device's position, else its
  rack's), works out the computed length with the shared math, and `recomputeRuns()` rewrites only the lengths that
  changed. Every write that can move a run (a route, a device or rack, a floor or room height, a conduit, the cabling
  defaults) calls it in the same transaction, so a stored length is never stale.
- `core/rackpower.ts`: shared server logic for racks and power: device size and weight (falling back to the catalog),
  rack occupants and analysis, power feeds (outlet → UPS/PDU, plus PoE), UPS capacity and summaries, which UPS
  protects a device, monthly energy cost, and the passive-port helpers the cable checks use.
- `core/wifi.ts`: builds the Wi-Fi scene for a site from the snapshot (APs with their radios, saved or automatic
  defaults from the catalog bands, and mount height; walls with openings; floors and rooms), and finds which SSID
  VLANs an AP's uplink doesn't carry.
- `core/security.ts`: the security model over the snapshot: exposure views and unlisted public services, access paths
  (internet via exposures, VLANs and devices via effective access), hardening checks (auto answers from the plan, else
  the stored one), device/VLAN/site scores, certificate and firmware rows, and the home baseline's evidence.
- `core/alerts.ts`: turns lint findings that need a nudge (certificate expiry, warranty, EOL, replacement) and unknown
  MACs into alerts, one per cause, resolving them when the cause goes away. It runs after every lint report.
- `core/dbctx.ts`: the per-request database context and the routing `app.db` proxy.
- `core/tables.ts`: table metadata from the Drizzle schema (keys, foreign keys and their ON DELETE, entity type), used
  by the diff, the merge, the timeline and the audited cascades in `mutate()`.
- `core/branches.ts`: the branch store. A branch is two files in `DATA_DIR/branches` (the base it started from and the
  working copy, both made with `VACUUM INTO`); it computes the three-way diff (base, branch, main) row by row, replays
  a branch on main in one transaction in foreign-key order, and builds timeline copies (main with the audit events
  after a moment undone, newest first; the last three are kept).
- `core/lint.ts` and `lint/rules.ts`: the lint engine (cache, debounce, suppressions) and the 53 built-in rules, which
  register through the same `lintRules` registry extensions will use.
- `core/pdf.ts`: every PDF (pdfkit with bundled DejaVu fonts, no network): the print-preset page with title block and
  legend around a browser-drawn SVG (svg-to-pdfkit) or a paginated report table, the Network Bible, and label sheets
  with QR codes drawn as vector squares. Layout math (paper sizes, page layout, label grids) is in `shared/docs.ts`.
- `modules/*`: feature routes.
  - `place`: sites, floors, rooms, racks
  - `devices`: CRUD, clone, move and decommission with impact analysis
  - `interfaces`: ports and cables, with patch-panel faces
  - `services`: nested services and dependencies, with cycle checks
  - `auth`: setup, login, users
  - `network/vlans`: VLANs, usage summary, starter template
  - `network/ipam`: subnets, DHCP pools, IP assignments, next free, address check, IPv6 readiness
  - `network/policy`: the policy matrix, exceptions, schedules, access profiles
  - `network/ports`: port VLAN rules, faceplates, bulk VLAN edits
  - `lint`: the report and suppressions
  - `network/map`: the graph per view, and the saved layout (positions, collapsed containers) per site and view
  - `network/sheet`: everything the Network Sheet shows, gathered from the plan with secrets left out
  - `catalog`: catalog items, price history, packs (import, export, remove)
  - `builds`: builds and their lines, clone, report (totals + findings), Markdown/CSV export
  - `firstplan`: the guided first plan's preview, and creating its VLANs, subnets, policy and build
  - `bandwidth`: busy-time load per cable, access point and the internet connection, and the demand settings
  - `backupnet`: internet connections (main and backup) and the outlook for an ISP outage, a power cut and both
  - `subscriptions`: subscriptions and recurring bills, their totals, next charges, reminders and checks
  - `insurance`: the insurance inventory (page data, PDF, CSV) and the policy details
  - `deals`: price watches with their history and stats, the price-check setting (owner), a manual check, offers and the bill check
  - `cameras`: the camera plan (views, coverage, storage per recorder, VLAN and PoE checks) and saving a camera's aim and recording settings
  - `projects`: projects, BOM lines (purchase status, auto dates, CSV), send build to project, the install flow
    (devices pre-filled from the catalog, leftovers to spares), tasks with dependencies and reorder, journal
  - `floorplan`: the whole plan for a site in one read, walls (single and drawn as a polyline), openings, risers,
    power and ceiling paths, conduits, outlets, placement (the room comes from the point), cable runs and routes,
    cabling defaults, and the materials take-off with push to a project BOM
  - `racks`: rack accessories, the elevation (occupants, totals, issues), placement from inventory or the catalog
    (refuses anything that doesn't fit), patch panel maps and patching, and the cable table
  - `power`: the power summary (outlets, UPS load and runtime, PDUs, energy grouped four ways), power settings, UPS
    details, outlet batches, spares (with an atomic count adjust), lifecycle rows and replacements to a project BOM
  - `wifi`: the Wi-Fi view (SSIDs, APs and radios, conflicts, scene), SSIDs, radios per AP (validated per band and
    regulatory domain), the channel plan and applying it, and Wi-Fi settings
  - `wifi-survey`: survey readings (CRUD, CSV preview and import, clear by survey name), the survey view (each
    reading against the prediction, the current and suggested calibration), and applying or resetting the calibration
  - `devices/onboarding`: the new-device checklist (open ones, a device's steps and suggestions, preview the
    changes some answers make, apply the picked ones each in its own audited transaction, open or close by hand)
  - `network/vpn`: WireGuard tunnels and peers (next free address on create), the VPN view with each peer's routes
    and the checks, and the server and peer configs as text files
  - `security`: exposures (CRUD, mark reviewed), access paths, scores and per-device checklists, certificates (and
    local PEM parsing), firmware, compliance (report, export, baseline statuses, custom controls), MAC sightings
    (record, approve, add as device), alert status and security settings
  - `branches`: create, rename, link to a project, abandon, delete, diff, merge (with resolutions), the migration plan
    (JSON, Markdown, push to a project's tasks), and the timeline's days
  - `templates`: save from a device, the site's VLANs, a rack, a build or a project (instance details left out), list,
    rename, delete, and apply (on the current branch)
  - `attachments`: uploads (raw body, size-capped, stored by id in `DATA_DIR/uploads`), listing, safe download
    (inline only for images and PDF), delete
  - `misc`: health, audit, search, overview, settings, saved views

**App (`app/src`)**

- `lib/registry.ts`: client extension points (workspaces, pages, device tabs, widgets, commands, map overlays). The sidebar,
  router, device page and command palette render whatever is registered.
- `workspaces/builtin.ts`: registers all built-in features through those registries, exactly as an extension will.
- `lib/extensions.tsx`: registers enabled extensions' contributions into the same registries, and `ExtensionFrame`,
  the sandboxed iframe plus the postMessage bridge that relays a frame's calls to the server.
- `lib/queries.ts`, `lib/api.ts`, `lib/live.ts`: typed API client, query hooks, and WebSocket cache invalidation.
- `lib/monitor.ts` and `components/common/TimeChart.tsx`: agent/monitor queries and the ECharts time-series chart.
- `lib/ops.ts`: operations queries (config backups, discovery, incidents, maintenance, backups, playbook).
- `lib/app-state.tsx`: the current user and role, site, units, closet mode and theme.
- `lib/base.ts`: where the app is served (`/` or Home Assistant's ingress path, from the page's `<base>`), and
  `withBase()` for every URL the app builds by hand.
- `lib/offline.ts` and `sw.js`: the offline copy (kept queries in IndexedDB, restored on start, a full sync of the
  open site) and the service worker that keeps the app itself; `vite.config.ts` fills in the service worker's file list.
- `components/shell/`: sidebar, top bar (site, branch and timeline switchers, units, closet mode, alerts), Ctrl+K palette.
- `workspaces/<name>/`: the pages. `workspaces/network/` holds the IP Plan, VLANs & Policy, the faceplate, the IP and
  exception dialogs and the device Access tab; `workspaces/overview/IssuesPage.tsx` is the lint report.
- `workspaces/network/map/`: the map. `layout.ts` runs ELK in a Web Worker (bundled, never fetched) and applies saved
  positions; `elements.tsx` has the node renderers and the floating edge; `overlays.tsx` registers the built-in overlays;
  `exporting.ts` handles downloads, PNG rasterizing and printing; `MapPage.tsx` ties them together.
- `workspaces/network/SheetPage.tsx`: the Network Sheet. `shared/netsheet.ts` groups the plan into VLAN cards and
  panels and draws the page as one SVG, which the page shows, exports and sends to the print presets.
- `workspaces/build/`: the Catalog (`CatalogPage.tsx`, item/compare/picker dialogs in `CatalogDialogs.tsx`, the typed
  spec form in `specs.tsx`) and the Part Picker (`PartPickerPage.tsx`, with totals, findings, upgrade diff, sizing and
  build compare in `BuildPanels.tsx`). `workspaces/build/projects/` is Projects: the index board (`ProjectsPage.tsx`),
  the project page and its tabs (`BomTab.tsx`, `TasksTab.tsx`, `PlanTabs.tsx` for budget, timeline and places,
  `NotesTab.tsx`) and `SendToProject.tsx`. `workspaces/build/floorplan/` is the Floor Planner: `PlanLayers.tsx` draws a
  floor as plain SVG (used for the screen and for export), `PlanCanvas.tsx` adds pan/zoom, snapping, the drawing tools
  and dragging, `PlanTab.tsx` turns gestures into API calls, plus the palette, inspector, dialogs, the schedule and
  take-off tabs, and `trace.ts` (PDF page 1 → PNG with the bundled pdf.js, and calibration).
- `components/shell/PlanControls.tsx`: the branch switcher, new-branch dialog, timeline scrubber and the banner that
  says which version of the plan is on screen. `workspaces/build/BranchesPage.tsx` is diff/merge/migration;
  `workspaces/settings/TemplatesPage.tsx` lists and applies templates, saved with `components/common/SaveTemplateButton.tsx`.
- `workspaces/security/`: Exposure, Access Paths, Hardening (devices, VLANs, MAC allowlist, settings), Certificates &
  Firmware and Compliance pages, the shared `Checklist.tsx`, and the device Security tab.
- `components/common/Markdown.tsx`: safe Markdown rendering (GFM, no raw HTML, images only from local attachments).

**Shared (`shared/src`)**: Zod schemas (one definition each for validation, OpenAPI and client types), enums, unit
conversion, monotonic UUIDv7, the generic `Registry<T>`, and `ipam.ts`: IPv4/IPv6 parsing and math on BigInt (CIDR facts,
containment and overlap, ranges, next free address, splitting, free-block decomposition and carving). The server's
checks and the browser's calculator and carving planner use the same code. `map.ts` is the map graph model with filtering,
collapsing and path finding; `map-export.ts` renders a laid-out map as Mermaid, draw.io or standalone SVG. `catalog.ts` defines the catalog
categories and their typed spec fields (the form, validation and pack format all come from it); `compat.ts` is the
build totals and the compatibility rule engine (rules register through `compatRules`); `sizing.ts` is the sizing
assistant; `build.ts` holds the build DTOs and the Markdown/CSV exporters. `project.ts` holds the project DTOs and
math: budget summary, spend per year, task dependency graph (cycle check, ordering), the timeline layout, BOM-from-build,
BOM CSV, and the install helpers (device type and ports from catalog specs, name suggestions). `floorplan.ts` is the
floor plan model: geometry and snapping, run length, conduit fill, reach and power-proximity checks, the cable schedule
and the materials take-off. `rack.ts` is rack fit analysis (overflow, overlap, depth, weight, totals, free U);
`power.ts` is downstream load through UPS/PDU chains, UPS runtime reports and energy cost with time-of-use;
`lifecycle.ts` is date states, age and reminders, and spare stock state. `wifi.ts` is the Wi-Fi model: channels per
band and regulatory domain, the path-loss model with wall and floor attenuation, the coverage grid, room coverage and
suggested AP moves, channel conflicts, the channel planner and the `WIFI:` QR payload. `vpn.ts` is the WireGuard planner: tunnel and peer schemas, address allocation, AllowedIPs for split and full tunnels, the wg-quick config writers and the checks against the IP plan and policy matrix. `security.ts` is the hardening
check catalog, version comparison, port-spec matching, lease/ARP table parsing, certificate and exposure states, the
scoring formulas, the home baseline controls and the compliance report exporters. `branch.ts` is the branch model:
the three-way row diff and conflict kinds, merge patches, foreign-key merge order, the migration planner (phases,
dependencies, rollback steps, Markdown) and the template schemas.

### Data model notes

- Measurements are stored in metric base units (mm, g, W, cents) and converted only for display.
- Ports are the universal endpoint: patch panels, wall plates and keystones are devices with ports, and each cable joins
  port to port. Passive ports have a front and a rear face.
- Every plan-scoped table carries `site_id`, so multi-site works from day one. The catalog is global.
- Floor plan coordinates are millimetres in one plan space per site, shared by all floors (so floors line up), with y
  pointing down. A cable run is a link plus an optional route; the route stores only the bends, and the ends follow
  the devices.
