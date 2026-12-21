// extension/lib/catalog.js: a marketplace item onto a row of
// https://inspekt.gg/assets/skins.json, the catalog /api/still and the studio
// name items by. Pure: the background fetches and caches the file, this only
// reads rows.
//
// A row carries the catalog `id`, the `name` as Steam shows it without the ★
// ('Karambit | Doppler'), and the `itemIndex` and `paintKitIndex` an inspect
// link carries as its definition index and paint index (web/public/docs/
// render-api.md "Catalog ids"). On 2 October 2026 the file had 2,105 rows and
// every pair of indexes named one row.
//
// THE INDEXES WIN. Every Doppler and Gamma Doppler phase is a paint index of
// its own (Karambit | Doppler is 415 to 421), while all seven share one name.
// The market name is the fallback, for a site that does not send the indexes,
// and on a name that several rows share it needs the phase to pick one; with
// no phase it answers null rather than guess.
//
// An item with no finish (a vanilla knife, a case, an agent, a loose sticker or
// charm) has no row and maps to null, which tells the runtime to leave that
// card alone.

export const CATALOG_URL = 'https://inspekt.gg/assets/skins.json';
// At most one download a day (the brief), revalidated with the file's ETag.
export const CATALOG_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const WEARS = 'Factory New|Minimal Wear|Field-Tested|Well-Worn|Battle-Scarred';
const WEAR_SUFFIX = new RegExp(`\\s*\\((?:${WEARS})\\)\\s*$`, 'i');
const PHASE_WORDS = 'Phase [1-4]|Ruby|Sapphire|Black Pearl|Emerald';
// A phase a site wrote into the name itself, after the finish:
// 'Doppler (Factory New) - Phase 2', 'Doppler Phase 2 (Factory New)',
// 'Gamma Doppler - Emerald'. Only after the word Doppler, because Emerald and
// Ruby are also words in ordinary finish names (CZ75-Auto | Emerald, MP9 |
// Ruby Poison Dart).
const PHASE_IN_NAME = new RegExp(`(Doppler)\\s*(?:-|\\u2013|\\()?\\s*(${PHASE_WORDS})\\)?`, 'i');
const TRAILING_PHASE = new RegExp(`\\s*(?:-|\\u2013)\\s*(${PHASE_WORDS})\\s*$`, 'i');

// The kit-name token each phase is painted with in skins.json. Phase N matches
// both am_doppler_phaseN and am_gamma_doppler_phaseN (and the _b and _widow
// variants a few knives carry); the name has already picked the family.
const PHASE_KIT = {
  phase1: /doppler_phase1(?:_|$)/,
  phase2: /doppler_phase2(?:_|$)/,
  phase3: /doppler_phase3(?:_|$)/,
  phase4: /doppler_phase4(?:_|$)/,
  ruby: /ruby_marbleized/,
  sapphire: /sapphire_marbleized/,
  blackpearl: /blackpearl_marbleized/,
  emerald: /emerald_marbleized/,
};

/** 'Phase 2', 'phase2', 'P2', 'Black Pearl' -> 'phase2', 'blackpearl'; else null. */
export function phaseKey(phase) {
  if (phase == null) return null;
  const key = String(phase).toLowerCase().replace(/[^a-z0-9]/g, '');
  const m = /^(?:phase|p)([1-4])$/.exec(key);
  if (m) return `phase${m[1]}`;
  return Object.hasOwn(PHASE_KIT, key) ? key : null;
}

/**
 * A market name without what the catalog's names leave out: the ★, StatTrak™,
 * Souvenir, the wear in brackets, and a phase written into the name.
 * '★ StatTrak™ Karambit | Doppler (Factory New) - Phase 2'
 *   -> { name: 'Karambit | Doppler', phase: 'phase2' }
 */
export function baseMarketName(marketHashName) {
  let s = String(marketHashName ?? '').normalize('NFC').replace(/[\s ]+/g, ' ').trim();
  let phase = null;
  const trailing = TRAILING_PHASE.exec(s);
  if (trailing) { phase = phaseKey(trailing[1]); s = s.slice(0, trailing.index); }
  for (let prev = null; prev !== s;) {
    prev = s;
    s = s.replace(/^★\s*/, '')
      .replace(/^StatTrak(?:™|\(TM\))?\s+/i, '')
      .replace(/^Souvenir\s+/i, '')
      .trim();
  }
  s = s.replace(WEAR_SUFFIX, '').trim();
  const inner = PHASE_IN_NAME.exec(s);
  if (inner) {
    phase = phase ?? phaseKey(inner[2]);
    s = (s.slice(0, inner.index) + inner[1] + s.slice(inner.index + inner[0].length)).trim();
    s = s.replace(WEAR_SUFFIX, '').trim();
  }
  return { name: s, phase };
}

const nameKey = (name) => String(name).normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();

/** skins.json rows -> the lookup tables lookupCatalog reads. Skips malformed rows. */
export function buildCatalogIndex(rows) {
  const byIndex = new Map();
  const byName = new Map();
  let size = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row.id !== 'string' || !row.id) continue;
    size++;
    if (Number.isInteger(row.itemIndex) && Number.isInteger(row.paintKitIndex) && row.paintKitIndex > 0) {
      const k = `${row.itemIndex}:${row.paintKitIndex}`;
      if (!byIndex.has(k)) byIndex.set(k, row);
    }
    if (typeof row.name === 'string' && row.name.includes(' | ')) {
      const k = nameKey(row.name);
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k).push(row);
    }
  }
  return { byIndex, byName, size };
}

/**
 * A normalized item (content/adapter-api.js) -> its catalog row, or null.
 * Indexes first; the market name, narrowed by the definition index and then the
 * phase, second. Explicit paint index 0 is "no finish" and is always null.
 */
export function lookupCatalog(index, item) {
  if (!index || !item) return null;
  const def = Number.isInteger(item.defIndex) ? item.defIndex : null;
  const paint = Number.isInteger(item.paintIndex) ? item.paintIndex : null;
  if (paint === 0) return null;
  if (def !== null && paint !== null) {
    const row = index.byIndex.get(`${def}:${paint}`);
    if (row) return row;
  }
  const { name, phase: namePhase } = baseMarketName(item.marketHashName);
  if (!name.includes(' | ')) return null;
  let rows = index.byName.get(nameKey(name)) ?? [];
  if (def !== null) rows = rows.filter((r) => r.itemIndex === def);
  // A paint index with no definition index (a tradeit.gg stack row) still
  // picks one phase out of a name every phase shares.
  if (paint !== null && rows.some((r) => r.paintKitIndex === paint)) rows = rows.filter((r) => r.paintKitIndex === paint);
  if (rows.length === 1) return rows[0];
  if (rows.length === 0) return null;
  const phase = phaseKey(item.phase) ?? namePhase;
  if (!phase) return null;
  const hits = rows.filter((r) => PHASE_KIT[phase].test(String(r.kit ?? r.id)));
  return hits.length === 1 ? hits[0] : null;
}

/** True when a catalog fetched at `fetchedAt` is due for another look. */
export function catalogIsStale(fetchedAt, now, maxAgeMs = CATALOG_MAX_AGE_MS) {
  const t = Number(fetchedAt);
  if (!Number.isFinite(t) || t <= 0) return true;
  return now - t >= maxAgeMs || now < t;
}
