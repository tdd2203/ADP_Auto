// Layers 1+2: read cookies, User-Agent and proxy of a profile into a bundle.
// Read-only, except the optional `measure` run, which opens and closes the profile once.
import fs from 'node:fs';
import path from 'node:path';
import { parseExportedCookies } from './cookies.js';
import { newBundle } from './bundle.js';
import { probeFingerprint, configFromMeasurement, readSeeds, readSettings, canCopySeeds, seedsProblem } from './fingerprint.js';
import { settingsFromLaunch } from './settings.js';
import { findCacheDir } from './cache.js';
import { NO_START_PAGE } from './open-options.js';

// Fields create-browser accepts in user_proxy_config (adspower-browser 2.1.5 schema).
// get-browser-list also returns latest_ip / proxy_partner, which are output-only.
const PROXY_FIELDS = ['proxy_soft', 'proxy_type', 'proxy_host', 'proxy_port', 'proxy_user', 'proxy_password', 'proxy_url', 'global_config'];
const SOURCE_FIELDS = ['profile_id', 'profile_no', 'name', 'group_id', 'group_name', 'remark'];

/**
 * Owner's rule ("điều tối kị", 2026-11-15): every profile uses a proxy, never no_proxy (the real IP).
 * @returns {string|null} why this proxy config must not be used to create a profile, or null
 */
export function proxyProblem(config) {
  if (!config || !config.proxy_soft || config.proxy_soft === 'no_proxy') {
    return 'the source profile has no proxy; a profile is never created without one (it would use this machine\'s real IP). Ask the owner which proxy to use';
  }
  if (config.proxy_soft === 'other' && !config.proxy_host) return 'the source proxy has no host';
  return null;
}

/** Proxy fields of the source as create-browser takes them; {proxy_soft:'no_proxy'} records "none" (importBundle refuses it). */
export function pickProxyConfig(config) {
  if (!config || !config.proxy_soft) return { proxy_soft: 'no_proxy' };
  const out = {};
  for (const key of PROXY_FIELDS) {
    if (config[key] !== undefined && config[key] !== null && config[key] !== '') out[key] = String(config[key]);
  }
  return out;
}

/** Chrome version that last ran this profile, from "<cache folder>/Last Version", or null. Read-only. */
export function engineVersionOf(profileId) {
  const dir = findCacheDir(profileId);
  const file = dir && path.join(dir, 'Last Version');
  return file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() || null : null;
}

/** Full Chrome version in a UA string ("157.0.8103.27"), or null (no UA, Firefox, ...). */
export function uaChromeVersion(ua) {
  return (ua ?? '').match(/Chrome\/([\d.]+)/)?.[1] ?? null;
}

/**
 * Rule 7 (CLAUDE.md): a profile recreated from a bundle runs kernel = Chrome version in its UA = the
 * version that last ran the source (its "Last Version"). That version is never replaced by another
 * one (no "latest", no weighted pick like new profiles get): measured 2026-11-14 (TEST), a profile that
 * ran Chrome 157 and was recreated on 155 lost its localStorage/IndexedDB. Any conflict is a `problem`
 * for the owner. Pure: no API calls.
 * Versions are compared by major number (the UA build, e.g. 157.0.8103.27, and the kernel build,
 * e.g. 157.0.8103.15, differ on every AdsPower profile).
 * @param {string|null} ua
 * @param {string|null} engineVersion  "Last Version" of the source, null when it was never opened
 * @param {object} [options]
 * @param {string[]} [options.allowed] versions in the kernel settings (allowedKernels(ads));
 *   omitted = not checked here. Whether the kernel is downloaded needs the API: see kernelDownloaded().
 * @returns {{uaVersion:string|null, engineVersion:string|null, version:string|null, problem:string|null}}
 *   version: kernel major to create with; problem: why the profile must not be recreated automatically.
 */
export function kernelCheck(ua, engineVersion, { allowed } = {}) {
  const uaVersion = uaChromeVersion(ua);
  const uaMajor = uaVersion?.split('.')[0] ?? null;
  const engineMajor = engineVersion?.split('.')[0] ?? null;
  const result = (version, problem) => ({ uaVersion, engineVersion: engineVersion ?? null, version, problem });
  if (!uaMajor) {
    return result(null, ua ? `UA has no Chrome version ("${ua.slice(0, 60)}..."); only Chrome kernels are allowed` : 'no UA');
  }
  if (engineMajor && engineMajor !== uaMajor) {
    return result(null, `the source profile itself is inconsistent: its UA says Chrome ${uaVersion} but it last ran Chrome ${engineVersion}. ` +
      `Recreating with ${uaMajor} would lose browser data, with ${engineMajor} would change the UA. Ask the owner which one to keep`);
  }
  const version = engineMajor ?? uaMajor;
  if (allowed && !allowed.includes(version)) {
    return result(version, `Chrome ${version} is not in the kernel settings (${allowed.join(', ')}). ` +
      'Ask the owner; do not switch versions (an older kernel loses localStorage/IndexedDB)');
  }
  return result(version, null);
}

/**
 * Chrome versions in the kernel settings (the weighted list the API session keeps; the weights only
 * matter for NEW profiles, a recreated profile keeps its source's version). Reads a file, no API call.
 * @returns {string[]} e.g. ['157', '156', '155']
 */
export function allowedKernels(ads) {
  return ads.getKernelSettings().versions.map((v) => String(v.version));
}

/**
 * Rule 7: is Chrome `version` downloaded in AdsPower? Read-only (get-kernel-list, cached by the wrapper).
 * @returns {Promise<string|null>} null when downloaded, else the problem
 */
export async function kernelDownloaded(ads, version) {
  try {
    await ads.assertChromeKernelDownloaded(version);
    return null;
  } catch (err) {
    if (err.name === 'KernelVersionError') return `${err.message} Ask the owner`;
    throw err;
  }
}

/**
 * The Local API cannot read a profile's fingerprint_config back, only its UA.
 * So the new profile gets the same UA and, when kernelCheck passes, a kernel pinned to the same major
 * version. Noise seeds (canvas, WebGL image, audio, client rects) are copied separately (bundle.noise,
 * only with measure); without them they will be new.
 */
export function fingerprintFromUA(ua, engineVersion = null, options = {}) {
  if (!ua) return {};
  const { version, problem } = kernelCheck(ua, engineVersion, options);
  return problem ? { ua } : { ua, browser_kernel_config: { type: 'chrome', version } };
}

/**
 * @param {import('../adspower/index.js').AdsPower} ads
 * @param {string} profileId
 * @param {object} [options]
 * @param {boolean} [options.measure] open the profile once to measure its fingerprint in the browser
 *   (WebGL renderer, CPU, memory) so a recreated profile matches more closely. Refuses if the
 *   profile is already open, so a browser someone is using is never closed by us.
 * @param {boolean} [options.show] measure with a visible window (default: wrapper default, hidden)
 * @param {{probe:object, seeds:object|null, launch?:object|null, switches?:object|null, launchProblem?:string, mode:'hidden'|'visible'}} [options.measured]
 *   a measurement already taken in this profile's ONE open, by the same FINGERPRINT_PROBE and the same process read
 *   (measureProfile with settings: true: the check after a create). Used in place of `measure`: the profile is not
 *   opened again (owner 2026-12-07, «cần phải cải thiện tốc độ tạo»: the first save opened it a second time).
 * @returns {Promise<import('./bundle.js').Bundle>}
 */
export async function exportProfile(ads, profileId, options = {}) {
  // The bundle carries the proxy password (retire / restore recreate the profile with it): ask for the full
  // record. getProfileConfig otherwise withholds it and throws PROXY_SECRET_WITHHELD. Goes only into the bundle.
  const { profile, ua } = await ads.getProfileConfig(profileId, { includeProxyPassword: true });

  let measured = null;
  let seeds = null;
  let settings = null;
  let settingsProblem = null;
  let measuredConfig = {};
  let clientHints = null;
  let gaps = [];
  if (options.measured) {
    const m = options.measured;
    if (!m.probe) throw new Error(`Profile ${profileId}: the measurement given has no probe result.`);
    if (canCopySeeds(ads)) {
      const problem = seedsProblem(m.seeds);
      if (problem) throw new Error(`Reading the noise seeds of ${profileId} failed: ${problem}`);
      seeds = m.seeds;
    }
    if (m.launch) settings = settingsFromLaunch(m.launch, m.switches);
    else settingsProblem = m.launchProblem ?? 'not read with the measurement';
    measured = { ...m.probe, mode: m.mode };
    ({ config: measuredConfig, clientHints, gaps } = configFromMeasurement(measured, { noiseSeeds: Boolean(seeds), speech: settings?.config.speech_switch }));
    if (settings) gaps = [...gaps, ...settings.gaps];
    else gaps = [...gaps, `launch settings NOT read${settingsProblem ? ` (${settingsProblem})` : ''}`];
  } else if (options.measure) {
    if ((await ads.getActive(profileId)).active) {
      throw new Error(`Profile ${profileId} is open. Close it first (measuring needs to open and close it).`);
    }
    // Window mode follows the wrapper default (ADS_HEADLESS, hidden) unless options.show.
    // Measured 2026-11-14 on one TEST profile, hidden vs visible: WebGL, CPU and memory (the fields
    // we copy) are identical; screen (800x600 vs real), window size and clientRects differ, and those
    // are only stored for comparison, never copied. Compare measurements taken in the same mode.
    const openOptions = { ...NO_START_PAGE, ...(options.show ? { headless: '0' } : {}) };
    // Noise seeds can only be read while the profile is open, so they ride on the measurement run.
    measured = await ads.withProfile(profileId, async (session) => {
      seeds = await readSeeds(ads, profileId); // the profile is open here: nothing extra is opened
      // Not fatal for a plain export (cookies and fingerprint are still worth saving); retire refuses without it.
      settings = await readSettings(ads, profileId).catch((err) => {
        settingsProblem = err.message;
        return null;
      });
      return probeFingerprint(session.ws);
    }, openOptions);
    measured.mode = (openOptions.headless ?? ads.cfg.headless) === '1' ? 'hidden' : 'visible';
    ({ config: measuredConfig, clientHints, gaps } = configFromMeasurement(measured, { noiseSeeds: Boolean(seeds), speech: settings?.config.speech_switch }));
    if (settings) gaps = [...gaps, ...settings.gaps];
    else gaps = [...gaps, `launch settings NOT read${settingsProblem ? ` (${settingsProblem})` : ''}`];
  }

  // Read cookies after the measurement run: closing the browser is what saves its latest cookies.
  const cookies = parseExportedCookies(await ads.getCookies(profileId));
  const source = Object.fromEntries(SOURCE_FIELDS.map((k) => [k, profile[k] ?? '']));
  const engineVersion = engineVersionOf(profileId);
  const allowed = allowedKernels(ads);
  const kernel = kernelCheck(ua, engineVersion, { allowed });
  if (!kernel.problem) kernel.problem = await kernelDownloaded(ads, kernel.version);
  return newBundle({
    source,
    layers: ['cookie', 'config', ...(measured ? ['fingerprint'] : [])],
    cookies,
    config: {
      ua,
      ua_chrome_version: kernel.uaVersion,   // Chrome version written in the UA
      engine_version: engineVersion,         // Chrome version that last ran the profile (null: never opened)
      kernel: { version: kernel.version, problem: kernel.problem },
      user_proxy_config: pickProxyConfig(profile.user_proxy_config),
      fingerprint_config: { ...fingerprintFromUA(ua, engineVersion, { allowed }), ...measuredConfig },
    },
    // client_hints: from the measured uaData; importBundle writes them after create (ads.writeClientHints).
    fingerprint: measured || gaps.length ? { measured, client_hints: clientHints, gaps } : null,
    // canvas / webgl image / audio / client rects seeds of the source (only with measure, and only
    // once the wrapper can copy them); importBundle writes them into the new profile.
    // screen, launch args, languages, WebRTC, voices, media / MAC / device name (settings.js): what the source
    // was launched with. Holds a MAC address and a device name: stays in the bundle, never printed.
    settings: settings ? { ...settings, read_at: new Date().toISOString() } : null,
    noise: seeds ? { seeds, read_at: new Date().toISOString() } : null,
  });
}
