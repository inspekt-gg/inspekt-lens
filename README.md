# Inspekt Lens

Inspekt Lens is a browser extension that opens CS2 items in 3D on CSFloat, tradeit.gg, DMarket, Market.CSGO and Steam inventory pages. With a key from [inspekt.gg](https://inspekt.gg) it also shows a render of each item in place of the site's picture and compares up to 12 listings side by side. This repository holds the source of version 1.1.0, the build, and a script that compares your installed copy with it.

## Install

- [Chrome Web Store](https://chromewebstore.google.com/detail/inspekt-lens/ddanhiacpjpjnbjibjjpnmeoieplfioi): Chrome 121 or later, Brave, Opera, Vivaldi and other Chromium browsers
- [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/inspekt-lens/haeejpgfiogkcgpcfejajpfljfdiagii)
- [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/inspekt-lens/): Firefox 128 or later

How to use it: [inspekt.gg/docs/extension](https://inspekt.gg/docs/extension).

## What Lens can and cannot do

These answers describe the code of version 1.1.0.

| Can Lens | Answer |
| --- | --- |
| read your cookies or your Steam session? | No. No code reads them, and [`"permissions"`](extension/manifest.json#L25) asks for `storage` only. |
| send a trade or accept an offer? | No. It has no code for either, and it does not run on trade offer pages. |
| change your inventory? | No. It changes the pictures on your screen. |
| call Steam? | It sends no request to Steam. It reads the answer to the request the inventory page makes. When Lens puts Steam's picture back, the browser can load that picture again. |
| load code from the network? | Partly. The extension runs only its own files. The 3D window is a frame of `https://inspekt.gg/embed`. The scripts of that page come from inspekt.gg, are not in this repository, and can change without an update of Lens. The browser keeps the frame from reading the page around it. |
| send data to a host other than inspekt.gg? | No. The page inside the 3D frame also loads its files from `cdn.inspekt.gg` and can load item pictures from Steam's picture hosts. |

[`tests/extension/access-test.js`](tests/extension/access-test.js) fails when the code gains a permission, a site, a request to another host, or a read of a cookie.

### On Steam

Lens runs on two addresses, [`https://steamcommunity.com/id/*/inventory*`](extension/manifest.json#L147) and [`https://steamcommunity.com/profiles/*/inventory*`](extension/manifest.json#L148). There it:

1. passes the page's own requests on unchanged, in [`window.fetch = function fetch(input, init)`](extension/content/main-tap.js#L71) and [`XHR.prototype.send = function ()`](extension/content/main-tap.js#L102), and reads the one answer that [`INVENTORY.test(url.pathname)`](extension/sites/steam.js#L118) picks: the inventory list
2. takes each item's name, picture address, pattern, wear, name tag, asset id and inspect link in [`function parse(json)`](extension/sites/steam.js#L77)
3. adds its buttons to the panel of the item you click, and with a key replaces item pictures in [`el.setAttribute('src', dataUrl)`](extension/content/swap.js#L86)
4. opens the 3D window over the page when you click its button

### What it sends to inspekt.gg

| Code | When | What |
| --- | --- | --- |
| [`fetch(TOKEN_URL`](extension/background.js#L335) | You open an item in 3D | The pass's lifetime, and your key if you saved one |
| [`fetch(CATALOG_URL`](extension/background.js#L418) | Once a day, and again when the saved copy is gone or a request failed | No item and no key |
| [`fetch(url`](extension/background.js#L442) | With a key, for each render | Your key, and the item's parameters or its inspect link. An inspect link holds the item's Steam asset id. |
| [`f.setAttribute('src', url)`](extension/content/modal.js#L451) | You open an item in 3D | The item's parameters, the site's address such as `https://steamcommunity.com`, and a pass that lasts 10 minutes |

Before a render request, [`url.startsWith(STILL_PREFIX)`](extension/background.js#L440) refuses every address outside `https://inspekt.gg/api/still`. The three requests leave cookies out ([`credentials: 'omit'`](extension/background.js#L445)). None of the four holds your Steam account id or your profile address. inspekt.gg sees your network address, as every website does.

### What to know

- Your key is stored in the browser's extension storage, unencrypted. Websites cannot read it. Lens's own scripts on the markets and Steam can, and they check only that a key exists.
- A website controls what its own page tells Lens. A hostile page could show you a wrong item or use up renders on your key. The session cap in the popup limits that to 300 renders a browser session by default.
- On `https://inspekt.gg/dashboard` a script takes a new key from the page when you press Connect Lens in this browser.

## Why the browser says "read and change your data"

Browsers use one fixed sentence for access to a site. Lens reads the item data on the pages it runs on, and changes those pages by adding buttons and pictures.

The access is wider than what the code does. The manifest names all of [`https://steamcommunity.com/*`](extension/manifest.json#L37), and the scripts run only on the two inventory addresses. An extension with this access could read more of those pages, so check the code, and check that your copy is this code.

## Check your installed copy

Needs Node 20.15 or later, and no packages.

```sh
git clone https://github.com/inspekt-gg/inspekt-lens.git
cd inspekt-lens
node tools/verify.js "<your copy>"
```

| Browser | Your copy |
| --- | --- |
| Chrome | Open `chrome://version`. In the Profile Path folder: `Extensions/ddanhiacpjpjnbjibjjpnmeoieplfioi/1.1.0_0` |
| Edge | Open `edge://version`. In the Profile Path folder: `Extensions/haeejpgfiogkcgpcfejajpfljfdiagii/1.1.0_0` |
| Firefox | Open `about:support`. In the Profile Folder: `extensions/extension@inspekt.gg.xpi` |

Or download a store's package and check the file:

```sh
curl -L -o chrome.crx "https://clients2.google.com/service/update2/crx?response=redirect&acceptformat=crx3&prodversion=131.0.0.0&x=id%3Dddanhiacpjpjnbjibjjpnmeoieplfioi%26uc"
curl -L -o edge.crx "https://edge.microsoft.com/extensionwebstorebase/v1/crx?response=redirect&x=id%3Dhaeejpgfiogkcgpcfejajpfljfdiagii%26installsource%3Dondemand%26uc"
curl -L -o firefox.xpi "https://addons.mozilla.org/firefox/downloads/latest/inspekt-lens/latest.xpi"
node tools/verify.js chrome.crx edge.crx firefox.xpi
```

The script builds the extension from this source and compares every file. It prints each difference. Exit codes: 0 for a match, 1 for a difference, 2 for a file it cannot read.

It allows what the stores and browsers add, and prints each one:

- Chrome and Edge: `_metadata/verified_contents.json`, `_metadata/computed_hashes.json`, and the store's own `update_url` and `key` in `manifest.json`. Chrome saves the four icons again when it installs the package, so the script compares their pixels.
- Firefox: the five signature files in `META-INF/`

## Build

```sh
node tools/extension-build.js
```

It writes two store packages and the same two unpacked in `dist/`. The files go in as they are, with no minifier and no bundler. The manifest loses the keys the other browser uses.

sha256 of version 1.1.0, the same with Node 20, 22 and 24 on x64:

```
79c1f95a9983d3e233a118cc96ae567491451fc007906e719ad436c0831c0f8e  inspekt-lens-chrome-1.1.0.zip
907e14bf8bda998036d98a00dbaef9b7ab8b51bb780c9cb4ff5988d41f9b7040  inspekt-lens-firefox-1.1.0.zip
```

These are the files sent to the stores. Edge gets the Chrome one. Each store signs its package again, so the sum of a store download differs. Use `tools/verify.js` for those.

To run your own build, open `chrome://extensions`, turn on Developer mode and load `dist/inspekt-lens-chrome` with Load unpacked.

## Test

```sh
npm test
```

There is nothing to install. The tests use a stand-in for the browser and make no request.

## Contribute

Inspekt develops Lens in a private repository and copies each store version here. The next copy replaces `extension/` and `tests/extension/`, so send bugs and changes as [issues](https://github.com/inspekt-gg/inspekt-lens/issues).

Email security problems to hello@inspekt.gg. Keep them out of the issues.

## Licence

MIT. Copyright 2026 Inspekt. The licence does not cover the names "Inspekt" and "Inspekt Lens" or the icons.

`extension/lib/fade.js` is a port of [csgo-fade-percentage-calculator](https://github.com/chescos/csgo-fade-percentage-calculator) 2.0.0, MIT, Copyright (c) 2022 chescos. Its licence is in the file.

The files in `tests/extension/samples/` are cut from answers and pages of the markets and Steam, with ids and names removed or invented. Their text and picture addresses belong to those sites.

Inspekt Lens is independent of the sites it runs on and is not affiliated with Valve or Steam.
