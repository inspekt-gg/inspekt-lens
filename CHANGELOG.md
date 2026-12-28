# Changelog

Dates are those of the Firefox release. 1.0.3 was not published. Its changes are in 1.0.4. 1.3.0 is live on Firefox since 27 December. At Chrome, 1.4.0 replaces it in review. At Edge it was not published. 1.4.0 goes to all three stores, and its date is that of this source.

## 1.4.0 - 2026-12-28

- Without a key, Lens shows 20 of our pictures a day over marketplace listings and Steam inventory items. Turn on Render grid pictures in the popup first. It starts off.
- At the limit it stops until 00:00 UTC, and the other items keep the site's picture. HQ and Compare need a key.
- Trade offers still get the 3D button alone.
- No new permissions or site access.

## 1.3.0 - 2026-12-27

- Lens works in Steam trade offers. Point at a CS2 item on either side of an offer and press 3D. It works without a key, up to the daily limit.
- Steam's pictures stay as they are on that page.
- No new site access. The trade offer pages are inside the access to `https://steamcommunity.com/*` that 1.1.0 has.

## 1.2.0 - 2026-12-21

- Lens works on the CS2 listing pages of the Steam Community Market. Each listing gets the Inspekt 3D button. With a key, listings show a render, an item's own view gets HQ, and Compare works on the list.
- No new site access. The market pages are inside the access to `https://steamcommunity.com/*` that 1.1.0 has.

## 1.1.0 - 2026-12-10

- The 3D view opens without a key, up to a daily limit.
- Lens works on Steam inventory pages. A selected item gets 3D and HQ buttons. With a key, each CS2 item's picture becomes a render.
- New site access: `https://steamcommunity.com/*`. The scripts run only on inventory pages.

## 1.0.6 - 2026-12-07

- On tradeit.gg, the card of a single item shows its fade percentage, or a Case Hardened knife's blue share, and a float grade.
- Compare shows the same figures in each caption and sorts by fade and blue.
- In Compare, a click on a picture opens the item in 3D, and the tick box picks it.

## 1.0.5 - 2026-11-30

- When the server refuses a key because the account has no plan or its trial has ended, each window says so and names `inspekt.gg/dashboard#plan`.

## 1.0.4 - 2026-11-23

- Connect to inspekt.gg: the dashboard gives Lens your key in one click. A new script runs on `https://inspekt.gg/dashboard*`.
- The 3D window's token lasts 10 minutes. It lasted an hour.
- The popup keeps each tab's render timing after the browser stops the background page.

## 1.0.2 - 2026-10-20

- Saving a key turns on Render grid pictures, unless you switched it off before.

## 1.0.1 - 2026-10-18

- The DMarket button works again.
- CSFloat StatTrak items no longer show a placeholder kill count.
- Buttons fit on small listing cards.
- When the renderer does not answer, Lens keeps the site's picture and tries again.

## 1.0.0 - 2026-10-12

- First release, for CSFloat, tradeit.gg, DMarket and Market.CSGO.
