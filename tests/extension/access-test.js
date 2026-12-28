#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { check, ok, report } = require('../lib/check');

const EXT = path.resolve(__dirname, '..', '..', 'extension');
const SCRIPT_DIRS = ['content', 'lib', 'sites'];
const FILES = ['background.js', 'popup.js', ...SCRIPT_DIRS.flatMap((d) => fs.readdirSync(path.join(EXT, d)).filter((f) => f.endsWith('.js')).sort().map((f) => `${d}/${f}`))];
const read = (file) => fs.readFileSync(path.join(EXT, file), 'utf8');
const code = (file) => read(file).replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/^\s*\/\/.*$/gm, '');
const CODE = Object.fromEntries(FILES.map((f) => [f, code(f)]));

const found = (pattern) => FILES.flatMap((f) => [...CODE[f].matchAll(pattern)].map((m) => `${f}: ${m[1] ?? m[0]}`));

const INSPEKT = 'https://inspekt.gg/*';
const MARKETS = [
  'https://csfloat.com/*', 'https://*.csfloat.com/*', 'https://tradeit.gg/*', 'https://*.tradeit.gg/*',
  'https://dmarket.com/*', 'https://www.dmarket.com/*', 'https://market.csgo.com/*',
];
const STEAM_PAGES = ['https://steamcommunity.com/id/*/inventory*', 'https://steamcommunity.com/profiles/*/inventory*', 'https://steamcommunity.com/tradeoffer/*', 'https://steamcommunity.com/market/listings/730/*'];

function manifestChecks() {
  console.log('\n1. what the manifest asks for');
  const m = JSON.parse(read('manifest.json'));
  const unique = (list) => [...new Set(list)].sort();
  const extra = (list, allowed) => unique(list).filter((x) => !allowed.includes(x));
  check('the manifest has no key beyond these', extra(Object.keys(m), [
    'manifest_version', 'name', 'version', 'description', 'minimum_chrome_version', 'browser_specific_settings', 'icons',
    'permissions', 'host_permissions', 'background', 'action', 'content_scripts', 'web_accessible_resources']), []);
  check('the one permission is storage', m.permissions, ['storage']);
  check('host access: inspekt.gg, the four markets and steamcommunity.com', extra(m.host_permissions, [INSPEKT, ...MARKETS, 'https://steamcommunity.com/*']), []);
  const GRANTED_HOSTS = [INSPEKT, 'https://csfloat.com/*', 'https://*.csfloat.com/*', 'https://tradeit.gg/*', 'https://*.tradeit.gg/*', 'https://dmarket.com/*', 'https://www.dmarket.com/*', 'https://market.csgo.com/*', 'https://steamcommunity.com/*'];
  check('  exactly this list, and nothing optional: a longer one makes the browser ask every user again',
    [m.host_permissions, m.optional_permissions, m.optional_host_permissions], [GRANTED_HOSTS, undefined, undefined]);
  const hostOf = (pattern) => pattern.replace(/^(https:\/\/[^/]+)\/.*$/, '$1/*');
  check('  every page a script runs on is inside that access', extra(m.content_scripts.flatMap((c) => c.matches.map(hostOf)), m.host_permissions), []);
  const scripts = m.content_scripts.flatMap((c) => c.matches);
  check('scripts run on the four markets, on Steam inventory, trade offer and CS2 market listing pages and on two pages of inspekt.gg',
    extra(scripts, [...MARKETS, ...STEAM_PAGES, 'https://inspekt.gg/embed*', 'https://inspekt.gg/dashboard*']), []);
  check('  on Steam, on those pages alone', unique(scripts.filter((p) => p.includes('steamcommunity'))), [...STEAM_PAGES].sort());
  check('extension files are readable from the same markets and steamcommunity.com',
    extra(m.web_accessible_resources.flatMap((w) => w.matches), [...MARKETS, 'https://steamcommunity.com/*']), []);
}

function requestChecks() {
  console.log('\n2. every request the code can make');
  check('fetch: the extension\'s own key file, the token, the catalog and a still', found(/((?:\w+\.)?\bfetch\b(?:\((?:chrome\.runtime\.getURL\('[^']*'|[^,)]*))?)/g), [
    "background.js: fetch(chrome.runtime.getURL('config.local.json'",
    'background.js: fetch(TOKEN_URL',
    'background.js: fetch(CATALOG_URL',
    'background.js: fetch(url',
    'content/main-tap.js: window.fetch',
    'content/main-tap.js: window.fetch',
    'content/main-tap.js: fetch(input',
  ]);
  ok('  the token\'s address is /api/token on inspekt.gg', /const TOKEN_URL = `\$\{ORIGIN\}\/api\/token`;/.test(CODE['background.js'])
    && /export const ORIGIN = 'https:\/\/inspekt\.gg';/.test(CODE['lib/params.js']) && /import \{[^}]*\bORIGIN\b[^}]*\} from '\.\/lib\/params\.js';/.test(CODE['background.js']));
  ok('  the catalog\'s address is on inspekt.gg', /export const CATALOG_URL = 'https:\/\/inspekt\.gg\/assets\/skins\.json';/.test(CODE['lib/catalog.js']));
  ok('  a still is refused unless its address starts with https://inspekt.gg/api/still?',
    /const STILL_PREFIX = `\$\{ORIGIN\}\/api\/still\?`;/.test(CODE['background.js'])
      && /async function requestStill\(url, signal\) \{\s*if \(!url\.startsWith\(STILL_PREFIX\)\) throw /.test(CODE['background.js'])
      && /request: requestStill,/.test(CODE['background.js'])
      && [...CODE['background.js'].matchAll(/\bfetchStill\(url, /g)].length === 3
      && [...CODE['background.js'].matchAll(/\brequestFreeStill\(url, signal/g)].length === 3);
  check('  content/main-tap.js passes the page\'s own request on, unchanged', found(/\b(nativeFetch[.(][^;]*)/g), ['content/main-tap.js: nativeFetch.apply(this ?? window, arguments)']);
  check('import(): the extension\'s own files', found(/(?<![.\w])(import\([^)]*\))/g), ['content/isolated.js: import(chrome.runtime.getURL(f)']);
  check('XMLHttpRequest: content/main-tap.js alone, which reads the page\'s', found(/\b(XMLHttpRequest)\b/g), ['content/main-tap.js: XMLHttpRequest']);
  check('no other way to send', found(/\b(sendBeacon|WebSocket|EventSource|WebTransport|RTCPeerConnection|importScripts|SharedWorker|navigator\.serviceWorker|new Worker|new Image|window\.open|location\.(?:assign|replace)|\.submit)\b/g), []);
  check('elements that load an address: two frames', found(/createElement\('(iframe|script|link|object|embed|form|video|audio)'\)/g), ['content/frame-host.js: iframe', 'content/modal.js: iframe']);
  for (const f of ['content/modal.js', 'content/frame-host.js']) {
    ok(`  ${f} frames https://inspekt.gg/embed? and refuses another address`,
      /const EMBED_ORIGIN = 'https:\/\/inspekt\.gg';/.test(CODE[f]) && /const EMBED_PREFIX = `\$\{EMBED_ORIGIN\}\/embed\?`;/.test(CODE[f]) && /!url\.startsWith\(EMBED_PREFIX\)/.test(CODE[f]));
  }
  check('the popup loads its own two files', [...read('popup.html').matchAll(/(?:src|href)="([^"]+)"/g)].map((x) => x[1]).sort(), ['popup.css', 'popup.js']);
  check('  and no style names an address', /url\(|@import/.test(read('popup.css')), false);
}

function addressChecks() {
  console.log('\n3. every address in the code');
  const hosts = {};
  for (const f of FILES) {
    for (const [, host] of CODE[f].matchAll(/https?:\/\/([a-z0-9*.-]+)/gi)) (hosts[host] ??= new Set()).add(f);
  }
  check('the hosts', Object.keys(hosts).sort(), ['community.akamai.steamstatic.com', 'inspekt.gg', 'steamcommunity-a.akamaihd.net', 'steamcommunity.com', 'www.w3.org']);
  const at = (host) => [...hosts[host] ?? []];
  check('  steamcommunity.com: the origin content/frame-host.js answers to', at('steamcommunity.com'), ['content/frame-host.js']);
  ok('    in a constant used for postMessage', /const PAGE_ORIGIN = 'https:\/\/steamcommunity\.com';/.test(CODE['content/frame-host.js'])
    && (CODE['content/frame-host.js'].match(/PAGE_ORIGIN/g) ?? []).length === 2 && /window\.parent\.postMessage\(msg, PAGE_ORIGIN\)/.test(CODE['content/frame-host.js']));
  check('  Steam\'s picture hosts: the start of an item\'s picture address, in two adapters',
    [at('community.akamai.steamstatic.com'), at('steamcommunity-a.akamaihd.net')], [['sites/steam.js'], ['sites/tradeit.js']]);
  check('    which no code loads', found(/(iconUrl)/g).map((x) => x.split(':')[0]).filter((f) => !f.startsWith('sites/') && f !== 'content/adapter-api.js'), []);
}

function accountChecks() {
  console.log('\n4. the account');
  check('no cookie, no site storage', found(/(document\.cookie|cookieStore|chrome\.cookies|browser\.cookies|\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b)/g), []);
  check('no Steam session id, partner, token, sell, buy or login address', found(/(g_sessionID|sessionid|steamLogin|g_steamID|partner_steamid|trade_offer_access_token|sellitem|buylisting|\/login|oauth_token|webapi_token)/gi), []);
  check('  Steam\'s trade offers: the path of its pages and the path of the one answer it reads there', found(/\/\^(.*(?:tradeoffer|partnerinventory).*)\/;/gi),
    ['sites/steam.js: \\/tradeoffer\\/(?:new|\\d+)\\/?$', 'sites/steam.js: \\/tradeoffer\\/(?:new|\\d+)\\/partnerinventory\\/?$']);
  check('    and nowhere else, so nothing accepts, declines, sends or confirms an offer', found(/(tradeoffer|partnerinventory)/gi), ['sites/steam.js: tradeoffer', 'sites/steam.js: tradeoffer', 'sites/steam.js: partnerinventory']);
  check('  Steam\'s market: the start of its pages\' paths, and the path of the one answer it reads', found(/(market\/\w*)/gi), ['content/isolated.js: market/', 'sites/steam-market.js: market/actions']);
  check('no code built from text, and no HTML written from text',
    found(/(\beval\s*\(|new Function|\bFunction\(|innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|DOMParser|setTimeout\(\s*['"`])/g), []);
  check('chrome.*: storage, messages, tabs and the extension\'s own state',
    [...new Set(found(/\bchrome\.([a-zA-Z]+)/g).map((x) => x.split(': ')[1]))].sort(), ['management', 'permissions', 'runtime', 'storage', 'tabs']);
  check('scripted clicks: the popup\'s Save button and the "Save picture" download', found(/([\w$'().#]+\.click\(\))/g),
    ["popup.js: $('keySave').click()", 'content/compare-view.js: a.click()']);
}

manifestChecks();
requestChecks();
addressChecks();
accountChecks();
process.exit(report() ? 1 : 0);
