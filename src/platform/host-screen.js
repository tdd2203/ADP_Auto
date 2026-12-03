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
 * Every screen of a --screen-info switch (one {...} per screen, the first is the primary; an optional "x,y " origin in
 * front of the size), in CSS pixels. null without the switch or when a block cannot be read.
 * @returns {{x:number, y:number, width:number, height:number, dpr:number, colorDepth:number|null,
 *   top:number, bottom:number, left:number, right:number, label:string}[]|null}  top ... right: the area the system reserves
 */
export function parseScreenLayout(args) {
  const all = /^--screen-info=((?:\{[^{}]*\})+)$/.exec(args?.find((a) => a.startsWith('--screen-info=')) ?? '')?.[1];
  if (!all) return null;
  const screens = [...all.matchAll(/\{([^{}]*)\}/g)].map(([, body]) => {
    const size = /^\s*(?:(-?\d+),(-?\d+)\s+)?(\d+)x(\d+)/.exec(body);
    if (!size) return null;
    const value = (name) => Number(new RegExp(`(?:^|\\s)${name}=([\\d.]+)`).exec(body)?.[1] ?? NaN);
    const dpr = value('devicePixelRatio') || 1;
    const area = (name) => (value(name) || 0) / dpr;
    return {
      x: Number(size[1] ?? 0) / dpr, y: Number(size[2] ?? 0) / dpr, width: Number(size[3]) / dpr, height: Number(size[4]) / dpr, dpr,
      colorDepth: value('colorDepth') || null,
      top: area('workAreaTop'), bottom: area('workAreaBottom'), left: area('workAreaLeft'), right: area('workAreaRight'),
      label: /(?:^|\s)label='([^']*)'/.exec(body)?.[1] ?? '',
    };
  });
  return screens.every(Boolean) ? screens : null;
}

/** --window-position of a launch-argument list as [x, y]; [NaN, NaN] without one. */
const windowPosition = (args) => (/^--window-position=(-?\d+),(-?\d+)$/.exec(args.find((a) => a.startsWith('--window-position=')) ?? '') ?? []).slice(1).map(Number);

/** The screen of `layout` that holds the window of these launch args; the first (primary) without a position. */
function windowScreen(layout, args) {
  const [x, y] = windowPosition(args);
  return layout.find((s) => x >= s.x && x < s.x + s.width && y >= s.y && y < s.y + s.height) ?? layout[0];
}

/**
 * What a page reads of the window's screen among several: the number of screens, and where its available area starts
 * and how wide it is. null like parseScreenInfoArg.
 * @returns {{screens:number, availLeft:number, availWidth:number}|null}
 */
export function parseScreenPlace(args) {
  const layout = parseScreenLayout(args);
  if (!layout) return null;
  const s = windowScreen(layout, args);
  return { screens: layout.length, availLeft: s.x + s.left, availWidth: s.width - s.left - s.right };
}

/**
 * The screen a launch-argument list gives a hidden browser's window (--screen-info, physical pixels), in CSS pixels:
 * of several screens the one that holds --window-position, else the first. availTop is the position among all screens,
 * as screen.availTop reports it (measured 2026-12-03, three screens). null without the switch or when it cannot be read.
 * @returns {{width:number, height:number, dpr:number, colorDepth:number|null, availTop:number, availHeight:number}|null}
 */
export function parseScreenInfoArg(args) {
  const layout = parseScreenLayout(args);
  if (!layout) return null;
  const s = windowScreen(layout, args);
  return { width: s.width, height: s.height, dpr: s.dpr, colorDepth: s.colorDepth, availTop: s.y + s.top, availHeight: s.height - s.top - s.bottom };
}

/**
 * This Mac's monitors as a browser reports them, from what AppKit gave (macos.js hostMonitors). AppKit counts y upwards
 * from the primary screen's bottom edge; a browser counts downwards from its top edge. With "Displays have separate
 * Spaces" every screen has the menu bar, but AppKit takes it out of the visible area of the active one only: the
 * primary's menu bar is applied to all (measured on three monitors, 2026-12-03: the values installed Chrome 158 reports).
 * Pure.
 * @param {{screens:{frame:number[], visible:number[], scale:number, depth:number, p3:boolean, name?:string}[], separateSpaces:boolean,
 *   scrollerStyle:number}} raw  frame, visible: [x, y, width, height]; the first screen is the primary one
 * @returns {{monitors:{x:number, y:number, width:number, height:number, dpr:number, colorDepth:number, p3:boolean, label:string,
 *   top:number, bottom:number, left:number, right:number}[], classicScrollbars:boolean}}
 */
export function parseMacMonitors(raw) {
  const list = raw?.screens ?? [];
  const good = (r) => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite) && r[2] > 0 && r[3] > 0;
  if (!list.length || !list.every((s) => good(s.frame) && good(s.visible) && s.scale > 0 && s.depth > 0) || ![0, 1].includes(raw.scrollerStyle)) {
    throw new Error(`host monitors: unreadable values ${JSON.stringify(raw)}`);
  }
  const height = list[0].frame[3];
  const topOf = ({ frame: f, visible: v }) => (f[1] + f[3]) - (v[1] + v[3]);
  const monitors = list.map((s) => {
    const { frame: f, visible: v } = s;
    return {
      x: f[0], y: height - (f[1] + f[3]), width: f[2], height: f[3], dpr: s.scale, colorDepth: s.depth, p3: Boolean(s.p3),
      // The monitor's name, which a page reads with the window-management permission; without the characters that
      // would end it inside --screen-info.
      label: String(s.name ?? '').replace(/['{}"\\]/g, '').trim(),
      top: raw.separateSpaces ? Math.max(topOf(s), topOf(list[0])) : topOf(s),
      bottom: v[1] - f[1], left: v[0] - f[0], right: (f[0] + f[2]) - (v[0] + v[2]),
    };
  });
  // NSScrollerStyleLegacy = 0: scrollbars that take room, always shown (a mouse is attached, or chosen so).
  return { monitors, classicScrollbars: raw.scrollerStyle === 0 };
}
