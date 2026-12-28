// extension/background.js: the service worker (an ES module). It holds the
// render key, the catalog and the render queue, and is the only part of the
// extension that makes a request:
//
//   GET https://inspekt.gg/assets/skins.json   at most once a day, revalidated
//                                              with its ETag, kept in Cache Storage
//   GET https://inspekt.gg/api/still?...       one per queued job, the key, or
//                                              with no key the free pass, in
//                                              the x-cs2-key header
//   POST https://inspekt.gg/api/token          with a secret key, at most about once
//                                              in 8 minutes: the token the "View in
//                                              3D" window's frame carries. With no
//                                              key (ext-free, 10 December 2026): the
//                                              free pass the same frame and the grid's
//                                              free pictures carry
//   the extension's own config.local.json      the optional key file
//
// Content scripts talk to it over a port named 'inspekt-lens' (see
// content/runtime.js): hello, resolve, want, visible, release, embed, hq,
// hq-close, compare-plan, compare-want, compare-release, timing in; embed-ready,
// resolved, image, failed, embed, compare-plan out. The popup
// uses one-off messages: status, clear-cache, resume. The dashboard's content
// script (content/connect.js) sends two, taken only from the top frame of an
// inspekt.gg/dashboard tab (lib/settings.js isDashboardSender): connect-state,
// answered with the stored key's first 14 characters, and connect, which
// carries a new secret key to store as if it were pasted in the popup.
//
// HQ (extension-tier): 'hq' asks for an item's front and back at 1200 x 630
// (lib/params.js buildHqUrls), queued as two renders with { always: true }, so
// they go out with the grid toggle off, and a side not already in the cache
// fails at once with the reason when the queue is stopped, paused for the
// month's quota or capped (lib/queue.js). Each side's subscriber is
// "hq:<view>:<listing id>", which content/runtime.js tells apart from a card.
//
// COMPARE (extension-compare; one flow on the page since ext-compare, 8
// October): the compare view in the marketplace page (content/compare-view.js)
// asks 'compare-plan' (what these items would use at this view and quality)
// and 'compare-want' (queue their tiles), and 'compare-release' when it closes
// or moves on. Each tile goes through the queue's compare lane (lib/queue.js)
// as the subscriber "cmp:<view>:<quality>:<listing id>" (lib/compare.js
// tileSub) and comes back as 'image' or 'failed', as a card's does, as a
// data: URL. The HQ
// size the server allows is read from x-cs2-still-max on the stills this worker
// fetches.
//
// THE "VIEW IN 3D" WINDOW (content/modal.js) frames inspekt.gg/embed in the
// marketplace page. Its URL carries a credential the page can read, so it is
// never the secret key: it is a token minted from it at POST /api/token, which
// lasts 10 minutes. The POST names this extension's page as its Origin, so the
// server serves that token from the marketplaces on every plan (server/
// tenants.js AN EXTENSION TOKEN). One token is kept and reused until it has
// two minutes left (embedCredential). The content script is told on 'hello'
// and on every change of key that the worker can serve a window
// ('embed-ready'); until it has said so, a pill opens the studio in a tab.
//
// THE FREE PASS (ext-free, 10 December 2026). The single-item window asks with
// mode 'window' (content/runtime.js openWindow), and takes a free pass when
// there is no key, or when the server refuses the key for the viewer: the mint
// answers key_unknown, plan_required or not_in_plan, or the frame says one of
// those or quota_exceeded and asks again with mode 'free' (content/modal.js).
// The pass is POST /api/token with no x-cs2-key: a cs2xf_ string the server
// binds to this machine's address, good for 10 minutes, kept and renewed as a
// token is. A free frame takes no embed commands, so the compare view's
// viewers, which send them, ask with no mode and get the key's own token or
// no_key, never a pass. A refused key whose pass is refused too says the key's
// reason, as before. With no key at all the grid's pictures are asked for with
// the same pass (1.4.0), once the user has turned Render grid pictures on with
// no key (lib/settings.js gridOn). A refused key gets no free pictures.
//
// THE KEY is the account's secret key (cs2sk_) and nothing else (ext-parity,
// 10 October 2026). This worker fetches each still with it in x-cs2-key, keeps
// the still in Cache Storage for 24 hours, and hands it to the tab as a data:
// URL. It comes in from the popup, config.local.json or the dashboard's
// 'connect', and never goes out: no message to a page or a content script,
// frame URL or log carries it. A stored publishable key
// (cs2pk_, from before 10 October) or a token makes no request; the popup
// asks for the secret key.
// The popup is told the key's kind, its source and its first six characters.
//
// Firefox runs this same file as a non-persistent event page (manifest
// background.scripts) and also stops it when idle, so the rule below holds there.
// Chrome stops an idle extension worker after about 30 seconds and starts it
// again on the next event, so nothing here may depend on memory surviving:
// the session count, the stats and a stop, a pause or a used day the server asked for go to
// chrome.storage.session; the catalog and the stills go to Cache Storage.

import './content/adapter-api.js';
import { CATALOG_MAX_AGE_MS, CATALOG_URL, buildCatalogIndex, catalogIsStale, lookupCatalog } from './lib/catalog.js';
import { mergeInspect } from './lib/inspect.js';
import { HQ_VIEWS, ORIGIN, STILL_VIEWS, buildEmbedUrl, buildHqUrls, buildStillUrl, buildStudioUrl, itemFacts, linkNote, pickStillSize, stillView } from './lib/params.js';
import { COMPARE_MAX, COMPARE_VIEWS, QUALITIES, compareCost, gradeOf, tileSize, tileSub } from './lib/compare.js';
import { RenderQueue } from './lib/queue.js';
import { SECRET_SHAPE, SETTINGS_KEYS, gridOn, isDashboardSender, isFreePass, keyKind, keyPrefix, keySavePatch, maskKey, readSettings } from './lib/settings.js';

const L = globalThis.__inspektLens;
const PORT_NAME = 'inspekt-lens';
// How long the server's last word on HQ (x-cs2-still-max) is believed.
const STILL_MAX_FRESH_MS = 7 * 24 * 60 * 60 * 1000;
const STILL_CACHE = 'inspekt-lens-stills-v1';
const CATALOG_CACHE = 'inspekt-lens-catalog-v1';
// A stored still is shown for 24 hours from when the server sent it and then
// asked for again: the Terms (3.5) allow a copy for that long, it is the
// browser cache's own max-age on a still, and a renderer change reaches us
// within a day.
const STILL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CATALOG_RETRY_MS = 60 * 60 * 1000;
const CATALOG_FAIL_WAIT_MS = 60 * 1000;
const KEEPALIVE_MS = 20 * 1000;
const MAX_ITEMS_PER_RESOLVE = 500;
const STILL_PREFIX = `${ORIGIN}/api/still?`;
const TOKEN_URL = `${ORIGIN}/api/token`;
// A token lasts 10 minutes (server/routes/token.js takes 1 to 3600 s) and is
// replaced when it has less than this left, so a window opened on it has its
// whole load and more. Short, because it sits in the frame's src, where any
// script on the marketplace page can read it and reuse it until it expires
// (S3-13, 29 October 2026). The embed sends it once, with the frame's own
// document request, so a viewer left open past the 10 minutes keeps working,
// and the next window opened asks for a fresh one.
const TOKEN_TTL_S = 600;
const TOKEN_MIN_LEFT_MS = 2 * 60 * 1000;
const TOKEN_FETCH_MS = 15000;
// The refusals of a key for the viewer itself, from the mint or the frame
// (content/modal.js KEY_REFUSED is the same list, and tests/extension holds
// them equal): a window takes a free pass then. Any other refusal, a rate
// limit or a network error is shown as it is.
const KEY_REFUSED = new Set(['key_unknown', 'plan_required', 'not_in_plan', 'quota_exceeded']);
const PASS_REFUSED = new Set(['token_expired', 'token_invalid']);

let settings = readSettings({});
let keyInfo = { key: '', source: null, kind: 'none' };
const ports = new Map(); // port id -> { id, port, chain }
let nextPortId = 1;
let statsTimer = 0;
let keepalive = 0;
let catalogState = null; // { index, rows, fetchedAt, checkAfter }
let catalogLoading = null;
let catalogFailedAt = 0;
// The token the window's frame carries with a secret key, and the secret key it
// was minted with (both in this worker's memory only; the token also in
// storage.session, so a worker that slept does not mint another).
let embedToken = null; // { token, expiresAt (ms), keyTag }
let tokenMinting = null;
// The free pass (ext-free), kept the same way, in storage.session as lensFree.
// It belongs to no key, so a change of key leaves it.
let freePass = null; // { token, expiresAt (ms) }
let freeMinting = null;
// Render timing each tab reports (content/runtime.js), by tab id.
const timings = new Map();

const queue = new RenderQueue({
  request: requestStill,
  cacheGet: stillCacheGet,
  cachePut: stillCachePut,
  deliver: deliverImage,
  fail: deliverFailure,
  onChange: publishStats,
  onSession: (n) => { chrome.storage.session.set({ lensSession: n }).catch(() => {}); },
});

// Registered synchronously, as an extension worker must, so the event that
// woke it is not missed.
chrome.runtime.onConnect.addListener(onConnect);
chrome.runtime.onMessage.addListener(onMessage);
chrome.storage.onChanged.addListener(onStorageChanged);

const ready = init();

async function init() {
  let hold = null;
  try {
    const [local, session] = await Promise.all([
      chrome.storage.local.get(SETTINGS_KEYS),
      chrome.storage.session.get(['lensSession', 'lensHold', 'lensTiming']),
    ]);
    settings = readSettings(local);
    if (Number.isInteger(session.lensSession) && session.lensSession >= 0) queue.session = session.lensSession;
    hold = session.lensHold;
    // Each tab's timing, so the popup still shows it after this worker slept and
    // the next tab's report does not write the others out of storage.
    if (session.lensTiming && typeof session.lensTiming === 'object') {
      for (const [tab, t] of Object.entries(session.lensTiming)) if (t && typeof t === 'object') timings.set(Number(tab), t);
    }
  } catch { /* defaults */ }
  queue.setConcurrency(settings.concurrency);
  queue.setCompareConcurrency(settings.compareConcurrency);
  queue.setCap(settings.sessionCap);
  await loadKey();
  // Last, because turning the queue on clears a stop: a stop or pause the
  // server asked for before this worker last slept still holds.
  if (hold && typeof hold === 'object') {
    if (hold.stopped && typeof hold.stopped === 'object') queue.stopped = hold.stopped;
    if (Number(hold.pausedUntil) > Date.now()) queue.pausedUntil = Number(hold.pausedUntil);
    if (Number(hold.dayUsedUntil) > Date.now()) queue.dayUsedUntil = Number(hold.dayUsedUntil);
    if (hold.lastError && typeof hold.lastError === 'object') queue.lastError = hold.lastError;
  }
  queue.pump();
  sweepStills().catch(() => {});
}

// ---- the key ----------------------------------------------------------------------
// The popup's pasted key wins; config.local.json (created by hand, gitignored)
// is the fallback; neither means no key, and the grid asks on the free pass.
async function loadKey() {
  let key = '';
  let source = null;
  try {
    const { renderKey } = await chrome.storage.local.get('renderKey');
    if (typeof renderKey === 'string' && renderKey.trim()) { key = renderKey.trim(); source = 'popup'; }
  } catch { /* none */ }
  if (!key) {
    const fileKey = await readConfigKey();
    if (fileKey) { key = fileKey; source = 'config'; }
  }
  const kind = keyKind(key);
  if (key !== keyInfo.key) embedToken = null;
  keyInfo = kind === 'none' ? { key: '', source: null, kind } : { key, source, kind };
  switchGrid();
  // The secret key renders, and no key asks on the free pass; any other kind leaves the queue idle.
  queue.setKeyState(kind === 'secret' ? 'ok' : kind);
}

function switchGrid() {
  queue.setEnabled(gridOn(settings, keyInfo.kind), settings.renderGrid ? keyRefusal() : null);
}

// The one kind of key that renders, and that mints the 3D window's tokens.
const hasSecret = () => keyInfo.kind === 'secret';
const takesFreePictures = () => keyInfo.kind === 'none' && gridOn(settings, 'none');

async function readConfigKey() {
  try {
    const res = await fetch(chrome.runtime.getURL('config.local.json'), { cache: 'no-store' });
    if (!res.ok) return '';
    const j = await res.json();
    return typeof j?.secretKey === 'string' ? j.secretKey.trim() : '';
  } catch {
    return ''; // no file is no key
  }
}

const keyStatus = () => ({ source: keyInfo.source, masked: maskKey(keyInfo.key), kind: keyInfo.kind });

// ---- the "View in 3D" window's credential ------------------------------------------
// Until 10 December 2026 this said whether there was a secret key. A window
// opens with no key now, on a free pass, so once this worker has answered it
// can serve one, and a pill that has not heard it is still a link to the studio.
function tellEmbedReady(portId) {
  const msg = { type: 'embed-ready', ready: true };
  if (portId !== undefined) post(portId, msg);
  else for (const id of ports.keys()) post(id, msg);
}

// A short tag of the secret key a stored token belongs to, so a token minted
// with an older key is never used. The first 16 hex digits of its SHA-256.
async function keyTag(key) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return [...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The credential for a frame, as { key, free? } or
 * { error: { code, status?, message?, retryAfter? } }.
 *   mode 'window'  the single-item window: the key's own token, else a free pass
 *                  (no key, or a key the mint refuses for the viewer)
 *   mode 'free'    a free pass only: the frame refused the key
 *   no mode        the compare view's viewers, which are sent commands a free
 *                  frame ignores: the key's own token, or no_key
 * `fresh` says the last frame's token was not accepted: mint another.
 */
async function embedCredential({ mode = null, fresh = false } = {}) {
  await ready;
  if (!mode && !hasSecret()) return { error: { code: 'no_key' } };
  let refused = null;
  if (mode !== 'free' && hasSecret()) {
    const own = await keyCredential(fresh);
    if (!own.error || !mode || !KEY_REFUSED.has(own.error.code)) return own;
    refused = own;
  }
  const pass = await freeCredential(fresh && mode === 'free');
  // A refused key whose pass is refused too says the key's reason, as before the free tier.
  return pass.error && refused ? refused : pass;
}

async function keyCredential(fresh) {
  const tag = await keyTag(keyInfo.key);
  const usable = (t) => t && t.keyTag === tag && t.expiresAt - Date.now() > TOKEN_MIN_LEFT_MS;
  if (fresh) {
    embedToken = null;
    await chrome.storage.session.set({ lensToken: null }).catch(() => {});
  }
  if (!usable(embedToken)) {
    try {
      const { lensToken } = await chrome.storage.session.get('lensToken');
      if (usable(lensToken) && keyKind(lensToken.token) === 'token') embedToken = lensToken;
    } catch { /* none kept */ }
  }
  if (usable(embedToken)) return { key: embedToken.token };
  if (!tokenMinting) tokenMinting = mintKeyToken(tag).finally(() => { tokenMinting = null; });
  return tokenMinting;
}

async function mintKeyToken(tag) {
  const secret = keyInfo.key;
  const got = await mintToken(secret);
  if (got.error) return got;
  // The key may have changed while the request was out.
  if (keyInfo.key !== secret) return { error: { code: 'lens_restarted' } };
  embedToken = { token: got.token, expiresAt: got.expiresAt, keyTag: tag };
  chrome.storage.session.set({ lensToken: embedToken }).catch(() => {});
  return { key: got.token };
}

// The free pass is kept and renewed as a token is, and asked for with no key.
async function freeCredential(fresh, refused = null) {
  const usable = (t) => t && isFreePass(t.token) && t.token !== refused && t.expiresAt - Date.now() > TOKEN_MIN_LEFT_MS;
  if (fresh) {
    freePass = null;
    await chrome.storage.session.set({ lensFree: null }).catch(() => {});
  }
  if (!usable(freePass)) {
    try {
      const { lensFree } = await chrome.storage.session.get('lensFree');
      if (usable(lensFree)) freePass = lensFree;
    } catch { /* none kept */ }
  }
  if (usable(freePass)) return { key: freePass.token, free: true };
  if (!freeMinting) freeMinting = mintFreePass().finally(() => { freeMinting = null; });
  return freeMinting;
}

async function mintFreePass() {
  const got = await mintToken(null);
  if (got.error) return got;
  freePass = { token: got.token, expiresAt: got.expiresAt };
  chrome.storage.session.set({ lensFree: freePass }).catch(() => {});
  return { key: got.token, free: true };
}

// POST /api/token with `secret` in x-cs2-key, or with none for a free pass.
// -> { token, expiresAt (ms) } or { error: { code, status?, message?, retryAfter? } }
async function mintToken(secret) {
  const headers = { 'content-type': 'application/json' };
  if (secret) headers['x-cs2-key'] = secret;
  let res;
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ttl: TOKEN_TTL_S }),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(TOKEN_FETCH_MS),
    });
  } catch {
    return { error: { code: 'network' } };
  }
  let json = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  const token = typeof json?.token === 'string' ? json.token : '';
  const expiresAt = Date.parse(json?.expiresAt ?? '');
  if (!res.ok || !(secret ? keyKind(token) === 'token' : isFreePass(token)) || !Number.isFinite(expiresAt)) {
    console.warn(`inspekt-lens: /api/token ${res.status} ${json?.code ?? ''}`.trim());
    const wait = Number.parseInt(res.headers.get('retry-after') ?? '', 10);
    return {
      error: {
        code: String(json?.code ?? 'token_failed'), status: res.status, message: String(json?.error ?? ''),
        ...(wait > 0 ? { retryAfter: Math.min(wait, 3600) } : {}),
      },
    };
  }
  return { token, expiresAt };
}

// The page a port's content script runs in, as an origin, for the embed's
// postMessage target (lib/params.js buildEmbedUrl keeps it only for the four
// markets).
function pageOrigin(port) {
  try { return new URL(String(port.sender?.origin ?? port.sender?.url ?? '')).origin; } catch { return null; }
}

async function answerEmbed(entry, msg) {
  const req = Number(msg.req);
  if (!Number.isInteger(req)) return;
  const answer = (body) => post(entry.id, { type: 'embed', req, ...body });
  const item = itemOf(msg.item);
  const index = item ? await catalog() : null;
  const row = item && index ? lookupCatalog(index, item) : null;
  if (!row) { answer({ error: { code: 'not_in_catalog' } }); return; }
  // ext-free: only the single-item window names a mode (content/runtime.js
  // openWindow), so only it can be given a free pass.
  const mode = msg.mode === 'window' || msg.mode === 'free' ? msg.mode : null;
  const cred = await embedCredential({ mode, fresh: msg.fresh === true });
  if (cred.error) { answer({ error: cred.error }); return; }
  const view = STILL_VIEWS.includes(msg.view) ? msg.view : settings.view;
  answer({ url: buildEmbedUrl(item, row, { view, origin: pageOrigin(entry.port), key: cred.key }), free: cred.free === true });
}

// ---- the catalog --------------------------------------------------------------------
async function catalog() {
  if (catalogState && Date.now() < catalogState.checkAfter) return catalogState.index;
  if (!catalogState && Date.now() - catalogFailedAt < CATALOG_FAIL_WAIT_MS) return null;
  if (!catalogLoading) {
    catalogLoading = loadCatalog()
      .then((s) => { if (s) catalogState = s; else catalogFailedAt = Date.now(); }, () => { catalogFailedAt = Date.now(); })
      .finally(() => { catalogLoading = null; });
  }
  await catalogLoading;
  return catalogState?.index ?? null;
}

async function loadCatalog() {
  const now = Date.now();
  // A Cache Storage that will not open (a profile it cannot write, a private
  // window) costs the copy, not the catalog: the list is fetched as if none were kept.
  const cache = await caches.open(CATALOG_CACHE).catch(() => null);
  let meta = {};
  try {
    const got = await chrome.storage.local.get('catalogMeta');
    if (got.catalogMeta && typeof got.catalogMeta === 'object') meta = got.catalogMeta;
  } catch { /* none */ }
  const cached = cache ? await cache.match(CATALOG_URL) : undefined;
  const pack = (rows, fetchedAt, checkAfter) => ({ index: buildCatalogIndex(rows), rows: rows.length, fetchedAt, checkAfter });
  if (cached && !catalogIsStale(meta.fetchedAt, now)) {
    return pack(await cached.json(), meta.fetchedAt, Number(meta.fetchedAt) + CATALOG_MAX_AGE_MS);
  }
  try {
    const headers = cached && meta.etag ? { 'if-none-match': meta.etag } : {};
    const res = await fetch(CATALOG_URL, { headers, credentials: 'omit', cache: 'no-store' });
    if (res.status === 304 && cached) {
      await chrome.storage.local.set({ catalogMeta: { ...meta, fetchedAt: now } });
      return pack(await cached.json(), now, now + CATALOG_MAX_AGE_MS);
    }
    if (!res.ok) throw new Error(`skins.json answered ${res.status}`);
    const rows = await res.clone().json();
    if (!Array.isArray(rows) || !rows.length) throw new Error('skins.json is not a list of rows');
    if (cache) await cache.put(CATALOG_URL, res).catch(() => {});
    await chrome.storage.local.set({ catalogMeta: { fetchedAt: now, etag: res.headers.get('etag') } }).catch(() => {});
    return pack(rows, now, now + CATALOG_MAX_AGE_MS);
  } catch (err) {
    console.warn('inspekt-lens: catalog refresh failed:', err);
    // An older list still names nearly every item; look again in an hour.
    if (cached) return pack(await cached.json(), Number(meta.fetchedAt) || 0, now + CATALOG_RETRY_MS);
    return null;
  }
}

// ---- the network and the still cache ---------------------------------------------------
async function requestStill(url, signal) {
  // The secret key goes to /api/still on inspekt.gg and nowhere else.
  if (!url.startsWith(STILL_PREFIX)) throw new Error('refusing to send the key to that URL');
  if (hasSecret()) return fetchStill(url, keyInfo.key, signal);
  if (!takesFreePictures()) throw new Error('refusing to ask for a picture with no key');
  return requestFreeStill(url, signal);
}

async function requestFreeStill(url, signal, refused = null) {
  const pass = await freeCredential(false, refused);
  if (!takesFreePictures()) return requestStill(url, signal);
  const res = pass.error ? mintRefusal(pass.error) : await fetchStill(url, pass.key, signal);
  if (res.status !== 200 && hasSecret()) return requestStill(url, signal);
  return refused === null && PASS_REFUSED.has(res.json?.code) ? requestFreeStill(url, signal, pass.key) : res;
}

const mintRefusal = ({ code, status = 0, message = '', retryAfter }) => ({
  status, headers: retryAfter ? { 'retry-after': String(retryAfter) } : {}, payload: null, json: { code, error: message },
});

async function fetchStill(url, credential, signal) {
  const started = Date.now();
  const res = await fetch(url, {
    headers: { 'x-cs2-key': credential, accept: 'image/webp, application/json' },
    signal,
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  });
  const headers = {};
  for (const name of ['content-type', 'cache-control', 'x-cs2-notes', 'x-cs2-counted', 'retry-after', 'x-request-id', 'x-cs2-still-max']) {
    const v = res.headers.get(name);
    if (v !== null) headers[name] = v;
  }
  if (res.status === 200 && credential === keyInfo.key) noteStillMax(headers['x-cs2-still-max']);
  let payload = null;
  let json = null;
  if (String(headers['content-type'] ?? '').toLowerCase().startsWith('image/')) {
    payload = { type: imageType(headers['content-type']), bytes: await res.arrayBuffer(), ms: Date.now() - started };
  } else {
    try { json = await res.json(); } catch { json = null; }
  }
  // 202 is the render queue saying the still keeps its place (lib/queue.js)
  if (res.status !== 200 && res.status !== 202) {
    console.warn(`inspekt-lens: /api/still ${res.status} ${json?.code ?? ''} ${headers['x-request-id'] ?? ''}`.trim());
  }
  return { status: res.status, headers, payload, json };
}

const imageType = (t) => {
  const m = /^\s*(image\/[a-z0-9.+-]+)/i.exec(String(t ?? ''));
  return m ? m[1].toLowerCase() : 'image/webp';
};

// Whether a stored still is inside its 24 hours.
function storedFresh(res) {
  const stored = Number(res?.headers.get('x-lens-stored-at'));
  return Number.isFinite(stored) && Date.now() - stored <= STILL_MAX_AGE_MS;
}

async function stillCacheGet(url) {
  const cache = await caches.open(STILL_CACHE);
  const res = await cache.match(url);
  if (!res) return null;
  if (!storedFresh(res)) {
    await cache.delete(url);
    return null;
  }
  return { type: imageType(res.headers.get('content-type')), bytes: await res.arrayBuffer() };
}

async function stillCachePut(url, payload) {
  if (!payload?.bytes) return;
  const cache = await caches.open(STILL_CACHE);
  await cache.put(url, new Response(payload.bytes, {
    headers: { 'content-type': payload.type, 'x-lens-stored-at': String(Date.now()) },
  }));
}

// Expired stills are deleted when read; this catches the ones never read
// again. At most once a day.
async function sweepStills() {
  const { stillSweepAt } = await chrome.storage.local.get('stillSweepAt');
  if (Number(stillSweepAt) > Date.now() - STILL_MAX_AGE_MS) return;
  await chrome.storage.local.set({ stillSweepAt: Date.now() });
  const cache = await caches.open(STILL_CACHE);
  for (const req of await cache.keys()) {
    if (!storedFresh(await cache.match(req))) await cache.delete(req);
  }
}

// Whether a still is held and fresh, without reading its bytes: what a compare
// plan counts as already on this computer.
async function stillCached(url) {
  if (!hasSecret()) return false;
  return storedFresh(await (await caches.open(STILL_CACHE)).match(url));
}

// ---- how large a still the server takes from this key (extension-compare) ----------------
// x-cs2-still-max rides on every answer to a key that may ask for HQ stills
// (server/still-hq.js), and on none while the server offers none. A served
// still without it says HQ is off for this key; one with it says how large.
// Kept in storage.local with when it was seen, so a compare planned before
// this browser session's first render still knows.
let stillMax = null; // { max, at }
function noteStillMax(value) {
  const n = Number(value);
  const max = Number.isInteger(n) && n > 1600 ? n : 0;
  const now = Date.now();
  if (stillMax && stillMax.max === max && now - stillMax.at < 60 * 60 * 1000) return;
  stillMax = { max, at: now };
  chrome.storage.local.set({ stillHqMax: stillMax }).catch(() => {});
}

async function knownHqMax() {
  if (!stillMax) {
    try {
      const { stillHqMax } = await chrome.storage.local.get('stillHqMax');
      if (stillHqMax && Number.isFinite(stillHqMax.max) && Number.isFinite(stillHqMax.at)) stillMax = stillHqMax;
    } catch { /* none */ }
  }
  return stillMax && Date.now() - stillMax.at < STILL_MAX_FRESH_MS ? stillMax.max : 0;
}

async function clearStills() {
  const cache = await caches.open(STILL_CACHE);
  const n = (await cache.keys()).length;
  await caches.delete(STILL_CACHE);
  return n;
}

// The picture goes to the content script as a data: URL in one port message.
// A 768x576 webp is tens of kilobytes, far under Chrome's 64 MB message cap,
// and each picture is sent once per tab however many cards show it.
function toDataUrl(payload) {
  const bytes = new Uint8Array(payload.bytes);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return `data:${imageType(payload.type)};base64,${btoa(bin)}`;
}

// ---- subscribers are "<port id>|<listing id>" ----------------------------------------------
const subId = (portId, listingId) => `${portId}|${listingId}`;
// An HQ side's "listing id" (extension-tier): content/runtime.js HQ_ID reads it back.
const hqId = (view, listingId) => `hq:${view}:${listingId}`;
// An item's own view's picture (content/runtime.js DETAIL_ID reads it back): the
// same still as the card's at the size of the larger box, so it is its own subscriber.
const detailId = (listingId) => `detail:${listingId}`;

function byPort(subIds) {
  const out = new Map();
  for (const s of subIds) {
    const bar = s.indexOf('|');
    const portId = Number(s.slice(0, bar));
    if (!out.has(portId)) out.set(portId, []);
    out.get(portId).push(s.slice(bar + 1));
  }
  return out;
}

function post(portId, msg) {
  const entry = ports.get(portId);
  if (!entry) return;
  try { entry.port.postMessage(msg); } catch { /* the tab went away */ }
}

function deliverImage(url, payload, subIds, meta) {
  const groups = byPort(subIds);
  if (!groups.size) return;
  const view = new URL(url).searchParams.get('view');
  const timing = { ms: payload?.ms ?? null, fromCache: !!meta?.fromCache };
  // The bytes, as a data: URL: the key is never in what a tab is sent.
  const dataUrl = toDataUrl(payload);
  for (const [portId, listingIds] of groups) post(portId, { type: 'image', listingIds, view, dataUrl, ...timing });
}

function deliverFailure(url, reason, subIds) {
  for (const [portId, listingIds] of byPort(subIds)) post(portId, { type: 'failed', listingIds, reason });
}

// ---- content scripts ---------------------------------------------------------------------------
function onConnect(port) {
  // Our own content scripts only, from a tab.
  if (port.name !== PORT_NAME || port.sender?.id !== chrome.runtime.id || !port.sender?.tab) {
    try { port.disconnect(); } catch { /* ignore */ }
    return;
  }
  const entry = { id: nextPortId++, port, chain: ready };
  ports.set(entry.id, entry);
  // One message at a time per tab, in order: a 'visible' must not overtake
  // the 'want' it follows while that one waits for the catalog. A window's
  // 'embed' goes beside the chain, so a token being minted for it never holds
  // the grid's wants up.
  port.onMessage.addListener((msg) => {
    if (msg?.type === 'embed') {
      ready.then(() => answerEmbed(entry, msg)).catch((err) => console.warn('inspekt-lens:', err));
      return;
    }
    entry.chain = entry.chain.then(() => onPortMessage(entry, msg)).catch((err) => console.warn('inspekt-lens:', err));
  });
  port.onDisconnect.addListener(() => {
    ports.delete(entry.id);
    const prefix = `${entry.id}|`;
    queue.releaseWhere((s) => s.startsWith(prefix));
  });
}

async function onPortMessage(entry, msg) {
  if (!msg || typeof msg !== 'object' || !ports.has(entry.id)) return;
  switch (msg.type) {
    case 'compare-plan':
      post(entry.id, { type: 'compare-plan', reqId: msg.reqId, plan: await comparePlan(msg.items, msg.view, msg.quality) });
      return;
    case 'compare-want':
      await compareWant(entry, msg);
      return;
    case 'compare-release':
      // The view closed, or moved off tiles it no longer shows: a still still
      // out is cancelled.
      for (const id of Array.isArray(msg.ids) ? msg.ids.slice(0, 200) : []) {
        if (typeof id === 'string' && id.startsWith('cmp:')) queue.release(subId(entry.id, id), false);
      }
      queue.pump();
      return;
    case 'resolve': {
      const list = Array.isArray(msg.items) ? msg.items.slice(0, MAX_ITEMS_PER_RESOLVE) : [];
      const index = await catalog();
      if (!index) return; // the content script asks again later
      const results = [];
      for (const raw of list) {
        const item = itemOf(raw);
        if (!item) continue;
        const row = lookupCatalog(index, item);
        results.push({
          listingId: item.listingId,
          catalogId: row ? row.id : null,
          studioUrl: row ? buildStudioUrl(item, row) : null,
          note: row ? linkNote(item, row) : null,
          // the window's header (content/modal.js)
          ...(row ? itemFacts(item, row) : {}),
          // the grade badge and the compare cards' fade and float (lib/compare.js)
          grade: row ? gradeOf(item, row) : null,
        });
      }
      post(entry.id, { type: 'resolved', results });
      return;
    }
    case 'want': {
      // The toggle may have gone on a moment before this worker's own
      // storage listener caught up; look again before dropping the want.
      if (!gridOn(settings, keyInfo.kind)) await reloadSettings();
      if (!settings.renderGrid) return;
      const item = itemOf(msg.item);
      if (!item || item.listingId !== String(msg.listingId)) return;
      const sub = subId(entry.id, msg.detail === true ? detailId(item.listingId) : item.listingId);
      if (!gridOn(settings, keyInfo.kind)) { deliverFailure(null, keyRefusal(), [sub]); return; }
      const index = await catalog();
      const row = index ? lookupCatalog(index, item) : null;
      if (!row) return;
      const box = msg.box && typeof msg.box === 'object' ? msg.box : {};
      const size = pickStillSize(Number(box.w), Number(box.h), Number(box.dpr));
      const url = buildStillUrl(item, row, { view: stillView(msg.view ?? settings.view), ...size });
      queue.want(sub, url, true);
      return;
    }
    case 'visible':
      queue.setVisible(subId(entry.id, String(msg.listingId)), msg.visible === true);
      return;
    case 'release':
      for (const id of Array.isArray(msg.listingIds) ? msg.listingIds : []) queue.release(subId(entry.id, String(id)), false);
      queue.pump();
      return;
    case 'hq': {
      // extension-tier: somebody pressed HQ on an item's own view. Both sides
      // are answered, as pictures or as the reason they will not come.
      const item = itemOf(msg.item);
      if (!item || item.listingId !== String(msg.listingId)) return;
      const subs = HQ_VIEWS.map((view) => subId(entry.id, hqId(view, item.listingId)));
      const refuse = (reason) => deliverFailure(null, reason, subs);
      const refusal = keyRefusal();
      if (refusal) return refuse(refusal);
      // A stopped, quota-paused or capped queue is left to lib/queue.js, which
      // checks the cache first: a side kept from an earlier look is shown, and
      // only a side that would need a request fails with the reason. Until 3
      // October this refused both sides here, before the cache was read.
      const index = await catalog();
      const row = index ? lookupCatalog(index, item) : null;
      if (!row) return refuse({ status: 0, code: 'not_in_catalog' });
      const urls = buildHqUrls(item, row);
      HQ_VIEWS.forEach((view, i) => queue.want(subs[i], urls[view], true, { always: true }));
      return;
    }
    case 'hq-close':
      // The view was closed: a side still rendering is cancelled.
      for (const view of HQ_VIEWS) queue.release(subId(entry.id, hqId(view, String(msg.listingId))), false);
      queue.pump();
      return;
    case 'hello':
      tellEmbedReady(entry.id);
      return;
    case 'timing': {
      const tabId = entry.port.sender?.tab?.id;
      if (tabId === undefined || !msg.summary || typeof msg.summary !== 'object') return;
      timings.set(tabId, { ...msg.summary, url: String(entry.port.sender?.url ?? '').slice(0, 200), at: Date.now() });
      chrome.storage.session.set({ lensTiming: Object.fromEntries(timings) }).catch(() => {});
      return;
    }
    default:
  }
}

// A content script's item, checked again, with what its own inspect link says
// laid over it (lib/inspect.js). A link that does not decode is dropped, and
// the item is drawn from its other fields.
function itemOf(raw) {
  const item = L.normalizeItem(raw);
  return item ? mergeInspect(item) : null;
}

// ---- compare (extension-compare) ------------------------------------------------------------------
// The refusal for a key an HQ view or a comparison cannot run with, or null.
// Only the secret key renders them; the pictures arrive as data: URLs, as the
// grid's do.
function keyRefusal() {
  switch (keyInfo.kind) {
    case 'secret': return null;
    case 'none': return { status: 0, code: 'no_key' };
    default: return { status: 0, code: 'bad_key' };
  }
}

const compareView = (v) => (COMPARE_VIEWS.includes(v) ? v : 'front');
const compareQuality = (q) => (QUALITIES.includes(q) ? q : 'standard');

/**
 * The tiles a comparison of `rawItems` makes at one view and quality: each
 * exact item the catalog knows, at the tile size the quality and the server
 * allow (null for HQ the server does not offer).
 * -> { view, quality, hqMax, size, tiles: [{ listingId, url }], missing: [listing ids], catalogReady }
 */
async function compareTiles(rawItems, rawView, rawQuality) {
  const view = compareView(rawView);
  const quality = compareQuality(rawQuality);
  const hqMax = await knownHqMax();
  const size = tileSize(quality, hqMax);
  const index = await catalog();
  const tiles = [];
  const missing = [];
  for (const raw of Array.isArray(rawItems) ? rawItems.slice(0, COMPARE_MAX) : []) {
    const item = itemOf(raw);
    if (!item) continue;
    const row = !item.stack && index ? lookupCatalog(index, item) : null;
    if (!row || !size) { missing.push(item.listingId); continue; }
    tiles.push({ listingId: item.listingId, url: buildStillUrl(item, row, { view, w: size[0], h: size[1] }) });
  }
  return { view, quality, hqMax, size, tiles, missing, catalogReady: Boolean(index) };
}

// What these items would use at this view and quality, for the view to say
// before it starts: an HQ still's unit cost above all.
async function comparePlan(rawItems, rawView, rawQuality) {
  const { view, quality, hqMax, size, tiles, catalogReady } = await compareTiles(rawItems, rawView, rawQuality);
  let cached = 0;
  for (const t of tiles) if (await stillCached(t.url).catch(() => false)) cached++;
  const remaining = Math.max(0, queue.opt.sessionCap - queue.session);
  return {
    key: keyInfo.kind,
    refusal: keyRefusal(),
    blocked: queue.blocked(),
    hqTile: tileSize('hq', hqMax),
    view,
    quality,
    size,
    cost: compareCost({ tiles: tiles.length, cached, w: size?.[0] ?? 0, h: size?.[1] ?? 0, remaining }),
    remaining,
    cap: queue.opt.sessionCap,
    catalogReady,
  };
}

// The view's tiles into the compare lane. Each answer goes back to the tab as
// 'image' or 'failed' under its subscriber name; a tile that cannot be asked
// for fails at once with the reason.
async function compareWant(entry, msg) {
  const { view, quality, size, tiles, missing } = await compareTiles(msg.items, msg.view, msg.quality);
  const sub = (id) => subId(entry.id, tileSub(view, quality, id));
  const refusal = keyRefusal();
  if (refusal) { deliverFailure(null, refusal, [...tiles.map((t) => sub(t.listingId)), ...missing.map(sub)]); return; }
  if (missing.length) deliverFailure(null, { status: 0, code: size ? 'not_in_catalog' : 'hq_unavailable' }, missing.map(sub));
  for (const t of tiles) queue.want(sub(t.listingId), t.url, true, { lane: 'compare' });
}

// ---- the popup -----------------------------------------------------------------------------------
function status(tabId) {
  return {
    stats: queue.snapshot(),
    key: keyStatus(),
    timing: timings.get(Number(tabId)) ?? null,
    catalog: catalogState ? { rows: catalogState.rows, fetchedAt: catalogState.fetchedAt } : null,
  };
}

// A key from the dashboard (content/connect.js), stored the way the popup's
// Save stores one; storage.onChanged then loads it and retries a stopped queue.
async function connect(key) {
  if (typeof key !== 'string' || !SECRET_SHAPE.test(key)) return { ok: false, reason: 'bad_key' };
  await chrome.storage.local.set(keySavePatch(key, await chrome.storage.local.get('renderGrid')));
  return { ok: true, holds: keyPrefix(key) };
}

function onMessage(msg, sender, sendResponse) {
  // The dashboard's content script, from the top frame of an inspekt.gg/dashboard tab.
  if (msg?.type === 'connect-state' || msg?.type === 'connect') {
    if (!isDashboardSender(sender, chrome.runtime.id)) return false;
    if (msg.type === 'connect-state') {
      const answer = () => sendResponse({ holds: keyPrefix(keyInfo.key) });
      ready.then(answer, answer);
    } else {
      connect(msg.key).then(sendResponse, () => sendResponse({ ok: false, reason: 'not_stored' }));
    }
    return true;
  }
  // Our own pages only (the popup, or popup.html opened in a tab): our id and
  // a URL inside the extension. A content script's sender URL is the page's,
  // and content scripts use the port.
  if (sender.id !== chrome.runtime.id || !String(sender.url ?? '').startsWith(chrome.runtime.getURL(''))) return false;
  const type = msg?.type;
  if (type === 'status') {
    ready.then(() => sendResponse(status(msg.tabId)), () => sendResponse(status(msg.tabId)));
    return true;
  }
  if (type === 'clear-cache') {
    ready.then(clearStills).then((cleared) => sendResponse({ ok: true, cleared }), (err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  if (type === 'resume') {
    ready.then(() => { queue.resume(); sendResponse(status(msg.tabId)); });
    return true;
  }
  return false;
}

async function reloadSettings() {
  settings = readSettings(await chrome.storage.local.get(SETTINGS_KEYS));
  queue.setConcurrency(settings.concurrency);
  queue.setCompareConcurrency(settings.compareConcurrency);
  queue.setCap(settings.sessionCap);
  switchGrid();
}

function onStorageChanged(changes, area) {
  if (area !== 'local') return;
  ready.then(async () => {
    if (SETTINGS_KEYS.some((k) => k in changes)) await reloadSettings();
    if ('renderKey' in changes) {
      await loadKey();
      queue.resume(); // a new key deserves a fresh try after a refusal
    }
    if ('renderKey' in changes || 'freePictures' in changes) tellEmbedReady();
    publishStats();
  }).catch((err) => console.warn('inspekt-lens:', err));
}

// ---- stats for the popup ---------------------------------------------------------------------------
// Written to chrome.storage.session (which content scripts cannot read) at most
// four times a second, so the popup can show the last numbers even while
// this worker sleeps.
function publishStats() {
  keepAwake(queue.rendering > 0);
  if (statsTimer) return;
  statsTimer = setTimeout(() => {
    statsTimer = 0;
    chrome.storage.session.set({
      lensStats: { ...queue.snapshot(), key: keyStatus(), at: Date.now() },
      lensHold: { stopped: queue.stopped, pausedUntil: queue.pausedUntil, dayUsedUntil: queue.dayUsedUntil, lastError: queue.lastError },
    }).catch(() => {});
  }, 250);
}

// A render can take up to 45 s with wait=1, longer than Chrome lets an idle
// worker live. Calling an extension API resets that timer.
function keepAwake(on) {
  if (on && !keepalive) {
    keepalive = setInterval(() => { chrome.runtime.getPlatformInfo().catch(() => {}); }, KEEPALIVE_MS);
  } else if (!on && keepalive) {
    clearInterval(keepalive);
    keepalive = 0;
  }
}
