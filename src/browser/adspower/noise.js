// Canvas / WebGL image / audio / ClientRects noise seeds of a profile: four integers per profile.
// Measured 2026-11-15 by the "Canvas/WebGL/audio noise" session (TEST profiles, Chrome 156, hidden):
// - AdsPower passes the profile's fingerprint to SunBrowser as the launch argument
//   --extended-parameters = base64(JSON) written with a substituted alphabet. The JSON holds
//   CanvasMark, WebGLMark, AudioFp, ClientRectFp (stable across opens and across delete + restore),
//   which are the hidden profile fields canvas_id, webgl_image_id, audio_id, client_rects_id.
// - The same JSON holds the proxy user and password in clear text: the blob and the command line
//   are never logged, returned or stored here; only the four numbers leave this module.
// - Writing: the `ads` CLI drops unknown fingerprint_config keys, and create-browser ignores these
//   four. Only POST /api/v2/browser-profile/update after creation works. Owner-approved exception
//   (2026-11-15, CLAUDE.md): this ONE request goes straight to the Local API (see AdsPower.writeNoiseSeeds).
import { browserProcessCommandLine } from '../../platform/index.js';

const STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const ADS = 'hTy1bfRJz4nLPcBCO7WtmNIaGvVeul5Zo8kq32UxrYw_-0gsjp96SDFXQiEMKdHA';

/** API field name -> key inside --extended-parameters */
export const NOISE_FIELDS = Object.freeze({
  canvas_id: 'CanvasMark',
  webgl_image_id: 'WebGLMark',
  audio_id: 'AudioFp',
  client_rects_id: 'ClientRectFp',
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * --extended-parameters value -> the four seeds. Throws without echoing the input (it holds secrets).
 * @returns {{canvas_id:number|null, webgl_image_id:number|null, audio_id:number|null, client_rects_id:number|null}}
 */
export function seedsFromExtendedParameters(encoded) {
  let data;
  try {
    const std = [...String(encoded).trim()].map((c) => {
      const i = ADS.indexOf(c);
      return i < 0 ? c : STD[i];
    }).join('');
    data = JSON.parse(Buffer.from(std, 'base64').toString('utf8'));
  } catch {
    throw new Error('could not decode --extended-parameters (format changed?)');
  }
  const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  return Object.fromEntries(Object.entries(NOISE_FIELDS).map(([field, key]) => [field, num(data?.[key])]));
}

/** Command line of the open profile's main SunBrowser process, or null when not found. */
function mainProcessCommandLine(profileId) {
  // profileId goes into a shell string on Windows: allow only the characters AdsPower ids use.
  if (!/^[A-Za-z0-9]+$/.test(profileId)) return Promise.reject(new Error(`unexpected profile id format: ${profileId}`));
  return browserProcessCommandLine(profileId);
}

/** The launch switches the verify gate compares with what is stored on the profile. Pure. */
export function screenSwitches(commandLine) {
  const value = (name) => new RegExp(`(?:^|\\s)"?--${name}=([^\\s"]+)`).exec(String(commandLine ?? ''))?.[1] ?? null;
  return { scaleFactor: value('force-device-scale-factor'), windowSize: value('window-size') };
}

/**
 * What the gate needs from an OPEN profile's browser process (measured on Windows only; the macOS
 * process lookup in src/platform/macos.js is unverified): the four seeds and the two screen switches.
 * The command line itself (proxy credentials) never leaves this module.
 * Retries for up to ~3 s in case the process is still starting.
 */
export async function readBrowserProcess(profileId, { tries = 6 } = {}) {
  for (let i = 0; i < tries; i++) {
    const line = await mainProcessCommandLine(profileId);
    const m = line && /--extended-parameters=("[^"]*"|\S*)/.exec(line);
    if (m) return { seeds: seedsFromExtendedParameters(m[1].replace(/"/g, '')), switches: screenSwitches(line) };
    if (line) throw new Error(`profile ${profileId}: browser process found but it has no --extended-parameters`);
    await sleep(500);
  }
  throw new Error(`profile ${profileId}: no SunBrowser main process found (is the profile open on this computer?)`);
}

/** The four seeds of an OPEN profile (see readBrowserProcess). */
export async function readSeedsFromProcess(profileId, options) {
  return (await readBrowserProcess(profileId, options)).seeds;
}

/**
 * Check seeds for writing: only the four fields, whole numbers (numbers or digit strings; negative
 * allowed: measured client_rects_id -938 on 2026-11-15). Sent as strings (what was measured to work).
 * Fields that are null/undefined are left out (e.g. audio_id was absent on a Chrome 157 profile).
 * @returns {Record<string,string>}
 */
export function seedsForWrite(seeds) {
  const out = {};
  for (const [key, value] of Object.entries(seeds ?? {})) {
    if (!(key in NOISE_FIELDS)) throw new Error(`writeNoiseSeeds: unknown field "${key}" (allowed: ${Object.keys(NOISE_FIELDS).join(', ')})`);
    if (value === null || value === undefined) continue;
    if (!/^-?\d+$/.test(String(value).trim())) throw new Error(`writeNoiseSeeds: ${key} must be a whole number, got ${JSON.stringify(value)}`);
    out[key] = String(value).trim();
  }
  if (!Object.keys(out).length) throw new Error('writeNoiseSeeds: no seed to write');
  return out;
}
