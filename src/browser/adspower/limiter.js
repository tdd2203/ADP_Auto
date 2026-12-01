// One queue for every Local API call made through this process.
// Calls run one at a time. Before each call we wait so that:
//   - consecutive calls start at least `minGapMs` apart (5 req/s for <200 profiles), and
//   - "slow" endpoints (fixed 1 req/s in AdsPower docs) start at least `slowGapMs` apart.
// Note: the limit is per Node process. Two processes calling AdsPower at once each
// have their own queue, so keep heavy listing in one place.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createLimiter({ minGapMs, slowGapMs }) {
  let chain = Promise.resolve();
  let lastAny = 0;
  let lastSlow = 0;

  return function schedule(isSlow, task) {
    const run = chain.then(async () => {
      const now = Date.now();
      let wait = lastAny + minGapMs - now;
      if (isSlow) wait = Math.max(wait, lastSlow + slowGapMs - now);
      if (wait > 0) await sleep(wait);
      lastAny = Date.now();
      if (isSlow) lastSlow = lastAny;
      return task();
    });
    chain = run.catch(() => {});
    return run;
  };
}
