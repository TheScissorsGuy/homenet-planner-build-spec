/**
 * Home Assistant add-on entry. The add-on runs the normal image with this as its command:
 *
 * 1. Read the options set in Home Assistant (the Supervisor writes them to /data/options.json)
 *    and turn them into the environment variables the server already reads.
 * 2. Trust the Supervisor's ingress proxy, so the sidebar panel works and signs HA users in.
 * 3. Make the add-on's data folder (/data, kept by Home Assistant and in its backups) writable
 *    by the unprivileged `node` user, then drop root and start the server as that user.
 */
import fs from 'node:fs';
import path from 'node:path';

/** The Supervisor's address on the add-on network; ingress requests come from it. */
export const SUPERVISOR_IP = '172.30.32.2';
const NODE_UID = 1000;
const NODE_GID = 1000;

export interface AddonOptions {
  seed_demo?: boolean;
  log_level?: string;
  ha_users_role?: string;
  public_url?: string;
  backup_passphrase?: string;
  upload_max_mb?: number;
}

/** Add-on options → environment. Unset or empty options leave the server's defaults. */
export function addonEnv(o: AddonOptions): Record<string, string> {
  const env: Record<string, string> = { INGRESS_PROXY: SUPERVISOR_IP };
  if (typeof o.seed_demo === 'boolean') env.SEED_DEMO = String(o.seed_demo);
  if (o.log_level) env.LOG_LEVEL = o.log_level;
  if (o.ha_users_role) env.HA_USERS_ROLE = o.ha_users_role;
  if (o.public_url?.trim()) env.PUBLIC_URL = o.public_url.trim();
  if (o.backup_passphrase) env.BACKUP_PASSPHRASE = o.backup_passphrase;
  if (typeof o.upload_max_mb === 'number') env.UPLOAD_MAX_MB = String(o.upload_max_mb);
  return env;
}

function readOptions(dataDir: string): AddonOptions {
  const file = path.join(dataDir, 'options.json');
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as AddonOptions;
  } catch (e) {
    console.warn(`Ignoring unreadable ${file}: ${(e as Error).message}`);
    return {};
  }
}

/** Give `dir` and everything in it to the node user (only what isn't already theirs). */
function chownTree(dir: string): void {
  const st = fs.lstatSync(dir);
  if (st.uid !== NODE_UID || st.gid !== NODE_GID) fs.lchownSync(dir, NODE_UID, NODE_GID);
  if (!st.isDirectory()) return;
  for (const name of fs.readdirSync(dir)) chownTree(path.join(dir, name));
}

async function main(): Promise<void> {
  const dataDir = process.env.DATA_DIR ?? '/data';
  Object.assign(process.env, addonEnv(readOptions(dataDir)), { DATA_DIR: dataDir });
  if (process.getuid?.() === 0) {
    chownTree(dataDir);
    process.setgid?.(NODE_GID);
    process.setuid?.(NODE_UID);
  }
  // Not bundled into this file: the server is its own entry next to it.
  await import(new URL('./index.js', import.meta.url).href);
}

// Only when run as the program, not when a test imports addonEnv.
if (process.argv[1] && path.basename(process.argv[1]) === 'addon.js') await main();
