// extension/lib/fade.js: an item's Fade percentage, worked out here from its
// pattern seed and its weapon, with no request (lens-fade, 6 December 2026).
// Fade, Amber Fade and Acid Fade on the weapons below; any other item, gloves
// included, has none. Pure: no DOM and no chrome.* here. lib/compare.js gradeOf
// reads it for the grade badge and the compare cards.
//
// THE METHOD. The game seeds Valve's uniform random stream with the pattern
// seed and draws the pattern's x offset, y offset and rotation from it, in that
// order, each in the finish's range for that weapon. A Fade's figure is the
// rotation on most weapons, the x offset on the M4A1-S (its rotation is fixed)
// and the two multiplied on the MP7 and the SSG 08 (both vary). Over seeds 0 to
// 1000 the best figure is 100% and the worst 80%, and every seed between sits
// on the straight line between them. On four weapons and the SSG 08 the lowest
// figure is the best. CSFloat shows the result cut to one decimal (99.86 shows
// 99.8), and fadeText does the same.
//
// Checked on 6 December 2026. tests/extension/compare-test.js (14) holds 12
// M4A1-S | Fade seeds read from a CSFloat screen and the three Fades in
// tests/extension/samples/csfloat-listings-fade-blue.json (Talon Knife,
// Glock-18, M9 Bayonet), which agree to one decimal, and seven figures from the
// calculator's published tables (generated/*-percentages.json). A one-off
// comparison against those tables found all 34 weapons within 1e-14 on every seed.
//
// The stream is the calculator's, in doubles, with its NDIV as a float. The
// repo's seed-roll.js (the renderer's) rounds to float32 and divides NDIV as an
// integer; the two agree on the first 107 draws of seeds 0 to 1003 (its
// comment), and a Fade uses three.
//
// Ported from csgo-fade-percentage-calculator 2.0.0
// (https://github.com/chescos/csgo-fade-percentage-calculator), under this
// licence:
//
//   MIT License
//
//   Copyright (c) 2022 chescos
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.

// [x offset from, to, rotation from, to] for a weapon the finish names no
// range of its own for. The y offset is drawn and not used.
const DEFAULT = [-0.7, -0.7, -55, -65];

// By the market name's two halves, 'M4A1-S' and 'Fade'.
const FINISHES = {
  Fade: {
    weapons: ['AWP', 'Bayonet', 'Bowie Knife', 'Butterfly Knife', 'Classic Knife', 'Falchion Knife', 'Flip Knife', 'Glock-18', 'Gut Knife',
      'Huntsman Knife', 'Karambit', 'Kukri Knife', 'M4A1-S', 'M9 Bayonet', 'MAC-10', 'MP7', 'Navaja Knife', 'Nomad Knife', 'Paracord Knife',
      'R8 Revolver', 'Shadow Daggers', 'Skeleton Knife', 'Stiletto Knife', 'Survival Knife', 'Talon Knife', 'UMP-45', 'Ursus Knife'],
    reversed: ['AWP', 'Karambit', 'MP7', 'Talon Knife'],
    ranges: { MP7: [-0.9, -0.3, -55, -65], 'M4A1-S': [-0.14, 0.05, -45, -45] },
  },
  'Amber Fade': {
    weapons: ['AUG', 'Galil AR', 'MAC-10', 'P2000', 'R8 Revolver', 'Sawed-Off'],
    reversed: [],
    ranges: {},
  },
  'Acid Fade': {
    weapons: ['SSG 08'],
    reversed: ['SSG 08'],
    ranges: { 'SSG 08': [-2.4, -2.1, -55, -65] },
  },
};

// Valve's uniform random stream (Park and Miller's minimal standard generator
// with a Bays-Durham shuffle), seeded once. -> randomFloat(low, high)
function stream(seed) {
  const IA = 16807;
  const IM = 2147483647;
  const IQ = 127773;
  const IR = 2836;
  const NTAB = 32;
  const NDIV = 1 + (IM - 1) / NTAB;
  const AM = 1 / IM;
  const RNMX = 1 - 1.2e-7;
  let idum = seed >= 0 ? -seed : seed;
  let iy = 0;
  const iv = [];
  const step = () => {
    const k = Math.floor(idum / IQ);
    idum = Math.floor(IA * (idum - k * IQ) - IR * k);
    if (idum < 0) idum += IM;
  };
  return (low, high) => {
    if (idum <= 0 || iy === 0) {
      idum = -idum < 1 ? 1 : -idum;
      for (let j = NTAB + 7; j >= 0; j--) {
        step();
        if (j < NTAB) iv[j] = idum;
      }
      iy = iv[0];
    }
    step();
    const j = Math.floor(iy / NDIV);
    iy = iv[j];
    iv[j] = idum;
    return Math.min(AM * iy, RNMX) * (high - low) + low;
  };
}

// The percentage of every seed 0 to 1000 for one range and direction, built
// once (1,001 streams of three draws, about a millisecond).
const tables = new Map();
function table(range, reversed) {
  const key = `${range.join()}|${reversed}`;
  if (tables.has(key)) return tables.get(key);
  const [x0, x1, r0, r1] = range;
  const raw = [];
  for (let seed = 0; seed <= 1000; seed++) {
    const draw = stream(seed);
    const x = draw(x0, x1);
    draw(0, 0); // the y offset
    const rotation = draw(r0, r1);
    raw.push(r0 !== r1 && x0 !== x1 ? rotation * x : r0 !== r1 ? rotation : x);
  }
  const best = reversed ? Math.min(...raw) : Math.max(...raw);
  const worst = reversed ? Math.max(...raw) : Math.min(...raw);
  const out = raw.map((v) => 80 + (20 * (worst - v)) / (worst - best));
  tables.set(key, out);
  return out;
}

const NAME = /^(?:★\s*)?(?:StatTrak™\s+|Souvenir\s+)?(.+?) \| (.+?)(?: \((?:Factory New|Minimal Wear|Field-Tested|Well-Worn|Battle-Scarred)\))?$/;

/**
 * The Fade percentage, 80 to 100, of a normalized item (content/adapter-api.js)
 * from its market name and pattern seed, or null for a weapon or finish not
 * covered here, or no seed.
 */
export function fadePercent(item) {
  const seed = item?.paintSeed;
  const m = NAME.exec(String(item?.marketHashName ?? '').trim());
  if (!m || !Number.isInteger(seed) || seed < 0 || seed > 1000) return null;
  const [, weapon, finish] = m;
  const f = Object.hasOwn(FINISHES, finish) ? FINISHES[finish] : null;
  if (!f || !f.weapons.includes(weapon)) return null;
  return table(f.ranges[weapon] ?? DEFAULT, f.reversed.includes(weapon))[seed];
}

/** 'Fade 99.8%' for 99.86: cut to one decimal, as CSFloat shows it. */
export function fadeText(pct) {
  return `Fade ${(Math.floor(pct * 10 + 1e-9) / 10).toFixed(1)}%`;
}
