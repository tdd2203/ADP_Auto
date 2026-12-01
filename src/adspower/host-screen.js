// The host's primary screen, and the Chrome launch argument that gives a HIDDEN browser that same screen.
//
// Why (measured 2026-12-01 on the Windows host: 2880x1800 panel at 125 %, i.e. 2304x1440 CSS px, dpr 1.25):
//
//   screen_resolution   opened    screen (JS)   CSS == JS   window fits   verdict
//   pinned 1920_1080    hidden    1920x1080     yes         yes           coherent
//   pinned 1920_1080    VISIBLE   1536x864      NO          NO (1906)     3 tells: the pin is divided by the
//                                                                         host's 1.25 scale, CSS media queries
//                                                                         keep reporting the real screen
//   'random'            VISIBLE   1228x691      NO          NO            same
//   'none'              VISIBLE   2304x1440     yes         yes           coherent
//   'none'              hidden    800x600       yes         no            headless default screen
//   'none' + this arg   hidden    2304x1440     yes         yes           coherent, same as visible
//
// So a pinned resolution only works while nobody ever opens the window; 'none' is the one setting that is
// coherent when a person opens the profile, and --screen-info makes hidden opens (the gate, automation)
// report the same screen. This is the Windows twin of the reference guide's Retina finding (root cause 2).
// Cost, stated plainly: every profile on this host reports this host's screen size.
//
// --screen-info takes PHYSICAL pixels plus devicePixelRatio (measured: {2304x1440 devicePixelRatio=1.25}
// came out as 1844x1152); workAreaBottom is the taskbar height in physical pixels (measured: 48 -> avail
// height 38 CSS px shorter).
import { execFile } from 'node:child_process';

const SCALES = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3];

function powershell(script) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }, (err, stdout) => {
      if (err) reject(new Error(`could not read the host screen: ${err.message.split('\n')[0]}`));
      else resolve(stdout.trim());
    });
  });
}

/**
 * Turn the raw numbers into a screen description. Pure (unit-tested).
 * @param {{logicalW:number, logicalH:number, workH:number, physW:number, physH:number}} raw
 *   logical*: the primary screen in CSS px as a DPI-unaware process sees it; workH: its work-area height;
 *   phys*: the display mode in real pixels
 * @returns {{width:number, height:number, availHeight:number, dpr:number, physicalWidth:number, physicalHeight:number, taskbarPhysical:number}}
 */
export function describeScreen({ logicalW, logicalH, workH, physW, physH }) {
  const nums = [logicalW, logicalH, workH, physW, physH];
  if (!nums.every((n) => Number.isFinite(n) && n > 0)) throw new Error(`host screen: unreadable values ${JSON.stringify({ logicalW, logicalH, workH, physW, physH })}`);
  const ratio = physW / logicalW;
  const dpr = SCALES.find((s) => Math.abs(s - ratio) < 0.02);
  if (!dpr || Math.abs(physH / logicalH - dpr) > 0.02) {
    throw new Error(`host screen: ${physW}x${physH} physical vs ${logicalW}x${logicalH} logical is not a known Windows scale (several monitors with different modes?)`);
  }
  return {
    width: logicalW, height: logicalH, availHeight: workH, dpr,
    physicalWidth: physW, physicalHeight: physH, taskbarPhysical: Math.round((logicalH - workH) * dpr),
  };
}

/** The --screen-info launch argument for a screen from describeScreen(). */
export function screenInfoArg(screen) {
  const bar = screen.taskbarPhysical > 0 ? ` workAreaBottom=${screen.taskbarPhysical}` : '';
  return `--screen-info={${screen.physicalWidth}x${screen.physicalHeight} devicePixelRatio=${screen.dpr}${bar}}`;
}

let cached = null;

/**
 * The Windows host's primary screen (cached for the process).
 * @returns {Promise<ReturnType<typeof describeScreen>>}
 */
export async function readHostScreen() {
  if (cached) return cached;
  if (process.platform !== 'win32') throw new Error('readHostScreen: Windows only (on macOS the gate keeps the reference behaviour: --window-size only)');
  const out = await powershell(
    'Add-Type -AssemblyName System.Windows.Forms; $s=[System.Windows.Forms.Screen]::PrimaryScreen; ' +
    '$v=Get-CimInstance Win32_VideoController | Where-Object { $_.CurrentHorizontalResolution } | Select-Object -First 1; ' +
    '"$($s.Bounds.Width) $($s.Bounds.Height) $($s.WorkingArea.Height) $($v.CurrentHorizontalResolution) $($v.CurrentVerticalResolution)"',
  );
  const [logicalW, logicalH, workH, physW, physH] = out.split(/\s+/).map(Number);
  cached = describeScreen({ logicalW, logicalH, workH, physW, physH });
  return cached;
}
