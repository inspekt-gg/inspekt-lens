#!/usr/bin/env node
'use strict';

const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { crc32, deflateSync, inflateSync } = require('node:zlib');
const { check, ok, report } = require('./lib/check');

const ROOT = path.join(__dirname, '..');
const VERIFY = path.join(ROOT, 'tools', 'verify.js');
const CHROME_UPDATE = 'https://clients2.google.com/service/update2/crx';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lens-verify-'));

execFileSync(process.execPath, [path.join(ROOT, 'tools', 'extension-build.js')], { stdio: 'ignore' });
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8')).version;
const zipFor = (target) => fs.readFileSync(path.join(ROOT, 'dist', `inspekt-lens-${target}-${version}.zip`));

function run(target) {
  const r = spawnSync(process.execPath, [VERIFY, target], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr, different: [...r.stdout.matchAll(/^ {2}DIFFERENT: (.*)$/gm)].map((m) => m[1]) };
}

let n = 0;
function copyWith(target, change) {
  const dir = path.join(TMP, String(++n));
  fs.cpSync(path.join(ROOT, 'dist', `inspekt-lens-${target}`), dir, { recursive: true });
  change(dir);
  return run(dir);
}
function fileWith(name, bytes) {
  const file = path.join(TMP, name);
  fs.writeFileSync(file, bytes);
  return run(file);
}
const edit = (dir, file, fn) => { const p = path.join(dir, file); fs.writeFileSync(p, fn(fs.readFileSync(p, 'utf8'))); };
const editManifest = (dir, fn) => edit(dir, 'manifest.json', (t) => { const m = JSON.parse(t); fn(m); return JSON.stringify(m); });
const add = (dir, file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };

function crx(zip) {
  const head = Buffer.alloc(12);
  head.write('Cr24', 0, 'latin1');
  head.writeUInt32LE(3, 4);
  head.writeUInt32LE(40, 8);
  return Buffer.concat([head, Buffer.alloc(40, 7), zip]);
}

function pngChunk(type, body) {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'latin1');
  body.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}

function resavePng(file, change = (rows) => rows) {
  const b = fs.readFileSync(file);
  const chunks = [];
  for (let i = 8; i < b.length; i += 12 + b.readUInt32BE(i)) chunks.push([b.toString('latin1', i + 4, i + 8), b.subarray(i + 8, i + 8 + b.readUInt32BE(i))]);
  const rows = change(inflateSync(Buffer.concat(chunks.filter(([type]) => type === 'IDAT').map(([, d]) => d))));
  fs.writeFileSync(file, Buffer.concat([b.subarray(0, 8), pngChunk('IHDR', chunks[0][1]), pngChunk('IDAT', deflateSync(rows, { level: 0 })), pngChunk('IEND', Buffer.alloc(0))]));
}

console.log('\n1. what matches');
check('the build itself, as a folder', [copyWith('chrome', () => {}).code, copyWith('firefox', () => {}).code], [0, 0]);
check('the zips', [fileWith('a.zip', zipFor('chrome')).code, fileWith('a.xpi', zipFor('firefox')).code], [0, 0]);
check('a .crx', fileWith('a.crx', crx(zipFor('chrome'))).code, 0);
const installed = copyWith('chrome', (dir) => {
  editManifest(dir, (m) => { m.update_url = CHROME_UPDATE; });
  add(dir, '_metadata/verified_contents.json', '[]');
  add(dir, '_metadata/computed_hashes.json', '{}');
  resavePng(path.join(dir, 'icons', 'icon-48.png'));
});
check('an installed copy: the store\'s update_url and _metadata, and an icon the browser saved again', [installed.code, installed.different], [0, []]);
const signed = copyWith('firefox', (dir) => { for (const f of ['cose.manifest', 'cose.sig', 'manifest.mf', 'mozilla.sf', 'mozilla.rsa']) add(dir, `META-INF/${f}`, 'x'); });
check('a signed Firefox copy', [signed.code, signed.different], [0, []]);

console.log('\n2. what does not');
const differs = (name, target, change, want) => {
  const r = copyWith(target, change);
  ok(`${name}`, r.code === 1 && r.different.length === 1 && r.different[0].startsWith(want), JSON.stringify([r.code, r.different]));
};
differs('one more byte in a script', 'chrome', (d) => edit(d, 'background.js', (t) => `${t} `), 'background.js: differs');
differs('a file the build has not', 'chrome', (d) => add(d, 'content/extra.js', '1'), 'content/extra.js: not in the build');
differs('a missing file', 'chrome', (d) => fs.rmSync(path.join(d, 'lib', 'fade.js')), 'lib/fade.js: missing');
differs('one more permission', 'chrome', (d) => editManifest(d, (m) => m.permissions.push('cookies')), 'manifest.json, "permissions"');
differs('one more host', 'firefox', (d) => editManifest(d, (m) => m.host_permissions.push('https://example.com/*')), 'manifest.json, "host_permissions"');
differs('an update address that is not a store\'s', 'chrome', (d) => editManifest(d, (m) => { m.update_url = 'https://example.com/crx'; }), 'manifest.json, "update_url"');
differs('a public key that is not a store\'s', 'chrome', (d) => editManifest(d, (m) => { m.key = 'AAAA'; }), 'manifest.json, "key"');
differs('another file under _metadata', 'chrome', (d) => add(d, '_metadata/more.js', '1'), '_metadata/more.js: not in the build');
differs('a script under META-INF', 'firefox', (d) => add(d, 'META-INF/more.js', '1'), 'META-INF/more.js: not in the build');
differs('an icon with other pixels', 'chrome', (d) => resavePng(path.join(d, 'icons', 'icon-48.png'), (rows) => { rows[rows.length - 1] ^= 255; return rows; }), 'icons/icon-48.png: differs');
differs('another version', 'chrome', (d) => editManifest(d, (m) => { m.version = '9.9.9'; }), 'this package is version 9.9.9');

console.log('\n3. what cannot be read');
const damaged = Buffer.from(zipFor('chrome'));
damaged[2000] ^= 1;
check('a damaged zip', fileWith('damaged.zip', damaged).code, 2);
check('a file that is no package', fileWith('text.crx', Buffer.from('hello')).code, 2);
const parent = run(TMP);
ok('a folder with no manifest.json, and the message says which folder to give', parent.code === 2 && /Give the folder that holds manifest\.json/.test(parent.out));
check('no such path', run(path.join(TMP, 'none')).code, 2);
check('no argument', spawnSync(process.execPath, [VERIFY], { encoding: 'utf8' }).status, 2);

fs.rmSync(TMP, { recursive: true, force: true });
process.exitCode = report() ? 1 : 0;
