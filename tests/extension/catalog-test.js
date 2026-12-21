#!/usr/bin/env node
'use strict';

const path = require('path');
const { pathToFileURL } = require('url');
const { check, ok, report, score } = require('../lib/check');

const REPO = path.resolve(__dirname, '..', '..');
const extModule = (file) => import(pathToFileURL(path.join(REPO, 'extension', file)).href);
const ROWS = require('./skins-fixture.json');

async function main() {
  const C = await extModule('lib/catalog.js');
  await extModule('content/adapter-api.js');
  const L = globalThis.__inspektLens;
  const index = C.buildCatalogIndex(ROWS);
  const idOf = (raw) => C.lookupCatalog(index, L.normalizeItem({ listingId: 'l1', ...raw }))?.id ?? null;

  console.log('\n1. the indexes decide');
  check('the fixture indexes every row', index.size, 49);
  check('AK-47 7/282 is the Redline', idOf({ defIndex: 7, paintIndex: 282 }), 'ak47_cu_ak47_cobra_gen');
  check('  even under another item\'s market name', idOf({ defIndex: 7, paintIndex: 282, marketHashName: 'AK-47 | Asiimov (Field-Tested)' }), 'ak47_cu_ak47_cobra_gen');
  check('Karambit 507/418 is Doppler Phase 1', idOf({ defIndex: 507, paintIndex: 418 }), 'knife_karambit_am_doppler_phase1_gen');
  check('Karambit 507/415 is the Ruby', idOf({ defIndex: 507, paintIndex: 415 }), 'knife_karambit_am_ruby_marbleized_gen');
  check('Karambit 507/568 is the Gamma Doppler Emerald', idOf({ defIndex: 507, paintIndex: 568 }), 'knife_karambit_am_emerald_marbleized_gen');
  check('Talon 523/853 is Doppler Phase 2 (a _widow kit)', idOf({ defIndex: 523, paintIndex: 853 }), 'knife_widowmaker_am_doppler_phase2_widow_gen');
  check('Sport Gloves 5030/10048 is Vice', idOf({ defIndex: 5030, paintIndex: 10048 }), 'sporty_gloves_sporty_blue_pink_gen');
  check('the indexes win over a phase that disagrees', idOf({ defIndex: 507, paintIndex: 419, phase: 'Phase 4' }), 'knife_karambit_am_doppler_phase2_gen');
  check('an unknown pair falls back to the name',
    idOf({ defIndex: 7, paintIndex: 99999, marketHashName: 'AK-47 | Redline (Field-Tested)' }), 'ak47_cu_ak47_cobra_gen');
  check('an unknown pair and no name is null', idOf({ defIndex: 7, paintIndex: 99999 }), null);

  console.log('\n2. no finish');
  check('a vanilla Karambit, paint index 0, is null', idOf({ defIndex: 507, paintIndex: 0, marketHashName: '★ Karambit' }), null);
  check('  paint index 0 is null whatever the name says', idOf({ defIndex: 7, paintIndex: 0, marketHashName: 'AK-47 | Redline (Field-Tested)' }), null);
  check('  and with no indexes, by name alone', idOf({ marketHashName: '★ Karambit' }), null);
  check('  and a vanilla StatTrak knife', idOf({ marketHashName: '★ StatTrak™ Karambit' }), null);

  console.log('\n3. the market name');
  check('base name of a StatTrak knife Doppler',
    C.baseMarketName('★ StatTrak™ Karambit | Doppler (Factory New)'), { name: 'Karambit | Doppler', phase: null });
  check('  with " - Phase 2" after the wear',
    C.baseMarketName('★ Karambit | Doppler (Factory New) - Phase 2'), { name: 'Karambit | Doppler', phase: 'phase2' });
  check('  with "Phase 2" before the wear',
    C.baseMarketName('★ Karambit | Doppler Phase 2 (Factory New)'), { name: 'Karambit | Doppler', phase: 'phase2' });
  check('  with "(Black Pearl)" before the wear',
    C.baseMarketName('★ Karambit | Doppler (Black Pearl) (Minimal Wear)'), { name: 'Karambit | Doppler', phase: 'blackpearl' });
  check('  Souvenir and a non-breaking space',
    C.baseMarketName('Souvenir AWP | Dragon Lore (Field-Tested)'), { name: 'AWP | Dragon Lore', phase: null });
  check('  gloves keep their name', C.baseMarketName('★ Sport Gloves | Vice (Well-Worn)'), { name: 'Sport Gloves | Vice', phase: null });
  check('StatTrak AK by name', idOf({ marketHashName: 'StatTrak™ AK-47 | Redline (Field-Tested)' }), 'ak47_cu_ak47_cobra_gen');
  check('Souvenir AWP by name', idOf({ marketHashName: 'Souvenir AWP | Dragon Lore (Factory New)' }), 'awp_cu_medieval_dragon_awp_gen');
  check('gloves by name', idOf({ marketHashName: '★ Sport Gloves | Hedge Maze (Field-Tested)' }), 'sporty_gloves_sporty_green_gen');
  check('a Doppler by name with no phase is null (seven rows share it)',
    idOf({ marketHashName: '★ Karambit | Doppler (Factory New)' }), null);
  check('  with phase: Phase 2', idOf({ marketHashName: '★ StatTrak™ Karambit | Doppler (Factory New)', phase: 'Phase 2' }), 'knife_karambit_am_doppler_phase2_gen');
  check('  with phase: Ruby', idOf({ marketHashName: '★ Karambit | Doppler (Factory New)', phase: 'Ruby' }), 'knife_karambit_am_ruby_marbleized_gen');
  check('  with phase: black_pearl', idOf({ marketHashName: '★ Karambit | Doppler (Factory New)', phase: 'black_pearl' }), 'knife_karambit_am_blackpearl_marbleized_gen');
  check('  with the phase in the name', idOf({ marketHashName: '★ Karambit | Doppler (Factory New) - Sapphire' }), 'knife_karambit_am_sapphire_marbleized_gen');
  check('  Gamma Doppler Emerald', idOf({ marketHashName: '★ Karambit | Gamma Doppler (Minimal Wear)', phase: 'Emerald' }), 'knife_karambit_am_emerald_marbleized_gen');
  check('  Gamma Doppler Phase 3, written P3', idOf({ marketHashName: '★ Karambit | Gamma Doppler (Factory New)', phase: 'P3' }), 'knife_karambit_am_gamma_doppler_phase3_gen');
  check('  the Talon\'s _widow kits', idOf({ marketHashName: '★ Talon Knife | Doppler (Factory New)', phase: 'Phase 4' }), 'knife_widowmaker_am_doppler_phase4_widow_gen');
  check('  the Glock\'s _glock kits', idOf({ marketHashName: 'Glock-18 | Gamma Doppler (Factory New)', phase: 'Phase 1' }), 'glock_am_gamma_doppler_phase1_glock_gen');
  check('  the definition index narrows a shared name',
    idOf({ defIndex: 523, marketHashName: '★ Talon Knife | Doppler (Factory New)', phase: 'Ruby' }), 'knife_widowmaker_am_ruby_marbleized_gen');
  check('  a definition index that disagrees with the name is null',
    idOf({ defIndex: 9, marketHashName: 'AK-47 | Redline (Field-Tested)' }), null);
  check('a tradeit.gg stack row (a paint index, no definition index) picks its phase by the paint index',
    idOf({ paintIndex: 420, marketHashName: '★ M9 Bayonet | Doppler (Factory New)' }), 'knife_m9_bayonet_am_doppler_phase3_gen');
  check('  and the name as tradeit.gg writes it, with the phase inside, works too',
    idOf({ paintIndex: 420, marketHashName: '★ M9 Bayonet | Doppler Phase 3 (Factory New)' }), 'knife_m9_bayonet_am_doppler_phase3_gen');
  check('a Fade (one row of its name) needs no phase', idOf({ marketHashName: '★ Karambit | Fade (Factory New)' }), 'knife_karambit_aa_fade_gen');

  console.log('\n4. not finishes, and Emerald in an ordinary name');
  for (const name of [
    'Sticker | Natus Vincere (Holo) | Katowice 2014',
    'Charm | Lil\' Chirp',
    'Sir Bloody Miami Darryl | The Professionals',
    'Operation Bravo Case',
    'Sealed Graffiti | Lambda (Bazooka Pink)',
    '',
  ]) check(`"${name}" is null`, idOf({ marketHashName: name }), null);
  check('CZ75-Auto | Emerald by name', idOf({ marketHashName: 'CZ75-Auto | Emerald (Factory New)' }), 'cz75a_an_emerald_gen');
  check('  its base name keeps the word', C.baseMarketName('CZ75-Auto | Emerald (Factory New)'), { name: 'CZ75-Auto | Emerald', phase: null });
  check('Hydra Gloves | Emerald by name', idOf({ marketHashName: '★ Hydra Gloves | Emerald (Field-Tested)' }), 'studded_hydra_gloves_bloodhound_hydra_black_green_gen');
  check('Specialist Gloves | Emerald Web by name', idOf({ marketHashName: '★ Specialist Gloves | Emerald Web (Minimal Wear)' }), 'specialist_gloves_specialist_emerald_web_gen');
  check('no item, no index: null', [C.lookupCatalog(index, null), C.lookupCatalog(null, { defIndex: 7, paintIndex: 282 })], [null, null]);
  check('a malformed row list is an empty index', C.buildCatalogIndex({ not: 'rows' }).size, 0);

  console.log('\n5. staleness');
  const DAY = 24 * 60 * 60 * 1000;
  const t0 = Date.UTC(2026, 9, 2, 12);
  check('fetched a minute ago: fresh', C.catalogIsStale(t0 - 60e3, t0), false);
  check('fetched a day ago: stale', C.catalogIsStale(t0 - DAY, t0), true);
  check('never fetched: stale', [C.catalogIsStale(undefined, t0), C.catalogIsStale(0, t0), C.catalogIsStale('x', t0)], [true, true, true]);
  check('a fetch time in the future (a clock that moved back): stale', C.catalogIsStale(t0 + 60e3, t0), true);
  ok('the default age is one day', C.CATALOG_MAX_AGE_MS === DAY);
  check('the catalog is fetched from inspekt.gg', C.CATALOG_URL, 'https://inspekt.gg/assets/skins.json');

  console.log('\n6. with no Cache Storage');
  const stored = {};
  const listen = () => ({ addListener() {} });
  let onConnect = null;
  globalThis.chrome = {
    runtime: { id: 'lens', getURL: (p) => `chrome-extension://lens/${p}`, getPlatformInfo: async () => ({}), onConnect: { addListener: (f) => { onConnect = f; } }, onMessage: listen() },
    storage: {
      onChanged: listen(),
      local: { get: async () => ({ ...stored }), set: async () => { throw new Error('IO error: LOCK'); } },
      session: { get: async () => ({}), set: async () => {} },
    },
  };
  globalThis.caches = { open: async () => { throw new Error('UnknownError: Unexpected internal error.'); } };
  let fetched = 0;
  globalThis.fetch = async (url) => {
    if (String(url) === C.CATALOG_URL) { fetched++; return new Response(JSON.stringify(ROWS), { status: 200, headers: { etag: '"x"' } }); }
    return new Response('', { status: 404 });
  };
  await extModule('background.js');
  const posted = [];
  const portListeners = [];
  onConnect({
    name: 'inspekt-lens', sender: { id: 'lens', tab: { id: 1 }, origin: 'https://csfloat.com', url: 'https://csfloat.com/' },
    onMessage: { addListener: (f) => portListeners.push(f) }, onDisconnect: listen(), postMessage: (m) => posted.push(m), disconnect() {},
  });
  portListeners[0]({ type: 'resolve', items: [L.normalizeItem({ listingId: 'r1', defIndex: 7, paintIndex: 282, float: 0.2 })] });
  for (let i = 0; i < 50 && !posted.some((m) => m.type === 'resolved'); i++) await new Promise((r) => setTimeout(r, 20));
  check('caches.open fails: the catalog is fetched once and a listing still resolves',
    [fetched, posted.find((m) => m.type === 'resolved')?.results[0]?.catalogId ?? null], [1, 'ak47_cu_ak47_cobra_gen']);
}

main()
  .catch((err) => { score.fail++; console.log(`  FAIL  ${err.stack}`); })
  .finally(() => process.exit(report() ? 1 : 0));
