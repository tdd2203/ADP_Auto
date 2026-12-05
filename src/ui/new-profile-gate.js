// The verify gate for profiles created from the dashboard: the same measurement and the same rules as the
// batch driver (measureProfile + judge), run before the profile is offered for use.
//
// What the dashboard remembers, per profile, in state.gate[profile id]:
//   { status: 'pending' | 'pass' | 'fail', email, at, passed, total, fails, reported, identity }
//   pending - written right after the create. A server stopped in the middle leaves it, so a profile nobody
//             checked can never pass for a good one.
//   fail    - kept because it could not be deleted. Its reasons stay readable until it is gone.
// A profile whose record is not 'pass' is refused by every action that would use it (gateProblem), and so is one
// with no record whose AdsPower remark still carries the mark (gate-mark.js: a create cut off before the record was
// written). Profiles with neither (made before this, made by hand, restored, rebuilt) are not affected.
// identity holds noise seeds: it stays in data/ui/state.json and is never sent to the page (publicGate).
import { presetsForOs } from '../browser/adspower/index.js';
import { measureProfile, judge } from '../browser/adspower/batch-create.js';
import { newSeen, addSeen } from '../browser/adspower/fingerprint-verify.js';
import { markedUnchecked } from '../browser/adspower/gate-mark.js';
import { startProbeServer } from '../browser/adspower/probe-server.js';
import { scoreOfVerdict } from './scores.js';

// A dedup failure names the seed it collided on. Seeds identify a fingerprint: they never reach the page, the log
// or the remark.
const withoutSeeds = (list) => list.map((d) => d.replace(/^(duplicate\w+)\(.*\)$/, '$1'));

/** Identities of the profiles that passed here and still exist: a new one must not be the same device. */
export function seenIdentities(gate = {}, exists = () => true) {
  const seen = newSeen();
  for (const [id, r] of Object.entries(gate)) if (r.status === 'pass' && r.identity && exists(id)) addSeen(seen, r.identity);
  return seen;
}

/**
 * Open the just-created profile hidden on a page served from this computer, run the full gate, close it.
 * Never throws: a profile that could not be measured has not passed.
 * @param {object} created createProfile's result
 * @param {{seen?:object, measure?:Function}} [options] measure: replaced in unit tests only
 * @returns {Promise<{ok:boolean, passed:number, total:number, fails:string[], reported:string[], identity:object|null,
 *   score?:object, scoreError?:string}>} score: public part of scoreProfile (absent when nothing was measured)
 */
export async function runNewProfileGate(ads, created, { seen, measure = measureProfile } = {}) {
  const failed = (why) => ({ ok: false, passed: 0, total: 0, fails: [why], reported: [], identity: null });
  let server = null;
  try {
    const os = created.host_os;
    const preset = presetsForOs(os).find((p) => p.key === created.hardware_preset);
    if (!preset) return failed(`không biết cấu hình máy ${created.hardware_preset}`);
    server = await startProbeServer();
    const measured = await measure(ads, created.profile_id, { url: server.url, os, headless: true, launchArgs: created.launch_args });
    const verdict = judge({ os, measured, created, preset, allowedVersions: ads.newProfileVersions(), seen, headless: true, noise: true });
    const enforced = verdict.checks.filter((c) => c.enforced);
    const { score, error } = scoreOfVerdict(verdict);
    return {
      ...(score ? { score } : {}),
      ...(error ? { scoreError: error } : {}),
      ok: verdict.ok,
      passed: enforced.filter((c) => c.ok).length,
      total: enforced.length,
      fails: withoutSeeds(verdict.fails),
      reported: verdict.checks.filter((c) => !c.enforced && !c.ok).map((c) => c.detail),
      identity: verdict.identity,
    };
  } catch (err) {
    return failed(`không đo được: ${err.message}`);
  } finally {
    await server?.close().catch(() => {});
  }
}

/**
 * Delete a profile that failed the gate, only if rule 1 allows it: created empty by this process, nothing
 * written, opened only by the gate (deleteFreshProfiles checks all of it and refuses otherwise).
 * @returns {Promise<string|null>} null when it is gone, else why it was kept
 */
export async function deleteFailed(ads, profileId) {
  try {
    await ads.closeAndConfirm(profileId);
    await ads.deleteFreshProfiles([profileId]);
    return null;
  } catch (err) {
    return err.message;
  }
}

/** Why this profile must not be used, or null. profile: monitor's, for its remark. */
export function gateProblem(gate, profileId, profile = null) {
  const r = gate?.[profileId];
  if (r?.status === 'pass') return null;
  if (!r) return markedUnchecked(profile) ? 'profile chưa kiểm tra sau khi tạo (ghi chú trong AdsPower)' : null;
  return r.status === 'pending' ? 'kiểm tra sau khi tạo chưa chạy xong' : `không đạt kiểm tra: ${r.fails.join('; ')}`;
}

/** The part of a record the page may see. The score is sent apart (monitor.js, state.scores). */
export function publicGate(r, profile = null) {
  if (!r && markedUnchecked(profile)) return { status: 'pending', at: null, passed: 0, total: 0, fails: [], reported: [] };
  return r ? { status: r.status, at: r.at, passed: r.passed, total: r.total, fails: r.fails ?? [], reported: r.reported ?? [] } : null;
}
