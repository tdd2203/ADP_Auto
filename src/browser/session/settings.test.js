import test from 'node:test';
import assert from 'node:assert/strict';
import { COUNTRY_LANGUAGE_LISTS } from '../adspower/languages.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { settingsFromLaunch, settingsForBundle, noiseModesForSeeds } from './settings.js';
import { configFromMeasurement, compareFingerprints, compareWithBundle, readSettings, weakFieldsForSeeds } from './fingerprint.js';
import { rebuildFingerprint, importBundle } from './import.js';
import { checkRetireBundle, restoreProfile, retireProfile } from './lifecycle.js';
import { exportProfile } from './export.js';
import { saveBundle } from './bundle.js';
import { CPU_VALUES } from '../adspower/hardware-presets.js';

// What a new-style profile is launched with (values made up, shape measured 2026-12-02).
const LAUNCH = {
  langs: 'vi-VN,vi,en-US,en', screenSize: '2560,1440', webrtcDisabled: false, webrtcAddress: true, webrtcStun: true, webrtcPolicy: false,
  speechReplaced: false, mediaDevices: true, mediaMask: null, macAddress: '00-11-22-33-44-55', deviceName: 'PC-TEST1', webgpu: 'match',
};
const SWITCHES = { scaleFactor: '1', windowSize: '1536,864' };
const cfg = (over, switches = SWITCHES) => settingsFromLaunch({ ...LAUNCH, ...over }, switches).config;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.8000.10 Safari/537.36';
const SEEDS = { canvas_id: 1, webgl_image_id: 2, audio_id: -3, client_rects_id: 4 };
const measured = (over = {}) => ({
  webgl: JSON.stringify({ vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, X)' }), hardwareConcurrency: 16, deviceMemory: 8,
  languages: 'vi-VN,vi,en-US,en', mode: 'hidden', screen: '2560 1440', ...over,
});
const bundle = (over = {}) => ({
  format: 'adspower-session-bundle', version: 1, exported_at: 'x', cookies: [],
  source: { profile_id: 'abc1', profile_no: '1', name: 'n', group_id: '0' },
  config: { ua: UA, engine_version: '155.0.8000.1', user_proxy_config: { proxy_soft: 'other', proxy_host: 'h' }, fingerprint_config: {} },
  fingerprint: { measured: measured(), gaps: [] }, noise: { seeds: SEEDS }, settings: settingsFromLaunch(LAUNCH, SWITCHES), ...over,
});
const oldBundle = (over) => {
  const b = bundle(over);
  delete b.settings;
  return b;
};

test('a new-style profile: every setting is carried', () => {
  assert.deepEqual(settingsFromLaunch(LAUNCH, SWITCHES), {
    config: {
      screen_resolution: '2560_1440', webrtc: 'forward', speech_switch: '0', media_devices: '1',
      mac_address_config: { model: '2', address: '00-11-22-33-44-55' }, device_name_switch: '2', device_name: 'PC-TEST1',
    },
    languages: ['vi-VN', 'vi', 'en-US', 'en'],
    launch_args: ['--force-device-scale-factor=1', '--window-size=1536,864'],
    webgpu_switch: '1',
    gaps: ['media device labels (no writable field)', 'webrtc local address (AdsPower derives it from the profile id)',
      'stored launch args other than the two screen switches, and a custom page language (not recognisable in the launch data)'],
  });
});

test('nothing read -> null', () => assert.equal(settingsFromLaunch(undefined, SWITCHES), null));

test('webgpu: carried like the other settings; the computer\'s own GPU and the unknown never', async () => {
  const webgpu = (mode) => settingsFromLaunch({ ...LAUNCH, webgpu: mode }, SWITCHES);
  const sent = (mode) => rebuildFingerprint(bundle({ settings: webgpu(mode) }), { type: 'chrome', version: '155' }).webgl_config.webgpu;
  assert.deepEqual(sent('match'), { webgpu_switch: '1' });
  assert.deepEqual(sent('disabled'), { webgpu_switch: '0' });
  for (const mode of ['real', null, undefined, 'new-mode']) {
    assert.equal(sent(mode), undefined);
    assert.ok(webgpu(mode).gaps.some((g) => g.startsWith('webgpu (')), String(mode));
  }
  // it reaches the create, next to the GPU strings, and the bundle is not changed
  const ads = fakeAds();
  const b = bundle();
  b.config.fingerprint_config = { webgl: '2', webgl_config: { unmasked_vendor: 'v', unmasked_renderer: 'r' } };
  const before = structuredClone(b);
  await importBundle(ads, b, { test: true });
  const fp = ads.calls.find((c) => c[0] === 'create')[1].fingerprint_config;
  assert.deepEqual(fp.webgl_config, { unmasked_vendor: 'Google Inc. (NVIDIA)', unmasked_renderer: 'ANGLE (NVIDIA, X)', webgpu: { webgpu_switch: '1' } });
  assert.deepEqual(b, before);
  // no GPU strings to attach it to: nothing half-set is sent
  assert.equal(rebuildFingerprint(bundle({ fingerprint: null }), {}).webgl_config, undefined);
});

test('webgpu: bundles made earlier (no settings, or settings without the key) rebuild as before', () => {
  const noKey = bundle();
  delete noKey.settings.webgpu_switch;
  for (const b of [oldBundle(), noKey]) {
    assert.equal(settingsForBundle(b).webgpu_switch, null);
    assert.ok(settingsForBundle(b).gaps.some((g) => /webgpu/.test(g)));
    assert.deepEqual(rebuildFingerprint(b, {}).webgl_config, { unmasked_vendor: 'Google Inc. (NVIDIA)', unmasked_renderer: 'ANGLE (NVIDIA, X)' });
  }
});

test('webrtc: each measured mode; local / unidentifiable is never written', () => {
  const off = { webrtcAddress: false, webrtcStun: false };
  assert.equal(cfg({}).webrtc, 'forward');
  assert.equal(cfg({ webrtcStun: false }).webrtc, 'proxy');
  assert.equal(cfg({ ...off, webrtcDisabled: true }).webrtc, 'disabled');
  assert.equal(cfg({ ...off, webrtcPolicy: true }).webrtc, undefined); // AdsPower default
  assert.equal(cfg(off).webrtc, undefined);
  assert.ok(settingsFromLaunch({ ...LAUNCH, ...off }).gaps.some((g) => g.startsWith('webrtc mode')));
  assert.ok(!settingsFromLaunch({ ...LAUNCH, ...off, webrtcPolicy: true }).gaps.some((g) => g.startsWith('webrtc mode')));
});

test('screen: pinned or none', () => {
  assert.equal(cfg({ screenSize: '1366,768' }).screen_resolution, '1366_768');
  assert.ok(!('screen_resolution' in cfg({ screenSize: null })));
});

test('voices, media devices, MAC and device name: every mode', () => {
  assert.equal(cfg({ speechReplaced: true }).speech_switch, '1');
  const two = cfg({ mediaMask: { audioinput: 2, videoinput: 1, audiooutput: 3 } });
  assert.equal(two.media_devices, '2');
  assert.deepEqual(two.media_devices_num, { audioinput_num: '2', videoinput_num: '1', audiooutput_num: '3' });
  const bad = settingsFromLaunch({ ...LAUNCH, mediaMask: { audioinput: 0, videoinput: 1, audiooutput: 1 } });
  assert.equal(bad.config.media_devices, '1');
  assert.ok(bad.gaps.includes('media device counts (outside 1-9)'));
});

test('absent MAC / device name / media devices: never written as the computer\'s own, named as a gap', () => {
  const r = settingsFromLaunch({ ...LAUNCH, macAddress: null, deviceName: null, mediaDevices: false }, SWITCHES);
  for (const k of ['mac_address_config', 'device_name_switch', 'device_name', 'media_devices']) assert.ok(!(k in r.config), k);
  for (const g of ['media devices (', 'MAC address (', 'device name (']) assert.ok(r.gaps.some((x) => x.startsWith(g)), g);
});

const VN_INJECTED = 'vi-VN,vi,fr-FR,fr,en-US,en';

test('the fr-FR AdsPower injects is dropped, in old and new bundles, and said', () => {
  const old = oldBundle({ fingerprint: { measured: measured({ languages: VN_INJECTED }) } });
  const fresh = bundle({ settings: settingsFromLaunch({ ...LAUNCH, langs: VN_INJECTED }, SWITCHES) });
  for (const b of [old, fresh]) {
    const s = settingsForBundle(b);
    assert.deepEqual(s.languages, ['vi-VN', 'vi', 'en-US', 'en']);
    assert.equal(s.languagesCleaned, true);
    assert.ok(s.gaps.some((g) => g.startsWith('languages: the fr-FR')));
  }
});

test('any other list is kept, also one with fr-FR', () => {
  for (const langs of ['fr-FR,fr,en-US,en', 'vi-VN,vi,fr-FR,fr', 'en-CA,fr-CA,en-US,en', 'vi-VN,vi,en-US,en']) {
    const s = settingsForBundle(oldBundle({ fingerprint: { measured: measured({ languages: langs }) } }));
    assert.equal(s.languages.join(','), langs);
    assert.equal(s.languagesCleaned, false);
    assert.ok(!s.gaps.some((g) => g.startsWith('languages: the fr-FR')));
  }
});

test('import writes the cleaned list', async () => {
  const ads = fakeAds();
  const b = oldBundle({ fingerprint: { measured: measured({ languages: VN_INJECTED }) } });
  const before = structuredClone(b);
  const r = await importBundle(ads, b, { test: true });
  assert.equal(r.languagesCleaned, true);
  assert.equal((await importBundle(fakeAds({ fail: ['languages'] }), b, { test: true })).languagesCleaned, false);
  assert.deepEqual(b, before); // the bundle itself is not changed
  assert.deepEqual(ads.calls.find((c) => c[0] === 'languages')[2].language, ['vi-VN', 'vi', 'en-US', 'en']);
});

test('compare: a cleaned rebuild must show the clean list, a recycle-bin restore the original one', async () => {
  const clean = 'vi-VN,vi,en-US,en';
  const run = (langs, seen = clean, id = 'new1') => compareWithBundle({
    ...fakeAds(), withProfile: async () => measured({ languages: seen }),
  }, id, oldBundle({ fingerprint: { measured: measured({ languages: langs }) } }), { hintsWritten: false });
  assert.ok(!(await run(VN_INJECTED)).unexpected.includes('languages'));
  assert.ok((await run(VN_INJECTED, VN_INJECTED)).unexpected.includes('languages')); // the write failed
  assert.ok((await run('de-DE,de')).unexpected.includes('languages'));
  assert.ok(!(await run(VN_INJECTED, VN_INJECTED, 'abc1')).unexpected.includes('languages'));
  assert.ok((await run(VN_INJECTED, clean, 'abc1')).unexpected.includes('languages'));
});

test('launch data with every key absent sets nothing and names everything', () => {
  const r = settingsFromLaunch({}, SWITCHES);
  assert.deepEqual(r.config, {});
  for (const g of ['screen_resolution', 'webrtc', 'speech_switch', 'media devices', 'MAC', 'device name']) assert.ok(r.gaps.some((x) => x.startsWith(g)), g);
});

test('languages: fall back to the measured ones when the launch data has none, else a gap', () => {
  const settings = settingsFromLaunch({ ...LAUNCH, langs: null }, SWITCHES);
  assert.deepEqual(settingsForBundle(bundle({ settings })).languages, ['vi-VN', 'vi', 'en-US', 'en']);
  const none = settingsForBundle(bundle({ settings, fingerprint: { measured: measured({ languages: '' }) } }));
  assert.equal(none.languages, null);
  assert.ok(none.gaps.some((g) => g.startsWith('languages (')));
});

test('launch args only when the scale factor is stored: --window-size alone comes from AdsPower', () => {
  const args = (s) => settingsFromLaunch(LAUNCH, s).launch_args;
  assert.equal(args({ scaleFactor: null, windowSize: '1920,1080' }), null);
  assert.deepEqual(args({ scaleFactor: '1', windowSize: null }), ['--force-device-scale-factor=1']);
  assert.equal(args(null), null);
});

test('hardware: all twelve core counts are carried, others are a gap', () => {
  assert.equal(CPU_VALUES.length, 12);
  for (const c of CPU_VALUES) {
    const r = configFromMeasurement(measured({ hardwareConcurrency: Number(c) }));
    assert.equal(r.config.hardware_concurrency, c);
    assert.ok(!r.gaps.some((g) => g.startsWith('hardwareConcurrency')));
  }
  const r = configFromMeasurement(measured({ hardwareConcurrency: 14 }));
  assert.equal(r.config.hardware_concurrency, undefined);
  assert.ok(r.gaps.some((g) => g.startsWith('hardwareConcurrency 14')));
});

test('voices are a gap unless speech_switch is 0', () => {
  const has = (speech) => configFromMeasurement(measured(), { speech }).gaps.includes('speech voices list');
  assert.deepEqual([has('0'), has('1'), has(undefined)], [false, true, true]);
});

test('noise modes follow the seeds', () => {
  assert.deepEqual(noiseModesForSeeds(SEEDS), { canvas: '1', webgl_image: '1', audio: '1', client_rects: '1' });
  assert.deepEqual(noiseModesForSeeds({ ...SEEDS, canvas_id: null, client_rects_id: null, audio_id: null }), { canvas: '0', webgl_image: '1', audio: '0', client_rects: '0' });
  // an older bundle: no seeds at all, or a seed that was never recorded, is not guessed
  assert.deepEqual(noiseModesForSeeds(null), {});
  assert.deepEqual(noiseModesForSeeds(undefined), {});
  assert.deepEqual(noiseModesForSeeds({ audio_id: SEEDS.audio_id }), { audio: '1' });
});

test('a source without canvas / WebGL image / client rects noise is rebuilt without them (the macOS default)', () => {
  const seeds = { canvas_id: null, webgl_image_id: null, audio_id: SEEDS.audio_id, client_rects_id: null };
  const b = bundle();
  b.noise = { ...b.noise, seeds };
  // whatever the bundle's own fingerprint_config says, the seeds decide
  b.config.fingerprint_config = { canvas: '1', webgl_image: '1', client_rects: '1' };
  const fp = rebuildFingerprint(b, { type: 'chrome', version: '158' });
  assert.deepEqual([fp.canvas, fp.webgl_image, fp.client_rects, fp.audio], ['0', '0', '0', '1']);
});

test('rebuild config: hardware + settings + noise; UA and kernel cannot be overridden (rule 7)', () => {
  const b = bundle();
  b.config.fingerprint_config = { browser_kernel_config: { version: 'latest' }, ua: 'other' };
  b.settings.config.ua = 'evil';
  const fp = rebuildFingerprint(b, { type: 'chrome', version: '155' });
  assert.equal(fp.ua, UA);
  assert.deepEqual(fp.browser_kernel_config, { type: 'chrome', version: '155' });
  assert.equal(fp.hardware_concurrency, '16');
  assert.equal(fp.webgl_config.unmasked_renderer, 'ANGLE (NVIDIA, X)');
  assert.equal(fp.screen_resolution, '2560_1440');
  assert.equal(fp.canvas, '1');
});

test('old bundle: cores and languages come from its measurement, the rest keeps the defaults and is named', () => {
  const b = oldBundle({ fingerprint: { measured: measured({ hardwareConcurrency: 12 }), gaps: [] } });
  const fp = rebuildFingerprint(b, { type: 'chrome', version: '155' });
  assert.equal(fp.hardware_concurrency, '12');
  for (const k of ['screen_resolution', 'webrtc', 'speech_switch', 'media_devices', 'mac_address_config', 'device_name_switch']) assert.ok(!(k in fp), k);
  const s = settingsForBundle(b);
  assert.deepEqual(s.languages, ['vi-VN', 'vi', 'en-US', 'en']);
  assert.equal(s.launch_args, null);
  assert.match(s.gaps[0], /screen_resolution/);
  assert.equal(settingsForBundle(oldBundle({ fingerprint: null })).languages, null);
});

/** Wrapper stand-in: records calls in order. */
function fakeAds({ fail = [] } = {}) {
  const calls = [];
  const rec = (name) => async (...a) => {
    calls.push([name, ...a]);
    if (fail.includes(name)) throw new Error('refused');
    return {};
  };
  return {
    calls,
    getKernelSettings: () => ({ versions: [{ version: '155', weight: 1 }] }),
    testProxy: () => ({ proxyid: '1' }),
    createProfile: async (p) => {
      calls.push(['create', p]);
      return { profile_id: 'new1', profile_no: '2', chrome_version: '155', kernel_pick: 'named' };
    },
    readNoiseSeeds: async () => SEEDS,
    writeNoiseSeeds: rec('seeds'),
    writeClientHints: rec('hints'),
    writeLanguages: rec('languages'),
    updateProfile: rec('update'),
    assertChromeKernelDownloaded: async () => {},
    cfg: { headless: '1' },
    getProfileConfig: async () => ({ profile: { profile_id: 'abc1', name: 'n', user_proxy_config: { proxy_soft: 'other', proxy_host: 'h' } }, ua: UA }),
    getActive: async () => ({ active: false }),
    withProfile: async () => measured(), // replaced where the callback must run
    deleteProfiles: rec('delete'),
    getCookies: async () => [],
    getProfile: async () => null,
  };
}

test('import: creates with the settings, then writes launch args and languages', async () => {
  const ads = fakeAds();
  const r = await importBundle(ads, bundle(), { test: true });
  const [, params] = ads.calls.find((c) => c[0] === 'create');
  assert.equal(params.fingerprint_config.webrtc, 'forward');
  assert.deepEqual(ads.calls.find((c) => c[0] === 'update').slice(1), ['new1', { launch_args: ['--force-device-scale-factor=1', '--window-size=1536,864'] }]);
  assert.deepEqual(ads.calls.find((c) => c[0] === 'languages').slice(1), ['new1', { language: ['vi-VN', 'vi', 'en-US', 'en'], language_switch: '0', page_language_switch: '1' }]);
  assert.deepEqual([r.launchArgs, r.languages], [{ written: true }, { written: true }]);
});

test('import keeps the list of the original profile, whichever variant it was given', async () => {
  const variants = COUNTRY_LANGUAGE_LISTS.VN;
  for (const list of variants) {
    const ads = fakeAds();
    const b = bundle();
    b.settings.languages = settingsFromLaunch({ langs: list.join(',') }).languages;
    await importBundle(ads, b, { test: true });
    assert.deepEqual(ads.calls.find((c) => c[0] === 'languages')[2].language, list);
  }
  assert.ok(variants.length >= 3);
});

test('import of old bundles still works, measured or not', async () => {
  const a = fakeAds();
  const r = await importBundle(a, oldBundle(), { test: true });
  assert.deepEqual([r.launchArgs, r.languages], [null, { written: true }]);
  const b = fakeAds();
  // An unmeasured bundle is still accepted on Windows; macOS refuses it (mac-unmeasured.test.js).
  const r2 = await importBundle(b, oldBundle({ fingerprint: null, noise: null }), { test: true, os: 'windows' });
  assert.deepEqual([r2.launchArgs, r2.languages], [null, null]);
  assert.deepEqual(Object.keys(b.calls[0][1].fingerprint_config).sort(), ['browser_kernel_config', 'ua']);
});

test('a failed write is reported in the result and in the gaps, the profile stays', async () => {
  const r = await restoreProfile(fakeAds({ fail: ['update', 'languages'] }), bundle(), { test: true, recreate: true });
  assert.equal(r.launchArgs.written, false);
  assert.ok(r.fingerprintGaps.some((g) => g.startsWith('launch args NOT written')));
  assert.ok(r.fingerprintGaps.some((g) => g.startsWith('languages NOT written')));
});

test('gaps are recomputed: the stale core-count gap of an old bundle is not repeated', async () => {
  const b = oldBundle({ fingerprint: { measured: measured({ hardwareConcurrency: 12 }), gaps: ['hardwareConcurrency 12 (API accepts 2/4)'] } });
  const r = await restoreProfile(fakeAds(), b, { test: true, recreate: true });
  assert.ok(!r.fingerprintGaps.some((g) => g.startsWith('hardwareConcurrency')));
  assert.ok(r.fingerprintGaps.some((g) => g.startsWith('bundle without launch settings')));
});

test('retire check refuses a bundle without launch settings', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-'));
  try {
    const problems = async (b) => (await checkRetireBundle(fakeAds(), 'abc1', saveBundle(b, path.join(dir, 'b.json')))).problems;
    const about = (list) => list.some((p) => p.startsWith('the launch settings'));
    assert.equal(about(await problems(oldBundle())), true);
    assert.equal(about(await problems(bundle())), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readSettings asks for the launch settings; a wrapper without them gives null', async () => {
  let asked = null;
  const ads = { readBrowserProcess: async (id, o) => { asked = o; return { launch: LAUNCH, switches: SWITCHES }; } };
  assert.equal((await readSettings(ads, 'abc1')).config.screen_resolution, '2560_1440');
  assert.deepEqual(asked, { settings: true });
  assert.equal(await readSettings({}, 'abc1'), null);
});

test('comparison: written languages / settings must match', () => {
  const a = measured();
  const b = measured({ languages: 'vi-VN,vi,fr-FR,fr', screen: '800 600' });
  assert.deepEqual(compareFingerprints(a, b).unexpected, []);
  assert.deepEqual(compareFingerprints(a, b, { languagesWritten: true, screenWritten: true, mediaWritten: true }).unexpected.sort(), ['languages', 'screen']);
});

/** An export whose browser answers: the probe needs a real websocket, so only its failure is caught here. */
function exportingAds(readBrowserProcess) {
  return {
    ...fakeAds(),
    readBrowserProcess,
    withProfile: async (id, fn) => {
      await fn({ ws: 'ws://127.0.0.1:1/none' }).catch(() => {});
      return measured();
    },
  };
}

test('export stores the settings; when they cannot be read it still exports, and says so', async () => {
  const ok = await exportProfile(exportingAds(async () => ({ launch: LAUNCH, switches: SWITCHES })), 'abc1', { measure: true });
  assert.equal(ok.settings.config.screen_resolution, '2560_1440');
  const bad = await exportProfile(exportingAds(async () => { throw new Error('format changed'); }), 'abc1', { measure: true });
  assert.equal(bad.settings, null);
  assert.ok(bad.fingerprint.gaps.some((g) => g.startsWith('launch settings NOT read (format changed')));
});

test('retire refuses before the backup and the delete when the settings cannot be read', async () => {
  const ads = exportingAds(async () => { throw new Error('format changed'); });
  await assert.rejects(retireProfile(ads, 'abc1'), (e) => e.name === 'RetireRefused' && /launch settings.*format changed/.test(e.message) && e.file === null ||
    assert.fail(e.message));
  assert.ok(!ads.calls.some((c) => c[0] === 'delete'));
});

test('weak fields: each noise the source ran without, field by field; none when the seeds are not a usable set', () => {
  const weak = (over) => Object.keys(weakFieldsForSeeds({ ...SEEDS, ...over })).sort();
  assert.deepEqual(weak({}), []);
  assert.deepEqual(weak({ canvas_id: null }), ['canvas']);
  assert.deepEqual(weak({ webgl_image_id: null }), ['webglImage']);
  assert.deepEqual(weak({ audio_id: null }), ['audio']);
  assert.deepEqual(weak({ canvas_id: null, webgl_image_id: null, client_rects_id: null }), ['canvas', 'webglImage']);
  assert.deepEqual(weakFieldsForSeeds(null), {});
  assert.deepEqual(weakFieldsForSeeds(undefined), {});
  assert.deepEqual(weakFieldsForSeeds({ canvas_id: null, webgl_image_id: null, audio_id: null, client_rects_id: null }), {}); // not one seed was read
  assert.deepEqual(weakFieldsForSeeds({ audio_id: null }), {}); // incomplete
  assert.deepEqual(weak({ audio_id: null, canvas_id: 'x' }), []); // broken
  // a weak field that differs is still an unexpected difference
  const seeds = { ...SEEDS, canvas_id: null };
  const r = compareFingerprints({ canvas: 'a' }, { canvas: 'b' }, { seedsWritten: true, weak: weakFieldsForSeeds(seeds) });
  assert.deepEqual([r.different, r.unexpected, Object.keys(r.weak)], [['canvas'], ['canvas'], ['canvas']]);
});

test('export from a measurement already taken (the check after a create): nothing is opened, the same fields are stored', async () => {
  const ads = { ...fakeAds(), readNoiseSeeds: async () => SEEDS, writeNoiseSeeds: async () => {}, withProfile: async () => assert.fail('opened again'), readBrowserProcess: async () => assert.fail('read again') };
  const probe = measured();
  delete probe.mode;
  const b = await exportProfile(ads, 'abc1', { measured: { probe, seeds: SEEDS, launch: LAUNCH, switches: SWITCHES, mode: 'hidden' } });
  assert.equal(b.settings.config.screen_resolution, '2560_1440');
  assert.deepEqual(b.noise.seeds, SEEDS);
  assert.equal(b.fingerprint.measured.mode, 'hidden');
  assert.ok(b.layers.includes('fingerprint'));
  const noLaunch = await exportProfile(ads, 'abc1', { measured: { probe, seeds: SEEDS, launch: null, launchProblem: 'format changed', mode: 'hidden' } });
  assert.equal(noLaunch.settings, null);
  assert.ok(noLaunch.fingerprint.gaps.some((g) => g.startsWith('launch settings NOT read (format changed')));
  await assert.rejects(exportProfile(ads, 'abc1', { measured: { probe, seeds: null, mode: 'hidden' } }), /noise seeds/);
});
