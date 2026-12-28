// Bundle the server into dist/index.js, the backup decrypt tool into dist/decrypt-backup.js, the
// Home Assistant add-on entry (options, then the server as the node user) into dist/addon.js, and the
// portable app's launcher (data folder, settings, port, browser) into dist/portable.js.
// Workspace packages (@homenet/*) are inlined;
// npm dependencies stay external and are installed with `pnpm install --prod` in the image.
import { build } from 'esbuild';
import { cpSync, existsSync, readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies ?? {}).filter((d) => !d.startsWith('@homenet/'));

await build({
  entryPoints: {
    index: 'src/index.ts',
    'decrypt-backup': 'src/decrypt-backup.ts',
    addon: 'src/addon.ts',
    portable: 'src/portable.ts',
  },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outdir: 'dist',
  sourcemap: true,
  external,
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  logLevel: 'info',
});

// Extension backends run the sandbox bootstrap as their own process, so it ships as a file next to
// the bundle; the UI kit that extension frames load is served from dist/ext-sdk.
cpSync('src/extensions/bootstrap.mjs', 'dist/bootstrap.mjs');
if (existsSync('../sdk/ui')) cpSync('../sdk/ui', 'dist/ext-sdk', { recursive: true });
