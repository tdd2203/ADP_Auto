// Round 6: two holes of the rebuild gate on a Mac host, both reproduced on TEST profiles (2026-12-03,
// out/score/round-06/). (a) a rebuilt profile reporting another macOS version than its source passed (24/24);
// (b) the faithful rebuild of a source with a pinned screen_resolution and no --screen-info failed `screen` and
// `launchArgs`. The page values below are the ones measured then; the rest of the probe is the fixture's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gateRebuilt } from './gate.js';
import { settingsFromLaunch } from './settings.js';
import { newBundle } from './bundle.js';
import { GATE_RULES, MAC_PRESETS, macScreenLaunchArgs, macUserAgent, parseScreenInfoArg } from '../../platform/index.js';

const BUILD = '155.0.8059.40';
const m4max = MAC_PRESETS.find((p) => p.chip === 'Apple M4 Max');
const { unmasked_vendor: vendor, unmasked_renderer: renderer } = m4max.webgl_config;
const UA = macUserAgent(BUILD);
const LANGS = 'vi-VN,vi,en-US,en';
const SEEDS = { canvas_id: 11, webgl_image_id: 12, audio_id: 13, client_rects_id: -14 };
const ARGS = macScreenLaunchArgs(m4max, () => 0.5);
const arg = (list, name) => list?.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
// The pinned source of the reproduction, as its page reported it (hidden).
const PINNED = { probe: '1512 982 1512 942 24 1', window: '1512,982' };
const PAGE = { screenW: 1512, screenH: 982, availW: 1512, availH: 942, availTop: 0, dpr: 1, outerW: 1512, outerH: 982,
  colorDepth: 24, colorGamutP3: false, cssScreenMatch: true, cssDprMatch: true };

const LAUNCH = { langs: LANGS, screenSize: '1512,982', webrtcDisabled: false, webrtcAddress: true, webrtcStun: true, webrtcPolicy: false,
  speechReplaced: false, mediaDevices: false, mediaMask: { audioinput: 0, videoinput: 0, audiooutput: 1 }, macAddress: 'AA-BB-CC-DD-EE-FF', deviceName: 'Mac-TEST', webgpu: 'match' };

const uaData = (platformVersion) => JSON.stringify({ platform: 'macOS', ...(platformVersion ? { platformVersion } : {}), architecture: 'arm', bitness: '64', model: '', mobile: false, wow64: false,
  fullVersionList: [{ brand: 'Google Chrome', version: BUILD }] });
const measured = ({ screen = PINNED.probe, version = '15.7.1', mode = 'hidden' } = {}) => ({
  mode, userAgent: UA.replace(BUILD, '155.0.0.0'), webgl: JSON.stringify({ vendor, renderer }), hardwareConcurrency: 16, deviceMemory: 8,
  languages: LANGS, screen, uaData: uaData(version),
});
const bundle = ({ launch = LAUNCH, switches = { scaleFactor: null, windowSize: PINNED.window }, ...source } = {}) => newBundle({
  exported_at: '2026-12-03T00:00:00.000Z',
  source: { profile_id: 'abc1', profile_no: '9', name: 'TEST-mac', group_id: '0', remark: '' },
  layers: ['cookie', 'config', 'fingerprint'], cookies: [],
  config: { ua: UA, engine_version: BUILD, fingerprint_config: {}, user_proxy_config: { proxy_soft: 'other', proxy_host: 'h' } },
  fingerprint: { measured: measured(source), gaps: [] }, settings: settingsFromLaunch(launch, switches), noise: { seeds: SEEDS },
});
const infoBundle = (screen, extra = {}) => {
  const s = parseScreenInfoArg(ARGS);
  return bundle({
    launch: { ...LAUNCH, screenSize: null },
    switches: { scaleFactor: null, windowSize: arg(ARGS, 'window-size'), screenInfo: arg(ARGS, 'screen-info'), windowPosition: arg(ARGS, 'window-position'), colorProfile: arg(ARGS, 'force-color-profile'), blinkOff: arg(ARGS, 'disable-blink-features') },
    screen: screen ?? `${s.width} ${s.height} ${s.width} ${s.availHeight} ${s.colorDepth} 2`,
    ...extra,
  });
};
const infoPage = () => {
  const s = parseScreenInfoArg(ARGS);
  const [outerW, outerH] = arg(ARGS, 'window-size').split(',').map(Number);
  return { screenW: s.width, screenH: s.height, availW: s.width, availH: s.availHeight, availTop: s.availTop, dpr: 2, outerW, outerH,
    colorDepth: s.colorDepth, colorGamutP3: true, cssScreenMatch: true, cssDprMatch: true };
};

/** What the gate reads on the rebuilt profile. */
function rebuilt({ version = '15.7.1', page = PAGE, switches = { scaleFactor: null, windowSize: PINNED.window, screenInfo: null } } = {}) {
  return {
    kernel: BUILD, seeds: SEEDS, switches,
    probe: { ...measured({ version }), canvas: 'c1' },
    gate: {
      navigatorPlatform: 'MacIntel', uaOsToken: 'Macintosh; Intel Mac OS X 10_15_7', uaFullVersion: BUILD,
      webgpuAdapter: true, webgpuVendor: 'apple', webgpuArch: 'metal-3', webgpuSubgroupMin: 32, webgpuSubgroupMax: 32, webglMaxVertexUniformVectors: 1024,
      ...page, canvasDiff1b: 0, canvasSameUrl: true, canvasDecodedDiff: 0, audioDeterministic: true, audioA1: '1.0', voicesCount: 199, voicesLocal: 180,
      fontsMacOnly: 'Menlo', fontsWindowsOnly: '', timezone: 'Asia/Saigon', tzOffsets: '-420/-420',
    },
  };
}
const ads = { getActive: async () => ({ active: false }), getProfile: async () => ({ ip_country: 'vn' }) };
const gate = (b, m) => gateRebuilt(ads, 'new1', b, { os: 'mac', hostChip: 'Apple M4 Max', measure: async () => m });
const failing = (r) => r.checks.filter((c) => c.enforced && !c.ok).map((c) => c.id).sort();
const infoSwitches = { scaleFactor: null, windowSize: arg(ARGS, 'window-size'), screenInfo: arg(ARGS, 'screen-info'),
  windowPosition: arg(ARGS, 'window-position'), colorProfile: arg(ARGS, 'force-color-profile'), blinkOff: arg(ARGS, 'disable-blink-features') };

test('a rebuild must report exactly the source\'s macOS version', async () => {
  // a --screen-info source, so that nothing about hole (b) is involved
  const page = { page: infoPage(), switches: infoSwitches };
  assert.deepEqual(failing(await gate(infoBundle(), rebuilt(page))), []);
  // 26.2.0 passed on the real rebuild; also another build of the same major, and one older than the source's
  for (const version of ['26.2.0', '15.7.0', '15.5.0', undefined]) {
    const m = rebuilt(page);
    m.probe.uaData = uaData(version);
    const r = await gate(infoBundle(), m);
    assert.deepEqual([r.verdict, failing(r)], ['fail', ['osVersion']], String(version));
    assert.match(r.fails[0], /expected the source's 15\.7\.1/);
  }
});

test('a source older than its chip\'s first macOS is still rebuilt as it was', async () => {
  const r = await gate(bundle({ version: '14.7.1' }), rebuilt({ version: '14.7.1' }));
  assert.deepEqual(failing(r), []);
});

test('a bundle that did not record platformVersion keeps the chip\'s lower bound', async () => {
  const b = bundle({ version: null });
  assert.deepEqual(failing(await gate(b, rebuilt({ version: '15.7.1' }))), []);
  assert.deepEqual(failing(await gate(b, rebuilt({ version: '14.0.0' }))), ['osVersion']);
});

test('a new profile\'s osVersion rule is unchanged: any version from the chip\'s first macOS', () => {
  for (const [pv, ok] of [['15.1.0', true], ['26.2.0', true], ['15.0.0', false], [null, false]]) assert.equal(GATE_RULES.mac.osVersion(pv, m4max), ok, String(pv));
});

test('pinned source without --screen-info: the faithful rebuild passes', async () => {
  const r = await gate(bundle(), rebuilt());
  assert.deepEqual([r.verdict, r.fails], ['pass', []]);
  for (const id of ['screen', 'launchArgs']) assert.ok(r.checks.some((c) => c.id === id && c.ok && c.enforced), id);
});

test('pinned source without --screen-info: any screen value other than the source\'s fails', async () => {
  const wrong = [{ screenW: 1728 }, { screenH: 1117 }, { availW: 1500 }, { availH: 982 }, { colorDepth: 30 }, { dpr: 2 },
    { cssScreenMatch: false }, { cssDprMatch: false }, { outerW: 1600 }, { outerH: 0 }];
  for (const change of wrong) {
    const r = await gate(bundle(), rebuilt({ page: { ...PAGE, ...change } }));
    assert.deepEqual(failing(r), ['screen'], JSON.stringify(change));
  }
  // the headless default is no machine's screen, even for a source that reported it
  const r = await gate(bundle({ screen: '800 600 800 600 24 1' }), rebuilt({ page: { ...PAGE, screenW: 800, screenH: 600, availW: 800, availH: 600, outerW: 780, outerH: 500 } }));
  assert.deepEqual(failing(r), ['screen']);
});

test('pinned source without --screen-info: a --screen-info on the rebuilt process, or unreadable switches, fail launchArgs', async () => {
  for (const switches of [{ scaleFactor: null, windowSize: PINNED.window, screenInfo: arg(ARGS, 'screen-info') }, null]) {
    assert.deepEqual(failing(await gate(bundle(), rebuilt({ switches }))), ['launchArgs']);
  }
});

test('pinned source that stored a scale factor and window size: both must reach the rebuilt process', async () => {
  const b = bundle({ switches: { scaleFactor: '1', windowSize: '1200,800' } });
  const ok = { scaleFactor: '1', windowSize: '1200,800', screenInfo: null };
  const page = { ...PAGE, outerW: 1200, outerH: 800 };
  assert.deepEqual(failing(await gate(b, rebuilt({ page, switches: ok }))), []);
  for (const bad of [{ ...ok, scaleFactor: null }, { ...ok, windowSize: '1512,982' }]) {
    assert.deepEqual(failing(await gate(b, rebuilt({ page, switches: bad }))), ['launchArgs']);
  }
});

test('pinned source measured in a shown window: its page showed the computer, so only the pin is compared', async () => {
  const b = bundle({ mode: 'visible', screen: '3840 2160 3840 2135 30 1' });
  assert.deepEqual(failing(await gate(b, rebuilt())), []);
  assert.deepEqual(failing(await gate(b, rebuilt({ page: { ...PAGE, screenW: 1440 } }))), ['screen']);
});

test('pinned source: the process may carry no scale factor the source did not store', async () => {
  const switches = { scaleFactor: '2', windowSize: PINNED.window, screenInfo: null };
  assert.deepEqual(failing(await gate(bundle(), rebuilt({ switches }))), ['launchArgs']);
});

test('pinned source whose own screen cannot be compared (shown window, or none recorded): dpr and scale factor still hold', async () => {
  for (const source of [{ mode: 'visible', screen: '3840 2160 3840 2135 30 1' }, { screen: '' }]) {
    const b = bundle(source);
    assert.deepEqual(failing(await gate(b, rebuilt())), [], JSON.stringify(source));
    assert.deepEqual(failing(await gate(b, rebuilt({ page: { ...PAGE, dpr: 2 } }))), ['screen']);
    const switches = { scaleFactor: '2', windowSize: PINNED.window, screenInfo: null };
    assert.deepEqual(failing(await gate(b, rebuilt({ page: { ...PAGE, dpr: 2 }, switches }))), ['launchArgs', 'screen']);
  }
});

test('--screen-info source: the rebuild is also held to what the source reported', async () => {
  const m = () => rebuilt({ page: infoPage(), switches: infoSwitches });
  assert.deepEqual(failing(await gate(infoBundle(), m())), []);
  const s = parseScreenInfoArg(ARGS);
  const other = infoBundle(`${s.width} ${s.height} ${s.width} ${s.availHeight - 10} ${s.colorDepth} 2`);
  const r = await gate(other, m());
  assert.deepEqual(failing(r), ['screen']);
  assert.match(r.fails[0], /as the source reported/);
  // a shown-window measurement is not comparable with a hidden rebuild
  assert.deepEqual(failing(await gate(infoBundle('3840 2160 3840 2135 30 1', { mode: 'visible' }), m())), []);
});

test('Windows rebuild rules are untouched', () => {
  assert.equal(GATE_RULES.windows.rebuiltChecks, null);
  assert.equal(GATE_RULES.windows.osVersion('15.0.0', { source_platform_version: '19.0.0' }), true);
  assert.equal(GATE_RULES.windows.osVersion('11.0.0', { source_platform_version: '11.0.0' }), false);
  assert.equal(GATE_RULES.windows.osVersion('10.0.0', { source_platform_version: '19.0.0' }), true);
});
