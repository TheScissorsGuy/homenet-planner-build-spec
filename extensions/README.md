# Extensions

An extension adds to HomeNet Planner without changing it: pages, device tabs, dashboard widgets, palette commands,
map overlays, lint rules, exporters and config generators, change-event hooks and scheduled jobs. The built-in
features register through the same registries (`app/src/lib/registry.ts`, `server/src/core/registry.ts`).

Extensions are local files: a folder or a zip you install on **Connect › Extensions**. There's no marketplace.

## The examples here

| Folder          | Shows                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------- |
| `vlan-devices/` | A dashboard widget with no backend: a sandboxed frame that reads the plan through the bridge.              |
| `dns-hygiene/`  | A backend with a lint rule, a config generator (Unbound local-data) and a map overlay.                     |
| `price-lookup/` | The opt-in price lookup: `network` permission, a settings list of URLs, a daily job, a command and a page. |

They're offered on Connect › Extensions, not installed. Their logic is tested in
`server/test/extensions.examples.test.ts`.

## Start one

```bash
pnpm create-extension ~/hn-ext/my-extension --id yourname.my-extension --name "My extension"
```

Then run the app with that folder's parent as the dev folder; it's listed under "Available", and once installed it
reloads (backend, frames and manifest) whenever you save a file:

```bash
EXTENSIONS_DEV_DIR=~/hn-ext AUTH_DISABLED=true pnpm dev
```

To share it, zip it and use "Install from zip" (or pick the folder with "Install from folder"):

```bash
pnpm pack-extension ~/hn-ext/my-extension
```

## manifest.json

```jsonc
{
  "manifestVersion": 1,
  "id": "yourname.my-extension", // lowercase, dotted, unique
  "name": "My extension",
  "version": "1.0.0", // semver; an update with a higher one keeps settings and data
  "description": "What it does.",
  "minAppVersion": "0.1.0",
  "permissions": ["plan:read"], // approved all at once at install
  "settings": {
    // a JSON Schema subset: string (enum, multiline), number, integer, boolean, array of strings
    "type": "object",
    "properties": { "prefix": { "type": "string", "title": "Prefix", "default": "test-" } },
  },
  "backend": "backend.mjs", // optional: an ES module run in its own sandboxed process
  "contributes": {
    "pages": [{ "id": "main", "workspace": "overview", "label": "Mine", "entry": "ui/index.html" }],
    "deviceTabs": [{ "id": "tab", "label": "Mine", "entry": "ui/tab.html", "deviceTypes": ["switch"] }],
    "widgets": [{ "id": "w", "title": "Mine", "entry": "ui/w.html", "span": 1, "height": 220 }],
    "commands": [
      { "id": "go", "label": "Open the IP plan", "navigate": "/network/ip-plan" },
      { "id": "run", "label": "Do the thing", "handler": true },
    ],
    "mapOverlays": [{ "id": "o", "label": "Mine", "description": "…" }],
    "lintRules": [{ "id": "r", "title": "…", "category": "inventory", "description": "…" }],
    "exporters": [{ "id": "e", "label": "…", "category": "dns-dhcp", "options": [] }],
    "eventHooks": true,
    "jobs": [{ "id": "daily", "label": "…", "everyMinutes": 1440 }],
  },
}
```

The app validates it on install and says what's wrong. Contribution ids are registered as `<extension id>:<id>`.

### Permissions

| Permission      | Lets it                                                                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plan:read`     | Read a site's plan (devices, ports, links, VLANs, subnets, addresses, services, rooms, racks…). Credential references are never included.                |
| `plan:write`    | Create and update devices, services, journal entries and wiki pages, through the app's own API (validated, in the audit log under the extension's name). |
| `catalog:read`  | Read catalog items and prices.                                                                                                                           |
| `catalog:write` | Record catalog prices.                                                                                                                                   |
| `alerts`        | Raise and resolve alerts in the top bar.                                                                                                                 |
| `network`       | Fetch from the hosts of the http(s) URLs in the setting named by `networkSetting`, and nothing else.                                                     |

An update that asks for more waits, disabled, until the owner approves it. Lint rules, exporters, overlays and hooks
read the plan, so they need `plan:read`. Settings are stored in plain text: values that look like passwords or keys are
refused.

## The backend

`backend.mjs` default-exports an object (typed as `BackendExtension` in `@homenet/extension-sdk`). The keys of each
table are the ids in the manifest:

```js
export default {
  setup(host) {},
  onSettings(settings, host) {},
  onEvents(events, host) {}, // with eventHooks: batches of { entityType, entityId, op, siteId }
  lintRules: {
    r: (snapshot, host) => [{ severity: 'warning', message: '…', entity: { type: 'device', id, label } }],
  },
  exporters: { e: (snapshot, options, host) => [{ name: 'out.conf', mime: 'text/plain', content: '…' }] },
  mapOverlays: { o: ({ snapshot, view }, host) => ({ nodes: { [deviceId]: 'warn' }, dimOthers: true }) },
  jobs: { daily: (host) => {} },
  commands: { run: (ctx, host) => ({ message: 'Done', navigate: '/overview' }) },
  rpc: { hello: (params, ctx, host) => ({ hi: params }) }, // for your own frames
};
```

`host` has `plan.sites/snapshot/create/update`, `catalog.list/addPrice`, `alerts.raise/resolve`,
`storage.get/set/delete/keys` (its own data, no permission needed), `fetch(url)`, `settings()` and `log`.

The process runs under Node's permission model: it can read its own folder and nothing else, can't write files, start
processes or threads, load native modules, or open sockets (`fetch`, `net`, `dns` and friends throw). `console.log`
goes to the extension's log on the management page. Calls time out (5 s by default, 10 s for lint rules and overlays,
15 s for exporters and frame calls, 30 s for commands, 60 s for jobs); a timeout restarts the process, and three in ten
minutes disable the extension. A crash disables it; the app keeps running.

Lint rules run in the extension's process, so their results arrive a moment after the built-in ones; the counts update
live. Extension lint rules don't run on the read-only timeline.

## Frames (pages, device tabs, widgets)

Each is an HTML file served at `/ext/<id>/<path>` inside an iframe with `sandbox="allow-scripts"` (an opaque origin:
no cookies, no storage of the app's) and a CSP that blocks every network request. It talks to the app through
`window.homenet` from the UI kit:

```html
<link rel="stylesheet" href="/ext-sdk/homenet-ui.css" />
<script src="/ext-sdk/homenet-ui.js"></script>
<script>
  homenet.ready.then(async (ctx) => {
    // ctx: siteId, deviceId (device tabs), theme, units, settings, permissions
    const snap = await homenet.plan.snapshot(); // needs plan:read
    document.body.append(`${snap.devices.length} devices`);
    homenet.resize(); // or homenet.autoResize()
  });
  homenet.on('changed', () => {}); // someone saved something
  homenet.on('context', (ctx) => {}); // site, theme or settings changed
  // homenet.rpc('hello', { a: 1 }), homenet.catalog.list(), homenet.navigate('/network/vlans')
</script>
```

Inline scripts and styles are allowed; scripts from other sites aren't. Put libraries in the extension's folder.
Use classic scripts, or `type="module"` with paths inside the folder.

## Limits

500 files and 20 MB per extension. Storage: 1000 keys of up to 256 KB. Fetch: 1 MB per response, 10 s, three
redirects (each checked against the allowed hosts).
