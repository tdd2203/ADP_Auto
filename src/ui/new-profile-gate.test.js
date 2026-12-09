// A profile created from the dashboard goes through the verify gate before it can be used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUNDLE_DIR, saveBundle } from '../browser/session/index.js';
import { markedUnchecked } from '../browser/adspower/gate-mark.js';
import { loadState } from './state.js';
import { createActions, gateText } from './actions.js';
import { runNewProfileGate, seenIdentities, gateProblem, publicGate } from './new-profile-gate.js';

const PASS = { ok: true, passed: 21, total: 21, fails: [], reported: ['canvasInstability(x)'], identity: { canvas: 1, audio: 2 } };
const FAIL = { ok: false, passed: 19, total: 21, fails: ['languages="fr"!=vi', 'cores=4!=8'], reported: [], identity: { canvas: 1, audio: 2 } };
const CREATED = {
  profile_id: 'p1', profile_no: '9', fingerprint_config: { canvas: '1', webgl_image: '1', client_rects: '1' }, chrome_version: '155', host_os: 'windows', hardware_preset: 'desktop_rtx4060', launch_args: ['a'],
  languages: ['vi-VN'], country: 'VN', screen_resolution: '1920_1080',
};

// No country from .env or the page: it comes from the proxy (ads.proxyCountries).
delete process.env.UI_NEW_PROFILE_COUNTRY;

function setup({ result = PASS, refuse = null, stuck = false, state = {}, profiles = [], createError = null, listed = [], duringGate = () => {} } = {}) {
  profiles = profiles.map((p) => ({ proxy: {}, ...p }));
  const t = { links: [], calls: [], seen: [], flushes: 0, jobs: [], claims: new Map(), acc: { email: 'a@x.com', proxyId: '7', profileId: null }, state };
  const rec = (name) => async (...a) => { t.calls.push([name, ...a]); return {}; };
  const persist = () => {};
  persist.flush = () => { t.flushes++; };
  t.actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */, listMailboxes: async () => null, /* never the real email system */ proxyBook: false, ads: {
      call: async () => ({ list: [{ proxy_id: '7', type: 'http' }] }), cfg: { testProxyIds: [] },
      proxyCountries: async () => new Map([['7', { country: 'VN', source: 'profiles', measuredAt: null }]]),
      listProfiles: async () => listed,
      setNewProfileAppearance: async () => ({}),
      createProfile: async (...a) => { t.calls.push(['create', ...a]); if (createError) throw createError; return CREATED; },
      closeAndConfirm: async (id) => { t.calls.push(['close', id]); if (stuck) throw new Error('still open'); },
      updateProfile: rec('update'), deleteProfiles: rec('deleteProfiles'), deleteTestProfiles: rec('deleteTest'),
      deleteFreshProfiles: async (ids) => { t.calls.push(['deleteFresh', ids]); if (refuse) throw new Error(refuse); },
      getActive: async () => { throw new Error('the first save is not under test'); },
    },
    state, persist,
    monitor: { profiles, openIds: new Set(), profile: (id) => profiles.find((p) => p.id === id) ?? null, tick: () => {}, emailFor: () => '' },
    jobs: { create: (job) => { t.jobs.push(job); return { id: 1 }; }, claims: t.claims },
    store: { find: () => t.acc, all: () => [], removed: () => [], byProfile: () => null, settings: { proxyLimit: 1 }, link: (...a) => t.links.push(a) },
    runGate: async (ads, created, opts) => { t.calls.push(['gate']); t.gateArgs = opts; duringGate(t); return result; },
  });
  const ctx = { update: (...a) => t.seen.push(a), log: (...a) => t.seen.push(a), checkCancel: () => {} };
  t.run = () => t.jobs.at(-1).run(ctx);
  t.create = () => { t.actions.createFor({ emails: ['a@x.com'] }); return t.run(); };
  t.row = (key = 'a@x.com') => t.seen.filter((s) => s[0] === key).at(-1);
  t.names = () => t.calls.map((c) => c[0]);
  return t;
}

test('created empty ("fresh"), gated, and only then linked; pass shows in the row', async () => {
  const t = setup({
    duringGate: (x) => {
      assert.equal(x.links.length, 0, 'not offered before the gate');
      assert.equal(x.state.gate.p1.status, 'pending');
      assert.equal(x.flushes, 1, 'on disk before the gate runs');
      assert.ok(x.claims.has('p1'), 'nothing else may touch it meanwhile');
      assert.ok(!x.names().includes('update'), 'still fresh: deletable if it fails');
    },
  });
  const r = await t.create();
  assert.equal(r.failed, 0);
  const [, body, options] = t.calls.find((c) => c[0] === 'create');
  assert.deepEqual(options, { country: 'VN', fresh: true });
  for (const k of ['cookie', 'tabs', 'username', 'password', 'fakey', 'platform']) assert.ok(!(k in body), k);
  assert.match(body.remark, /^CHƯA QUA CỔNG KIỂM/, 'marked from the create request on');
  assert.deepEqual(t.names(), ['create', 'gate', 'update']);
  assert.equal(t.calls.at(-1)[2].remark, 'dashboard');
  assert.ok(t.jobs[0].claims.includes('p1'), 'released with the job');
  assert.deepEqual(t.links, [['a@x.com', 'p1', '7']]);
  assert.ok(t.seen.some((s) => s[0] === 'Kiểm tra đạt 21/21'), 'said in the job log');
  assert.deepEqual(t.row().slice(1), ['warn', 'CHƯA lưu được dữ liệu'], 'the row says what is missing, in one sentence');
  assert.equal(t.state.gate.p1.status, 'pass');
  assert.equal(gateProblem(t.state.gate, 'p1'), null);
});

/** What the server log got while fn ran (technical detail goes there, not to the page). */
async function serverLog(fn) {
  const said = [];
  const was = console.warn;
  console.warn = (x) => said.push(String(x));
  try {
    await fn();
  } finally {
    console.warn = was;
  }
  return said.join('\n');
}

test('fail: the empty profile is deleted directly, never linked; the failing checks go to the server log', async () => {
  const t = setup({ result: FAIL });
  const said = await serverLog(async () => assert.equal((await t.create()).failed, 1));
  assert.deepEqual(t.names(), ['create', 'gate', 'close', 'deleteFresh']);
  assert.deepEqual([t.links, t.state.gate], [[], {}]);
  const [, status, text] = t.row();
  assert.equal(status, 'gate-failed');
  for (const f of FAIL.fails) assert.ok(said.includes(f) && !text.includes(f));
  assert.match(text, /19\/21.*đã xóa profile/);
});

test('fail and rule 1 does not allow the direct delete: kept, linked, marked, locked; no other delete is tried', async () => {
  const t = setup({ result: FAIL, refuse: 'Refusing to delete: written to', profiles: [{ id: 'p1', no: '9', name: 'a@x.com', isTest: true }] });
  // the profile list already knows it: the twin check must not mistake it for one of an earlier run
  assert.equal((await t.create()).failed, 1);
  assert.deepEqual(t.names(), ['create', 'gate', 'close', 'deleteFresh', 'update']);
  assert.match(t.calls.at(-1)[2].remark, /^TRƯỢT CỔNG KIỂM.*cores=4!=8/);
  assert.deepEqual(t.links, [['a@x.com', 'p1', '7']]);
  const [, status, text] = t.row();
  assert.equal(status, 'gate-failed');
  assert.match(text, /^Không đạt 19\/21, bị khóa$/);
  assert.ok(t.seen.some((s) => s[0] === '#9: bấm "Xóa profile"'), 'said in the job log');
  assert.deepEqual(t.state.gate.p1.fails, FAIL.fails, 'the reasons stay with the row details');
  assert.equal(t.state.gate.p1.status, 'fail');
  for (const use of [
    () => t.actions.open({ profileIds: ['p1'] }), () => t.actions.check({ profileIds: ['p1'] }),
    () => t.actions.check({ profileIds: ['p1'], login: true }), () => t.actions.export({ profileIds: ['p1'] }),
  ]) assert.throws(use, (e) => e.status === 409 && e.message === '#9 bị khóa: xóa, tạo lại');
  assert.equal(t.actions.saveFirst({ profileId: 'p1' }), null);
});

test('a browser that does not close keeps the profile: an open one is never deleted', async () => {
  const t = setup({ result: FAIL, stuck: true });
  await t.create();
  assert.deepEqual(t.names(), ['create', 'gate', 'close', 'update']);
  assert.equal(t.state.gate.p1.status, 'fail');
});

test('a create cut off before its gate: locked, not made twice', async () => {
  const t = setup({ listed: [{ profile_id: 'p0', name: 'a@x.com' }], state: { gate: { p0: { status: 'pending', email: 'a@x.com', fails: [] } } }, profiles: [{ id: 'p0', no: '8', name: 'a@x.com' }] });
  await t.create();
  assert.deepEqual(t.names(), []);
  assert.match(t.row()[2], /^Còn trong AdsPower: đã khóa$/);
  assert.throws(() => t.actions.open({ profileIds: ['p0'] }), /#8 bị khóa/);
});

test('a create that reported an error, or a kill before the record was written: the remark alone locks it', async () => {
  const remark = 'CHƯA QUA CỔNG KIỂM, đừng dùng (đang tạo từ dashboard)';
  const t = setup({ createError: new Error('timed out'), listed: [], profiles: [{ id: 'p0', no: '8', name: 'a@x.com', remark, isTest: true }] });
  await t.create();
  for (const use of [() => t.actions.open({ profileIds: ['p0'] }), () => t.actions.check({ profileIds: ['p0'] }), () => t.actions.fidelity({ profileIds: ['p0'] })]) assert.throws(use, /#8 bị khóa/);
  const again = setup({ listed: [{ profile_id: 'p0', name: 'a@x.com', remark }] });
  await again.create();
  assert.deepEqual(again.names(), [], 'no twin');
  assert.equal(publicGate(undefined, { remark }).status, 'pending');
});

test('a job that waited while the profile failed refuses at run time', async () => {
  const t = setup({ profiles: [{ id: 'p1', no: '9', name: 'x', isTest: true }] });
  t.actions.open({ profileIds: ['p1'] });
  t.state.gate.p1 = { status: 'fail', fails: ['cores=4!=8'] };
  const r = await t.run();
  assert.equal(r.failed, 1);
  assert.match(t.row('p1')[2], /#9 bị khóa/);
});

test('state.json that cannot be read never becomes "no locks"', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-'));
  try {
    const f = path.join(dir, 's.json');
    assert.deepEqual(loadState(f).gate, {});
    fs.writeFileSync(f, '{"jobs": []}');
    assert.deepEqual(loadState(f).gate, {}, 'a state.json from before the gate');
    fs.writeFileSync(f, '{broken');
    assert.throws(() => loadState(f), /Không đọc được/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('import: the rebuilt profile is gated and reported; a failed source passes its lock on', async () => {
  const file = `test-gate-${process.pid}.json`;
  const target = path.join(BUNDLE_DIR, file);
  const save = (remark) => saveBundle({
    format: 'adspower-session-bundle', version: 1, exported_at: 'x', cookies: [], source: { profile_id: 'src1', name: 'n', remark }, fingerprint: { measured: { userAgent: 'x' } },
    config: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/155.0.1.1 Safari/537.36', engine_version: '155.0.1.1', user_proxy_config: { proxy_soft: 'other', proxy_host: 'h' } },
  }, target);
  const run = async (gate, state = {}) => {
    const seen = [];
    const asked = [];
    const remarks = [];
    let job;
    const claims = new Map();
    const ads = { getKernelSettings: () => ({ versions: [{ version: '155', weight: 1 }] }), testProxy: () => ({ proxyid: '1' }), setNewProfileAppearance: async () => ({}), createProfile: async (p) => { remarks.push(p.remark); return { profile_id: 'new1', profile_no: '3', chrome_version: '155' }; }, getCookies: async () => [] };
    const actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */, listMailboxes: async () => null, /* never the real email system */ proxyBook: false,   ads, state, persist: () => {}, monitor: { profiles: [], openIds: new Set(), profile: () => null, tick: () => {} }, store: { byProfile: () => null },
      jobs: { create: (j) => { job = j; return {}; }, claims }, runRebuiltGate: async (a, id) => { asked.push(id, claims.has(id)); return gate; },
    });
    actions.import({ files: [file], test: true });
    await job.run({ update: (...a) => seen.push(a), log: () => {}, checkCancel: () => {} });
    return { last: seen.at(-1), asked, state, remark: remarks[0] };
  };
  try {
    save('');
    const pass = await run({ verdict: 'pass', passed: 21, total: 21, fails: [] });
    assert.deepEqual([pass.last[1], pass.asked, pass.state.gate], ['done', ['new1', true], {}]);
    assert.match(pass.remark, /^Restored from src1/);
    assert.match(pass.last[2], /kiểm tra đạt 21\/21/);
    const fail = await run({ verdict: 'fail', passed: 20, total: 21, fails: ['cores=4!=8'] });
    assert.equal(fail.last[1], 'warn');
    assert.match(fail.last[2], /Không đạt kiểm tra 20\/21/);
    assert.doesNotMatch(fail.last[2], /cores/);
    assert.deepEqual(fail.state.gate, {}, 'a rebuilt profile is reported, never locked by its own gate');
    const locked = await run({ verdict: 'pass', passed: 21, total: 21, fails: [] }, { gate: { src1: { status: 'fail', fails: ['cores=4!=8'] } } });
    assert.deepEqual([locked.last[1], locked.state.gate.new1.status], ['gate-failed', 'fail']);
    assert.ok(markedUnchecked({ remark: locked.remark }), 'marked by the create itself, before any later step can fail');
    assert.ok(markedUnchecked({ remark: locked.remark.normalize('NFD') }));
    save('TRƯỢT CỔNG KIỂM, đừng dùng: x');
    assert.equal((await run({ verdict: 'pass', passed: 1, total: 1, fails: [] })).state.gate.new1.status, 'fail');
    const cleared = await run({ verdict: 'pass', passed: 1, total: 1, fails: [] }, { gate: { src1: { status: 'pass' } } });
    assert.match(cleared.remark, /^Restored from/, 'a source known to have passed is not marked by a stale remark');
    assert.match(locked.last[2], /kiểm tra đạt 21\/21/, 'a locked rebuild still gets its gate report');
  } finally {
    fs.rmSync(target, { force: true });
  }
});

test('half-made profile (settings not stored): linked, and locked as not checked', async () => {
  const t = setup({ createError: Object.assign(new Error('boom'), { profile: { profile_id: 'p1' } }), profiles: [{ id: 'p1', no: '9', name: 'x' }] });
  await t.create();
  assert.deepEqual(t.links, [['a@x.com', 'p1', '7']]);
  assert.throws(() => t.actions.open({ profileIds: ['p1'] }), /#9 bị khóa/);
  assert.match(t.state.gate.p1.fails[0], /chưa lưu đủ cài đặt/);
});

test('linking a profile that failed saves nothing and does not log in', async () => {
  const t = setup({ state: { gate: { p1: { status: 'fail', fails: ['cores=4!=8'] } } }, profiles: [{ id: 'p1', no: '9', name: 'a@x.com', proxy: {} }] });
  t.actions.link({ email: 'a@x.com', profileId: 'p1', thenLogin: true });
  assert.equal(t.jobs.at(-1).after, undefined);
  await t.run();
  assert.equal(t.row('p1')[1], 'gate-failed');
});

test('profiles without a record are not affected; profiles that passed are usable', () => {
  const t = setup({ state: { gate: { ok1: { status: 'pass' } } }, profiles: [{ id: 'ok1', no: '1', name: 'a' }, { id: 'old', no: '2', name: 'b' }] });
  t.actions.open({ profileIds: ['ok1', 'old'] });
  assert.equal(t.jobs.length, 1);
});

test('job titles name the profile by number only, in the dashboard\'s words', () => {
  const t = setup({ profiles: [{ id: 'x1', no: '886', name: 'TEST-auto-xoa-duoc-abc' }, { id: 'x2', no: '887', name: 'b' }] });
  t.actions.open({ profileIds: ['x1'] });
  t.actions.open({ profileIds: ['x1'], show: false });
  t.actions.open({ profileIds: ['x1', 'x2'] });
  t.actions.check({ profileIds: ['x1'] });
  t.actions.export({ profileIds: ['x1'] });
  assert.deepEqual(t.jobs.map((j) => j.title), ['Mở profile #886', 'Mở profile #886 chạy ngầm', 'Mở 2 profile', 'Kiểm tra đăng nhập profile #886 · claude.ai', 'Xuất dữ liệu profile #886']);
  assert.ok(t.jobs.every((j) => !j.title.includes('TEST-auto')));
});

test('runNewProfileGate: the same measurement and rules as ads:batch; whatever goes wrong is a fail', async () => {
  const ads = { newProfileVersions: () => ['155'] };
  let asked;
  const r = await runNewProfileGate(ads, CREATED, {
    measure: async (a, id, o) => { asked = [id, o.os, o.headless, o.launchArgs]; return { probe: {}, gate: {}, kernel: '156' }; },
  });
  assert.deepEqual(asked, ['p1', 'windows', true, ['a']]);
  assert.equal(r.ok, false);
  assert.ok(r.fails.some((f) => f.startsWith('version')) && r.total > 15);
  assert.match((await runNewProfileGate(ads, CREATED, { measure: async () => { throw new Error('no browser'); } })).fails[0], /không đo được: no browser/);
  assert.match((await runNewProfileGate(ads, { ...CREATED, hardware_preset: 'nope' })).fails[0], /nope/);
  assert.equal((await runNewProfileGate(ads, CREATED, { measure: async () => null })).ok, false);
});

test('dedup covers earlier profiles of the dashboard, and the page never gets the identity', async () => {
  const gate = {
    a: { status: 'pass', identity: { canvas: 5, audio: 6 } }, b: { status: 'fail', identity: { canvas: 7, audio: 8 } },
    gone: { status: 'pass', identity: { canvas: 9, audio: 9 } },
  };
  assert.deepEqual([...seenIdentities(gate, (id) => id !== 'gone').canvas], [5]);
  const t = setup({ state: { gate: structuredClone(gate) }, profiles: [{ id: 'a' }] });
  await t.create();
  assert.deepEqual([...t.gateArgs.seen.audio], [6]);
  const dup = await runNewProfileGate({ newProfileVersions: () => ['155'] }, CREATED, {
    seen: { canvas: new Set([987654]), audio: new Set([876543]) }, measure: async () => ({ probe: {}, gate: {}, seeds: { canvas_id: 987654, webgl_image_id: 1, audio_id: 876543 } }),
  });
  assert.ok(dup.fails.includes('duplicateCanvasSeed') && !/987654|876543/.test(JSON.stringify([dup.fails, dup.reported])), 'the seed value is not in the reasons');
  assert.ok(!('identity' in publicGate({ ...FAIL, status: 'fail' })));
  assert.equal(publicGate(undefined), null);
});

test('rebuilt profile: the gate line names pass, fail (kept) or not measured', () => {
  assert.equal(gateText({ verdict: 'pass', passed: 21, total: 21 }), 'kiểm tra đạt 21/21');
  assert.equal(gateText({ verdict: 'fail', passed: 20, total: 21, fails: ['cores'] }), 'Không đạt kiểm tra 20/21');
  assert.equal(gateText({ verdict: 'not-measured', error: 'no' }), 'Chưa kiểm tra được');
});

test('runNewProfileGate hands its measurement to the first save, never in what is stored or sent', async () => {
  const ads = { newProfileVersions: () => ['155'] };
  let settings;
  const seeds = { canvas_id: 1, webgl_image_id: 2, audio_id: 3, client_rects_id: 4 };
  const r = await runNewProfileGate(ads, CREATED, {
    measure: async (a, id, o) => { settings = o.settings; return { probe: { webgl: 'x' }, gate: {}, kernel: '156', seeds, launch: { a: 1 }, switches: null }; },
  });
  assert.equal(settings, true, 'the launch settings are read in the same open');
  assert.deepEqual(r.measurement, { probe: { webgl: 'x' }, seeds, switches: null, launch: { a: 1 }, mode: 'hidden' });
  assert.ok(!Object.keys(r).includes('measurement'));
  assert.ok(!JSON.stringify({ ...r }).includes('canvas_id'));
});
