// Windows-specific pieces. Everything here was measured on Windows 11 (see CLAUDE.md).
import path from 'node:path';
import { execFile } from 'node:child_process';

export const name = 'windows';

/** Where AdsPower keeps each profile's browser data folder (<root>\<profile_id>_<suffix>). */
export function defaultCacheRoot() {
  return 'C:\\.ADSPOWER_GLOBAL\\cache';
}

/** npm's default global node_modules folder, or null when APPDATA is not set. */
export function globalNodeModulesDir() {
  return process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'node_modules') : null;
}

/**
 * Command line of the open profile's main SunBrowser process, or null when not found.
 * The caller validates profileId (it goes into a PowerShell string).
 */
export function browserProcessCommandLine(profileId) {
  const ps = `Get-CimInstance Win32_Process -Filter "Name='SunBrowser.exe'" | Where-Object { $_.CommandLine -like '*cache\\${profileId}_*' -and $_.CommandLine -notlike '*--type=*' } | Select-Object -First 1 -ExpandProperty CommandLine`;
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(new Error(`could not list SunBrowser processes: ${err.message.split('\n')[0]}`));
      else resolve(stdout.trim() || null);
    });
  });
}
