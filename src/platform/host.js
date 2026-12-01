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
 *                 (owner 2026-12-01, Windows); 'none' = follow the computer (macOS: a pinned size breaks
 *                 on Retina, from the reference guide, not measured here)
 *   seeds         the noise seeds can be read from the browser process
 *   cleanNoise    noise mode 'clean' (canvas / WebGL-image noise off) may be used
 */
export const HOST_TRAITS = Object.freeze({
  windows: Object.freeze({ screen: 'pinned', seeds: true, cleanNoise: false }),
  mac: Object.freeze({ screen: 'none', seeds: false, cleanNoise: true }),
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
