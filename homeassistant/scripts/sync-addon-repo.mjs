#!/usr/bin/env node
/**
 * Writes the public Home Assistant add-on repository (TheScissorsGuy/homenet-addons) from this
 * checkout's `homeassistant/` folder: README.md, repository.yaml and the homenet_planner add-on.
 * The source stays private; only these files and the published image are public.
 *
 *   pnpm addon:sync <path to a homenet-addons checkout>
 *
 * Then review, commit and push in that checkout. Run it after bumping the add-on's version (and
 * publishing that image tag), so Home Assistant only offers versions it can install.
 */
import fs from 'node:fs';
import path from 'node:path';

const here = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const out = process.argv[2] && path.resolve(process.argv[2]);
if (!out || !fs.existsSync(path.join(out, '.git'))) {
  console.error('Usage: pnpm addon:sync <path to a git checkout of the add-on repository>');
  process.exit(1);
}

const copy = (rel) => fs.cpSync(path.join(here, rel), path.join(out, rel), { recursive: true });
fs.rmSync(path.join(out, 'homenet_planner'), { recursive: true, force: true });
for (const rel of ['README.md', 'repository.yaml', 'homenet_planner']) copy(rel);

const version = /^version:\s*'?([^'\s]+)'?/m.exec(
  fs.readFileSync(path.join(here, 'homenet_planner', 'config.yaml'), 'utf8'),
)?.[1];
console.log(
  `Add-on repository written to ${out} (HomeNet Planner ${version}). Review, commit and push it there.`,
);
