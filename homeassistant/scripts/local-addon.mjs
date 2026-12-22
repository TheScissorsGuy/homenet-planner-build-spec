#!/usr/bin/env node
/**
 * Builds a self-contained *local* Home Assistant add-on from this checkout, for when the published
 * image isn't available (a private fork, no registry, or trying unreleased changes). Home Assistant
 * then builds the whole image on the device, which needs internet access for packages and takes a
 * while (several minutes on a PC, much longer on a Raspberry Pi).
 *
 *   pnpm addon:local [out-dir]          (default: dist/ha-addon/homenet_planner_local)
 *
 * Copy the folder into Home Assistant's /addons share (Samba or SSH add-on), then Settings › Add-ons ›
 * Add-on Store › ⋮ › Check for updates; it appears under "Local add-ons".
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const addon = path.join(root, 'homeassistant', 'homenet_planner');
const out = path.resolve(process.argv[2] ?? path.join(root, 'dist', 'ha-addon', 'homenet_planner_local'));

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// The source: tracked and new files, never ignored ones (.env, data, node_modules, build output).
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
  cwd: root,
  encoding: 'utf8',
})
  .split('\0')
  .filter(
    (f) =>
      f && !f.startsWith('homeassistant/') && !f.startsWith('.github/') && fs.existsSync(path.join(root, f)),
  );
for (const f of files) {
  fs.mkdirSync(path.dirname(path.join(out, f)), { recursive: true });
  fs.copyFileSync(path.join(root, f), path.join(out, f));
}

// The add-on's own files, renamed so it can sit next to the store version.
for (const f of ['icon.png', 'logo.png', 'README.md', 'DOCS.md', 'CHANGELOG.md', 'translations/en.yaml']) {
  fs.mkdirSync(path.dirname(path.join(out, f)), { recursive: true });
  fs.copyFileSync(path.join(addon, f), path.join(out, f));
}
const config = fs
  .readFileSync(path.join(addon, 'config.yaml'), 'utf8')
  .replace(/^name: .*$/m, 'name: HomeNet Planner (local build)')
  .replace(/^slug: .*$/m, 'slug: homenet_planner_local');
fs.writeFileSync(path.join(out, 'config.yaml'), config);

// The full image build, then the add-on entry. Home Assistant may build without BuildKit, which
// doesn't fill in $BUILDPLATFORM, so that hint goes (it only speeds up multi-arch builds).
const dockerfile = fs
  .readFileSync(path.join(root, 'Dockerfile'), 'utf8')
  .replace('FROM --platform=$BUILDPLATFORM ', 'FROM ')
  .replace(/^CMD .*$/m, '');
fs.writeFileSync(
  path.join(out, 'Dockerfile'),
  `${dockerfile.trimEnd()}\n\n# Home Assistant add-on: options, then the server as the node user (server/src/addon.ts).\nUSER root\nCMD ["node", "server/dist/addon.js"]\n`,
);
console.log(
  `Local add-on written to ${path.relative(process.cwd(), out) || out} (${files.length} source files).`,
);
