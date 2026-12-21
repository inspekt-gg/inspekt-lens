// extension/lib/blue-gem.js: a Case Hardened knife's blue share, read from
// lib/blue-gem-table.js by its pattern seed, with no request (lens-blue, 6
// December 2026). The table holds the 20 knives, def index 500 to 526, and no
// guns. Pure: no DOM and no chrome.* here. lib/compare.js gradeOf reads it for
// the grade badge and the compare cards, for a site that sends no blue of its
// own (tradeit.gg); CSFloat's own figure wins where it sends one.

import { BLUE_GEM } from './blue-gem-table.js';

// Case Hardened (44) and the knives' second Case Hardened paint kit (1482):
// the same market name and the same pattern.
const PAINTS = new Set([44, 1482]);

// def index -> { playside, backside }, each the 1,001 bytes of one side, decoded once.
const sides = new Map();

function bytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/**
 * The blue share of a normalized item's blade (content/adapter-api.js), in
 * percent, as { playside, backside }, or null for an item the table does not
 * cover, another paint, or no seed 0 to 1000.
 */
export function bluePercent(item) {
  const def = item?.defIndex;
  const seed = item?.paintSeed;
  if (!PAINTS.has(item?.paintIndex) || !Number.isInteger(def) || !Object.hasOwn(BLUE_GEM.items, String(def))) return null;
  if (!Number.isInteger(seed) || seed < 0 || seed > 1000) return null;
  let s = sides.get(def);
  if (!s) {
    const row = BLUE_GEM.items[def];
    s = { playside: bytes(row.playside), backside: bytes(row.backside) };
    sides.set(def, s);
  }
  return { playside: s.playside[seed] * BLUE_GEM.step, backside: s.backside[seed] * BLUE_GEM.step };
}

/** '74%' for 74.5: cut to a whole percent. */
export const wholePct = (n) => `${Math.floor(n + 1e-9)}%`;
