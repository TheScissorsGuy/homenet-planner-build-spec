#!/usr/bin/env node
/**
 * Scaffold a new extension:
 *   pnpm create-extension <folder> [--id you.my-extension] [--name "My extension"] [--no-backend]
 * It writes manifest.json, a backend with a lint rule and a command, and a page frame. Point
 * EXTENSIONS_DEV_DIR at the folder's parent to see it on Connect › Extensions with hot reload.
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const noBackend = args.includes('--no-backend');
const rest = args.filter((a) => a !== '--no-backend');
const id = flag('id');
const name = flag('name');
const target = rest.filter((a) => !a.startsWith('--'))[0];
if (!target) {
  console.error(
    'Usage: create-extension <folder> [--id you.my-extension] [--name "My extension"] [--no-backend]',
  );
  process.exit(1);
}
const dir = path.resolve(target);
if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
  console.error(`${dir} already exists and isn't empty`);
  process.exit(1);
}
const slug =
  path
    .basename(dir)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'my-extension';
const extId = id ?? `local.${slug}`;
if (!/^[a-z0-9][a-z0-9-]{0,30}(\.[a-z0-9][a-z0-9-]{0,30}){1,3}$/.test(extId)) {
  console.error(`"${extId}" isn't a valid id: lowercase, dotted, like "yourname.my-extension"`);
  process.exit(1);
}
const title = name ?? slug.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());

const manifest = {
  manifestVersion: 1,
  id: extId,
  name: title,
  version: '0.1.0',
  description: 'Describe what it does.',
  minAppVersion: '0.1.0',
  permissions: ['plan:read'],
  settings: {
    type: 'object',
    properties: {
      prefix: { type: 'string', title: 'Name prefix to look for', default: 'test-' },
    },
  },
  ...(noBackend ? {} : { backend: 'backend.mjs' }),
  contributes: {
    pages: [{ id: 'main', workspace: 'overview', label: title, entry: 'ui/index.html' }],
    ...(noBackend
      ? {}
      : {
          lintRules: [{ id: 'prefix', title: 'Devices with the test prefix', category: 'inventory' }],
          commands: [{ id: 'count', label: `${title}: count devices`, handler: true }],
        }),
  },
};

const backend = `/**
 * ${title}: backend. Runs in its own sandboxed Node process: no file access outside this folder,
 * no network (use host.fetch with the "network" permission), no child processes.
 * Types: import('@homenet/extension-sdk').BackendExtension
 */
export default {
  setup(host) {
    host.log.info('${title} started');
  },
  lintRules: {
    prefix: (snapshot, host) => {
      const prefix = String(host.settings().prefix || '');
      if (!prefix) return [];
      return snapshot.devices
        .filter((d) => d.name.startsWith(prefix))
        .map((d) => ({
          severity: 'info',
          message: \`\${d.name} still has the "\${prefix}" prefix\`,
          entity: { type: 'device', id: d.id, label: d.name },
          fixHint: 'Rename it to follow your naming standard.',
        }));
    },
  },
  commands: {
    count: async (ctx, host) => {
      const snap = await host.plan.snapshot(ctx.siteId);
      return { message: \`\${snap.devices.length} devices in \${snap.site.name}\` };
    },
  },
  rpc: {
    hello: (params, ctx) => ({ hello: params, siteId: ctx.siteId }),
  },
};
`;

const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <link rel="stylesheet" href="/ext-sdk/homenet-ui.css" />
    <script src="/ext-sdk/homenet-ui.js"></script>
  </head>
  <body>
    <h1>${title}</h1>
    <p class="muted" id="summary">Loading…</p>
    <script>
      async function render() {
        const snap = await homenet.plan.snapshot();
        document.getElementById('summary').textContent =
          snap.devices.length + ' devices, ' + snap.vlans.length + ' VLANs in ' + snap.site.name;
      }
      homenet.ready.then(render);
      homenet.on('changed', render);
      homenet.on('context', render);
    </script>
  </body>
</html>
`;

fs.mkdirSync(path.join(dir, 'ui'), { recursive: true });
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
if (!noBackend) fs.writeFileSync(path.join(dir, 'backend.mjs'), backend);
fs.writeFileSync(path.join(dir, 'ui', 'index.html'), html);
console.log(`Created ${extId} in ${dir}

Next:
  - develop with hot reload: EXTENSIONS_DEV_DIR=${path.dirname(dir)} pnpm dev
    then install it from Connect › Extensions (it's listed under "Available")
  - package it:              pnpm pack-extension ${target}
  - guide:                    extensions/README.md`);
