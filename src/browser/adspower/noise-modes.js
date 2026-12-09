// The three fingerprint-noise modes of a NEW profile: one table, one reader. Measured 2026-12-06
// (docs/bang-cham-thong-so.md rounds 20-24): `middle` keeps canvas and audio noise and drops the WebGL-image and
// clientRects noise, which removes the WebGL readPixels leak without showing the host's own canvas.
import { HOST_TRAITS } from '../../platform/index.js';
// No other combination of the four fields is supported.

/** fingerprint_config value of each noise field per mode ('1' = noise on). */
export const NOISE_MODE_TABLE = Object.freeze({
  middle: Object.freeze({ canvas: '1', webgl_image: '0', audio: '1', client_rects: '0' }),
  batch: Object.freeze({ canvas: '1', webgl_image: '1', audio: '1', client_rects: '1' }),
  clean: Object.freeze({ canvas: '0', webgl_image: '0', audio: '1', client_rects: '0' }),
});
export const NOISE_MODES = Object.freeze(Object.keys(NOISE_MODE_TABLE));
/** The default for a new profile where the host supports it (macOS and, since 2026-12-10, Windows; owner 2026-12-06: fewer than 10 accounts per platform, clean is the only mode with no detectable noise in rounds 21-24). Else see defaultNoiseMode. */
export const DEFAULT_NOISE_MODE = 'clean';

/** fingerprint_config field -> the seed it creates when its noise is on. */
export const NOISE_SEED_OF = Object.freeze({ canvas: 'canvas_id', webgl_image: 'webgl_image_id', audio: 'audio_id', client_rects: 'client_rects_id' });

/** The four fields of a mode, as a new object. Throws on a name that is not a mode. */
export function noiseFields(mode) {
  if (!Object.hasOwn(NOISE_MODE_TABLE, mode)) throw new Error(`unknown noise mode ${JSON.stringify(mode)} (use ${NOISE_MODES.join(', ')})`);
  return { ...NOISE_MODE_TABLE[mode] };
}

/** The seed keys a mode must have / must not have, e.g. middle: present canvas_id, audio_id; absent webgl_image_id, client_rects_id. */
export function noiseSeedRules(mode) {
  const fields = noiseFields(mode);
  const keys = Object.keys(fields);
  return {
    present: keys.filter((k) => fields[k] === '1').map((k) => NOISE_SEED_OF[k]),
    absent: keys.filter((k) => fields[k] === '0').map((k) => NOISE_SEED_OF[k]),
  };
}

/** The fields that tell the modes apart: audio is '1' in all three, so it is also the new-profile default and may be left out. */
export const NOISE_VARYING_FIELDS = Object.freeze(['canvas', 'webgl_image', 'client_rects']);

/**
 * The mode a fingerprint_config (what was sent / stored) is in, or null for any other combination.
 * canvas, webgl_image and client_rects must be given; audio must be '1' when given (absent = the default '1').
 */
export function noiseModeOf(fingerprintConfig) {
  const fp = fingerprintConfig ?? {};
  const is = (key, value) => fp[key] !== undefined && fp[key] !== null && String(fp[key]) === value;
  if (fp.audio !== undefined && fp.audio !== null && !is('audio', '1')) return null;
  for (const [mode, fields] of Object.entries(NOISE_MODE_TABLE)) {
    if (NOISE_VARYING_FIELDS.every((key) => is(key, fields[key]))) return mode;
  }
  return null;
}

/** The fingerprint_config fields a creation passes for a mode: the three that differ between modes (audio '1' is the default of all). */
export function noiseCreateFields(mode) {
  const fields = noiseFields(mode);
  return Object.fromEntries(NOISE_VARYING_FIELDS.map((key) => [key, fields[key]]));
}

/** The mode a new profile gets on this host: 'clean' where the host's rules support it (macOS; Windows since 2026-12-10, not measured there), else 'batch'. */
export function defaultNoiseMode(os) {
  return HOST_TRAITS[os]?.cleanNoise ? DEFAULT_NOISE_MODE : 'batch';
}

// ---- Per-field noise (owner 2026-12-06: off is the DEFAULT, each item stays switchable) ---------------------------
// The three named modes above are the combinations that were MEASURED; any of the 8 combinations of canvas,
// webgl_image and client_rects can be created and judged. Audio stays '1' (audio off is not supported).

const switchValue = (v) => String(v) === '1' || v === true ? '1' : String(v) === '0' || v === false ? '0' : null;

/**
 * The four noise fields of a fingerprint_config as it was sent / stored, normalised to '0' / '1'. An absent
 * canvas / webgl_image / client_rects takes the host default (defaultNoiseMode(os), clean on macOS); an absent audio is
 * '1'. Throws on a value that is not 0/1 and on audio off (not supported).
 */
export function noiseFieldsOf(fingerprintConfig, os = 'mac') {
  const fp = fingerprintConfig ?? {};
  const base = NOISE_MODE_TABLE[defaultNoiseMode(os)];
  const out = {};
  for (const key of ['canvas', 'webgl_image', 'audio', 'client_rects']) {
    const given = fp[key];
    if (given === undefined || given === null) { out[key] = base[key]; continue; }
    const v = switchValue(given);
    if (v === null) throw new Error(`noise field ${key} must be 0 or 1, got ${JSON.stringify(given)}`);
    out[key] = v;
  }
  if (out.audio !== '1') throw new Error('audio noise off is not supported (every profile would share one audio hash)');
  return out;
}

/** The named mode of a normalised field set, or null for an unnamed combination. */
export function modeOfFields(fields) {
  return Object.entries(NOISE_MODE_TABLE).find(([, t]) => ['canvas', 'webgl_image', 'audio', 'client_rects'].every((k) => String(fields?.[k]) === t[k]))?.[0] ?? null;
}

/** True for the three combinations measured on macOS (clean, middle, batch); the UI labels the others "chưa đo". */
export function isMeasuredNoise(fields, os = 'mac') {
  return Boolean(HOST_TRAITS[os]?.cleanNoise) && modeOfFields(noiseFieldsOf(fields, os)) !== null;
}

/**
 * Fields from whichever form a caller gave: noiseFields (an object) wins over noiseMode (a name) over the boolean
 * noise (true = batch, false = clean; absent = batch, the old default of verifyProfile).
 */
export function resolveNoiseFields({ noiseFields: given, noiseMode, noise } = {}, os = 'mac') {
  if (given !== undefined && given !== null) return noiseFieldsOf(given, os);
  if (noiseMode !== undefined && noiseMode !== null) return noiseFields(noiseMode);
  return noiseFields(noise === false ? 'clean' : 'batch');
}

/** The seed checks a field set needs: { present: [{key, enforced}], absent: [key] } (seed keys, e.g. canvas_id). */
export function noiseSeedChecks(fields) {
  const mode = modeOfFields(fields);
  // The three measured combinations keep the exact check sets of rounds 20-25 (batch: no clientRects seed check,
  // "written but unproven"; clean: no seed check at all), so their enforced counts do not move.
  if (mode === 'clean') return { present: [], absent: [] };
  if (mode === 'batch') return { present: ['canvas', 'webgl_image', 'audio'].map((f) => ({ key: NOISE_SEED_OF[f], enforced: true })), absent: [] };
  const keys = Object.keys(fields);
  return {
    present: keys.filter((k) => fields[k] === '1').map((k) => ({ key: NOISE_SEED_OF[k], enforced: true })),
    absent: keys.filter((k) => fields[k] === '0').map((k) => NOISE_SEED_OF[k]),
  };
}
