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
//   pinned + stored     VISIBLE   1920x1080     yes         yes           coherent, dpr 1 (screenLaunchArgs)
//     launch_args
//
// Owner's choice (2026-12-01): pinned + stored launch_args, see hardware-presets.js. What is left here serves
// profiles a caller creates with screen_resolution 'none' (measurements): --screen-info makes a hidden open
// report the host's screen instead of 800x600. Cost of 'none': every profile reports this host's screen.
//
// --screen-info takes PHYSICAL pixels plus devicePixelRatio (measured: {2304x1440 devicePixelRatio=1.25}
// came out as 1844x1152); workAreaBottom is the taskbar height in physical pixels (measured: 48 -> avail
// height 38 CSS px shorter).
// Reading the raw numbers is OS-specific: readHostScreen in windows.js / macos.js.

const SCALES = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3];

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

/**
 * macOS displays from `system_profiler SPDisplaysDataType -json`: the logical ("looks like") size of each and its
 * device pixel ratio (2 on a Retina display, else 1). Pure. Measured only on two 1x external displays kinds
 * (3840x2160, 2560x1440; 2026-12-03); the Retina reading is not measured.
 * @returns {{width:number, height:number, dpr:number}[]}
 */
export function parseMacDisplays(json) {
  const size = (v) => /^\s*(\d+)\s*x\s*(\d+)/.exec(String(v ?? ''))?.slice(1, 3).map(Number) ?? null;
  return (json?.SPDisplaysDataType ?? []).flatMap((gpu) => gpu.spdisplays_ndrvs ?? []).flatMap((d) => {
    const logical = size(d._spdisplays_resolution);
    if (!logical) return [];
    const pixels = size(d._spdisplays_pixels);
    return [{ width: logical[0], height: logical[1], dpr: pixels && pixels[0] / logical[0] > 1.2 ? 2 : 1 }];
  });
}

/**
 * The screen a launch-argument list gives a hidden browser (--screen-info, physical pixels), in CSS pixels.
 * null without the switch or when it cannot be read.
 * @returns {{width:number, height:number, dpr:number, colorDepth:number|null, availTop:number, availHeight:number}|null}
 */
export function parseScreenInfoArg(args) {
  const body = /^--screen-info=\{([^}]*)\}$/.exec(args?.find((a) => a.startsWith('--screen-info=')) ?? '')?.[1];
  const size = body && /^\s*(\d+)x(\d+)/.exec(body);
  if (!size) return null;
  const value = (name) => Number(new RegExp(`(?:^|\\s)${name}=([\\d.]+)`).exec(body)?.[1] ?? NaN);
  const dpr = value('devicePixelRatio') || 1;
  const top = (value('workAreaTop') || 0) / dpr;
  const bottom = (value('workAreaBottom') || 0) / dpr;
  const height = Number(size[2]) / dpr;
  return { width: Number(size[1]) / dpr, height, dpr, colorDepth: value('colorDepth') || null, availTop: top, availHeight: height - top - bottom };
}
