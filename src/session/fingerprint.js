// Measure a profile's fingerprint inside its browser and turn it into fingerprint_config fields,
// so a recreated profile gets as close as the Local API allows.
//
// Measured 2026-11-14 (#15 vs recreated #18 and TEST #20):
// - webgl:'2' + webgl_config {unmasked_vendor, unmasked_renderer} taken from the probe reproduces
//   the source's WebGL vendor/renderer exactly.
// - canvas / webgl image / audio / client rects noise use per-profile seeds (four integers). The
//   "Canvas/WebGL/audio noise" session measured 2026-11-15 (TEST, Chrome 156, hidden): read from the
//   open source profile and written to a new profile after create (before its first open), the
//   canvas, webgl image and audio hashes match the source. Reading/writing is the wrapper's job
//   (API session); readSeeds/writeSeeds below are the only places that call it. Without seeds in the
//   bundle these values may differ, as before.
// - userAgentData.platformVersion (e.g. 13.4.1) has no fingerprint_config field; with a fixed `ua`
//   AdsPower derives it from the UA string (10.15.7) and ignores random_ua. The API session measured
//   the alternative (no `ua`, random_ua {ua_version:["157"], ua_system_version:["Mac OS X 13"]}):
//   platformVersion becomes 13.x with a random minor and the Chrome build is random too, and
//   ua_version only takes a major version. We keep the fixed `ua` (exact UA string and Chrome build);
//   only the recycle-bin restore gives an exact platformVersion.
// - hardware_concurrency only accepts default/2/4/6/8/16/32 in the CLI schema.
import { evaluateInNewTab } from '../adspower/cdp.js';
import { FINGERPRINT_PROBE } from '../adspower/fingerprint-probe.js';

const PROBE_URL = 'https://example.com/'; // neutral https page: secure context, touches no account
const CPU_VALUES = ['2', '4', '6', '8', '16', '32'];
const MEMORY_VALUES = ['2', '4', '6', '8'];

/** Run the probe in an already-open browser (CDP websocket). */
export function probeFingerprint(ws) {
  return evaluateInNewTab(ws, FINGERPRINT_PROBE, { url: PROBE_URL, timeoutMs: 60_000 });
}

// ---- noise seeds (wrapper functions from the API session) ---------------------------------

/** true when the wrapper can both read and write noise seeds. */
export function canCopySeeds(ads) {
  return typeof ads.readNoiseSeeds === 'function' && typeof ads.writeNoiseSeeds === 'function';
}

/**
 * Noise seeds of a profile that is OPEN right now (the wrapper reads them from the running browser's
 * launch parameters; Windows only), or null when the wrapper cannot copy seeds.
 * Returns {canvas_id, webgl_image_id, audio_id, client_rects_id}, each a number or null (API / noise
 * sessions, measured 2026-11-15: audio_id is null exactly when the profile was created without audio:'1',
 * on any kernel; a Chrome 157 profile created with audio:'1' has one; client_rects_id can be negative).
 * Throws when not one seed was read (seedsProblem): measuring was asked for, so that is a failed export.
 */
export async function readSeeds(ads, profileId) {
  if (!canCopySeeds(ads)) return null;
  const seeds = await ads.readNoiseSeeds(profileId);
  const problem = seedsProblem(seeds);
  if (problem) throw new Error(`Reading the noise seeds of ${profileId} failed: ${problem}`);
  return seeds;
}

/** Write seeds into a just-created profile, before its first open. */
export async function writeSeeds(ads, profileId, seeds) {
  return ads.writeNoiseSeeds(profileId, seeds);
}

/** The four fingerprint_config fields that carry the noise seeds (CLAUDE.md, layer 2). */
export const SEED_KEYS = ['canvas_id', 'webgl_image_id', 'audio_id', 'client_rects_id'];

/**
 * Why `seeds` (bundle.noise.seeds, as readNoiseSeeds returned it) is not a usable set, or null.
 * Each of the four fields must be present and be an integer or null (null = AdsPower does not launch
 * this profile with that seed, e.g. audio_id when it was created with audio noise off); all four null means
 * nothing was read.
 * Names fields only, never a value (the seeds identify the account's fingerprint).
 */
export function seedsProblem(seeds) {
  if (!seeds || typeof seeds !== 'object') {
    return 'the bundle has no noise seeds: a recreated profile would get new canvas / webgl image / audio / client rects noise';
  }
  const bad = SEED_KEYS.filter((k) => !(k in seeds) || (seeds[k] !== null && !/^-?\d+$/.test(String(seeds[k]).trim())));
  if (bad.length) return `noise seeds incomplete (${bad.join(', ')} missing or not an integer)`;
  if (SEED_KEYS.every((k) => seeds[k] === null)) return 'no noise seed was read (all four are null)';
  return null;
}

/** Seed fields that are null (the kernel was launched without them). Names only. */
export function emptySeeds(seeds) {
  return seeds ? SEED_KEYS.filter((k) => seeds[k] === null) : [];
}

/**
 * fingerprint_config fields that reproduce what was measured, plus the list of things that cannot be reproduced.
 * @param {object} fp result of probeFingerprint
 * @param {object} [options]
 * @param {boolean} [options.noiseSeeds] the bundle also carries the source's noise seeds
 * @returns {{config: object, gaps: string[]}}
 */
export function configFromMeasurement(fp, { noiseSeeds = false } = {}) {
  const config = {};
  // Per-profile values that MAY differ after a recreate (measured: #15 vs #18 differed in
  // canvas/webglImage/audio; TEST #35 vs #37 in canvas/webglImage/voices). Copying the noise seeds
  // closes the first three; the speech voices list has no seed.
  const gaps = [
    ...(noiseSeeds ? [] : ['canvas noise seed', 'webgl image noise seed', 'audio noise seed']),
    'speech voices list',
  ];

  try {
    const gl = JSON.parse(fp.webgl);
    if (gl?.vendor && gl?.renderer) {
      config.webgl = '2';
      config.webgl_config = { unmasked_vendor: gl.vendor, unmasked_renderer: gl.renderer };
    }
  } catch {
    gaps.push('webgl vendor/renderer (not measured)');
  }

  const cpu = String(fp.hardwareConcurrency ?? '');
  if (CPU_VALUES.includes(cpu)) config.hardware_concurrency = cpu;
  else if (cpu) gaps.push(`hardwareConcurrency ${cpu} (API accepts ${CPU_VALUES.join('/')})`);

  const mem = String(fp.deviceMemory ?? '');
  if (MEMORY_VALUES.includes(mem)) config.device_memory = mem;
  else if (mem && mem !== 'null') gaps.push(`deviceMemory ${mem}`);

  try {
    const ua = JSON.parse(fp.uaData);
    if (ua?.platformVersion) gaps.push(`uaData.platformVersion ${ua.platformVersion} (no API field; derived from UA)`);
  } catch {
    // uaData missing: nothing to report
  }
  return { config, gaps };
}

// ---- compare a rebuilt profile with its source ---------------------------------------------

// Values a recreate copies, so they must match the source's measurement.
const COPIED_FIELDS = ['userAgent', 'webgl', 'hardwareConcurrency', 'deviceMemory'];
// Hashes driven by the noise seeds: must match when the seeds were copied.
// clientRects: measured 2026-11-15 (noise session), FINGERPRINT_PROBE's clientRects hash is the same on
// every profile whatever its ClientRect seed (it only changes with the window mode), so "equal" proves
// nothing about that seed; a mismatch is still worth flagging.
export const NOISE_FIELDS = ['canvas', 'webglImage', 'audio', 'clientRects'];
const WEAK_FIELDS = { clientRects: 'probe hash is identical on every profile: equal does not prove the ClientRect seed was copied' };
// Differ between hidden and visible windows on the SAME profile (measured 2026-11-14).
const MODE_DEPENDENT = ['screen', 'window', 'clientRects'];

/**
 * Field-by-field comparison of two probe results. Pure.
 * @param {object} source  bundle.fingerprint.measured
 * @param {object} rebuilt probe result of the recreated / restored profile
 * @param {{seedsWritten?: boolean}} [options]
 * @returns {{sameMode:boolean, total:number, equal:string[], different:string[], unexpected:string[], notComparable:string[]}}
 *   unexpected = fields that should match (copied, or seed-driven when seeds were written) but differ.
 */
export function compareFingerprints(source, rebuilt, { seedsWritten = false, weak = {} } = {}) {
  const fields = [...new Set([...Object.keys(source), ...Object.keys(rebuilt)])].filter((f) => f !== 'url' && f !== 'mode');
  const sameMode = (source.mode ?? null) === (rebuilt.mode ?? null);
  const notComparable = sameMode ? [] : MODE_DEPENDENT.filter((f) => fields.includes(f));
  const expected = new Set([...COPIED_FIELDS, ...(seedsWritten ? NOISE_FIELDS : [])].filter((f) => !notComparable.includes(f)));
  const same = (f) => JSON.stringify(source[f] ?? null) === JSON.stringify(rebuilt[f] ?? null);
  return {
    sameMode,
    total: fields.length,
    equal: fields.filter(same),
    different: fields.filter((f) => !same(f)),
    unexpected: fields.filter((f) => expected.has(f) && !same(f)),
    notComparable,
    weak: Object.fromEntries(Object.entries({ ...WEAK_FIELDS, ...weak }).filter(([f]) => fields.includes(f))),
  };
}

/**
 * Extra "equal proves nothing" notes for this bundle's seeds. Measured 2026-11-15 (API / noise sessions):
 * without audio noise (no audio_id) every profile has the same audio hash.
 */
export function weakFieldsForSeeds(seeds) {
  return seeds && seeds.audio_id === null
    ? { audio: 'the source has audio noise off (no audio_id): every such profile has the same audio hash, so equal proves nothing' }
    : {};
}

/**
 * Open a profile once (in the same window mode as the source's measurement), measure it and compare
 * with the bundle. Refuses when the profile is already open.
 * @param {object} [options]
 * @param {boolean} [options.seedsWritten] default: the bundle carries noise seeds (importBundle writes them)
 */
export async function compareWithBundle(ads, profileId, bundle, options = {}) {
  const source = bundle.fingerprint?.measured;
  if (!source) throw new Error('The bundle has no fingerprint measurement: export it with --measure (retire measures by default).');
  if ((await ads.getActive(profileId)).active) throw new Error(`Profile ${profileId} is open. Close it first (comparing opens and closes it).`);
  const headless = source.mode === 'visible' ? '0' : '1';
  const rebuilt = await ads.withProfile(profileId, ({ ws }) => probeFingerprint(ws), { headless });
  rebuilt.mode = headless === '1' ? 'hidden' : 'visible';
  const seedsWritten = options.seedsWritten ?? Boolean(bundle.noise?.seeds);
  return {
    profile_id: profileId,
    source: bundle.source.profile_id,
    mode: rebuilt.mode,
    seedsWritten,
    ...compareFingerprints(source, rebuilt, { seedsWritten, weak: weakFieldsForSeeds(bundle.noise?.seeds) }),
  };
}
