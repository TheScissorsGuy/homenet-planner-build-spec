#!/usr/bin/env node
/**
 * Zip an extension folder for "Install from zip":  pnpm pack-extension <folder> [out.zip]
 * Checks that manifest.json parses and names files that exist; skips node_modules, .git and dot
 * files. (The server validates the manifest fully when you install it.)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [src, out] = process.argv.slice(2);
if (!src) {
  console.error('Usage: pack-extension <folder> [out.zip]');
  process.exit(1);
}
const dir = path.resolve(src);
let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
} catch (e) {
  console.error(`manifest.json: ${e.message}`);
  process.exit(1);
}
const c = manifest.contributes ?? {};
const named = [
  manifest.backend,
  ...['pages', 'deviceTabs', 'widgets'].flatMap((k) => (c[k] ?? []).map((x) => x.entry)),
];
const missing = named.filter((p) => p && !fs.existsSync(path.join(dir, p)));
if (missing.length) {
  console.error(`Files named in manifest.json are missing: ${missing.join(', ')}`);
  process.exit(1);
}

const files = [];
(function walk(rel) {
  for (const ent of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
    const r = rel ? `${rel}/${ent.name}` : ent.name;
    if (ent.isDirectory()) walk(r);
    else if (ent.isFile()) files.push(r);
  }
})('');

// A zip with deflated entries (local headers, central directory, end record).
const locals = [];
const centrals = [];
let offset = 0;
for (const name of files.sort()) {
  const data = fs.readFileSync(path.join(dir, name));
  const deflated = zlib.deflateRawSync(data);
  const nameBuf = Buffer.from(name, 'utf8');
  const crc = zlib.crc32(data);
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(20, 4);
  head.writeUInt16LE(0x0800, 6); // UTF-8 names
  head.writeUInt16LE(8, 8); // deflate
  head.writeUInt32LE(crc, 14);
  head.writeUInt32LE(deflated.length, 18);
  head.writeUInt32LE(data.length, 22);
  head.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(deflated.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt32LE(offset, 42);
  locals.push(head, nameBuf, deflated);
  centrals.push(central, nameBuf);
  offset += head.length + nameBuf.length + deflated.length;
}
const cd = Buffer.concat(centrals);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(cd.length, 12);
end.writeUInt32LE(offset, 16);
const target = path.resolve(out ?? `${manifest.id}-${manifest.version}.zip`);
fs.writeFileSync(target, Buffer.concat([...locals, cd, end]));
console.log(`Packed ${files.length} files into ${target}`);
