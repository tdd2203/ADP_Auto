// macOS-specific pieces. Run on a Mac (Apple M4 Max, macOS 27, 2026-12-03): browserProcessCommandLine,
// hostGpuChip, kernelBuild, realChromePath. defaultCacheRoot / globalNodeModulesDir / readHostScreen: not measured.
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseMacDisplays } from './host-screen.js';
import { macFormOf } from './mac-presets.js';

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
 * Measured on macOS 2026-12-03: the command line contains "cache/<profile_id>_" as on Windows.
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

let chip;
/** The GPU chip of this Mac as system_profiler names it, e.g. "Apple M4 Max". Throws when it cannot be read. */
export function hostGpuChip() {
  if (chip) return chip;
  const out = execFileSync('/usr/sbin/system_profiler', ['SPDisplaysDataType', '-json'], { encoding: 'utf8', timeout: 30_000 });
  const found = (JSON.parse(out).SPDisplaysDataType ?? []).map((g) => g.sppci_model).find((m) => /^Apple M\d/.test(String(m)));
  if (!found) throw new Error('hostGpuChip: system_profiler reports no Apple GPU');
  chip = found;
  return chip;
}

let form;
/**
 * 'desktop' or 'laptop' from the machine name macOS reports (measured 2026-12-03 on this host: "Mac Studio"); null for
 * an unknown name. Throws when it cannot be read.
 */
export function hostFormFactor() {
  if (form !== undefined) return form;
  const out = execFileSync('/usr/sbin/system_profiler', ['SPHardwareDataType', '-json'], { encoding: 'utf8', timeout: 30_000 });
  const name = JSON.parse(out).SPHardwareDataType?.[0]?.machine_name;
  if (!name) throw new Error('hostFormFactor: system_profiler reports no machine name');
  form = macFormOf(name);
  return form;
}

/** This Mac's displays (logical size, dpr), read each time: monitors can be plugged in or out. */
export function hostDisplays() {
  return parseMacDisplays(JSON.parse(execFileSync('/usr/sbin/system_profiler', ['SPDisplaysDataType', '-json'], { encoding: 'utf8', timeout: 30_000 })));
}

/**
 * Full build of a downloaded AdsPower Chrome kernel ("155.0.8059.40"), read from the framework's version folder.
 * null when that kernel is not on disk. root: AdsPower's kernel folder.
 */
export function kernelBuild(version, root = path.join(os.homedir(), 'Library', 'Application Support', 'adspower_global', 'cwd_global')) {
  if (!/^\d+$/.test(String(version))) return null;
  const dir = path.join(root, `chrome_${version}`, 'SunBrowser.app', 'Contents', 'Frameworks', 'SunBrowser Framework.framework', 'Versions');
  try {
    return fs.readdirSync(dir).find((n) => new RegExp(`^${version}\\.\\d+\\.\\d+\\.\\d+$`).test(n)) ?? null;
  } catch {
    return null;
  }
}

/** The installed Google Chrome (the reference real browser of the measurement scripts). */
export function realChromePath() {
  return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
}
