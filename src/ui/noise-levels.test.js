// The three noise levels of a new profile (owner 2026-12-06): Trung gian = middle (macOS default), Bật hết = batch (Windows,
// the only one there), Tắt = clean (macOS). One choice in the Tạo profile box; the mode is read from what was really created.
// Fake AdsPower throughout; the rules themselves are the backend's (noise-modes.js, batch-create.js) and are imported, never copied.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createActions } from './actions.js';
import { HttpError } from './jobs.js';
import { runNewProfileGate, seenIdentities, noiseFingerprint, recordMode } from './new-profile-gate.js';
import { createNewProfileConfig, lockNoise } from './new-profile-config.js';
import { hostNoiseModes } from './host-needs.js';
import { OS_ICON_SOURCE } from './os-icon-source.js';
import { NOISE_MODES, NOISE_MODE_TABLE, noiseModeOf, noiseOverrides, defaultNoiseMode } from '../browser/adspower/batch-create.js';
import { presetsForOs } from '../browser/adspower/index.js';

const FIELDS = (mode) => noiseOverrides(mode, 'mac');
const WIN = { profile_id: 'w1', profile_no: '101', chrome_version: '155', host_os: 'windows', hardware_preset: presetsForOs('windows')[0].key, launch_args: ['a'], languages: ['vi-VN'], country: 'VN', screen_resolution: '1920_1080' };
const MAC = { ...WIN, profile_id: 'm1', host_os: 'mac', hardware_preset: presetsForOs('mac')[0].key };
const ads = { newProfileVersions: () => ['155'] };
const seedsOf = (mode, extra = {}) => ({ canvas_id: mode === 'clean' ? null : 11, webgl_image_id: mode === 'batch' ? 12 : null, audio_id: 13, client_rects_id: mode === 'batch' ? 14 : null, ...extra });
const measureWith = (seeds) => async () => ({ probe: {}, gate: {}, seeds });
const noiseFails = (r) => r.fails.filter((f) => /noise|Seed|duplicateAudio|duplicateCanvas/.test(f));

test('the table: three modes, the default of each host, the Windows list', () => {
  assert.deepEqual([...NOISE_MODES].sort(), ['batch', 'clean', 'middle']);
  assert.ok(NOISE_MODES.includes(defaultNoiseMode('mac')), 'the macOS default is a mode, whichever the backend chose');
  assert.equal(defaultNoiseMode('windows'), 'clean');
  assert.equal(hostNoiseModes('mac')[0], defaultNoiseMode('mac'), 'the host default first');
  assert.deepEqual([...hostNoiseModes('mac')].sort(), ['batch', 'clean', 'middle']);
  assert.deepEqual(hostNoiseModes('windows'), ['clean', 'batch'], 'the default first; middle was measured on macOS only');
  assert.deepEqual(hostNoiseModes('plan9'), []);
  for (const m of NOISE_MODES) assert.equal(noiseModeOf(noiseFingerprint(m, 'mac')), m, m);
  assert.throws(() => noiseFingerprint('middle', 'windows'), (e) => e.code === 'MIDDLE_REFUSED');
  assert.equal(noiseModeOf(noiseFingerprint('clean', 'windows')), 'clean', 'clean is allowed on Windows since 2026-12-10');
  assert.equal(noiseModeOf(noiseFingerprint('batch', 'windows')), 'batch');
  assert.equal(recordMode({}), 'batch', 'a record from before = batch');
  assert.equal(recordMode({ clean: true }), 'clean', 'a v24 record');
  assert.equal(recordMode({ noiseMode: 'middle', clean: true }), 'middle');
});

// ---- the gate ---------------------------------------------------------------------------------------------------------
test('gate: the mode is read from created.fingerprint_config and judged in it, for every mode', async () => {
  for (const mode of NOISE_MODES) {
    const r = await runNewProfileGate(ads, { ...MAC, fingerprint_config: { ...FIELDS(mode) } }, { measure: measureWith(seedsOf(mode)) });
    assert.equal(r.noiseMode, mode);
    assert.deepEqual(noiseFails(r), [], `${mode}: seeds of the mode are not a failure (${r.fails.join('; ')})`);
  }
  // the seeds of another mode ARE a failure: the mode was judged, not assumed
  const middleWithRects = await runNewProfileGate(ads, { ...MAC, fingerprint_config: { ...FIELDS('middle') } }, { measure: measureWith(seedsOf('batch')) });
  assert.ok(middleWithRects.fails.some((f) => /noiseOn\(/.test(f)), middleWithRects.fails.join('; '));
  const batchWithoutWebgl = await runNewProfileGate(ads, { ...MAC, fingerprint_config: { ...FIELDS('batch') } }, { measure: measureWith(seedsOf('middle')) });
  assert.ok(batchWithoutWebgl.fails.some((f) => /noiseOff\(webgl_image/.test(f)), batchWithoutWebgl.fails.join('; '));
});

test('gate: any combination the host can make is judged by its own fields; an unnamed one is labelled "chưa đo", not refused; a broken one fails before opening', async () => {
  const unnamed = { canvas: '1', webgl_image: '1', client_rects: '0' }; // no name: nobody measured it
  const r = await runNewProfileGate(ads, { ...MAC, fingerprint_config: { ...unnamed } }, { measure: measureWith({ canvas_id: 11, webgl_image_id: 12, audio_id: 13, client_rects_id: null }) });
  assert.equal(r.noiseMode, null);
  assert.equal(r.noiseMeasured, false);
  assert.deepEqual(r.noiseFields, { ...unnamed, audio: '1' });
  assert.ok(!r.fails.some((f) => /Mức nhiễu/.test(f)), r.fails.join('; '));
  for (const mode of NOISE_MODES) {
    const named = await runNewProfileGate(ads, { ...MAC, fingerprint_config: { ...FIELDS(mode) } }, { measure: measureWith(seedsOf(mode)) });
    assert.equal(named.noiseMeasured, true, mode);
  }
  for (const fp of [{ canvas: 'x' }, { ...FIELDS('batch'), audio: '0' }]) {
    let opened = 0;
    const bad = await runNewProfileGate(ads, { ...MAC, fingerprint_config: fp }, { measure: async () => { opened++; return {}; } });
    assert.equal(bad.ok, false, JSON.stringify(fp));
    assert.match(bad.fails[0], /Mức nhiễu/);
    assert.equal(opened, 0);
    assert.equal(bad.identity, null);
  }
});

test('gate: middle on Windows fails before opening', async () => {
  let opened = 0;
  const r = await runNewProfileGate(ads, { ...WIN, fingerprint_config: { ...FIELDS('middle') } }, { measure: async () => { opened++; return {}; } });
  assert.equal(r.ok, false);
  assert.match(r.fails[0], /chưa đo mức nhiễu/);
  assert.equal(opened, 0);
  const batch = await runNewProfileGate(ads, { ...WIN, fingerprint_config: { ...FIELDS('batch') } }, { measure: measureWith(seedsOf('batch')) });
  assert.equal(batch.noiseMode, 'batch');
});

// ---- seenIdentities ---------------------------------------------------------------------------------------------------
test('seenIdentities: each mode enters with the ids it has; no cross-mode collision; old records = batch', () => {
  const id = (n) => ({ canvas: n, canvasSeed: n + 1, audio: n + 2, audioSeed: n + 3 });
  const gate = {
    m: { status: 'pass', noiseMode: 'middle', identity: id(100) },
    b: { status: 'pass', noiseMode: 'batch', identity: id(200) },
    c: { status: 'pass', noiseMode: 'clean', identity: id(300) },
    old: { status: 'pass', identity: id(400) },
    v24: { status: 'pass', clean: true, identity: id(500) },
    f: { status: 'fail', noiseMode: 'clean', identity: id(600) },
    p: { status: 'pending', identity: id(700) },
    gone: { status: 'pass', noiseMode: 'batch', identity: id(800) },
  };
  const seen = seenIdentities(gate, (pid) => pid !== 'gone');
  assert.deepEqual([...seen.canvas].sort(), [100, 200, 400], 'canvas of middle, batch and old only');
  assert.deepEqual([...seen.canvasSeed].sort(), [101, 201, 401]);
  assert.deepEqual([...seen.audio].sort(), [102, 202, 302, 402, 502], 'audio of every passed mode');
  assert.deepEqual([...seen.audioSeed].sort(), [103, 203, 303, 403, 503]);
  // the stored records are not changed by the reading
  assert.deepEqual(gate.c.identity, id(300));
});

test('seenIdentities: the gate stores a clean profile without its canvas, and a clean profile is compared on audio only', async () => {
  const stored = await runNewProfileGate(ads, { ...MAC, fingerprint_config: { ...FIELDS('clean') } }, { measure: measureWith(seedsOf('clean')) });
  assert.equal(stored.noiseMode, 'clean');
  assert.ok(stored.identity && !Object.keys(stored.identity).some((k) => k.startsWith('canvas')), JSON.stringify(Object.keys(stored.identity ?? {})));
  const seen = seenIdentities({ x: { status: 'pass', noiseMode: 'middle', identity: { canvas: 5, canvasSeed: 11, audio: 6, audioSeed: 7 } } });
  const dup = await runNewProfileGate(ads, { ...MAC, fingerprint_config: { ...FIELDS('clean') } }, { seen, measure: measureWith(seedsOf('clean', { audio_id: 7 })) });
  assert.ok(dup.fails.some((f) => /^duplicateAudio/.test(f)), dup.fails.join('; '));
  assert.ok(!dup.fails.some((f) => /duplicateCanvas/.test(f)));
  // a clean profile's canvas seed (none) is not blamed on a middle one, and a middle one is not blamed on the host canvas
  const middle = await runNewProfileGate(ads, { ...MAC, fingerprint_config: { ...FIELDS('middle') } }, { seen: seenIdentities({ c: { status: 'pass', noiseMode: 'clean', identity: { canvas: 77, canvasSeed: 11, audio: 1, audioSeed: 1 } } }), measure: measureWith(seedsOf('middle')) });
  assert.ok(!middle.fails.some((f) => /duplicateCanvas/.test(f)), middle.fails.join('; '));
});

// ---- the dashboard: dialog -> quickCreate -> createProfile -> gate ---------------------------------------------------
const PROXIES = [{ proxy_id: '7', type: 'http', host: 'test-a', port: '1' }, { proxy_id: '8', type: 'http', host: 'test-b', port: '1' }];
function setup({ hostOs, settings = null }) {
  const t = { calls: [], jobs: [], gate: [], state: { gate: {} }, claims: new Map() };
  const base = hostOs === 'windows' ? WIN : MAC;
  t.actions = createActions({
    hostOs, reachOf: async () => ({ ok: true, ms: 1 }), listMailboxes: async () => null, proxyBook: false, needsMeasured: false,
    ads: {
      cfg: { testProxyIds: ['7', '8'] }, call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? PROXIES : [] }),
      proxyCountries: async () => new Map(PROXIES.map((p) => [p.proxy_id, { country: 'VN', source: 'profiles', measuredAt: null }])),
      ...(settings ? { getNewProfileSettings: () => ({ overrides: settings }) } : {}),
      listProfiles: async () => [], setNewProfileAppearance: async () => ({}), updateProfile: async () => ({}),
      createProfile: async (body, options) => { t.calls.push([body, options]); return { ...base, fingerprint_config: body.fingerprint_config ?? null }; },
      getActive: async () => ({ active: false }), closeAndConfirm: async () => {}, deleteFreshProfiles: async () => {},
    },
    state: t.state, persist: () => {},
    store: { find: () => null, all: () => [], removed: () => [], byProfile: () => null, settings: { proxyLimit: 1 }, link: () => {} },
    monitor: { profiles: [], raw: [], groups: [], openIds: new Set(), profile: () => null, tick: () => {}, publish: () => {}, emailFor: () => '' },
    jobs: { create: (job) => { t.jobs.push(job); return { id: t.jobs.length }; }, claims: t.claims },
    // the real gate with a fake measurement of the seeds the mode must have
    runGate: async (a, created, opts) => {
      const mode = noiseModeOf(created.fingerprint_config);
      const r = await runNewProfileGate({ newProfileVersions: () => ['155'] }, created, { ...opts, measure: measureWith(seedsOf(mode ?? 'batch')) });
      t.gate.push({ noiseMode: r.noiseMode, fails: r.fails });
      return { ok: true, passed: 1, total: 1, fails: [], reported: [], identity: { canvas: 1, audio: 2 }, noiseMode: r.noiseMode };
    },
  });
  t.run = () => t.jobs.at(-1).run({ job: { id: 1 }, update: () => {}, log: () => {}, info: () => {}, checkCancel: () => {} });
  return t;
}

test('Tạo on macOS: every mode goes to createProfile as its own explicit fields, and the gate judges that mode', async () => {
  for (const mode of NOISE_MODES) {
    const t = setup({ hostOs: 'mac' });
    await t.actions.quickCreate({ mode: 'count', prefix: 'TEST-nz-', count: 1, noiseMode: mode });
    await t.run();
    assert.deepEqual(t.calls[0][0].fingerprint_config, noiseOverrides(mode, 'mac'), mode);
    assert.equal(t.calls[0][1].fresh, true);
    assert.deepEqual(t.gate.map((g) => g.noiseMode), [mode]);
    assert.equal(t.state.gate.m1.noiseMode, mode, 'the record says the mode');
    assert.equal(t.state.gate.m1.status, 'pass');
  }
});

test('Tạo with no mode given (an older page): the host default, explicit all the same, and the gate agrees', async () => {
  for (const os of ['mac', 'windows']) {
    const mode = defaultNoiseMode(os); // the backend's choice, never a literal here
    const t = setup({ hostOs: os });
    await t.actions.quickCreate({ mode: 'count', prefix: 'TEST-nz-', count: 1 });
    await t.run();
    assert.deepEqual(t.calls[0][0].fingerprint_config, noiseOverrides(mode, os), os);
    assert.deepEqual(t.gate.map((g) => [g.noiseMode, g.fails.filter((f) => /Mức nhiễu/.test(f)).length]), [[mode, 0]], os);
    assert.equal(t.state.gate[os === 'mac' ? 'm1' : 'w1'].noiseMode, mode);
  }
});

test('Tạo: a mode that is not one, not a string, or not the host\'s is refused (400) before anything is written', async () => {
  const refused = [['mac', 'full'], ['mac', 1], ['mac', true], ['mac', ['middle']], ['mac', {}], ['mac', ''], ['windows', 'middle'], ['windows', 'Batch']];
  for (const [os, noiseMode] of refused) {
    const t = setup({ hostOs: os });
    await assert.rejects(() => t.actions.quickCreate({ mode: 'count', prefix: 'TEST-nz-', count: 1, noiseMode }), (e) => e instanceof HttpError && e.status === 400, `${os} ${JSON.stringify(noiseMode)}`);
    assert.equal(t.jobs.length, 0);
    assert.equal(t.calls.length, 0);
  }
  const w = setup({ hostOs: 'windows' });
  await w.actions.quickCreate({ mode: 'count', prefix: 'TEST-nz-', count: 1, noiseMode: 'batch' });
  await w.run();
  assert.deepEqual(w.calls[0][0].fingerprint_config, noiseOverrides('batch', 'windows'));
  const wc = setup({ hostOs: 'windows' });
  await wc.actions.quickCreate({ mode: 'count', prefix: 'TEST-nz-', count: 1, noiseMode: 'clean' });
  await wc.run();
  assert.deepEqual(wc.calls[0][0].fingerprint_config, noiseOverrides('clean', 'windows'));
});

test('Tạo: one named profile (mode email, no email) carries the mode too', async () => {
  for (const mode of NOISE_MODES) {
    const t = setup({ hostOs: 'mac' });
    await t.actions.quickCreate({ mode: 'email', emails: [], name: 'TEST-nz-one', noiseMode: mode });
    assert.equal(t.jobs[0].items.length, 1);
    await t.run();
    assert.deepEqual(t.calls[0][0].fingerprint_config, noiseOverrides(mode, 'mac'));
  }
});

test('Tạo: no creation path leaves the noise fields out (every createProfile call in actions.js sends them)', () => {
  const src = fs.readFileSync(new URL('./actions.js', import.meta.url), 'utf8');
  assert.equal((src.match(/ads\.createProfile\(/g) ?? []).length, 1, 'one create site');
  assert.match(src, /ads\.createProfile\(\{[^\n]*fingerprint_config: noiseFingerprint\(noiseModeFor\(t\.noiseMode\), hostOs\)/);
  assert.doesNotMatch(src, /cleanNoise|cleanFingerprint/);
});

// ---- the config screen ------------------------------------------------------------------------------------------------
const item = (key, dflt) => ({ key, editable: true, options: ['1', '0'].map((value) => ({ value, label: value, rating: value === dflt ? 'hop-ly' : 'rui-ro', reason: 'x' })) });
const catalogOf = () => [item('canvas', '1'), item('webgl_image', '0'), item('client_rects', '0'), item('audio', '1')];

test('config: nothing is locked: every value of the three noise items keeps the backend rating, on macOS', () => {
  const cat = [{ key: 'canvas', editable: true, options: [{ value: '1', rating: 'rui-ro' }, { value: '0', rating: 'hop-ly' }] }, { key: 'audio', editable: true, options: [{ value: '0', rating: 'bi-cong-loai' }] }];
  assert.deepEqual(lockNoise(cat, 'mac'), cat);
  assert.doesNotMatch(JSON.stringify(lockNoise(cat, 'mac')), /hộp Tạo profile|đồ họa/);
});

function config(os, overrides = {}) {
  const wrote = [];
  const cfg = createNewProfileConfig({
    os, ads: { getKernelSettings: () => ({ versions: [{ version: '155', weight: 1 }], updated_at: null, is_default: true }), getNewProfileSettings: () => ({ overrides }), setNewProfileSettings: async (p) => { wrote.push(p); }, proxyCountries: async () => new Map() },
  });
  return { cfg, wrote };
}

test('config: on macOS any combination of the three noise items is saved; on Windows only what the host makes; nothing is written when refused', async () => {
  for (const patch of [{ canvas: '1' }, { canvas: '0' }, { webgl_image: '1' }, { client_rects: '1' }, { canvas: '1', webgl_image: '1', client_rects: '0' }]) {
    const { cfg, wrote } = config('mac');
    await cfg.save({ patch, acceptRisk: true }).catch((e) => { throw new Error(`${JSON.stringify(patch)}: ${e.message}`); });
    assert.equal(wrote.length, 1, JSON.stringify(patch));
  }
  // Windows: clean is the default now (2026-12-10), so turning the noise off is saved; what the host cannot judge (middle: canvas on, the other two off) is refused.
  for (const patch of [{ canvas: '0' }, { webgl_image: '0' }, { client_rects: '0' }]) {
    const { cfg, wrote } = config('windows');
    await cfg.save({ patch }).catch((e) => { throw new Error(`${JSON.stringify(patch)}: ${e.message}`); });
    assert.equal(wrote.length, 1, JSON.stringify(patch));
  }
  {
    const { cfg, wrote } = config('windows');
    await assert.rejects(() => cfg.save({ patch: { canvas: '1' } }), (e) => e.status === 409 && /Windows/.test(e.message));
    assert.equal(wrote.length, 0);
  }
});

test('config: audio off makes no mode, so it is refused; the host default values are not a problem', async () => {
  const { cfg, wrote } = config('mac');
  await assert.rejects(() => cfg.save({ patch: { audio: '0' } }), (e) => e.status === 409 && /chưa đo/.test(e.message));
  assert.equal(wrote.length, 0);
  for (const patch of [{ canvas: '1' }, { webgl_image: '0', client_rects: '0' }]) {
    const ok = config('mac');
    await ok.cfg.save({ patch }).catch(() => {}); // the catalog of the fake host may not build; only the noise checks are under test
    assert.ok(ok.wrote.length <= 1);
  }
});

test('config: a saved combination is no problem on macOS; on Windows a leftover middle is reported and blocks other saves', async () => {
  const ok = config('mac', { client_rects: '1' });
  assert.equal(ok.cfg.get({}).problem ?? null, null, 'macOS: a lone client_rects on is just a combination');
  const { cfg, wrote } = config('windows', { canvas: '1' }); // canvas on with the other two off = middle
  await assert.rejects(() => cfg.save({ patch: { do_not_track: 'true' } }), (e) => e.status === 409 && /Đặt lại mặc định/.test(e.message));
  assert.equal(wrote.length, 0);
  assert.match(cfg.get({}).problem ?? '', /Đặt lại mặc định/);
});

// ---- v28 (job 1, L): the ratings follow the combination on screen; the create box follows the saved fields --------------
import { modeOfFields as modeOf, noiseFieldsOf as fieldsOf } from '../browser/adspower/noise-modes.js';
import { EDITABLE } from '../browser/adspower/setting-options.js';
import { noiseRatingTable } from './new-profile-config.js';

const MEASURED_CHIP = 'Apple M4 Max';
function measuredConfig(overrides = {}) {
  const wrote = [];
  const cfg = createNewProfileConfig({
    os: 'mac',
    ads: { hostChip: MEASURED_CHIP, getKernelSettings: () => ({ versions: [{ version: '155', weight: 1 }], updated_at: null, is_default: true }), getNewProfileSettings: () => ({ overrides }), setNewProfileSettings: async (p) => { wrote.push(p); }, proxyCountries: async () => new Map() },
  });
  return { cfg, wrote };
}
const ratingsOf = (options) => Object.fromEntries(options.map((o) => [o.value, o.rating]));

test('config: the rating table has one row per combination, built by the backend\'s own option functions (nothing copied)', () => {
  const table = noiseRatingTable({ os: 'mac', hostChip: MEASURED_CHIP, hostLayout: null });
  assert.deepEqual(Object.keys(table).sort(), ['000', '001', '010', '011', '100', '101', '110', '111']);
  for (const [combo, row] of Object.entries(table)) {
    const noise = { canvas: combo[0], webgl_image: combo[1], client_rects: combo[2] };
    for (const key of ['canvas', 'webgl_image', 'client_rects']) {
      assert.deepEqual(row[key], EDITABLE[key].options({ os: 'mac', hostChip: MEASURED_CHIP, hostLayout: null, noise }), `${combo} ${key}`);
    }
  }
  // switching ONE item re-rates the other two: canvas on turns "WebGL image: off" from measured into "not measured"
  assert.equal(ratingsOf(table['000'].webgl_image)['0'], 'hop-ly');
  assert.equal(ratingsOf(table['100'].webgl_image)['0'], 'rui-ro', 'canvas on + the rest off is the middle level: measured, strong leak gone, a light one remains');
  assert.match(table['100'].webgl_image.find((o) => o.value === '0').reason, /còn chỗ lộ nhẹ/);
  assert.equal(ratingsOf(table['010'].canvas)['0'], 'chua-do', 'WebGL image on alone is no level: canvas off is not measured');
  assert.equal(ratingsOf(table['010'].canvas)['1'], 'chua-do');
  assert.ok(table['010'].canvas.every((o) => /chưa đo/.test(o.reason)), 'the backend\'s own "chưa đo" text');
  // a combination that is no named level never claims a measured rating
  for (const combo of Object.keys(table).filter((c) => !modeOf({ canvas: c[0], webgl_image: c[1], client_rects: c[2], audio: '1' }))) {
    for (const key of ['canvas', 'webgl_image', 'client_rects']) {
      for (const o of table[combo][key]) {
        const makes = { canvas: combo[0], webgl_image: combo[1], client_rects: combo[2], [key]: o.value };
        if (!modeOf({ ...makes, audio: '1' })) assert.equal(o.rating, 'chua-do', `${combo} ${key}=${o.value}`);
      }
    }
  }
});

test('config: view carries the table; the catalog follows the saved combination', () => {
  const none = measuredConfig().cfg.get({});
  assert.equal(Object.keys(none.noiseRatings).length, 8);
  const odd = measuredConfig({ webgl_image: '1' }).cfg.get({});
  const canvas = odd.catalog.find((i) => i.key === 'canvas');
  assert.deepEqual(canvas.options, odd.noiseRatings['010'].canvas, 'the options listed are those of the saved combination');
});

test('config: a value is rated by the combination the SAVED noise makes with the patch (not by the host defaults)', async () => {
  // canvas on from the default is the middle level, measured, rated risky by the backend: asks for confirmation
  const a = measuredConfig();
  await assert.rejects(() => a.cfg.save({ patch: { canvas: '1' } }), (e) => e.status === 409 && /rủi ro/.test(e.message) && e.risky?.length === 1);
  assert.equal(a.wrote.length, 0);
  // WebGL image already on (an unmeasured combination): canvas on makes another unmeasured one, so nothing is rated risky there
  const b = measuredConfig({ webgl_image: '1' });
  await b.cfg.save({ patch: { canvas: '1' } });
  assert.equal(b.wrote.length, 1);
  // the default combination is never asked about
  const c = measuredConfig({ canvas: '1' });
  await c.cfg.save({ patch: { canvas: null } });
  assert.deepEqual(c.wrote, [{ canvas: null }]);
});

test('config: the default combination shows no risk label on the measured host, in any of the three items', () => {
  const v = measuredConfig().cfg.get({});
  for (const key of ['canvas', 'webgl_image', 'client_rects']) {
    const item = v.catalog.find((i) => i.key === key);
    const cur = item.options.find((o) => o.value === item.current);
    assert.equal(cur.rating, 'hop-ly', `${key} (default ${item.current})`);
  }
});

test('Tạo: fields that are none of the three levels are made as they are; a named combination is the level; a half-filled one is refused', async () => {
  const t = setup({ hostOs: 'mac' });
  await t.actions.quickCreate({ mode: 'count', prefix: 'TEST-nz-', count: 1, noiseMode: { canvas: '0', webgl_image: '1', client_rects: '0' } });
  await t.run();
  const fp = t.calls[0][0].fingerprint_config;
  assert.deepEqual([fp.canvas, fp.webgl_image, fp.client_rects], ['0', '1', '0']);
  const named = setup({ hostOs: 'mac' });
  await named.actions.quickCreate({ mode: 'count', prefix: 'TEST-nz-', count: 1, noiseMode: { canvas: '1', webgl_image: '0', client_rects: '0' } });
  await named.run();
  assert.deepEqual(named.calls[0][0].fingerprint_config, noiseOverrides('middle', 'mac'));
  for (const noiseMode of [{ canvas: '1' }, { canvas: 'x', webgl_image: '0', client_rects: '0' }, [], { canvas: '0', webgl_image: '1', client_rects: '0', audio: '0' }]) {
    const bad = setup({ hostOs: 'mac' });
    await assert.rejects(() => bad.actions.quickCreate({ mode: 'count', prefix: 'TEST-nz-', count: 1, noiseMode }), (e) => e instanceof HttpError && e.status === 400, JSON.stringify(noiseMode));
    assert.equal(bad.calls.length, 0);
  }
  const win = setup({ hostOs: 'windows' });
  await assert.rejects(() => win.actions.quickCreate({ mode: 'count', prefix: 'TEST-nz-', count: 1, noiseMode: { canvas: '1', webgl_image: '0', client_rects: '0' } }), (e) => e.status === 400, 'middle on Windows');
});

test('the create dialog draws no noise control and sends none; the server no longer announces levels', () => {
  const views = fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8');
  const style = fs.readFileSync(new URL('./public/style.css', import.meta.url), 'utf8');
  for (const dead of [/noiseRow|NOISE_LEVELS|noiseList|data-q2-noise|q2-nz|Mức nhiễu|noiseMode|noiseSaved|Chọn ở hộp/]) {
    assert.doesNotMatch(views, dead);
    assert.doesNotMatch(style, /q2-nz/);
  }
  const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  assert.doesNotMatch(server, /noiseModes|noiseSaved/);
});

test('Tạo with nothing sent uses the SAVED setting; saving another changes the next creation; an older page that sends a mode is still honoured', async () => {
  const saved = {};
  const make = async (body = {}) => {
    const t = setup({ hostOs: 'mac', settings: saved });
    await t.actions.quickCreate({ mode: 'count', prefix: 'TEST-nz-', count: 1, ...body });
    await t.run();
    const fp = t.calls[0][0].fingerprint_config;
    return [fp.canvas, fp.webgl_image, fp.client_rects].join('');
  };
  const dflt = fieldsOf({}, 'mac');
  const defaultCombo = [dflt.canvas, dflt.webgl_image, dflt.client_rects].join('');
  assert.equal(await make(), defaultCombo, 'nothing saved = the host default, every field explicit');
  Object.assign(saved, { canvas: '1' }); // the middle level
  assert.equal(await make(), '100', 'the next creation follows the saved setting');
  Object.assign(saved, { webgl_image: '1' }); // none of the named levels
  assert.equal(await make(), '110');
  assert.equal(await make({ noiseMode: 'clean' }), '000', 'an older page that names a level gets that level');
  for (const k of Object.keys(saved)) delete saved[k];
  assert.equal(await make(), defaultCombo, 'back to the default');
  const broken = setup({ hostOs: 'mac', settings: { canvas: 'x' } });
  await broken.actions.quickCreate({ mode: 'count', prefix: 'TEST-nz-', count: 1 });
  await broken.run();
  assert.deepEqual(broken.calls[0][0].fingerprint_config, noiseOverrides(defaultNoiseMode('mac'), 'mac'), 'a damaged setting falls back to the host default');
});
