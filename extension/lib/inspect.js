// extension/lib/inspect.js: a CS2 inspect link read in the extension, with no
// network. Both marketplaces hand one out for every single item: CSFloat as
// `serialized_inspect` (and each card's inspect-link href), tradeit.gg as
// `insl` (and the detail popup's Inspect link).
//
// The decoder is a port of parseInspectLink in inspect.js at the repo root,
// the engine's own, which server/inspect.js runs for /api/still?inspect=.
// tests/extension/inspect-test.js decodes every saved sample with both and
// holds them to the same answer.
//
// The payload is hex: [key byte][CEconItemPreviewDataBlock protobuf][4 bytes].
// A key byte of 00 is a classic "gen" link (CSFloat's form); any other value
// masks every byte with XOR (the current client's form, and tradeit.gg's).
// Field numbers:
//   2 itemid  3 defindex  4 paintindex  5 rarity  6 quality (9 StatTrak,
//   12 Souvenir)  7 paintwear (float32)  8 paintseed  10 killeatervalue
//   11 customname  12 stickers  20 keychains
//   sticker and keychain: 1 slot  2 id  3 wear  4 scale  5 rotation
//   7 offset_x  8 offset_y  9 offset_z  10 pattern  12 wrapped sticker id
// A field the game left at zero is absent from the protobuf.

// The hex rule and the prefix render-api.md's own example uses are
// content/adapter-api.js's, the ones normalizeItem applies in every world.
// Every link the extension sends is rewritten onto the prefix, so the same
// payload is one URL whatever form a site wrote it in.
import '../content/adapter-api.js';

const L = globalThis.__inspektLens;
export const INSPECT_PREFIX = L.INSPECT_PREFIX;
/** The payload hex of an inspect link (or of bare hex), upper-cased; null when there is none. */
export const inspectHex = L.inspectHex;

/** The link on INSPECT_PREFIX, or null when it carries no hex payload. */
export function canonicalInspectLink(link) {
  const hex = inspectHex(link);
  return hex ? INSPECT_PREFIX + hex : null;
}

// ---- protobuf --------------------------------------------------------------------
function* fields(bytes) {
  let i = 0;
  const varint = () => {
    let shift = 0n;
    let val = 0n;
    for (;;) {
      if (i >= bytes.length) throw new Error('truncated varint');
      const b = bytes[i++];
      val |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return val;
      shift += 7n;
    }
  };
  while (i < bytes.length) {
    // start and end: the field's bytes, tag included (zeroKills copies them)
    const start = i;
    const tag = Number(varint());
    const field = tag >> 3;
    const wire = tag & 7;
    if (field === 0) throw new Error('field 0');
    if (wire === 0) yield { field, value: varint(), start, end: i };
    else if (wire === 1) { i += 8; if (i > bytes.length) throw new Error('truncated'); }
    else if (wire === 5) {
      const v = bytes.slice(i, i + 4);
      i += 4;
      if (i > bytes.length) throw new Error('truncated');
      yield { field, value: v, start, end: i };
    } else if (wire === 2) {
      const len = Number(varint());
      if (i + len > bytes.length) throw new Error('truncated');
      yield { field, value: bytes.slice(i, i + len), start, end: i + len };
      i += len;
    } else throw new Error(`wire type ${wire}`);
  }
}

// A float arrives as 4 little-endian bytes (wire 5), or as its bits in a
// varint, which is how the game writes paintwear.
const asFloat = (v) => (v instanceof Uint8Array
  ? new DataView(v.buffer, v.byteOffset, 4).getFloat32(0, true)
  : new DataView(new Uint32Array([Number(v)]).buffer).getFloat32(0, true));

// An integer field that is not a varint (a length-delimited or fixed32 value
// where the game writes a number) is a malformed payload, refused as the repo's
// inspect.js asUint refuses it; until 29 October it decoded as NaN. A varint
// past 32 bits keeps its low 32, as protobuf reads a uint32.
const asUint = (v) => {
  if (typeof v !== 'bigint') throw new Error('an integer field is not a varint');
  return Number(BigInt.asUintN(32, v));
};

function decodeSticker(bytes) {
  const s = { slot: 0, stickerId: 0, wear: 0, scale: null, rotation: null, offsetX: null, offsetY: null, offsetZ: null, pattern: null, wrappedStickerId: null };
  for (const f of fields(bytes)) {
    switch (f.field) {
      case 1: s.slot = asUint(f.value); break;
      case 2: s.stickerId = asUint(f.value); break;
      case 3: s.wear = asFloat(f.value); break;
      case 4: s.scale = asFloat(f.value); break;
      case 5: s.rotation = asFloat(f.value); break;
      case 7: s.offsetX = asFloat(f.value); break;
      case 8: s.offsetY = asFloat(f.value); break;
      case 9: s.offsetZ = asFloat(f.value); break;
      case 10: s.pattern = asUint(f.value); break;
      case 12: s.wrappedStickerId = asUint(f.value); break;
      default:
    }
  }
  return s;
}

function decodeBlock(bytes) {
  const out = { stickers: [], keychains: [] };
  for (const f of fields(bytes)) {
    switch (f.field) {
      case 2: out.itemid = f.value.toString(); break;
      case 3: out.defindex = asUint(f.value); break;
      case 4: out.paintindex = asUint(f.value); break;
      case 5: out.rarity = asUint(f.value); break;
      case 6: out.quality = asUint(f.value); break;
      case 7: out.paintwear = asFloat(f.value); break;
      case 8: out.paintseed = asUint(f.value); break;
      case 9: out.killeaterscoretype = asUint(f.value); break;
      case 10: out.killeatervalue = asUint(f.value); break;
      case 11: out.customname = new TextDecoder().decode(f.value); break;
      case 12: out.stickers.push(decodeSticker(f.value)); break;
      case 20: out.keychains.push(decodeSticker(f.value)); break;
      default:
    }
  }
  return out;
}

/**
 * The item block an inspect link carries, in inspect.js's field names, or
 * null when it is not a hex link, does not decode, or names no item. Never
 * throws. The S...A...D... market form has no hex payload and is null.
 */
export function decodeInspect(link) {
  const hex = inspectHex(link);
  if (!hex) return null;
  let bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  if (bytes[0] !== 0) { const key = bytes[0]; bytes = bytes.map((b) => b ^ key); }
  try {
    const block = decodeBlock(bytes.slice(1, bytes.length - 4));
    if (block.defindex === undefined && block.paintindex === undefined) return null;
    return block;
  } catch {
    return null;
  }
}

// CSFloat's gen links (key byte 00) carry 1337 as the kill count of every
// StatTrak item: on 17 October 2026 all four StatTrak listings seen said 1337,
// and CSFloat's JSON has no count of its own, while tradeit.gg's masked links
// said 0, 48, 945 and 9554. So 1337 in a gen link is a placeholder: the count
// is unknown, and the link sent to /api/still says 0, which is what the studio
// link says for a StatTrak item with no count (lib/params.js itemPairs).
const PLACEHOLDER_KILLS = 1337;

// The gen link checksum, a port of inspect.js genChecksum at the repo root:
// crc = crc32([00][protobuf]), checksum = (crc & 0xFFFF) ^ (protobuf length * crc).
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function genChecksum(payload) {
  let c = 0xffffffff;
  for (const b of payload) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  const crc = (c ^ 0xffffffff) >>> 0;
  return ((crc & 0xffff) ^ Number((BigInt(payload.length - 1) * BigInt(crc)) & 0xffffffffn)) >>> 0;
}

/** A gen payload's hex with its kill count set to 0 and a checksum to match. */
function zeroKills(hex) {
  const bytes = Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
  const proto = bytes.slice(1, bytes.length - 4);
  const kept = [...fields(proto)].filter((f) => f.field !== 10).flatMap((f) => [...proto.slice(f.start, f.end)]);
  const payload = Uint8Array.from([0, ...kept, 0x50, 0]); // field 10, varint 0
  const sum = genChecksum(payload);
  return [...payload, sum >>> 24, (sum >>> 16) & 255, (sum >>> 8) & 255, sum & 255]
    .map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

/**
 * A normalized item with what its own inspect link says laid over what the
 * site's JSON said: the link is the game's record of the item, and it carries
 * what the JSON leaves out (tradeit.gg's kill count, sticker wear and the
 * charm; CSFloat's count is a placeholder, PLACEHOLDER_KILLS above). Sticker names come across from the JSON, matched by sticker id
 * and slot, for the "left out" note. An item whose link does not decode loses
 * the link, so nothing downstream sends a link the server cannot read.
 */
export function mergeInspect(item) {
  if (!item || !item.inspectLink) return item;
  const block = decodeInspect(item.inspectLink);
  if (!block) return { ...item, inspectLink: '' };
  const named = (item.stickers ?? []).filter((s) => s && s.name);
  const used = new Set();
  const nameOf = (s) => {
    const pick = (match) => {
      const i = named.findIndex((n, k) => !used.has(k) && match(n));
      if (i < 0) return null;
      used.add(i);
      return named[i].name;
    };
    return pick((n) => n.id === s.stickerId && n.slot === s.slot) ?? pick((n) => n.id === s.stickerId);
  };
  const stickers = block.stickers.map((s) => {
    const out = { slot: s.slot, id: s.stickerId, wear: Number.isFinite(s.wear) ? s.wear : 0 };
    for (const k of ['offsetX', 'offsetY', 'rotation']) if (s[k] != null) out[k] = s[k];
    const name = nameOf(s);
    if (name) out.name = name;
    return out;
  });
  const kc = block.keychains[0];
  let charm = null;
  if (kc && kc.stickerId > 0) {
    charm = { id: kc.stickerId, pattern: kc.pattern ?? 0 };
    // The sticker sealed in a Sticker Slab (wrapped_sticker_id), which the
    // charm spec carries as ~stickerId.
    if (kc.wrappedStickerId > 0) charm.sticker = kc.wrappedStickerId;
    // The protobuf leaves out an offset of exactly 0, so a charm moved along
    // one axis only arrives with the other two missing. They are 0, as
    // item-params.js formatCharmSpec reads them.
    if ([kc.offsetX, kc.offsetY, kc.offsetZ].some((v) => v != null)) {
      charm.x = kc.offsetX ?? 0; charm.y = kc.offsetY ?? 0; charm.z = kc.offsetZ ?? 0;
    }
  }
  const kills = block.killeatervalue;
  const hex = inspectHex(item.inspectLink);
  const placeholder = kills === PLACEHOLDER_KILLS && hex.startsWith('00');
  return {
    ...item,
    inspectLink: placeholder ? INSPECT_PREFIX + zeroKills(hex) : canonicalInspectLink(item.inspectLink),
    defIndex: block.defindex ?? item.defIndex,
    paintIndex: block.paintindex ?? 0,
    // A seed of 0 is absent from the protobuf; the site's own number stands then.
    paintSeed: Number.isInteger(block.paintseed) ? block.paintseed : item.paintSeed,
    float: Number.isFinite(block.paintwear) ? block.paintwear : item.float,
    stattrak: item.stattrak || kills !== undefined || block.quality === 9,
    souvenir: item.souvenir || block.quality === 12,
    killCount: Number.isInteger(kills) && !placeholder ? kills : item.killCount ?? null,
    stickers,
    charm,
    nameTag: block.customname ? block.customname.trim() || null : item.nameTag ?? null,
  };
}
