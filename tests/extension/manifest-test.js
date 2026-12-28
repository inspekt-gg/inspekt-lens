#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { check, ok, report, score } = require('../lib/check');

const REPO = path.resolve(__dirname, '..', '..');
const EXT = path.join(REPO, 'extension');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

function main() {
  console.log('\n1. the manifest');
  let m = null;
  try { m = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8')); } catch (err) { console.log(`  ${err.message}`); }
  ok('manifest.json is valid JSON', m);
  if (!m) return;
  check('Manifest V3, named Inspekt Lens at version 1.4.0', [m.manifest_version, m.name, m.version], [3, 'Inspekt Lens', '1.4.0']);
  ok('a description of 132 characters or fewer (the Chrome Web Store limit) that does not call it a local build', typeof m.description === 'string' && m.description.length <= 132 && !/local|never published/i.test(m.description));
  check('a module service worker', [m.background?.service_worker, m.background?.type], ['background.js', 'module']);
  check('  and the same file as background.scripts, for Firefox (Chrome 121 and later ignores scripts beside a service worker)', m.background?.scripts, ['background.js']);
  check('storage is the only permission', m.permissions, ['storage']);
  for (const host of ['https://inspekt.gg/*', 'https://csfloat.com/*', 'https://tradeit.gg/*', 'https://dmarket.com/*', 'https://www.dmarket.com/*', 'https://market.csgo.com/*', 'https://steamcommunity.com/*']) {
    ok(`host access to ${host}`, m.host_permissions?.includes(host));
  }
  ok('Chrome 121 or later: a service_worker and scripts side by side, and content scripts in the MAIN world', Number(m.minimum_chrome_version) >= 121);
  const gecko = m.browser_specific_settings?.gecko ?? {};
  check('Firefox: the add-on id', gecko.id, 'extension@inspekt.gg');
  ok('Firefox 128 or later, for content scripts in the MAIN world', Number.parseFloat(gecko.strict_min_version) >= 128);
  check('Firefox: the data sent to inspekt.gg is declared (listing facts, and the render key)',
    [gecko.data_collection_permissions?.required, gecko.data_collection_permissions?.optional], [['websiteContent', 'authenticationInfo'], undefined]);
  ok('  and no permission beyond storage and host access, which Firefox asks for at install', !m.optional_permissions && !m.externally_connectable);

  console.log('\n2. the files it names');
  const named = new Set([m.background.service_worker, ...(m.background.scripts ?? []), m.action?.default_popup, ...Object.values(m.icons ?? {}), ...Object.values(m.action?.default_icon ?? {})]);
  for (const cs of m.content_scripts ?? []) for (const f of [...(cs.js ?? []), ...(cs.css ?? [])]) named.add(f);
  for (const w of m.web_accessible_resources ?? []) for (const r of w.resources ?? []) named.add(r);
  for (const f of named) ok(`${f} exists`, f && fs.existsSync(path.join(EXT, f)));
  const popup = fs.readFileSync(path.join(EXT, 'popup.html'), 'utf8');
  for (const ref of [...popup.matchAll(/(?:src|href)="([^"]+)"/g)].map((x) => x[1])) {
    ok(`popup.html's ${ref} exists`, fs.existsSync(path.join(EXT, ref)));
  }
  const popupJs = fs.readFileSync(path.join(EXT, 'popup.js'), 'utf8');
  ok('the popup\'s Local tag starts hidden, and shows only for installType development',
    /<span class="tag" id="localTag"[^>]* hidden>Local<\/span>/.test(popup)
      && /unpacked = \(await chrome\.management\.getSelf\(\)\)\.installType === 'development'/.test(popupJs) && /\$\('localTag'\)\.hidden = !unpacked;/.test(popupJs));
  ok('  and every line that names config.local.json is behind it', [...popupJs.matchAll(/^.*config\.local\.json.*$/gm)].map((x) => x[0])
    .filter((l) => !/^\s*\/\//.test(l)).every((l) => /unpacked \?|key\.source === 'config'/.test(l)));
  const SITE_HOSTS = { csfloat: 'csfloat.', tradeit: 'tradeit.', dmarket: 'dmarket.', marketcsgo: 'market.csgo.', steam: 'steamcommunity.', 'steam-market': 'steamcommunity.com/market/' };
  const originPattern = (p) => p.replace(/^(https:\/\/[^/]+)\/.*$/, '$1/*');
  for (const site of Object.keys(SITE_HOSTS)) {
    const entries = m.content_scripts.filter((cs) => cs.matches.some((p) => p.includes(SITE_HOSTS[site])));
    const main = entries.find((cs) => cs.world === 'MAIN');
    const iso = entries.find((cs) => !cs.world || cs.world === 'ISOLATED');
    check(`${site}: the MAIN half, in order, at document_start`,
      [main?.js, main?.run_at], [['content/adapter-api.js', `sites/${site}.js`, 'content/main-tap.js'], 'document_start']);
    check(`${site}: the isolated half is the loader alone, at document_start`,
      [iso?.js, iso?.run_at], [['content/isolated.js'], 'document_start']);
    check(`${site}: both halves match the same pages`, main?.matches, iso?.matches);
    const war = (m.web_accessible_resources ?? []).find((w) => w.resources.includes(`sites/${site}.js`));
    check(`${site}: what the loader imports is web accessible to the site`,
      ['content/adapter-api.js', 'content/swap.js', 'content/theme.js', 'content/modal.js', `sites/${site}.js`, 'content/hq.js', 'content/compare.js', 'content/runtime.js']
        .every((r) => war?.resources.includes(r))
        && main.matches.every((p) => war.matches.includes(originPattern(p))), true);
    check(`${site}: what content/compare.js imports is web accessible to the site`,
      ['lib/compare.js', 'lib/params.js', 'lib/inspect.js'].every((r) => war?.resources.includes(r)), true);
  }
  const loader = fs.readFileSync(path.join(EXT, 'content', 'isolated.js'), 'utf8');
  ok('the loader imports adapter-api.js, swap.js, theme.js, modal.js, the site, hq.js, compare.js and runtime.js, in that order',
    /\['content\/adapter-api\.js', 'content\/swap\.js', 'content\/theme\.js', 'content\/modal\.js', site, 'content\/hq\.js', 'content\/compare\.js', 'content\/runtime\.js'\]/.test(loader));
  const imports = (rel) => [...fs.readFileSync(path.join(EXT, rel), 'utf8').matchAll(/^\s*(?:import|export)[^'"]*from\s+'(\.[^']+)'/gm)]
    .map((x) => path.posix.join(path.posix.dirname(rel), x[1]));
  const exposed = new Set((m.web_accessible_resources ?? []).flatMap((w) => w.resources));
  const missing = [];
  for (const rel of exposed) for (const dep of imports(rel)) if (!exposed.has(dep)) missing.push(`${rel} -> ${dep}`);
  check('every module a web-accessible file imports is web accessible too', missing, []);
  check('content/compare.js brings the compare view in as a module, web accessible beside it', imports('content/compare.js').includes('content/compare-view.js') && exposed.has('content/compare-view.js'), true);
  const listed = (m.content_scripts ?? []).flatMap((cs) => cs.js.map((js) => `${cs.matches[0]} ${js}`));
  check('no file is listed twice for the same site', listed.length, new Set(listed).size);
  const frames = (m.content_scripts ?? []).filter((cs) => cs.js.includes('content/embed-frame.js'));
  check('content/embed-frame.js: one entry, every inspekt.gg/embed frame, at document_start',
    frames.map((cs) => [cs.matches, cs.js, cs.all_frames, cs.run_at, cs.world ?? 'ISOLATED']),
    [[['https://inspekt.gg/embed*'], ['content/embed-frame.js'], true, 'document_start', 'ISOLATED']]);
  ok('  inside the host access the extension already has', m.host_permissions.includes('https://inspekt.gg/*'));
  const hosts = (m.web_accessible_resources ?? []).filter((w) => w.resources.some((r) => r.startsWith('content/frame-host.')));
  check('content/frame-host.html and .js: one web_accessible_resources entry of their own, for https://steamcommunity.com/* alone',
    hosts.map((w) => [w.resources, w.matches]), [[['content/frame-host.html', 'content/frame-host.js'], ['https://steamcommunity.com/*']]]);
  const steamScripts = (m.content_scripts ?? []).filter((cs) => cs.js.includes('sites/steam.js') || (cs.js.includes('content/isolated.js') && cs.matches.some((p) => p.includes('steamcommunity.'))));
  check('Steam: both halves run on the inventory and trade offer pages, and the isolated one on CS2 market listing pages, and nowhere else',
    steamScripts.map((cs) => cs.matches), [...[0, 1].map(() => ['https://steamcommunity.com/id/*/inventory*', 'https://steamcommunity.com/profiles/*/inventory*', 'https://steamcommunity.com/tradeoffer/*']),
      ['https://steamcommunity.com/market/listings/730/*']]);
  check('  one stylesheet, content/tile-corner.css, with the isolated half on the inventory and trade offer pages',
    m.content_scripts.filter((cs) => cs.css).map((cs) => [cs.css, cs.js, cs.matches]), [[['content/tile-corner.css'], ['content/isolated.js'], steamScripts[0].matches]]);
  const connects = (m.content_scripts ?? []).filter((cs) => cs.js.includes('content/connect.js'));
  check('content/connect.js: one entry, the top frame of inspekt.gg/dashboard only, isolated, at document_idle',
    connects.map((cs) => [cs.matches, cs.js, cs.all_frames ?? false, cs.run_at, cs.world ?? 'ISOLATED']),
    [[['https://inspekt.gg/dashboard*'], ['content/connect.js'], false, 'document_idle', 'ISOLATED']]);
  ok('  inside the host access the extension already has, with storage still the only permission',
    m.host_permissions.includes('https://inspekt.gg/*') && JSON.stringify(m.permissions) === '["storage"]');

  const pngSize = (f) => {
    const b = fs.readFileSync(path.join(EXT, f));
    return b.slice(1, 4).toString('latin1') === 'PNG' ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null;
  };
  check('icons at 16, 32, 48 and 128, each a PNG of its size',
    Object.entries(m.icons ?? {}).map(([size, f]) => [size, pngSize(f)]),
    [['16', [16, 16]], ['32', [32, 32]], ['48', [48, 48]], ['128', [128, 128]]]);
  check('  the toolbar button takes the 16 and 32', m.action?.default_icon, { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png' });

  console.log('\n3. node --check');
  const files = walk(EXT);
  const loaderCheck = spawnSync(process.execPath, ['--check', path.join(EXT, 'content', 'isolated.js')], { encoding: 'utf8' });
  ok('extension/content/isolated.js', loaderCheck.status === 0 || console.log(loaderCheck.stderr));

  console.log('\n4. keys');
  const keyLike = /cs2[spt]k_[a-z0-9_-]{6,}/i;
  const leaks = files.filter((f) => !f.endsWith('.png') && keyLike.test(fs.readFileSync(f, 'utf8')));
  check('no key under extension/', leaks.map((f) => path.relative(REPO, f)), []);

  console.log('\n5. prose');
  const dashes = files.filter((f) => /\.(js|json|html|css|md)$/.test(f) && fs.readFileSync(f, 'utf8').includes('\u2014'));
  check('no em-dash under extension/', dashes.map((f) => path.relative(REPO, f)), []);
}

try { main(); } catch (err) { score.fail++; console.log(`  FAIL  ${err.stack}`); }
process.exit(report() ? 1 : 0);
