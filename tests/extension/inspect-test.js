#!/usr/bin/env node
'use strict';

const path = require('path');
const { pathToFileURL } = require('url');
const { check, ok, report, score } = require('../lib/check');

const REPO = path.resolve(__dirname, '..', '..');
const fileUrl = (...p) => pathToFileURL(path.join(REPO, ...p)).href;
const sample = (name) => require(path.join(__dirname, 'samples', name));
const ROWS = require('./skins-fixture.json');

const CSFLOAT = [
  ...sample('csfloat-listings.json').data,
  sample('csfloat-listing-by-id.json'),
  ...sample('csfloat-similar.json').data,
].map((l) => ({
  site: 'csfloat', id: l.id, name: l.item.market_hash_name, link: l.item.serialized_inspect,
  said: [l.item.def_index, l.item.paint_index, l.item.paint_seed, l.item.float_value, (l.item.stickers ?? []).map((s) => s.stickerId)],
}));
const TRADEIT = [
  ...sample('tradeit-inventory-grid.json').items,
  ...sample('tradeit-inventory-group.json').items,
  ...sample('tradeit-inventory-trade-stattrak.json').items,
].filter((r) => r.insl).map((r) => ({
  site: 'tradeit', id: r.assetId, name: r.name, link: `steam://run/730//+csgo_econ_action_preview%20${r.insl}`,
  said: [r.defIndex, r.paintIndex, r.patternIndex, r.floatValue, (r.stickerSlots ?? []).map((s) => s.id)],
}));

const HOWL_ST = '0:103:0.00,3:7916:0.98:-0.3514:0.08:151.5,6:5952:0.00:0.2242:-0.0444:6,6:7916:0.98:0.0027:0.0179:130.5,6:7916:0.98:-0.0266:0.075:171';

async function main() {
  const X = await import(fileUrl('extension', 'lib', 'inspect.js'));
  const C = await import(fileUrl('extension', 'lib', 'catalog.js'));
  const P = await import(fileUrl('extension', 'lib', 'params.js'));
  await import(fileUrl('extension', 'content', 'adapter-api.js'));
  const L = globalThis.__inspektLens;
  const index = C.buildCatalogIndex(ROWS);

  console.log('\n1. the link says what the site says');
  check('samples: 7 CSFloat links and 5 tradeit.gg links', [CSFLOAT.length, TRADEIT.length], [7, 5]);
  ok('CSFloat\'s links are unmasked (key byte 00)', CSFLOAT.every((s) => X.inspectHex(s.link).startsWith('00')));
  ok('tradeit.gg\'s links are masked (another key byte)', TRADEIT.every((s) => !X.inspectHex(s.link).startsWith('00')));
  for (const s of [...CSFLOAT, ...TRADEIT]) {
    const ours = X.decodeInspect(s.link);
    check(`${s.site} ${s.id} ${s.name}`, ours && [ours.defindex, ours.paintindex, ours.paintseed, ours.paintwear, ours.stickers.map((k) => k.stickerId)], s.said);
  }
  check('a market link (S...A...D...) and junk decode to null',
    [X.decodeInspect('steam://rungame/730/76561202255233023/+csgo_econ_action_preview%20S76561198000000000A1D2'), X.decodeInspect('nope'), X.decodeInspect('')],
    [null, null, null]);
  const gen = (proto) => `00${proto}00000000`;
  check('an integer field with the wrong wire type is refused', X.decodeInspect(gen('1A0107209A02')), null);
  check('  and a varint past 32 bits keeps its low 32', X.decodeInspect(gen('1807209A02408580808010'))?.paintseed, 5);

  console.log('\n2. finding the payload');
  const hex = X.inspectHex(CSFLOAT[0].link);
  const forms = [
    CSFLOAT[0].link,
    CSFLOAT[0].link.replace('%20', ' '),
    `steam://run/730//+csgo_econ_action_preview+${hex.toLowerCase()}`,
    hex,
    CSFLOAT[0].link.toLowerCase(),
  ];
  check('five spellings, one payload', forms.map((f) => X.inspectHex(f)), forms.map(() => hex));
  check('  and the content script reads them the same way', forms.map((f) => L.inspectHex(f)), forms.map(() => hex));
  check('the canonical link is the documented prefix and the payload', X.canonicalInspectLink(forms[2]), `${X.INSPECT_PREFIX}${hex}`);
  check('  the same prefix normalizeItem stores', L.normalizeItem({ listingId: 'x', inspectLink: forms[1] }).inspectLink, `${X.INSPECT_PREFIX}${hex}`);
  check('odd length, too short, no payload: null', [X.inspectHex('00ABC'), X.inspectHex('00AB'), X.inspectHex('steam://rungame/730')], [null, null, null]);

  console.log('\n3. every sticker drawn');
  const howl = CSFLOAT.find((s) => s.name.startsWith('M4A4 | Howl') && s.id === '9000000000000000119');
  const serpent = TRADEIT.find((s) => s.name.includes('Fire Serpent'));
  const howlItem = X.mergeInspect(L.normalizeItem({
    listingId: howl.id, inspectLink: howl.link,
    stickers: sample('csfloat-listings.json').data.find((l) => l.id === howl.id).item.stickers
      .map((s) => ({ slot: s.slot, id: s.stickerId, name: s.name.replace(/^Sticker \| /, '') })),
  }));
  check('the Howl carries 5 stickers, three of them in slot 6', howlItem.stickers.map((s) => s.slot), [0, 6, 6, 3, 6]);
  const howlRow = C.lookupCatalog(index, howlItem);
  const howlPairs = Object.fromEntries(P.itemPairs(howlItem, howlRow));
  check('  the extension writes all 5 in st, and the Slab with its sealed sticker in charm', [howlPairs.st, howlPairs.charm], [HOWL_ST, '37:15.9565:0.4259:14.7431~103']);
  check('  and the pill has nothing to name', P.linkNote(howlItem, howlRow), null);
  const serpentItem = X.mergeInspect(L.normalizeItem({ listingId: serpent.id, inspectLink: serpent.link }));
  check('the Fire Serpent carries 5 stickers, three in slot 0', serpentItem.stickers.map((s) => s.slot), [2, 0, 0, 0, 1]);
  check('  none is left out', P.linkNote(serpentItem, C.lookupCatalog(index, serpentItem)), null);
  check('  a sixth would be, named by id when the site gave no name',
    P.linkNote({ ...serpentItem, stickers: [...serpentItem.stickers, { slot: 4, id: 7919, wear: 0 }] }, C.lookupCatalog(index, serpentItem)),
    'Left out (the studio draws at most five stickers, in slots 0 to 7): sticker 7919');
  const fuel = X.mergeInspect(L.normalizeItem({ listingId: 'f', inspectLink: CSFLOAT.find((s) => s.name.includes('Fuel Injector')).link, stattrak: true }));
  const fuelLink = CSFLOAT.find((s) => s.name.includes('Fuel Injector')).link;
  check('CSFloat\'s link says 1337 kills, its placeholder: StatTrak, count unknown',
    [X.decodeInspect(fuelLink).killeatervalue, fuel.stattrak, fuel.killCount], [1337, true, null]);
  check('  the studio link says stattrak=0', new URL(P.buildStudioUrl(fuel, C.lookupCatalog(index, fuel))).searchParams.get('stattrak'), '0');
  check('  the link sent to /api/still: 0 kills, the rest of the item unchanged',
    X.decodeInspect(fuel.inspectLink), { ...X.decodeInspect(fuelLink), killeatervalue: 0 });
  const tradeitKills = TRADEIT.map((s) => X.mergeInspect(L.normalizeItem({ listingId: s.id, inspectLink: s.link, stattrak: true }))).filter((t) => t.killCount !== null);
  ok('  a masked link (tradeit.gg) keeps its own count', tradeitKills.length > 0
    && tradeitKills.every((t) => X.decodeInspect(t.inspectLink).killeatervalue === t.killCount));
  const masked = X.inspectHex(fuelLink).match(/../g).map((h) => (parseInt(h, 16) ^ 0x5a).toString(16).padStart(2, '0')).join('');
  check('  and a 1337 in a masked link is a real count and stays', X.mergeInspect(L.normalizeItem({ listingId: 'm', inspectLink: masked, stattrak: true })).killCount, 1337);
}

main()
  .catch((err) => { score.fail++; console.log(`  FAIL  ${err.stack}`); })
  .finally(() => process.exit(report() ? 1 : 0));
