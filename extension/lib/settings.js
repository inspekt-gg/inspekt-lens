// extension/lib/settings.js: the settings in chrome.storage.local, read
// defensively. Whatever is stored (nothing, an older shape, a value typed by
// hand in the devtools), readSettings returns a complete, in-bounds object.
// Pure, shared by background.js and popup.js. content/runtime.js reads only
// the six it needs (renderGrid, viewIn3d, view3dOpens, view, hqButton,
// compareButton) with the same defaults.

export const FREE_PICTURES_PER_DAY = 20;

export const SETTINGS_DEFAULTS = Object.freeze({
  renderGrid: false, // spends quota, so off until the owner turns it on
  freePictures: false,
  viewIn3d: true,
  // One render in flight per still worker on the render box, which runs six
  // (deploy/render/compose.yml); CONCURRENCY_MAX lets a user raise it to 8.
  // 2 Oct timing at 3: each still took the same 0.6 s as at 1, and pictures
  // came 0.22 s apart instead of 0.55 s.
  concurrency: 6,
  sessionCap: 300,
  view: 'hero',
  // Where "View in 3D" opens the item: 'modal', the embeddable viewer in a
  // window over the marketplace page (content/modal.js), or 'tab', the studio
  // in a new tab as before 5 October. A ctrl-, shift- or middle-click opens a
  // tab whatever this says. Since 10 December 2026 (ext-free) a plain click
  // opens the window with no key too, on a free pass (background.js).
  view3dOpens: 'modal',
  // extension-tier: the HQ button on an item's own view. On by default, like the
  // 3D link: it spends nothing until somebody presses it.
  hqButton: true,
  // extension-compare: the floating Compare control on a marketplace's list
  // pages, and how many compare tiles are in flight at once beside the grid's
  // (lib/queue.js, "THE COMPARE LANE"). The control spends nothing until a
  // compare is started.
  compareButton: true,
  compareConcurrency: 2,
});

export const CONCURRENCY_MAX = 8;
export const SESSION_CAP_MAX = 100000;
export const VIEW_CHOICES = ['front', 'hero', 'back'];
export const VIEW3D_OPENS = ['modal', 'tab'];
export const SETTINGS_KEYS = Object.keys(SETTINGS_DEFAULTS);

const int = (v) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return Number.isInteger(n) ? n : null;
};

/** Any stored object onto a complete settings object. */
export function readSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = SETTINGS_DEFAULTS;
  const conc = int(r.concurrency);
  const cap = int(r.sessionCap);
  const cmp = int(r.compareConcurrency);
  return {
    renderGrid: typeof r.renderGrid === 'boolean' ? r.renderGrid : d.renderGrid,
    freePictures: typeof r.freePictures === 'boolean' ? r.freePictures : d.freePictures,
    viewIn3d: typeof r.viewIn3d === 'boolean' ? r.viewIn3d : d.viewIn3d,
    concurrency: conc === null ? d.concurrency : Math.min(CONCURRENCY_MAX, Math.max(1, conc)),
    sessionCap: cap === null ? d.sessionCap : Math.min(SESSION_CAP_MAX, Math.max(1, cap)),
    view: VIEW_CHOICES.includes(r.view) ? r.view : d.view,
    view3dOpens: VIEW3D_OPENS.includes(r.view3dOpens) ? r.view3dOpens : d.view3dOpens,
    hqButton: typeof r.hqButton === 'boolean' ? r.hqButton : d.hqButton,
    compareButton: typeof r.compareButton === 'boolean' ? r.compareButton : d.compareButton,
    compareConcurrency: cmp === null ? d.compareConcurrency : Math.min(CONCURRENCY_MAX, Math.max(1, cmp)),
  };
}

export const gridOn = (settings, kind) => settings.renderGrid && (kind !== 'none' || settings.freePictures);

export const gridPatch = (on, kind) => (kind === 'none' ? { renderGrid: on, freePictures: on } : { renderGrid: on });

// ---- the render key -----------------------------------------------------------
// /api/still's key grammar (render-api.md, Parameters): /^[a-z0-9_-]{4,64}$/i.
const KEY_PATTERN = /^[a-z0-9_-]{4,64}$/i;

/**
 * What kind of key this is. The extension takes the secret key and nothing
 * else (ext-parity, 10 October 2026); the other kinds are told apart so the
 * popup can refuse them by name and the background can stay idle:
 *   secret       cs2sk_: the background fetches stills with it and mints the
 *                3D window's tokens from it, on any paid plan
 *   publishable  cs2pk_: refused; an install that stored one before 10
 *                October makes no request with it
 *   token        cs2tk_: refused
 *   invalid      anything else that is not empty
 *   none         empty
 */
export function keyKind(key) {
  const k = typeof key === 'string' ? key.trim() : '';
  if (!k) return 'none';
  if (!KEY_PATTERN.test(k)) return 'invalid';
  if (k.startsWith('cs2sk_')) return 'secret';
  if (k.startsWith('cs2pk_')) return 'publishable';
  if (k.startsWith('cs2tk_')) return 'token';
  return 'invalid';
}

/**
 * What the popup stores when Save is pressed on `value`, or null for a key it
 * refuses (nothing is stored then). A secret key is stored as renderKey, and
 * with it renderGrid true when no boolean is stored under renderGrid yet, so a
 * new user who pastes a key sees renders without finding the switch (1.0.2).
 * A stored false, the user's own choice, stays off. `stored` is what
 * chrome.storage.local holds for renderGrid.
 */
export function keySavePatch(value, stored) {
  if (keyKind(value) !== 'secret') return null;
  const patch = { renderKey: value.trim() };
  if (typeof stored?.renderGrid !== 'boolean') patch.renderGrid = true;
  return patch;
}

/**
 * Whether a string is a free pass (ext-free, 10 December 2026): the credential
 * POST /api/token answers with when no key is sent, cs2xf_ and the token's own
 * alphabet. It is not a key kind: nothing stores one, and the popup refuses it
 * like any other string that is not a secret key.
 */
export const isFreePass = (t) => typeof t === 'string' && t.length <= 128 && /^cs2xf_[a-z0-9_-]{4,}$/i.test(t);

/** What the popup says to any key that is not the secret key. */
export const SECRET_KEY_TEXT = 'Paste your secret key (cs2sk_) from your dashboard at inspekt.gg: the Extension key tab on Lens, Keys & origins on other plans.';

/** The first 6 characters and an ellipsis, which for a real key is only its prefix. */
export function maskKey(key) {
  const k = typeof key === 'string' ? key.trim() : '';
  return k ? `${k.slice(0, 6)}…` : '';
}

// ---- connecting from the dashboard (1.0.4) ---------------------------------------
// The exact shape of a secret key the server makes (server/tenants.js SECRET_RE).
export const SECRET_SHAPE = /^cs2sk_[0-9a-f]{48}$/;
const DASHBOARD_ORIGIN = 'https://inspekt.gg';

/**
 * The first 14 characters of a secret key, the same string as /api/account/me's
 * secret.prefix for it, or null for any other key. content/connect.js tells
 * the dashboard this, never the key.
 */
export function keyPrefix(key) {
  const k = typeof key === 'string' ? key.trim() : '';
  return SECRET_SHAPE.test(k) ? k.slice(0, 14) : null;
}

/**
 * Whether a runtime message comes from content/connect.js in the top frame of
 * an inspekt.gg/dashboard tab: this extension, a tab, frame 0, the dashboard's
 * URL, and its origin where the browser names one.
 */
export function isDashboardSender(sender, extensionId) {
  return Boolean(sender) && sender.id === extensionId && Boolean(sender.tab) && sender.frameId === 0
    && String(sender.url ?? '').startsWith(`${DASHBOARD_ORIGIN}/dashboard`)
    && (sender.origin === undefined || sender.origin === DASHBOARD_ORIGIN);
}
