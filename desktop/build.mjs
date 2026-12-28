/** Bundles the desktop app's main process into dist/ (CommonJS, for Electron), with its page and icon. */
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, 'dist');
fs.rmSync(dist, { recursive: true, force: true });

await build({
  entryPoints: { main: path.join(here, 'src', 'main.ts') },
  outdir: dist,
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  sourcemap: 'linked',
  logLevel: 'warning',
});
fs.copyFileSync(path.join(here, 'src', 'status.html'), path.join(dist, 'status.html'));
fs.copyFileSync(path.join(here, '..', 'app', 'public', 'icons', 'icon-512.png'), path.join(dist, 'icon.png'));
