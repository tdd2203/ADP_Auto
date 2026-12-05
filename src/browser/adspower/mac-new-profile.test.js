// NEW profiles on a Mac host (round-2 fixes): client hints and full Chrome build written, a real Mac screen
// for hidden opens, presets of the host's chip only, noise seeds, and the gate rules that catch each.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower } from './index.js';
import { presetsForOs, pickPreset, MAC_PRESETS, WINDOWS_PRESETS } from './hardware-presets.js';
import { verifyProfile, identityOf, newSeen, addSeen } from './fingerprint-verify.js';
import { screenSwitches } from './noise.js';
import { HOST_TRAITS, GATE_RULES, macScreenLaunchArgs, macClientHints, macUserAgent, parseScreenInfoArg, parseMacDisplays, versionNumber } from '../../platform/index.js';

const BUILD = '155.0.8059.40';
const m4max = MAC_PRESETS.find((p) => p.chip === 'Apple M4 Max');
const seq = (...v) => { let i = 0; return () => v[i++ % v.length]; };

// ---- 1. client hints and the full Chrome build ------------------------------------------------------
test('macClientHints: all 7 keys, Apple Silicon values, a platform version the preset allows and the chip shipped with', () => {
  for (const preset of MAC_PRESETS) {
    for (const r of [0, 0.5, 0.999]) {
      const h = macClientHints(preset, () => r);
      assert.deepEqual(Object.keys(h).sort(), ['architecture', 'bitness', 'mobile', 'model', 'platform', 'platform_version', 'wow64']);
      assert.deepEqual([h.platform, h.architecture, h.bitness, h.mobile, h.wow64, h.model], ['macOS', 'arm', '64', '0', '0', '']);
      assert.ok(preset.ua_system_version.includes(`Mac OS X ${h.platform_version.split('.')[0]}`), `${preset.key} ${h.platform_version}`);
      assert.ok(versionNumber(h.platform_version) >= versionNumber(preset.min_os), `${preset.key} ${h.platform_version} < ${preset.min_os}`);
    }
  }
  assert.match(macClientHints(m4max, () => 0, ['Mac OS X 26']).platform_version, /^26\./);
});

test('macUserAgent carries the full build and refuses anything shorter', () => {
  assert.equal(macUserAgent(BUILD), `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${BUILD} Safari/537.36`);
  for (const bad of ['155', '', null]) assert.throws(() => macUserAgent(bad), /full build/);
});

// ---- 2. screen --------------------------------------------------------------------------------------
test('macScreenLaunchArgs: a screen of the preset at its dpr, menu bar reserved, window inside the available area', () => {
  for (const preset of MAC_PRESETS) {
    assert.ok(preset.screens.length, preset.key);
    for (const r of [0, 0.3, 0.7, 0.999]) {
      const args = macScreenLaunchArgs(preset, () => r);
      const s = parseScreenInfoArg(args);
      const own = preset.screens.find((x) => x.width === s.width && x.height === s.height);
      assert.ok(own, `${preset.key} ${s.width}x${s.height}`);
      assert.equal(s.dpr, own.dpr);
      assert.ok(s.availTop > 0);
      const [w, h] = args.find((a) => a.startsWith('--window-size=')).split('=')[1].split(',').map(Number);
      const [x, y] = args.find((a) => a.startsWith('--window-position=')).split('=')[1].split(',').map(Number);
      assert.ok(y >= s.availTop && x >= 0 && x + w <= s.width && y + h <= s.availTop + s.availHeight, `${preset.key} ${args.join(' ')}`);
      assert.ok(!args.some((a) => a.startsWith('--force-device-scale-factor')), 'it would divide the screen (measured)');
      assert.ok(args.includes(`--force-color-profile=${own.p3 === false ? 'srgb' : 'display-p3-d65'}`));
    }
  }
});

test('parseScreenInfoArg: physical pixels over dpr; null without the switch', () => {
  assert.deepEqual(parseScreenInfoArg(['--screen-info={3024x1964 devicePixelRatio=2 colorDepth=30 workAreaTop=76 workAreaBottom=140 isInternal=1}']),
    { width: 1512, height: 982, dpr: 2, colorDepth: 30, availTop: 38, availHeight: 874 });
  assert.equal(parseScreenInfoArg(['--window-size=1,2']), null);
  assert.equal(parseScreenInfoArg(null), null);
});

test('screenSwitches also reads --screen-info (spaces inside braces)', () => {
  assert.deepEqual(screenSwitches('/x/SunBrowser --a --screen-info={3024x1964 devicePixelRatio=2 workAreaTop=76} --window-size=1180,766 --z'),
    { scaleFactor: null, windowSize: '1180,766', screenInfo: '{3024x1964 devicePixelRatio=2 workAreaTop=76}' });
});

// ---- 3. presets of the host's chip ------------------------------------------------------------------
test('presetsForOs(mac): only the host chip has a weight, the others stay in the table with 0', () => {
  const list = presetsForOs('mac', { hostChip: 'Apple M3 Pro' });
  assert.equal(list.length, MAC_PRESETS.length);
  for (const p of list) assert.equal(p.weight > 0, p.chip === 'Apple M3 Pro', p.key);
  for (let r = 0; r < 1; r += 0.1) assert.equal(pickPreset(list, () => r).chip, 'Apple M3 Pro');
  assert.ok(MAC_PRESETS.every((p) => p.weight > 0), 'the table itself is not changed');
  assert.throws(() => pickPreset(presetsForOs('mac', { hostChip: 'Apple M9' })), /no hardware preset/);
  assert.equal(presetsForOs('windows', { hostChip: 'Apple M3 Pro' }), WINDOWS_PRESETS);
});

test('gpu_caps: filled from the real-Chrome measurement for Apple M4 Max only', () => {
  assert.deepEqual({ ...m4max.gpu_caps }, { subgroup_min: 32, subgroup_max: 32, webgl_max_vertex_uniform_vectors: 1024 });
  for (const p of MAC_PRESETS) assert.equal(Boolean(p.gpu_caps), p.chip === 'Apple M4 Max', p.key);
});

// ---- createProfile on a Mac host --------------------------------------------------------------------
class FakeAds extends AdsPower {
  calls = [];
  direct = [];
  constructor(options = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-mac-'));
    super({ apiKey: 'k', testApiKey: 't', testProxyIds: ['1'], minGapMs: 0, slowGapMs: 0, kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'p.json'), kernelBuild: () => BUILD, ...options });
  }
  async assertAccount() {}
  async assertChromeKernelDownloaded() {}
  async call(command, params) {
    this.calls.push([command, structuredClone(params)]);
    return command === 'create-browser' ? { profile_id: 'abc1', profile_no: '1' } : {};
  }
}
const withFakeFetch = async (fn) => {
  const real = globalThis.fetch;
  const direct = [];
  globalThis.fetch = async (url, init) => { direct.push(JSON.parse(init.body)); return { status: 200, text: async () => '{"code":0,"data":{}}' }; };
  try { return await fn(direct); } finally { globalThis.fetch = real; }
};
const create = (ads, hostOs, preset) => ads.createProfile({ name: 'TEST-x', proxyid: '1' }, { os: hostOs, preset, country: 'VN', fresh: true });

test('createProfile on a Mac: UA pinned to the kernel build, all 7 client hints written, screen launch args stored, still fresh', async () => {
  await withFakeFetch(async (direct) => {
    const ads = new FakeAds();
    const made = await create(ads, 'mac', m4max);
    const body = ads.calls.find(([c]) => c === 'create-browser')[1];
    assert.equal(body.fingerprint_config.ua, macUserAgent(BUILD));
    assert.equal(body.fingerprint_config.random_ua, undefined);
    assert.equal(body.fingerprint_config.browser_kernel_config.version, 'ua_auto', 'the kernel follows the pinned UA');
    assert.equal(body.fingerprint_config.screen_resolution, 'none');
    const hints = direct.find((d) => d.fingerprint_config.client_hints);
    assert.deepEqual(Object.keys(hints.fingerprint_config), ['client_hints']);
    assert.deepEqual(hints.fingerprint_config.client_hints, made.client_hints);
    assert.equal(Object.keys(made.client_hints).length, 7);
    assert.equal(made.client_hints.architecture, 'arm');
    const stored = ads.calls.find(([c]) => c === 'update-browser')[1].launch_args;
    assert.deepEqual(stored, made.launch_args);
    assert.ok(parseScreenInfoArg(stored));
    assert.equal(made.kernel_build, BUILD);
    assert.equal(ads.isFresh('abc1'), true);
  });
});

test('createProfile on a Mac refuses to create when the kernel build cannot be read or is another major', async () => {
  for (const build of [null, '156.0.8078.74']) {
    const ads = new FakeAds({ kernelBuild: () => build });
    await assert.rejects(() => create(ads, 'mac', m4max), /full build/);
    assert.ok(!ads.calls.some(([c]) => c === 'create-browser'));
  }
});

test('createProfile on Windows is unchanged: no pinned UA, no client hints, no screen-info', async () => {
  await withFakeFetch(async (direct) => {
    const ads = new FakeAds({ kernelBuild: () => { throw new Error('must not be read on Windows'); } });
    const preset = WINDOWS_PRESETS.find((p) => p.weight > 0);
    const made = await create(ads, 'windows', preset);
    const body = ads.calls.find(([c]) => c === 'create-browser')[1];
    assert.equal(body.fingerprint_config.ua, undefined);
    assert.deepEqual(body.fingerprint_config.random_ua.ua_version, ['155']);
    assert.deepEqual(direct.map((d) => Object.keys(d.fingerprint_config).includes('client_hints')), [false]);
    assert.ok(made.launch_args.includes('--force-device-scale-factor=1'));
    assert.equal(made.client_hints, null);
  });
});

// ---- gate -------------------------------------------------------------------------------------------
const ARGS = ['--screen-info={3024x1964 devicePixelRatio=2 colorDepth=30 workAreaTop=76 isInternal=1}', '--window-size=1180,766', '--window-position=100,60'];
const brands = (v) => [{ brand: 'Google Chrome', version: v }, { brand: 'Chromium', version: v }, { brand: 'Not)A;Brand', version: '24.0.0.0' }];
const good = () => ({
  probe: {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
    uaData: JSON.stringify({ platform: 'macOS', platformVersion: '15.6.1', architecture: 'arm', bitness: '64', fullVersionList: brands(BUILD) }),
    hardwareConcurrency: 16, deviceMemory: 32, languages: 'en-US,en', canvas: 'hash-1',
    webgl: JSON.stringify({ vendor: 'Google Inc. (Apple)', renderer: m4max.webgl_config.unmasked_renderer }),
  },
  gate: {
    navigatorPlatform: 'MacIntel', uaOsToken: 'Macintosh; Intel Mac OS X 10_15_7', webgpuAdapter: true, webgpuVendor: 'apple', webgpuArch: 'metal-3',
    webgpuSubgroupMin: 32, webgpuSubgroupMax: 32, webglMaxVertexUniformVectors: 1024, uaFullVersion: BUILD,
    screenW: 1512, screenH: 982, availW: 1512, availH: 944, availTop: 38, dpr: 2, colorDepth: 30, colorGamutP3: true, outerW: 1180, outerH: 766, cssScreenMatch: true, cssDprMatch: true,
    canvasDiff1b: 0, canvasSameUrl: true, canvasDecodedDiff: 21, audioDeterministic: true, audioA1: '124.04', audioA2: '124.04',
    voicesCount: 199, voicesLocal: 180, fontsWindowsOnly: '', fontsMacOnly: 'Menlo,Monaco', timezone: 'America/New_York', tzOffsets: '300/240',
  },
  kernel: BUILD,
  seeds: { canvas_id: 11, webgl_image_id: 12, audio_id: 13, client_rects_id: 14 },
  switches: { scaleFactor: null, windowSize: '1180,766', screenInfo: '{3024x1964 devicePixelRatio=2 colorDepth=30 workAreaTop=76 isInternal=1}' },
});
const args = (over = {}) => ({ os: 'mac', preset: m4max, chromeVersion: '155', allowedVersions: ['155'], languages: ['en-US', 'en'], country: 'us', launchArgs: ARGS, screenResolution: 'none', hostChip: 'Apple M4 Max', ...good(), ...over });
const failedIds = (over) => verifyProfile(args(over)).checks.filter((c) => c.enforced && !c.ok).map((c) => c.id);
const withUa = (over) => ({ probe: { ...good().probe, uaData: JSON.stringify({ ...JSON.parse(good().probe.uaData), ...over }) } });
const withGate = (over) => ({ gate: { ...good().gate, ...over } });

test('mac gate: a coherent new profile passes and runs 26 checks, dedup included', () => {
  const r = verifyProfile(args({ seen: newSeen() }));
  assert.deepEqual(r.fails, []);
  const ids = r.checks.map((c) => c.id);
  for (const id of ['gpuCaps', 'hostGpu', 'launchArgs', 'noise:canvas_id', 'noise:webgl_image_id', 'noise:audio_id', 'dedupCanvas', 'dedupAudio']) assert.ok(ids.includes(id), id);
  assert.equal(new Set(ids).size, ids.length);
});

test('mac gate catches each round-1 defect', () => {
  assert.deepEqual(failedIds(withUa({ architecture: 'x86' })), ['arch']);
  assert.deepEqual(failedIds(withUa({ fullVersionList: brands('155.0.8059.85') })), ['version']);
  assert.deepEqual(failedIds(withGate({ uaFullVersion: '155.0.8059.85' })), ['version']);
  // the headless default screen, as measured on 6/6 profiles of round 1
  const headless800 = withGate({ screenW: 800, screenH: 600, availW: 800, availH: 600, availTop: 0, dpr: 1, outerW: 1200, outerH: 880 });
  assert.deepEqual(failedIds(headless800), ['screen']);
  assert.deepEqual(failedIds({ ...headless800, launchArgs: null, switches: { scaleFactor: null, windowSize: '1200,880' } }), ['screen', 'launchArgs']);
  assert.deepEqual(failedIds({ preset: MAC_PRESETS.find((p) => p.chip === 'Apple M3 Max') }), ['renderer', 'hostGpu']);
  assert.deepEqual(failedIds({ seeds: null }), ['noise:canvas_id', 'noise:webgl_image_id', 'noise:audio_id']);
});

test('mac gate screen: size must be one of the preset, dpr, menu bar, window inside, CSS agrees, args on the process', () => {
  const cases = {
    'not a screen of this preset': { launchArgs: ['--screen-info={3840x2160 devicePixelRatio=2 workAreaTop=76}', ARGS[1]], switches: { windowSize: '1180,766', screenInfo: '{3840x2160 devicePixelRatio=2 workAreaTop=76}' }, ...withGate({ screenW: 1920, screenH: 1080, availW: 1920, availH: 1042 }) },
    'dpr 1': withGate({ dpr: 1 }),
    'no menu bar': withGate({ availTop: 0 }),
    'window wider than screen': withGate({ outerW: 1600 }),
    'CSS device size': withGate({ cssScreenMatch: false }),
    'CSS resolution': withGate({ cssDprMatch: false }),
    'colour depth': withGate({ colorDepth: 24 }),
    'no p3 gamut': withGate({ colorGamutP3: false }),
  };
  for (const [name, over] of Object.entries(cases)) assert.deepEqual(failedIds(over), ['screen'], name);
  assert.deepEqual(failedIds({ switches: { windowSize: '1180,766' } }), ['launchArgs']);
});

test('mac gate: unknown host chip or a preset without capability reference cannot pass hostGpu', () => {
  assert.deepEqual(failedIds({ hostChip: null }), ['hostGpu']);
  assert.deepEqual(failedIds(withGate({ webglMaxVertexUniformVectors: 4096 })), ['gpuCaps']);
});

// ---- 4. seeds and dedup -----------------------------------------------------------------------------
test('mac: seeds are read from the process; dedup compares rendered values AND seeds and always reports', () => {
  assert.equal(HOST_TRAITS.mac.seeds, true);
  assert.equal(GATE_RULES.mac.seedsRequired, true);
  const first = verifyProfile(args({ seen: newSeen() }));
  const dedup = first.checks.filter((c) => c.id.startsWith('dedup'));
  assert.deepEqual(dedup.map((c) => [c.id, c.ok]), [['dedupCanvas', true], ['dedupAudio', true]]);
  const seen = addSeen(newSeen(), identityOf({ os: 'mac', ...good() }));
  assert.deepEqual(failedIds({ seen }), ['dedupCanvas', 'dedupCanvas', 'dedupAudio', 'dedupAudio']);
  const noHash = verifyProfile(args({ seen, probe: { ...good().probe, canvas: null } })).fails;
  assert.ok(noHash.includes('noCanvasHash') && noHash.includes('duplicateCanvasSeed(11)'), 'never joined into one string: the dashboard strips values per entry');
  const g = good();
  const otherRender = { probe: { ...g.probe, canvas: 'hash-2' }, ...withGate({ audioA1: '125', audioA2: '125' }) };
  assert.deepEqual(failedIds({ seen, ...otherRender }), ['dedupCanvas', 'dedupAudio'], 'same seeds, other render');
  assert.deepEqual(failedIds({ seen, seeds: { canvas_id: 91, webgl_image_id: 92, audio_id: 93 } }), ['dedupCanvas', 'dedupAudio'], 'same render, other seeds');
  assert.deepEqual(failedIds({ seen, ...otherRender, seeds: { canvas_id: 91, webgl_image_id: 92, audio_id: 93 } }), []);
});

test('windows: dedup also reports on every run', () => {
  const r = verifyProfile({ os: 'windows', probe: {}, gate: {}, seeds: { canvas_id: 1, audio_id: 2 }, seen: newSeen(), preset: WINDOWS_PRESETS[0] });
  assert.deepEqual(r.checks.filter((c) => c.id.startsWith('dedup')).map((c) => c.ok), [true, true]);
});

// ---- shown window (measured 2026-12-03: it follows the computer's own screen, not --screen-info) -------
const DISPLAYS = [{ width: 3840, height: 2160, dpr: 1 }, { width: 2560, height: 1440, dpr: 1 }];
const shownGate = (over = {}) => withGate({ screenW: 3840, screenH: 2160, availW: 3840, availH: 2130, availTop: 30, dpr: 1, colorDepth: 24, outerW: 1088, outerH: 776, ...over });
const shown = (over = {}) => failedIds({ headless: false, hostDisplays: DISPLAYS, ...shownGate(), ...over });

test('mac gate, shown window: the screen must be one of this computer\'s displays, with a menu bar and the window inside', () => {
  assert.deepEqual(shown(), []);
  assert.deepEqual(shown({ hostDisplays: null }), ['screen'], 'displays unknown: cannot be checked');
  assert.deepEqual(shown(shownGate({ screenW: 1512, screenH: 982 })), ['screen'], 'not a display of this computer');
  assert.deepEqual(shown(shownGate({ dpr: 2 })), ['screen']);
  assert.deepEqual(shown(shownGate({ availTop: 0 })), ['screen']);
  assert.deepEqual(shown(shownGate({ outerW: 3900 })), ['screen']);
});

test('parseMacDisplays: logical size and dpr per display, from system_profiler', () => {
  const json = { SPDisplaysDataType: [{ spdisplays_ndrvs: [
    { _spdisplays_pixels: '3840 x 2160', _spdisplays_resolution: '3840 x 2160 @ 144.00Hz' },
    { _spdisplays_pixels: '3024 x 1964', _spdisplays_resolution: '1512 x 982 @ 120.00Hz' },
    { _spdisplays_pixels: '2560 x 1664', _spdisplays_resolution: '1470 x 956 @ 60.00Hz' },
    { _spdisplays_resolution: 'nonsense' },
  ] }] };
  assert.deepEqual(parseMacDisplays(json), [{ width: 3840, height: 2160, dpr: 1 }, { width: 1512, height: 982, dpr: 2 }, { width: 1470, height: 956, dpr: 2 }]);
  assert.deepEqual(parseMacDisplays({}), []);
});
