// extension/popup.js: the toolbar popup. Settings are written straight to
// chrome.storage.local (the background and the content scripts listen for
// the change); the live numbers come from chrome.storage.session, where the
// background writes them, and from a 'status' message when the popup opens.
//
// The popup never shows a key. It is told the key's kind, its source and its
// first six characters, which for a real key is only the prefix.
//
// The look is the website's (popup.css); the numbers are the same as before,
// as five tiles, a gauge for the session cap and a status dot.

import { EXTENSION_ONLY_TEXT, PLAN_REQUIRED_STOPPED_TEXT, POSITION_DEFAULT, POSITION_KEY, POSITION_LABEL, lensRateText, readStoredPosition, writeStoredPosition } from './lib/compare.js';
import { ORIGIN } from './lib/params.js';
import { CONCURRENCY_MAX, FREE_PICTURES_PER_DAY, SECRET_KEY_TEXT, SESSION_CAP_MAX, SETTINGS_KEYS, VIEW3D_OPENS, gridOn, gridPatch, keyKind, keySavePatch, readSettings } from './lib/settings.js';

const $ = (id) => document.getElementById(id);

let settings = readSettings({});
let key = { source: null, masked: '', kind: 'none' };
let stats = null;
let timing = null;
let tabId = null;
let unpacked = false; // loaded unpacked, not from a store (set at the foot of this file)
let position = POSITION_DEFAULT; // where Compare floats on the page; storage.sync, else local (lib/compare.js)

// The extension takes the secret key only: a publishable key or a token,
// pasted or stored before 10 October, is refused with the same sentence.
const KEY_WARNINGS = { publishable: SECRET_KEY_TEXT, token: SECRET_KEY_TEXT, invalid: SECRET_KEY_TEXT };
const SECRET_MODE_TEXT = 'Secret key: pictures load in the background and are kept on this machine for 24 hours.';
const FREE_TEXT = `${FREE_PICTURES_PER_DAY} free pictures a day without a key.`;
const FREE_USED_TEXT = `Today's ${FREE_PICTURES_PER_DAY} free pictures are used. They restart at 00:00 UTC. Lens has 5,000 a month for $5.`;
const KEY_BADGES = { publishable: 'cs2pk', secret: 'cs2sk', token: 'token', invalid: 'invalid', none: 'none' };
const opensRadios = () => [...document.querySelectorAll('input[name="view3dOpens"]')];
const positionRadios = () => [...document.querySelectorAll('input[name="comparePosition"]')];

// ---- settings --------------------------------------------------------------------
function renderSettings() {
  $('viewIn3d').checked = settings.viewIn3d;
  $('hqButton').checked = settings.hqButton;
  $('compareButton').checked = settings.compareButton;
  $('compareConcurrency').value = String(settings.compareConcurrency);
  $('concurrency').value = String(settings.concurrency);
  $('sessionCap').value = String(settings.sessionCap);
  $('view').value = settings.view;
  for (const r of opensRadios()) {
    r.checked = r.value === settings.view3dOpens;
    r.disabled = !settings.viewIn3d;
  }
  renderToggleNote();
  renderOpensNote();
  renderPosition();
}

// The six places for the Compare button, the chosen one marked; off with the Compare chip.
function renderPosition() {
  for (const r of positionRadios()) {
    r.checked = r.value === position;
    r.disabled = !settings.compareButton;
  }
  $('positionNow').textContent = `${POSITION_LABEL[position] ?? ''} of the page.`;
}

// What a plain click on a 3D link does with the key there is now. With no
// secret key the window opens on a free pass (ext-free, 10 December 2026), so
// the note says what the window is and nothing about a key.
function renderOpensNote() {
  const note = $('opensNote');
  if (!settings.viewIn3d) { note.textContent = ''; return; }
  if (settings.view3dOpens === 'tab') {
    note.textContent = 'The inspekt.gg studio, in a new tab.';
  } else if (key.kind === 'secret') {
    note.textContent = 'The 3D viewer over the listing: one embed view per item a day on the key. Ctrl-click opens a tab.';
  } else {
    note.textContent = 'The 3D viewer over the listing. Ctrl-click opens a tab.';
  }
}

function renderToggleNote() {
  const note = $('renderNote');
  const box = $('renderGrid');
  box.checked = gridOn(settings, key.kind);
  if (key.kind === 'none') {
    note.textContent = stats?.state === 'day_used' ? FREE_USED_TEXT : FREE_TEXT;
    box.disabled = false;
  } else if (key.kind !== 'secret') {
    note.textContent = 'The key cannot render from the extension; see Render key below.';
    box.disabled = !box.checked;
  } else {
    note.textContent = 'Queues renders on the inspekt.gg farm. Every render spends the key\'s monthly quota.';
    box.disabled = false;
  }
}

const save = (patch) => chrome.storage.local.set(patch).catch(() => {});

$('renderGrid').addEventListener('change', (e) => save(gridPatch(e.target.checked, key.kind)));
for (const name of ['viewIn3d', 'hqButton', 'compareButton']) {
  $(name).addEventListener('change', (e) => save({ [name]: e.target.checked }));
}
for (const name of ['concurrency', 'compareConcurrency']) {
  $(name).addEventListener('change', (e) => {
    save({ [name]: Math.min(CONCURRENCY_MAX, Math.max(1, Number.parseInt(e.target.value, 10) || 1)) });
  });
}

// extension-compare: starts picking on the tab this popup is over.
// The tab's own content script answers; on any other page there is none.
$('compareStart').addEventListener('click', async () => {
  const say = (t) => { $('compareNote').textContent = t; };
  if (tabId === null) { say('No tab to compare.'); return; }
  try {
    const r = await chrome.tabs.sendMessage(tabId, { type: 'compare-start' });
    if (r?.ok) { window.close(); return; }
    say(r?.reason === 'not_a_list_page'
      ? 'Open CSFloat\'s market, a tradeit.gg store or trade page, a DMarket item list or a Steam Market item page to compare its items.'
      : 'This page is still loading. Try again in a moment.');
  } catch {
    say('Compare works on CSFloat\'s market, tradeit.gg\'s store and trade pages, DMarket\'s item lists and Steam Market item pages.');
  }
});
$('sessionCap').addEventListener('change', (e) => {
  const n = Number.parseInt(e.target.value, 10);
  if (!Number.isInteger(n) || n < 1) { e.target.value = String(settings.sessionCap); return; }
  save({ sessionCap: Math.min(SESSION_CAP_MAX, n) });
});
$('view').addEventListener('change', (e) => save({ view: e.target.value }));
for (const r of opensRadios()) {
  r.addEventListener('change', (e) => { if (e.target.checked && VIEW3D_OPENS.includes(e.target.value)) save({ view3dOpens: e.target.value }); });
}
for (const r of positionRadios()) {
  r.addEventListener('change', async (e) => {
    if (!e.target.checked) return;
    position = e.target.value;
    renderPosition();
    // Pages already open move at once, through storage.onChanged.
    await writeStoredPosition(chrome.storage, position);
  });
}

// ---- numbers ----------------------------------------------------------------------
const time = (ms) => new Date(ms).toLocaleTimeString();
const errorText = (e) => (e ? [e.status || 'network', e.code].filter(Boolean).join(' ') : '');

function stateText(s) {
  switch (s.state) {
    case 'off': return ['Rendering is off.', false];
    case 'bad_key': return ['The key is not a secret key: the queue does nothing.', true];
    case 'day_used': return ['Paused until 00:00 UTC.', true];
    case 'stopped':
      if (key.kind === 'none') {
        return [s.error?.code === 'free_unavailable' ? 'The free pictures are switched off for now.'
          : `Stopped: inspekt.gg refused the free pictures (${errorText(s.error)}). Press Retry now.`, true];
      }
      if (s.error?.code === 'extension_only') return [EXTENSION_ONLY_TEXT, true];
      if (s.error?.code === 'key_unknown') return ['Stopped: this key was replaced or revoked. Press Connect to inspekt.gg to get the current one.', true];
      if (s.error?.code === 'plan_required') return [PLAN_REQUIRED_STOPPED_TEXT, true];
      return [`Stopped: the server refused the key (${errorText(s.error)}). Fix the key or the plan, then retry.`, true];
    case 'paused': {
      // The Lens per-minute limit says its own number and its wait, read from
      // the pause the queue is holding (the server's Retry-After).
      const lens = lensRateText(s.error, (s.pausedUntil - Date.now()) / 1000);
      if (lens) return [lens, true];
      return [`Paused until ${time(s.pausedUntil)} (${errorText(s.error)}).`, true];
    }
    case 'capped': return [`Session cap reached at ${s.session}. Raise the cap to render more.`, true];
    default: return [s.rendering ? 'Rendering.' : 'Idle.', false];
  }
}

function tile(id, n, tone) {
  const el = $(id);
  const v = Number.isFinite(n) ? n : 0;
  el.textContent = String(v);
  el.className = v === 0 ? 'zero' : (tone ?? '');
}

function renderStats() {
  if (!stats) return;
  const s = stats;
  tile('sQueued', s.queued);
  tile('sRendering', s.rendering, 'hot');
  tile('sDone', s.done);
  tile('sCache', s.fromCache);
  tile('sFailed', s.failed, 'bad');
  $('compareLive').textContent = s.compare && (s.compare.queued || s.compare.rendering)
    ? `Compare: ${s.compare.rendering} rendering, ${s.compare.queued} waiting` : '';
  $('session').textContent = `Session: ${s.session} of ${s.cap} network renders`
    + (s.counted ? `, ${s.counted} counted by the server` : '');
  const share = s.cap > 0 ? Math.min(1, s.session / s.cap) : 0;
  $('sessionFill').style.width = `${(share * 100).toFixed(1)}%`;
  $('sessionFill').className = share >= 1 ? 'gauge-fill full' : 'gauge-fill';
  const [text, bad] = stateText(s);
  $('state').textContent = text;
  $('state').className = bad ? 'state bad' : s.rendering ? 'state busy' : s.state === 'off' ? 'state' : 'state good';
  $('resume').hidden = !(s.state === 'stopped' || s.state === 'paused');
  renderTiming();
  renderConnect();
}

const sec = (ms) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)} s` : 'not yet');

function renderTiming() {
  const t = timing;
  $('timing').textContent = t && t.renders
    ? `This page: first ${sec(t.first)}, half ${sec(t.half)}, all ${sec(t.all)} of ${t.visible} in view; `
      + `${t.renders} shown (${t.fromCache} from cache), median ${sec(t.medianMs)} each`
      + (Number.isFinite(t.medianFetchMs) ? `, ${sec(t.medianFetchMs)} on the network` : '')
    : '';
}

// ---- the key ------------------------------------------------------------------------
function renderKey() {
  const where = key.source === 'popup' ? 'pasted in this popup' : key.source === 'config' ? 'from config.local.json' : '';
  $('keyNow').textContent = key.masked ? `${key.masked} ${where}` : unpacked ? 'No key. Connect, paste one below, or create config.local.json.' : 'No key. Connect, or paste one below.';
  $('keyBadge').textContent = KEY_BADGES[key.kind] ?? 'none';
  $('keyBadge').className = key.kind === 'secret' ? 'badge ok'
    : key.kind === 'publishable' || key.kind === 'token' || key.kind === 'invalid' ? 'badge bad' : 'badge';
  $('keyMode').textContent = key.kind === 'secret' ? SECRET_MODE_TEXT : '';
  $('keyRemove').hidden = key.source !== 'popup';
  // The HQ and Compare chips need a key to do anything (popup.html).
  $('extrasRow').hidden = key.kind === 'none';
  $('positionRow').hidden = key.kind === 'none';
  $('positionNow').hidden = key.kind === 'none';
  // So do the four fields, and without them the popup with Connect fits in 600 px.
  $('fieldsCard').hidden = key.kind === 'none';
  const warn = KEY_WARNINGS[key.kind];
  $('keyWarn').hidden = !warn;
  $('keyWarn').textContent = warn ?? '';
  renderToggleNote();
  renderOpensNote();
  renderConnect();
}

// Connect to inspekt.gg with no secret key, or with one the server no longer
// knows (replaced on the dashboard, or revoked); otherwise the dashboard link
// and the line about plans, which Connect makes moot and the 600 px cannot fit.
function renderConnect() {
  const show = key.kind !== 'secret' || (stats?.state === 'stopped' && stats.error?.code === 'key_unknown');
  $('connectRow').hidden = !show;
  $('dashLink').hidden = show;
  $('keyPlans').hidden = show;
}

// The dashboard opens on its keys; content/connect.js takes it from there.
const openDashboard = () => chrome.tabs.create({ url: `${ORIGIN}/dashboard?side=personal#keys` }).then(() => window.close(), () => {});
$('connect').addEventListener('click', openDashboard);
$('dashLink').addEventListener('click', openDashboard);

$('keySave').addEventListener('click', async () => {
  const input = $('keyInput');
  const value = input.value.trim();
  if (!value) return;
  const kind = keyKind(value);
  if (kind !== 'secret') {
    // Not stored: a key that cannot work would override a working one in
    // config.local.json.
    $('keyWarn').hidden = false;
    $('keyWarn').textContent = KEY_WARNINGS[kind] ?? KEY_WARNINGS.invalid;
    return;
  }
  input.value = '';
  // The first saved key also turns Render grid pictures on, unless the user
  // turned it off before; the change listener below checks the box.
  await save(keySavePatch(value, await chrome.storage.local.get('renderGrid')));
});
$('keyInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('keySave').click(); });
$('keyRemove').addEventListener('click', () => chrome.storage.local.remove('renderKey').catch(() => {}));

// ---- buttons ---------------------------------------------------------------------------
$('clearCache').addEventListener('click', async () => {
  $('cacheNote').textContent = 'Clearing...';
  try {
    const r = await chrome.runtime.sendMessage({ type: 'clear-cache' });
    $('cacheNote').textContent = r?.ok ? `Cleared ${r.cleared} picture${r.cleared === 1 ? '' : 's'}.` : `Failed: ${r?.error ?? 'no answer'}`;
  } catch (err) {
    $('cacheNote').textContent = `Failed: ${err.message}`;
  }
});

$('resume').addEventListener('click', () => refresh({ type: 'resume', tabId }));

// ---- live --------------------------------------------------------------------------------
async function refresh(msg = { type: 'status', tabId }) {
  try {
    const r = await chrome.runtime.sendMessage(msg);
    if (!r) return;
    stats = r.stats;
    key = r.key ?? key;
    timing = r.timing ?? timing;
    renderStats();
    renderKey();
  } catch { /* the worker is starting; storage.onChanged will catch up */ }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.lensStats?.newValue) {
    stats = changes.lensStats.newValue;
    if (stats.key) key = stats.key;
    renderStats();
    renderKey();
  }
  if (area === 'session' && changes.lensTiming?.newValue && tabId !== null) {
    timing = changes.lensTiming.newValue[tabId] ?? timing;
    renderTiming();
  }
  if ((area === 'sync' || area === 'local') && POSITION_KEY in changes) {
    readStoredPosition(chrome.storage).then((p) => { position = p; renderPosition(); });
  }
  if (area === 'local' && SETTINGS_KEYS.some((k) => k in changes)) {
    chrome.storage.local.get(SETTINGS_KEYS).then((raw) => { settings = readSettings(raw); renderSettings(); });
  }
});

// The browser may withhold the host access the manifest asks for: Firefox lets
// a user turn it off in about:addons, Chrome has "on click" site access. The
// content scripts then never run, so say so and offer the grant (a click in the
// popup is the user gesture permissions.request needs).
const HOSTS = chrome.runtime.getManifest().host_permissions ?? [];
async function checkAccess() {
  let has = true;
  try { has = !chrome.permissions?.contains || await chrome.permissions.contains({ origins: HOSTS }); } catch { /* assume yes */ }
  $('accessCard').hidden = has;
}
$('accessGrant').addEventListener('click', async () => {
  try {
    if (await chrome.permissions.request({ origins: HOSTS })) $('accessNote').textContent = 'Access allowed. Reload the tab.';
  } catch { /* refused or no gesture */ }
  checkAccess();
});

(async () => {
  // Loaded unpacked (Load unpacked, about:debugging, a dev build): the Local tag
  // and the config.local.json route are for the developer. getSelf needs no
  // permission; a store install, or no answer, shows neither.
  try { unpacked = (await chrome.management.getSelf()).installType === 'development'; } catch { /* a store install */ }
  $('localTag').hidden = !unpacked;
  checkAccess();
  try { settings = readSettings(await chrome.storage.local.get(SETTINGS_KEYS)); } catch { /* defaults */ }
  position = await readStoredPosition(chrome.storage);
  try {
    const { lensStats } = await chrome.storage.session.get('lensStats');
    if (lensStats) { stats = lensStats; if (lensStats.key) key = lensStats.key; }
  } catch { /* none yet */ }
  renderSettings();
  // The tab this popup opened over, for its page's timing. Its id needs no
  // "tabs" permission.
  try { [{ id: tabId = null } = {}] = await chrome.tabs.query({ active: true, currentWindow: true }); } catch { /* none */ }
  renderStats();
  renderKey();
  refresh();
})();
