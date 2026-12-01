// macOS-specific pieces. NOTHING here has been run on a Mac yet (written 2026-12-01 on Windows):
// measure each function on macOS before relying on it, then record the result in CLAUDE.md.
import { execFile } from 'node:child_process';

export const name = 'macos';

/**
 * AdsPower's cache root on macOS has not been measured, so there is no default:
 * set ADS_CACHE_DIR in .env. Returning a guessed path would make backups silently miss the data.
 */
export function defaultCacheRoot() {
  return null;
}

/** No fixed location on macOS: the caller falls back to `npm root -g`. */
export function globalNodeModulesDir() {
  return null;
}

/**
 * Command line of the open profile's main browser process, or null when not found.
 * Unverified on macOS: assumes the process command line contains "cache/<profile_id>_" like on Windows.
 */
export function browserProcessCommandLine(profileId) {
  return new Promise((resolve, reject) => {
    execFile('ps', ['-axww', '-o', 'command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(new Error(`could not list browser processes: ${err.message.split('\n')[0]}`));
      const line = stdout.split('\n').find((l) => l.includes(`cache/${profileId}_`) && !l.includes('--type='));
      resolve(line?.trim() || null);
    });
  });
}

/** Not known on macOS: the gate keeps the reference behaviour there (--window-size only). */
export async function readHostScreen() {
  return null;
}
