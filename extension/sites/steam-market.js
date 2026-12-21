(function () {
  'use strict';
  const L = globalThis.__inspektLens;
  if (!L || !L.defineAdapter) return;

  const HOST = 'steamcommunity.com';
  const LISTINGS = /^\/market\/listings\/730\/[^/]+/;
  const ACTIONS = '/market/actions';
  const LISTINGS_ACTION = 'QueryListingsForItem';
  const LISTINGS_KEY = 'market_item_search';
  const DETAIL = /[?&]detail=(\d+)/;
  const PATTERN = 1;
  const WEAR = 2;
  const NAME_TAG = 5;
  const CERTIFICATE = 6;
  const PAINT_INDEX = 7;
  // Steam's ECurrencyCode numbers.
  const CURRENCIES = {
    1: 'USD', 2: 'GBP', 3: 'EUR', 4: 'CHF', 5: 'RUB', 6: 'PLN', 7: 'BRL', 8: 'JPY', 9: 'NOK', 10: 'IDR', 11: 'MYR', 12: 'PHP', 13: 'SGD', 14: 'THB',
    15: 'VND', 16: 'KRW', 17: 'TRY', 18: 'UAH', 19: 'MXN', 20: 'CAD', 21: 'AUD', 22: 'NZD', 23: 'CNY', 24: 'INR', 25: 'CLP', 26: 'PEN', 27: 'COP',
    28: 'ZAR', 29: 'HKD', 30: 'TWD', 31: 'SAR', 32: 'AED', 34: 'ARS', 35: 'ILS', 37: 'KZT', 38: 'KWD', 39: 'QAR', 40: 'CRC', 41: 'UYU',
  };

  const list = (v) => (Array.isArray(v) ? v : []);
  function parsed(v) {
    if (typeof v !== 'string') return v;
    try { return JSON.parse(v); } catch { return null; }
  }

  function propertiesOf(asset) {
    const out = {};
    for (const p of list(asset?.asset_properties)) out[p?.propertyid] = p?.string_value ?? p?.int_value ?? p?.float_value;
    return out;
  }

  // Kept only when it reads as the price the card shows, so Compare can never sort or label by another figure.
  function shownPrice(cents, label) {
    const digits = Number(String(label ?? '').replace(/\D/g, ''));
    return Number.isInteger(cents) && digits > 0 && (digits === cents || digits * 100 === cents) ? cents : null;
  }

  function itemOf(listing) {
    const asset = listing?.asset;
    const props = propertiesOf(asset);
    if (!props[CERTIFICATE] || String(asset.appid) !== '730') return null;
    const name = String(listing.description?.market_hash_name ?? '');
    return {
      listingId: String(listing.listingid),
      inspectLink: props[CERTIFICATE],
      paintIndex: props[PAINT_INDEX] ?? null,
      paintSeed: props[PATTERN] ?? null,
      float: props[WEAR] ?? null,
      nameTag: props[NAME_TAG] ?? null,
      stattrak: /(^|\s)StatTrak/.test(name),
      souvenir: name.startsWith('Souvenir '),
      marketHashName: name,
      price: shownPrice(listing.unPricePerUnit + (listing.unFeePerUnit ?? 0), listing.strSubtotal),
      currency: CURRENCIES[listing.eCurrency] ?? null,
    };
  }

  function listingsIn(part) {
    const pages = list(parsed(part?.queryData)?.queries)
      .filter((q) => q?.queryKey?.[0] === LISTINGS_KEY)
      .flatMap((q) => list(q.state?.data?.pages));
    return [part?.data, ...pages].flatMap((p) => list(p?.listings)).concat(part?.initialSelectedListing ?? []);
  }

  const parse = (parts) => list(parts).flatMap(listingsIn).map(itemOf).filter(Boolean);

  // A list row's frame is placed against the row's parent, so the row itself must stay unpositioned.
  function listRow(picture) {
    const cells = [...picture.parentElement.children];
    if (cells[0] === picture) return {};
    return { linkMount: cells[cells.indexOf(picture) + 1]?.children[0], linkPlacement: 'inline', pickMount: picture.parentElement.parentElement };
  }

  function mountOf(link) {
    const inspectLink = L.inspectHex(link.getAttribute('href') || '');
    if (!inspectLink || !link.parentElement) return null;
    const picture = link.closest('[data-elevation]')?.querySelector('img');
    const isItem = picture && (picture.hasAttribute(L.swap.MARK) || (picture.getAttribute('src') || '').includes('/economy/image/'));
    return { mount: link.parentElement, after: link, inspectLink, ...(isItem ? { picture } : {}) };
  }

  L.defineAdapter({
    name: 'steam-market',
    hosts: [HOST],
    frameFallback: 'extension-page',
    pictureHold: true,

    pages: (url) => LISTINGS.test(url.pathname),
    comparePages: (url) => LISTINGS.test(url.pathname),

    tap: {
      match(url, method) {
        if (method !== 'GET' || url.hostname !== HOST) return false;
        return LISTINGS.test(url.pathname) || (url.pathname === ACTIONS && url.searchParams.get('q') === LISTINGS_ACTION);
      },
      // Steam's in-app page load answers with one JSON document per line.
      read: async (res) => (await res.text()).split('\n').map(parsed),
      parse,
      fromPage: (win) => parse([win.SSR?.renderContext, ...list(win.SSR?.loaderData).map(parsed)]),
    },

    findCards(root) {
      const out = [];
      for (const link of root.querySelectorAll('a[href*="detail="]')) {
        const listingId = DETAIL.exec(link.getAttribute('href') || '')?.[1];
        const card = link.children[0];
        const picture = card?.querySelector('[style*="--bg-image"]');
        if (listingId && picture) out.push({ card, picture, listingId, ...listRow(picture) });
      }
      return out;
    },

    // The item dialog is a slider: the slides beside the open one are inert.
    detailMount(root) {
      for (const link of root.querySelectorAll('dialog a[href*="csgo_econ_action_preview"]')) {
        if (!link.closest('[inert]')) return mountOf(link);
      }
      return null;
    },
  });
})();
