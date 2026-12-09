// Which machine is this tool running on? Decided at RUN TIME, never configured by hand: a profile has
// to imitate the kind of machine it really runs on (a Mac host imitating Windows leaks macOS fonts,
// voices and screen geometry, and the other way round), so presets and gate rules are chosen from
// the host.
//
//   win32  + x64    -> 'windows'  (profiles are Windows x64 PCs: architecture 'x86', bitness '64')
//   darwin + arm64  -> 'mac'      (profiles are Apple Silicon Macs: architecture 'arm')
//   anything else   -> refused. Intel Macs, ARM Windows and Linux have no preset table and no measured
//                      gate rules; guessing would produce profiles nobody has verified.

/** @typedef {'windows'|'mac'} HostOs */

export const HOST_OS_LABEL = { windows: 'Windows x64', mac: 'macOS Apple Silicon' };

/**
 * @param {{platform?:string, arch?:string}} [env] defaults to this process (injectable for tests)
 * @returns {HostOs}
 * @throws {Error} err.code = 'UNSUPPORTED_HOST' for any other platform / CPU
 */
export function detectHostOs({ platform = process.platform, arch = process.arch } = {}) {
  if (platform === 'win32' && arch === 'x64') return 'windows';
  if (platform === 'darwin' && arch === 'arm64') return 'mac';
  const err = new Error(
    `Unsupported host ${platform}/${arch}: profiles can be created and verified only on Windows x64 or macOS Apple Silicon (arm64). ` +
    'There are no hardware presets or measured gate rules for this machine.',
  );
  err.code = 'UNSUPPORTED_HOST';
  throw err;
}

/**
 * What differs between the two hosts when a NEW profile is created and measured:
 *   screen        'pinned' = screen_resolution from the preset's pool + launch_args stored on the profile
 *                 (owner 2026-12-01, Windows); 'screen-info' = screen_resolution 'none' + stored launch_args
 *                 that give a hidden browser a screen of the preset's machine (macOS, mac-presets.js)
 *   seeds         the noise seeds can be read from the browser process (macOS: measured 2026-12-03)
 *   cleanNoise    noise mode 'clean' (canvas / WebGL-image noise off) may be used
 *                 and is the default of a new profile; Windows too since the owner's decision 2026-12-10 ("canvas
 *                 mặc định tắt", fewer than 10 accounts per platform), not yet measured on a Windows host
 *   middleNoise   noise mode 'middle' (canvas + audio on, WebGL-image + clientRects off) may be used; it is the
 *                 default of a new profile where true (measured on macOS only, rounds 20-24; Windows: refused, default stays batch)
 *   pinBuild      a new profile's User-Agent is pinned to the kernel's full build
 *   clientHints   a new profile's client hints are written after create
 *   memoryValues  measured navigator.deviceMemory values a rebuild copies into device_memory. Mac: AdsPower took
 *                 16 and 32 on kernel 155 and the page reported them (measured 2026-12-03). Windows: not measured.
 *   rebuildMemoryFromSource  the gate on a rebuilt profile wants the source's measured deviceMemory, not the value of
 *                 the preset its card matches. Off on Windows (unchanged there).
 *   rebuildNeedsMeasurement  a profile may be built only from a bundle that carries a measurement of its source
 *                 (macOS: without one the new profile reports the headless defaults; measured 2026-12-03)
 *   ratioDraw     a new profile's machine and OS version are drawn by ratio from a ledger (machine-draw.js),
 *                 else each profile is an independent weighted draw
 */
export const HOST_TRAITS = Object.freeze({
  windows: Object.freeze({ screen: 'pinned', seeds: true, cleanNoise: true, middleNoise: false, pinBuild: false, clientHints: false, rebuildNeedsMeasurement: false, rebuildMemoryFromSource: false, ratioDraw: false, memoryValues: Object.freeze(['2', '4', '6', '8']) }),
  mac: Object.freeze({ screen: 'screen-info', seeds: true, cleanNoise: true, middleNoise: true, pinBuild: true, clientHints: true, rebuildNeedsMeasurement: true, rebuildMemoryFromSource: true, ratioDraw: true, memoryValues: Object.freeze(['2', '4', '6', '8', '16', '32']) }),
});

/** Throws when `os` is not a supported host OS name. Returns it otherwise. */
export function assertHostOs(os) {
  if (os !== 'windows' && os !== 'mac') {
    const err = new Error(`Unknown host OS ${JSON.stringify(os)}: expected 'windows' or 'mac'`);
    err.code = 'UNSUPPORTED_HOST';
    throw err;
  }
  return os;
}
