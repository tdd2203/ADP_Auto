// Round 7 (out/score/round-07/, 2026-12-03): the rebuild gate on a Mac host. Page values of the sources are the ones
// measured then on TEST profiles (hidden, Chrome 155); the rest of the probe is the fixture's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gateRebuilt } from './gate.js';
import { settingsFromLaunch, screenForRebuild } from './settings.js';
import { newBundle } from './bundle.js';
import { screenSwitches } from '../adspower/noise.js';
import { MAC_PRESETS, macScreenLaunchArgs, macUserAgent, parseScreenInfoArg } from '../../platform/index.js';

const BUILD = '155.0.8059.40';
const m4max = MAC_PRESETS.find((p) => p.chip === 'Apple M4 Max');
const { unmasked_vendor: vendor, unmasked_renderer: renderer } = m4max.webgl_config;
const UA = macUserAgent(BUILD);
const LANGS = 'vi-VN,vi,en-US,en';
const SEEDS = { canvas_id: 11, webgl_image_id: 12, audio_id: 13, client_rects_id: -14 };
const ARGS = macScreenLaunchArgs(m4max, () => 0.5);
const arg = (list, name) => list?.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const LAUNCH = { langs: LANGS, screenSize: '1512,982', webrtcDisabled: false, webrtcAddress: true, webrtcStun: true, webrtcPolicy: false,
  speechReplaced: false, mediaDevices: false, mediaMask: { audioinput: 0, videoinput: 0, audiooutput: 1 }, macAddress: 'AA-BB-CC-DD-EE-FF', deviceName: 'Mac-TEST', webgpu: 'match' };
const uaData = JSON.stringify({ platform: 'macOS', platformVersion: '15.7.1', architecture: 'arm', bitness: '64', model: '', mobile: false, wow64: false,
  fullVersionList: [{ brand: 'Google Chrome', version: BUILD }] });

// What the sources of the round reported: `screen`, `window`, the screen switches, and whether CSS == JS.
const PINNED = { pin: '1512,982', screen: '1512 982 1512 942 24 1', window: '1512 982 1512 895', switches: { scaleFactor: null, windowSize: '1512,982' }, css: true };
const PINNED_WINDOW = { ...PINNED, window: '1200 800 1200 713', switches: { scaleFactor: null, windowSize: '1200,800' } };
const SCALE2 = { pin: '1512,982', screen: '756 491 756 471 24 2', window: '1512 982 1512 895', switches: { scaleFactor: '2', windowSize: '1512,982' }, css: false };
const SCALE15 = { pin: '1920,1080', screen: '1280 720 1280 693 24 1.5', window: '1200 800 1200 713', switches: { scaleFactor: '1.5', windowSize: '1200,800' }, css: false };
const info = parseScreenInfoArg(ARGS);
const [INFO_W, INFO_H] = arg(ARGS, 'window-size').split(',').map(Number);
const INFO = { pin: null, screen: `${info.width} ${info.height} ${info.width} ${info.availHeight} ${info.colorDepth} 2`, window: `${INFO_W} ${INFO_H} ${INFO_W} ${INFO_H - 87}`,
  switches: { scaleFactor: null, windowSize: arg(ARGS, 'window-size'), screenInfo: arg(ARGS, 'screen-info'), windowPosition: arg(ARGS, 'window-position'), colorProfile: arg(ARGS, 'force-color-profile'), blinkOff: arg(ARGS, 'disable-blink-features') }, css: true };

const measured = (m, mode = 'hidden') => ({ mode, userAgent: UA.replace(BUILD, '155.0.0.0'), webgl: JSON.stringify({ vendor, renderer }), hardwareConcurrency: 16, deviceMemory: 8,
  languages: LANGS, screen: m.screen, window: m.window, uaData });
const bundle = (m, mode) => newBundle({
  exported_at: '2026-12-03T00:00:00.000Z',
  source: { profile_id: 'abc1', profile_no: '9', name: 'TEST-mac', group_id: '0', remark: '' },
  layers: ['cookie', 'config', 'fingerprint'], cookies: [],
  config: { ua: UA, engine_version: BUILD, fingerprint_config: {}, user_proxy_config: { proxy_soft: 'other', proxy_host: 'h' } },
  fingerprint: { measured: measured(m, mode), gaps: [] },
  settings: settingsFromLaunch({ ...LAUNCH, screenSize: m.pin }, m.switches), noise: { seeds: SEEDS },
});

/** What the gate reads on a rebuilt profile that shows `m`, with single page values or switches replaced. */
function shows(m, { page = {}, switches = m.switches, window = m.window } = {}) {
  const [screenW, screenH, availW, availH, colorDepth, dpr] = m.screen.split(' ').map(Number);
  const [outerW, outerH] = window.split(' ').map(Number);
  const mac = Boolean(m.switches?.screenInfo);
  return {
    kernel: BUILD, seeds: SEEDS, switches,
    probe: { ...measured({ ...m, window }), canvas: 'c1' },
    gate: {
      navigatorPlatform: 'MacIntel', uaOsToken: 'Macintosh; Intel Mac OS X 10_15_7', uaFullVersion: BUILD,
      webgpuAdapter: true, webgpuVendor: 'apple', webgpuArch: 'metal-3', webgpuSubgroupMin: 32, webgpuSubgroupMax: 32, webglMaxVertexUniformVectors: 1024,
      screenW, screenH, availW, availH, availTop: mac ? info.availTop : 0, dpr, outerW, outerH, colorDepth, colorGamutP3: mac, cssScreenMatch: m.css, cssDprMatch: true,
      canvasDiff1b: 0, canvasSameUrl: true, canvasDecodedDiff: 0, audioDeterministic: true, audioA1: '1.0', voicesCount: 199, voicesLocal: 180,
      fontsMacOnly: 'Menlo', fontsWindowsOnly: '', timezone: 'Asia/Saigon', tzOffsets: '-420/-420',
      ...page,
    },
  };
}
const ads = { getActive: async () => ({ active: false }), getProfile: async () => ({ ip_country: 'vn' }) };
const gate = (b, m) => gateRebuilt(ads, 'new1', b, { os: 'mac', hostChip: 'Apple M4 Max', measure: async () => m });
const failing = (r) => r.checks.filter((c) => c.enforced && !c.ok).map((c) => c.id).sort();

test('scale factor other than 1 on a pinned source: the faithful rebuild passes (JS screen = pin / factor, CSS keeps the pin)', async () => {
  for (const m of [SCALE2, SCALE15]) {
    const r = await gate(bundle(m), shows(m));
    assert.deepEqual([r.verdict, r.fails], ['pass', []], m.switches.scaleFactor);
  }
});

test('scale factor other than 1: another factor, or none, on the rebuild fails', async () => {
  const scale3 = { ...SCALE2, screen: '504 327 504 314 24 3', switches: { ...SCALE2.switches, scaleFactor: '3' } };
  const none = { ...PINNED };
  for (const other of [scale3, none]) assert.deepEqual(failing(await gate(bundle(SCALE2), shows(other))), ['launchArgs', 'screen']);
  // the page alone gives it away, also if the process claimed the stored factor
  assert.deepEqual(failing(await gate(bundle(SCALE2), shows(scale3, { switches: SCALE2.switches }))), ['screen']);
});

test('scale factor other than 1: CSS == JS would not be what the source showed; CSS dpr still has to match', async () => {
  for (const page of [{ cssScreenMatch: true }, { cssDprMatch: false }]) assert.deepEqual(failing(await gate(bundle(SCALE2), shows(SCALE2, { page }))), ['screen']);
});

test('scale factor, source measured in a shown window: the screen is held to pin / factor', async () => {
  const shown = (m) => bundle({ ...m, screen: '3840 2160 3840 2135 30 1', window: '1400 900 1400 813' }, 'visible');
  for (const m of [SCALE2, SCALE15]) assert.deepEqual(failing(await gate(shown(m), shows(m))), [], m.switches.scaleFactor);
  assert.deepEqual(failing(await gate(shown(SCALE2), shows(SCALE2, { page: { screenW: 1512, screenH: 982 } }))), ['screen']);
  // 327 * 3 = 981: one rounded pixel of the pin is not a difference
  const third = { ...SCALE2, screen: '504 327 504 314 24 3', switches: { scaleFactor: '3', windowSize: '1512,982' } };
  assert.deepEqual(failing(await gate(shown(third), shows(third))), []);
});

test('window: any of the four numbers other than the source\'s fails, on both kinds of stored screen', async () => {
  for (const m of [PINNED, INFO, SCALE2]) {
    assert.deepEqual(failing(await gate(bundle(m), shows(m))), []);
    const four = m.window.split(' ').map(Number);
    for (let i = 0; i < 4; i++) {
      const window = four.map((v, k) => (k === i ? v - 1 : v)).join(' ');
      const r = await gate(bundle(m), shows(m, { window }));
      assert.deepEqual(failing(r), ['screen'], `${m.screen} ${window}`);
      assert.match(r.fails[0], /window=/);
    }
  }
  // the control that passed on the real rebuild before this round: a window nobody stored
  assert.deepEqual(failing(await gate(bundle(PINNED), shows(PINNED, { window: '800 500 800 413', switches: { scaleFactor: null, windowSize: '800,500' } }))), ['screen']);
});

test('window, source measured in a shown window: the outer size must be the stored one or the pin', async () => {
  const shown = bundle({ ...PINNED, window: '1400 900 1400 813' }, 'visible');
  assert.deepEqual(failing(await gate(shown, shows(PINNED))), []);
  assert.deepEqual(failing(await gate(shown, shows(PINNED, { window: '800 500 800 413' }))), ['screen']);
});

test('a pinned source with a --window-size of its own and no scale factor gets it back', async () => {
  const b = bundle(PINNED_WINDOW);
  assert.equal(b.settings.launch_args, null, 'the launch data alone do not carry it');
  assert.deepEqual(screenForRebuild(b, 'mac'), { launch_args: ['--window-size=1200,800'], screen_resolution: '1512_982', gap: null });
  assert.deepEqual(failing(await gate(b, shows(PINNED_WINDOW))), []);
  // what the rebuild reported before this round: AdsPower's own window
  assert.deepEqual(failing(await gate(b, shows(PINNED))), ['launchArgs', 'screen']);
  // nothing is carried: AdsPower's own window, a shown window, Windows, no recorded window
  assert.equal(screenForRebuild(bundle(PINNED), 'mac').launch_args, null);
  assert.equal(screenForRebuild(bundle(PINNED_WINDOW, 'visible'), 'mac').launch_args, null);
  assert.equal(screenForRebuild(b, 'windows').launch_args, null);
  assert.equal(screenForRebuild(bundle({ ...PINNED, window: undefined }), 'mac').launch_args, null);
});

test('--screen-info source: window position, colour profile and scale factor on the process must be the stored ones', async () => {
  const r = await gate(bundle(INFO), shows(INFO, { switches: { ...INFO.switches, windowPosition: '1,40' } }));
  // passed 24/24 on the real rebuild before this round
  assert.deepEqual(failing(r), ['launchArgs']);
  for (const change of [{ windowPosition: null }, { colorProfile: 'srgb' }, { scaleFactor: '3' }]) {
    assert.deepEqual(failing(await gate(bundle(INFO), shows(INFO, { switches: { ...INFO.switches, ...change } }))), ['launchArgs'], JSON.stringify(change));
  }
});

test('launch switches that could not be read are reported as unreadable, never passed', async () => {
  // what the real reader gives for a command line it can open but finds no screen switch in
  const empty = screenSwitches('/x/SunBrowser --extended-parameters=abc --no-first-run');
  assert.deepEqual(empty, { scaleFactor: null, windowSize: null });
  for (const m of [PINNED, SCALE2, INFO]) {
    for (const switches of [empty, { ...empty, screenInfo: null }, null]) {
      const r = await gate(bundle(m), shows(m, { switches }));
      assert.deepEqual(failing(r), ['launchArgs'], JSON.stringify(switches));
      assert.match(r.fails.join(), /unreadable/);
    }
  }
});
