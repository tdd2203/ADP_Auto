// Verify gate for freshly-created NEW profiles, per HOST OS (the rules are in src/platform/gate-rules.js).
//
// One preset = one real machine. The gate's job is coherence: every value a website can read (Chrome
// version, CPU architecture, OS name and version, core count, memory, GPU in WebGL, GPU in WebGPU,
// screen, fonts, voices, languages) must belong to that ONE machine. A profile with a single value off is
// deleted and re-created (see batch-create.js). The gate has no "light" mode: a missing measurement fails.
//
// Rules are distilled from the reference batch script's `validateProbe` (written for Apple Silicon) and
// re-measured on this project's Windows host (2026-12-01, scripts/browser/adspower-gate-measure.mjs):
//
//   check              windows                                   mac
//   version            kernel === UA === UA-CH === the version   same
//                      created, and that version has a weight
//                      above 0 in the kernel settings (rule 7)
//   arch               x86 / 64                                  arm / 64
//   osIdentity         platform 'Windows', Win32, 'Windows NT'   'macOS', MacIntel, 'Macintosh'
//   osVersion          UA-CH platformVersion is a real Windows   >= the chip's first macOS (preset.min_os)
//                      10 (1-10) or 11 (>= 13) value
//   cores / memory     === preset / === 8                        same
//   renderer           === preset's D3D11 string                 contains the preset's chip name
//   webgpu             adapter vendor === preset.gpu_vendor,     vendor === 'apple'
//                      architecture too where measured
//   gpuCaps            WebGPU subgroup min / max and WebGL       only on a preset with gpu_caps
//                      MAX_VERTEX_UNIFORM_VECTORS === the
//                      preset vendor's (GPU_FAMILY_CAPS)
//   screen             CSS == JS, window inside the available    hidden: CSS == JS only; visible: also
//                      area, size === the pin, dpr 1             window fits and availTop > 0 (menu bar)
//                      (a profile made with 'none': the host's)
//   launchArgs         the stored launch args really reached     not used
//                      the browser process (hidden or visible)
//   canvasStable       REPORTED only (GPU-2D read-back wobbles)  ENFORCED (diff1b 0, sameUrl; noise off:
//                                                                decodedDiff 0)
//   audioStable        two renders equal                         same
//   voices             at least one local voice                  count readable and !== 67
//   fonts              Windows fonts present, no macOS-only      macOS fonts present, no Windows-only
//   languages          exactly the list written on the profile   same
//   timezone           a zone of the proxy's country; Date       same
//                      offsets are that zone's (no country known:
//                      the first part is only reported)
//   noise + dedup      seeds present; canvas/audio SEEDS unique  canvas HASH / audio VALUE unique
import { assertHostOs, GATE_RULES } from '../../platform/index.js';
import { zoneIsInCountry, offsetsOfZone } from './timezones.js';

/** The noise seeds that must exist for a config-E new profile (clientRects is written but unproven). */
export const REQUIRED_NOISE_SEEDS = ['canvas_id', 'webgl_image_id', 'audio_id'];

const parsed = (v) => {
  try {
    return (typeof v === 'string' ? JSON.parse(v) : v) ?? {};
  } catch {
    return {};
  }
};

/** userAgentData values out of a probe: FINGERPRINT_PROBE keeps them as one JSON string (probe.uaData). */
export function uaDataOf(probe) {
  const v = parsed(probe?.uaData);
  return {
    platform: v.platform ?? null,
    platformVersion: v.platformVersion ?? null,
    architecture: v.architecture ?? null,
    bitness: v.bitness ?? null,
    fullVersion: (v.fullVersionList || []).find((e) => /chrom/i.test(e.brand))?.version ?? null,
  };
}

/** The WebGL unmasked renderer / vendor out of a probe (probe.webgl is a JSON string). null when unreadable. */
export const rendererOf = (probe) => parsed(probe?.webgl).renderer ?? null;
export const vendorOf = (probe) => parsed(probe?.webgl).vendor ?? null;

const majorOf = (v) => /(\d+)/.exec(String(v ?? ''))?.[1] ?? null;
/** Chrome major in the UA string. */
export const uaMajorOf = (probe) => /Chrome\/(\d+)/.exec(String(probe?.userAgent ?? ''))?.[1] ?? null;

/** '1920_1080' -> [1920, 1080]; anything else (e.g. 'none') -> null. */
export function parseResolution(res) {
  const m = /^(\d+)_(\d+)$/.exec(String(res ?? ''));
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Versions a NEW profile may run (rule 7): the kernel list entries with a weight above 0. */
export function newProfileVersions(kernelSettings) {
  return (kernelSettings?.versions ?? []).filter((v) => v.weight > 0).map((v) => String(v.version));
}

const j = (v) => JSON.stringify(v ?? null);

/**
 * Check one probed profile against its intended machine. Pure (does NOT mutate `seen`): the caller adds
 * a PASSING profile's identity to `seen` itself (addSeen), so a failed-and-deleted profile never
 * reserves a value.
 *
 * @param {object} args
 * @param {'windows'|'mac'} args.os       host OS (detectHostOs)
 * @param {object} args.probe             FINGERPRINT_PROBE output
 * @param {object} args.gate              GATE_PROBE output
 * @param {string|null} args.kernel       Chrome version the browser process runs (CDP Browser.getVersion)
 * @param {object|null} [args.seeds]      the four noise seeds read from the browser process (Windows)
 * @param {{scaleFactor:string|null, windowSize:string|null}|null} [args.switches] launch switches found on
 *                                        the browser process (readBrowserProcess)
 * @param {object} args.preset            the intended machine (hardware-presets.js)
 * @param {string|number} args.chromeVersion the version the profile was created with
 * @param {string[]} args.allowedVersions versions rule 7 allows for new profiles (newProfileVersions)
 * @param {string[]} args.languages       the languages written on the profile
 * @param {string|null} [args.country]    country of the proxy's exit IP (ISO-3166 alpha-2)
 * @param {{canvas:Set, audio:Set}} [args.seen]  identities already taken by PASSED profiles
 * @param {boolean} [args.headless]       the browser was opened hidden (default true)
 * @param {boolean} [args.noise]          canvas / WebGL-image noise is ON for this profile (default true)
 * @param {string}  [args.screenResolution] the screen_resolution the profile was created with
 * @param {string[]|null} [args.launchArgs] the launch args stored on the profile
 * @param {{width:number, height:number, dpr:number}|null} [args.hostScreen] host screen, for a 'none' profile
 * @returns {{ok:boolean, fails:string[], checks:{id:string, ok:boolean, enforced:boolean, detail:string}[]}}
 *   fails: one short string per ENFORCED check that failed (empty on pass). checks: every check that
 *   ran, enforced or only reported, with what was seen.
 */
export function verifyProfile({
  os, probe, gate, kernel, seeds, switches, preset, chromeVersion, allowedVersions, languages, country, seen,
  headless = true, noise = true, screenResolution, launchArgs, hostScreen,
}) {
  assertHostOs(os);
  const rules = GATE_RULES[os];
  const isObject = (v) => v !== null && typeof v === 'object';
  if (!isObject(probe) || !isObject(gate)) {
    return { ok: false, fails: ['noMeasurement(the probe returned no data)'], checks: [] };
  }
  const checks = [];
  const check = (id, ok, detail, enforced = true) => checks.push({ id, ok: Boolean(ok), enforced, detail });
  const ua = uaDataOf(probe);

  // ---- identity of the browser and the machine ------------------------------------------------
  const want = String(chromeVersion ?? '');
  const allowed = (allowedVersions ?? []).map(String);
  const got = { kernel: majorOf(kernel), ua: uaMajorOf(probe), uaCh: majorOf(ua.fullVersion) };
  check('version', allowed.includes(want) && got.kernel === want && got.ua === want && got.uaCh === want,
    `version kernel=${got.kernel} ua=${got.ua} uaCH=${got.uaCh} created=${want || null} allowed=${allowed.join('/') || 'none'}`);

  check('arch', ua.architecture === rules.arch, `arch=${j(ua.architecture)}!=${rules.arch}`);
  check('bitness', ua.bitness === rules.bitness, `bitness=${j(ua.bitness)}!=${rules.bitness}`);
  check('osIdentity',
    ua.platform === rules.uaPlatform && gate.navigatorPlatform === rules.navigatorPlatform && rules.uaOsToken.test(String(gate.uaOsToken ?? '')),
    `os=${j(ua.platform)}/${j(gate.navigatorPlatform)}/${j(gate.uaOsToken)} is not ${rules.uaPlatform}`);
  check('osVersion', rules.osVersion(ua.platformVersion, preset), `${rules.uaPlatform} platformVersion=${j(ua.platformVersion)}`);

  // ---- one machine: cores, memory, GPU (WebGL and WebGPU) --------------------------------------
  check('cores', Number(probe.hardwareConcurrency) === Number(preset?.hardware_concurrency),
    `cores=${probe.hardwareConcurrency}!=${preset?.hardware_concurrency}`);
  check('memory', Number(probe.deviceMemory) === 8, `deviceMemory=${probe.deviceMemory}!=8`);
  check('renderer', rules.renderer(rendererOf(probe), preset), `renderer=${j(rendererOf(probe))}!=${j(rules.rendererWanted(preset))}`);
  const wantGlVendor = preset?.webgl_config?.unmasked_vendor ?? null;
  check('glVendor', vendorOf(probe) === wantGlVendor, `webglVendor=${j(vendorOf(probe))}!=${j(wantGlVendor)}`);
  // gpu_arch is set only on presets whose WebGPU architecture was measured; then it must match too.
  const archOk = !preset?.gpu_arch || gate.webgpuArch === preset.gpu_arch;
  check('webgpu', gate.webgpuAdapter === true && archOk && String(gate.webgpuVendor ?? '').toLowerCase() === preset?.gpu_vendor,
    `webgpu=${j(gate.webgpuVendor)}/${j(gate.webgpuArch)} adapter=${gate.webgpuAdapter}!=${preset?.gpu_vendor}/${preset?.gpu_arch ?? '*'}`);

  // What the GPU can do must belong to the claimed card's vendor too: AdsPower replaces only the WebGPU label, so on
  // a host whose real adapter is another vendor's the subgroup sizes and the WebGL vertex-uniform maximum give it away.
  const caps = preset?.gpu_caps ?? null;
  if (caps || rules.gpuCapsRequired) {
    const capsOk = Boolean(caps) &&
      gate.webgpuSubgroupMin === caps.subgroup_min && gate.webgpuSubgroupMax === caps.subgroup_max &&
      gate.webglMaxVertexUniformVectors === caps.webgl_max_vertex_uniform_vectors;
    check('gpuCaps', capsOk, caps
      ? `gpuCaps subgroup=${j(gate.webgpuSubgroupMin)}/${j(gate.webgpuSubgroupMax)} webglVertexUniforms=${j(gate.webglMaxVertexUniformVectors)}` +
        ` != ${preset.gpu_vendor} ${caps.subgroup_min}/${caps.subgroup_max} ${caps.webgl_max_vertex_uniform_vectors}`
      : `gpuCaps: preset ${preset?.key ?? '?'} has no capability reference, cannot be checked`);
  }

  // ---- screen ----------------------------------------------------------------------------------
  const pin = parseResolution(screenResolution);
  const [maxW, maxH] = rules.windowLimit(gate);
  const fits = (headless && !rules.windowFitsWhenHidden) ||
    (gate.outerW > 0 && gate.outerH > 0 && gate.outerW <= maxW && gate.outerH <= maxH);
  const size = pin ?? (hostScreen ? [hostScreen.width, hostScreen.height] : null);
  const sizeOk = size === null ? !rules.screenSizeRequired : (gate.screenW === size[0] && gate.screenH === size[1]);
  const wantDpr = pin ? rules.pinnedDpr : (hostScreen?.dpr ?? null);
  const dprOk = wantDpr === null || Number(gate.dpr) === wantDpr;
  const menuBarOk = !rules.menuBarWhenShown || headless || Number(gate.availTop) > 0;
  check('screen', gate.cssScreenMatch === true && fits && sizeOk && dprOk && menuBarOk,
    `screen=${gate.screenW}x${gate.screenH} dpr=${gate.dpr} css=${gate.cssScreenMatch} outer=${gate.outerW}x${gate.outerH} avail=${gate.availW}x${gate.availH} availTop=${gate.availTop}` +
    ` expected=${size ? size.join('x') : rules.screenSizeRequired ? 'unknown, cannot be checked' : 'any'} dpr=${wantDpr ?? 'any'}`);
  if (pin && rules.launchArgsRequired) {
    // Hidden, Chrome reports dpr 1 whatever the args are, so the page alone cannot prove the args are stored.
    const arg = (name) => launchArgs?.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? null;
    const scale = arg('force-device-scale-factor');
    const win = arg('window-size');
    check('launchArgs', scale !== null && win !== null && switches?.scaleFactor === scale && switches?.windowSize === win,
      `launchArgs on the process: scale=${j(switches?.scaleFactor)} window=${j(switches?.windowSize)} stored=${launchArgs?.join(' ') ?? 'none'}`);
  }

  // ---- canvas read-back and audio stability -----------------------------------------------------
  check('canvasStable', gate.canvasDiff1b === 0 && gate.canvasSameUrl === true && (noise || gate.canvasDecodedDiff === 0),
    `canvasInstability(diff1b=${gate.canvasDiff1b},sameUrl=${gate.canvasSameUrl},decodedDiff=${gate.canvasDecodedDiff})`,
    rules.canvasStableEnforced);
  check('audioStable', gate.audioDeterministic === true, `audioNonDeterministic(${gate.audioA1}/${gate.audioA2})`);

  // ---- voices, fonts and languages --------------------------------------------------------------
  check('voices', rules.voices(gate), `voices=${gate.voicesCount} local=${gate.voicesLocal} (replaced list)`);
  const own = rules.ownFonts(gate);
  const foreign = rules.foreignFonts(gate);
  check('fonts', Boolean(own) && !String(own).startsWith('ERR') && foreign === '', `fonts own=${j(own)} foreign=${j(foreign)}`);

  const seenLangs = String(probe.languages ?? '').split(',').filter(Boolean);
  const expected = languages ?? [];
  const stray = seenLangs.filter((l) => !expected.some((e) => e.toLowerCase() === l.toLowerCase()));
  check('languages', expected.length > 0 && seenLangs.join(',') === expected.join(','),
    !expected.length
      ? `languages=${j(probe.languages)}: no expected list, cannot be checked`
      : `languages=${j(probe.languages)}!=${expected.join(',')}${stray.length ? ` stray: ${stray.join(',')}` : ''}`);
  // The zone must be one of the proxy's country and Date must agree with it. Without a country (explicit languages
  // only) the first part cannot be checked: reported. A country without known zones (a typo) fails.
  const offsets = offsetsOfZone(gate.timezone);
  check('timezoneOffset', offsets !== null && gate.tzOffsets === offsets,
    `timezone=${j(gate.timezone)} Date offsets=${j(gate.tzOffsets)}!=${offsets}`);
  const inCountry = zoneIsInCountry(gate.timezone, country);
  check('timezone', inCountry === true,
    inCountry === null ? `timezone=${j(gate.timezone)}: country ${j(country)} unknown, cannot be checked` : `timezone=${j(gate.timezone)} is not in ${country}`,
    Boolean(country));

  // ---- noise and "no two profiles are the same device" -----------------------------------------
  if (rules.seedsRequired && noise) {
    for (const key of REQUIRED_NOISE_SEEDS) {
      check(`noise:${key}`, seeds?.[key] !== null && seeds?.[key] !== undefined, `noiseOff(${key})`);
    }
  }
  if (seen) {
    const id = rules.identity({ probe, gate, seeds });
    const name = rules.identityName;
    // With canvas noise off every profile renders the same canvas, so only audio can tell devices apart.
    // An identity that could not be read cannot be told apart from another device's.
    if (noise && id.canvas == null) check('dedupCanvas', false, `noCanvas${name}`);
    if (noise && id.audio == null) check('dedupAudio', false, `noAudio${name}`);
    if (noise && id.canvas != null && seen.canvas.has(id.canvas)) check('dedupCanvas', false, `duplicateCanvas${name}(${id.canvas})`);
    if (id.audio != null && seen.audio.has(id.audio)) check('dedupAudio', false, `duplicateAudio${name}(${id.audio})`);
  }

  const fails = checks.filter((c) => c.enforced && !c.ok).map((c) => c.detail);
  return { ok: fails.length === 0, fails, checks };
}

/** The identity a passed profile reserves in the batch: seeds on Windows, rendered values on macOS. */
export function identityOf({ os, probe, gate, seeds }) {
  assertHostOs(os);
  return GATE_RULES[os].identity({ probe, gate, seeds });
}

/** A fresh dedup set for a batch: { canvas:Set, audio:Set }. Add a PASSED profile with addSeen. */
export function newSeen() {
  return { canvas: new Set(), audio: new Set() };
}

/** Record a passed profile's identityOf() result so later profiles in the batch dedup against it. */
export function addSeen(seen, id) {
  if (id?.canvas != null) seen.canvas.add(id.canvas);
  if (id?.audio != null) seen.audio.add(id.audio);
  return seen;
}
