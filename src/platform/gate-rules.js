import { parseScreenInfoArg } from './host-screen.js';
import { macUiExpectation } from './mac-presets.js';

// What a page must see on a NEW profile of each host OS. Data and small pure functions only; the verify gate
// (src/browser/adspower/fingerprint-verify.js) walks through them and has no OS branch of its own.
//
// windows: measured on this project's Windows 11 host (2026-12-01, scripts/browser/adspower-gate-measure.mjs).
// mac:     the reference batch script's rules (Apple Silicon), tightened after round 1 on this repository's
//          Apple M4 Max host (2026-12-03, Chrome 155, hidden; out/score/). Shown windows measured the same day.

/** "15.6.1" -> comparable number (major*10000 + minor*100 + patch). */
export function versionNumber(v) {
  const p = String(v ?? '0').split('.').map((n) => Number(n) || 0);
  return (p[0] || 0) * 10000 + (p[1] || 0) * 100 + (p[2] || 0);
}

/**
 * `screen` of FINGERPRINT_PROBE, "width height availWidth availHeight colorDepth devicePixelRatio", under the
 * gate probe's names. null when it is not six numbers.
 */
export function screenOfProbe(text) {
  const n = String(text ?? '').trim().split(/\s+/).map(Number);
  if (n.length !== 6 || !n.every((v) => Number.isFinite(v) && v > 0)) return null;
  const [screenW, screenH, availW, availH, colorDepth, dpr] = n;
  return { screenW, screenH, availW, availH, colorDepth, dpr };
}

/**
 * macOS, a profile REBUILT from a bundle: a failed osVersion names the source's version, and its screen and window
 * must be the ones the source reported, however the source set them.
 * The rules of a new profile only know --screen-info; a source with a pinned screen_resolution and no --screen-info
 * reports dpr 1, no menu bar and no P3 (measured 2026-12-03, round 6), and its faithful rebuild failed them. With a
 * stored scale factor s such a source reports screen = pin / s in JS while CSS keeps the pin, so CSS != JS exactly
 * when s != 1, and the window (still the stored size) is larger than the JS screen (measured, round 7: s 1.5 and 2).
 * The window ("outerWidth outerHeight innerWidth innerHeight") did not move by one pixel between two opens of a
 * source, its export and two opens of its rebuild (round 7, five sources): compared exactly.
 * Pure. Returns only the checks it decides; the others keep the gate's own result.
 * @param {object} args
 * @param {object} args.gate           the gate probe of the rebuilt profile
 * @param {object|null} args.switches  launch switches of its process
 * @param {string|null} args.source    the source's measured `screen`; null when the rebuild's screen is not meant to
 *                                     equal it (drawn) or the source was measured in a shown window
 * @param {string|null} [args.window]  the rebuilt profile's `window`
 * @param {string|null} [args.sourceWindow] the source's, null under the same conditions as `source`
 * @param {[number,number]|null} args.pin  the pinned screen_resolution carried to the rebuilt profile
 * @param {string[]|null} args.launchArgs  the launch args carried to it
 * @param {{ok:boolean, detail:string}|undefined} args.screen  the gate's own `screen` check
 * @param {{ok:boolean, detail:string}|undefined} args.osVersion  the gate's own `osVersion` check
 * @param {string|null} args.wantedVersion  the source's measured platformVersion
 * @returns {Record<string, {ok:boolean, detail:string}>}
 */
export function rebuiltMacChecks(args) {
  const { osVersion, wantedVersion, switches } = args;
  const version = osVersion && !osVersion.ok && wantedVersion
    ? { osVersion: { ok: false, detail: `${osVersion.detail}; expected the source's ${wantedVersion}` } }
    : {};
  // Every Mac rebuild stores --screen-info or a pinned screen, and AdsPower gives a pinned one --window-size
  // (measured, rounds 6 and 7): a process with none of the three was not read, and nothing about it is confirmed.
  const unread = ['screenInfo', 'windowSize', 'scaleFactor'].every((key) => !switches?.[key])
    ? { launchArgs: { ok: false, detail: 'launchArgs unreadable: no --screen-info, --window-size or --force-device-scale-factor was read from the process, nothing can be confirmed' } }
    : {};
  return { ...version, ...rebuiltMacScreen(args), ...unread };
}

/** "--name=value" of the stored launch args, or null. */
const storedArg = (launchArgs, name) => launchArgs?.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;

/**
 * Is the rebuilt window the expected one? The source's own, all four numbers; where that cannot be compared, the
 * outer size a hidden browser takes: the stored --window-size, else the pinned screen.
 */
function windowCheck({ gate, window, sourceWindow, pin, launchArgs }) {
  const four = (text) => (/^[1-9]\d*( [1-9]\d*){3}$/.test(String(text ?? '').trim()) ? String(text).trim() : null);
  const source = four(sourceWindow);
  if (source) return { ok: four(window) === source, detail: `window="${window ?? ''}", expected as the source reported "${source}"` };
  const size = storedArg(launchArgs, 'window-size')?.split(',').map(Number) ?? pin;
  if (!size) return { ok: true, detail: '' };
  return { ok: gate.outerW === size[0] && gate.outerH === size[1], detail: `window outer=${gate.outerW}x${gate.outerH}, expected ${size.join('x')}` };
}

function rebuiltMacScreen(input) {
  const { gate, switches, source, pin, launchArgs, screen } = input;
  const want = screenOfProbe(source);
  const same = !want || Object.entries(want).every(([key, value]) => Number(gate[key]) === value);
  const win = windowCheck(input);
  const seen = `screen=${gate.screenW}x${gate.screenH} dpr=${gate.dpr} css=${gate.cssScreenMatch} cssDpr=${gate.cssDprMatch} ` +
    `avail=${gate.availW}x${gate.availH} colorDepth=${gate.colorDepth} outer=${gate.outerW}x${gate.outerH}`;
  const wanted = want ? `expected as the source reported "${source}"` : `expected the pinned ${pin?.join('x')} (the source's own screen cannot be compared)`;
  if (parseScreenInfoArg(launchArgs)) {
    // The gate's own check already holds the rebuild to the stored args; the source's report is one more condition,
    // and the other stored switches must be on the process too. A scale factor that was not stored must not be there.
    const out = {};
    if (screen && !(same && win.ok)) {
      out.screen = { ok: false, detail: [screen.detail || seen, same ? null : wanted, win.ok ? null : win.detail].filter(Boolean).join('; ') };
    }
    const rows = [['force-device-scale-factor', 'scaleFactor', true], ['screen-info', 'screenInfo', true], ['window-size', 'windowSize', true],
      ['window-position', 'windowPosition', false], ['force-color-profile', 'colorProfile', false], ['blink-settings', 'blinkSettings', false]]
      // AdsPower puts a colour profile and may put a position of its own: held only to what was stored.
      .filter(([name, , always]) => always || storedArg(launchArgs, name) !== null);
    if (rows.some(([name, key]) => (switches?.[key] ?? null) !== storedArg(launchArgs, name))) {
      out.launchArgs = { ok: false, detail: `launchArgs on the process: ${rows.map(([, key]) => `${key}=${JSON.stringify(switches?.[key] ?? null)}`).join(' ')} stored=${launchArgs.join(' ')}` };
    }
    return out;
  }
  if (!pin) return {};
  // The source stored no --screen-info: the rebuilt process must have none, and every screen switch it did store.
  const scale = storedArg(launchArgs, 'force-device-scale-factor');
  const factor = Number(scale ?? 1);
  // The screen in CSS pixels of the pin: what the JS screen times the factor gives, up to the rounding of one pixel.
  const unscaled = [gate.screenW * factor, gate.screenH * factor];
  const sized = want ? same : unscaled.every((v, i) => Math.abs(v - pin[i]) < factor);
  const css = gate.cssScreenMatch === (factor === 1);
  // The window lies inside the screen CSS reports: the JS one at factor 1, else the pin (the JS one is rounded).
  const room = factor === 1 ? unscaled : pin;
  const fits = gate.outerW > 0 && gate.outerH > 0 && gate.outerW <= room[0] && gate.outerH <= room[1];
  const headlessDefault = Math.round(unscaled[0]) === 800 && Math.round(unscaled[1]) === 600;
  // The scale factor must be the stored one, also "none"; a window size the source did not store is AdsPower's own.
  const args = Boolean(switches) && !switches.screenInfo && (switches.scaleFactor ?? null) === scale &&
    (storedArg(launchArgs, 'window-size') === null || switches.windowSize === storedArg(launchArgs, 'window-size'));
  // Without the source's own values the dpr is still known: the stored scale factor, else 1 (a pinned hidden screen).
  const dpr = Boolean(want) || Number(gate.dpr) === factor;
  return {
    screen: {
      ok: css && gate.cssDprMatch === true && sized && dpr && fits && win.ok && !headlessDefault,
      detail: [seen, wanted, factor === 1 ? null : `css=false expected with the scale factor ${scale}`, win.ok ? null : win.detail].filter(Boolean).join('; '),
    },
    launchArgs: {
      ok: args,
      detail: `launchArgs on the process: screenInfo=${JSON.stringify(switches?.screenInfo ?? null)} window=${JSON.stringify(switches?.windowSize ?? null)} ` +
        `scale=${JSON.stringify(switches?.scaleFactor ?? null)} stored=${launchArgs?.join(' ') ?? 'none'} (a source without --screen-info)`,
    },
  };
}

/** AdsPower's replaced SpeechVoices list on macOS has exactly this many entries (reference, measured there). */
export const MAC_FAKE_VOICE_COUNT = 67;

/**
 * Kernel majors whose canvas gives another raster on its FIRST read than on the later ones, with the exact size of
 * that step on the gate probe's drawing: bytes that differ and the largest difference. Only a value measured with
 * the installed Chrome of that major belongs here; a major that is not listed must read the same every time.
 * 158 (2026-12-07, installed Chrome 158.0.8127.108 and AdsPower kernel 158.0.8127.37, noise off and on, this Mac
 * Studio M4 Max; out/score/round-29/): 14 bytes by 1. Another chip or macOS may give other numbers: measure again.
 */
export const MAC_CANVAS_READ_SHIFT = Object.freeze({ 158: Object.freeze({ bytes: 14, maxDelta: 1 }) });

export const GATE_RULES = Object.freeze({
  windows: Object.freeze({
    arch: 'x86',
    bitness: '64',
    uaPlatform: 'Windows',
    navigatorPlatform: 'Win32',
    uaOsToken: /^Windows NT 10\.0; Win64; x64/,
    // Windows 10 reports platformVersion major 1..10, Windows 11 reports 13 or higher; 0, 11 and 12 are
    // values no real Windows sends.
    osVersion: (pv) => {
      const major = Number(String(pv ?? '').split('.')[0]);
      return pv != null && ((major >= 1 && major <= 10) || major >= 13);
    },
    renderer: (renderer, preset) => Boolean(renderer) && renderer === preset?.webgl_config?.unmasked_renderer,
    rendererWanted: (preset) => preset?.webgl_config?.unmasked_renderer ?? null,
    // Every Windows preset must say what its vendor's adapter reports (hardware-presets.js GPU_FAMILY_CAPS).
    gpuCapsRequired: true,
    fullBuild: false, // AdsPower's full version is compared by major only
    hostChipRequired: false,
    storedScreen: false, // the screen comes from screen_resolution
    rebuiltChecks: null, // checks decided differently on a rebuilt profile: none (unchanged on Windows)
    shownScreenFromHost: false,
    cssDprRequired: false,
    p3Required: false,
    screenFromPreset: false,
    headlessDefaultRejected: false,
    // A pinned profile carries --force-device-scale-factor=1, hidden or visible.
    pinnedDpr: 1,
    // An unpinned profile can only be checked against the host's screen; without it 800x600 would pass.
    screenSizeRequired: true,
    launchArgsRequired: true, // on a pinned profile
    // [launch argument, key in readBrowserProcess().switches, label in the gate's message]
    launchSwitches: Object.freeze([['force-device-scale-factor', 'scaleFactor', 'scale'], ['window-size', 'windowSize', 'window']]),
    launchArgsAlways: false,
    hostLayoutRequired: false,
    windowLimit: (gate) => [gate.availW, gate.availH], // not under the taskbar
    windowFitsWhenHidden: true,
    menuBarWhenShown: false,
    // GPU-2D read-back wobbles on this host even with noise off (measured diff1b=4): reported, never fails.
    canvasStableEnforced: false,
    // AdsPower's replaced voice list has no local voice (measured: 22 voices, 0 local).
    voices: (gate) => Number(gate.voicesLocal) > 0,
    ownFonts: (gate) => gate.fontsWindowsOnly,
    foreignFonts: (gate) => gate.fontsMacOnly,
    // The canvas hash wobbles here, the noise seed does not: seeds are the identity.
    identity: ({ seeds }) => ({ canvas: seeds?.canvas_id ?? null, audio: seeds?.audio_id ?? null }),
    identityName: 'Seed',
    seedsRequired: true,
  }),
  mac: Object.freeze({
    arch: 'arm',
    bitness: '64',
    uaPlatform: 'macOS',
    navigatorPlatform: 'MacIntel',
    uaOsToken: /^Macintosh; Intel Mac OS X /,
    // New profile: no older than the chip's first macOS. Rebuilt profile (the preset carries
    // source_platform_version, from the bundle's measurement): exactly the source's version.
    osVersion: (pv, preset) => pv != null && (preset?.source_platform_version
      ? pv === preset.source_platform_version
      : versionNumber(pv) >= versionNumber(preset?.min_os)),
    renderer: (renderer, preset) => Boolean(renderer && preset?.chip && renderer.includes(`${preset.chip},`)),
    rendererWanted: (preset) => preset?.chip ?? null,
    // The UA is pinned to the kernel's build: userAgentData's full version must be exactly it.
    fullBuild: true,
    // AdsPower replaces the GPU label only, so a preset must be the host's own chip.
    hostChipRequired: true,
    // Only chips measured with real Chrome carry gpu_caps (mac-presets.js): checked where present; any other
    // preset is not the host's chip here and fails hostGpu.
    gpuCapsRequired: false,
    // Hidden, the screen is the one the stored --screen-info gives; it must be a screen of the preset's
    // machine. Shown, the window follows the computer.
    storedScreen: true,
    rebuiltChecks: rebuiltMacChecks,
    // Shown (measured 2026-12-03): the page sees the computer's own screen, the same values as real Chrome there.
    shownScreenFromHost: true,
    screenFromPreset: true,
    cssDprRequired: true,
    p3Required: true, // hidden: every preset's screen is a Display P3 panel
    headlessDefaultRejected: true, // 800x600 is no Mac's screen
    pinnedDpr: null,
    screenSizeRequired: true,
    launchArgsRequired: true,
    launchSwitches: Object.freeze([['screen-info', 'screenInfo', 'screenInfo'], ['window-size', 'windowSize', 'window']]),
    // Held to the process only where the profile stores it (profiles made before it have none).
    storedLaunchSwitches: Object.freeze([['disable-blink-features', 'blinkOff', 'blinkOff'], ['blink-settings', 'blinkSettings', 'blinkSettings']]),
    launchArgsAlways: true,
    // A desktop Mac's new profile declares one screen, completed from this computer's monitors (round 19).
    hostLayoutRequired: true,
    // What a computer whose system language is the profile's first language reports: this computer's must not show.
    uiExpectation: macUiExpectation,
    windowLimit: (gate) => [gate.screenW, gate.screenH],
    windowFitsWhenHidden: true,
    menuBarWhenShown: true,
    canvasStableEnforced: true, // the reference's root cause
    canvasReadShift: MAC_CANVAS_READ_SHIFT,
    voices: (gate) => Number(gate.voicesCount) > 0 && Number(gate.voicesCount) !== MAC_FAKE_VOICE_COUNT,
    ownFonts: (gate) => gate.fontsMacOnly,
    foreignFonts: (gate) => gate.fontsWindowsOnly,
    // Rendered values are stable there (what a site sees) AND the seeds are readable (what AdsPower assigned):
    // two profiles may share neither.
    identity: ({ probe, gate, seeds }) => ({
      canvas: probe?.canvas ?? null, audio: gate?.audioA1 ?? null,
      canvasSeed: seeds?.canvas_id ?? null, audioSeed: seeds?.audio_id ?? null,
    }),
    identityName: 'Hash',
    seedsRequired: true,
  }),
});
