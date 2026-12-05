// "Mở lần cuối" is about the person: AdsPower's last_open_time also moves when this tool opens a profile itself (the
// check after a create, the first save, an export or a comparison that measures, a retire). For a profile made by
// this dashboard that the person has not opened yet, those opens are remembered here and the page says "Chưa mở".
//
// Facts used: state.gate[id].at (ms; written right after the check's hidden open closed, so also true of profiles made
// before this file existed) and state.opens[id] = { made?, until?, from? }:
//   made  - made by this dashboard with no gate record of its own (a rebuild from saved data)
//   until - ms; the newest last_open_time known to come from the tool while the person had not opened the profile
//   from  - set while such a tool open is running
// last_open_time is in whole seconds and a close leaves it (measured 2026-12-03, src/browser/adspower/proxy-probe.js).

export const CLOCK_SLACK_MS = 5_000;

/**
 * True: made here, and every open AdsPower knows of is the tool's own.
 * @param {number|null} lastOpen AdsPower's last_open_time in seconds
 * @param {boolean} [busy] a job holds the profile right now
 */
export function notOpenedYet(state, profileId, lastOpen, busy = false) {
  const gate = state.gate?.[profileId];
  const own = state.opens?.[profileId];
  if (!gate && !own?.made) return false;
  if (busy && (own?.from || gate?.status === 'pending')) return true; // the tool has it open right now
  if (!lastOpen) return true;
  return lastOpen * 1000 <= Math.max(gate?.at ?? 0, own?.until ?? 0) + CLOCK_SLACK_MS;
}

async function readStamp(ads, profileId) {
  try {
    const p = await ads.getProfile(profileId);
    return p ? { seconds: Number(p.last_open_time) || null } : { gone: true };
  } catch {
    return null;
  }
}

/**
 * Call before the tool opens a profile; await the returned function when it is done (always, also after an error).
 * Does nothing for a profile not made here, or one the person already opened (their time is never hidden), or when
 * AdsPower cannot be asked.
 * @param {{made?:boolean}} [options] made: this process just made the profile (a rebuild)
 * @returns {Promise<() => Promise<void>>}
 */
export async function beginToolOpen({ ads, state, persist }, profileId, { made = false } = {}) {
  const nothing = async () => {};
  if (!made) {
    if (!state.gate?.[profileId] && !state.opens?.[profileId]?.made) return nothing;
    const before = await readStamp(ads, profileId);
    if (!before || before.gone || !notOpenedYet(state, profileId, before.seconds)) return nothing;
  }
  state.opens ??= {};
  const own = (state.opens[profileId] ??= {});
  if (made) own.made = true;
  own.from = Date.now();
  persist();
  return async () => {
    const after = await readStamp(ads, profileId);
    // Unreadable or gone (retired): everything up to now was the tool's.
    const until = after && !after.gone ? (after.seconds ?? 0) * 1000 : Date.now();
    own.until = Math.max(own.until ?? 0, until);
    delete own.from;
    persist();
  };
}

/** Run fn, which opens the profile on the tool's behalf. */
export async function asToolOpen(deps, profileId, fn, options) {
  const done = await beginToolOpen(deps, profileId, options);
  try {
    return await fn();
  } finally {
    await done();
  }
}
