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
// - userAgentData: with a fixed `ua` AdsPower derives platformVersion from the UA string (Windows: 10.0.0
//   even when the source showed 15.0.0) and ignores random_ua. The noise session measured 2026-11-15 (TEST,
//   Chrome 156, hidden, one pair): writing fingerprint_config.client_hints {platform, platform_version,
//   architecture, model, mobile, wow64, bitness} taken from the source's measured uaData, after create,
//   makes the whole uaData of the new profile equal to the source. clientHintsFromMeasurement builds it;
//   the write is the wrapper's job (ads.writeClientHints, API session).
// - hardware_concurrency accepts twelve values (CPU_VALUES in ../adspower/hardware-presets.js, measured
//   2026-12-01); the CLI's reference page still lists six.
import { evaluateInNewTab } from '../adspower/cdp.js';
import { FINGERPRINT_PROBE } from '../adspower/fingerprint-probe.js';
import { CPU_VALUES } from '../adspower/hardware-presets.js';
import { clientHintsFromUaData, CLIENT_HINT_FIELDS, REQUIRED_CLIENT_HINTS } from '../adspower/client-hints.js';
import { detectHostOs, HOST_TRAITS } from '../../platform/index.js';

import { NO_START_PAGE } from './open-options.js';
import { settingsFromLaunch, settingsForBundle } from './settings.js';

const PROBE_URL = 'https://example.com/'; // neutral https page: secure context, touches no account
/** The host this runs on; Windows (the narrower memory set) when it is not a supported one. */
function currentHost() {
  try {
    return detectHostOs();
  } catch {
    return 'windows';
  }
}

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
 * Launch settings of a profile that is OPEN right now (settingsFromLaunch), or null when the wrapper does not
 * return them. Throws when the wrapper does but they could not be read (exportProfile records it, retire refuses).
 */
export async function readSettings(ads, profileId) {
  if (typeof ads.readBrowserProcess !== 'function') return null;
  const { launch, switches } = await ads.readBrowserProcess(profileId, { settings: true });
  return settingsFromLaunch(launch, switches);
}

// ---- client hints (uaData) -------------------------------------------------------------------

/** true when the wrapper can write client hints into a profile. */
export function canWriteClientHints(ads) {
  return typeof ads.writeClientHints === 'function';
}

/**
 * fingerprint_config.client_hints for a recreated profile, from the source's measured uaData. Pure.
 * The mapping is the wrapper's (clientHintsFromUaData, API session): booleans become '1' / '0', model
 * may be ''. Fields the probe did not return are left out and named in `missing` (wow64 in bundles
 * measured before the probe asked for it). The API needs platform, platform_version, architecture,
 * model and mobile (REQUIRED_CLIENT_HINTS); writeClientHints refuses a set without them.
 * @param {object} fp result of probeFingerprint
 * @returns {{hints: object|null, missing: string[]}}
 */
export function clientHintsFromMeasurement(fp) {
  let hints = null;
  try {
    hints = clientHintsFromUaData(fp?.uaData);
  } catch {
    hints = null; // uaData missing or "ERR: ..." from the probe
  }
  const all = Object.keys(CLIENT_HINT_FIELDS);
  if (!hints || !Object.keys(hints).length) return { hints: null, missing: all };
  return { hints, missing: all.filter((k) => !(k in hints)) };
}

/**
 * uaData equality, key by key over what the SOURCE measured: a key the source's probe did not record
 * (wow64 before the probe asked for it) is not compared. Returns the skipped keys.
 */
function compareUaData(a, b) {
  let x;
  let y;
  try {
    x = JSON.parse(a);
    y = JSON.parse(b);
  } catch {
    return { same: JSON.stringify(a ?? null) === JSON.stringify(b ?? null), skipped: [] };
  }
  if (!x || !y || typeof x !== 'object' || typeof y !== 'object') return { same: JSON.stringify(x) === JSON.stringify(y), skipped: [] };
  const skipped = Object.keys(y).filter((k) => !(k in x));
  const same = Object.keys(x).every((k) => JSON.stringify(x[k]) === JSON.stringify(y[k]));
  return { same, skipped };
}

/** true when `hints` has every field the API requires (writeClientHints refuses the set otherwise). */
export function clientHintsComplete(hints) {
  return Boolean(hints) && REQUIRED_CLIENT_HINTS.every((k) => typeof hints[k] === 'string');
}

/** Client hints to write for this bundle: the ones saved at export, else derived from its measurement. */
export function clientHintsForBundle(bundle) {
  if (bundle?.fingerprint?.client_hints) return bundle.fingerprint.client_hints;
  const measured = bundle?.fingerprint?.measured;
  return measured ? clientHintsFromMeasurement(measured).hints : null;
}

/**
 * fingerprint_config fields that reproduce what was measured, plus the list of things that cannot be reproduced.
 * @param {object} fp result of probeFingerprint
 * @param {object} [options]
 * @param {boolean} [options.noiseSeeds] the bundle also carries the source's noise seeds
 * @param {'0'|'1'|null} [options.speech] the source's speech_switch, when known
 * @param {'windows'|'mac'} [options.os] the host the profile is built on (default: this one)
 * @returns {{config: object, clientHints: object|null, gaps: string[]}}
 */
export function configFromMeasurement(fp, { noiseSeeds = false, speech = null, os = currentHost() } = {}) {
  const config = {};
  // Per-profile values that MAY differ after a recreate (measured: #15 vs #18 differed in
  // canvas/webglImage/audio; TEST #35 vs #37 in canvas/webglImage/voices). Copying the noise seeds
  // closes the first three. The speech voices list has no writable field (noise session 2026-11-15: not
  // through update in 5 shapes, not through create; AdsPower's server picks the voices per profile).
  const gaps = [
    ...(noiseSeeds ? [] : ['canvas noise seed', 'webgl image noise seed', 'audio noise seed']),
    // speech_switch '0': the voices are the computer's, the same on every such profile of this machine.
    ...(speech === '0' ? [] : ['speech voices list']),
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
  if (HOST_TRAITS[os].memoryValues.includes(mem)) config.device_memory = mem;
  else if (mem && mem !== 'null') gaps.push(`deviceMemory ${mem}`);

  const { hints: clientHints, missing } = clientHintsFromMeasurement(fp);
  if (!clientHints) gaps.push('uaData not measured: client hints (platformVersion...) will follow the UA');
  else if (missing.length) gaps.push(`client hints not measured: ${missing.join(', ')} (AdsPower default)`);
  return { config, clientHints, gaps };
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
 * @param {{seedsWritten?: boolean, hintsWritten?: boolean, languagesWritten?: boolean, screenWritten?: boolean, mediaWritten?: boolean, weak?: object}} [options]
 *   hintsWritten: client hints were written, so uaData must match too.
 * @returns {{sameMode:boolean, total:number, equal:string[], different:string[], unexpected:string[], notComparable:string[], notMeasuredAtExport:string[]}}
 *   unexpected = fields that should match (copied, or seed-driven when seeds were written) but differ.
 *   notMeasuredAtExport = uaData keys the rebuilt probe has and the source's did not (not compared).
 */
export function compareFingerprints(source, rebuilt, { seedsWritten = false, hintsWritten = false, languagesWritten = false, screenWritten = false, mediaWritten = false, weak = {} } = {}) {
  const fields = [...new Set([...Object.keys(source), ...Object.keys(rebuilt)])].filter((f) => f !== 'url' && f !== 'mode');
  const sameMode = (source.mode ?? null) === (rebuilt.mode ?? null);
  const notComparable = sameMode ? [] : MODE_DEPENDENT.filter((f) => fields.includes(f));
  const expected = new Set([...COPIED_FIELDS, ...(seedsWritten ? NOISE_FIELDS : []), ...(hintsWritten ? ['uaData'] : []),
    ...(languagesWritten ? ['languages'] : []), ...(screenWritten ? ['screen'] : []), ...(mediaWritten ? ['mediaDevices'] : [])]
    .filter((f) => !notComparable.includes(f)));
  const ua = compareUaData(source.uaData, rebuilt.uaData);
  const same = (f) => (f === 'uaData' ? ua.same : JSON.stringify(source[f] ?? null) === JSON.stringify(rebuilt[f] ?? null));
  return {
    sameMode,
    total: fields.length,
    equal: fields.filter(same),
    different: fields.filter((f) => !same(f)),
    unexpected: fields.filter((f) => expected.has(f) && !same(f)),
    notComparable,
    notMeasuredAtExport: ua.skipped.map((k) => `uaData.${k}`),
    weak: Object.fromEntries(Object.entries({ ...WEAK_FIELDS, ...weak }).filter(([f]) => fields.includes(f))),
  };
}

/**
 * Extra "equal proves little" notes for this bundle's seeds, one per field whose noise the source ran without; a
 * DIFFERENCE there stays a difference. Audio, measured 2026-11-15 (API / noise sessions): without audio noise every
 * profile has the same audio hash. Canvas and WebGL image, rounds 21, 26 and 28 (docs/bang-cham-thong-so.md): without
 * their noise every profile of one kernel on one computer gives the same hash. Nothing is weak when the seeds are
 * not a usable set (seedsProblem): no equality is explained away then.
 */
export function weakFieldsForSeeds(seeds) {
  if (seedsProblem(seeds)) return {};
  const notes = {
    audio: ['audio_id', 'the source has audio noise off (no audio_id): every such profile has the same audio hash, so equal proves nothing'],
    canvas: ['canvas_id', 'the source has canvas noise off (no canvas_id): every profile of this kernel on this computer has the same hash, so equal proves little'],
    webglImage: ['webgl_image_id', 'the source has WebGL image noise off (no webgl_image_id): every profile of this kernel on this computer has the same hash, so equal proves little'],
  };
  return Object.fromEntries(Object.entries(notes).filter(([, [key]]) => seeds[key] === null).map(([field, [, note]]) => [field, note]));
}

/**
 * Open a profile once (in the same window mode as the source's measurement), measure it and compare
 * with the bundle. Refuses when the profile is already open.
 * @param {object} [options]
 * @param {boolean} [options.seedsWritten] default: the bundle carries noise seeds (importBundle writes them)
 * @param {boolean} [options.hintsWritten] default: the bundle has a complete client hints set and the wrapper can write them
 *   (pass restoreProfile's clientHints.written when you have it)
 */
export async function compareWithBundle(ads, profileId, bundle, options = {}) {
  const source = bundle.fingerprint?.measured;
  if (!source) throw new Error('The bundle has no fingerprint measurement: export it with --measure (retire measures by default).');
  if ((await ads.getActive(profileId)).active) throw new Error(`Profile ${profileId} is open. Close it first (comparing opens and closes it).`);
  const headless = source.mode === 'visible' ? '0' : '1';
  const rebuilt = await ads.withProfile(profileId, ({ ws }) => probeFingerprint(ws), { ...NO_START_PAGE, headless });
  rebuilt.mode = headless === '1' ? 'hidden' : 'visible';
  const seedsWritten = options.seedsWritten ?? Boolean(bundle.noise?.seeds);
  const hintsWritten = options.hintsWritten ?? (clientHintsComplete(clientHintsForBundle(bundle)) && canWriteClientHints(ads));
  // importBundle writes these from any bundle that has them.
  const settings = settingsForBundle(bundle);
  const languagesWritten = options.languagesWritten ?? Boolean(settings.languages);
  // A rebuilt profile must show the cleaned list; one restored from the recycle bin keeps the source's own.
  const cleaned = settings.languagesCleaned && profileId !== bundle.source.profile_id;
  const expected = cleaned ? { ...source, languages: settings.languages.join(',') } : source;
  const written = settings.config;
  const screenWritten = 'screen_resolution' in written;
  const mediaWritten = 'media_devices' in written;
  return {
    profile_id: profileId,
    source: bundle.source.profile_id,
    mode: rebuilt.mode,
    seedsWritten,
    hintsWritten,
    ...compareFingerprints(expected, rebuilt, { seedsWritten, hintsWritten, languagesWritten, screenWritten, mediaWritten, weak: weakFieldsForSeeds(bundle.noise?.seeds) }),
  };
}
