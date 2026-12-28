#!/usr/bin/env node
/**
 * Packages the desktop app around a portable build (Node.js + the server + the app's files).
 *
 *   pnpm desktop                         this OS: a Windows installer, or an unpacked Linux app
 *   pnpm desktop --target linux-x64      choose (win-x64 | linux-x64)
 *   pnpm desktop --bundle <folder>       use a portable build folder that's already unpacked
 *
 * Without --bundle it runs `pnpm portable` for the target first. Output goes to dist/desktop/. The
 * Windows installer is built on Windows (CI does it; see the Desktop job), because stamping the
 * icon and version into the .exe needs Windows tools.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Arch, build, Platform } from 'electron-builder';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(here, '..');
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const fail = (msg) => {
  console.error(`desktop: ${msg}`);
  process.exit(1);
};

const target = opt('--target') ?? (process.platform === 'win32' ? 'win-x64' : 'linux-x64');
if (!['win-x64', 'linux-x64'].includes(target)) fail(`Unknown target "${target}". Use win-x64 or linux-x64.`);
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

let bundle = opt('--bundle');
if (!bundle) {
  bundle = path.join(root, 'dist', 'portable', `HomeNet-Planner-${version}-${target}`);
  execFileSync(process.execPath, [path.join(root, 'portable', 'build.mjs'), '--target', target], {
    stdio: 'inherit',
    cwd: root,
  });
}
bundle = path.resolve(bundle);
const entry = path.join(bundle, 'app', 'server', 'dist', 'portable.js');
if (!fs.existsSync(entry)) fail(`${bundle} isn't a portable build (no app/server/dist/portable.js)`);

execFileSync(process.execPath, [path.join(here, 'build.mjs')], { stdio: 'inherit', cwd: here });

const icon = path.join(root, 'app', 'public', 'icons', 'icon-512.png');
const electronVersion = JSON.parse(
  fs.readFileSync(path.join(here, 'node_modules', 'electron', 'package.json'), 'utf8'),
).version;
/** @type {import('electron-builder').Configuration} */
const config = {
  appId: 'net.homenet.planner',
  electronVersion,
  productName: 'HomeNet Planner',
  copyright: 'HomeNet Planner',
  directories: { output: path.join(root, 'dist', 'desktop'), buildResources: path.join(here, 'build') },
  // The main process is one bundled file; the app has no runtime packages of its own.
  files: ['dist/**/*', '!dist/**/*.map', 'package.json'],
  extraResources: [{ from: bundle, to: 'homenet', filter: ['node/**/*', 'app/**/*'] }],
  // The packaged app's name: its install folder (%LOCALAPPDATA%\Programs\homenet-planner) and settings folder.
  extraMetadata: { name: 'homenet-planner', version },
  npmRebuild: false,
  nodeGypRebuild: false,
  asar: true,
  publish: null,
  win: {
    icon,
    target: [{ target: 'nsis', arch: ['x64'] }],
    artifactName: 'HomeNet-Planner-Setup-${version}-x64.${ext}',
  },
  // One click, for this Windows user only: no admin prompt, and it installs to their own folder.
  nsis: {
    oneClick: true,
    perMachine: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'HomeNet Planner',
    runAfterFinish: true,
    // HomeNet's data lives in %LOCALAPPDATA%\HomeNet and is never removed by uninstalling.
    deleteAppDataOnUninstall: false,
  },
  linux: { icon, target: ['dir'], category: 'Network', executableName: 'homenet-planner' },
};

const targets =
  target === 'win-x64'
    ? Platform.WINDOWS.createTarget(['nsis'], Arch.x64)
    : Platform.LINUX.createTarget(['dir'], Arch.x64);
const out = await build({ projectDir: here, targets, config, publish: 'never' });
for (const f of out) console.log(`  ${path.relative(root, f)}`);
