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
import fs from 'node:fs';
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

/** AdsPower's blob encoding (--extended-parameters, the StaticConfig file). The result holds secrets. */
function decodeBlob(encoded) {
  const std = [...String(encoded).trim()].map((c) => {
    const i = ADS.indexOf(c);
    return i < 0 ? c : STD[i];
  }).join('');
  return JSON.parse(Buffer.from(std, 'base64').toString('utf8'));
}

/**
 * --extended-parameters value -> the four seeds. Throws without echoing the input (it holds secrets).
 * @returns {{canvas_id:number|null, webgl_image_id:number|null, audio_id:number|null, client_rects_id:number|null}}
 */
export function seedsFromExtendedParameters(encoded) {
  let data;
  try {
    data = decodeBlob(encoded);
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
  // --screen-info holds spaces inside braces; only reported when present.
  const screenInfo = /(?:^|\s)"?--screen-info=((?:\{[^}]*\})+)/.exec(String(commandLine ?? ''))?.[1];
  // With --screen-info (a Mac profile's stored screen) the other two switches stored with it are reported too:
  // a rebuild carries all four. Elsewhere they stay out.
  // The last occurrence, which is the one Chrome takes: AdsPower puts its own --force-color-profile=srgb before the
  // stored one (measured 2026-12-03).
  const last = (name) => [...String(commandLine ?? '').matchAll(new RegExp(`(?:^|\\s)"?--${name}=([^\\s"]+)`, 'g'))].at(-1)?.[1] ?? null;
  const extra = screenInfo ? Object.entries({ windowPosition: last('window-position'), colorProfile: last('force-color-profile'), blinkOff: last('disable-blink-features'), blinkSettings: last('blink-settings'), lang: last('lang'),
    // One dash and the value as its own argument.
    appleLanguages: [...String(commandLine ?? '').matchAll(/(?:^|\s)-AppleLanguages (\([A-Za-z0-9-]+\))/g)].at(-1)?.[1] ?? null }).filter(([, v]) => v !== null) : [];
  return { scaleFactor: value('force-device-scale-factor'), windowSize: value('window-size'), ...(screenInfo ? { screenInfo, ...Object.fromEntries(extra) } : {}) };
}

/**
 * The launch values the session code rebuilds profile settings from (src/browser/session/settings.js), as an
 * allow-list: each field is named here, nothing else leaves. Of the WebRTC address only its presence is told
 * (it is the proxy's exit IP). Pure.
 * @param {object} params       decoded --extended-parameters
 * @param {object} staticConfig decoded StaticConfig file
 * @param {string} commandLine
 * @returns {{langs:string|null, screenSize:string|null, webrtcDisabled:boolean, webrtcAddress:boolean, webrtcStun:boolean,
 *   webrtcPolicy:boolean, speechReplaced:boolean, mediaDevices:boolean,
 *   mediaMask:{audioinput:number, videoinput:number, audiooutput:number}|null, macAddress:string|null, deviceName:string|null,
 *   webgpu:'match'|'disabled'|'real'|null}}
 *   webgpu: webgl_config.webgpu.webgpu_switch as it was launched (measured 2026-12-02, TEST, 155, hidden): '1' or left
 *   out puts GPUAdapterInfo in the WebGLFP file, '0' puts WebGPU in --disable-features, '2' (the host's GPU) neither.
 *   null: the WebGLFP file was not read, so absence proves nothing.
 * @param {object|null} [webglFp] parsed WebGLFP file
 */
export function launchSettings(params, staticConfig, commandLine, webglFp = null) {
  // Only values of the expected form pass. An unexpected one throws instead of reading as "absent": absent
  // means "the computer's own" for the MAC address and the device name, which must never be concluded by mistake.
  const match = (v, re) => {
    if (v === undefined || v === null || v === '') return null;
    if (typeof v !== 'string' || !re.test(v)) throw new Error('unexpected launch value');
    return v;
  };
  const list = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
  const mask = list(staticConfig.MediaDevicesMask);
  // The mask lists Chrome's "default" and "communications" aliases next to the real devices.
  const count = (kind) => mask.filter((d) => d.kind === kind && d.deviceId !== 'default' && d.deviceId !== 'communications').length;
  return {
    langs: match(params.Langs, /^[A-Za-z0-9-]+(,[A-Za-z0-9-]+)*$/),
    screenSize: match(params.ScreenSize, /^\d+,\d+$/),
    webrtcDisabled: params.DisableWebRTC === true,
    webrtcAddress: Boolean(params.WebRTCAddress),
    webrtcStun: Boolean(staticConfig.WebRTCStun),
    webrtcPolicy: /(?:^|\s)"?--webrtc-ip-handling-policy=/.test(commandLine) || Boolean(staticConfig.WebRTCSocks5UdpProxy),
    speechReplaced: Boolean(staticConfig.TTSEngines),
    mediaDevices: Boolean(staticConfig.MediaDevices),
    mediaMask: mask ? { audioinput: count('audioinput'), videoinput: count('videoinput'), audiooutput: count('audiooutput') } : null,
    macAddress: match(staticConfig.MacAddress, /^[0-9A-F]{2}([-:][0-9A-F]{2}){5}$/i),
    deviceName: match(staticConfig.DeviceName, /^[\p{L}\p{N} ._'()-]{1,63}$/u),
    webgpu: webgpuMode(webglFp, commandLine),
  };
}

function webgpuMode(webglFp, commandLine) {
  const disabled = [...String(commandLine).matchAll(/(?:^|\s)"?--disable-features=([^\s"]+)/g)].some((m) => m[1].split(',').includes('WebGPU'));
  if (disabled) return 'disabled';
  if (!webglFp || typeof webglFp !== 'object' || !webglFp.UNMASKED_RENDERER_WEBGL) return null;
  return webglFp.GPUAdapterInfo?.vendor ? 'match' : 'real';
}

/** The WebGLFP file (plain JSON), or null: a setting read from it is then "not known", never guessed. */
function readWebglFp(file, readFile) {
  try {
    return file ? JSON.parse(readFile(file)) : null;
  } catch {
    return null;
  }
}

/** launchSettings from an encoded blob and the StaticConfig file it names. Errors never echo the contents. */
function readLaunchSettings(encoded, commandLine, readFile) {
  try {
    const params = decodeBlob(encoded);
    return launchSettings(params, decodeBlob(readFile(params.StaticConfig)), commandLine, readWebglFp(params.WebGLFP, readFile));
  } catch {
    throw new Error('could not read the launch settings (StaticConfig missing, or its format changed?)');
  }
}

/**
 * What the gate needs from an OPEN profile's browser process (measured on Windows and macOS): the four seeds
 * and the screen switches.
 * The command line itself (proxy credentials) never leaves this module.
 * settings: true adds `launch` (launchSettings). commandLine / readFile are replaced in unit tests only.
 * Retries for up to ~3 s in case the process is still starting.
 */
export async function readBrowserProcess(profileId, {
  tries = 6, settings = false, commandLine = mainProcessCommandLine, readFile = (file) => fs.readFileSync(file, 'utf8'),
} = {}) {
  for (let i = 0; i < tries; i++) {
    const line = await commandLine(profileId);
    const m = line && /--extended-parameters=("[^"]*"|\S*)/.exec(line);
    if (m) {
      const encoded = m[1].replace(/"/g, '');
      const result = { seeds: seedsFromExtendedParameters(encoded), switches: screenSwitches(line) };
      return settings ? { ...result, launch: readLaunchSettings(encoded, line, readFile) } : result;
    }
    if (line) throw new Error(`profile ${profileId}: browser process found but it has no --extended-parameters`);
    await sleep(500);
  }
  throw new Error(`profile ${profileId}: no SunBrowser main process found (is the profile open on this computer?)`);
}

/**
 * The GPU part of an OPEN profile's launch, as an allow-list: from the WebGLFP file only the unmasked vendor / renderer,
 * the WebGPU adapter label, the extension override and the NAMES of any other keys; from the command line only the
 * GPU-related switches (--use-angle, --use-gl, --enable-features, --disable-features, --enable-unsafe-webgpu,
 * --use-webgpu-*, --disable-gpu*, --enable-dawn-*, --ignore-gpu-blocklist, --enable-webgpu-*). Nothing else leaves
 * this module. commandLine / readFile are replaced in unit tests only.
 * @returns {Promise<{webglFp:{UNMASKED_VENDOR_WEBGL?:string, UNMASKED_RENDERER_WEBGL?:string,
 *   GPUAdapterInfo?:{vendor?:string, architecture?:string}, SUPPORTED_EXTENSIONS?:string[], otherKeys:string[]}|null,
 *   gpuSwitches:Record<string,string>}>}
 */
export async function readGpuLaunch(profileId, { commandLine = mainProcessCommandLine, readFile = (file) => fs.readFileSync(file, 'utf8') } = {}) {
  const line = await commandLine(profileId);
  const m = line && /--extended-parameters=("[^"]*"|\S*)/.exec(line);
  if (!m) throw new Error(`profile ${profileId}: no SunBrowser main process with --extended-parameters`);
  let file;
  try {
    file = decodeBlob(m[1].replace(/"/g, '')).WebGLFP ?? null;
  } catch {
    throw new Error('could not decode --extended-parameters (format changed?)');
  }
  const raw = readWebglFp(file, readFile);
  const str = (v) => (typeof v === 'string' ? v : undefined);
  const KNOWN = ['UNMASKED_VENDOR_WEBGL', 'UNMASKED_RENDERER_WEBGL', 'GPUAdapterInfo', 'SUPPORTED_EXTENSIONS'];
  const webglFp = raw && typeof raw === 'object' ? {
    UNMASKED_VENDOR_WEBGL: str(raw.UNMASKED_VENDOR_WEBGL),
    UNMASKED_RENDERER_WEBGL: str(raw.UNMASKED_RENDERER_WEBGL),
    GPUAdapterInfo: raw.GPUAdapterInfo && typeof raw.GPUAdapterInfo === 'object'
      ? { vendor: str(raw.GPUAdapterInfo.vendor), architecture: str(raw.GPUAdapterInfo.architecture) } : undefined,
    SUPPORTED_EXTENSIONS: Array.isArray(raw.SUPPORTED_EXTENSIONS) ? raw.SUPPORTED_EXTENSIONS.filter((x) => typeof x === 'string' && /^[A-Za-z0-9_]+$/.test(x)) : undefined,
    otherKeys: Object.keys(raw).filter((k) => !KNOWN.includes(k)),
  } : null;
  const gpuSwitches = {};
  for (const s of String(line).matchAll(/(?:^|\s)"?--([a-z0-9-]+)(?:=([^\s"]*))?/g)) {
    if (/^(use-angle|use-gl|enable-features|disable-features|enable-unsafe-webgpu|use-webgpu-.*|disable-gpu.*|enable-dawn-.*|ignore-gpu-blocklist|enable-webgpu-.*)$/.test(s[1])) {
      gpuSwitches[s[1]] = s[2] ?? '';
    }
  }
  return { webglFp, gpuSwitches };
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
