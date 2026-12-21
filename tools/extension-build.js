#!/usr/bin/env node
const { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { dirname, join, relative, sep } = require('node:path');
const { crc32, deflateRawSync } = require('node:zlib');

const ROOT = join(__dirname, '..');
const SRC = join(ROOT, 'extension');
const DIST = join(ROOT, 'dist');
const STORE_ORIGIN = 'https://inspekt.gg';

const FILES = ['manifest.json', 'background.js', 'popup.html', 'popup.js', 'popup.css'];
const DIRS = ['content', 'lib', 'sites', 'icons'];
const SKIP = new Set(['.svg', '.md', '.json']);
const SKIP_NAMES = new Set(['make-icons.js']);

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

function collect() {
  const rels = [...FILES];
  for (const d of DIRS) {
    for (const p of walk(join(SRC, d))) {
      const name = p.slice(p.lastIndexOf(sep) + 1);
      const ext = name.slice(name.lastIndexOf('.'));
      if (SKIP.has(ext) || SKIP_NAMES.has(name)) continue;
      rels.push(relative(SRC, p).split(sep).join('/'));
    }
  }
  return rels;
}

const TEXT = /\.(js|html|css|json)$/;

// Use scheme and host only: a manifest match pattern takes no port and Firefox refuses one.
function patternOf(origin) {
  const u = new URL(origin);
  return `${u.protocol}//${u.hostname}`;
}

function manifestFor(target, origin) {
  const m = JSON.parse(readFileSync(join(SRC, 'manifest.json'), 'utf8'));
  if (target === 'chrome') {
    delete m.browser_specific_settings;
    delete m.background.scripts;
  } else {
    delete m.minimum_chrome_version;
    delete m.background.service_worker;
  }
  let text = JSON.stringify(m, null, 2) + '\n';
  if (origin) text = text.split(STORE_ORIGIN).join(patternOf(origin));
  return text;
}

function contentOf(rel, target, origin) {
  if (rel === 'manifest.json') return Buffer.from(manifestFor(target, origin));
  const buf = readFileSync(join(SRC, rel));
  if (!origin || !TEXT.test(rel)) return buf;
  return Buffer.from(buf.toString('utf8').split(STORE_ORIGIN).join(origin));
}

const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (10 << 5) | 8;

function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const packed = deflateRawSync(data, { level: 9 });
    const stored = packed.length >= data.length;
    const body = stored ? data : packed;
    const method = stored ? 0 : 8;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(DOS_TIME, 10);
    lh.writeUInt16LE(DOS_DATE, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, body);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(DOS_TIME, 12);
    ch.writeUInt16LE(DOS_DATE, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + body.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i < 0 ? null : (process.argv[i + 1] ?? '');
}

const version = JSON.parse(readFileSync(join(SRC, 'manifest.json'), 'utf8')).version;
const files = collect();
const originArg = arg('--origin');

if (process.argv.includes('--origin')) {
  let u;
  try {
    u = new URL(originArg);
  } catch {
    u = null;
  }
  if (!u || !/^https?:$/.test(u.protocol) || u.origin !== originArg.replace(/\/$/, '')) {
    console.error('--origin takes an origin such as http://127.0.0.1:8145 (scheme, host, optional port, no path)');
    process.exit(2);
  }
  if (u.origin === STORE_ORIGIN) {
    console.error(`--origin ${STORE_ORIGIN} is the store build; run without --origin`);
    process.exit(2);
  }
  for (const target of ['chrome', 'firefox']) {
    const out = unpacked(`inspekt-lens-dev-${target}`, target, u.origin);
    console.log(`dev build for ${u.origin}, ${target}: ${relative(ROOT, out)} (${files.length} files). Not for the stores.`);
  }
} else {
  mkdirSync(DIST, { recursive: true });
  for (const target of ['chrome', 'firefox']) {
    const entries = files.map((rel) => ({ name: rel, data: contentOf(rel, target, null) }));
    const file = join(DIST, `inspekt-lens-${target}-${version}.zip`);
    const buf = zip(entries);
    writeFileSync(file, buf);
    const out = unpacked(`inspekt-lens-${target}`, target, null);
    console.log(`${relative(ROOT, file)}: ${entries.length} files, ${buf.length} bytes; unpacked in ${relative(ROOT, out)}`);
  }
}

// Unpacked builds use the per-browser manifest: Chromium rejects background.scripts in the shared one as manifest v2 only.
function unpacked(name, target, origin) {
  const out = join(DIST, name);
  rmSync(out, { recursive: true, force: true });
  for (const rel of files) {
    const dest = join(out, ...rel.split('/'));
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, contentOf(rel, target, origin));
  }
  return out;
}
