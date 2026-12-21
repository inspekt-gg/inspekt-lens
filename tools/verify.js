#!/usr/bin/env node
'use strict';

const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync, readFileSync, readdirSync, statSync } = require('node:fs');
const path = require('node:path');
const { crc32, inflateRawSync, inflateSync } = require('node:zlib');

const ROOT = path.join(__dirname, '..');

const STORES = [
  { name: 'Chrome Web Store', id: 'ddanhiacpjpjnbjibjjpnmeoieplfioi', updateUrl: 'https://clients2.google.com/service/update2/crx' },
  { name: 'Microsoft Edge Add-ons', id: 'haeejpgfiogkcgpcfejajpfljfdiagii', updateUrl: 'https://edge.microsoft.com/extensionwebstorebase/v1/crx' },
];
const STORE_FILES = {
  chrome: ['_metadata/verified_contents.json', '_metadata/computed_hashes.json'],
  firefox: ['META-INF/cose.manifest', 'META-INF/cose.sig', 'META-INF/manifest.mf', 'META-INF/mozilla.sf', 'META-INF/mozilla.rsa'],
};
const MAX_FILE_BYTES = 64 * 1024 * 1024;

function readFolder(dir) {
  const files = new Map();
  const walk = (rel) => {
    for (const entry of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile()) files.set(name, readFileSync(path.join(dir, name)));
      else throw new Error(`${name} is neither a file nor a folder`);
    }
  };
  walk('');
  return files;
}

function zipOf(buf) {
  if (buf.toString('latin1', 0, 4) !== 'Cr24') return buf;
  if (buf.readUInt32LE(4) !== 3) throw new Error('this .crx is not version 3');
  return buf.subarray(12 + buf.readUInt32LE(8));
}

function readZip(buf) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a .crx, .xpi or .zip file');
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('the zip directory is damaged');
    const method = buf.readUInt16LE(at + 10);
    const sum = buf.readUInt32LE(at + 16);
    const packed = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    if (name.endsWith('/') && size === 0) continue;
    if (files.has(name)) throw new Error(`${name} is in the zip twice`);
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`${name} has no zip header`);
    if (size > MAX_FILE_BYTES) throw new Error(`${name} is larger than 64 MB`);
    const localNameLength = buf.readUInt16LE(local + 26);
    if (buf.toString('utf8', local + 30, local + 30 + localNameLength) !== name) throw new Error(`${name} has two names in the zip`);
    const start = local + 30 + localNameLength + buf.readUInt16LE(local + 28);
    const body = buf.subarray(start, start + packed);
    if (method !== 0 && method !== 8) throw new Error(`${name} uses an unknown zip method`);
    const data = method === 8 ? inflateRawSync(body, { maxOutputLength: size + 1 }) : body;
    if (data.length !== size || crc32(data) !== sum) throw new Error(`${name} is damaged`);
    files.set(name, data);
  }
  return files;
}

function readPackage(target) {
  if (!existsSync(target)) throw new Error('no such file or folder');
  const files = statSync(target).isDirectory() ? readFolder(target) : readZip(zipOf(readFileSync(target)));
  if (!files.has('manifest.json')) throw new Error('no manifest.json at the top. Give the folder that holds manifest.json, or a .crx, .xpi or .zip file');
  return files;
}

function parseManifest(files) {
  try { return JSON.parse(files.get('manifest.json').toString('utf8')); } catch { throw new Error('manifest.json is not JSON'); }
}

const extensionId = (key) => [...createHash('sha256').update(Buffer.from(String(key), 'base64')).digest('hex').slice(0, 32)]
  .map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');

const sorted = (v) => (Array.isArray(v) ? v.map(sorted)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

function pixelsOf(png) {
  if (png.toString('latin1', 1, 4) !== 'PNG') return null;
  let header = null;
  const data = [];
  for (let i = 8; i + 12 <= png.length; i += 12 + png.readUInt32BE(i)) {
    const type = png.toString('latin1', i + 4, i + 8);
    const body = png.subarray(i + 8, i + 8 + png.readUInt32BE(i));
    if (type === 'IHDR') header = body;
    else if (type === 'IDAT') data.push(body);
    else if (!['IEND', 'pHYs', 'sRGB', 'gAMA'].includes(type)) return null;
  }
  const [depth, color, , , interlace] = header.subarray(8);
  if (depth !== 8 || color !== 6 || interlace) return null;
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const stride = width * 4;
  const raw = inflateSync(Buffer.concat(data), { maxOutputLength: MAX_FILE_BYTES });
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? out[y * stride + x - 4] : 0;
      const up = y ? out[(y - 1) * stride + x] : 0;
      const corner = y && x >= 4 ? out[(y - 1) * stride + x - 4] : 0;
      const p = left + up - corner;
      const [dl, du, dc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
      const guess = [0, left, up, (left + up) >> 1, dl <= du && dl <= dc ? left : du <= dc ? up : corner][filter];
      out[y * stride + x] = raw[y * (stride + 1) + 1 + x] + guess;
    }
  }
  return { width, height, out };
}

function samePicture(a, b) {
  const [p, q] = [pixelsOf(a), pixelsOf(b)];
  if (!p || !q || p.width !== q.width || p.height !== q.height) return false;
  for (let i = 0; i < p.out.length; i += 4) {
    const alpha = p.out[i + 3];
    if (q.out[i + 3] !== alpha) return false;
    for (let c = 0; c < 3; c++) if (Math.abs(p.out[i + c] - q.out[i + c]) * alpha > 255) return false;
  }
  return true;
}

function compareManifest(theirs, ours, target, notes) {
  const m = { ...theirs };
  const problems = [];
  if (target === 'chrome') {
    const store = STORES.find((s) => s.updateUrl === m.update_url);
    if (store) { notes.push(`update_url in manifest.json (${store.name})`); delete m.update_url; }
    if (m.key !== undefined && STORES.some((s) => s.id === extensionId(m.key) && (!store || s === store))) { notes.push('the store\'s public key in manifest.json'); delete m.key; }
  }
  for (const k of new Set([...Object.keys(m), ...Object.keys(ours)])) {
    if (same(m[k], ours[k])) continue;
    problems.push(`manifest.json, "${k}": ${JSON.stringify(m[k]) ?? 'absent'} here, ${JSON.stringify(ours[k]) ?? 'absent'} in the build`);
  }
  return problems;
}

function verify(target) {
  const files = readPackage(target);
  const manifest = parseManifest(files);
  const browser = manifest.browser_specific_settings || [...files.keys()].some((n) => n.startsWith('META-INF/')) ? 'firefox' : 'chrome';
  const build = readFolder(path.join(ROOT, 'dist', `inspekt-lens-${browser}`));
  const ours = parseManifest(build);
  if (manifest.version !== ours.version) {
    return { browser, version: manifest.version, notes: [], problems: [`this package is version ${manifest.version} and this source is ${ours.version}. Compare the same version`] };
  }

  const notes = [];
  const problems = [];
  const redrawn = [];
  for (const [name, data] of files) {
    if (name === 'manifest.json') problems.push(...compareManifest(manifest, ours, browser, notes));
    else if (!build.has(name)) {
      if (STORE_FILES[browser].includes(name)) notes.push(name);
      else problems.push(`${name}: not in the build (${data.length} bytes)`);
    } else if (!data.equals(build.get(name))) {
      if (browser === 'chrome' && /^icons\/[^/]+\.png$/.test(name) && samePicture(data, build.get(name))) redrawn.push(name);
      else problems.push(`${name}: differs (${data.length} bytes here, ${build.get(name).length} in the build)`);
    }
  }
  for (const name of build.keys()) if (!files.has(name)) problems.push(`${name}: missing from this package`);
  if (redrawn.length) notes.push(`${redrawn.length} icons saved again by the browser, with the same pixels`);
  return { browser, version: manifest.version, notes, problems, count: build.size };
}

function main() {
  const targets = process.argv.slice(2);
  if (!targets.length || targets.some((t) => t.startsWith('-'))) {
    console.error('usage: node tools/verify.js <unpacked extension folder, .crx, .xpi or .zip> [more]');
    return 2;
  }
  execFileSync(process.execPath, [path.join(__dirname, 'extension-build.js')], { stdio: ['ignore', 'ignore', 'inherit'] });
  let code = 0;
  for (const target of targets) {
    console.log(target);
    let r;
    try { r = verify(target); } catch (err) {
      console.log(`  CANNOT READ: ${err.message}`);
      code = 2;
      continue;
    }
    console.log(`  version ${r.version}, compared with the ${r.browser === 'firefox' ? 'Firefox' : 'Chrome and Edge'} build`);
    for (const n of r.notes) console.log(`  allowed: ${n}`);
    for (const p of r.problems) console.log(`  DIFFERENT: ${p}`);
    console.log(r.problems.length ? `  NO MATCH: ${r.problems.length} difference${r.problems.length === 1 ? '' : 's'}` : `  MATCH: all ${r.count} files are this source`);
    if (r.problems.length) code = Math.max(code, 1);
  }
  return code;
}

process.exitCode = main();
