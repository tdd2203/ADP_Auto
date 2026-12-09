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
import { HOST_TRAITS } from '../platform/index.js';
import { presetsForOs } from '../browser/adspower/index.js';
import { measureProfile, judge, noiseOverrides, noiseFieldsOf, modeOfFields, isMeasuredNoise, noiseFields as fieldsOfMode, NOISE_MODES } from '../browser/adspower/batch-create.js';
import { newSeen, addSeen } from '../browser/adspower/fingerprint-verify.js';
import { markedUnchecked } from '../browser/adspower/gate-mark.js';
import { startProbeServer } from '../browser/adspower/probe-server.js';
import { scoreOfVerdict } from './scores.js';

// A dedup failure names the seed it collided on. Seeds identify a fingerprint: they never reach the page, the log
// or the remark.
const withoutSeeds = (list) => list.map((d) => d.replace(/^(duplicate\w+)\(.*\)$/, '$1'));

// The noise mode of a profile (middle / batch / clean) is read from what was really sent: noiseModeOf(created.fingerprint_config),
// batch-create's own reader (noise-modes.js; this module copies none of its rules). A combination nobody named (null) is no failure: the gate checks each field as sent.
// What a mode sends is noiseOverrides(mode, os); it throws MIDDLE_REFUSED / CLEAN_REFUSED where the host cannot take the mode.

/** fingerprint_config noise fields of a creation in `mode` on `os` (throws where the host refuses the mode). */
export const noiseFingerprint = (mode, os) => ({ ...noiseOverrides(mode, os) });

/** The mode a stored gate record was made in: its own `noiseMode`; a record from before (v24: clean:true, older: none) = clean / batch. */
export const recordMode = (r) => (NOISE_MODES.includes(r?.noiseMode) ? r.noiseMode : r?.clean === true ? 'clean' : 'batch');

/** The four noise fields a stored record was made with: its own `noiseFields`, else those of its mode (older records). */
export const recordFields = (r) => (r?.noiseFields && typeof r.noiseFields === 'object' ? r.noiseFields : fieldsOfMode(recordMode(r)));
/** The identity keys a set of fields really has: canvas off shows the host's own canvas on every profile, so its ids tell nothing; audio is always on. */
export const identityOfFields = (identity, fields) => (fields?.canvas === '0' ? Object.fromEntries(Object.entries(identity ?? {}).filter(([k]) => !k.startsWith('canvas'))) : { ...identity });

/** The identity keys a mode really has: clean shows the host's own canvas on every profile, so only audio tells devices apart. */
export const identityOfMode = (identity, mode) => (mode === 'clean' ? Object.fromEntries(Object.entries(identity ?? {}).filter(([k]) => !k.startsWith('canvas'))) : { ...identity });

/**
 * Identities of the profiles that passed here and still exist: a new one must not be the same device.
 * Only the ids a mode has enter the set (identityOfMode), so a mode never collides with another because of an id
 * the other does not have (clean: audio only; middle and batch: canvas and audio). Old records without a mode = batch.
 */
export function seenIdentities(gate = {}, exists = () => true) {
  const seen = newSeen();
  for (const [id, r] of Object.entries(gate)) {
    if (r.status !== 'pass' || !r.identity || !exists(id)) continue;
    addSeen(seen, identityOfFields(r.identity, recordFields(r)));
  }
  return seen;
}

/**
 * Open the just-created profile hidden on a page served from this computer, run the full gate, close it.
 * Never throws: a profile that could not be measured has not passed.
 * @param {object} created createProfile's result
 * @param {{seen?:object, measure?:Function}} [options] measure: replaced in unit tests only
 * @returns {Promise<{ok:boolean, passed:number, total:number, fails:string[], reported:string[], identity:object|null, noiseMode?:string,
 *   score?:object, scoreError?:string}>} score: public part of scoreProfile (absent when nothing was measured)
 */
export async function runNewProfileGate(ads, created, { seen, measure = measureProfile } = {}) {
  const failed = (why) => ({ ok: false, passed: 0, total: 0, fails: [why], reported: [], identity: null });
  let server = null;
  try {
    const os = created.host_os;
    const preset = presetsForOs(os).find((p) => p.key === created.hardware_preset);
    if (!preset) return failed(`không biết cấu hình máy ${created.hardware_preset}`);
    // Per field (owner 2026-12-06): any combination the host allows is judged; the three measured ones are named, the others are
    // labelled "chưa đo" in the result (noiseMeasured), never refused here.
    let noiseFields;
    try {
      noiseFields = noiseFieldsOf(created.fingerprint_config, os);
    } catch {
      return failed('Mức nhiễu của profile không rõ');
    }
    const noiseMode = modeOfFields(noiseFields); // a name, or null for a combination nobody named
    if ((!HOST_TRAITS[os]?.cleanNoise && noiseMode !== 'batch') || (noiseMode === 'middle' && !HOST_TRAITS[os]?.middleNoise)) return failed('Máy này chưa đo mức nhiễu này');
    server = await startProbeServer();
    const measured = await measure(ads, created.profile_id, { url: server.url, os, headless: true, launchArgs: created.launch_args, settings: true });
    const verdict = judge({ os, measured, created, preset, allowedVersions: ads.newProfileVersions(), seen, headless: true, noiseFields });
    const enforced = verdict.checks.filter((c) => c.enforced);
    const { score, error } = scoreOfVerdict(verdict);
    const out = {
      ...(score ? { score } : {}),
      ...(error ? { scoreError: error } : {}),
      ok: verdict.ok,
      passed: enforced.filter((c) => c.ok).length,
      total: enforced.length,
      fails: withoutSeeds(verdict.fails),
      reported: verdict.checks.filter((c) => !c.enforced && !c.ok).map((c) => c.detail),
      identity: verdict.identity ? identityOfFields(verdict.identity, noiseFields) : verdict.identity,
      noiseMode,
      noiseFields,
      noiseMeasured: isMeasuredNoise(noiseFields, os),
    };
    // What the first save needs from this same open (exportProfile's `measured`), so it does not open the profile a
    // second time. Not enumerable: never spread into state.gate, a file or the page (it holds the noise seeds).
    if (measured?.probe) {
      const { probe, seeds = null, switches = null, launch = null, launchProblem } = measured;
      Object.defineProperty(out, 'measurement', { value: { probe, seeds, switches, launch, ...(launchProblem ? { launchProblem } : {}), mode: 'hidden' }, enumerable: false });
    }
    return out;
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
