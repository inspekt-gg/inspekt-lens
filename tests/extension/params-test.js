#!/usr/bin/env node
'use strict';

const path = require('path');
const { pathToFileURL } = require('url');
const { check, ok, report, score } = require('../lib/check');

const REPO = path.resolve(__dirname, '..', '..');
const fileUrl = (...p) => pathToFileURL(path.join(REPO, ...p)).href;
const ROWS = require('./skins-fixture.json');
const row = (id) => ROWS.find((r) => r.id === id);

const REDLINE = row('ak47_cu_ak47_cobra_gen');
const LORE = row('awp_cu_medieval_dragon_awp_gen');
const KARAMBIT = row('knife_karambit_am_doppler_phase2_gen');
const VICE = row('sporty_gloves_sporty_blue_pink_gen');

async function main() {
  const X = await import(fileUrl('extension', 'lib', 'params.js'));
  await import(fileUrl('extension', 'content', 'adapter-api.js'));
  const L = globalThis.__inspektLens;

  console.log('\n1. a full rifle');
  const rifle = L.normalizeItem({
    listingId: 'abc123',
    defIndex: 7,
    paintIndex: 282,
    paintSeed: 661,
    float: 0.2431234567891,
    stattrak: true,
    souvenir: false,
    stickers: [
      { slot: 3, id: 1044, wear: 0.12, rotation: 90 },
      { slot: 0, id: 4970, wear: 0, offsetX: 0.25, offsetY: -0.1 },
    ],
    charm: { id: 60, pattern: 75000, x: -10.4688, y: 0.345, z: 2.4583 },
    marketHashName: 'StatTrak™ AK-47 | Redline (Field-Tested)',
    nameTag: 'hello',
  });
  const still = new URL(X.buildStillUrl(rifle, REDLINE, { view: 'front', w: 320, h: 240 }));
  const q = still.searchParams;
  check('the still is GET https://inspekt.gg/api/still', `${still.origin}${still.pathname}`, 'https://inspekt.gg/api/still');
  check('parameters, in order', [...q.keys()], ['id', 'wear', 'seed', 'st', 'charm', 'stattrak', 'name', 'view', 'bg', 'w', 'h', 'wait']);
  check('values', Object.fromEntries(q), {
    id: 'ak47_cu_ak47_cobra_gen',
    wear: '0.243123',
    seed: '661',
    st: '0:4970:0.00:0.25:-0.1,3:1044:0.12:::90',
    charm: '60:-10.4688:0.345:2.4583@75000',
    stattrak: '0',
    name: 'hello',
    view: 'front',
    bg: 'transparent',
    w: '320',
    h: '240',
    wait: '1',
  });
  ok('no key in the URL (the key rides in x-cs2-key)', !q.has('key') && !still.href.includes('cs2'));

  const studio = new URL(X.buildStudioUrl(rifle, REDLINE));
  check('the studio link is https://inspekt.gg/?s=...', `${studio.origin}${studio.pathname}`, 'https://inspekt.gg/');
  check('  with the studio\'s own order', [...studio.searchParams.keys()], ['s', 'wear', 'seed', 'st', 'charm', 'stattrak', 'name']);
  check('  and the same item values as the still',
    [...studio.searchParams].slice(1), [...q].slice(1, 7));
  check('  s is the catalog id', studio.searchParams.get('s'), 'ak47_cu_ak47_cobra_gen');

  console.log('\n2. ids the server refuses');
  check('a sticker id past six digits is left off (the grammar refuses it)',
    X.formatStickers([{ slot: 0, id: 1000000, wear: 0 }, { slot: 1, id: 5, wear: 0 }]), '1:5:0.00');

  check('no charm, charm 0, a charm past six digits: nothing',
    [X.formatCharm(null), X.formatCharm({ id: 0, pattern: 1 }), X.formatCharm({ id: 1000000, pattern: 1 })], ['', '', '']);

  console.log('\n3. bounds');
  const params = (raw, r = REDLINE) => Object.fromEntries(X.itemPairs(raw, r));
  check('wear rounds to 6 decimals', X.WEAR_DECIMALS, 6);
  check('  0.123456789 -> 0.123457', params({ float: 0.123456789 }).wear, '0.123457');
  check('  0.4000000001 -> 0.4', params({ float: 0.4000000001 }).wear, '0.4');
  check('  0.00000049 on a 0..0.7 finish -> 0', params({ float: 0.00000049 }, LORE).wear, '0');
  check('  0.000001 stays a decimal', params({ float: 0.000001 }, LORE).wear, '0.000001');
  check('held to the finish: 0.05 on the Redline (0.1..0.7) -> 0.1', params({ float: 0.05 }).wear, '0.1');
  check('  0.9 -> 0.7', params({ float: 0.9 }).wear, '0.7');
  check('no wear for a float outside 0..1, NaN or none',
    [params({ float: 1.5 }).wear, params({ float: -0.1 }).wear, params({ float: NaN }).wear, params({ float: null }).wear, params({}).wear],
    [undefined, undefined, undefined, undefined, undefined]);
  check('seed 0 and 1000 are written', [params({ paintSeed: 0 }).seed, params({ paintSeed: 1000 }).seed], ['0', '1000']);
  check('seed 1001, -1 and 12.5 are not', [params({ paintSeed: 1001 }).seed, params({ paintSeed: -1 }).seed, params({ paintSeed: 12.5 }).seed],
    [undefined, undefined, undefined]);
  check('StatTrak sends stattrak=0', params({ stattrak: true }).stattrak, '0');
  check('a plain item sends no stattrak', 'stattrak' in params({ stattrak: false }), false);
  check('souvenir adds nothing', Object.keys(params({ souvenir: true })), []);
  check('a name tag of 21 characters, or one with a control character, is left off',
    [params({ nameTag: 'x'.repeat(21) }).name, params({ nameTag: 'a\u0007b' }).name, params({ nameTag: 'x'.repeat(20) }).name],
    [undefined, undefined, 'x'.repeat(20)]);
  const knife = { float: 0.01, paintSeed: 412, stattrak: true, stickers: [{ slot: 0, id: 5, wear: 0 }], charm: { id: 60, pattern: 1 } };
  check('a knife: no st and no charm, stattrak kept', params(knife, KARAMBIT), { wear: '0.01', seed: '412', stattrak: '0' });
  check('gloves: no st and no charm', params({ float: 0.2, paintSeed: 5, stickers: [{ slot: 0, id: 5, wear: 0 }], charm: { id: 60, pattern: 1 } }, VICE),
    { wear: '0.2', seed: '5' });
  check('a normalized item with nothing known is the bare id',
    X.buildStillUrl(L.normalizeItem({ listingId: 'z' }), REDLINE, { w: 320, h: 240 }),
    'https://inspekt.gg/api/still?id=ak47_cu_ak47_cobra_gen&view=hero&bg=transparent&w=320&h=240&wait=1');

  console.log('\n4. the still\'s own parameters');
  const viewOf = (view) => new URL(X.buildStillUrl(rifle, REDLINE, { view, w: 320, h: 240 })).searchParams.get('view');
  check('view front, hero, back and top pass through, the four the API draws', [viewOf('front'), viewOf('hero'), viewOf('back'), viewOf('top')], ['front', 'hero', 'back', 'top']);
  check('anything else is hero, the default', [viewOf('side'), viewOf(undefined)], ['hero', 'hero']);
  check('the fixed sizes', X.STILL_SIZES, [[320, 240], [512, 384], [768, 576]]);
  ok('  every one inside /api/still\'s 160..1600', X.STILL_SIZES.flat().every((n) => n >= 160 && n <= 1600));
  const sizeOf = (w, h) => { const u = new URL(X.buildStillUrl(rifle, REDLINE, { w, h })).searchParams; return [u.get('w'), u.get('h')]; };
  check('a size outside the set is the smallest', [sizeOf(640, 400), sizeOf(512, 384)], [['320', '240'], ['512', '384']]);
  check('pickStillSize: a 200x150 card at 1x is 320x240', X.pickStillSize(200, 150, 1), { w: 320, h: 240 });
  check('  at 2x is 512x384', X.pickStillSize(200, 150, 2), { w: 512, h: 384 });
  check('  a 300x225 card at 2x is 768x576', X.pickStillSize(300, 225, 2), { w: 768, h: 576 });
  check('  a 1000x800 card at 2x is the largest, 768x576', X.pickStillSize(1000, 800, 2), { w: 768, h: 576 });
  check('  a tall 100x300 box at 1x needs 384 high: 512x384', X.pickStillSize(100, 300, 1), { w: 512, h: 384 });
  check('  no box, NaN, a negative ratio: the smallest',
    [X.pickStillSize(0, 0, 1), X.pickStillSize(NaN, NaN, NaN), X.pickStillSize(200, 150, -2)], [{ w: 320, h: 240 }, { w: 320, h: 240 }, { w: 320, h: 240 }]);

  console.log('\n4b. kill counts, the inspect form, the key');
  check('a kill count from the link is the stattrak value', params({ stattrak: true, killCount: 1337 }).stattrak, '1337');
  check('  one out of bounds is 0', [params({ stattrak: true, killCount: 1000000 }).stattrak, params({ stattrak: true, killCount: -1 }).stattrak], ['0', '0']);
  const linked = { ...rifle, inspectLink: 'steam://rungame/730/76561202255233023/+csgo_econ_action_preview%2000180720' + '00'.repeat(4) };
  check('an item with an inspect link is asked for by the link alone',
    [...new URL(X.buildStillUrl(linked, REDLINE, { w: 320, h: 240 })).searchParams.keys()], ['inspect', 'view', 'bg', 'w', 'h', 'wait']);
  check('  a stack never is, even with a link', [...new URL(X.buildStillUrl({ ...linked, stack: 5, marketHashName: 'AK-47 | Redline (Field-Tested)' }, REDLINE, { w: 320, h: 240 })).searchParams.keys()],
    ['id', 'wear', 'stattrak', 'view', 'bg', 'w', 'h', 'wait']);
  check('pickStickers keeps slots 0 to 7, a slot as often as it comes, in slot order',
    X.pickStickers([{ slot: 6, id: 1 }, { slot: 0, id: 2 }, { slot: 0, id: 3 }, { slot: 4, id: 4 }]),
    { kept: [{ slot: 0, id: 2 }, { slot: 0, id: 3 }, { slot: 4, id: 4 }, { slot: 6, id: 1 }], left: [] });
  check('  and lists a slot past 7 and a sixth sticker as left out',
    X.pickStickers([0, 1, 2, 3, 4, 5, 8].map((slot) => ({ slot, id: 10 + slot }))),
    { kept: [0, 1, 2, 3, 4].map((slot) => ({ slot, id: 10 + slot })), left: [{ slot: 5, id: 15 }, { slot: 8, id: 18 }] });
  check('a sealed sticker is written for the Slab only (the server refuses it on any other charm)',
    [X.formatCharm({ id: 37, pattern: 0, sticker: 103 }), X.formatCharm({ id: 60, pattern: 0, sticker: 103 })], ['37~103', '60']);

  console.log('\n5. one item, one URL');
  const reversed = { ...rifle, stickers: [...rifle.stickers].reverse() };
  check('stickers in another order: the same still URL',
    X.buildStillUrl(reversed, REDLINE, { w: 512, h: 384 }), X.buildStillUrl(rifle, REDLINE, { w: 512, h: 384 }));
  check('  and the same studio link', X.buildStudioUrl(reversed, REDLINE), X.buildStudioUrl(rifle, REDLINE));
  check('the same float written with 14 decimals or 6: one URL',
    X.buildStillUrl({ ...rifle, float: 0.24312345678912 }, REDLINE, { w: 320, h: 240 }),
    X.buildStillUrl({ ...rifle, float: 0.243123 }, REDLINE, { w: 320, h: 240 }));

  console.log('\n6. the "View in 3D" window');
  const embed = new URL(X.buildEmbedUrl(rifle, REDLINE, { view: 'hero', origin: 'https://csfloat.com', key: 'PUBLISHABLE+KEY' }));
  const e = embed.searchParams;
  check('the frame is GET https://inspekt.gg/embed', `${embed.origin}${embed.pathname}`, 'https://inspekt.gg/embed');
  check('  parameters, in order, the key last', [...e.keys()],
    ['s', 'wear', 'seed', 'st', 'charm', 'stattrak', 'name', 'view', 'ui', 'theme', 'light', 'origin', 'key']);
  check("  the item is the studio link's, value for value", [...e].slice(0, 7), [...studio.searchParams]);
  check("  then the viewer's own",[e.get('view'), e.get('ui'), e.get('theme'), e.get('light'), e.get('origin'), e.get('key')],
    ['hero', 'minimal', 'dark', 'inspect', 'https://csfloat.com', 'PUBLISHABLE+KEY']);
  const originOf = (origin) => new URL(X.buildEmbedUrl(rifle, REDLINE, { origin })).searchParams.get('origin');
  check('the origin is kept for the four sites only',
    ['https://csfloat.com', 'https://www.csfloat.com', 'https://tradeit.gg', 'https://dmarket.com', 'https://market.csgo.com', 'https://evil.example', 'http://csfloat.com', 'https://csfloat.com.evil.example', null]
      .map(originOf),
    ['https://csfloat.com', 'https://www.csfloat.com', 'https://tradeit.gg', 'https://dmarket.com', 'https://market.csgo.com', null, null, null, null]);
  const embedView = (view) => new URL(X.buildEmbedUrl(rifle, REDLINE, { view })).searchParams.get('view');
  check("view: the embed's four, anything else hero", ['front', 'hero', 'back', 'top', 'side', undefined].map(embedView),
    ['front', 'hero', 'back', 'top', 'hero', 'hero']);
  check('no key: no key parameter', new URL(X.buildEmbedUrl(rifle, REDLINE)).searchParams.has('key'), false);
  const PASS = 'cs2xf_' + 'AbC-_9'.repeat(8);
  const free = new URL(X.buildEmbedUrl(rifle, REDLINE, { view: 'hero', origin: 'https://csfloat.com', key: PASS }));
  check('a free pass is the frame\'s key, last, and the rest of the URL is a keyed one\'s',
    [[...free.searchParams.keys()].at(-1), free.searchParams.get('key'), free.search.replace(/&key=[^&]*$/, '') === embed.search.replace(/&key=[^&]*$/, '')], ['key', PASS, true]);
  const S = await import(pathToFileURL(path.join(REPO, 'extension', 'lib', 'settings.js')).href);
  check('isFreePass: cs2xf_ and the token alphabet only, never a key or a token',
    [PASS, 'cs2xf_AAAA', 'cs2sk_' + '0'.repeat(48), 'cs2tk_' + 'A'.repeat(50), 'cs2pk_' + '0'.repeat(32), 'cs2xf_', 'cs2xf_a b', `cs2xf_${'a'.repeat(200)}`, '', null, 7].map(S.isFreePass),
    [true, true, false, false, false, false, false, false, false, false, false]);
  check('  and keyKind does not take one for a key', S.keyKind(PASS), 'invalid');
  const stackItem = { listingId: 'g:1', stack: 7, stattrak: true, marketHashName: 'StatTrak™ AK-47 | Redline (Field-Tested)', float: 0.3, paintSeed: 5 };
  check("a stack: its typical float and StatTrak, nothing of one copy's",
    [...new URL(X.buildEmbedUrl(stackItem, REDLINE)).searchParams.keys()], ['s', 'wear', 'stattrak', 'view', 'ui', 'theme', 'light']);
  check('reversed stickers: the same frame URL', X.buildEmbedUrl(reversed, REDLINE, { key: 'k' }), X.buildEmbedUrl(rifle, REDLINE, { key: 'k' }));

  check('the header: the catalog name and the facts a trader reads first', X.itemFacts(rifle, REDLINE), {
    title: 'AK-47 | Redline',
    facts: [
      { text: 'Field-Tested', kind: 'tag' }, { text: '0.243123', kind: 'num' }, { text: 'Pattern 661', kind: 'tag' },
      { text: 'StatTrak', kind: 'tag' }, { text: '2 stickers', kind: 'tag' }, { text: 'Charm', kind: 'tag' }, { text: '"hello"', kind: 'tag' },
    ],
  });
  check('  a kill count from the link is named', X.itemFacts({ ...rifle, killCount: 1337 }, REDLINE).facts[3], { text: 'StatTrak 1337', kind: 'tag' });
  check('  a stack says so, with its typical float', X.itemFacts(stackItem, REDLINE).facts.map((f) => f.text),
    ['Stack of 7', 'Field-Tested', '0.265', 'StatTrak']);
  check('  a knife has no stickers or charm to name', X.itemFacts({ ...knife, phase: 'Phase 2' }, KARAMBIT).facts.map((f) => f.text),
    ['Factory New', '0.01', 'Phase 2', 'Pattern 412', 'StatTrak']);
  check("the condition of a float, at each band's edges",
    [0, 0.0699, 0.07, 0.15, 0.38, 0.45, 1, null, 1.2, NaN].map(X.conditionOf),
    ['Factory New', 'Factory New', 'Minimal Wear', 'Field-Tested', 'Well-Worn', 'Battle-Scarred', 'Battle-Scarred', null, null, null]);
}

main()
  .catch((err) => { score.fail++; console.log(`  FAIL  ${err.stack}`); })
  .finally(() => process.exit(report() ? 1 : 0));
