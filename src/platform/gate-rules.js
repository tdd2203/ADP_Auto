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

/** AdsPower's replaced SpeechVoices list on macOS has exactly this many entries (reference, measured there). */
export const MAC_FAKE_VOICE_COUNT = 67;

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
    osVersion: (pv, preset) => pv != null && versionNumber(pv) >= versionNumber(preset?.min_os),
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
    launchArgsAlways: true,
    windowLimit: (gate) => [gate.screenW, gate.screenH],
    windowFitsWhenHidden: true,
    menuBarWhenShown: true,
    canvasStableEnforced: true, // the reference's root cause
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
