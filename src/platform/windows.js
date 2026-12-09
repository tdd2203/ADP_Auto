// Windows-specific pieces. Everything here was measured on Windows 11 (see CLAUDE.md).
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { describeScreen } from './host-screen.js';
import { parseVideoControllers, singleGpuVendor } from './gpu-vendor.js';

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

let hostScreen = null;

/**
 * This computer's primary screen (cached for the process). Throws when the numbers make no sense
 * (e.g. several monitors with different modes) instead of guessing.
 * @returns {Promise<ReturnType<typeof describeScreen>>}
 */
export async function readHostScreen() {
  if (hostScreen) return hostScreen;
  const script =
    'Add-Type -AssemblyName System.Windows.Forms; $s=[System.Windows.Forms.Screen]::PrimaryScreen; ' +
    '$v=Get-CimInstance Win32_VideoController | Where-Object { $_.CurrentHorizontalResolution } | Select-Object -First 1; ' +
    '"$($s.Bounds.Width) $($s.Bounds.Height) $($s.WorkingArea.Height) $($v.CurrentHorizontalResolution) $($v.CurrentVerticalResolution)"';
  const out = await new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }, (err, stdout) => {
      if (err) reject(new Error(`could not read the host screen: ${err.message.split('\n')[0]}`));
      else resolve(stdout.trim());
    });
  });
  const [logicalW, logicalH, workH, physW, physH] = out.split(/\s+/).map(Number);
  hostScreen = describeScreen({ logicalW, logicalH, workH, physW, physH });
  return hostScreen;
}

/** Not used on Windows: the presets are narrowed by GPU vendor instead (hostGpuVendor, hardware-presets.js). */
export function hostGpuChip() {
  return null;
}

let gpuVendor;
/**
 * The GPU vendor of this PC ('intel' | 'nvidia' | 'amd') from the PCI vendor id of its display adapters
 * (gpu-vendor.js), read once per process. null when it cannot be said without guessing: several vendors (hybrid
 * laptop), only virtual / basic adapters, another vendor, or the command failed. Never throws.
 */
export function hostGpuVendor() {
  if (gpuVendor !== undefined) return gpuVendor;
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_VideoController | Select-Object Name, PNPDeviceID | ConvertTo-Json -Compress'],
    { encoding: 'utf8', windowsHide: true, timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] });
    gpuVendor = singleGpuVendor(parseVideoControllers(out));
  } catch {
    gpuVendor = null;
  }
  return gpuVendor;
}

/** Not read on Windows: its presets are not narrowed by form factor. */
export function hostFormFactor() {
  return null;
}

/** Not measured on Windows: new profiles keep the build AdsPower draws there. */
export function kernelBuild() {
  return null;
}

/** The monitor layout a new profile declares: a macOS feature (mac-presets.js). Not read on Windows. */
export function hostMonitors() {
  return null;
}

/** Not used on Windows: its gate compares a shown window with the pinned screen. */
export function hostDisplays() {
  return null;
}

/** The installed Google Chrome (the reference real browser of the measurement scripts). */
export function realChromePath() {
  return path.join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe');
}
