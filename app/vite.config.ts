import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const api = process.env.HOMENET_API ?? 'http://localhost:8080';
const root = import.meta.dirname;

/**
 * Builds `sw.js` from the `sw.js` template: the service worker that keeps the app (not the data)
 * for opening offline. It lists every built file except source maps, plus the public files, and
 * its version is a hash of them, so a new build replaces the old copy.
 */
function serviceWorker(): Plugin {
  return {
    name: 'homenet-service-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const pub = path.join(root, 'public');
      const publicFiles = fs
        .readdirSync(pub, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => path.relative(pub, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
      const files = [...Object.keys(bundle), ...publicFiles].filter((f) => !f.endsWith('.map')).sort();
      const hash = createHash('sha256');
      for (const f of files) {
        const out = bundle[f];
        hash.update(f);
        if (out?.type === 'asset') hash.update(out.source);
        else if (out?.type === 'chunk') hash.update(out.code);
        else hash.update(fs.readFileSync(path.join(pub, f)));
      }
      const source = fs
        .readFileSync(path.join(root, 'sw.js'), 'utf8')
        .replace('__HOMENET_SW_VERSION__', hash.digest('hex').slice(0, 16))
        .replace('const FILES = [];', `const FILES = ${JSON.stringify(files.map((f) => `/${f}`))};`);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  // Relative asset URLs follow the page's <base>, so the same build runs at / and under an ingress path.
  base: './',
  plugins: [react(), tailwindcss(), serviceWorker()],
  // An offline copy saved by another build is dropped (src/lib/offline.ts).
  define: { __HOMENET_BUILD__: JSON.stringify(process.env.HOMENET_BUILD ?? String(Date.now())) },
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: api, changeOrigin: false },
      '/ws': { target: api.replace(/^http/, 'ws'), ws: true },
      // Extension frames and the UI kit they load.
      '^/ext(-sdk)?/': { target: api, changeOrigin: false },
      // Agent downloads/install scripts and the optional Prometheus endpoint.
      '^/dl/': { target: api, changeOrigin: false },
      '^/metrics$': { target: api, changeOrigin: false },
    },
  },
  build: { outDir: 'dist', sourcemap: true, chunkSizeWarningLimit: 1200 },
});
