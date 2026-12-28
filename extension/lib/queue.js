// extension/lib/queue.js: the render queue the background runs, with the
// network, the cache and the clock handed in, so tests/extension/queue-test.js
// drives it with fakes and a hand-turned clock.
//
// ONE JOB PER STILL URL. A job is the URL and the set of subscribers that want
// it (a subscriber is one listing in one tab). Two cards of the same item at
// the same size share a job and one request.
//
// WHAT RUNS FIRST. Only jobs with at least one visible subscriber start, the
// one most recently scrolled into view first, at most `concurrency` (1 to 8)
// at a time. A job whose subscribers have all left the viewport is cancelled
// after `cancelGraceMs`, so a card that flickers out and back while the page
// scrolls keeps its place; one whose subscribers have all left the page is
// cancelled at once. Cancelling a request in flight aborts its fetch. The
// server may finish that render anyway and cache it.
//
// WHAT A RESPONSE DOES (classifyResponse):
//   200 webp          cached (Cache Storage, by the caller) and delivered
//   202 queued        the server's render queue is long and the still keeps
//                     its place there: 202 Accepted with a few bytes of JSON,
//                     Retry-After and x-cs2-queued (render-api.md "The render
//                     queue"). Not cached, not delivered, not a failure: the
//                     card keeps what it shows, the queue carries on, and the
//                     job is asked for again after Retry-After, at least
//                     placeholderRetryMs and at most queuedRetryMaxMs, as many
//                     times as it takes; the session cap bounds it.
//   200 placeholder   not cached, not delivered, not counted toward the
//                     session cap; the whole queue pauses placeholderRetryMs
//                     and the job retries then, up to maxAttempts. render-api.md
//                     "Caching and the placeholder": a placeholder carries
//                     cache-control: no-store and an x-cs2-notes that says it
//                     is one. With wait=1 the server sends one while its
//                     rendering is down, where it sent a 503 until 18 October
//                     (routes/still.js o-outageph), so the card keeps the
//                     marketplace's own picture and the job asks again.
//   429               the whole queue pauses until Retry-After (30 s without one)
//   5xx, network      the whole queue backs off, 5 s doubling to 120 s, or
//                     Retry-After when that is longer; the job retries up to
//                     maxAttempts and then fails
//   429 ip_daily_limit with no key: today's free pictures are used. The queue
//                     asks for no more until Retry-After, which is the next
//                     00:00 UTC, and what waits is given back with that reason
//   401, 402, 403     the queue stops and keeps the status and code for the
//                     popup, until resume(), a new key, or the toggle going
//                     off and on
//   other 4xx         that job fails; nothing else changes
//
// THE SESSION CAP. Every request sent counts, whatever comes back but the
// placeholder, which the server does not count, because the server counts a
// cached still too (render-api.md "Quota"). A cache hit here
// is not a request and does not count. At the cap the queue stops sending and
// says 'capped' until the cap is raised.
//
// ASKED FOR BY A PERSON (extension-tier, the HQ view). want(..., { always: true })
// is a picture somebody pressed a button for: an item's front or back at full
// size. It runs whether or not the grid toggle is on, and turning the grid off
// leaves it running. It is a request like any other: it counts toward the
// session cap, is cached, pauses on a 429 and stops on a 401, 402 or 403. Two
// things differ, because somebody is looking at it: when the queue stops, is
// paused for the month's quota, or reaches the session cap, an always job that
// is not in the cache fails at once with the reason rather than waiting in the
// queue, and blocked() says whether it would.
//
// A 429 for the quota (quota_exceeded) carries a Retry-After at the end of the
// billing period, which can be weeks away. Until 3 October that pause held an
// always job in the queue for all of it, and the HQ view said "Rendering" for
// as long. A 429 for the burst limit, and a 5xx, pause for seconds, and an
// always job waits those out as a grid job does.
//
// A stop or a pause holds the HQ view as well as the grid, so `state` reports
// it with the grid toggle off too, and the popup shows it with its Retry now
// button. The toggle is off by default; until 3 October `state` read 'off'
// first, and a stop stayed out of sight there until the browser restarted.
//
// THE COMPARE LANE (extension-compare). want(..., { lane: 'compare' }) is a
// tile of a comparison: a picture a person asked for, so `always` as above
// (it runs with the grid off, and fails at once with the reason when the queue
// is stopped, paused for the quota or capped), but behind the grid and on its
// own concurrency, so a 48-tile compare never takes a card's turn:
//   - the grid lane (cards and the HQ view) has `concurrency` requests in
//     flight, as before, and the compare lane `compareConcurrency` (2 unless
//     set) beside them;
//   - a compare tile starts only when no grid job is ready and waiting, so the
//     page's cards keep filling while a compare runs;
//   - compare tiles start in the order they were asked for, the compare's own
//     order, and need no card on screen;
//   - a 429 on a compare tile that is not the month's quota (the burst limit,
//     or the server's per-key HQ limit) pauses the compare lane alone; the
//     quota, a stop and a 5xx hold both lanes, as they always held the queue.
// A job wanted by a card and by a tile is a grid job: the higher lane wins.
//
// The queue keeps no pictures. `deliver` hands the payload to the caller,
// which turns it into a data: URL for the content script.

export const QUEUE_DEFAULTS = Object.freeze({
  concurrency: 1,
  compareConcurrency: 2,
  sessionCap: 300,
  cancelGraceMs: 1000,
  placeholderRetryMs: 30_000,
  maxAttempts: 4,
  backoffBaseMs: 5_000,
  backoffMaxMs: 120_000,
  retryAfterDefaultMs: 30_000,
  // A 202 says when the still is expected; the server's own Retry-After goes up
  // to 600 s, and so does this.
  queuedRetryMaxMs: 600_000,
});

// Eight, lib/settings.js CONCURRENCY_MAX: the default is six, the render box's
// still workers (deploy/render/compose.yml), and a user can raise it to eight.
export const clampConcurrency = (n) => Math.min(8, Math.max(1, Number.isInteger(n) ? n : 1));

/** Retry-After, seconds or an HTTP date, as milliseconds from now; null when absent or unreadable. */
export function parseRetryAfter(value, nowMs) {
  if (value == null) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.max(0, t - nowMs) : null;
}

/** Is a 200 the placeholder rather than the render? Headers are lower-cased names. */
export function isPlaceholder(headers) {
  const notes = String(headers?.['x-cs2-notes'] ?? '').toLowerCase();
  const cc = String(headers?.['cache-control'] ?? '').toLowerCase();
  return notes.includes('placeholder') || cc.includes('no-store');
}

/**
 * One response -> what the queue does with it.
 * `res` is { status, headers: { lower-case name: value }, payload, json }:
 * payload is the picture ({ type, bytes }) when the body was an image, json the
 * parsed body otherwise.
 */
export function classifyResponse(res, nowMs) {
  const h = res?.headers ?? {};
  const status = Number(res?.status) || 0;
  const retryAfterMs = parseRetryAfter(h['retry-after'], nowMs);
  const code = typeof res?.json?.code === 'string' ? res.json.code : null;
  if (status === 200) {
    const image = String(h['content-type'] ?? '').toLowerCase().startsWith('image/');
    if (!image || !res.payload) return { kind: 'server', status, code: 'not_an_image', retryAfterMs };
    return isPlaceholder(h) ? { kind: 'placeholder', status } : { kind: 'ok', status };
  }
  if (status === 202) return { kind: 'queued', status, code: 'queued', retryAfterMs };
  if (status === 429) return { kind: 'rate', status, code, retryAfterMs };
  if (status === 401 || status === 402 || status === 403) return { kind: 'auth', status, code };
  if (status >= 500 || status === 0) return { kind: 'server', status, code, retryAfterMs };
  return { kind: 'bad', status, code };
}

const noop = () => {};
const DAY_MS = 24 * 60 * 60 * 1000;
const untilUtcDay = (now) => DAY_MS - (now % DAY_MS);

export class RenderQueue {
  /**
   * deps:
   *   request(url, signal) -> Promise<res>    the network (see classifyResponse)
   *   cacheGet(url) -> Promise<payload|null>
   *   cachePut(url, payload) -> Promise
   *   deliver(url, payload, subIds, { fromCache })
   *   fail(url, reason, subIds)               reason is { status, code }
   *   onChange(snapshot)                    after anything the popup shows changes
   *   onSession(count)                        after each request sent
   *   now(), setTimer(fn, ms), clearTimer(t)  the clock
   *   session                                 requests already sent this browser session
   */
  constructor(deps = {}, options = {}) {
    this.request = deps.request;
    this.cacheGet = deps.cacheGet ?? (async () => null);
    this.cachePut = deps.cachePut ?? (async () => {});
    this.deliverFn = deps.deliver ?? noop;
    this.failFn = deps.fail ?? noop;
    this.onChange = deps.onChange ?? noop;
    this.onSession = deps.onSession ?? noop;
    this.now = deps.now ?? (() => Date.now());
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t));
    this.opt = { ...QUEUE_DEFAULTS, ...options };
    this.opt.concurrency = clampConcurrency(this.opt.concurrency);
    this.opt.compareConcurrency = clampConcurrency(this.opt.compareConcurrency);
    this.comparePausedUntil = 0; // the compare lane's own pause (see the note at the top)
    this.seq = 0; // the order jobs were first asked for, which the compare lane keeps
    this.enabled = false;
    this.keyState = 'none';
    this.jobs = new Map(); // url -> job
    this.subs = new Map(); // subId -> url
    this.rendering = 0;
    this.session = Number.isInteger(deps.session) ? deps.session : 0;
    this.counts = { done: 0, fromCache: 0, failed: 0, cancelled: 0, counted: 0 };
    this.stopped = null; // { status, code } after 401/402/403
    this.pausedUntil = 0;
    this.dayUsedUntil = 0;
    this.lastError = null;
    this.serverFailures = 0;
    this.wake = null;
    this.wakeAt = 0;
  }

  get mayAsk() { return this.keyState === 'ok' || this.keyState === 'none'; }

  get dayUsed() { return this.keyState === 'none' && this.now() < this.dayUsedUntil; }

  // ---- what the popup reads --------------------------------------------------
  get state() {
    // A stop or a pause is reported with the grid off too: see the note at the top.
    if (!this.enabled && (this.keyState === 'none' || (!this.stopped && !(this.now() < this.pausedUntil)))) return 'off';
    if (!this.mayAsk) return 'bad_key';
    if (this.stopped) return 'stopped';
    if (this.dayUsed) return 'day_used';
    if (this.now() < this.pausedUntil) return 'paused';
    if (this.session >= this.opt.sessionCap) return 'capped';
    return 'running';
  }

  snapshot() {
    let queued = 0;
    const compare = { queued: 0, rendering: 0 };
    for (const j of this.jobs.values()) {
      if (j.state !== 'rendering') queued++;
      if (laneOf(j) === 'compare') compare[j.state === 'rendering' ? 'rendering' : 'queued']++;
    }
    return {
      compare,
      compareConcurrency: this.opt.compareConcurrency,
      state: this.state,
      queued,
      rendering: this.rendering,
      done: this.counts.done,
      fromCache: this.counts.fromCache,
      failed: this.counts.failed,
      cancelled: this.counts.cancelled,
      counted: this.counts.counted,
      session: this.session,
      cap: this.opt.sessionCap,
      concurrency: this.opt.concurrency,
      pausedUntil: this.pausedUntil > this.now() ? this.pausedUntil : 0,
      error: this.stopped ?? this.lastError,
    };
  }

  emit() { this.onChange(this.snapshot()); }

  // ---- switches ----------------------------------------------------------------
  setEnabled(on, reason = null) {
    on = !!on;
    if (on === this.enabled) return;
    this.enabled = on;
    if (!on) {
      // The grid's jobs go; a picture a person asked for (always) stays.
      // cancel() forgets each job's subscribers with it.
      for (const job of [...this.jobs.values()]) {
        if (job.always) continue;
        const subIds = [...job.subs.keys()];
        this.cancel(job, false);
        if (reason) this.failFn(job.url, reason, subIds);
      }
    } else {
      // Off and on again is how the owner retries after a refusal.
      this.stopped = null;
      this.lastError = null;
    }
    this.pump();
  }

  /** 'ok' for a secret key, 'none' for no key (the grid asks on the free pass); 'publishable', 'token' or 'invalid' ask for nothing. */
  setKeyState(state) {
    if (state === this.keyState) return;
    this.keyState = state;
    if (state === 'ok') { this.stopped = null; this.lastError = null; this.dayUsedUntil = 0; }
    this.pump();
  }

  setConcurrency(n) { this.opt.concurrency = clampConcurrency(n); this.pump(); }

  /** The compare lane's requests in flight, 1 to 8. */
  setCompareConcurrency(n) { this.opt.compareConcurrency = clampConcurrency(n); this.pump(); }

  setCap(n) {
    if (Number.isInteger(n) && n >= 1) this.opt.sessionCap = n;
    this.pump();
  }

  /** Clear a stop or a pause and carry on. */
  resume() {
    this.stopped = null;
    this.pausedUntil = 0;
    this.comparePausedUntil = 0;
    this.serverFailures = 0;
    this.pump();
  }

  /**
   * Why a picture a person asks for now would not be sent, or null: no key
   * ({ status: 0, code: 'no_key' }), the stop a 401, 402 or 403 left
   * ({ status, code }), the session cap
   * ({ status: 0, code: 'session_cap' }), or a pause for the month's quota
   * ({ status: 429, code: 'quota_exceeded' }), which lasts until the billing
   * period resets. A pause for the burst limit or a 5xx is not here: it ends by
   * itself within seconds.
   */
  blocked() {
    if (this.keyState === 'none') return { status: 0, code: 'no_key' };
    if (this.stopped) return this.stopped;
    if (this.session >= this.opt.sessionCap) return { status: 0, code: 'session_cap' };
    if (this.lastError?.code === 'quota_exceeded' && this.now() < this.pausedUntil) return this.lastError;
    return null;
  }

  // ---- subscribers ---------------------------------------------------------------
  /**
   * Subscriber `subId` wants the still at `url`. Returns false when the queue is
   * off. `always` is a picture a person asked for (the HQ view), which is taken
   * with the grid toggle off as well; see the note at the top. `lane` is 'grid'
   * or 'compare' (a comparison's tile, which is always `always`).
   */
  want(subId, url, visible = true, { always = false, lane = 'grid' } = {}) {
    if (lane !== 'compare') lane = 'grid';
    // A tile has no card to scroll out of view: it is always wanted.
    if (lane === 'compare') { always = true; visible = true; }
    if (!this.enabled && !always) return false;
    const prev = this.subs.get(subId);
    if (prev === url) {
      this.setVisible(subId, visible);
      return true;
    }
    if (prev !== undefined) this.release(subId, false);
    let job = this.jobs.get(url);
    if (!job) {
      job = { url, subs: new Map(), state: 'new', attempts: 0, notBefore: 0, controller: null, lastVisibleAt: 0, cancelTimer: null, always: false, seq: ++this.seq };
      this.jobs.set(url, job);
    }
    if (always) job.always = true;
    this.subs.set(subId, url);
    job.subs.set(subId, { visible: false, lane });
    this.markVisible(job, subId, visible);
    this.pump();
    return true;
  }

  setVisible(subId, visible) {
    const job = this.jobs.get(this.subs.get(subId));
    if (!job || !job.subs.has(subId)) return;
    this.markVisible(job, subId, visible);
    this.pump();
  }

  /** The subscriber has left the page. Its job goes at once when nobody else wants it. */
  release(subId, pump = true) {
    const url = this.subs.get(subId);
    this.subs.delete(subId);
    const job = this.jobs.get(url);
    if (job) {
      job.subs.delete(subId);
      if (job.subs.size === 0) this.cancel(job, false);
    }
    if (pump) this.pump();
  }

  /** Release every subscriber the predicate picks (a tab that closed). */
  releaseWhere(pred) {
    for (const subId of [...this.subs.keys()]) if (pred(subId)) this.release(subId, false);
    this.pump();
  }

  markVisible(job, subId, visible) {
    job.subs.get(subId).visible = !!visible;
    if (visible) {
      job.lastVisibleAt = this.now();
      if (job.cancelTimer) { this.clearTimer(job.cancelTimer); job.cancelTimer = null; }
      return;
    }
    if (hasVisible(job) || job.cancelTimer) return;
    if (this.opt.cancelGraceMs <= 0) { this.cancel(job, false); return; }
    job.cancelTimer = this.setTimer(() => {
      job.cancelTimer = null;
      if (this.jobs.get(job.url) === job && !hasVisible(job)) { this.cancel(job, false); this.pump(); }
    }, this.opt.cancelGraceMs);
  }

  cancel(job, pump = true) {
    if (this.jobs.get(job.url) !== job) return;
    if (job.cancelTimer) { this.clearTimer(job.cancelTimer); job.cancelTimer = null; }
    if (job.state === 'rendering') {
      this.rendering--;
      try { job.controller?.abort(); } catch { /* already done */ }
    }
    job.state = 'cancelled';
    this.counts.cancelled++;
    this.forget(job);
    if (pump) this.pump();
  }

  forget(job) {
    if (this.jobs.get(job.url) === job) this.jobs.delete(job.url);
    if (job.cancelTimer) { this.clearTimer(job.cancelTimer); job.cancelTimer = null; }
    for (const subId of job.subs.keys()) if (this.subs.get(subId) === job.url) this.subs.delete(subId);
  }

  // ---- the loop ----------------------------------------------------------------------
  pump() {
    if (!this.mayAsk) { this.emit(); return; }
    // With the grid toggle off, the only jobs left are pictures a person asked
    // for (setEnabled cancelled the rest and want() takes no other), so the
    // loop below runs for them alone, and with none there is nothing to do.
    if (!this.enabled && ![...this.jobs.values()].some((j) => j.always)) { this.emit(); return; }
    // Cache checks cost nothing and count nothing, so they run while the
    // network is paused, stopped or capped too.
    for (const job of this.jobs.values()) if (job.state === 'new') this.checkCache(job);
    const now = this.now();
    if (!this.stopped && !this.dayUsed && now >= this.pausedUntil) {
      const ready = [...this.jobs.values()].filter((j) => j.state === 'queued' && j.notBefore <= now && hasVisible(j) && !(j.always && this.keyState === 'none'));
      // The grid lane first, most recently seen card first, on its own
      // concurrency; then the compare lane, in its own order, only when no grid
      // job is left waiting (see "THE COMPARE LANE" at the top). With no
      // compare tile this is the loop it always was.
      const grid = ready.filter((j) => laneOf(j) === 'grid').sort((a, b) => b.lastVisibleAt - a.lastVisibleAt);
      this.fill(grid, 'grid', this.opt.concurrency);
      if (!grid.length && now >= this.comparePausedUntil) {
        const tiles = ready.filter((j) => laneOf(j) === 'compare').sort((a, b) => a.seq - b.seq);
        this.fill(tiles, 'compare', this.opt.compareConcurrency);
      }
    }
    this.failWaitingAlways();
    this.giveBackForToday();
    this.scheduleWake();
    this.emit();
  }

  /** Starts jobs from `ready`, first first, until the lane has `limit` in flight or the session cap is reached. */
  fill(ready, lane, limit) {
    let busy = 0;
    for (const j of this.jobs.values()) if (j.state === 'rendering' && laneOf(j) === lane) busy++;
    while (busy < limit && ready.length && this.session < this.opt.sessionCap) {
      this.start(ready.shift());
      busy++;
    }
  }

  // A picture a person is looking at an empty frame for is told why rather than
  // left waiting: a stop (401, 402 or 403), the session cap,
  // or a pause for the month's quota. Only a job the cache check has passed
  // ('queued') fails, so a side already kept is still shown. Grid jobs stay
  // queued for resume() or a raised cap, as they did.
  failWaitingAlways() {
    const reason = this.blocked();
    if (!reason) return;
    for (const job of [...this.jobs.values()]) {
      if (job.always && job.state === 'queued') this.failJob(job, reason);
    }
  }

  giveBackForToday() {
    if (!this.dayUsed) return;
    const reason = { status: 429, code: 'ip_daily_limit', until: this.dayUsedUntil };
    for (const job of [...this.jobs.values()]) if (job.state === 'queued') this.giveBack(job, reason);
  }

  checkCache(job) {
    job.state = 'checking';
    Promise.resolve()
      .then(() => this.cacheGet(job.url))
      .catch(() => null)
      .then((hit) => {
        if (this.jobs.get(job.url) !== job || job.state !== 'checking') return;
        if (hit) {
          this.counts.fromCache++;
          const subIds = [...job.subs.keys()];
          this.forget(job);
          this.deliverFn(job.url, hit, subIds, { fromCache: true });
        } else {
          job.state = 'queued';
        }
        this.pump();
      });
  }

  start(job) {
    job.state = 'rendering';
    this.rendering++;
    this.session++;
    this.onSession(this.session);
    const controller = new AbortController();
    job.controller = controller;
    Promise.resolve()
      .then(() => this.request(job.url, controller.signal))
      .then((res) => this.settle(job, res), (err) => this.settleError(job, err));
  }

  settle(job, res) {
    if (job.state !== 'rendering' || this.jobs.get(job.url) !== job) return;
    this.rendering--;
    job.controller = null;
    if (String(res?.headers?.['x-cs2-counted'] ?? '') === '1') this.counts.counted++;
    const now = this.now();
    const c = classifyResponse(res, now);
    const error = { status: c.status, code: c.code ?? null };
    // The server's own sentence for the two refusals the extension words itself
    // from: a Lens key used outside the extension, and the Lens per-minute limit.
    if ((c.code === 'extension_only' || c.code === 'rate_limited') && typeof res?.json?.error === 'string') {
      error.message = res.json.error.slice(0, 300);
    }
    switch (c.kind) {
      case 'ok': {
        this.serverFailures = 0;
        this.lastError = null;
        this.counts.done++;
        const subIds = [...job.subs.keys()];
        this.forget(job);
        Promise.resolve().then(() => this.cachePut(job.url, res.payload)).catch(noop);
        this.deliverFn(job.url, res.payload, subIds, { fromCache: false });
        break;
      }
      case 'placeholder':
        // Our rendering is down, as the 503 it replaced said (o-outageph): the
        // whole queue pauses as it did for that 503, and the answer, unbilled,
        // is given back to the session cap.
        this.session--;
        this.onSession(this.session);
        this.pausedUntil = Math.max(this.pausedUntil, now + this.opt.placeholderRetryMs);
        this.retryLater(job, now + this.opt.placeholderRetryMs, { status: 200, code: 'placeholder' });
        break;
      case 'queued': {
        // An answer, and a healthy one: no attempt spent, no failure counted.
        this.serverFailures = 0;
        const wait = Math.min(this.opt.queuedRetryMaxMs, Math.max(this.opt.placeholderRetryMs, c.retryAfterMs ?? 0));
        job.state = 'queued';
        job.notBefore = now + wait;
        break;
      }
      case 'rate':
        job.state = 'queued';
        if (c.code === 'ip_daily_limit' && this.keyState === 'none') {
          this.dayUsedUntil = now + (c.retryAfterMs ?? untilUtcDay(now));
          break;
        }
        // A compare tile's 429 that is not the quota pauses the compare lane
        // alone (see "THE COMPARE LANE" at the top).
        if (laneOf(job) === 'compare' && c.code !== 'quota_exceeded') {
          this.comparePausedUntil = Math.max(this.comparePausedUntil, now + (c.retryAfterMs ?? this.opt.retryAfterDefaultMs));
          break;
        }
        this.lastError = error;
        this.pausedUntil = Math.max(this.pausedUntil, now + (c.retryAfterMs ?? this.opt.retryAfterDefaultMs));
        break;
      case 'auth':
        job.state = 'queued';
        this.stopped = error;
        break;
      case 'server': {
        this.serverFailures++;
        const backoff = Math.min(this.opt.backoffMaxMs, this.opt.backoffBaseMs * 2 ** (this.serverFailures - 1));
        this.lastError = error;
        this.pausedUntil = Math.max(this.pausedUntil, now + Math.max(backoff, c.retryAfterMs ?? 0));
        this.retryLater(job, 0, error);
        break;
      }
      default:
        this.failJob(job, error);
    }
    this.pump();
  }

  // A fetch that threw. One cancel() aborted has already left the map and
  // returns at the first line; anything else is a lost request and backs off
  // like a 5xx.
  settleError(job) {
    if (job.state !== 'rendering' || this.jobs.get(job.url) !== job) return;
    this.settle(job, { status: 0, headers: {}, json: { code: 'network' } });
  }

  retryLater(job, notBefore, reason) {
    job.attempts++;
    if (job.attempts >= this.opt.maxAttempts) { this.failJob(job, reason); return; }
    job.state = 'queued';
    job.notBefore = notBefore;
  }

  failJob(job, reason) {
    this.counts.failed++;
    this.giveBack(job, reason);
  }

  giveBack(job, reason) {
    const subIds = [...job.subs.keys()];
    this.forget(job);
    this.failFn(job.url, reason, subIds);
  }

  // One timer, at the earliest moment something becomes startable again: the
  // end of a pause, or a placeholder's retry time.
  scheduleWake() {
    const now = this.now();
    let at = Infinity;
    if (this.pausedUntil > now && !this.stopped) at = this.pausedUntil;
    for (const j of this.jobs.values()) {
      if (j.state === 'queued' && j.notBefore > now && hasVisible(j)) at = Math.min(at, Math.max(j.notBefore, this.pausedUntil));
      // The compare lane's own pause, when a tile waits on it.
      if (j.state === 'queued' && this.comparePausedUntil > now && !this.stopped && laneOf(j) === 'compare') {
        at = Math.min(at, Math.max(this.comparePausedUntil, this.pausedUntil));
      }
    }
    if (at === this.wakeAt) return;
    if (this.wake) { this.clearTimer(this.wake); this.wake = null; }
    this.wakeAt = at;
    if (at === Infinity) return;
    this.wake = this.setTimer(() => { this.wake = null; this.wakeAt = 0; this.pump(); }, Math.max(0, at - now));
  }
}

function hasVisible(job) {
  for (const s of job.subs.values()) if (s.visible) return true;
  return false;
}

// A job is in the compare lane only when every subscriber is a compare tile.
function laneOf(job) {
  if (!job.subs.size) return 'grid';
  for (const s of job.subs.values()) if (s.lane !== 'compare') return 'grid';
  return 'compare';
}
