// What a page must see on a NEW profile of each host OS. Data and small pure functions only; the verify gate
// (src/browser/adspower/fingerprint-verify.js) walks through them and has no OS branch of its own.
//
// windows: measured on this project's Windows 11 host (2026-12-01, scripts/browser/adspower-gate-measure.mjs).
// mac:     the reference batch script's rules (Apple Silicon); NOT measured from this repository.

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
    // A pinned profile carries --force-device-scale-factor=1, hidden or visible.
    pinnedDpr: 1,
    // An unpinned profile can only be checked against the host's screen; without it 800x600 would pass.
    screenSizeRequired: true,
    launchArgsRequired: true, // on a pinned profile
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
    // Not measured on a Mac: checked only on a preset that carries gpu_caps.
    gpuCapsRequired: false,
    pinnedDpr: null,
    screenSizeRequired: false,
    launchArgsRequired: false,
    windowLimit: (gate) => [gate.screenW, gate.screenH],
    // The reference enforces only CSS == JS while hidden (no real screen there).
    windowFitsWhenHidden: false,
    menuBarWhenShown: true,
    canvasStableEnforced: true, // the reference's root cause
    voices: (gate) => Number(gate.voicesCount) > 0 && Number(gate.voicesCount) !== MAC_FAKE_VOICE_COUNT,
    ownFonts: (gate) => gate.fontsMacOnly,
    foreignFonts: (gate) => gate.fontsWindowsOnly,
    // Rendered values are stable there and the seeds are not readable.
    identity: ({ probe, gate }) => ({ canvas: probe?.canvas ?? null, audio: gate?.audioA1 ?? null }),
    identityName: 'Hash',
    seedsRequired: false,
  }),
});
