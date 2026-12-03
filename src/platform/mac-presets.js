// ---- Apple Silicon Mac presets (host = macOS arm64) -------------------------------------------
//
// The 14 machines of the reference batch script (chip <-> logical cores <-> oldest macOS that chip
// shipped with <-> the macOS versions AdsPower may draw for it) and, since round 8, a Mac Studio with an
// external monitor. One row is one real Mac: the gate
// (fingerprint-verify.js) rejects a profile whose architecture is not 'arm', whose macOS is older than
// `min_os`, whose core count or WebGL chip differs, or whose WebGPU adapter is not Apple's.
//
// Every core count in the table (8, 10, 12, 16, 24) is accepted by AdsPower (measured on the Windows
// host 2026-12-01; the reference notes 14 is refused, which was measured here too).
// The chip / core / macOS rows are the reference's (measured by its author on Apple Silicon). Measured from
// this repository (round 2, 2026-12-03, host Apple M4 Max): the M4 Max row passes the gate, and its
// capabilities (MAC_CHIP_CAPS) are those of real Chrome on this host. No other chip is measured here.
// Only the host's own chip is drawn (macPresetsForChip): AdsPower replaces the GPU label, never the GPU; and, of
// that chip, only the machines of the host's own form factor (a desktop Mac declares no MacBook, owner 2026-12-03).
//
// Screens of the MacBooks: the default "looks like" sizes of the real machines, from Apple's public specifications,
// NOT measured on those machines. The external monitors of the Mac Studio are measured (EXT_4K, EXT_QHD below).
// How AdsPower is given a screen: macScreenLaunchArgs below.

import { parseScreenLayout } from './host-screen.js';

/**
 * What a page reads about the GPU beyond its label, per chip. Only chips measured with real Chrome:
 * Apple M4 Max: Chrome 158.0.8127.91 on this host (out/score/round-01/reference-chrome.json).
 */
export const MAC_CHIP_CAPS = Object.freeze({
  'Apple M4 Max': Object.freeze({ subgroup_min: 32, subgroup_max: 32, webgl_max_vertex_uniform_vectors: 1024 }),
});

// menuBar: CSS px reserved at the top (notched screens 38, others 25). colorDepth: 30 on the XDR panels.
const screen = (model, width, height, menuBar, colorDepth) => Object.freeze({ model, width, height, dpr: 2, menuBar, colorDepth, p3: true });
const MBP14 = screen('MacBook Pro 14"', 1512, 982, 38, 30);
const MBP16 = screen('MacBook Pro 16"', 1728, 1117, 38, 30);
const MBA13 = screen('MacBook Air 13" (notch)', 1470, 956, 38, 24);
const MBA15 = screen('MacBook Air 15"', 1710, 1112, 38, 24);
const OLD13 = screen('MacBook 13" (no notch)', 1440, 900, 25, 24);
const STUDIO = screen('Studio Display', 2560, 1440, 25, 24);
const PRO_SCREENS = Object.freeze([MBP14, MBP16]);

// The two monitor sizes of the host, a Mac Studio (Mac16,9, M4 Max 16 cores), as installed Chrome 158 reported them
// there on macOS 27.2.1 (round 8, out/score/round-08/real-monitors.json): dpr 1, menu bar 30, colorDepth 24; the
// 3840x2160 panel (color-gamut: p3), no Dock on it (available height 2130); the 2560x1440 panel sRGB only (p3 false),
// with a 56 px Dock (available height 1354). Dock height is the person's choice: 0 and 56 are measured, 70 and 80
// are the MacBook list's. Their shares (0 two times in five, each other one in five) and the window shares are
// INFERRED. Menu bar 30 was measured on macOS 27 only.
// A desktop Mac drives any monitor, so new profiles are not held to those two sizes (owner, 2026-12-03): the other
// sizes are common monitors macOS runs at scale 1. DERIVED, not measured on such a monitor: their menu bar (30) and
// colorDepth (24) are the ones both measured monitors have at dpr 1 on macOS 27; their size is the panel's own; they
// are declared sRGB, as monitors of these classes mostly are (the measured QHD one is sRGB; only the 4K one is P3).
// Not listed: Retina screens (dpr 2, a 5K Studio Display): no menu bar or available height of one was measured.
// share: of the Mac Studios, drawn by ratio (machine-draw.js). ALL INFERRED, no census of Mac monitors was found:
// QHD, 4K and Full HD taken as the common ones, the ultrawide and 16:10 sizes as less common.
const external = (width, height, share, { p3 = false, measured = false } = {}) => Object.freeze({
  model: `external monitor ${width}x${height}${p3 ? '' : ' (sRGB)'}`, width, height, dpr: 1, menuBar: 30, colorDepth: 24, p3, internal: false, share, measured,
  docks: Object.freeze([0, 0, 56, 70, 80]), windowShares: Object.freeze([0.45, 0.55, 0.65, 0.75]),
});
const EXT_4K = external(3840, 2160, 25, { p3: true, measured: true });
const EXT_QHD = external(2560, 1440, 30, { measured: true });
const EXTERNAL_SCREENS = Object.freeze([EXT_4K, EXT_QHD, external(1920, 1080, 25), external(3440, 1440, 10), external(1920, 1200, 5), external(2560, 1080, 5)]);

// navigator.deviceMemory of a real Chrome 155: RAM rounded to a power of two (a tie goes down), clamped to 2..32 on
// desktop (Chromium 155.0.8059.39, approximated_device_memory.cc). Measured 2026-12-03 on a 64 GB Apple M4 Max: real
// Chrome 155.0.8059.39 and 158 report 32. Every Max / Ultra machine has 32 GB or more -> 32; every other chip below was
// sold in a configuration that reports 16 (16 GB, or 18 / 24 GB which round down). Only the M4 Max one is measured.
const macMemory = (chip) => (/\b(Max|Ultra)$/.test(chip) ? '32' : '16');

/**
 * Target share of each macOS version among new profiles of a machine that lists several (drawn by ratio,
 * machine-draw.js). INFERRED, no census of macOS 27 was found: macOS 27 came out 2026-09-14, under three months before
 * this table; 26 was by far the most used version before that. A desktop M4 Max host draws only the Mac Studio, which
 * lists 27 alone, so these shares act on laptop hosts and on other chips. 14 counts only on chips that shipped with it.
 */
export const MAC_SYSTEM_WEIGHTS = Object.freeze({ 'Mac OS X 14': 5, 'Mac OS X 15': 25, 'Mac OS X 26': 55, 'Mac OS X 27': 20 });

/**
 * Share of each released build within a macOS version, drawn by ratio like the version itself. A version not listed
 * draws its builds evenly. INFERRED: 27.2.1 (2026-11-09) is the update offered now, older builds are the machines
 * not yet updated.
 */
export const MAC_BUILD_WEIGHTS = Object.freeze({ 'Mac OS X 27': Object.freeze({ '27.0.1': 15, '27.2.0': 25, '27.2.1': 60 }) });

function makeMacPreset(chip, { cores, minOs, uaSys, weight, form, screens, machine = '', name = '' }) {
  return {
    key: `mac_${machine}${chip.toLowerCase().replace(/^apple /, '').replace(/\s+/g, '_')}_${cores}c`,
    label: `${name}${chip} · ${cores} cores`,
    weight,
    form,
    os: 'mac',
    gpu_vendor: 'apple',
    chip,
    screens: Object.freeze([...screens]),
    ...(MAC_CHIP_CAPS[chip] ? { gpu_caps: MAC_CHIP_CAPS[chip] } : {}),
    min_os: minOs,
    ua_system_version: uaSys,
    system_weights: Object.freeze(Object.fromEntries(uaSys.map((s) => [s, MAC_SYSTEM_WEIGHTS[s]]))),
    build_weights: MAC_BUILD_WEIGHTS,
    hardware_concurrency: cores,
    device_memory: macMemory(chip),
    webgl: '2',
    webgl_config: {
      unmasked_vendor: 'Google Inc. (Apple)',
      unmasked_renderer: `ANGLE (Apple, ANGLE Metal Renderer: ${chip}, Unspecified Version)`,
      webgpu: { webgpu_switch: '1' },
    },
  };
}

// Every Apple Silicon Mac runs macOS 26 and 27 (Apple's compatibility lists; macOS 27 measured here on M4 Max only).
const MAC_15_UP = ['Mac OS X 15', 'Mac OS X 26', 'Mac OS X 27'];
const MAC_14_UP = ['Mac OS X 14', ...MAC_15_UP];
// The Mac Studio claims what its screen was measured on, nothing older.
const MAC_27 = ['Mac OS X 27'];

/** Same shape as the Windows presets (hardware-presets.js, which checks the core counts). */
export const MAC_PRESETS = [
  makeMacPreset('Apple M4', { cores: '10', minOs: '15.1.0', uaSys: MAC_15_UP, weight: 16, form: 'laptop', screens: [MBA13, MBA15, MBP14] }),
  makeMacPreset('Apple M4 Pro', { cores: '12', minOs: '15.1.0', uaSys: MAC_15_UP, weight: 18, form: 'laptop', screens: PRO_SCREENS }),
  makeMacPreset('Apple M4 Max', { cores: '16', minOs: '15.1.0', uaSys: MAC_15_UP, weight: 14, form: 'laptop', screens: PRO_SCREENS }),
  // Mac Studio with an external monitor: the host's own kind of machine (round 8). On a desktop host it is the only
  // M4 Max drawn; the weights of the two M4 Max rows matter only where the host's form factor cannot be told.
  // No microphone and no camera is this machine's real state.
  makeMacPreset('Apple M4 Max', { cores: '16', minOs: '15.3.0', uaSys: MAC_27, weight: 6, form: 'desktop', screens: EXTERNAL_SCREENS, machine: 'studio_', name: 'Mac Studio · ' }),
  makeMacPreset('Apple M3', { cores: '8', minOs: '14.1.0', uaSys: MAC_14_UP, weight: 13, form: 'laptop', screens: [MBA13, MBA15, MBP14] }),
  makeMacPreset('Apple M3 Pro', { cores: '12', minOs: '14.1.0', uaSys: MAC_14_UP, weight: 12, form: 'laptop', screens: PRO_SCREENS }),
  makeMacPreset('Apple M3 Max', { cores: '16', minOs: '14.1.0', uaSys: MAC_14_UP, weight: 9, form: 'laptop', screens: PRO_SCREENS }),
  makeMacPreset('Apple M2', { cores: '8', minOs: '13.2.0', uaSys: MAC_14_UP, weight: 5, form: 'laptop', screens: [MBA13, MBA15, OLD13] }),
  makeMacPreset('Apple M2 Pro', { cores: '10', minOs: '13.2.0', uaSys: MAC_14_UP, weight: 3, form: 'laptop', screens: PRO_SCREENS }),
  makeMacPreset('Apple M2 Pro', { cores: '12', minOs: '13.2.0', uaSys: MAC_14_UP, weight: 3, form: 'laptop', screens: PRO_SCREENS }),
  makeMacPreset('Apple M2 Max', { cores: '12', minOs: '13.2.0', uaSys: MAC_14_UP, weight: 2, form: 'laptop', screens: PRO_SCREENS }),
  makeMacPreset('Apple M2 Ultra', { cores: '24', minOs: '13.4.0', uaSys: MAC_14_UP, weight: 1, form: 'desktop', screens: [STUDIO] }),
  makeMacPreset('Apple M1', { cores: '8', minOs: '12.0.0', uaSys: MAC_14_UP, weight: 1, form: 'laptop', screens: [OLD13] }),
  makeMacPreset('Apple M1 Pro', { cores: '10', minOs: '12.0.0', uaSys: MAC_14_UP, weight: 1, form: 'laptop', screens: PRO_SCREENS }),
  makeMacPreset('Apple M1 Max', { cores: '10', minOs: '12.0.0', uaSys: MAC_14_UP, weight: 2, form: 'laptop', screens: PRO_SCREENS }),
];

/**
 * The form factor behind the machine name macOS reports ("Mac Studio", "MacBook Pro", ...); null for a name that is
 * neither (a virtual machine, a future product): nothing is then said about the host.
 * @returns {'laptop'|'desktop'|null}
 */
export function macFormOf(machineName) {
  if (/^MacBook\b/.test(String(machineName ?? ''))) return 'laptop';
  return /^(Mac Studio|Mac mini|Mac Pro|iMac)\b/.test(String(machineName ?? '')) ? 'desktop' : null;
}

/**
 * The presets a Mac with this chip may draw from: every other row stays in the table with weight 0. With the host's
 * form factor, only the chip's machines of that form: a profile reports the host's own microphones, cameras and
 * battery, so a desktop host declares no MacBook and a MacBook no Mac Studio. A chip with no row of that form
 * (a Mac mini M4 Pro: only MacBooks are listed) keeps all its rows.
 */
export function macPresetsForChip(chip, form = null) {
  const matches = MAC_PRESETS.some((p) => p.chip === chip && p.form === form);
  return MAC_PRESETS.map((p) => (p.chip === chip && (!matches || p.form === form) ? p : { ...p, weight: 0 }));
}

// ---- a NEW Mac profile's screen ----------------------------------------------------------------
//
// Measured on this host, hidden, Chrome 155 (round 2, out/score/round-02/exp-1.log, exp-2.log):
//   nothing                                    800x600 dpr 1 (headless default)
//   screen_resolution 1512_982                 1512x982 but dpr 1 and no menu bar
//   --force-device-scale-factor=2              divides the screen (400x300); with a pin, CSS != JS
//   --screen-info={3024x1964 devicePixelRatio=2 workAreaTop=76 ...}, screen_resolution 'none'
//                                              1512x982 dpr 2, available top 38, CSS == JS
//   the same stored with update-browser launch_args, opened without arguments: the same
//   + --force-color-profile=display-p3-d65     (color-gamut: p3) true; without it false (exp-3-color)
// --screen-info takes PHYSICAL pixels. It only acts on a headless browser; a shown window follows the
// computer. The colour-profile switch is not limited to headless: its effect on a shown window is not
// measured. (dynamic-range: high) stays false: only an HDR colour profile turned it on, not used.

/** Dock heights (CSS px) drawn for the available area; 0 = the Dock hides itself. */
export const MAC_DOCK_HEIGHTS = [0, 0, 70, 80];

/**
 * APIs the AdsPower kernel still shows that real Chrome on this host does not: the ad-auction methods of navigator,
 * document.browsingTopics and XSLTProcessor (measured 2026-12-03, round 7: absent in Chrome for Testing
 * 155.0.8059.39 and installed Chrome 158; present on 6 of 6 new profiles; gone with exactly this switch, which left
 * navigator with the 71 members real 155 has). Branded Chrome 155 was not measured.
 */
export const MAC_API_SURFACE_ARG = '--disable-blink-features=AdInterestGroupAPI,Fledge,TopicsAPI,TopicsDocumentAPI,TopicsXHR,XSLT';

/**
 * A hidden browser of AdsPower gets --hide-scrollbars and reports scrollbars of width 0; a shown one on a Mac with a
 * mouse reports 15, like real Chrome there. This switch gives the hidden one 15 too (measured 2026-12-03, round 9).
 * Stored only where the host shows such scrollbars.
 */
export const MAC_SCROLLBAR_ARG = '--blink-settings=hideScrollbars=false';

/**
 * Round 9: on a desktop Mac a new profile declares as many monitors as this computer has. Where the drawn size is one
 * of the computer's monitors, it declares exactly those and puts the window on one of that size: hidden and shown are
 * the same screen. Any other size of the preset takes the primary monitor's place (macSyntheticLayout): hidden then differs
 * from a shown window in the screen's size, available area and colour gamut, and in nothing else of its screen readings.
 * A preset without screens of scale 1 or not of a desktop, a computer whose monitors are not all at scale 1 (not
 * measured) or a host without a layout: unchanged.
 * @param {object} preset  a machine of MAC_PRESETS
 * @param {{monitors:object[], classicScrollbars:boolean}|null} host  macos.js hostMonitors()
 */
export function macHostLayoutPreset(preset, host) {
  const monitors = host?.monitors;
  if (preset?.os !== 'mac' || preset.form !== 'desktop' || !monitors?.length || !monitors.every((m) => m.dpr === 1)) return preset;
  if (!preset.screens?.every((s) => s.dpr === 1)) return preset;
  const screens = preset.screens.map((s) => {
    const places = monitors.filter((m) => m.width === s.width && m.height === s.height);
    const [own] = places;
    return Object.freeze({
      ...s,
      ...(own ? { model: `monitor of this computer ${s.width}x${s.height}`, menuBar: own.top, colorDepth: own.colorDepth, p3: own.p3 } : {}),
      places: Object.freeze(places), layout: Object.freeze(monitors), classicScrollbars: host.classicScrollbars,
    });
  });
  return { ...preset, screens: Object.freeze(screens) };
}

const shared = (a, b, at, size) => a[at] < b[at] + b[size] && b[at] < a[at] + a[size];
const overlaps = (a, b) => shared(a, b, 'x', 'width') && shared(a, b, 'y', 'height');
const touches = (a, b) => ((a.x + a.width === b.x || b.x + b.width === a.x) && shared(a, b, 'y', 'height')) ||
  ((a.y + a.height === b.y || b.y + b.height === a.y) && shared(a, b, 'x', 'width'));

/** Can macOS show these screens: none lies on another, and each is joined to the first along an edge (directly or not). */
export function macLayoutIsWhole(screens) {
  if (screens.some((a, i) => screens.some((b, k) => k > i && overlaps(a, b)))) return false;
  const joined = new Set([screens[0]]);
  for (const from of joined) for (const to of screens) if (touches(from, to)) joined.add(to);
  return joined.size === screens.length;
}

/**
 * The monitors declared for a window on a screen the computer does not have: that screen as the primary one, the
 * computer's other monitors where they were, those right of or below the primary moved with its edge. Where the new
 * size leaves one lying on another or joined to none, the others stand in a row right of the primary instead. The
 * Dock is on one monitor only: a drawn one leaves the others without. The made-up screen has no monitor name.
 * @param {object} s          the preset's screen (width, height, menuBar, colorDepth, p3)
 * @param {number} dock       its Dock height
 * @param {object[]} monitors the computer's monitors, the primary first
 */
export function macSyntheticLayout(s, dock, monitors) {
  const [primary, ...others] = monitors;
  const main = { x: 0, y: 0, width: s.width, height: s.height, dpr: 1, colorDepth: s.colorDepth, p3: s.p3, label: '', top: s.menuBar, bottom: dock, left: 0, right: 0 };
  const kept = others.map((m) => ({ ...m, ...(dock ? { bottom: 0, left: 0, right: 0 } : {}) }));
  const moved = kept.map((m) => ({ ...m, x: m.x >= primary.width ? m.x - primary.width + s.width : m.x, y: m.y >= primary.height ? m.y - primary.height + s.height : m.y }));
  if (macLayoutIsWhole([main, ...moved])) return [main, ...moved];
  let edge = s.width;
  return [main, ...kept.map((m) => {
    const at = { ...m, x: edge, y: 0 };
    edge += m.width;
    return at;
  })];
}

/** The --screen-info switch that declares these monitors, the first as the primary one. Written to create and to check. */
export function macScreenInfoSwitch(monitors) {
  const block = (m) => [`${m.x},${m.y} ${m.width}x${m.height}`, `colorDepth=${m.colorDepth}`,
    ...[['workAreaTop', m.top], ['workAreaBottom', m.bottom], ['workAreaLeft', m.left], ['workAreaRight', m.right]].filter(([, v]) => v > 0).map(([k, v]) => `${k}=${v}`),
    'isInternal=0', ...(m.label ? [`label='${m.label}'`] : [])].join(' ');
  return `--screen-info=${monitors.map((m) => `{${block(m)}}`).join('')}`;
}

/**
 * Do the declared screens of a new desktop Mac profile belong to this computer? Where the window's size is one of its
 * monitors: exactly its monitors. Else: macSyntheticLayout of a screen of the preset, with one of that screen's Dock
 * heights. The whole switch is compared with the one that would be written, so no token can differ or be added. Pure.
 * @param {string} stored  the stored --screen-info switch
 * @param {{width:number, height:number}} window  the declared screen that holds the window
 * @param {{monitors:object[]}} host
 * @param {object[]} [screens] the preset's screens
 * @returns {string|null} what is wrong; null when nothing
 */
export function macLayoutMismatch(stored, window, host, screens) {
  const same = (m) => m.width === window.width && m.height === window.height;
  let wanted = host.monitors;
  if (!wanted.some(same)) {
    const screen = screens?.find(same);
    if (!screen) return `${window.width}x${window.height} is neither a monitor of this computer nor a screen of this machine`;
    const dock = parseScreenLayout([stored])?.[0]?.bottom ?? 0;
    if (!(screen.docks ?? [0]).includes(dock)) return `a Dock of ${dock} is not one of this screen's`;
    wanted = macSyntheticLayout(screen, dock, host.monitors);
  }
  const want = macScreenInfoSwitch(wanted);
  return stored === want ? null : `declared screens ${stored} are not ${want}`;
}

/** Launch args of a window on a desktop Mac that declares several monitors (see macHostLayoutPreset). */
function layoutLaunchArgs(s, random) {
  const layout = s.places.length ? s.layout : macSyntheticLayout(s, pickOf(s.docks, random), s.layout);
  const place = s.places.length ? pickOf(s.places, random) : layout[0];
  const availW = place.width - place.left - place.right;
  const availH = place.height - place.top - place.bottom;
  const w = evenDown(availW * pickOf(s.windowShares, random));
  const h = evenDown(availH * pickOf([0.84, 0.9, 0.95, 1], random));
  const x = place.x + place.left + evenDown((availW - w) * random());
  const y = place.y + place.top + evenDown((availH - h) * random());
  return [macScreenInfoSwitch(layout), `--window-size=${w},${h}`, `--window-position=${x},${y}`,
    place.p3 ? MAC_COLOR_PROFILE_ARG : MAC_SRGB_PROFILE_ARG, MAC_API_SURFACE_ARG, ...(s.classicScrollbars ? [MAC_SCROLLBAR_ARG] : [])];
}

/**
 * The UI language AdsPower gives a profile's browser, per first language of the profile: hidden as --lang=<value>, shown
 * as -AppleLanguages (<value>) with no --lang. Measured 2026-12-03 on one TEST profile for every language a new profile
 * can lead with (out/score/round-09/lang-map.json). AdsPower takes the first tag of the LIST it has a UI for: an en-PH
 * list that holds "fil" becomes a Filipino browser, which no real en-PH Mac is, so a list a new profile is given has
 * en-US before it (languages.js; measured, round 10).
 */
export const MAC_UI_LANGUAGES = Object.freeze({
  'de-DE': 'de-DE', 'en-AU': 'en-AU', 'en-CA': 'en-CA', 'en-GB': 'en-GB', 'en-IN': 'en-IN', 'en-PH': 'en-US', 'en-US': 'en-US', 'es-ES': 'es-ES', 'fr-FR': 'fr-FR',
  'id-ID': 'id', 'it-IT': 'it-IT', 'ja-JP': 'ja', 'ko-KR': 'ko', 'nl-NL': 'nl', 'pt-BR': 'pt-BR', 'ru-RU': 'ru', 'th-TH': 'th', 'vi-VN': 'vi',
});

/**
 * The two launch arguments a new Mac profile stores for its hidden browser: without them its first speech voice, the
 * strings the browser writes into form controls, the default fonts of Han text and localized font names follow this
 * computer's language, not the profile's (measured 2026-12-03, rounds 9 and 10). A shown window gets the same value from
 * AdsPower, which replaces the stored one (measured, round 10): the value cannot be chosen for a shown window. They must
 * stay two entries: as one string they do nothing. Empty for a first language that was not measured.
 * @param {string} [language] the profile's first language
 * @returns {string[]}
 */
export function macUiLanguageArgs(language) {
  const value = MAC_UI_LANGUAGES[language];
  return value ? ['-AppleLanguages', `(${value})`] : [];
}

/**
 * What a page reads on a Mac whose system language is that first language: the language of the default speech voice and
 * the message the browser writes for an empty required field. Measured with Chrome for Testing 155 on macOS 27.2.1,
 * started with -AppleLanguages (<language>) (2026-12-03, round 10; out/score/round-10/real18.json).
 */
const UI_READINGS = {
  'de-DE': ['de-DE', 'Fülle dieses Feld aus.'],
  'en-AU': ['en-AU', 'Please fill in this field.'],
  'en-CA': ['en-US', 'Please fill out this field.'],
  'en-GB': ['en-GB', 'Please fill in this field.'],
  'en-IN': ['en-IN', 'Please fill in this field.'],
  'en-PH': ['en-US', 'Please fill out this field.'],
  'en-US': ['en-US', 'Please fill out this field.'],
  'es-ES': ['es-ES', 'Completa este campo'],
  'fr-FR': ['fr-FR', 'Veuillez renseigner ce champ.'],
  'id-ID': ['id-ID', 'Harap isi bidang ini.'],
  'it-IT': ['it-IT', 'Compila questo campo.'],
  'ja-JP': ['ja-JP', 'このフィールドを入力してください。'],
  'ko-KR': ['ko-KR', '이 입력란을 작성하세요.'],
  'nl-NL': ['nl-NL', 'Vul dit veld in.'],
  'pt-BR': ['pt-BR', 'Preencha este campo.'],
  'ru-RU': ['ru-RU', 'Заполните это поле.'],
  'th-TH': ['th-TH', 'โปรดกรอกฟิลด์นี้'],
  'vi-VN': ['vi-VN', 'Vui lòng điền vào trường này.'],
};

/** @returns {{voice:string, requiredMessage:string}|null} null for a first language that was not measured */
export function macUiExpectation(language) {
  const row = UI_READINGS[language];
  return row ? { voice: row[0], requiredMessage: row[1] } : null;
}

/** Every screen above is a Display P3 panel, except one marked p3: false. */
export const MAC_COLOR_PROFILE_ARG = '--force-color-profile=display-p3-d65';
export const MAC_SRGB_PROFILE_ARG = '--force-color-profile=srgb';

const pickOf = (list, random) => list[Math.min(list.length - 1, Math.floor(random() * list.length))];
const evenDown = (n) => Math.floor(n / 2) * 2;

/**
 * Launch args stored on a new Mac profile: a screen this machine really has (dpr 2, menu bar, Dock) and a
 * window inside the available area below the menu bar.
 * @returns {string[]}
 */
export function macScreenLaunchArgs(preset, random = Math.random) {
  if (!preset?.screens?.length) throw new Error(`macScreenLaunchArgs: preset ${preset?.key ?? '?'} has no screen`);
  const s = pickOf(preset.screens, random);
  if (s.layout) return layoutLaunchArgs(s, random);
  const dock = pickOf(s.docks ?? MAC_DOCK_HEIGHTS, random);
  const availH = s.height - s.menuBar - dock;
  const even = (n) => Math.floor(n / 2) * 2;
  const w = even(s.width * pickOf(s.windowShares ?? [0.72, 0.78, 0.84, 0.9], random));
  const h = even(availH * pickOf([0.84, 0.9, 0.95, 1], random));
  const x = even((s.width - w) * random());
  const y = s.menuBar + even((availH - h) * random());
  const info = [`${s.width * s.dpr}x${s.height * s.dpr}`, `devicePixelRatio=${s.dpr}`, `colorDepth=${s.colorDepth}`,
    `workAreaTop=${s.menuBar * s.dpr}`, ...(dock ? [`workAreaBottom=${dock * s.dpr}`] : []), `isInternal=${s.internal === false ? 0 : 1}`];
  return [`--screen-info={${info.join(' ')}}`, `--window-size=${w},${h}`, `--window-position=${x},${y}`,
    s.p3 === false ? MAC_SRGB_PROFILE_ARG : MAC_COLOR_PROFILE_ARG, MAC_API_SURFACE_ARG];
}

// ---- a NEW Mac profile's client hints and User-Agent -------------------------------------------

/** Released macOS versions per "Mac OS X <major>" of ua_system_version, as userAgentData.platformVersion shows them. */
export const MAC_PLATFORM_VERSIONS = Object.freeze({
  12: Object.freeze(['12.7.4', '12.7.6']),
  13: Object.freeze(['13.6.7', '13.7.1']),
  14: Object.freeze(['14.6.1', '14.7.1']),
  15: Object.freeze(['15.5.0', '15.6.1', '15.7.1']),
  26: Object.freeze(['26.0.1', '26.1.0', '26.2.0']),
  // 27.2.1 is what real Chrome reports on this host; the others are Apple's releases (there was no public 27.1).
  27: Object.freeze(['27.0.1', '27.2.0', '27.2.1']),
});

const number = (v) => String(v).split('.').reduce((n, p, i) => n + (Number(p) || 0) * [10000, 100, 1][i], 0);

/**
 * The 7 client hints of a new Mac profile (always written together: a write replaces the whole set). Without
 * them AdsPower draws them and may report architecture "x86" on an Apple chip (round 1: 1 of 6).
 * @param {string[]} [systems] the "Mac OS X <n>" values to draw from (default: the preset's)
 */
export function macClientHints(preset, random = Math.random, systems = preset?.ua_system_version) {
  const pool = (systems ?? [])
    .flatMap((s) => MAC_PLATFORM_VERSIONS[/(\d+)/.exec(String(s))?.[1]] ?? [])
    .filter((v) => number(v) >= number(preset?.min_os ?? '0') && (!preset?.platform_versions || preset.platform_versions.includes(v)));
  if (!pool.length) throw new Error(`macClientHints: no known macOS version in ${JSON.stringify(systems)} that ${preset?.chip ?? '?'} shipped with`);
  // A new profile's major, and where it has build shares its build, are drawn by ratio before this (machine-draw.js
  // narrows `systems` and preset.platform_versions).
  return { platform: 'macOS', platform_version: pickOf(pool, random), architecture: 'arm', model: '', mobile: '0', wow64: '0', bitness: '64' };
}

/**
 * The User-Agent pinned on a new Mac profile. The page sees the reduced form (Chrome/<major>.0.0.0);
 * userAgentData's full version follows the build written here. Without it AdsPower draws a build that
 * is not the kernel's (round 1: 6 of 6, .39 to .85 on kernel 155.0.8059.40).
 */
export function macUserAgent(build) {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(String(build ?? ''))) throw new Error(`macUserAgent: need the kernel's full build (a.b.c.d), got ${JSON.stringify(build)}`);
  return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${build} Safari/537.36`;
}
