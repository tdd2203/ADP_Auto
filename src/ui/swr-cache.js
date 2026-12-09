// A copy of a slow answer, served at once, and renewed in the background (owner 2026-12-04, «khi ấn vào cài đặt thời gian
// load rất lâu»: the proxy list is built from AdsPower list commands, 1 request a second, and took 4.7 s on every open).
//   serve()       the copy when there is one (with `stale` when it is old or a write came after it, and ONE rebuild
//                 started in the background); the first time, the answer itself.
//   fresh()       an answer built after the last invalidate(): what a write waits for before it says what it did.
//   invalidate()  a write happened: the copy is stale from now on. A rebuild already running when it is called does not
//                 count as fresh (it may have read before the write): it is waited for, then another one runs.
//   warm()        build once at start, so the first open after a restart is not slow; a failure is not an error.
//   peek()        like serve() but NEVER waits: null while there is no copy (a build is started in the background, at
//                 most one, and not again before `retryMs` after a failure), else the copy with `stale` and `age`.
//                 `error` / `errorAt`: the last build failed (AdsPower closed) and no build has succeeded since; kept beside a
//                 copy too (the copy stays, flagged), cleared by the next success. retryNow() lets the next peek build at once.
// Never two builds at once: the rate limit of the AdsPower list commands is not loosened.
// A rebuild nobody waits for (serve, peek) never goes ahead of what the person is waiting for, even when their own
// action is what asked (limiter.js).
//   seed          { value, at }: a copy read from the local database at start (stale by its age from the first ask).
//   onBuilt(v,at) / onFailed(err)  hooks of the persistence layer (local-db.js); a throw in them never fails a build.
import { unhurried } from '../browser/adspower/limiter.js';

export function createSwr(build, { staleMs = 15_000, retryMs = 0, now = Date.now, seed = null, onBuilt = null, onFailed = null } = {}) {
  let epoch = 0;
  let copy = seed && 'value' in seed ? { value: seed.value, at: seed.at, epoch: 0 } : null; // { value, at, epoch }
  let flight = null; // the build running now
  let builds = 0;
  let failAt = -Infinity;
  let failure = null;
  let failureAt = null;

  function start() {
    const mine = epoch;
    builds += 1;
    const p = Promise.resolve().then(build).then((value) => {
      if (!copy || copy.epoch <= mine) copy = { value, at: now(), epoch: mine };
      failure = null;
      failureAt = null;
      try { onBuilt?.(value, copy?.at ?? now()); } catch { /* the copy is on screen anyway */ }
      return value;
    }, (err) => {
      failAt = now();
      failure = err;
      failureAt = failAt;
      try { onFailed?.(err); } catch { /* nothing to add */ }
      throw err;
    }).finally(() => {
      if (flight === p) flight = null;
    });
    flight = p;
    return p;
  }

  async function fresh() {
    for (let i = 0; i < 5; i++) {
      const value = await (flight ?? start());
      if (copy && copy.epoch === epoch) return value;
    }
    return copy?.value;
  }

  async function serve() {
    if (!copy) return { value: await fresh(), stale: false, age: 0 };
    const age = Math.max(0, now() - copy.at);
    const stale = copy.epoch !== epoch || age > staleMs;
    if (stale && !flight) unhurried(start).catch(() => {}); // the page asks again; an error here is for the next fresh()
    return { value: copy.value, stale, age };
  }

  const mayStart = () => !flight && now() - failAt >= retryMs;

  function peek() {
    if (!copy) {
      if (mayStart()) unhurried(start).catch(() => {});
      return null;
    }
    const age = Math.max(0, now() - copy.at);
    const stale = copy.epoch !== epoch || age > staleMs;
    if (stale && mayStart()) unhurried(start).catch(() => {});
    return { value: copy.value, stale, age };
  }

  return {
    serve,
    peek,
    fresh,
    invalidate() { epoch += 1; },
    warm() { return fresh().then(() => true, () => false); },
    get builds() { return builds; },
    get running() { return flight !== null; },
    get has() { return copy !== null; },
    get error() { return failure; },
    get errorAt() { return failureAt; },
    retryNow() { failAt = -Infinity; },
  };
}
