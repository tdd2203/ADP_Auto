// A copy of a slow answer, served at once, and renewed in the background (owner 2026-12-04, «khi ấn vào cài đặt thời gian
// load rất lâu»: the proxy list is built from AdsPower list commands, 1 request a second, and took 4.7 s on every open).
//   serve()       the copy when there is one (with `stale` when it is old or a write came after it, and ONE rebuild
//                 started in the background); the first time, the answer itself.
//   fresh()       an answer built after the last invalidate(): what a write waits for before it says what it did.
//   invalidate()  a write happened: the copy is stale from now on. A rebuild already running when it is called does not
//                 count as fresh (it may have read before the write): it is waited for, then another one runs.
//   warm()        build once at start, so the first open after a restart is not slow; a failure is not an error.
// Never two builds at once: the rate limit of the AdsPower list commands is not loosened.
export function createSwr(build, { staleMs = 15_000, now = Date.now } = {}) {
  let epoch = 0;
  let copy = null; // { value, at, epoch }
  let flight = null; // the build running now
  let builds = 0;

  function start() {
    const mine = epoch;
    builds += 1;
    const p = Promise.resolve().then(build).then((value) => {
      if (!copy || copy.epoch <= mine) copy = { value, at: now(), epoch: mine };
      return value;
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
    if (stale && !flight) start().catch(() => {}); // the page asks again; an error here is for the next fresh()
    return { value: copy.value, stale, age };
  }

  return {
    serve,
    fresh,
    invalidate() { epoch += 1; },
    warm() { return fresh().then(() => true, () => false); },
    get builds() { return builds; },
    get running() { return flight !== null; },
    get has() { return copy !== null; },
  };
}
