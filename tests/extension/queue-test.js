#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { check, ok, report, score } = require('../lib/check');

const REPO = path.resolve(__dirname, '..', '..');
const flush = () => new Promise((r) => setImmediate(r));

function fakeClock(start = 1_000_000) {
  let t = start;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + Math.max(0, ms), fn }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    pending: () => timers.size,
    async advance(ms) {
      const end = t + ms;
      await flush();
      for (;;) {
        const next = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        t = next[1].at;
        next[1].fn();
        await flush();
      }
      t = end;
      await flush();
    },
  };
}

function fakeNet() {
  const calls = [];
  const request = (url, signal) => new Promise((resolve, reject) => {
    const call = { url, signal, aborted: false, done: false };
    call.respond = async (res) => { call.done = true; resolve(res); await flush(); };
    call.throw = async (err) => { call.done = true; reject(err); await flush(); };
    signal.addEventListener('abort', () => {
      call.aborted = true;
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    });
    calls.push(call);
  });
  return { calls, request, open: () => calls.filter((c) => !c.done && !c.aborted) };
}

const BYTES = () => new Uint8Array([82, 73, 70, 70]).buffer;
const OK = () => ({
  status: 200,
  headers: { 'content-type': 'image/webp', 'cache-control': 'private, max-age=86400', 'x-cs2-counted': '1' },
  payload: { type: 'image/webp', bytes: BYTES() },
});
const PLACEHOLDER = () => ({
  status: 200,
  headers: {
    'content-type': 'image/webp',
    'cache-control': 'no-store',
    'x-cs2-notes': 'this is a placeholder at the default wear and pattern, with no stickers, charm, StatTrak counter or name tag: retry for the exact render',
    'x-cs2-counted': '0',
  },
  payload: { type: 'image/webp', bytes: BYTES() },
});
const QUEUED = (retryAfter, ahead = 760) => ({
  status: 202,
  headers: {
    'content-type': 'image/webp',
    'cache-control': 'no-store',
    'x-cs2-notes': 'this is a placeholder at the default wear and pattern, with no stickers, charm, StatTrak counter or name tag: retry for the exact render',
    'x-cs2-counted': '0',
    ...(retryAfter != null ? { 'retry-after': String(retryAfter) } : {}),
    'x-cs2-queued': String(ahead),
  },
  payload: { type: 'image/webp', bytes: BYTES() },
});
const ERR = (status, code, retryAfter) => ({
  status,
  headers: { 'content-type': 'application/json', ...(retryAfter != null ? { 'retry-after': String(retryAfter) } : {}) },
  json: { error: 'refused', code },
});
const U = (n) => `https://inspekt.gg/api/still?id=ak47_cu_ak47_cobra_gen&wear=0.${n}&view=front&bg=transparent&w=320&h=240&wait=1`;

async function main() {
  const Q = await import(pathToFileURL(path.join(REPO, 'extension', 'lib', 'queue.js')).href);

  function rig(options = {}, { keyState = 'ok', enabled = true, session = 0 } = {}) {
    const clock = fakeClock();
    const net = fakeNet();
    const cache = new Map();
    const puts = [];
    const delivered = [];
    const failed = [];
    const sessions = [];
    const q = new Q.RenderQueue({
      request: net.request,
      cacheGet: async (url) => cache.get(url) ?? null,
      cachePut: async (url, payload) => { puts.push(url); cache.set(url, payload); },
      deliver: (url, payload, subIds, meta) => delivered.push({ url, subIds, fromCache: meta.fromCache }),
      fail: (url, reason, subIds) => failed.push({ url, reason, subIds }),
      onSession: (n) => sessions.push(n),
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      session,
    }, { cancelGraceMs: 0, ...options });
    q.setKeyState(keyState);
    q.setEnabled(enabled);
    return { q, clock, net, cache, puts, delivered, failed, sessions };
  }

  console.log('\n1. reading a response');
  const t0 = Date.UTC(2026, 9, 2, 12);
  check('Retry-After in seconds', Q.parseRetryAfter('15', t0), 15000);
  check('Retry-After as an HTTP date', Q.parseRetryAfter(new Date(t0 + 90e3).toUTCString(), t0), 90000);
  check('Retry-After missing or unreadable', [Q.parseRetryAfter(null, t0), Q.parseRetryAfter('', t0), Q.parseRetryAfter('soon', t0)], [null, null, null]);
  check('the placeholder is told by x-cs2-notes or no-store',
    [Q.isPlaceholder(PLACEHOLDER().headers), Q.isPlaceholder({ 'cache-control': 'no-store' }), Q.isPlaceholder(OK().headers)], [true, true, false]);
  check('classify: a render, a placeholder, a 200 that is not a picture',
    [Q.classifyResponse(OK(), t0).kind, Q.classifyResponse(PLACEHOLDER(), t0).kind, Q.classifyResponse({ status: 200, headers: { 'content-type': 'application/json' }, json: {} }, t0).kind],
    ['ok', 'placeholder', 'server']);
  check('classify: 429, 401, 402, 403, 500, 503, 504, 0, 400, 404',
    [429, 401, 402, 403, 500, 503, 504, 0, 400, 404].map((s) => Q.classifyResponse(ERR(s, 'x'), t0).kind),
    ['rate', 'auth', 'auth', 'auth', 'server', 'server', 'server', 'server', 'bad', 'bad']);
  check('classify keeps the code and the wait', Q.classifyResponse(ERR(429, 'quota_exceeded', 3600), t0),
    { kind: 'rate', status: 429, code: 'quota_exceeded', retryAfterMs: 3600000 });

  console.log('\n2. one request per URL');
  {
    const { q, net, delivered } = rig();
    q.want('1|a', U(1));
    q.want('2|b', U(1));
    q.want('1|c', U(1));
    await flush();
    check('three cards, one URL: one request', net.calls.length, 1);
    await net.calls[0].respond(OK());
    check('  all three get the picture', delivered.map((d) => d.subIds), [['1|a', '2|b', '1|c']]);
    check('  and the queue is empty', q.snapshot().queued + q.snapshot().rendering, 0);
  }

  console.log('\n3. concurrency and order');
  {
    const { q, clock, net } = rig();
    check('concurrency is 1 by default', q.snapshot().concurrency, 1);
    q.want('s|A', U(1));
    await flush();
    await clock.advance(1000); q.want('s|B', U(2));
    await clock.advance(1000); q.want('s|C', U(3));
    await clock.advance(1000); q.want('s|D', U(4));
    await flush();
    check('one in flight at a time', net.open().length, 1);
    check('  queued 3, rendering 1', [q.snapshot().queued, q.snapshot().rendering], [3, 1]);
    for (let i = 0; i < 4; i++) await net.open()[0].respond(OK());
    check('then the most recently visible first: A, D, C, B', net.calls.map((c) => c.url), [U(1), U(4), U(3), U(2)]);
  }
  {
    const { q, net } = rig({ concurrency: 2 });
    for (let i = 1; i <= 10; i++) q.want(`s|${i}`, U(i));
    await flush();
    check('concurrency 2: two in flight', net.open().length, 2);
    q.setConcurrency(3);
    await flush();
    check('raised to 3: three', net.open().length, 3);
    q.setConcurrency(8);
    await flush();
    check('raised to 8, the most: eight', net.open().length, 8);
    q.setConcurrency(9);
    check('9 is held to 8', q.snapshot().concurrency, 8);
    q.setConcurrency(0);
    check('0 is held to 1', q.snapshot().concurrency, 1);
  }
  {
    const { q, net } = rig({ cancelGraceMs: 5000 });
    q.want('s|A', U(1));
    await flush();
    q.want('s|B', U(2), false);
    await net.calls[0].respond(OK());
    check('a card that is off screen does not start', net.calls.length, 1);
    q.setVisible('s|B', true);
    await flush();
    check('  and starts once it is on screen', net.calls.map((c) => c.url), [U(1), U(2)]);
  }

  console.log('\n4. cancelling');
  {
    const { q, net, delivered } = rig();
    q.want('s|A', U(1));
    q.want('s|B', U(2));
    await flush();
    q.setVisible('s|B', false);
    check('a queued job whose card scrolled away is gone', [q.jobs.has(U(2)), q.snapshot().cancelled], [false, 1]);
    q.setVisible('s|A', false);
    await flush();
    check('a job in flight is aborted', [net.calls[0].aborted, q.snapshot().rendering], [true, 0]);
    check('  and delivers nothing', delivered.length, 0);
    check('  and B was never asked for', net.calls.length, 1);
  }
  {
    const { q, clock, net } = rig({ cancelGraceMs: 1000 });
    q.want('s|A', U(1));
    await flush();
    q.setVisible('s|A', false);
    await clock.advance(500);
    q.setVisible('s|A', true);
    await clock.advance(2000);
    check('back on screen inside the grace: kept', [net.calls[0].aborted, q.jobs.has(U(1))], [false, true]);
    q.setVisible('s|A', false);
    await clock.advance(999);
    check('  off screen 999 ms: still kept', net.calls[0].aborted, false);
    await clock.advance(1);
    check('  1000 ms: aborted', net.calls[0].aborted, true);
  }
  {
    const { q, net } = rig({ cancelGraceMs: 60000 });
    q.want('s|A', U(1));
    q.want('t|A', U(1));
    await flush();
    q.release('s|A');
    check('one of two cards left the page: the job stays', net.calls[0].aborted, false);
    q.release('t|A');
    check('  both left: aborted at once, grace or not', net.calls[0].aborted, true);
    q.want('u|X', U(5));
    q.want('v|Y', U(6));
    await flush();
    q.releaseWhere((s) => s.startsWith('u|'));
    check('a tab that closed takes its jobs with it', [q.jobs.has(U(5)), q.jobs.has(U(6))], [false, true]);
  }

  console.log('\n5. 429 pauses everything');
  {
    const { q, clock, net } = rig({ concurrency: 2 });
    q.want('s|A', U(1));
    await flush();
    await net.calls[0].respond(ERR(429, 'rate_limited', 10));
    await clock.advance(1000);
    q.want('s|B', U(2));
    await flush();
    check('paused, with the code', [q.snapshot().state, q.snapshot().error], ['paused', { status: 429, code: 'rate_limited', message: 'refused' }]);
    await clock.advance(8900);
    check('nothing is sent for 10 s', net.calls.length, 1);
    await clock.advance(100);
    check('  then both go, the newer first', net.calls.map((c) => c.url), [U(1), U(2), U(1)]);
  }
  {
    const { q, clock, net } = rig();
    q.want('s|A', U(1));
    await flush();
    await net.calls[0].respond(ERR(429, 'burst_limited'));
    await clock.advance(29000);
    check('no Retry-After: 30 s', net.calls.length, 1);
    await clock.advance(1000);
    check('  then again', net.calls.length, 2);
  }

  console.log('\n6. 5xx and the network back off');
  {
    const { q, clock, net, delivered } = rig();
    q.want('s|A', U(1));
    await flush();
    await net.calls[0].respond(ERR(503, null));
    check('a 503 pauses 5 s', q.snapshot().state, 'paused');
    await clock.advance(4999);
    check('  not before', net.calls.length, 1);
    await clock.advance(1);
    check('  then tries again', net.calls.length, 2);
    await net.calls[1].respond(ERR(502, null));
    await clock.advance(9999);
    check('a second failure waits 10 s', net.calls.length, 2);
    await clock.advance(1);
    check('  then tries again', net.calls.length, 3);
    await net.calls[2].respond(OK());
    check('a success delivers and clears the error', [delivered.length, q.snapshot().error, q.serverFailures], [1, null, 0]);
  }
  {
    const { q, clock, net, failed } = rig();
    q.want('s|A', U(1));
    await flush();
    await net.calls[0].respond(ERR(503, null, 15));
    await clock.advance(14999);
    check('a Retry-After longer than the backoff wins', net.calls.length, 1);
    await clock.advance(1);
    await net.calls[1].throw(new TypeError('Failed to fetch'));
    check('a network error backs off too, coded network', q.snapshot().error, { status: 0, code: 'network' });
    await clock.advance(10000);
    await net.calls[2].respond(ERR(504, null));
    check('a third failure waits 20 s', q.snapshot().state, 'paused');
    await clock.advance(20000);
    await net.calls[3].respond(ERR(500, null));
    check('after 4 tries the job fails', [failed.length, failed[0]?.reason, net.calls.length], [1, { status: 500, code: null }, 4]);
  }

  console.log('\n7. the placeholder');
  {
    const { q, clock, net, puts, delivered, sessions } = rig();
    q.want('s|A', U(1));
    await flush();
    await net.calls[0].respond(PLACEHOLDER());
    check('a placeholder is not cached and not shown', [puts.length, delivered.length], [0, 0]);
    check('  the whole queue pauses for it, as for that 503', q.snapshot().state, 'paused');
    check('  and it is given back to the session cap, being unbilled', [q.snapshot().session, sessions], [0, [1, 0]]);
    await clock.advance(29999);
    check('  it is asked for again after 30 s, not before', net.calls.length, 1);
    await clock.advance(1);
    check('  now', net.calls.length, 2);
    await net.calls[1].respond(OK());
    check('the render that follows is cached and shown', [puts, delivered.length], [[U(1)], 1]);
  }
  {
    const { q, clock, net, failed, puts } = rig();
    q.want('s|A', U(1));
    await flush();
    for (let i = 0; i < 4; i++) {
      await net.calls[i].respond(PLACEHOLDER());
      await clock.advance(30000);
    }
    check('four placeholders in a row: failed, nothing cached', [failed.length, failed[0]?.reason?.code, puts.length], [1, 'placeholder', 0]);
  }
  {
    const t0 = Date.UTC(2026, 9, 5, 12);
    check('classify: a 202 is queued, with its wait',
      Q.classifyResponse(QUEUED(118, 760), t0), { kind: 'queued', status: 202, code: 'queued', retryAfterMs: 118000 });
    const { q, clock, net, puts, delivered, failed } = rig({ concurrency: 2 });
    q.want('s|A', U(1));
    q.want('s|B', U(2));
    await flush();
    await net.calls[0].respond(QUEUED(118));
    check('a 202 is not cached, not shown and not a failure', [puts.length, delivered.length, failed.length], [0, 0, 0]);
    check('  the queue is not paused for it',
      [q.snapshot().state, q.snapshot().error], ['running', null]);
    await net.calls[1].respond(OK());
    check('  the other card is rendered meanwhile', delivered.map((d) => d.url), [U(2)]);
    await clock.advance(117999);
    check('  it is asked for again after its Retry-After, 118 s, not before', net.calls.length, 2);
    await clock.advance(1);
    check('  now', net.calls.length, 3);
    for (let i = 3; i < 9; i++) {
      await net.calls[i - 1].respond(QUEUED(5));
      await clock.advance(29999);
      check(`  a 202 with Retry-After 5 waits the 30 s floor (${i - 2})`, net.calls.length, i);
      await clock.advance(1);
    }
    check('seven 202s in a row are no failure: the job is still asked for', [failed.length, net.calls.length], [0, 9]);
    await net.calls[8].respond(QUEUED(5000));
    await clock.advance(599999);
    check('  a Retry-After of 5,000 s waits 600 s at most', net.calls.length, 9);
    await clock.advance(1);
    check('  then', net.calls.length, 10);
    await net.calls[9].respond(OK());
    check('the render that follows is cached and shown', [puts.includes(U(1)), delivered.map((d) => d.url)], [true, [U(2), U(1)]]);
  }
  {
    const { q, clock, net } = rig();
    q.want('s|A', U(1));
    await flush();
    await net.calls[0].respond(ERR(503, null));
    await clock.advance(5000);
    await net.calls[1].respond(QUEUED(30));
    await clock.advance(30000);
    await net.calls[2].respond(ERR(503, null));
    check('a 202 resets the run of failures: the next 5xx backs off 5 s again, not 10',
      [q.snapshot().state, q.snapshot().pausedUntil - clock.now()], ['paused', 5000]);
  }

  console.log('\n8. 401, 402 and 403 stop the queue');
  for (const [status, code] of [[401, 'key_unknown'], [402, 'no_plan'], [403, 'key_disabled']]) {
    const { q, clock, net } = rig();
    q.want('s|A', U(1));
    await flush();
    await net.calls[0].respond(ERR(status, code));
    q.want('s|B', U(2));
    await clock.advance(10 * 60 * 1000);
    check(`${status}: stopped with its code, nothing more sent in 10 minutes`,
      [q.snapshot().state, q.snapshot().error, net.calls.length], ['stopped', { status, code }, 1]);
    q.resume();
    await flush();
    check(`  resume() sends again`, net.calls.length, 2);
  }
  {
    const { q, net } = rig();
    q.want('s|A', U(1));
    await flush();
    await net.calls[0].respond(ERR(401, 'key_unknown'));
    q.setEnabled(false);
    q.setEnabled(true);
    q.want('s|A', U(1));
    await flush();
    check('the toggle off and on clears a stop', [q.snapshot().state, net.calls.length], ['running', 2]);
  }

  {
    const { q, net } = rig();
    q.want('s|A', U(1));
    await flush();
    await net.calls[0].respond(ERR(403, 'extension_only'));
    check('403 extension_only stops the queue and carries the server\'s sentence',
      [q.snapshot().state, q.snapshot().error], ['stopped', { status: 403, code: 'extension_only', message: 'refused' }]);
  }

  console.log('\n9. the session cap and the cache');
  {
    const { q, net, sessions, cache, delivered } = rig({ sessionCap: 2, concurrency: 3 });
    q.want('s|A', U(1));
    q.want('s|B', U(2));
    q.want('s|C', U(3));
    await flush();
    check('cap 2: two requests', net.calls.length, 2);
    check('  and the queue says capped', q.snapshot().state, 'capped');
    check('  each request counted as it was sent', sessions, [1, 2]);
    await net.calls[0].respond(OK());
    await net.calls[1].respond(ERR(503, null));
    check('a refusal counts too, and C still waits', [q.snapshot().session, net.calls.length], [2, 2]);
    cache.set(U(9), { type: 'image/webp', bytes: BYTES() });
    q.want('s|Z', U(9));
    await flush();
    check('a cached still is shown while capped, without a request', [delivered.at(-1), net.calls.length, q.snapshot().session],
      [{ url: U(9), subIds: ['s|Z'], fromCache: true }, 2, 2]);
    q.setCap(10);
    q.resume();
    await flush();
    check('raising the cap carries on', net.calls.length > 2, true);
  }
  {
    const { q, net, puts, delivered } = rig();
    q.want('s|A', U(1));
    await flush();
    await net.calls[0].respond(OK());
    check('a render is cached under its URL', puts, [U(1)]);
    q.want('t|A', U(1));
    await flush();
    check('  and a revisit is served from it: no request, from cache',
      [net.calls.length, delivered.map((d) => d.fromCache), q.snapshot().fromCache, q.snapshot().session], [1, [false, true], 1, 1]);
    check('the counted header is tallied', q.snapshot().counted, 1);
  }
  {
    const { q, net } = rig({}, { session: 300 });
    q.want('s|A', U(1));
    await flush();
    check('a session already at the default cap of 300 sends nothing', [q.snapshot().state, q.snapshot().cap, net.calls.length], ['capped', 300, 0]);
  }

  console.log('\n10. a bad request, no key, the toggle off');
  {
    const { q, net, failed } = rig();
    q.want('s|A', U(1));
    q.want('s|B', U(2));
    await flush();
    await net.calls[0].respond(ERR(400, null));
    check('a 400 fails that job alone', [failed.map((f) => f.url), q.snapshot().state], [[U(1)], 'running']);
    check('  and the next one goes at once', net.calls.length, 2);
  }
  {
    const { q, net, cache, delivered } = rig({}, { keyState: 'none' });
    cache.set(U(1), { type: 'image/webp', bytes: BYTES() });
    q.want('s|A', U(1));
    q.want('s|B', U(2));
    await flush();
    check('no key, the grid on: the cached one is shown and the other is asked for', [q.snapshot().state, net.calls.length, delivered.length], ['running', 1, 1]);
  }
  {
    const { q, net, cache, delivered } = rig({}, { keyState: 'publishable' });
    cache.set(U(1), { type: 'image/webp', bytes: BYTES() });
    q.want('s|A', U(1));
    q.want('s|B', U(2));
    await flush();
    check('a publishable key: bad_key, no request, no cache read', [q.snapshot().state, net.calls.length, delivered.length], ['bad_key', 0, 0]);
    q.setKeyState('ok');
    await flush();
    check('a secret key: the cached one is shown and the other is asked for', [delivered.length, net.calls.length], [1, 1]);
  }
  {
    const { q, net } = rig({ concurrency: 2 });
    q.want('s|A', U(1));
    q.want('s|B', U(2));
    await flush();
    q.setEnabled(false);
    check('the toggle off aborts what is in flight and empties the queue',
      [net.calls.every((c) => c.aborted), q.jobs.size, q.subs.size, q.snapshot().state], [true, 0, 0, 'off']);
    ok('  and takes no new work', q.want('s|C', U(3)) === false && q.jobs.size === 0);
  }
  {
    const { q, net, failed } = rig();
    q.want('s|A', U(1));
    q.want('t|A', U(1));
    await flush();
    q.setEnabled(false, { status: 0, code: 'no_key' });
    check('turned off with a reason (the key was removed), it tells every card that waited',
      [net.calls[0].aborted, failed], [true, [{ url: U(1), reason: { status: 0, code: 'no_key' }, subIds: ['s|A', 't|A'] }]]);
  }

  console.log('\n11. the free pictures of the day (1.4.0)');
  const HOUR = 3600 * 1000;
  const USED = (retryAfter) => ERR(429, 'ip_daily_limit', retryAfter);
  {
    const { q, clock, net, cache, delivered, failed } = rig({ concurrency: 2 }, { keyState: 'none' });
    for (const n of [1, 2, 3]) q.want(`s|${n}`, U(n));
    await flush();
    await net.calls[0].respond(USED(7200));
    const until = clock.now() + 2 * HOUR;
    const reason = { status: 429, code: 'ip_daily_limit', until };
    check('ip_daily_limit with no key: day_used, and what waits is given back with when it ends',
      [q.snapshot().state, failed.map((f) => f.reason), failed.map((f) => f.subIds[0]).sort()], ['day_used', [reason, reason], ['s|1', 's|3']]);
    check('  no card counts as failed', q.snapshot().failed, 0);
    await net.open()[0].respond(OK());
    check('  a picture already on its way is still shown', [delivered.length, q.snapshot().state], [1, 'day_used']);
    cache.set(U(8), { type: 'image/webp', bytes: BYTES() });
    q.want('s|8', U(8));
    q.want('s|9', U(9));
    await flush();
    check('  later the same day: a kept picture is shown, a new one is given back, and no request goes',
      [delivered.at(-1).fromCache, failed.at(-1).subIds, net.calls.length], [true, ['s|9'], 2]);
    q.setEnabled(false);
    check('  the grid turned off reads off', q.snapshot().state, 'off');
    q.setEnabled(true);
    q.resume();
    q.want('s|9', U(9));
    await flush();
    check('  off and on again and Retry now do not ask again', [q.snapshot().state, net.calls.length], ['day_used', 2]);
    await clock.advance(2 * HOUR);
    q.want('s|9', U(9));
    await flush();
    check('  after the Retry-After it asks again', [q.snapshot().state, net.calls.length], ['running', 3]);
  }
  {
    const { q, clock, net } = rig({}, { keyState: 'none' });
    q.want('s|1', U(1));
    await flush();
    await net.calls[0].respond(USED());
    check('with no Retry-After the day ends at the next 00:00 UTC', q.dayUsedUntil, 24 * HOUR);
    ok('  which is ahead', q.dayUsedUntil > clock.now());
    q.setKeyState('ok');
    q.want('s|1', U(1));
    await flush();
    check('a saved key ends the stop at once', [q.snapshot().state, q.dayUsedUntil, net.calls.length], ['running', 0, 2]);
  }
  {
    const { q, net, failed } = rig({}, { keyState: 'none' });
    q.want('s|hq:front:1', U(1), true, { always: true });
    q.want('s|cmp:1', U(2), true, { lane: 'compare' });
    await flush();
    check('with no key an HQ side and a compare tile are refused with no_key, and no request goes',
      [failed.map((f) => f.reason.code), net.calls.length], [['no_key', 'no_key'], 0]);
  }
}

async function settings() {
  console.log('\n12. the settings and the popup: 1 to 8, default 6');
  const S = await import(pathToFileURL(path.join(REPO, 'extension', 'lib', 'settings.js')).href);
  const Q = await import(pathToFileURL(path.join(REPO, 'extension', 'lib', 'queue.js')).href);
  check('the most is 8', S.CONCURRENCY_MAX, 8);
  check('the default is 6', S.SETTINGS_DEFAULTS.concurrency, 6);
  check('nothing stored reads 6', S.readSettings(undefined).concurrency, 6);
  check('an empty object reads 6', S.readSettings({}).concurrency, 6);
  check('12, 8, "5", 0 and -3 read 8, 8, 5, 1 and 1',
    [12, 8, '5', 0, -3].map((c) => S.readSettings({ concurrency: c }).concurrency), [8, 8, 5, 1, 1]);
  check('a value that is not a whole number reads the default',
    [2.5, 'x', null].map((c) => S.readSettings({ concurrency: c }).concurrency), [6, 6, 6]);
  const range = Array.from({ length: 14 }, (_, i) => i - 2);
  check('the queue clamps every whole number the way the settings do',
    range.map((n) => Q.clampConcurrency(n)), range.map((n) => S.readSettings({ concurrency: n }).concurrency));
  const popup = fs.readFileSync(path.join(REPO, 'extension', 'popup.html'), 'utf8');
  const select = /<select id="concurrency">([\s\S]*?)<\/select>/.exec(popup)?.[1] ?? '';
  check('the popup offers 1 to 8 and nothing else',
    [...select.matchAll(/<option value="(\d+)">(\d+)<\/option>/g)].filter((m) => m[1] === m[2]).map((m) => Number(m[1])),
    [1, 2, 3, 4, 5, 6, 7, 8]);
  check('  and every option it has is one of those', (select.match(/<option/g) || []).length, 8);

  console.log('\n13. the key: the secret key and nothing else');
  const kinds = ['cs2sk_' + '0'.repeat(48), 'cs2pk_' + '0'.repeat(32), 'cs2tk_' + 'A'.repeat(50), 'not a key', ''].map(S.keyKind);
  check('keyKind tells the five apart', kinds, ['secret', 'publishable', 'token', 'invalid', 'none']);
  const SENTENCE = 'Paste your secret key (cs2sk_) from your dashboard at inspekt.gg: the Extension key tab on Lens, Keys & origins on other plans.';
  check('the popup\'s sentence for any other key', S.SECRET_KEY_TEXT, SENTENCE);
  const popupJs = fs.readFileSync(path.join(REPO, 'extension', 'popup.js'), 'utf8');
  ok('the popup stores only a secret key, and says the sentence to a cs2pk_, a cs2tk_ and anything else',
    /if \(kind !== 'secret'\) \{/.test(popupJs) && /const KEY_WARNINGS = \{ publishable: SECRET_KEY_TEXT, token: SECRET_KEY_TEXT, invalid: SECRET_KEY_TEXT \};/.test(popupJs)
      && !/kind === 'publishable' \|\| key\.kind === 'secret'/.test(popupJs));
  ok('  and its field asks for the secret key', /placeholder="Paste your secret key \(cs2sk_\)"/.test(popup) && !/cs2pk_/.test(popup));
  const bg = fs.readFileSync(path.join(REPO, 'extension', 'background.js'), 'utf8');
  ok('the background renders and mints with a secret key, or with no key at all: a stored cs2pk_ makes no request',
    /queue\.setKeyState\(kind === 'secret' \? 'ok' : kind\)/.test(bg) && /const hasSecret = \(\) => keyInfo\.kind === 'secret';/.test(bg)
      && /mode !== 'free' && hasSecret\(\)/.test(bg) && /if \(!takesFreePictures\(\)\) throw/.test(bg)
      && /const takesFreePictures = \(\) => keyInfo\.kind === 'none' && gridOn\(settings, 'none'\);/.test(bg)
      && !/loadInTab|stillUrlWithKey|'publishable'/.test(bg));
  ok('  and the key is sent to no tab and logged nowhere',
    !/post\([^)]*keyInfo\.key/.test(bg) && !/console\.[a-z]+\([^)]*(keyInfo\.key|secret\b)/.test(bg));

  const SECRET = 'cs2sk_' + '0123456789abcdef'.repeat(3);
  check('SECRET_SHAPE is the server\'s: cs2sk_ and 48 lowercase hex digits',
    [SECRET, SECRET.toUpperCase().replace('CS2SK_', 'cs2sk_'), SECRET.slice(0, -1), SECRET + '0', 'cs2pk_' + SECRET.slice(6)].map((k) => S.SECRET_SHAPE.test(k)),
    [true, false, false, false, false]);
  check('keyPrefix: the first 14 characters of a secret key, /me\'s secret.prefix, and null for anything else',
    [S.keyPrefix(SECRET), S.keyPrefix(` ${SECRET} `), S.keyPrefix('cs2sk_abcd'), S.keyPrefix('cs2pk_' + '0'.repeat(32)), S.keyPrefix(''), S.keyPrefix(undefined)],
    ['cs2sk_01234567', 'cs2sk_01234567', null, null, null, null]);
  const dash = { id: 'lens', tab: { id: 4 }, frameId: 0, url: 'https://inspekt.gg/dashboard?x#keys', origin: 'https://inspekt.gg' };
  const { origin: _o, ...firefoxDash } = dash;
  check('isDashboardSender: frame 0 of an inspekt.gg/dashboard tab, with or without sender.origin',
    [S.isDashboardSender(dash, 'lens'), S.isDashboardSender(firefoxDash, 'lens')], [true, true]);
  check('  and not a subframe, /embed, another host, another extension, no tab, a mismatched origin or nothing',
    [{ ...dash, frameId: 1 }, { ...dash, url: 'https://inspekt.gg/embed?s=x' }, { ...dash, url: 'https://inspekt.gg.evil.example/dashboard', origin: 'https://inspekt.gg.evil.example' },
      { ...dash, id: 'other' }, { ...dash, tab: undefined }, { ...dash, origin: 'https://evil.example' }, null].map((s) => S.isDashboardSender(s, 'lens')),
    [false, false, false, false, false, false, false]);

  console.log('\n14. the first saved key turns Render grid pictures on (1.0.2)');
  const secret = 'cs2sk_' + '0'.repeat(48);
  check('a secret key with no boolean renderGrid stored stores the key and renderGrid true',
    [S.keySavePatch(secret, {}), S.keySavePatch(` ${secret} `, undefined), S.keySavePatch(secret, { renderGrid: 'yes' })],
    [{ renderKey: secret, renderGrid: true }, { renderKey: secret, renderGrid: true }, { renderKey: secret, renderGrid: true }]);
  check('a stored false stays off and a stored true is left alone: only the key is written',
    [S.keySavePatch(secret, { renderGrid: false }), S.keySavePatch(secret, { renderGrid: true })],
    [{ renderKey: secret }, { renderKey: secret }]);
  check('a cs2pk_, a cs2tk_, junk and an empty key store nothing',
    ['cs2pk_' + '0'.repeat(32), 'cs2tk_' + 'A'.repeat(50), 'not a key', ''].map((k) => S.keySavePatch(k, {})), [null, null, null, null]);
  check('the default stays off, so an update leaves an install that holds a key alone',
    [S.SETTINGS_DEFAULTS.renderGrid, S.readSettings({ renderKey: secret }).renderGrid], [false, false]);
  ok('the popup saves what keySavePatch returns, after its own refusal',
    /await save\(keySavePatch\(value, await chrome\.storage\.local\.get\('renderGrid'\)\)\);/.test(popupJs));
}

async function token() {
  console.log('\n15. the 3D window\'s token lasts 10 minutes and is replaced with 2 left');
  const ROWS = require('./skins-fixture.json');
  const SECRET = 'cs2sk_' + '0'.repeat(48);
  const MIN = 60 * 1000;
  const t0 = Date.UTC(2026, 9, 29, 12);
  let now = t0;
  const realNow = Date.now;
  Date.now = () => now;
  const session = {};
  const mints = [];
  globalThis.caches = { open: async () => ({ match: async () => undefined, put: async () => {}, keys: async () => [], delete: async () => true }), delete: async () => true };
  globalThis.fetch = async (url, init) => {
    if (String(url) === 'https://inspekt.gg/assets/skins.json') return new Response(JSON.stringify(ROWS), { status: 200 });
    if (String(url) === 'https://inspekt.gg/api/token') {
      const ttl = JSON.parse(init.body).ttl;
      mints.push({ ttl, key: init.headers['x-cs2-key'] === SECRET });
      const tok = 'cs2tk_' + String(mints.length).padStart(50, 'A');
      return new Response(JSON.stringify({ ok: true, token: tok, expiresIn: ttl, expiresAt: new Date(now + ttl * 1000).toISOString() }), { status: 200 });
    }
    return new Response('', { status: 404 });
  };
  async function worker(tag) {
    const listen = () => ({ addListener() {} });
    let onConnect = null;
    let onMessage = null;
    globalThis.chrome = {
      runtime: { id: 'lens', getURL: (p) => `chrome-extension://lens/${p}`, getPlatformInfo: async () => ({}), onConnect: { addListener: (f) => { onConnect = f; } }, onMessage: { addListener: (f) => { onMessage = f; } } },
      storage: {
        onChanged: listen(),
        local: { get: async () => ({ renderKey: SECRET }), set: async () => {} },
        session: { get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in session).map((k) => [k, session[k]])), set: async (o) => { Object.assign(session, JSON.parse(JSON.stringify(o))); } },
      },
    };
    await import(`${pathToFileURL(path.join(REPO, 'extension', 'background.js')).href}?${tag}`);
    const posted = [];
    let onMsg = null;
    onConnect({
      name: 'inspekt-lens', sender: { id: 'lens', tab: { id: 1 }, origin: 'https://csfloat.com', url: 'https://csfloat.com/search' },
      onMessage: { addListener: (f) => { onMsg = f; } }, onDisconnect: listen(), postMessage: (m) => posted.push(m), disconnect() {},
    });
    let req = 0;
    worker.status = (tabId) => new Promise((done) => onMessage({ type: 'status', tabId }, { id: 'lens', url: 'chrome-extension://lens/popup.html' }, done));
    return async () => {
      const n = ++req;
      onMsg({ type: 'embed', req: n, item: { listingId: 'x1', defIndex: 7, paintIndex: 282, float: 0.2 }, view: 'front' });
      for (let i = 0; i < 100 && !posted.some((m) => m.type === 'embed' && m.req === n); i++) await new Promise((r) => setTimeout(r, 5));
      const got = posted.find((m) => m.type === 'embed' && m.req === n);
      return got?.url ? new URL(got.url).searchParams.get('key') : got?.error?.code ?? null;
    };
  }
  try {
    const open = await worker('a');
    const first = await open();
    check('the first window mints one token, asked for 600 s with the secret key, and its frame carries it',
      [mints.length, mints[0]?.ttl, mints[0]?.key, first], [1, 600, true, 'cs2tk_' + '1'.padStart(50, 'A')]);
    now = t0 + 7 * MIN;
    check('a window 7 minutes later (3 left) reuses it', [await open(), mints.length], [first, 1]);
    now = t0 + 8.5 * MIN;
    const second = await open();
    check('a window 8.5 minutes later (1.5 left) gets the next one', [second !== first, mints.length, mints[1]?.ttl], [true, 2, 600]);
    now = t0 + 25 * MIN;
    const third = await open();
    check('a window opened after the open viewer\'s token ran out gets a fresh one', [third !== second, mints.length], [true, 3]);
    check('  and the token is kept in storage.session for a worker that sleeps', session.lensToken?.token, third);
    now = t0 + 30 * MIN;
    session.lensTiming = { 1: { page: '/search', first: 900, renders: 3 } };
    const again = await worker('b');
    check('a worker started 5 minutes after that mint reuses the kept token', [await again(), mints.length], [third, 3]);
    check('  and answers the popup with the timing the worker before kept for the tab', (await worker.status(1)).timing?.first ?? null, 900);
  } finally {
    Date.now = realNow;
  }
}

async function connectWorker() {
  console.log('\n16. the dashboard hands the key to the background (1.0.4)');
  const KEY = 'cs2sk_' + '0123456789abcdef'.repeat(3);
  const local = {};
  let onMessage = null;
  const listen = () => ({ addListener() {} });
  globalThis.chrome = {
    runtime: { id: 'lens', getURL: (p) => `chrome-extension://lens/${p}`, getPlatformInfo: async () => ({}), onConnect: listen(), onMessage: { addListener: (f) => { onMessage = f; } } },
    storage: {
      onChanged: listen(),
      local: { get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in local).map((k) => [k, local[k]])), set: async (o) => { Object.assign(local, o); } },
      session: { get: async () => ({}), set: async () => {} },
    },
  };
  await import(`${pathToFileURL(path.join(REPO, 'extension', 'background.js')).href}?connect`);
  const dash = { id: 'lens', tab: { id: 4 }, frameId: 0, url: 'https://inspekt.gg/dashboard?side=personal#keys', origin: 'https://inspekt.gg' };
  const ask = (msg, sender) => new Promise((done) => { if (!onMessage(msg, sender, done)) done('no answer'); });
  const stored = () => [local.renderKey ?? null, local.renderGrid ?? null];
  check('connect-state from the dashboard: nothing held yet', await ask({ type: 'connect-state' }, dash), { holds: null });
  check('connect from a subframe, from /embed or from the popup is not answered, and stores nothing',
    [await ask({ type: 'connect', key: KEY }, { ...dash, frameId: 2 }), await ask({ type: 'connect', key: KEY }, { ...dash, url: 'https://inspekt.gg/embed?s=x' }),
      await ask({ type: 'connect', key: KEY }, { id: 'lens', url: 'chrome-extension://lens/popup.html' }), stored()],
    ['no answer', 'no answer', 'no answer', [null, null]]);
  check('connect with a key not in the server\'s shape is refused and stores nothing',
    [await ask({ type: 'connect', key: KEY.slice(0, -1) }, dash), stored()], [{ ok: false, reason: 'bad_key' }, [null, null]]);
  check('connect with a secret key stores it as the popup\'s Save does, Render grid pictures on, and answers its prefix',
    [await ask({ type: 'connect', key: KEY }, dash), stored()], [{ ok: true, holds: 'cs2sk_01234567' }, [KEY, true]]);
}

async function popupStopped() {
  console.log('\n17. the popup\'s line for a stopped queue (1.0.5)');
  const els = {};
  globalThis.document = {
    getElementById: (id) => (els[id] ??= { style: {}, textContent: '', className: '', value: '', addEventListener() {} }),
    querySelectorAll: () => [],
  };
  let changed = null;
  // session.set stays: a background.js from an earlier section still fires its 250 ms stats timer through this chrome stub.
  globalThis.chrome = {
    runtime: { getManifest: () => ({ host_permissions: [] }), sendMessage: async () => undefined },
    storage: { onChanged: { addListener: (f) => { changed = f; } }, local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} } },
    tabs: { query: async () => [] },
  };
  await import(`${pathToFileURL(path.join(REPO, 'extension', 'popup.js')).href}?stopped`);
  await new Promise((resolve) => setImmediate(resolve));
  const line = (error) => {
    changed({ lensStats: { newValue: { state: 'stopped', error, key: { source: 'popup', masked: 'cs2sk_…', kind: 'secret' } } } }, 'session');
    return els.state.textContent;
  };
  const popup = fs.readFileSync(path.join(REPO, 'extension', 'popup.html'), 'utf8');
  ok('the button the line names is the popup\'s own', /<button id="resume"[^>]*>Retry now<\/button>/.test(popup));
  check('plan_required: no plan or the trial ended, where to subscribe, and the button',
    line({ status: 402, code: 'plan_required' }), 'Stopped: this key has no plan, or its Lens trial has ended. Subscribe to Lens at inspekt.gg/dashboard#plan, then press Retry now.');
  check('  and the Retry now button is shown', [els.resume.hidden, els.state.className], [false, 'state bad']);
  check('another refusal keeps the generic line', line({ status: 403, code: 'key_disabled' }),
    'Stopped: the server refused the key (403 key_disabled). Fix the key or the plan, then retry.');
  check('  a refusal with no code too', line({ status: 402 }), 'Stopped: the server refused the key (402). Fix the key or the plan, then retry.');
  check('  and key_unknown keeps its own line', line({ status: 401, code: 'key_unknown' }),
    'Stopped: this key was replaced or revoked. Press Connect to inspekt.gg to get the current one.');
  delete globalThis.chrome;
  delete globalThis.document;
}

async function freePass() {
  console.log('\n18. the free pass: no key, a refused key, renewal');
  const ROWS = require('./skins-fixture.json');
  const SECRET = 'cs2sk_' + '0'.repeat(48);
  const MIN = 60 * 1000;
  const t0 = Date.UTC(2026, 11, 10, 12);
  let now = t0;
  const realNow = Date.now;
  const realWarn = console.warn;
  Date.now = () => now;
  const warned = [];
  console.warn = (...a) => { warned.push(a.map(String).join(' ')); };
  const posts = [];
  let minted = 0;
  let script = null;
  const JSON_HEAD = { 'content-type': 'application/json' };
  globalThis.caches = { open: async () => ({ match: async () => undefined, put: async () => {}, keys: async () => [], delete: async () => true }), delete: async () => true };
  globalThis.fetch = async (url, init) => {
    if (String(url) === 'https://inspekt.gg/assets/skins.json') return new Response(JSON.stringify(ROWS), { status: 200 });
    if (String(url) !== 'https://inspekt.gg/api/token') return new Response('', { status: 404 });
    const post = {
      method: init.method, keyed: 'x-cs2-key' in init.headers, key: init.headers['x-cs2-key'], ttl: JSON.parse(init.body).ttl,
      credentials: init.credentials, referrerPolicy: init.referrerPolicy,
    };
    posts.push(post);
    const scripted = script?.(post);
    if (scripted instanceof Error) throw scripted;
    if (scripted) return scripted;
    minted++;
    const token = (post.keyed ? 'cs2tk_' : 'cs2xf_') + String(minted).padStart(50, 'A');
    return new Response(JSON.stringify({ ok: true, token, expiresIn: post.ttl, expiresAt: new Date(now + post.ttl * 1000).toISOString(), ...(post.keyed ? {} : { free: true }) }), { status: 200, headers: JSON_HEAD });
  };
  const refusal = (status, code, headers = {}) => new Response(JSON.stringify({ error: `refused: ${code}`, code }), { status, headers: { ...JSON_HEAD, ...headers } });
  const session = {};
  let seq = 0;
  async function rig(renderKey) {
    const listen = () => ({ addListener() {} });
    let onConnect = null;
    const local = renderKey ? { renderKey } : {};
    globalThis.chrome = {
      runtime: { id: 'lens', getURL: (p) => `chrome-extension://lens/${p}`, getPlatformInfo: async () => ({}), onConnect: { addListener: (f) => { onConnect = f; } }, onMessage: listen() },
      storage: {
        onChanged: listen(),
        local: { get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in local).map((k) => [k, local[k]])), set: async (o) => { Object.assign(local, o); } },
        session: { get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in session).map((k) => [k, session[k]])), set: async (o) => { Object.assign(session, JSON.parse(JSON.stringify(o))); } },
      },
    };
    await import(`${pathToFileURL(path.join(REPO, 'extension', 'background.js')).href}?free${++seq}`);
    const posted = [];
    let onMsg = null;
    onConnect({
      name: 'inspekt-lens', sender: { id: 'lens', tab: { id: 1 }, origin: 'https://csfloat.com', url: 'https://csfloat.com/search' },
      onMessage: { addListener: (f) => { onMsg = f; } }, onDisconnect: listen(), postMessage: (m) => posted.push(m), disconnect() {},
    });
    let req = 0;
    const ask = async (extra = {}) => {
      const r = ++req;
      onMsg({ type: 'embed', req: r, item: { listingId: 'x1', defIndex: 7, paintIndex: 282, float: 0.2 }, view: 'front', ...extra });
      for (let i = 0; i < 100 && !posted.some((m) => m.type === 'embed' && m.req === r); i++) await new Promise((x) => setTimeout(x, 5));
      return posted.find((m) => m.type === 'embed' && m.req === r) ?? null;
    };
    ask.posted = posted;
    ask.hello = async () => { onMsg({ type: 'hello' }); await flush(); return posted.filter((m) => m.type === 'embed-ready'); };
    return ask;
  }
  const keyOf = (a) => (a?.url ? new URL(a.url).searchParams.get('key') : null);
  const WIN = { mode: 'window' };
  const reset = () => { now = t0; posts.length = 0; minted = 0; script = null; for (const k of Object.keys(session)) delete session[k]; warned.length = 0; };
  const allMessages = [];
  try {
    reset();
    let ask = await rig(null);
    check('a worker with no key answers hello with embed-ready true: it can serve a window', (await ask.hello()).map((m) => m.ready), [true]);
    const first = await ask(WIN);
    allMessages.push(...ask.posted);
    check('no key, a window: one mint with no x-cs2-key, 600 s, no cookies, no referrer',
      posts.map((p) => [p.method, p.keyed, p.ttl, p.credentials, p.referrerPolicy]), [['POST', false, 600, 'omit', 'no-referrer']]);
    check('  the frame URL is /embed with the pass as its key, marked free', [new URL(first.url).pathname, keyOf(first), first.free, first.error ?? null],
      ['/embed', 'cs2xf_' + '1'.padStart(50, 'A'), true, null]);
    check('  and it names the page\'s origin and the item, as a keyed window does',
      [new URL(first.url).searchParams.get('origin'), new URL(first.url).searchParams.get('s') !== null], ['https://csfloat.com', true]);
    now = t0 + 7 * MIN;
    check('a window 7 minutes later (3 left) reuses the pass', [keyOf(await ask(WIN)), posts.length], [keyOf(first), 1]);
    now = t0 + 8.5 * MIN;
    const renewed = await ask(WIN);
    check('a window 8.5 minutes later (1.5 left) gets the next pass', [keyOf(renewed) !== keyOf(first), keyOf(renewed), posts.length], [true, 'cs2xf_' + '2'.padStart(50, 'A'), 2]);
    check('  the pass is kept in storage.session for a worker that sleeps', session.lensFree?.token, keyOf(renewed));
    now = t0 + 14 * MIN;
    const again = await rig(null);
    check('a worker started 5.5 minutes after that mint reuses the kept pass', [keyOf(await again(WIN)), posts.length], [keyOf(renewed), 2]);
    check('a window with mode "free" is the same pass', [keyOf(await again({ mode: 'free' })), (await again({ mode: 'free' })).free, posts.length], [keyOf(renewed), true, 2]);
    const fresh = await again({ mode: 'free', fresh: true });
    check('a window whose pass the frame would not take asks fresh: another is minted and kept', [keyOf(fresh) !== keyOf(renewed), posts.length, session.lensFree?.token], [true, 3, keyOf(fresh)]);
    const viewer = await again({});
    check('the compare view\'s viewers (no mode) get no pass with no key: no_key, and nothing is minted', [viewer.error?.code, viewer.url ?? null, posts.length], ['no_key', null, 3]);

    for (const [name, answer, want] of [
      ['403 free_unavailable (the free tier is switched off)', () => refusal(403, 'free_unavailable'), { code: 'free_unavailable', status: 403, message: 'refused: free_unavailable' }],
      ['429 rate_limited with Retry-After 7', () => refusal(429, 'rate_limited', { 'retry-after': '7' }), { code: 'rate_limited', status: 429, message: 'refused: rate_limited', retryAfter: 7 }],
      ['429 with no Retry-After', () => refusal(429, 'rate_limited'), { code: 'rate_limited', status: 429, message: 'refused: rate_limited' }],
      ['a network error', () => new Error('offline'), { code: 'network' }],
      ['a 200 that carries a token and not a pass', () => new Response(JSON.stringify({ token: 'cs2tk_' + 'B'.repeat(50), expiresAt: new Date(now + 600000).toISOString() }), { status: 200 }), { code: 'token_failed', status: 200, message: '' }],
    ]) {
      reset();
      ask = await rig(null);
      script = answer;
      const got = await ask(WIN);
      check(`no key, ${name}: the window is told why, with nothing to open`, [got.error, got.url ?? null, session.lensFree ?? null], [want, null, null]);
      script = null;
      check('  and the next window asks again', [keyOf(await ask(WIN))?.startsWith('cs2xf_'), posts.length], [true, 2]);
    }

    reset();
    ask = await rig(SECRET);
    const own = await ask(WIN);
    allMessages.push(...ask.posted);
    check('a key that works: one mint with the key, and the window carries that token, not free',
      [posts.map((p) => [p.keyed, p.key === SECRET]), keyOf(own), own.free], [[[true, true]], 'cs2tk_' + '1'.padStart(50, 'A'), false]);
    check('  mode "window" and no mode give the same token (the compare view\'s viewers are unchanged)', [keyOf(await ask({})), posts.length], [keyOf(own), 1]);
    const skipped = await ask({ mode: 'free' });
    check('  mode "free" (the frame refused the key) skips the key: a pass is minted with no key', [keyOf(skipped)?.startsWith('cs2xf_'), skipped.free, posts.map((p) => p.keyed)], [true, true, [true, false]]);
    const renewedOwn = await ask({ ...WIN, fresh: true });
    check('  a fresh window token is minted with the key though the kept one has 10 minutes left', [keyOf(renewedOwn) !== keyOf(own), posts.map((p) => p.keyed), renewedOwn.free], [true, [true, false, true], false]);
    now = t0 + 8.5 * MIN;
    check('  and renewal near expiry is the token\'s own, as before: 1.5 minutes left mints the next', [keyOf(await ask(WIN)) !== keyOf(renewedOwn), posts.filter((p) => p.keyed).length], [true, 3]);
    now = t0;

    for (const [status, code] of [[401, 'key_unknown'], [402, 'plan_required'], [403, 'not_in_plan'], [429, 'quota_exceeded']]) {
      reset();
      ask = await rig(SECRET);
      script = (p) => (p.keyed ? refusal(status, code) : null);
      const got = await ask(WIN);
      allMessages.push(...ask.posted);
      check(`the mint answers ${code}: a window falls back to a free pass (the key tried first, then none)`,
        [posts.map((p) => p.keyed), keyOf(got)?.startsWith('cs2xf_'), got.free, got.error ?? null], [[true, false], true, true, null]);
      check('  the compare view\'s viewers (no mode) are not given a pass: they get the refusal', [(await ask({})).error?.code, posts.map((p) => p.keyed)], [code, [true, false, true]]);
      const next = await ask(WIN);
      check('  the next window tries the key again and reuses the kept pass', [keyOf(next)?.startsWith('cs2xf_'), posts.map((p) => p.keyed)], [true, [true, false, true, true]]);
    }
    for (const [status, code, headers] of [[403, 'key_disabled', {}], [403, 'tenant_suspended', {}], [403, 'extension_only', {}], [429, 'rate_limited', { 'retry-after': '3' }]]) {
      reset();
      ask = await rig(SECRET);
      script = (p) => (p.keyed ? refusal(status, code, headers) : null);
      const got = await ask(WIN);
      check(`the mint answers ${code}: shown as it is, no pass`, [got.error?.code, got.error?.retryAfter ?? null, got.url ?? null, posts.map((p) => p.keyed)], [code, headers['retry-after'] ? 3 : null, null, [true]]);
    }
    reset();
    ask = await rig(SECRET);
    script = (p) => (p.keyed ? refusal(401, 'key_unknown') : refusal(403, 'free_unavailable'));
    const both = await ask(WIN);
    check('a refused key whose pass is refused too: the key\'s reason, as before the free tier', [both.error?.code, both.error?.status, both.url ?? null], ['key_unknown', 401, null]);

    ok('the secret key is in no message to a tab, no frame URL and no log, through all of the above',
      !JSON.stringify(allMessages).includes('cs2sk_') && !warned.some((w) => w.includes('cs2sk_')) && !/0{48}/.test(JSON.stringify(allMessages)));
    ok('  the mint logs only its status and code', warned.length > 0 && warned.every((w) => /^inspekt-lens: \/api\/token \d+ [a-z_]*$/.test(w)));
    const bg = fs.readFileSync(path.join(REPO, 'extension', 'background.js'), 'utf8');
    ok('  and a free mint is the one POST /api/token, with the key header only when there is a key',
      (bg.match(/fetch\(TOKEN_URL/g) ?? []).length === 1 && /if \(secret\) headers\['x-cs2-key'\] = secret;/.test(bg));
  } finally {
    Date.now = realNow;
    console.warn = realWarn;
    delete globalThis.chrome;
  }
}

async function freePictures() {
  console.log('\n18b. the grid on the free pass (1.4.0)');
  const ROWS = require('./skins-fixture.json');
  const SECRET = 'cs2sk_' + '0'.repeat(48);
  const PASS = (n) => 'cs2xf_' + String(n).padStart(50, 'A');
  const HOUR = 3600 * 1000;
  const JSON_HEAD = { 'content-type': 'application/json' };
  const t0 = Date.UTC(2026, 11, 28, 22);
  let now = t0;
  const realNow = Date.now;
  const realWarn = console.warn;
  Date.now = () => now;
  console.warn = () => {};
  let calls = [];
  let mint = null;
  let still = null;
  let minted = 0;
  const kept = new Map();
  const cacheOf = (name) => ({
    match: async (url) => (name.includes('stills') ? kept.get(String(url.url ?? url))?.clone() : undefined),
    put: async (url, res) => { if (name.includes('stills')) kept.set(String(url), res); },
    keys: async () => [], delete: async (url) => kept.delete(String(url)),
  });
  globalThis.caches = { open: async (name) => cacheOf(name), delete: async () => true };
  globalThis.chrome = { storage: { session: { set: async () => {} } } };
  const refusal = (status, code, headers = {}) => new Response(JSON.stringify({ error: `refused: ${code}`, code }), { status, headers: { ...JSON_HEAD, ...headers } });
  const picture = () => new Response(new Uint8Array([82, 73, 70, 70]), { status: 200, headers: { 'content-type': 'image/webp', 'x-cs2-counted': '1' } });
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url));
    if (u.pathname === '/assets/skins.json') return new Response(JSON.stringify(ROWS), { status: 200 });
    if (u.protocol === 'chrome-extension:') return new Response('', { status: 404 });
    const call = { path: u.pathname, key: init.headers['x-cs2-key'] ?? null, u, init };
    calls.push(call);
    if (u.pathname === '/api/token') {
      const scripted = mint?.(call);
      if (scripted) return scripted;
      minted++;
      return new Response(JSON.stringify({ ok: true, token: PASS(minted), free: true, expiresAt: new Date(now + 600_000).toISOString() }), { status: 200, headers: JSON_HEAD });
    }
    return (await still?.(call)) ?? picture();
  };
  let seq = 0;
  let session = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const seen = () => calls.map((c) => [c.path, c.key]);
  let messages = 0;
  const quiet = async () => {
    const mark = () => `${calls.length} ${messages}`;
    for (let still = 0, last = mark(); still < 50; still++) {
      await flush();
      if (mark() !== last) { last = mark(); still = 0; }
    }
  };

  async function worker(local, { restart = false } = {}) {
    await wait(300);
    calls = [];
    if (!restart) { session = {}; kept.clear(); mint = null; still = null; minted = 0; now = t0; }
    let onConnect = null;
    let onMessage = null;
    let onChanged = null;
    const listen = () => ({ addListener() {} });
    const area = (box) => ({
      get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in box).map((k) => [k, box[k]])),
      set: async (o) => { Object.assign(box, JSON.parse(JSON.stringify(o))); },
    });
    globalThis.chrome = {
      runtime: { id: 'lens', getURL: (p) => `chrome-extension://lens/${p}`, getPlatformInfo: async () => ({}), onConnect: { addListener: (f) => { onConnect = f; } }, onMessage: { addListener: (f) => { onMessage = f; } } },
      storage: { onChanged: { addListener: (f) => { onChanged = f; } }, local: area(local), session: area(session) },
    };
    await import(`${pathToFileURL(path.join(REPO, 'extension', 'background.js')).href}?pictures${++seq}`);
    const posted = [];
    let onMsg = null;
    onConnect({
      name: 'inspekt-lens', sender: { id: 'lens', tab: { id: 1 }, origin: 'https://csfloat.com', url: 'https://csfloat.com/search' },
      onMessage: { addListener: (f) => { onMsg = f; } }, onDisconnect: listen(), postMessage: (m) => { messages++; posted.push(m); }, disconnect() {},
    });
    const itemAt =(n) => ({ listingId: `l${n}`, defIndex: 7, paintIndex: 282, float: 0.2 + n / 100 });
    return {
      posted,
      of: (type) => posted.filter((m) => m.type === type),
      async want(...ns) {
        for (const n of ns) onMsg({ type: 'want', listingId: `l${n}`, item: itemAt(n), box: { w: 256, h: 192, dpr: 1 }, view: 'hero' });
        await quiet();
      },
      async hq(n) { onMsg({ type: 'hq', listingId: `l${n}`, item: itemAt(n) }); await quiet(); },
      async store(next) {
        const changes = Object.fromEntries(Object.keys(next).map((k) => [k, { newValue: next[k] }]));
        for (const [k, v] of Object.entries(next)) if (v === undefined) delete local[k]; else local[k] = v;
        onChanged(changes, 'local');
        await quiet();
      },
      state: () => new Promise((done) => onMessage({ type: 'status' }, { id: 'lens', url: 'chrome-extension://lens/popup.html' }, (r) => done(r.stats.state))),
    };
  }

  try {
    let w = await worker({});
    await w.want(1);
    await w.hq(1);
    check('no key and the switch off: no pass is asked for and no picture', [seen(), await w.state()], [[], 'off']);
    check('  HQ says it needs a key', w.of('failed').map((m) => m.reason.code), ['no_key']);

    w = await worker({ renderGrid: true });
    await w.want(1);
    check('a switch left on from a key that is gone asks for no pass and no picture', [seen(), await w.state()], [[], 'off']);
    check('  and the card is told no_key', w.of('failed').map((m) => [m.listingIds, m.reason.code]), [[['l1'], 'no_key']]);

    await w.store({ freePictures: true });
    check('turned on in the popup, every tab hears it so its cards ask again', w.of('embed-ready').length, 1);
    await w.want(1, 2);
    const stills = calls.filter((c) => c.path === '/api/still');
    check('no key and the switch on: one pass, minted with no key, and both pictures asked for with it in x-cs2-key',
      [calls.filter((c) => c.path === '/api/token').map((c) => c.key), stills.map((c) => c.key)], [[null], [PASS(1), PASS(1)]]);
    check('  the address carries no key and asks for the grid\'s size and background',
      stills.map(({ u }) => [u.searchParams.has('key'), u.href.includes('cs2xf_'), u.searchParams.get('w'), u.searchParams.get('h'), u.searchParams.get('bg')]),
      [[false, false, '320', '240', 'transparent'], [false, false, '320', '240', 'transparent']]);
    check('  sent with no cookies and no referrer', stills.map(({ init }) => [init.credentials, init.referrerPolicy]), [['omit', 'no-referrer'], ['omit', 'no-referrer']]);
    check('  and both cards get their picture', w.of('image').map((m) => m.listingIds[0]).sort(), ['l1', 'l2']);
    await w.hq(1);
    check('  HQ still says it needs a key and asks for nothing', [w.of('failed').at(-1).reason.code, calls.length], ['no_key', 3]);
    ok('  no message to the tab carries the pass', !JSON.stringify(w.posted).includes('cs2xf_'));

    w = await worker({ renderGrid: true, freePictures: true });
    session.lensFree = { token: PASS(9), expiresAt: now + 9 * 60_000 };
    still = (c) => (c.key === PASS(9) ? refusal(401, 'token_invalid') : null);
    await w.want(1, 2, 3);
    check('a pass the server no longer takes is replaced once for all the cards that had it, and each is asked for again',
      [calls.filter((c) => c.path === '/api/token').length, calls.filter((c) => c.key === PASS(9)).length, calls.filter((c) => c.key === PASS(1)).length, w.of('image').length], [1, 3, 3, 3]);
    still = () => refusal(401, 'token_expired');
    calls = [];
    await w.want(4);
    check('  a second refusal in a row stops the queue: two requests, no more',
      [calls.filter((c) => c.path === '/api/still').length, await w.state()], [2, 'stopped']);

    w = await worker({ renderGrid: true, freePictures: true });
    mint = () => refusal(403, 'free_unavailable');
    await w.want(1);
    check('a refused mint stops the queue with its code and asks for no picture', [seen(), await w.state()], [[['/api/token', null]], 'stopped']);

    const local = { renderGrid: true, freePictures: true };
    w = await worker(local);
    await w.want(1);
    still = () => refusal(429, 'ip_daily_limit', { 'retry-after': '7200' });
    await w.want(2);
    const reason = { status: 429, code: 'ip_daily_limit', until: t0 + 2 * HOUR };
    check('the day\'s pictures used: the card is told, with 00:00 UTC, and the state is day_used', [w.of('failed').map((m) => [m.listingIds, m.reason]), await w.state()], [[[['l2'], reason]], 'day_used']);
    calls = [];
    await w.want(3);
    check('  the next card asks for no picture', [seen(), w.of('failed').at(-1).listingIds], [[], ['l3']]);
    w = await worker(local, { restart: true });
    await w.want(4);
    check('  nor after the worker restarts', [seen(), await w.state(), w.of('failed').at(-1).reason], [[], 'day_used', reason]);
    await w.want(1);
    check('  a picture kept from earlier in the day is still shown', [seen(), w.of('image').map((m) => [m.listingIds[0], m.fromCache])], [[], [['l1', true]]]);
    still = null;
    await w.store({ renderKey: SECRET });
    await w.want(5);
    check('  a saved key ends it: the picture is asked for with the key', [seen(), await w.state()], [[['/api/still', SECRET]], 'running']);

    w = await worker(local, { restart: true });
    await w.store({ renderKey: undefined });
    still = () => refusal(429, 'ip_daily_limit', { 'retry-after': '7200' });
    await w.want(6);
    now = t0 + 2 * HOUR + 1000;
    w = await worker(local, { restart: true });
    still = null;
    await w.want(7);
    check('  and after 00:00 UTC a new worker asks again', [calls.some((c) => c.path === '/api/still' && c.key?.startsWith('cs2xf_')), await w.state()], [true, 'running']);

    w = await worker({ renderGrid: true, freePictures: true, renderKey: SECRET });
    still = () => refusal(401, 'key_unknown');
    await w.want(1, 2);
    const refusedCalls = seen();
    calls = [];
    await w.want(3);
    check('a refused key stops the queue and never turns to the free pass',
      [refusedCalls.every(([p, k]) => p === '/api/still' && k === SECRET), seen(), await w.state()], [true, [], 'stopped']);
    w = await worker({ renderGrid: true, freePictures: true, renderKey: 'cs2pk_' + '0'.repeat(32) });
    await w.want(1);
    check('  nor does a stored publishable key', [seen(), await w.state()], [[], 'bad_key']);

    w = await worker({ renderGrid: true, freePictures: true });
    let answer = null;
    still = (c) => (c.key === SECRET ? null : new Promise((r) => { answer = r; }));
    await w.want(1);
    await w.store({ renderKey: SECRET });
    answer(refusal(429, 'ip_daily_limit', { 'retry-after': '7200' }));
    await quiet();
    check('a key saved while a free picture is out: its refusal is not kept, and the picture is asked for with the key',
      [seen().at(-1), w.of('image').length, await w.state()], [['/api/still', SECRET], 1, 'running']);

    w = await worker({ renderGrid: true, renderKey: SECRET });
    still = () => new Promise(() => {});
    await w.want(1);
    await w.store({ renderKey: undefined });
    check('the key removed while a card waits: the card is told no_key, and no free picture is asked for',
      [w.of('failed').map((m) => [m.listingIds, m.reason.code]), seen(), await w.state()], [[[['l1'], 'no_key']], [['/api/still', SECRET]], 'off']);
  } finally {
    await wait(300);
    Date.now = realNow;
    console.warn = realWarn;
    delete globalThis.chrome;
  }
}

async function popupNoKey() {
  console.log('\n19. the popup with no key');
  const els = {};
  globalThis.document = {
    getElementById: (id) => (els[id] ??= { style: {}, textContent: '', className: '', value: '', hidden: false, on: {}, addEventListener(type, f) { this.on[type] = f; } }),
    querySelectorAll: () => [],
  };
  let local = {};
  const saved = [];
  let changed = null;
  let status = null;
  globalThis.chrome = {
    runtime: { getManifest: () => ({ host_permissions: [] }), sendMessage: async () => status },
    storage: { onChanged: { addListener: (f) => { changed = f; } }, local: { get: async () => ({ ...local }), set: async (o) => { saved.push(o); } }, session: { get: async () => ({}), set: async () => {} } },
    tabs: { query: async () => [] },
  };
  await import(`${pathToFileURL(path.join(REPO, 'extension', 'popup.js')).href}?nokey`);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const popup = fs.readFileSync(path.join(REPO, 'extension', 'popup.html'), 'utf8');
  const withKey = (kind, stats = { state: 'idle' }) => changed({ lensStats: { newValue: { ...stats, key: { source: kind === 'none' ? null : 'popup', masked: kind === 'none' ? '' : 'cs2sk_…', kind } } } }, 'session');
  const opensNote = () => els.opensNote.textContent;
  const FREE = '20 free pictures a day without a key.';
  const USED = 'Today\'s 20 free pictures are used. They restart at 00:00 UTC. Lens has 5,000 a month for $5.';
  const store = async (next) => {
    local = next;
    changed(Object.fromEntries(Object.keys(next).map((k) => [k, { newValue: next[k] }])), 'local');
    await new Promise((resolve) => setImmediate(resolve));
  };
  withKey('none');
  check('no key: the first card says how many pictures a day are free', els.renderNote.textContent, FREE);
  check('  the Render grid pictures switch is off and can be turned on', [els.renderGrid.checked, els.renderGrid.disabled], [false, false]);
  await store({ renderGrid: true });
  check('  it reads off for a grid left on from a key that is gone', els.renderGrid.checked, false);
  els.renderGrid.on.change({ target: { checked: true } });
  check('  turned on, it stores the grid and the choice of free pictures', saved.pop(), { renderGrid: true, freePictures: true });
  await store({ renderGrid: true, freePictures: true });
  check('  and reads on', els.renderGrid.checked, true);
  els.renderGrid.on.change({ target: { checked: false } });
  check('  turned off, it clears both', saved.pop(), { renderGrid: false, freePictures: false });
  withKey('none', { state: 'day_used', error: null });
  check('  the day used: the note says so, when they start again and what Lens has', els.renderNote.textContent, USED);
  check('  with the line under the numbers and no Retry now', [els.state.textContent, els.resume.hidden], ['Paused until 00:00 UTC.', true]);
  ok('  in two lines at 260 px', USED.length <= 95);
  withKey('none', { state: 'stopped', error: { status: 403, code: 'free_unavailable' } });
  check('  switched off on the server: the line says so', els.state.textContent, 'The free pictures are switched off for now.');
  withKey('none', { state: 'stopped', error: { status: 402, code: 'not_in_plan' } });
  check('  any other refusal names inspekt.gg and Retry now, and no key', [els.state.textContent, els.resume.hidden],
    ['Stopped: inspekt.gg refused the free pictures (402 not_in_plan). Press Retry now.', false]);
  await store({});
  withKey('none');
  check('  the 3D note names the viewer and ctrl-click and nothing about a key', opensNote(), 'The 3D viewer over the listing. Ctrl-click opens a tab.');
  ok('  neither note says "needs" or "until", and the 3D one has no "key"', !/needs|until/i.test(`${els.renderNote.textContent} ${opensNote()}`) && !/key/i.test(opensNote()));
  check('  Connect to inspekt.gg is shown, with the dashboard link and the plan line hidden',
    [els.connectRow.hidden, els.dashLink.hidden, els.keyPlans.hidden], [false, true, true]);
  ok('  and its button reads Connect to inspekt.gg', /<button id="connect"[^>]*>Connect to inspekt\.gg<\/button>/.test(popup));
  ok('  the View in 3D links row says "A 3D button on each item." and nothing of a key',
    /<b>View in 3D links<\/b>\s*<small>A 3D button on each item\.<\/small>/.test(popup));
  check('  the HQ, Compare and field cards stay hidden, as the 600 px popup needs', [els.extrasRow.hidden, els.fieldsCard.hidden, els.positionRow.hidden], [true, true, true]);
  ok('  the two no-key notes stay inside the lines the 572 px was measured with (2 at 260 px, 1 at 302 px)',
    els.renderNote.textContent.length <= 95 && opensNote().length <= 56);
  withKey('secret');
  check('a secret key: the keyed notes, unchanged', [els.renderNote.textContent, opensNote()],
    ["Queues renders on the inspekt.gg farm. Every render spends the key's monthly quota.",
      'The 3D viewer over the listing: one embed view per item a day on the key. Ctrl-click opens a tab.']);
  check('  and Connect is hidden for it', [els.connectRow.hidden, els.dashLink.hidden], [true, false]);
  els.renderGrid.on.change({ target: { checked: true } });
  check('  its switch stores the grid alone', saved.pop(), { renderGrid: true });
  local = { view3dOpens: 'tab' };
  await changed({ view3dOpens: { newValue: 'tab' } }, 'local');
  await new Promise((resolve) => setImmediate(resolve));
  withKey('none');
  check('"Opens: new tab" says the studio, as before', opensNote(), 'The inspekt.gg studio, in a new tab.');
  delete globalThis.chrome;
  delete globalThis.document;
}

main()
  .then(settings)
  .then(token)
  .then(connectWorker)
  .then(popupStopped)
  .then(freePass)
  .then(freePictures)
  .then(popupNoKey)
  .catch((err) => { score.fail++; console.log(`  FAIL  ${err.stack}`); })
  .finally(() => process.exit(report() ? 1 : 0));
