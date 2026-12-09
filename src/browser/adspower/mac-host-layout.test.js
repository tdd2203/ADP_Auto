// A new desktop Mac profile declares one screen, 2560x1440 or 3840x2160 (round 19; rounds 9 to 18 declared the
// computer's three monitors).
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
  MAC_PRESETS, MAC_SCROLLBAR_ARG, MAC_COLOR_PROFILE_ARG, MAC_SRGB_PROFILE_ARG, MAC_API_SURFACE_ARG, macHostScreenPreset, macScreenLaunchArgs,
  parseMacMonitors, parseScreenInfoArg, parseScreenLayout, parseScreenPlace, macUiLanguageArgs, MAC_UI_LANGUAGES,
} from '../../platform/index.js';

const BUILD = '158.0.8127.37';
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

test('new Mac Studio profiles get one of two screens, 1 : 1, both at scale 1; the other sizes are kept for rebuilds only', () => {
  assert.deepEqual(studio.screens.map((s) => [`${s.width}x${s.height}`, s.dpr, s.share, s.p3, s.menuBar, s.colorDepth, s.measured]),
    [['2560x1440', 1, 1, false, 30, 24, true], ['3840x2160', 1, 1, true, 30, 24, true]]);
  assert.deepEqual(studio.past_screens.map((s) => [`${s.width}x${s.height}`, s.share]), [['1920x1080', 0], ['3440x1440', 0], ['1920x1200', 0], ['2560x1080', 0]]);
});

test('macHostScreenPreset: takes menu bar, gamut and name of the monitor of that size; laptops and unread hosts unchanged', () => {
  const here = macHostScreenPreset(studio, HOST);
  assert.deepEqual(here.screens.map((s) => [s.width, s.share, s.p3, s.label, s.single, s.classicScrollbars]),
    [[2560, 1, false, 'Kims QHD', true, true], [3840, 1, true, 'Panel 4K (1)', true, true]]);
  assert.equal(macHostScreenPreset(laptop, HOST), laptop);
  assert.equal(macHostScreenPreset(studio, null), studio);
  assert.equal(macHostScreenPreset(studio, { ...HOST, monitors: [{ ...HOST.monitors[0], dpr: 2 }] }), studio);
  // A computer without a monitor of that size: the table's own values, no name.
  const only4k = macHostScreenPreset(studio, { ...HOST, monitors: [HOST.monitors[0]] });
  assert.deepEqual(only4k.screens.map((s) => [s.width, s.p3, s.label]), [[2560, false, ''], [3840, true, 'Panel 4K (1)']]);
});

test('launch args: exactly one screen at the origin, one of its Docks, the window inside it, its gamut, scrollbars', () => {
  const here = macHostScreenPreset(studio, HOST);
  for (const screen of here.screens) {
    const docks = new Set();
    for (let seed = 1; seed <= 80; seed++) {
      const args = macScreenLaunchArgs({ ...here, screens: [screen] }, seeded(seed));
      const layout = parseScreenLayout(args);
      assert.equal(layout.length, 1);
      const [m] = layout;
      assert.deepEqual([m.x, m.y, m.width, m.height, m.dpr, m.top, m.left, m.right, m.colorDepth, m.label], [0, 0, screen.width, screen.height, 1, 30, 0, 0, 24, screen.label]);
      docks.add(m.bottom);
      const [w, h] = args[1].split('=')[1].split(',').map(Number);
      const [x, y] = args[2].split('=')[1].split(',').map(Number);
      assert.ok(x >= 0 && x + w <= m.width && y >= m.top && y + h <= m.height - m.bottom, args.join(' '));
      assert.deepEqual(args.slice(3), [screen.p3 ? MAC_COLOR_PROFILE_ARG : MAC_SRGB_PROFILE_ARG, MAC_API_SURFACE_ARG, MAC_SCROLLBAR_ARG]);
    }
    assert.deepEqual([...docks].sort((a, b) => a - b), [0, 56, 70, 80]);
  }
  assert.ok(!macScreenLaunchArgs(macHostScreenPreset(studio, { ...HOST, classicScrollbars: false }), seeded(1)).includes(MAC_SCROLLBAR_ARG));
});

test('the process switches are read whole, and a rebuild carries them; a source of three screens stays three screens', () => {
  const three = '--screen-info={0,0 3840x2160 colorDepth=24 workAreaTop=30 isInternal=0 label=\'Panel 4K (1)\'}{0,2160 2560x1440 colorDepth=24 workAreaTop=30 workAreaBottom=56 isInternal=0}{-3840,0 3840x2160 colorDepth=24 workAreaTop=30 isInternal=0}';
  for (const first of [three, macScreenLaunchArgs(macHostScreenPreset(studio, HOST), seeded(7))[0]]) {
    const args = [first, '--window-size=1200,900', '--window-position=100,100', MAC_SRGB_PROFILE_ARG, MAC_API_SURFACE_ARG, MAC_SCROLLBAR_ARG];
    const switches = screenSwitches(`/x/SunBrowser --headless ${args.join(' ')} --about`);
    assert.equal(`--screen-info=${switches.screenInfo}`, first);
    const bundle = { source: { profile_id: 'a' }, exported_at: 'x', config: { ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', screen_resolution: 'none' },
      fingerprint: { measured: { uaData: JSON.stringify({ platform: 'macOS' }), webgl: { renderer: studio.webgl_config.unmasked_renderer }, screen: '3840 2160 3840 2130 24 1' } },
      settings: settingsFromLaunch({}, switches) };
    assert.deepEqual(screenForRebuild(bundle, 'mac').launch_args, args);
  }
});

test('a rebuild of a source without stored screen args keeps its own screen size, also one new profiles no longer get', () => {
  for (const screen of [...studio.screens, ...studio.past_screens]) {
    const measured = { mode: 'hidden', screen: `${screen.width} ${screen.height} ${screen.width} ${screen.height - 30} 24 1`, hardwareConcurrency: 16,
      webgl: JSON.stringify({ renderer: studio.webgl_config.unmasked_renderer }), uaData: JSON.stringify({ platform: 'macOS', platformVersion: '27.2.1' }) };
    const { launch_args: args } = screenForRebuild({ source: { profile_id: 'a' }, exported_at: 'x', config: {}, fingerprint: { measured }, settings: null }, 'mac');
    const s = parseScreenInfoArg(args);
    assert.deepEqual([s.width, s.height, s.dpr], [screen.width, screen.height, 1]);
  }
});

// ---- the gate ---------------------------------------------------------------------------------
const here = macHostScreenPreset(studio, HOST);
const QHD = { ...here, screens: here.screens.filter((s) => s.width === 2560) };
const ARGS = macScreenLaunchArgs(QHD, seeded(3));
function pageOf(args) {
  const s = parseScreenInfoArg(args);
  const at = parseScreenPlace(args);
  const [w, h] = args[1].split('=')[1].split(',').map(Number);
  return { screenW: s.width, screenH: s.height, availW: at.availWidth, availH: s.availHeight, availTop: s.availTop, availLeft: at.availLeft, outerW: w, outerH: h,
    dpr: 1, cssDprMatch: true, cssScreenMatch: true, colorDepth: 24, colorGamutP3: args.includes(MAC_COLOR_PROFILE_ARG), isExtended: false, scrollbar: 15 };
}
function screenCheck({ args = ARGS, gate = {}, preset = studio, hostLayout = HOST, headless = true, hostDisplays } = {}) {
  const result = verifyProfile({ os: 'mac', probe: { hardwareConcurrency: 16 }, gate: { ...pageOf(args), ...gate }, preset, headless, launchArgs: args,
    screenResolution: 'none', hostLayout, hostDisplays, allowedVersions: ['158'], chromeVersion: '158', kernel: BUILD, languages: ['vi-VN'] });
  return result.checks.find((c) => c.id === 'screen');
}
const hostDisplays = HOST.monitors.map((m) => ({ width: m.width, height: m.height, dpr: 1 }));

test('gate: a new desktop profile of either size passes hidden as declared; each single deviation fails', () => {
  for (const screen of here.screens) {
    const args = macScreenLaunchArgs({ ...here, screens: [screen] }, seeded(9));
    const good = screenCheck({ args });
    assert.equal(good.ok, true, good.detail);
    assert.equal(screenCheck({ args, gate: { colorGamutP3: !screen.p3 } }).ok, false);
  }
  for (const bad of [{ isExtended: true }, { isExtended: undefined }, { scrollbar: 0 }, { scrollbar: undefined }, { availLeft: 12 }, { availTop: 0 }, { availH: 1111 }, { dpr: 2 }]) {
    assert.equal(screenCheck({ gate: bad }).ok, false, JSON.stringify(bad));
  }
});

test('gate: a new desktop profile must declare one screen of the two sizes, written as this computer writes it', () => {
  const change = (from, to) => { const out = ARGS.map((a, i) => (i === 0 ? a.replace(from, to) : a)); assert.notEqual(out[0], ARGS[0], from); return out; };
  for (const [from, to] of [['workAreaTop=30', 'workAreaTop=25'], ['colorDepth=24', 'colorDepth=30'], ["label='Kims QHD'", "label='Other'"], [/ label='Kims QHD'/, ''],
    ['isInternal=0', 'isInternal=1'], ['isInternal=0', 'isInternal=0 rotation=90']]) {
    assert.equal(screenCheck({ args: change(from, to) }).ok, false, String(to));
  }
  const second = change(/\}$/, "}{2560,0 3840x2160 colorDepth=24 workAreaTop=30 isInternal=0}");
  const two = screenCheck({ args: second, gate: { isExtended: true } });
  assert.equal(two.ok, false);
  assert.match(two.detail, /declares 2 screens/);
  // A size new profiles no longer get, and a Dock that is not one of the screen's.
  const past = macScreenLaunchArgs({ ...studio, screens: studio.past_screens.slice(0, 1) }, seeded(3));
  assert.match(screenCheck({ args: past, gate: { scrollbar: 0 } }).detail, /not a screen new profiles/);
  const dock = ARGS.map((a, i) => (i === 0 ? a.replace(/ workAreaBottom=\d+/, '').replace('workAreaTop=30', 'workAreaTop=30 workAreaBottom=200') : a));
  assert.match(screenCheck({ args: dock }).detail, /Dock of 200/);
  assert.equal(screenCheck({ args: ARGS.filter((a) => a !== MAC_SCROLLBAR_ARG), gate: { scrollbar: 0 } }).ok, false);
});

test('gate: a profile made before (three screens) or rebuilt is held to what it stores, not to the new rule', () => {
  const three = ["--screen-info={0,0 3840x2160 colorDepth=24 workAreaTop=30 isInternal=0}{0,2160 2560x1440 colorDepth=24 workAreaTop=30 isInternal=0}", '--window-size=1200,900', '--window-position=100,100', MAC_COLOR_PROFILE_ARG, MAC_SCROLLBAR_ARG];
  const page = { isExtended: true, colorGamutP3: true };
  assert.equal(screenCheck({ args: three, hostLayout: null, gate: page }).ok, true);
  assert.equal(screenCheck({ args: three, hostLayout: null, gate: { ...page, isExtended: false } }).ok, false);
  assert.equal(screenCheck({ args: three, gate: page }).ok, false);
});

test('gate: shown on a computer with several monitors, isExtended and the screen differ and that is reported, not failed', () => {
  const seen = { screenW: 3840, screenH: 2160, availW: 3840, availH: 2130, isExtended: true };
  const shown = screenCheck({ headless: false, hostDisplays, gate: { ...seen, colorGamutP3: false } });
  assert.equal(shown.ok, true, shown.detail);
  assert.match(shown.detail, /shown on 3 monitors/);
  // isExtended must then be true: neither false nor unread passes.
  for (const isExtended of [false, undefined]) assert.equal(screenCheck({ headless: false, hostDisplays, gate: { ...seen, isExtended } }).ok, false, String(isExtended));
  // Not forgiven: scrollbars, and a screen the computer does not have.
  assert.equal(screenCheck({ headless: false, hostDisplays, gate: { ...seen, scrollbar: 0 } }).ok, false);
  assert.equal(screenCheck({ headless: false, hostDisplays, gate: { ...seen, screenW: 1234 } }).ok, false);
  // With one monitor a shown window must be the declared screen.
  assert.equal(screenCheck({ headless: false, hostDisplays: [hostDisplays[1]], gate: { isExtended: true } }).ok, false);
});

test('gate: monitors that cannot be compared (scale 2) do not switch the one-screen rule off', () => {
  const retina = { classicScrollbars: true, monitors: [{ ...HOST.monitors[0], dpr: 2 }] };
  const table = macScreenLaunchArgs({ ...studio, screens: [studio.screens[0]] }, seeded(3));
  const page = { isExtended: false, scrollbar: 0, colorGamutP3: false };
  const one = screenCheck({ args: table, gate: page, hostLayout: retina });
  assert.equal(one.ok, true, one.detail);
  assert.match(one.detail, /cannot be compared/);
  const three = ["--screen-info={0,0 2560x1440 colorDepth=24 workAreaTop=30 isInternal=0}{2560,0 3840x2160 colorDepth=24 workAreaTop=30 isInternal=0}", '--window-size=1200,900', '--window-position=100,100', MAC_SRGB_PROFILE_ARG];
  assert.match(screenCheck({ args: three, gate: { isExtended: true, colorGamutP3: false }, hostLayout: retina }).detail, /declares 2 screens/);
  assert.equal(screenCheck({ args: three, gate: { isExtended: true, colorGamutP3: false }, hostLayout: retina }).ok, false);
  const past = macScreenLaunchArgs({ ...studio, screens: studio.past_screens.slice(0, 1) }, seeded(3));
  assert.equal(screenCheck({ args: past, gate: page, hostLayout: retina }).ok, false);
  for (const bad of [{ isExtended: true }, { isExtended: undefined }, { availLeft: 500 }, { availH: 1000 }, { availW: 2000 }, { availTop: 55 }]) {
    assert.equal(screenCheck({ args: table, gate: { ...page, ...bad }, hostLayout: retina }).ok, false, JSON.stringify(bad));
    assert.equal(screenCheck({ args: table, gate: { ...page, ...bad }, hostLayout: { classicScrollbars: true, monitors: [] } }).ok, false, JSON.stringify(bad));
  }
  const change = (from, to) => table.map((a, i) => (i === 0 ? a.replace(from, to) : a));
  const dock = change(/(workAreaTop=\d+)( workAreaBottom=\d+)?/, '$1 workAreaBottom=200');
  assert.match(screenCheck({ args: dock, gate: { ...page, availH: 1440 - 30 - 200 }, hostLayout: retina }).detail, /Dock of 200/);
  const doubled = change('2560x1440 devicePixelRatio=1', '5120x2880 devicePixelRatio=2');
  assert.notEqual(doubled[0], table[0]);
  assert.equal(screenCheck({ args: doubled, gate: { ...page, dpr: 2 }, hostLayout: retina }).ok, false);
});

test('gate: a computer whose monitors could not be read confirms nothing on a desktop Mac', () => {
  const result = screenCheck({ hostLayout: { unreadable: 'osascript timed out' } });
  assert.equal(result.ok, false);
  assert.match(result.detail, /could not be read/);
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
    headless, launchArgs: args, switches, languages, hostLayout, screenResolution: 'none', allowedVersions: ['158'], chromeVersion: '158', kernel: BUILD })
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

test('createProfile: a desktop Mac stores one screen, whatever the computer has; without a reader a screen of the table', { skip: process.platform !== 'darwin' && 'host OS is not a Mac' }, async () => {
  const own = await created({ hostMonitors: () => HOST });
  assert.equal(parseScreenLayout(own.launch_args).length, 1);
  assert.ok(['2560x1440', '3840x2160'].includes(((s) => `${s.width}x${s.height}`)(parseScreenInfoArg(own.launch_args))));
  assert.ok(own.launch_args.includes(MAC_SCROLLBAR_ARG));
  assert.deepEqual(own.launch_args.slice(-2), macUiLanguageArgs(own.languages[0]));
  const table = await created({});
  assert.equal(parseScreenLayout(table.launch_args).length, 1);
});
