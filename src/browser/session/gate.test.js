// The verify gate on a profile rebuilt from a bundle: what it expects, and that it only reports.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gateRebuilt, expectedOfBundle, excused } from './gate.js';
import { WINDOWS_PRESETS } from '../adspower/hardware-presets.js';

const preset = WINDOWS_PRESETS.find((p) => p.key === 'desktop_rtx4060');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.8059.40 Safari/537.36';
const ARGS = ['--force-device-scale-factor=1', '--window-size=1152,648'];
const LANGS = ['vi-VN', 'vi', 'en-US', 'en'];
const { unmasked_vendor: vendor, unmasked_renderer: renderer } = preset.webgl_config;
const bundle = (over = {}) => ({
  source: { profile_id: 'old1' }, config: { ua: UA, engine_version: '155.0.8059.1' },
  fingerprint: { measured: { webgl: JSON.stringify({ vendor, renderer }), hardwareConcurrency: 16, deviceMemory: 8, languages: LANGS.join(',') } },
  settings: { config: { screen_resolution: '1920_1080' }, languages: LANGS, launch_args: ARGS, webgpu_switch: '1', gaps: [] }, ...over,
});
const good = () => ({
  kernel: '155.0.8059.1', seeds: { canvas_id: 1, webgl_image_id: 2, audio_id: 3, client_rects_id: 4 }, switches: { scaleFactor: '1', windowSize: '1152,648' },
  probe: {
    userAgent: UA, hardwareConcurrency: 16, deviceMemory: 8, languages: LANGS.join(','), canvas: 'a', webgl: JSON.stringify({ vendor, renderer }),
    uaData: JSON.stringify({ platform: 'Windows', platformVersion: '15.0.0', architecture: 'x86', bitness: '64', fullVersionList: [{ brand: 'Google Chrome', version: '155.0.8059.40' }] }),
  },
  gate: {
    navigatorPlatform: 'Win32', uaOsToken: 'Windows NT 10.0; Win64; x64', webgpuAdapter: true, webgpuVendor: 'nvidia', webgpuArch: 'lovelace', webgpuSubgroupMin: 8, webgpuSubgroupMax: 32, webglMaxVertexUniformVectors: 4096, // what this Intel host shows under an NVIDIA label
    screenW: 1920, screenH: 1080, availW: 1920, availH: 1040, dpr: 1, outerW: 1136, outerH: 640, availTop: 0, cssScreenMatch: true,
    canvasDiff1b: 4, canvasSameUrl: false, canvasDecodedDiff: 30, audioDeterministic: true, voicesCount: 22, voicesLocal: 3,
    fontsWindowsOnly: 'Segoe UI', fontsMacOnly: '', timezone: 'Asia/Saigon', tzOffsets: '-420/-420',
  },
});

/** Records every call; one that is not listed as read-only is an error. */
function watchedAds(over = {}) {
  const calls = [];
  const known = { getActive: async () => ({ active: false }), getProfile: async () => ({ ip_country: 'vn' }), ...over };
  return new Proxy({}, {
    get: (_, k) => (k === 'calls' ? calls : (...a) => {
      calls.push(k);
      if (!known[k]) throw new Error(`the gate called ads.${String(k)}`);
      return known[k](...a);
    }),
  });
}
const run = (measured, b = bundle(), ads = watchedAds()) => gateRebuilt(ads, 'new1', b, { os: 'windows', measure: async () => measured });
const failing = (r) => r.checks.filter((c) => c.enforced && !c.ok).map((c) => c.id);

test('expected machine = the source, not a drawn preset', () => {
  const e = expectedOfBundle(bundle(), { os: 'windows', country: 'vn' });
  assert.deepEqual([e.preset.key, e.preset.hardware_concurrency, e.preset.gpu_vendor, e.preset.gpu_arch], ['desktop_rtx4060', '16', 'nvidia', 'lovelace']);
  assert.deepEqual(e.created, { chrome_version: '155', languages: LANGS, country: 'vn', screen_resolution: '1920_1080', launch_args: ARGS });
  assert.deepEqual(e.allowedVersions, ['155']);
  const other = expectedOfBundle(bundle({
    fingerprint: { measured: { webgl: JSON.stringify({ vendor: 'Google Inc. (AMD)', renderer: 'X' }), hardwareConcurrency: 12 } }, config: { ua: UA.replace('155', '156') },
  }), { os: 'windows' });
  assert.deepEqual([other.preset.key, other.preset.hardware_concurrency, other.preset.gpu_vendor, other.preset.gpu_arch, other.allowedVersions], ['source', '12', 'amd', undefined, ['156']]);
  assert.equal(expectedOfBundle(bundle({ fingerprint: null }), { os: 'windows' }), null);
});

test('pass: every check listed, canvas read-back only reported', async () => {
  const r = await run(good());
  assert.deepEqual([r.verdict, r.fails], ['pass', []]);
  assert.ok(r.passed === r.total && r.total > 15);
  // Reported, not counted: canvas read-back, and gpuCaps (Intel values under an NVIDIA label; bundles do not record them).
  assert.equal(r.reported.length, 2);
  assert.ok(r.checks.some((c) => c.id === 'gpuCaps' && !c.ok && !c.enforced && /cannot be checked/.test(c.detail) && /8\/32/.test(c.detail)));
  assert.ok(r.checks.some((c) => c.id === 'webgpu' && c.ok && c.detail === ''));
});

test('fail: reported per check, and nothing but read-only calls was made', async () => {
  for (const [id, change] of Object.entries({
    cores: (m) => { m.probe.hardwareConcurrency = 8; },
    webgpu: (m) => { m.gate.webgpuVendor = 'intel'; },
    languages: (m) => { m.probe.languages = 'vi-VN,vi,fr-FR,fr,en-US,en'; },
    version: (m) => { m.kernel = '156.0.0.1'; },
    timezone: (m) => { m.gate.timezone = 'America/New_York'; m.gate.tzOffsets = '300/240'; },
    launchArgs: (m) => { m.switches.windowSize = '1,1'; },
    'noise:canvas_id': (m) => { m.seeds.canvas_id = null; },
  })) {
    const m = good();
    change(m);
    const ads = watchedAds();
    const r = await run(m, bundle(), ads);
    assert.equal(r.verdict, 'fail', id);
    assert.equal(r.passed, r.total - r.fails.length);
    assert.deepEqual(failing(r), [id]);
    assert.deepEqual([...new Set(ads.calls)].sort(), ['getActive', 'getProfile'], 'no delete, update, write or create');
  }
});

test('not measured is a report too: an error, an open profile, a bundle without measurement', async () => {
  const broken = await gateRebuilt(watchedAds(), 'new1', bundle(), { os: 'windows', measure: async () => { throw new Error('no browser'); } });
  assert.deepEqual([broken.verdict, broken.error], ['not-measured', 'no browser']);
  const never = () => assert.fail('must not open it');
  const open = await gateRebuilt(watchedAds({ getActive: async () => ({ active: true }) }), 'new1', bundle(), { os: 'windows', measure: never });
  assert.match(open.error, /profile is open/);
  const bare = await gateRebuilt(watchedAds(), 'new1', bundle({ fingerprint: null }), { os: 'windows', measure: never });
  assert.match(bare.error, /no measurement of the source/);
  // an empty probe fails, it does not pass by having nothing to compare
  assert.equal((await run({ probe: null, gate: null })).verdict, 'fail');
});

test('bundles made earlier: no settings, no webgpu key, unknown country', async () => {
  const old = bundle();
  delete old.settings;
  const r = await run(good(), old, watchedAds({ getProfile: async () => null }));
  assert.deepEqual([r.verdict, failing(r)], ['pass', []]);
  assert.match(r.checks.find((c) => c.id === 'screen').detail, /cannot be checked/, 'the screen of an old bundle was never recorded: said, not passed and not failed');
  assert.ok(r.checks.some((c) => c.id === 'timezone' && !c.enforced));
  const bad = good();
  bad.gate.cssScreenMatch = false;
  assert.deepEqual(failing(await run(bad, old)), ['screen'], 'only the unknown size is excused');
  const wide = good();
  wide.gate.outerW = 9999;
  assert.deepEqual(failing(await run(wide, old)), ['screen']);
  const replaced = good();
  replaced.gate.voicesLocal = 0;
  assert.deepEqual(failing(await run(replaced, old)), []);
  const b = bundle();
  delete b.settings.webgpu_switch;
  assert.equal((await run(good(), b)).verdict, 'pass');
});

test('a faithful rebuild of a source made otherwise is not a failure; the same value that is NOT the source\'s is', async () => {
  const cases = {
    memory: [(m, b) => { m.probe.deviceMemory = 4; if (b) b.fingerprint.measured.deviceMemory = 4; }],
    'noise:audio_id': [(m, b) => { m.seeds.audio_id = null; if (b) b.noise = { seeds: { canvas_id: 1, webgl_image_id: 2, audio_id: null, client_rects_id: 4 } }; }],
    webgpu: [(m, b) => { m.gate.webgpuAdapter = false; if (b) b.settings.webgpu_switch = '0'; }],
    voices: [(m, b) => { m.gate.voicesLocal = 0; if (b) b.settings.config.speech_switch = '1'; }],
    launchArgs: [(m, b) => { m.switches = { scaleFactor: null, windowSize: null }; if (b) b.settings.launch_args = null; }],
  };
  for (const [id, [change]] of Object.entries(cases)) {
    const m = good();
    const b = bundle();
    change(m, b);
    const same = await run(m, b);
    assert.deepEqual([same.verdict, failing(same)], ['pass', []], id);
    assert.ok(same.reported.some((d) => /as on the source|cannot be checked/.test(d)), `${id}: listed, not hidden`);
    const n = good();
    change(n, null);
    assert.deepEqual(failing(await run(n)), [id], `${id}: not excused when the source is not like that`);
  }
  const mac = { platform: 'macOS', platformVersion: '15.0.0', architecture: 'arm', bitness: '64' };
  const b = bundle();
  b.fingerprint.measured.uaData = JSON.stringify(mac);
  assert.ok(excused(b, { probe: { uaData: JSON.stringify(mac) } }, 'windows').arch);
  assert.ok(!excused(b, { probe: { uaData: JSON.stringify({ ...mac, architecture: 'x86' }) } }, 'windows').arch);
  assert.ok(!excused(bundle(), good(), 'windows').arch);
});

test('opened exactly as stored, hidden, on a local page', async () => {
  let seen;
  await gateRebuilt(watchedAds(), 'new1', bundle(), { os: 'windows', measure: async (a, id, o) => { seen = { id, ...o }; return good(); } });
  assert.deepEqual([seen.id, seen.headless, seen.openArgs], ['new1', true, []]);
  assert.match(seen.url, /^http:\/\/localhost:\d+\/$/);
});

test('gpuCaps on a rebuild: listed with the real values, excused (bundles do not record them), WebGPU-disabled source as on the source', () => {
  const g = good();
  const ex = excused(bundle(), g, 'windows');
  assert.match(ex.gpuCaps, /cannot be checked: the bundle did not record the GPU capabilities/);
  const exp = expectedOfBundle(bundle(), { os: 'windows' });
  assert.deepEqual([exp.preset.gpu_caps.subgroup_min, exp.preset.gpu_caps.webgl_max_vertex_uniform_vectors], [32, 4095], 'an NVIDIA source is expected to have NVIDIA values');
});
