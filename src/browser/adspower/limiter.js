// One queue for every Local API call made through this process.
// Calls run one at a time. Before each call we wait so that:
//   - consecutive calls start at least `minGapMs` apart (5 req/s for <200 profiles), and
//   - "slow" endpoints (fixed 1 req/s in AdsPower docs) start at least `slowGapMs` apart.
// Two lanes (owner 2026-12-07, «Có, làm đi»: a pasted proxy took 35 s behind the dashboard's own reads): a call made
// on behalf of something the person just did (inside urgently()) runs before every waiting background call (the
// monitor's polling, warm-ups). Within a lane, first come first served. The gaps above are the same for both lanes.
// A background call also waits until the urgent lane has been quiet for one slow gap (owner 2026-12-08, a proxy's
// country took too long): the person's calls come one after another, and a background call let in between two of them
// made the second wait another slow gap.
// Note: the limit is per Node process. Two processes calling AdsPower at once each
// have their own queue, so keep heavy listing in one place.
import { AsyncLocalStorage } from 'node:async_hooks';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** How long the work started by one action counts as urgent: a job it started (a create) is covered; a timer it happened to start is not kept ahead forever. */
export const URGENT_FOR_MS = 10 * 60_000;

const lane = new AsyncLocalStorage();

/** Run fn so that the AdsPower calls it makes (and the work it starts) go first for URGENT_FOR_MS. */
export function urgently(fn, { forMs = URGENT_FOR_MS, now = Date.now } = {}) {
  return lane.run({ until: now() + forMs }, fn);
}

/** Run fn in the background lane although an action started it: a renewal nobody waits for. */
export function unhurried(fn) {
  return lane.run(undefined, fn);
}

/** Is the code running now inside urgently(), within its time? */
export function isUrgent(now = Date.now()) {
  const ctx = lane.getStore();
  return Boolean(ctx && now < ctx.until);
}

export function createLimiter({ minGapMs, slowGapMs }) {
  let lastAny = 0;
  let lastSlow = 0;
  let busy = false;
  let lastUrgent = 0; // when the last urgent call ended
  const urgent = [];
  const normal = [];

  async function drain() {
    if (busy) return;
    busy = true;
    try {
      while (urgent.length || normal.length) {
        const hot = urgent.length > 0;
        const quiet = hot ? 0 : lastUrgent + slowGapMs - Date.now();
        if (quiet > 0) {
          await sleep(Math.min(quiet, 50)); // in short steps: an urgent call may arrive meanwhile
          continue;
        }
        const { isSlow, task, resolve, reject } = hot ? urgent.shift() : normal.shift();
        const now = Date.now();
        let wait = lastAny + minGapMs - now;
        if (isSlow) wait = Math.max(wait, lastSlow + slowGapMs - now);
        if (wait > 0) await sleep(wait);
        lastAny = Date.now();
        if (isSlow) lastSlow = lastAny;
        try {
          resolve(await task());
        } catch (err) {
          reject(err);
        }
        if (hot) lastUrgent = Date.now();
      }
    } finally {
      busy = false;
    }
  }

  return function schedule(isSlow, task) {
    return new Promise((resolve, reject) => {
      (isUrgent() ? urgent : normal).push({ isSlow, task, resolve, reject });
      drain();
    });
  };
}
