// Verify gate for freshly-created NEW profiles, per HOST OS (host-os.js decides which rules run).
//
// One preset = one real machine. The gate's job is coherence: every value a website can read (Chrome
// version, CPU architecture, OS name and version, core count, memory, GPU in WebGL, GPU in WebGPU,
// screen, fonts, voices) must belong to that ONE machine. A profile with a single value off is deleted
// and re-created (see batch-create.js).
//
// Rules are distilled from the reference batch script's `validateProbe` (written for Apple Silicon) and
// re-measured on this project's Windows host (2026-12-01, scripts/adspower-gate-measure.mjs). Where the
// two hosts differ the rule differs, and the table below is the single place that says how:
//
//   check              windows                                   mac
//   version            UA major === UA-CH major === kernel       same
//   arch               x86 / 64                                  arm / 64
//   osIdentity         platform 'Windows', Win32, 'Windows NT'   'macOS', MacIntel, 'Macintosh'
//   osVersion          UA-CH platformVersion is a real Windows   >= the chip's first macOS (preset.min_os)
//                      10 (1-10) or 11 (>= 13) value
//   cores / memory     === preset / === 8                        same
//   renderer           === preset's D3D11 string                 contains the preset's chip name
//   webgpu             adapter vendor === preset.gpu_vendor      vendor === 'apple'
//   screen             CSS == JS, window fits the screen,        hidden: CSS == JS only (reference);
//                      screen and dpr === the host's (profiles   visible: also window fits and availTop > 0
//                      follow the computer, host-screen.js)     (menu bar)
//   canvasStable       REPORTED, never fails: GPU-2D read-back   ENFORCED (diff1b 0, sameUrl; noise off:
//                      wobbles on this host even with noise      decodedDiff 0) — the reference's root cause
//                      off (measured diff1b=4)
//   audioStable        two renders equal                         same
//   voices             at least one local voice (AdsPower's      count readable and !== 67 (AdsPower's
//                      replaced list has none; measured)         fake list)
//   fonts              Windows fonts present, no macOS-only      macOS fonts present, no Windows-only
//   noise + dedup      seeds present; canvas/audio SEEDS unique  canvas HASH / audio VALUE unique (stable
//                      (hash wobbles here, the seed does not)    there); seeds are not readable on macOS
//
// The Mac column is the reference's; it has NOT been measured from this repository (no Mac host yet).

import { assertHostOs } from './host-os.js';

/** architecture / bitness a real machine of each host OS reports via navigator.userAgentData. */
export const WINDOWS_ARCH = 'x86';
export const WINDOWS_BITNESS = '64';
export const MAC_ARCH = 'arm';
export const MAC_BITNESS = '64';

/** The noise seeds that must exist for a config-E new profile (clientRects is written but unproven). */
export const REQUIRED_NOISE_SEEDS = ['canvas_id', 'webgl_image_id', 'audio_id'];

/** AdsPower's replaced SpeechVoices list on macOS has exactly this many entries (reference, measured there). */
export const MAC_FAKE_VOICE_COUNT = 67;

/** The WebGL unmasked renderer string out of a probe (probe.webgl is a JSON string). null on error. */
export function rendererOf(probe) {
  try {
    const w = typeof probe?.webgl === 'string' ? JSON.parse(probe.webgl) : probe?.webgl;
    return w?.renderer ?? null;
  } catch {
    return null;
  }
}

/** The WebGL unmasked vendor out of a probe; undefined when the probe carries none (older fixtures). */
export function vendorOf(probe) {
  try {
    const w = typeof probe?.webgl === 'string' ? JSON.parse(probe.webgl) : probe?.webgl;
    return w && 'vendor' in w ? w.vendor : undefined;
  } catch {
    return undefined;
  }
}

/** The Chrome major version a probe reports (from the UA string, then the UA-CH full version). */
export function probeChromeMajor(probe) {
  const fromUa = /Chrome\/(\d+)/.exec(String(probe?.userAgent ?? ''))?.[1];
  if (fromUa) return fromUa;
  return /(\d+)/.exec(String(probe?.uaFullVersion ?? ''))?.[1] ?? null;
}

/** "15.6.1" -> comparable number (major*10000 + minor*100 + patch). */
export function versionNumber(v) {
  const p = String(v ?? '0').split('.').map((n) => Number(n) || 0);
  return (p[0] || 0) * 10000 + (p[1] || 0) * 100 + (p[2] || 0);
}

/** '1920_1080' -> [1920, 1080]; anything else (e.g. 'none') -> null. */
export function parseResolution(res) {
  const m = /^(\d+)_(\d+)$/.exec(String(res ?? ''));
  return m ? [Number(m[1]), Number(m[2])] : null;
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
 * @param {object} [args.gate]            GATE_PROBE output; when absent only the checks FINGERPRINT_PROBE
 *                                        can answer run (version, arch, cores, memory, renderer, noise)
 * @param {object|null} [args.seeds]      the four noise seeds read from the browser process (Windows)
 * @param {object} args.preset            the intended machine (hardware-presets.js)
 * @param {string|number} args.chromeVersion expected Chrome major, e.g. '155'
 * @param {{canvas:Set, audio:Set}} [args.seen]  identities already taken by PASSED profiles
 * @param {boolean} [args.headless]       the browser was opened hidden (default true)
 * @param {boolean} [args.noise]          canvas / WebGL-image noise is ON for this profile (default true)
 * @param {string}  [args.screenResolution] the screen_resolution the profile was created with
 * @param {string[]} [args.languages]     the languages pinned on the profile, if any
 * @param {{width:number, height:number, dpr:number}} [args.hostScreen] the host's screen (host-screen.js)
 * @param {string} [args.expectedArch]    override (default per OS)
 * @param {string} [args.expectedBitness] override (default per OS)
 * @returns {{ok:boolean, fails:string[], checks:{id:string, ok:boolean, enforced:boolean, detail:string}[]}}
 *   fails: one short string per ENFORCED check that failed (empty on pass). checks: every check that
 *   ran, enforced or only reported, with what was seen.
 */
export function verifyProfile({
  os, probe, gate, seeds, preset, chromeVersion, seen, headless = true, noise = true,
  screenResolution, languages, hostScreen, expectedArch, expectedBitness,
}) {
  assertHostOs(os);
  const mac = os === 'mac';
  const checks = [];
  const check = (id, ok, detail, enforced = true) => checks.push({ id, ok: Boolean(ok), enforced, detail });

  // ---- identity of the browser and the machine ------------------------------------------------
  const uaMajor = probeChromeMajor(probe);
  const chMajor = /^(\d+)/.exec(String(probe?.uaFullVersion ?? ''))?.[1] ?? null;
  // UA-CH is absent outside a secure context; then only the UA string is compared (as before).
  const versionOk = uaMajor === String(chromeVersion) && (chMajor === null || chMajor === String(chromeVersion));
  check('version', versionOk, `version=${uaMajor}${chMajor && chMajor !== uaMajor ? `/${chMajor}` : ''}!=${chromeVersion}`);

  const arch = expectedArch ?? (mac ? MAC_ARCH : WINDOWS_ARCH);
  const bits = expectedBitness ?? (mac ? MAC_BITNESS : WINDOWS_BITNESS);
  check('arch', probe?.architecture === arch, `arch=${j(probe?.architecture)}!=${arch}`);
  check('bitness', probe?.bitness === bits, `bitness=${j(probe?.bitness)}!=${bits}`);

  if (gate) {
    const wantPlatform = mac ? 'macOS' : 'Windows';
    const wantNav = mac ? 'MacIntel' : 'Win32';
    const wantToken = mac ? /^Macintosh; Intel Mac OS X / : /^Windows NT 10\.0; Win64; x64/;
    const idOk = probe?.uaPlatform === wantPlatform && gate.navigatorPlatform === wantNav && wantToken.test(String(gate.uaOsToken ?? ''));
    check('osIdentity', idOk, `os=${j(probe?.uaPlatform)}/${j(gate.navigatorPlatform)}/${j(gate.uaOsToken)} is not ${wantPlatform}`);

    const pv = probe?.uaPlatformVersion;
    if (mac) {
      check('osVersion', pv != null && versionNumber(pv) >= versionNumber(preset?.min_os), `macOS=${pv}<${preset?.min_os}`);
    } else {
      // Windows 10 reports platformVersion major 1..10, Windows 11 reports 13 or higher; 0, 11 and 12 are
      // values no real Windows sends.
      const major = Number(String(pv ?? '').split('.')[0]);
      check('osVersion', pv != null && ((major >= 1 && major <= 10) || major >= 13), `windowsPlatformVersion=${j(pv)}`);
    }
  }

  // ---- one machine: cores, memory, GPU (WebGL and WebGPU) --------------------------------------
  check('cores', Number(probe?.hardwareConcurrency) === Number(preset?.hardware_concurrency),
    `cores=${probe?.hardwareConcurrency}!=${preset?.hardware_concurrency}`);
  check('memory', Number(probe?.deviceMemory) === 8, `deviceMemory=${probe?.deviceMemory}!=8`);

  const renderer = rendererOf(probe);
  const wantRenderer = preset?.webgl_config?.unmasked_renderer ?? null;
  const rendererOk = mac
    ? Boolean(renderer && preset?.chip && renderer.includes(`${preset.chip},`))
    : Boolean(renderer && (!wantRenderer || renderer === wantRenderer));
  check('renderer', rendererOk, `renderer=${j(renderer)}!=${j(mac ? preset?.chip : wantRenderer)}`);
  const glVendor = vendorOf(probe);
  const wantGlVendor = preset?.webgl_config?.unmasked_vendor ?? null;
  if (glVendor !== undefined) check('glVendor', !wantGlVendor || glVendor === wantGlVendor, `webglVendor=${j(glVendor)}!=${j(wantGlVendor)}`);

  if (gate) {
    const wantVendor = preset?.gpu_vendor ?? (mac ? 'apple' : null);
    // gpu_arch is set only on presets whose WebGPU architecture was measured; then it must match too.
    const archOk = !preset?.gpu_arch || gate.webgpuArch === preset.gpu_arch;
    const gpuOk = gate.webgpuAdapter === true && archOk && (!wantVendor || String(gate.webgpuVendor ?? '').toLowerCase() === wantVendor);
    check('webgpu', gpuOk, `webgpu=${j(gate.webgpuVendor)}/${j(gate.webgpuArch)} adapter=${gate.webgpuAdapter}!=${wantVendor}`);

    // ---- screen ------------------------------------------------------------------------------
    // macOS hidden: the reference enforces only CSS == JS there (a hidden browser has no real screen and
    // nothing here gives it one; unmeasured from this repository), so window-fits applies to Windows and
    // to visible macOS windows only.
    const fits = (mac && headless) || (gate.outerW <= gate.screenW && gate.outerH <= gate.screenH);
    // The screen the page must see: the pinned size, or - when the profile follows the computer and the
    // host screen is known (Windows) - the host's own screen, hidden or visible alike.
    const pinned = parseResolution(screenResolution) ?? (hostScreen ? [hostScreen.width, hostScreen.height] : null);
    const sizeOk = !pinned || (gate.screenW === pinned[0] && gate.screenH === pinned[1]);
    const dprOk = !hostScreen || Boolean(parseResolution(screenResolution)) || Number(gate.dpr) === hostScreen.dpr;
    const menuBarOk = !mac || headless || Number(gate.availTop) > 0; // hidden: no physical menu bar
    check('screen', gate.cssScreenMatch === true && fits && sizeOk && dprOk && menuBarOk,
      `screen=${gate.screenW}x${gate.screenH} dpr=${gate.dpr} css=${gate.cssScreenMatch} outer=${gate.outerW}x${gate.outerH} availTop=${gate.availTop}` +
      (pinned ? ` expected=${pinned.join('x')}` : ''));

    // ---- canvas read-back stability -----------------------------------------------------------
    const stable = gate.canvasDiff1b === 0 && gate.canvasSameUrl === true && (noise || gate.canvasDecodedDiff === 0);
    check('canvasStable', stable,
      `canvasInstability(diff1b=${gate.canvasDiff1b},sameUrl=${gate.canvasSameUrl},decodedDiff=${gate.canvasDecodedDiff})`,
      mac); // Windows: reported only (measured unstable with noise off on this host)

    check('audioStable', gate.audioDeterministic === true, `audioNonDeterministic(${gate.audioA1}/${gate.audioA2})`);

    // ---- voices and fonts belong to this OS --------------------------------------------------------
    // Windows: AdsPower's replaced list has no local voice (measured). macOS: the reference's rule is the
    // fixed fake count only (local voices on macOS are unmeasured from this repository, so not a rule).
    const voicesOk = mac
      ? Number(gate.voicesCount) > 0 && Number(gate.voicesCount) !== MAC_FAKE_VOICE_COUNT
      : Number(gate.voicesLocal) > 0;
    check('voices', voicesOk, `voices=${gate.voicesCount} local=${gate.voicesLocal} (replaced list)`);

    const own = mac ? gate.fontsMacOnly : gate.fontsWindowsOnly;
    const foreign = mac ? gate.fontsWindowsOnly : gate.fontsMacOnly;
    check('fonts', Boolean(own) && !foreign, `fonts own=${j(own)} foreign=${j(foreign)}`);

    if (languages?.length) {
      check('languages', String(probe?.languages ?? '') === languages.join(','), `languages=${j(probe?.languages)}!=${languages.join(',')}`);
    } else {
      // No country was given for this row, so nothing was pinned and AdsPower's by-IP list stays (it can
      // inject a stray language, measured: fr-FR on a VN proxy). Reported so it is never silent.
      check('languages', false, `languagesNotPinned(${probe?.languages})`, false);
    }
    check('timezone', true, `timezone=${gate.timezone}`, false);
  }

  // ---- noise and "no two profiles are the same device" -----------------------------------------
  if (mac) {
    // Seeds are read from the Windows process list; on macOS the rendered values are stable, so they
    // are the identity (as in the reference).
    const audioKey = gate?.audioA1 ?? null;
    if (noise && seen && probe?.canvas != null && seen.canvas?.has(probe.canvas)) check('dedupCanvas', false, `duplicateCanvasHash(${probe.canvas})`);
    if (seen && audioKey != null && seen.audio?.has(audioKey)) check('dedupAudio', false, `duplicateAudioHash(${audioKey})`);
  } else {
    if (noise) {
      for (const key of REQUIRED_NOISE_SEEDS) {
        const present = seeds?.[key] !== null && seeds?.[key] !== undefined;
        check(`noise:${key}`, present, `noiseOff(${key})`);
      }
    }
    if (seen) {
      if (seeds?.canvas_id != null && seen.canvas?.has(seeds.canvas_id)) check('dedupCanvas', false, `duplicateCanvasSeed(${seeds.canvas_id})`);
      if (seeds?.audio_id != null && seen.audio?.has(seeds.audio_id)) check('dedupAudio', false, `duplicateAudioSeed(${seeds.audio_id})`);
    }
  }

  const fails = checks.filter((c) => c.enforced && !c.ok).map((c) => c.detail);
  return { ok: fails.length === 0, fails, checks };
}

/**
 * The Windows gate with only FINGERPRINT_PROBE data (no GATE_PROBE): version, arch, cores, memory,
 * renderer, noise seeds, dedup. Kept for callers that probe a page without a secure context.
 * @returns {{ok:boolean, fails:string[]}}
 */
export function verifyWindowsProfile(args) {
  const { ok, fails } = verifyProfile({ ...args, os: 'windows' });
  return { ok, fails };
}

/** The identity a passed profile reserves in the batch: seeds on Windows, rendered values on macOS. */
export function identityOf({ os, probe, gate, seeds }) {
  if (os === 'mac') return { canvas: probe?.canvas ?? null, audio: gate?.audioA1 ?? null };
  return { canvas: seeds?.canvas_id ?? null, audio: seeds?.audio_id ?? null };
}

/** A fresh dedup set for a batch: { canvas:Set, audio:Set }. Add a PASSED profile with addSeen. */
export function newSeen() {
  return { canvas: new Set(), audio: new Set() };
}

/**
 * Record a passed profile so later profiles in the batch dedup against it. Accepts either the noise
 * seeds ({canvas_id, audio_id}) or an identityOf() result ({canvas, audio}).
 */
export function addSeen(seen, id) {
  const canvas = id?.canvas_id ?? id?.canvas;
  const audio = id?.audio_id ?? id?.audio;
  if (canvas != null) seen.canvas.add(canvas);
  if (audio != null) seen.audio.add(audio);
  return seen;
}
