#!/usr/bin/env node
/**
 * Builds the portable app: HomeNet as a program on a PC, with Node.js next to it. No install, no
 * Docker. Unzip, then double-click HomeNet.cmd (Windows) or run homenet.sh (Linux).
 *
 *   pnpm portable                      Windows x64 zip (the default)
 *   pnpm portable --target linux-x64   a Linux x64 tar.gz (handy for testing on Linux)
 *   pnpm portable --skip-build         reuse the existing app/dist and server/dist
 *
 * Output: dist/portable/HomeNet-Planner-<version>-<target>.zip (or .tar.gz) and its SHA-256.
 * The layout matches the Docker image (app/server, app/public, app/catalog, app/extensions,
 * app/agent), so the server finds everything the same way. Native modules for the target come from
 * packages built for it (better-sqlite3 ships every platform's binary; argon2 has one package per
 * platform), so a Windows bundle can be made on Linux. Node.js is downloaded from nodejs.org and
 * checked against its published SHA-256.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', 'portable');
const cache = path.join(out, '.cache');

/** Per target: Node.js download, the archive it ships as, and which native binaries it needs. */
const TARGETS = {
  'win-x64': {
    node: 'win-x64',
    nodeExt: 'zip',
    exe: 'node.exe',
    sqlite: 'win32-x64',
    argon2: 'win32-x64-msvc',
    archive: 'zip',
  },
  'linux-x64': {
    node: 'linux-x64',
    nodeExt: 'tar.xz',
    exe: 'node',
    sqlite: 'linux-x64',
    argon2: 'linux-x64-gnu',
    archive: 'tar.gz',
  },
};

const args = process.argv.slice(2);
const targets = args.flatMap((a, i) => (a === '--target' ? [args[i + 1]] : [])).filter(Boolean);
if (!targets.length) targets.push('win-x64');
for (const t of targets)
  if (!TARGETS[t]) fail(`Unknown target "${t}". Use: ${Object.keys(TARGETS).join(', ')}`);

const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const nodeVersion = process.versions.node;
if (Number(nodeVersion.split('.')[0]) !== 22)
  fail(`Build with Node.js 22 (this is ${nodeVersion}): the bundle ships the same Node.js.`);

function fail(msg) {
  console.error(`portable: ${msg}`);
  process.exit(1);
}
const run = (cmd, argv, opts = {}) => execFileSync(cmd, argv, { stdio: 'inherit', cwd: root, ...opts });
const rm = (p) => fs.rmSync(p, { recursive: true, force: true });
const copy = (from, to) =>
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: false, dereference: true });
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const mb = (file) => `${(fs.statSync(file).size / 1e6).toFixed(1)} MB`;

async function download(url, file) {
  if (fs.existsSync(file)) return;
  console.log(`  downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) fail(`${url}: HTTP ${res.status}`);
  fs.writeFileSync(`${file}.part`, Buffer.from(await res.arrayBuffer()));
  fs.renameSync(`${file}.part`, file);
}

/** The Node.js runtime for a target, checked against nodejs.org's SHASUMS256.txt. */
async function nodeRuntime(t, dest) {
  const name = `node-v${nodeVersion}-${t.node}`;
  const file = path.join(cache, `${name}.${t.nodeExt}`);
  const base = `https://nodejs.org/dist/v${nodeVersion}`;
  const sums = path.join(cache, `SHASUMS256-${nodeVersion}.txt`);
  await download(`${base}/SHASUMS256.txt`, sums);
  await download(`${base}/${name}.${t.nodeExt}`, file);
  const want = fs
    .readFileSync(sums, 'utf8')
    .split('\n')
    .find((l) => l.endsWith(`  ${name}.${t.nodeExt}`))
    ?.split(' ')[0];
  if (!want || want !== sha256(file)) {
    rm(file);
    fail(`${name}.${t.nodeExt} doesn't match nodejs.org's SHA-256; deleted it, run again.`);
  }
  fs.mkdirSync(dest, { recursive: true });
  if (t.nodeExt === 'zip') {
    run('unzip', ['-q', '-j', '-o', file, `${name}/node.exe`, `${name}/LICENSE`, '-d', dest]);
  } else {
    run('tar', ['-xJf', file, '-C', dest, '--strip-components=2', `${name}/bin/node`]);
    run('tar', ['-xJf', file, '-C', dest, '--strip-components=1', `${name}/LICENSE`]);
  }
}

/** The server with its production dependencies, as real folders (no symlinks: zips on Windows lose them). */
function deployServer() {
  const dir = path.join(cache, 'server');
  rm(dir);
  run('pnpm', [
    '--filter',
    '@homenet/server',
    'deploy',
    '--prod',
    '--legacy',
    '--config.node-linker=hoisted',
    dir,
  ]);
  return dir;
}

/** Keep only what the target runs; add its argon2 binary package. */
function fitNativeModules(serverDir, t) {
  const nm = path.join(serverDir, 'node_modules');
  for (const d of ['.bin', '.pnpm', '.modules.yaml']) rm(path.join(nm, d));
  rm(path.join(nm, '@types'));

  // better-sqlite3 loads build/Release before its prebuilds, and that one was compiled for this machine.
  const sqlite = path.join(nm, 'better-sqlite3');
  for (const d of ['build', 'deps', 'src', 'binding.gyp']) rm(path.join(sqlite, d));
  for (const f of fs.readdirSync(path.join(sqlite, 'prebuilds')))
    if (f !== `${t.sqlite}.node`) rm(path.join(sqlite, 'prebuilds', f));
  if (!fs.existsSync(path.join(sqlite, 'prebuilds', `${t.sqlite}.node`)))
    fail(`better-sqlite3 has no ${t.sqlite} binary`);

  const rs = path.join(nm, '@node-rs');
  for (const d of fs.readdirSync(rs))
    if (d.startsWith('argon2-') && d !== `argon2-${t.argon2}`) rm(path.join(rs, d));
  if (!fs.existsSync(path.join(rs, `argon2-${t.argon2}`))) {
    const v = JSON.parse(fs.readFileSync(path.join(rs, 'argon2', 'package.json'), 'utf8')).version;
    const tgz = execFileSync(
      'npm',
      ['pack', `@node-rs/argon2-${t.argon2}@${v}`, '--silent', '--pack-destination', cache],
      {
        cwd: root,
        encoding: 'utf8',
      },
    ).trim();
    const dest = path.join(rs, `argon2-${t.argon2}`);
    fs.mkdirSync(dest, { recursive: true });
    run('tar', ['-xzf', path.join(cache, tgz), '-C', dest, '--strip-components=1']);
  }

  // Type definitions, source maps and package tests aren't used at runtime.
  const prune = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (['test', 'tests', '__tests__'].includes(e.name)) rm(p);
        else prune(p);
      } else if (/\.(d\.[cm]?ts|map)$/.test(e.name)) rm(p);
    }
  };
  prune(nm);

  // Every native binary left must be the target's.
  const natives = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) fail(`symlink left in the bundle: ${path.relative(serverDir, p)}`);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.node')) natives.push(path.relative(nm, p));
    }
  };
  walk(nm);
  const expected = [
    `better-sqlite3/prebuilds/${t.sqlite}.node`,
    `@node-rs/argon2-${t.argon2}/argon2.${t.argon2}.node`,
  ];
  if (natives.sort().join() !== expected.sort().join())
    fail(`unexpected native modules: ${natives.join(', ')}`);
}

async function bundle(targetName, serverDir) {
  const t = TARGETS[targetName];
  const name = `HomeNet-Planner-${version}-${targetName}`;
  const stage = path.join(out, name);
  console.log(`\n${name}`);
  rm(stage);
  const app = path.join(stage, 'app');

  await nodeRuntime(t, path.join(stage, 'node'));
  copy(serverDir, path.join(app, 'server'));
  fitNativeModules(path.join(app, 'server'), t);
  copy(path.join(root, 'app', 'dist'), path.join(app, 'public'));
  copy(path.join(root, 'catalog'), path.join(app, 'catalog'));
  copy(path.join(root, 'extensions'), path.join(app, 'extensions'));
  copy(path.join(root, 'agent', 'scripts'), path.join(app, 'agent', 'scripts'));
  copy(path.join(root, 'agent', 'dist'), path.join(app, 'agent', 'dist'));

  const launcher = targetName.startsWith('win') ? 'HomeNet.cmd' : 'homenet.sh';
  fs.copyFileSync(path.join(root, 'portable', launcher), path.join(stage, launcher));
  fs.chmodSync(path.join(stage, launcher), 0o755);
  fs.copyFileSync(path.join(root, 'portable', 'README.txt'), path.join(stage, 'README.txt'));

  const archive = path.join(out, `${name}.${t.archive}`);
  rm(archive);
  if (t.archive === 'zip') run('zip', ['-q', '-r', '-X', archive, name], { cwd: out });
  else run('tar', ['-czf', archive, name], { cwd: out });
  fs.writeFileSync(`${archive}.sha256`, `${sha256(archive)}  ${path.basename(archive)}\n`);
  console.log(`  ${path.relative(root, archive)} (${mb(archive)})`);
}

if (!args.includes('--skip-build')) run('pnpm', ['build']);
for (const p of ['app/dist/index.html', 'server/dist/index.js', 'server/dist/portable.js'])
  if (!fs.existsSync(path.join(root, p))) fail(`${p} is missing: run pnpm build first`);
if (
  !fs.existsSync(path.join(root, 'agent', 'dist')) ||
  !fs.readdirSync(path.join(root, 'agent', 'dist')).length
)
  run('make', ['-C', 'agent', 'all', `VERSION=${version}`]);

fs.mkdirSync(cache, { recursive: true });
const serverDir = deployServer();
for (const t of targets) await bundle(t, serverDir);
