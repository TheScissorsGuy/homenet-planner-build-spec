import { defineConfig } from '@playwright/test';

/**
 * Runs against the production bundle (`pnpm build` first) on a throwaway data dir, with login on,
 * so the smoke test also covers owner setup. Chromium is the browser preinstalled on the dev box /
 * CI image; set PW_CHROMIUM to point at a different binary.
 */
const PORT = Number(process.env.E2E_PORT ?? 18090);
/** Point at an already-running instance (e.g. `docker compose up`) instead of starting one. Needs a fresh data volume. */
const EXTERNAL = process.env.E2E_BASE_URL;
/**
 * A second server for the Home Assistant sidebar test: it trusts a stand-in ingress proxy that the
 * test runs on this machine (so the proxy's address is 127.0.0.1).
 */
export const INGRESS_SERVER_PORT = PORT + 1;

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: EXTERNAL ?? `http://127.0.0.1:${PORT}`,
    trace: 'off',
    launchOptions: process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {},
  },
  webServer: EXTERNAL
    ? undefined
    : [
        {
          command: 'rm -rf .data && node ../server/dist/index.js',
          url: `http://127.0.0.1:${PORT}/api/v1/health`,
          reuseExistingServer: false,
          timeout: 30_000,
          env: {
            PORT: String(PORT),
            HOST: '127.0.0.1',
            DATA_DIR: '.data',
            STATIC_DIR: '../app/dist',
            SEED_DEMO: 'true',
            LOG_LEVEL: 'warn',
          },
        },
        {
          command: 'rm -rf .data-ha && node ../server/dist/index.js',
          url: `http://127.0.0.1:${INGRESS_SERVER_PORT}/api/v1/health`,
          reuseExistingServer: false,
          timeout: 30_000,
          env: {
            PORT: String(INGRESS_SERVER_PORT),
            HOST: '127.0.0.1',
            DATA_DIR: '.data-ha',
            STATIC_DIR: '../app/dist',
            SEED_DEMO: 'true',
            LOG_LEVEL: 'warn',
            INGRESS_PROXY: '127.0.0.1',
          },
        },
      ],
  // EXTERNAL runs only the smoke test against the given instance.
  testIgnore: EXTERNAL ? ['**/ingress.spec.ts'] : [],
});
