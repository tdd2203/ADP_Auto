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

/** Throws when `os` is not a supported host OS name. Returns it otherwise. */
export function assertHostOs(os) {
  if (os !== 'windows' && os !== 'mac') {
    const err = new Error(`Unknown host OS ${JSON.stringify(os)}: expected 'windows' or 'mac'`);
    err.code = 'UNSUPPORTED_HOST';
    throw err;
  }
  return os;
}
