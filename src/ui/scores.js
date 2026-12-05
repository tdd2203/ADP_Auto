// Scores of profiles checked by the dashboard (src/browser/adspower/profile-score.js), kept in state.scores:
// one record per gate run, oldest first, also for profiles that failed and were deleted (that is what the
// quality screen learns from). Records hold the public part of a score only: group states and scrubbed
// details, never noise seeds or identity values.
import { scoreProfile, summarizeScores } from '../browser/adspower/profile-score.js';

export const MAX_SCORES = 500;

/**
 * Score a gate verdict ({checks, identity?}). Never throws: a score is extra information, and a check code the
 * table does not know must not turn a measured gate into a failed one.
 * @returns {{score:object|null, error:string|null}} no checks (nothing was measured) -> neither a score nor an error
 */
export function scoreOfVerdict(verdict) {
  if (!verdict?.checks?.length) return { score: null, error: null };
  try {
    const s = scoreProfile(verdict);
    if (s.score == null) return { score: null, error: null };
    return { score: { score: s.score, required: s.required, advanced: s.advanced, groups: s.groups }, error: null };
  } catch (err) {
    return { score: null, error: err.message };
  }
}

/**
 * @param {object} entry {profileId, no, name, source: 'new'|'rebuilt', verdict: 'pass'|'fail', deleted?}
 */
export function recordScore(state, entry, score, now = Date.now()) {
  if (!score) return null;
  state.scores ??= [];
  const record = {
    profileId: String(entry.profileId), no: String(entry.no ?? ''), name: String(entry.name ?? ''),
    source: entry.source === 'rebuilt' ? 'rebuilt' : 'new', verdict: entry.verdict === 'pass' ? 'pass' : 'fail',
    deleted: Boolean(entry.deleted), at: now, ...score,
  };
  state.scores.push(record);
  if (state.scores.length > MAX_SCORES) state.scores.splice(0, state.scores.length - MAX_SCORES);
  return record;
}

/** profile id -> its newest score record. */
export function latestScores(state) {
  return new Map((state.scores ?? []).map((r) => [r.profileId, r]));
}

/** Mark a profile's records: it is gone from AdsPower. Its history stays. */
export function markScoreDeleted(state, profileId) {
  for (const r of state.scores ?? []) if (r.profileId === String(profileId)) r.deleted = true;
}

/**
 * What the quality screen shows: the newest score of every profile checked, which groups lose the most points
 * across them, and every run in order.
 * @param {(profileId:string)=>boolean} exists the profile is still listed by AdsPower
 */
export function qualityView(state, exists = () => true) {
  const profiles = [...latestScores(state).values()]
    .map((r) => ({ ...r, exists: !r.deleted && exists(r.profileId) }))
    .sort((a, b) => b.at - a.at);
  return {
    summary: summarizeScores(profiles),
    profiles,
    history: (state.scores ?? []).map((r) => ({ profileId: r.profileId, no: r.no, name: r.name, at: r.at, score: r.score, verdict: r.verdict, source: r.source })),
  };
}
