// Round 9: a new desktop Mac profile declares the monitors its computer has, so hidden and shown are one machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower } from './index.js';
import { verifyProfile } from './fingerprint-verify.js';
import { screenSwitches } from './noise.js';
import { COUNTRY_LANGUAGES, COUNTRY_LANGUAGE_LISTS } from './languages.js';
import { screenForRebuild, settingsFromLaunch } from '../session/settings.js';
import {
  MAC_PRESETS, MAC_SCROLLBAR_ARG, MAC_COLOR_PROFILE_ARG, MAC_SRGB_PROFILE_ARG, MAC_API_SURFACE_ARG, macHostLayoutPreset, macScreenLaunchArgs,
  parseMacMonitors, parseScreenInfoArg, parseScreenLayout, parseScreenPlace, macSyntheticLayout, macLayoutIsWhole, macUiLanguageArgs, MAC_UI_LANGUAGES,
} from '../../platform/index.js';

const BUILD = '155.0.8059.40';
const studio = MAC_PRESETS.find((p) => p.key === 'mac_studio_m4_max_16c');
const laptop = MAC_PRESETS.find((p) => p.key === 'mac_m4_max_16c');
const seeded = (seed) => { let n = seed; return () => { n = (n * 1103515245 + 12345) % 2147483648; return n / 2147483648; }; };

// What AppKit gave on the host of round 9: a 3840x2160 primary, a 2560x1440 below it with the Dock, a 3840x2160 left of it.
const RAW = {
  separateSpaces: true, scrollerStyle: 0,
  screens: [
    { frame: [0, 0, 3840, 2160], visible: [0, 0, 3840, 2130], scale: 1, depth: 24, p3: true, name: "Panel 4K (1)" },
    { frame: [0, -1440, 2560, 1440], visible: [0, -1384, 2560, 1384], scale: 1, depth: 24, p3: false, name: "Kim's {QHD}" },
    { frame: [-3840, 0, 3840, 2160], visible: [-3840, 0, 3840, 2160], scale: 1, depth: 24, p3: true },
  ],
};
const HOST = parseMacMonitors(RAW);

test('parseMacMonitors: browser coordinates, the menu bar on every screen, the Dock where AppKit has it', () => {
  // The three rows installed Chrome 158 reported on those monitors (out/score/round-08/real-monitors.json).
  assert.deepEqual(HOST.monitors.map((m) => [m.x, m.y + m.top, m.width, m.height, m.height - m.top - m.bottom, m.p3]),
    [[0, 30, 3840, 2160, 2130, true], [0, 2190, 2560, 1440, 1354, false], [-3840, 30, 3840, 2160, 2130, true]]);
  assert.equal(HOST.classicScrollbars, true);
  // The monitor names, without what would end them inside the switch; none where AppKit gave none.
  assert.deepEqual(HOST.monitors.map((m) => m.label), ['Panel 4K (1)', 'Kims QHD', '']);
  assert.equal(parseMacMonitors({ ...RAW, scrollerStyle: 1 }).classicScrollbars, false);
  // Without separate Spaces only the primary has a menu bar.
  assert.deepEqual(parseMacMonitors({ ...RAW, separateSpaces: false }).monitors.map((m) => m.top), [30, 0, 0]);
  assert.throws(() => parseMacMonitors({ screens: [], scrollerStyle: 0 }), /unreadable/);
  assert.throws(() => parseMacMonitors({ ...RAW, scrollerStyle: null }), /unreadable/);
});

test('the external screens of the Mac Studio: dpr 1, menu bar 30, only the measured 4K one P3, shares of 100', () => {
  assert.deepEqual(studio.screens.map((s) => [`${s.width}x${s.height}`, s.share, s.p3, s.measured]), [['3840x2160', 25, true, true], ['2560x1440', 30, false, true],
    ['1920x1080', 25, false, false], ['3440x1440', 10, false, false], ['1920x1200', 5, false, false], ['2560x1080', 5, false, false]]);
  assert.ok(studio.screens.every((s) => s.dpr === 1 && s.menuBar === 30 && s.colorDepth === 24 && s.internal === false));
});

test('macHostLayoutPreset: sizes the host has keep its monitors; laptops, scaled monitors and no layout unchanged', () => {
  const here = macHostLayoutPreset(studio, HOST);
  assert.deepEqual(here.screens.map((s) => [s.width, s.share, s.places.length]), [[3840, 25, 2], [2560, 30, 1], [1920, 25, 0], [3440, 10, 0], [1920, 5, 0], [2560, 5, 0]]);
  assert.equal(macHostLayoutPreset(laptop, HOST), laptop);
  assert.equal(macHostLayoutPreset(studio, null), studio);
  assert.equal(macHostLayoutPreset(studio, { ...HOST, monitors: [{ ...HOST.monitors[0], dpr: 2 }] }), studio);
  // A forced machine narrowed to one size keeps to it.
  assert.deepEqual(macHostLayoutPreset({ ...studio, screens: studio.screens.filter((s) => s.width === 2560) }, HOST).screens.map((s) => s.height), [1440, 1080]);
});

test('launch args of a size the host does not have: it takes the primary monitor place, one Dock, the window on it', () => {
  const here = macHostLayoutPreset(studio, HOST);
  const docks = new Set();
  for (const screen of here.screens.filter((s) => !s.places.length)) {
    for (let seed = 1; seed <= 60; seed++) {
      const args = macScreenLaunchArgs({ ...here, screens: [screen] }, seeded(seed));
      const layout = parseScreenLayout(args);
      assert.deepEqual(layout.map((m) => [m.x, m.y, m.width, m.height]), [[0, 0, screen.width, screen.height], [0, screen.height, 2560, 1440], [-3840, 0, 3840, 2160]]);
      docks.add(layout[0].bottom);
      assert.ok(layout.filter((m) => m.bottom > 0).length <= 1, args[0]);
      const s = parseScreenInfoArg(args);
      assert.deepEqual([s.width, s.height, s.availTop, s.availHeight, parseScreenPlace(args).availLeft], [screen.width, screen.height, 30, screen.height - 30 - layout[0].bottom, 0]);
      const [w, h] = args[1].split('=')[1].split(',').map(Number);
      const [x, y] = args[2].split('=')[1].split(',').map(Number);
      assert.ok(x >= 0 && x + w <= screen.width && y >= 30 && y + h <= screen.height - layout[0].bottom, args.join(' '));
      assert.deepEqual(args.slice(3), [MAC_SRGB_PROFILE_ARG, MAC_API_SURFACE_ARG, MAC_SCROLLBAR_ARG]);
    }
  }
  assert.deepEqual([...docks].sort((a, b) => a - b), [0, 56, 70, 80]);
});

test('launch args: every monitor declared, the window inside one of the drawn size, its gamut, scrollbars', () => {
  const here = macHostLayoutPreset(studio, HOST);
  const used = new Set();
  for (const screen of here.screens.filter((s) => s.places.length)) {
    for (let seed = 1; seed <= 60; seed++) {
      const args = macScreenLaunchArgs({ ...here, screens: [screen] }, seeded(seed));
      assert.equal(parseScreenLayout(args).length, 3);
      const s = parseScreenInfoArg(args);
      assert.equal(s.width, screen.width);
      const at = parseScreenPlace(args);
      const m = HOST.monitors.find((x) => x.width === s.width && x.x + x.left === at.availLeft);
      used.add(m.x + ',' + m.y);
      assert.deepEqual([at.screens, s.availTop, s.availHeight, at.availWidth], [3, m.y + m.top, m.height - m.top - m.bottom, m.width]);
      const [w, h] = args[1].split('=')[1].split(',').map(Number);
      const [x, y] = args[2].split('=')[1].split(',').map(Number);
      assert.ok(x >= m.x && x + w <= m.x + m.width && y >= m.y + m.top && y + h <= m.y + m.height - m.bottom, args.join(' '));
      assert.deepEqual(args.slice(3), [m.p3 ? MAC_COLOR_PROFILE_ARG : MAC_SRGB_PROFILE_ARG, MAC_API_SURFACE_ARG, MAC_SCROLLBAR_ARG]);
    }
  }
  assert.deepEqual([...used].sort(), ['-3840,0', '0,0', '0,2160']);
  const overlay = macScreenLaunchArgs(macHostLayoutPreset(studio, { ...HOST, classicScrollbars: false }), seeded(1));
  assert.ok(!overlay.includes(MAC_SCROLLBAR_ARG));
});

test('the process switches of a layout are read whole, and a rebuild carries them', () => {
  const own = macHostLayoutPreset(studio, HOST);
  const args = macScreenLaunchArgs({ ...own, screens: own.screens.filter((s) => s.width === 2560 && s.height === 1440) }, seeded(7));
  const line = `/x/SunBrowser --headless ${args.join(' ')} --about`;
  const switches = screenSwitches(line);
  assert.equal(`--screen-info=${switches.screenInfo}`, args[0]);
  assert.equal(switches.blinkSettings, 'hideScrollbars=false');
  assert.ok(switches.screenInfo.includes("label='Panel 4K (1)'") && switches.screenInfo.includes("label='Kims QHD'"));
  const bundle = {
    source: { profile_id: 'a' }, exported_at: 'x',
    config: { ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', screen_resolution: 'none' },
    fingerprint: { measured: { uaData: JSON.stringify({ platform: 'macOS' }), webgl: { renderer: studio.webgl_config.unmasked_renderer }, screen: '3840 2160 3840 2130 24 1' } },
    // as export --measure writes them, from the source's open process
    settings: settingsFromLaunch({}, switches),
  };
  const carried = screenForRebuild(bundle, 'mac').launch_args;
  assert.deepEqual(carried, args);
});

// ---- the gate ---------------------------------------------------------------------------------
const here = macHostLayoutPreset(studio, HOST);
const ARGS = macScreenLaunchArgs({ ...here, screens: here.screens.filter((s) => s.height === 1440 && s.width === 2560) }, seeded(3));
function pageOf(args) {
  const s = parseScreenInfoArg(args);
  const at = parseScreenPlace(args);
  const [w, h] = args[1].split('=')[1].split(',').map(Number);
  return { screenW: s.width, screenH: s.height, availW: at.availWidth, availH: s.availHeight, availTop: s.availTop, availLeft: at.availLeft, outerW: w, outerH: h,
    dpr: 1, cssDprMatch: true, cssScreenMatch: true, colorDepth: 24, colorGamutP3: false, isExtended: true, scrollbar: 15 };
}
function screenCheck({ args = ARGS, gate = {}, preset = studio, hostLayout = HOST, headless = true, hostDisplays } = {}) {
  const result = verifyProfile({ os: 'mac', probe: { hardwareConcurrency: 16 }, gate: { ...pageOf(args), ...gate }, preset, headless, launchArgs: args,
    screenResolution: 'none', hostLayout, hostDisplays, allowedVersions: ['155'], chromeVersion: '155', kernel: BUILD, languages: ['vi-VN'] });
  return result.checks.find((c) => c.id === 'screen');
}

test('gate: a new desktop profile shows the declared layout hidden; each single deviation fails', () => {
  const good = screenCheck();
  assert.equal(good.ok, true, good.detail);
  for (const bad of [{ isExtended: false }, { isExtended: undefined }, { scrollbar: 0 }, { scrollbar: undefined }, { availLeft: 12 }, { availTop: 30 }, { availH: 1330 }]) {
    assert.equal(screenCheck({ gate: bad }).ok, false, JSON.stringify(bad));
  }
});

test('gate: a new desktop profile that declares one made-up screen, other monitors or no scrollbar switch fails', () => {
  const single = macScreenLaunchArgs({ ...studio, screens: [studio.screens[1]] }, seeded(3));
  assert.equal(parseScreenInfoArg(single).width, 2560);
  const page = { ...pageOf(single), isExtended: false, scrollbar: 0 };
  const refused = screenCheck({ args: single, gate: page });
  assert.equal(refused.ok, false);
  assert.match(refused.detail, /are not/);
  // The same profile passes where no layout is asked of it (a profile made before round 9, a rebuild).
  const old = screenCheck({ args: single, gate: page, hostLayout: null });
  assert.equal(old.ok, true, old.detail);
  assert.equal(screenCheck({ args: ARGS.filter((a) => a !== MAC_SCROLLBAR_ARG), gate: { scrollbar: 0 } }).ok, false);
  assert.equal(screenCheck({ hostLayout: { ...HOST, monitors: HOST.monitors.slice(0, 2) } }).ok, false);
  // A stored layout is held to the page even where no layout is asked.
  assert.equal(screenCheck({ hostLayout: null, gate: { isExtended: false } }).ok, false);
});

test('gate: a size the host does not have passes hidden as declared, and shown with only the screen differing', () => {
  const args = macScreenLaunchArgs({ ...here, screens: here.screens.filter((s) => s.width === 3440) }, seeded(5));
  const hidden = screenCheck({ args });
  assert.equal(hidden.ok, true, hidden.detail);
  const hostDisplays = HOST.monitors.map((m) => ({ width: m.width, height: m.height, dpr: 1 }));
  const seen = { screenW: 3840, screenH: 2160, availW: 3840, availH: 2130 };
  assert.equal(screenCheck({ args, headless: false, hostDisplays, gate: seen }).ok, true);
  assert.equal(screenCheck({ args, headless: false, hostDisplays, gate: { ...seen, isExtended: false } }).ok, false);
  assert.equal(screenCheck({ args, headless: false, hostDisplays, gate: { ...seen, scrollbar: 0 } }).ok, false);
  // One made-up screen alone, or other monitors than the computer's beside it, is refused.
  assert.equal(screenCheck({ args, hostLayout: { ...HOST, monitors: HOST.monitors.slice(0, 2) } }).ok, false);
});

test('gate: shown, the declared screen and scrollbars must be what the page shows; the Dock may have moved', () => {
  const hostDisplays = HOST.monitors.map((m) => ({ width: m.width, height: m.height, dpr: 1 }));
  const shown = (gate) => screenCheck({ headless: false, hostDisplays, gate });
  assert.equal(shown({ availH: 1384, availTop: 2190 }).ok, true);
  assert.equal(shown({ isExtended: false }).ok, false);
  assert.equal(shown({ screenW: 3840, screenH: 2160 }).ok, false);
});

test('gate: every field of a declared monitor is held to the computer, not only its place and size', () => {
  const change = (from, to, args = ARGS) => { const out = args.map((a, i) => (i === 0 ? a.replace(from, to) : a)); assert.notEqual(out[0], args[0], from); return out; };
  // The window is on the QHD monitor; each change is on a monitor it is not on, or on a value the page of the same args agrees with.
  for (const [from, to] of [['workAreaTop=30', 'workAreaTop=25'], ['colorDepth=24', 'colorDepth=30'], ["label='Panel 4K (1)'", "label='Other'"], ['workAreaBottom=56', 'workAreaBottom=200']]) {
    const args = change(from, to);
    const result = screenCheck({ args });
    assert.equal(result.ok, false, `${from} -> ${to}: ${result.detail}`);
    assert.match(result.detail, /are not/);
  }
  // Tokens the creation never writes, on a monitor the window is not on: a built-in panel, the same monitor at scale 2, a rotation.
  for (const [from, to] of [["isInternal=0 label='Panel 4K (1)'", "isInternal=1 label='Panel 4K (1)'"], ["isInternal=0 label='Panel 4K (1)'", "isInternal=0 rotation=90 label='Panel 4K (1)'"],
    ['{0,0 3840x2160 colorDepth=24 workAreaTop=30', '{0,0 7680x4320 devicePixelRatio=2 colorDepth=24 workAreaTop=60']]) {
    assert.equal(screenCheck({ args: change(from, to) }).ok, false, to);
  }
  const wide = macScreenLaunchArgs({ ...here, screens: here.screens.filter((s) => s.width === 3440) }, seeded(5));
  assert.equal(screenCheck({ args: wide }).ok, true);
  for (const [from, to] of [['workAreaTop=30', 'workAreaTop=25'], ["label='Kims QHD'", "label='Other'"]]) assert.equal(screenCheck({ args: change(from, to, wide) }).ok, false, from);
});

test('gate: a computer whose monitors could not be read confirms nothing on a desktop Mac', () => {
  const single = macScreenLaunchArgs({ ...studio, screens: [studio.screens[1]] }, seeded(3));
  const page = { ...pageOf(single), isExtended: false, scrollbar: 0 };
  const result = screenCheck({ args: single, gate: page, hostLayout: { unreadable: 'osascript timed out' } });
  assert.equal(result.ok, false);
  assert.match(result.detail, /could not be read/);
  assert.equal(screenCheck({ args: ARGS, hostLayout: { unreadable: 'x' } }).ok, false);
});

test('a made-up primary screen never leaves the other monitors lying on each other or joined to none', () => {
  const mon = (x, y, width, height) => ({ x, y, width, height, dpr: 1, colorDepth: 24, p3: false, label: '', top: 30, bottom: 0, left: 0, right: 0 });
  const primary = mon(0, 0, 3840, 2160);
  const others = [
    [mon(2200, 2160, 2560, 1440)], // below, far right
    [mon(3840, 1200, 1920, 1080)], // right, low down
    [mon(-600, 2160, 2560, 1440), mon(-3840, 0, 3840, 2160)], // below and left: a shorter primary would put them on each other
    [mon(3840, 0, 1920, 1080), mon(5760, 0, 1920, 1080)], // a chain to the right
    [mon(-3840, 0, 3840, 2160), mon(-6400, 0, 2560, 1440)], // a chain to the left
    [mon(0, -1440, 2560, 1440)], // above
    [mon(0, 2160, 2560, 1440), mon(-3840, 0, 3840, 2160)], // the computer of round 9
  ];
  for (const rest of others) {
    assert.ok(macLayoutIsWhole([primary, ...rest]), JSON.stringify(rest));
    const monitors = [primary, ...rest];
    for (const s of studio.screens.filter((x) => !monitors.some((m) => m.width === x.width && m.height === x.height))) {
      const layout = macSyntheticLayout(s, 56, monitors);
      assert.ok(macLayoutIsWhole(layout), `${s.width}x${s.height} ${JSON.stringify(layout.map((m) => [m.x, m.y, m.width, m.height]))}`);
      assert.deepEqual(layout.map((m) => `${m.width}x${m.height}`), [`${s.width}x${s.height}`, ...rest.map((m) => `${m.width}x${m.height}`)]);
      const args = macScreenLaunchArgs({ ...here, screens: [{ ...s, places: [], layout: monitors, classicScrollbars: true }] }, seeded(11));
      assert.equal(screenCheck({ args, gate: { colorGamutP3: s.p3 }, hostLayout: { monitors, classicScrollbars: true } }).ok, true, args[0]);
    }
  }
  assert.equal(macLayoutIsWhole([primary, mon(100, 100, 800, 600)]), false);
  assert.equal(macLayoutIsWhole([primary, mon(5000, 0, 800, 600)]), false);
});

// ---- the UI language: hidden speaks like shown --------------------------------------------------
test('UI language args: two entries, for every language a new profile can lead with; none for an unmeasured one', () => {
  const lead = [...Object.values(COUNTRY_LANGUAGES).map((l) => [].concat(l)[0]), ...Object.values(COUNTRY_LANGUAGE_LISTS).flatMap((ls) => ls.map((l) => l[0]))];
  assert.deepEqual([...new Set(lead)].filter((l) => !MAC_UI_LANGUAGES[l]), []);
  assert.deepEqual(macUiLanguageArgs('vi-VN'), ['-AppleLanguages', '(vi)']);
  assert.deepEqual(macUiLanguageArgs('en-US'), ['-AppleLanguages', '(en-US)']);
  assert.deepEqual([macUiLanguageArgs('zh-TW'), macUiLanguageArgs(undefined)], [[], []]);
  const line = '/x/SunBrowser --screen-info={800x600} -AppleLanguages (en-US) --lang=en-US about:blank';
  assert.deepEqual([screenSwitches(line).appleLanguages, screenSwitches(line).lang], ['(en-US)', 'en-US']);
});

test('gate: the stored UI language must be the profile one, reach the process, and be the --lang of a hidden browser', () => {
  const check = ({ args, switches, languages = ['vi-VN', 'vi'], hostLayout = HOST, headless = true }) => verifyProfile({ os: 'mac', probe: {}, gate: pageOf(ARGS), preset: studio,
    headless, launchArgs: args, switches, languages, hostLayout, screenResolution: 'none', allowedVersions: ['155'], chromeVersion: '155', kernel: BUILD })
    .checks.find((c) => c.id === 'launchArgs');
  const args = [...ARGS, ...macUiLanguageArgs('vi-VN')];
  const switches = screenSwitches(`/x/SunBrowser ${args.join(' ')} --lang=vi`);
  assert.equal(check({ args, switches }).ok, true, check({ args, switches }).detail);
  assert.equal(check({ args: ARGS, switches }).ok, false, 'a new profile without it');
  assert.equal(check({ args: ARGS, switches: screenSwitches(`/x/SunBrowser ${ARGS.join(' ')} --lang=vi`), hostLayout: null }).ok, true, 'a profile made before');
  assert.equal(check({ args, switches: { ...switches, appleLanguages: null } }).ok, false, 'not on the process');
  assert.equal(check({ args, switches: { ...switches, lang: 'en-US' } }).ok, false, 'AdsPower speaks another language');
  assert.equal(check({ args, switches, languages: ['en-US', 'en'] }).ok, false, 'not the profile language');
  assert.equal(check({ args, switches: screenSwitches(`/x/SunBrowser ${args.join(' ')}`), headless: false }).ok, true, 'shown has no --lang');
});

test('a rebuild carries the UI language only from a hidden source that stored it', () => {
  const args = [...ARGS, ...macUiLanguageArgs('vi-VN')];
  const bundle = (line) => ({ source: { profile_id: 'a' }, exported_at: 'x', config: { screen_resolution: 'none' },
    fingerprint: { measured: { uaData: JSON.stringify({ platform: 'macOS' }), screen: '2560 1440 2560 1354 24 1' } }, settings: settingsFromLaunch({}, screenSwitches(line)) });
  assert.deepEqual(screenForRebuild(bundle(`/x/SunBrowser ${args.join(' ')} --lang=vi`), 'mac').launch_args, args);
  // A shown source: AdsPower's own -AppleLanguages, no --lang.
  assert.deepEqual(screenForRebuild(bundle(`/x/SunBrowser ${args.join(' ')}`), 'mac').launch_args, ARGS);
});

// ---- createProfile ------------------------------------------------------------------------------
class FakeAds extends AdsPower {
  calls = [];
  constructor(extra) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-layout-'));
    super({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', minGapMs: 0, slowGapMs: 0, kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'),
      newProfileSettingsFile: path.join(dir, 'p.json'), kernelBuild: () => BUILD, hostChip: 'Apple M4 Max', hostForm: 'desktop', ...extra });
  }
  async assertAccount() {}
  async assertChromeKernelDownloaded() {}
  async call(command, params) {
    this.calls.push([command, structuredClone(params)]);
    return command === 'create-browser' ? { profile_id: 'abc123', profile_no: '1' } : {};
  }
}

async function created(extra) {
  const ads = new FakeAds(extra);
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ status: 200, text: async () => '{"code":0,"data":{}}' });
  try {
    return await ads.createProfile({ name: 'TEST-layout', proxyid: '1' }, { country: 'VN', fresh: true, settings: null, ...(extra.hostMonitors ? {} : { os: 'mac' }) });
  } finally {
    globalThis.fetch = real;
  }
}

test('createProfile: a desktop Mac stores its own monitors; without a reader it stores a screen of the table', { skip: process.platform !== 'darwin' && 'host OS is not a Mac' }, async () => {
  const own = await created({ hostMonitors: () => HOST });
  assert.equal(parseScreenLayout(own.launch_args).length, 3);
  assert.ok(own.launch_args.includes(MAC_SCROLLBAR_ARG));
  assert.deepEqual(own.launch_args.slice(-2), macUiLanguageArgs(own.languages[0]));
  const table = await created({});
  assert.equal(parseScreenLayout(table.launch_args).length, 1);
});
