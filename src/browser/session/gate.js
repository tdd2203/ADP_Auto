// The verify gate's measurements on a profile REBUILT from a bundle: pass / fail per check, next to the
// field-by-field comparison with the source.
//
// Report only. A rebuilt profile holds real data (cookies, the browser data folder), so nothing here deletes,
// updates or writes to it, whatever the result: the only AdsPower calls are read-only ones and one open/close
// of a page served from this computer. A failure to measure is a report too; it never throws.
//
// The gate asks "is this one real machine"; for a rebuild that machine is the SOURCE: its cores, GPU, languages,
// screen and Chrome version come from the bundle, not from a preset. Rule 7's weights are for new profiles only,
// so the allowed version is the source's own.
import { detectHostOs, GATE_RULES, HOST_TRAITS, parseScreenInfoArg } from '../../platform/index.js';
import { presetsForOs, GPU_FAMILY_CAPS } from '../adspower/hardware-presets.js';
import { measureProfile, judge } from '../adspower/batch-create.js';
import { uaDataOf, parseResolution } from '../adspower/fingerprint-verify.js';
import { startProbeServer } from '../adspower/probe-server.js';
import { settingsForBundle, screenForRebuild } from './settings.js';
import { kernelCheck } from './export.js';

/** "Google Inc. (NVIDIA)" -> "nvidia": what AdsPower's WebGPU adapter reports for that card. */
const gpuVendor = (glVendor) => /\(([^)]+)\)/.exec(String(glVendor ?? ''))?.[1].toLowerCase() ?? null;

/**
 * What a page must see on a profile rebuilt from this bundle, in the gate's terms. Pure.
 * @param {string|null} [country] the proxy's country, when AdsPower knows it
 * @returns {{preset:object, created:object, allowedVersions:string[], noise:boolean}|null} null without a measurement
 */
export function expectedOfBundle(bundle, { os, country = null } = {}) {
  const measured = bundle?.fingerprint?.measured;
  if (!measured) return null;
  let gl = null;
  try {
    gl = typeof measured.webgl === 'string' ? JSON.parse(measured.webgl) : measured.webgl;
  } catch {
    // unreadable at export: the renderer checks fail and say so
  }
  // A preset knows more about its card (WebGPU architecture, the chip's macOS versions).
  const known = presetsForOs(os).find((p) => p.webgl_config.unmasked_renderer === gl?.renderer);
  const settings = settingsForBundle(bundle);
  // What the rebuild stored (importBundle uses the same function), and the screen those args give.
  const screen = screenForRebuild(bundle, os);
  const stored = parseScreenInfoArg(screen.launch_args);
  const chip = known?.chip ?? /ANGLE Metal Renderer: (Apple [^,]+),/.exec(String(gl?.renderer ?? ''))?.[1];
  const { version } = kernelCheck(bundle.config?.ua, bundle.config?.engine_version);
  return {
    preset: {
      ...known,
      ...(chip ? { chip } : {}),
      ...(stored ? { screens: [stored] } : {}),
      key: known?.key ?? 'source',
      // Read by the rules that want the source's own OS version (macOS); the others ignore it.
      ...(uaDataOf(measured).platformVersion ? { source_platform_version: uaDataOf(measured).platformVersion } : {}),
      hardware_concurrency: String(measured.hardwareConcurrency ?? ''),
      ...(HOST_TRAITS[os]?.rebuildMemoryFromSource && measured.deviceMemory != null ? { device_memory: String(measured.deviceMemory) } : {}),
      gpu_vendor: known?.gpu_vendor ?? gpuVendor(gl?.vendor),
      // What that vendor's real adapter reports beyond the label (null for a vendor without a reference: then the
      // check fails and says so).
      gpu_caps: known?.gpu_caps ?? GPU_FAMILY_CAPS[gpuVendor(gl?.vendor)] ?? null,
      webgl_config: { unmasked_vendor: gl?.vendor ?? null, unmasked_renderer: gl?.renderer ?? null },
    },
    created: {
      chrome_version: version,
      languages: settings.languages ?? [],
      country,
      screen_resolution: screen.screen_resolution,
      launch_args: screen.launch_args,
    },
    allowedVersions: version ? [version] : [],
    noise: true,
  };
}

/**
 * Checks the gate rejects although the rebuild did what it should, with the reason. The gate's rules are those of a
 * NEW profile; a source that was made otherwise must come back as it was, and what the bundle never recorded cannot
 * be checked. Such a check is listed with its real result and not counted as a failure. Pure.
 * @returns {Record<string, string>} check id -> why it is not a failure
 */
export function excused(bundle, { probe, gate } = {}, os) {
  const out = {};
  const measured = bundle.fingerprint.measured;
  const settings = settingsForBundle(bundle);
  const asSource = (why) => `as on the source: ${why}`;
  if (probe?.deviceMemory === measured.deviceMemory) out.memory = asSource(`deviceMemory ${measured.deviceMemory}`);
  if (settings.webgpu_switch === '0' && gate?.webgpuAdapter === false) out.webgpu = asSource('WebGPU disabled');
  // Bundles do not record WebGPU subgroup sizes or the WebGL vertex-uniform maximum, and AdsPower changes only the GPU
  // label: on this host a source that claimed another vendor's card showed this host's values too (measured 2026-12-02).
  // The result is listed with its real values; a rebuild cannot make it any truer than the source was.
  out.gpuCaps = settings.webgpu_switch === '0' && gate?.webgpuAdapter === false
    ? asSource('WebGPU disabled')
    : 'cannot be checked: the bundle did not record the GPU capabilities (AdsPower changes only the label)';
  if (settings.config.speech_switch === '1' && Number(gate?.voicesCount) > 0) out.voices = asSource('replaced voice list');
  if (!bundle.settings && Number(gate?.voicesCount) > 0) out.voices = 'cannot be checked: the bundle did not record the voice setting';
  // Only the expected size is unknown: CSS == JS and a window inside the screen still have to hold.
  const coherent = gate?.cssScreenMatch === true && gate.outerW > 0 && gate.outerW <= gate.availW && gate.outerH > 0 && gate.outerH <= gate.availH;
  // Never on a host whose hidden screen comes from the stored launch args: there a missing screen is the headless
  // default 800x600, which is coherent and is no machine's screen.
  const rules = GATE_RULES[os];
  if (!rules?.storedScreen && !settings.config.screen_resolution && coherent) out.screen = 'cannot be checked: the source has no pinned screen, or the bundle did not record it';
  if (!rules?.launchArgsAlways && !settings.launch_args) out.launchArgs = 'cannot be checked: no launch args recorded on the source';
  // A source that imitates another OS than this host (macOS UA on Windows): its identity must equal the source's.
  const ua = uaDataOf(measured);
  const now = uaDataOf(probe);
  const other = { windows: 'macOS', mac: 'Windows' }[os];
  if (ua.platform === other && ['platform', 'platformVersion', 'architecture', 'bitness'].every((k) => ua[k] === now[k])) {
    for (const id of ['arch', 'bitness', 'osIdentity', 'osVersion']) out[id] = asSource(`a ${other} profile on this host`);
    if (probe?.fonts === measured.fonts) out.fonts = asSource(`fonts of a ${other} profile`);
  }
  return out;
}

/**
 * Where the host's rules decide some checks of a REBUILT profile from what its source reported
 * (GATE_RULES.rebuiltChecks), replace those checks.
 */
function againstSource(checks, { bundle, measured, expected, os }) {
  const decide = GATE_RULES[os]?.rebuiltChecks;
  if (!decide || !expected || !measured?.gate) return checks;
  const source = bundle.fingerprint.measured;
  // A drawn screen differs from the source on purpose (rebuildGaps); a shown window showed the computer's screen.
  const comparable = !screenForRebuild(bundle, os).gap && source.mode !== 'visible';
  const decided = decide({
    gate: measured.gate,
    switches: measured.switches ?? null,
    source: comparable ? source.screen ?? null : null,
    window: measured.probe?.window ?? null,
    sourceWindow: comparable ? source.window ?? null : null,
    pin: parseResolution(expected.created.screen_resolution),
    launchArgs: expected.created.launch_args,
    screen: checks.find((c) => c.id === 'screen'),
    osVersion: checks.find((c) => c.id === 'osVersion'),
    wantedVersion: expected.preset.source_platform_version ?? null,
  });
  return checks.map((c) => (decided[c.id] ? { ...c, ...decided[c.id] } : c));
}

/**
 * The noise a rebuilt profile runs with must be its source's, field by field: the same seed where the source had one,
 * none where the source ran without it. The gate's own noise checks are those of a profile with every noise on, so for
 * each seed the bundle recorded they are REPLACED by this one: a rebuild that gained a noise passed them (measured
 * 2026-12-07, out/score/round-29/), and a faithful rebuild without one failed them and lost score points for it.
 * A seed the bundle did not record is not compared; the gate's own check stays for it. No seed value goes into a
 * detail. Every id made here is one profile-score.js already has (it has no noiseExtra:audio_id).
 * @param {{id:string}[]} checks the gate's checks
 * @param {Record<string, number|string|null>|null|undefined} source bundle.noise.seeds
 * @param {Record<string, number|string|null>|null|undefined} now    the rebuilt profile's, read from its process
 */
function sameNoise(checks, source, now) {
  // No check at all means nothing was measured: adding some here would turn that into a verdict.
  if (!checks.length) return checks;
  const recorded = Object.entries(source ?? {});
  const replaced = new Set(recorded.flatMap(([key]) => [`noise:${key}`, `noiseExtra:${key}`]));
  const own = recorded.map(([key, seed]) => {
    const off = seed === null;
    const ok = Boolean(now) && (off ? now[key] == null : now[key] != null && String(now[key]) === String(seed));
    const detail = !now ? `noise(${key}) could not be read from the browser process`
      : off ? `noiseOn(${key}) but the source ran without it` : `noise(${key}) is not the source's`;
    return { id: `${off && key !== 'audio_id' ? 'noiseExtra' : 'noise'}:${key}`, ok, enforced: true, detail };
  });
  return [...checks.filter((c) => !replaced.has(c.id)), ...own];
}

/** One line per check, in a fixed shape the dashboard and the CLI both print. */
const rows = (checks, excuses) => checks.map(({ id, ok, enforced, detail }) => ({
  id, ok, enforced: enforced && (ok || !excuses[id]), detail: ok ? '' : excuses[id] ? `${excuses[id]} (${detail})` : detail,
}));

/**
 * Measure a rebuilt profile with the gate and say pass / fail per check. Never throws, never changes the profile.
 * Run it AFTER the comparison with the source: the comparison reads the stored cookies before any open.
 * @param {import('../adspower/index.js').AdsPower} ads
 * @param {string} profileId the rebuilt profile
 * @param {import('./bundle.js').Bundle} bundle what it was rebuilt from
 * @param {{os?:string, measure?:Function, hostChip?:string}} [options] measure, hostChip: replaced in unit tests only
 * @returns {Promise<{verdict:'pass'|'fail'|'not-measured', passed:number, total:number, fails:string[],
 *   reported:string[], checks:{id:string, ok:boolean, enforced:boolean, detail:string}[], error?:string, at:string}>}
 *   passed / total count the enforced checks
 */
export async function gateRebuilt(ads, profileId, bundle, { os, measure = measureProfile, hostChip } = {}) {
  const at = new Date().toISOString();
  const none = (error) => ({ verdict: 'not-measured', passed: 0, total: 0, fails: [], reported: [], checks: [], error, at });
  let server = null;
  try {
    const host = os ?? detectHostOs();
    if (!bundle?.fingerprint?.measured) return none('the bundle has no measurement of the source: there is nothing to check against');
    if ((await ads.getActive(profileId)).active) return none('the profile is open; close it and compare again');
    server = await startProbeServer();
    // openArgs []: opened exactly as stored, nothing added for the measurement.
    const measured = await measure(ads, profileId, { url: server.url, os: host, headless: true, openArgs: [] });
    // Read after the open: that is when AdsPower learns the exit country.
    const profile = await ads.getProfile(profileId).catch(() => null);
    const expected = expectedOfBundle(bundle, { os: host, country: profile?.ip_country || null });
    // hostLayout null: a rebuild is held to what its source stored, not to what a new profile of this computer declares.
    const result = judge({ os: host, measured, headless: true, hostLayout: null, ...(hostChip ? { hostChip } : {}), ...expected });
    const judged = sameNoise(againstSource(result.checks, { bundle, measured, expected, os: host }), bundle.noise?.seeds, measured?.seeds);
    const checks = rows(judged, excused(bundle, measured ?? {}, host));
    const enforced = checks.filter((c) => c.enforced);
    const fails = enforced.filter((c) => !c.ok).map((c) => c.detail);
    return {
      // No check at all (an empty probe) is a failure, not a pass with nothing to fail.
      verdict: checks.length && !fails.length ? 'pass' : 'fail',
      passed: enforced.filter((c) => c.ok).length,
      total: enforced.length,
      fails: checks.length ? fails : result.fails,
      reported: checks.filter((c) => !c.enforced && !c.ok).map((c) => c.detail),
      checks,
      at,
    };
  } catch (err) {
    return none(err.message);
  } finally {
    await server?.close().catch(() => {});
  }
}
