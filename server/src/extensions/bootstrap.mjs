// HomeNet Planner extension sandbox. Runs one extension's backend in its own Node process, started
// with --permission (no file access outside the extension folder, no child processes, workers,
// native addons or inspector). Network access is removed here before the extension loads, so it can
// only reach the outside through the host (which checks the permissions approved at install).
//
// Plain JavaScript with no imports beyond node: builtins: it is copied as is next to the server bundle.
import dgram from 'node:dgram';
import dns from 'node:dns';
import http2 from 'node:http2';
import net from 'node:net';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';

const [, , extDir, backendFile] = process.argv;

// ------------------------------------------------------------------ no network

function deny() {
  const e = new Error('Extensions have no network access: use host.fetch() with the network permission');
  e.code = 'ERR_EXT_NETWORK';
  throw e;
}
function lock(obj, key) {
  if (obj && key in obj)
    Object.defineProperty(obj, key, { value: deny, writable: false, configurable: false });
}
lock(net.Socket.prototype, 'connect');
for (const k of ['connect', 'createConnection', 'createServer']) lock(net, k);
lock(tls, 'connect');
lock(http2, 'connect');
lock(dgram, 'createSocket');
for (const mod of [dns, dns.promises]) {
  for (const k of Object.keys(mod)) if (/^(lookup|resolve|reverse)/.test(k)) lock(mod, k);
}
for (const P of [dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
  for (const k of Object.getOwnPropertyNames(P)) if (/^(resolve|reverse)/.test(k)) lock(P, k);
}
for (const k of ['fetch', 'WebSocket', 'EventSource']) {
  Object.defineProperty(globalThis, k, { value: deny, writable: false, configurable: false });
}

// ------------------------------------------------------------------ RPC with the host

let nextId = 1;
const pending = new Map();
const send = (msg) => process.send?.(msg);

function callHost(method, args) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    send({ t: 'call', id, method, args });
  });
}

const log =
  (level) =>
  (...parts) =>
    send({
      t: 'log',
      level,
      message: parts
        .map((p) => (typeof p === 'string' ? p : JSON.stringify(p)))
        .join(' ')
        .slice(0, 2000),
    });
console.log = log('info');
console.info = log('info');
console.warn = log('warn');
console.error = log('error');
console.debug = log('info');

let settings = {};
/** What an extension's backend can do. Each call is checked by the host against its permissions. */
const host = {
  plan: {
    snapshot: (siteId) => callHost('plan.snapshot', { siteId }),
    sites: () => callHost('plan.sites', {}),
    create: (entity, data) => callHost('plan.create', { entity, data }),
    update: (entity, id, patch) => callHost('plan.update', { entity, id, patch }),
  },
  catalog: {
    list: (query) => callHost('catalog.list', { query: query ?? null }),
    addPrice: (price) => callHost('catalog.addPrice', price),
  },
  alerts: {
    raise: (alert) => callHost('alerts.raise', alert),
    resolve: (key) => callHost('alerts.resolve', { key }),
  },
  storage: {
    get: (key) => callHost('storage.get', { key }),
    set: (key, value) => callHost('storage.set', { key, value }),
    delete: (key) => callHost('storage.delete', { key }),
    keys: () => callHost('storage.keys', {}),
  },
  fetch: (url, init) => callHost('net.fetch', { url, init: init ?? {} }),
  settings: () => settings,
  log: { info: log('info'), warn: log('warn'), error: log('error') },
};

let ext = null;

async function handle(method, args) {
  switch (method) {
    case 'init': {
      settings = args.settings ?? {};
      const mod = await import(pathToFileURL(`${extDir}/${backendFile}`).href);
      ext = mod.default ?? mod;
      if (typeof ext.setup === 'function') await ext.setup(host);
      return { ok: true };
    }
    case 'settings':
      settings = args.settings ?? {};
      if (typeof ext?.onSettings === 'function') await ext.onSettings(settings, host);
      return null;
    case 'lint':
      return need(ext?.lintRules, args.ruleId, 'lint rule')(args.snapshot, host);
    case 'export':
      return need(ext?.exporters, args.exporterId, 'exporter')(args.snapshot, args.options ?? {}, host);
    case 'integration':
      return need(ext?.integrations, args.integrationId, 'integration')(args.bundle ?? {}, host);
    case 'overlay':
      return need(
        ext?.mapOverlays,
        args.overlayId,
        'map overlay',
      )({ snapshot: args.snapshot, view: args.view, graph: args.graph }, host);
    case 'events':
      if (typeof ext?.onEvents === 'function') await ext.onEvents(args.events, host);
      return null;
    case 'job':
      return need(ext?.jobs, args.jobId, 'job')(host);
    case 'command':
      return need(ext?.commands, args.commandId, 'command')(args.ctx ?? {}, host);
    case 'rpc':
      return need(ext?.rpc, args.method, 'rpc method')(args.params, { ...(args.ctx ?? {}) }, host);
    default:
      throw new Error(`unknown call ${method}`);
  }
}

function need(table, id, what) {
  const fn = table && Object.prototype.hasOwnProperty.call(table, id) ? table[id] : undefined;
  if (typeof fn !== 'function') throw new Error(`The backend has no ${what} "${id}"`);
  return fn;
}

process.on('message', async (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.t === 'result') {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.value);
    else p.reject(new Error(msg.error));
    return;
  }
  if (msg.t === 'call') {
    try {
      const value = await handle(msg.method, msg.args ?? {});
      send({ t: 'result', id: msg.id, ok: true, value: value === undefined ? null : value });
    } catch (e) {
      send({ t: 'result', id: msg.id, ok: false, error: String(e?.message ?? e).slice(0, 1000) });
    }
  }
});

// An unhandled error ends the process: the host marks the extension crashed and disables it.
process.on('unhandledRejection', (e) => {
  send({ t: 'log', level: 'error', message: `Unhandled rejection: ${String(e?.stack ?? e).slice(0, 2000)}` });
  process.exit(70);
});
process.on('disconnect', () => process.exit(0));
send({ t: 'ready' });
