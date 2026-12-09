// Quick create (by count and by email), delete / export of a profile with no email, score storage, and the
// three leftovers of the Mac round. Fake AdsPower throughout; nothing here calls the real one.
// New modules are imported inside the tests, so that each one fails on its own against older code.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as actionsModule from './actions.js';
import { loadState } from './state.js';
import * as stateModule from './state.js';
import { JobManager } from './jobs.js';
import { runNewProfileGate } from './new-profile-gate.js';
import { unmeasuredRefusalText } from './host-needs.js';

const { createActions } = actionsModule;

const SCORE = {
  score: 91.5, required: { got: 40, max: 42 }, advanced: { got: 0, max: 0 },
  groups: [{ key: 'voices', label: 'Giọng đọc', part: 'required', weight: 2, state: 'fail', details: ['voices=0'] }],
};
const PASS = { ok: true, passed: 26, total: 26, fails: [], reported: [], identity: { canvas: 111111, audio: 222222 }, score: SCORE };
const FAIL = { ok: false, passed: 25, total: 26, fails: ['cores=4!=8'], reported: [], identity: null, score: { ...SCORE, score: 80 } };

const PROXIES = [{ proxy_id: '1', type: 'http', host: 'real-a', port: '1' }, { proxy_id: '7', type: 'http', host: 'test-a', port: '1' }, { proxy_id: '8', type: 'http', host: 'test-b', port: '1' }];

const dirs = [];
function limitFile(limit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-create-'));
  dirs.push(dir);
  const file = path.join(dir, 'plan-limit.json');
  if (limit) fs.writeFileSync(file, JSON.stringify({ owner: { limit, at: 1 } }));
  return file;
}
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** Measured countries of the fake proxies (ads.proxyCountries): every one VN unless a test says otherwise. */
const VN_ALL = { 1: 'VN', 7: 'VN', 8: 'VN' };
const countryMap = (countries) => new Map(PROXIES.map((p) => [p.proxy_id, countries[p.proxy_id]
  ? { country: countries[p.proxy_id], source: 'profiles', measuredAt: null }
  : { error: 'PROXY_COUNTRY_UNMEASURED', message: 'Chưa đo được nước của proxy này' }]));

function setup({ results = [], profiles = [], limit, proxyLimit = 1, state = {}, listed = [], retire, ads: extra = {}, accounts = [], refuseDelete = null, open = false, countries = VN_ALL, raw = [] } = {}) {
  profiles = profiles.map((p) => ({ proxy: {}, isTest: false, ...p }));
  const t = { calls: [], countryCalls: [], rows: [], jobs: [], links: [], accounts: [...accounts], claims: new Map(), state: { gate: {}, ...state }, retired: [], logs: [] };
  const rec = (name) => async (...a) => { t.calls.push([name, ...a]); return {}; };
  let made = 0;
  t.ads = {
    cfg: { testProxyIds: ['7', '8'] },
    call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? PROXIES : [] }),
    proxyCountries: async (opts) => { t.countryCalls.push(opts); return countryMap(countries); },
    listProfiles: async () => listed,
    setNewProfileAppearance: async () => ({}),
    createProfile: async (body, options) => {
      t.calls.push(['create', body, options]);
      made++;
      return { profile_id: `n${made}`, profile_no: String(100 + made), chrome_version: '155' };
    },
    updateProfile: rec('update'), closeAndConfirm: rec('close'), deleteProfiles: rec('deleteProfiles'), deleteTestProfiles: rec('deleteTest'),
    deleteFreshProfiles: async (ids) => { t.calls.push(['deleteFresh', ids]); if (refuseDelete) throw new Error(refuseDelete); },
    getActive: async () => ({ active: open }),
    getProfile: async (id) => { const p = profiles.find((x) => x.id === id); return p ? { profile_id: id, name: p.name } : null; },
    ...extra,
  };
  const store = {
    find: (e) => t.accounts.find((a) => a.email === String(e).toLowerCase()) ?? null,
    all: () => t.accounts,
    removed: () => [],
    byProfile: (id) => t.accounts.find((a) => a.profileId === id) ?? null,
    settings: { proxyLimit },
    link: (email, id, proxyId) => { t.links.push([email, id, proxyId]); Object.assign(t.accounts.find((a) => a.email === email) ?? {}, { profileId: id, proxyId }); },
    add: (list) => {
      const added = list.filter((e) => e.includes('@') && !store.find(e)).map((email) => ({ email, profileId: null, proxyId: null }));
      t.accounts.push(...added);
      return { added, existing: [], invalid: list.filter((e) => !e.includes('@')) };
    },
  };
  t.actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */, listMailboxes: async () => null, /* never the real email system */ proxyBook: false, ads: t.ads, state: t.state, persist: () => {}, store, needsMeasured: false, limitFile: limitFile(limit),
    monitor: { profiles, raw, groups: [{ id: '5', name: 'g' }], openIds: new Set(open ? profiles.map((p) => p.id) : []), profile: (id) => profiles.find((p) => p.id === id) ?? null, tick: () => {}, publish: () => {}, emailFor: () => '' },
    jobs: { create: (job) => { t.jobs.push(job); return { id: t.jobs.length }; }, claims: t.claims },
    runGate: async () => results.shift() ?? PASS,
    ...(retire ? { retire: async (a, id) => { t.retired.push(id); return retire(a, id); } } : {}),
  });
  const ctx = { job: { id: 1 }, update: (...a) => t.rows.push(a), log: (msg) => t.logs.push(msg), checkCancel: () => {} };
  t.run = (i = -1) => t.jobs.at(i).run(ctx);
  t.row = (key) => t.rows.filter((r) => r[0] === key).at(-1);
  t.created = () => t.calls.filter((c) => c[0] === 'create').map((c) => c[1]);
  t.names = () => t.calls.map((c) => c[0]);
  return t;
}

function withCountry(value, fn) {
  const before = process.env.UI_NEW_PROFILE_COUNTRY;
  const restore = () => {
    if (before === undefined) delete process.env.UI_NEW_PROFILE_COUNTRY;
    else process.env.UI_NEW_PROFILE_COUNTRY = before;
  };
  if (value === undefined) delete process.env.UI_NEW_PROFILE_COUNTRY;
  else process.env.UI_NEW_PROFILE_COUNTRY = value;
  return (async () => fn())().finally(restore);
}

// ---- create by count --------------------------------------------------------

test('create by count: prefix plus counter, country from the proxy, each TEST profile on its own test proxy, no email', () => withCountry(undefined, async () => {
  const t = setup({ countries: { 1: 'VN', 7: 'VN', 8: 'US' } });
  await t.actions.quickCreate({ mode: 'count', prefix: 'test-ui-', count: 2, country: 'SG' });
  assert.deepEqual(t.jobs[0].items.map((i) => i.label), ['TEST-ui-01', 'TEST-ui-02']);
  const r = await t.run();
  assert.equal(r.failed, 0);
  assert.deepEqual(t.created().map((b) => [b.name, b.proxyid]), [['TEST-ui-01', '7'], ['TEST-ui-02', '8']], 'the second one counts the first');
  assert.deepEqual(t.calls.filter((c) => c[0] === 'create').map((c) => c[2]), [{ country: 'VN', fresh: true }, { country: 'US', fresh: true }], 'each its own proxy\'s country; a country sent by the page is ignored');
  assert.deepEqual(t.links, []);
  assert.equal(t.row('TEST-ui-01')[2], 'Đã tạo · kiểm tra đạt 26/26', 'one sentence of at most six words');
  for (const fact of ['Kiểm tra đạt 26/26', 'Điểm 91.5/100', 'Proxy test-a VN', 'chưa gắn email']) assert.ok(t.logs.includes(fact), `${fact}: ${t.logs.join(' | ')}`);
  assert.equal(t.state.gate.n1.status, 'pass');
  assert.equal(t.state.prefs, undefined, 'no country is remembered as a default');
  assert.equal(t.countryCalls.length, 1, 'read once per job');
}));

test('create by count: what an earlier job made counts toward the proxy limit before the list shows it', () => withCountry('VN', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'count', prefix: 'TEST-a-', count: 2 });
  await t.run();
  await t.actions.quickCreate({ mode: 'count', prefix: 'TEST-b-', count: 1 });
  const r = await t.run();
  assert.equal(r.failed, 1);
  assert.match(t.row('TEST-b-01')[2], /Thiếu 1 proxy (thử )?trống/);
  assert.equal(t.created().length, 2);
}));

test('create by count: a real prefix never takes a test proxy; the counter goes on from the highest name in use', () => withCountry('VN', async () => {
  const t = setup({ profiles: [{ id: 'old', no: '1', name: 'shop-07' }] });
  await t.actions.quickCreate({ mode: 'count', prefix: 'shop-', count: 1, groupId: '5' });
  await t.run();
  assert.deepEqual(t.created().map((b) => [b.name, b.proxyid, b.group_id]), [['shop-08', '1', '5']]);
}));

test('create by count refuses before anything happens: slots, count, prefix, group', () => withCountry(undefined, async () => {
  const t = setup({ profiles: [{ id: 'old', no: '1', name: 'x' }], limit: 2 });
  const bad = async (body, re) => assert.rejects(async () => t.actions.quickCreate({ mode: 'count', prefix: 'TEST-', count: 1, country: 'VN', ...body }), re);
  await bad({ count: 2 }, /Không đủ chỗ: còn 1\/2/);
  await bad({ count: 0 }, /Số lượng/);
  await bad({ count: 1.5 }, /Số lượng/);
  await bad({ prefix: 'a@b' }, /@/);
  await bad({ groupId: '99' }, /Không có nhóm/);
  assert.equal(t.jobs.length, 0);
}));

test('create by count: gate failure is handled as before (empty profile deleted; one that cannot be is kept and locked)', () => withCountry('VN', async () => {
  const gone = setup({ results: [FAIL] });
  await gone.actions.quickCreate({ mode: 'count', prefix: 'TEST-f-', count: 1 });
  assert.equal((await gone.run()).failed, 1);
  assert.deepEqual(gone.names(), ['create', 'close', 'deleteFresh']);
  assert.deepEqual(gone.state.gate, {});
  assert.match(gone.row('TEST-f-01')[2], /Không đạt.*đã xóa profile/);
  assert.ok(gone.logs.includes('Điểm 80/100'), gone.logs.join(' | '));
  assert.deepEqual(gone.state.scores.map((s) => [s.verdict, s.deleted, s.score]), [['fail', true, 80]], 'the score of a deleted one stays');

  const kept = setup({ results: [FAIL], refuseDelete: 'written to' });
  await kept.actions.quickCreate({ mode: 'count', prefix: 'TEST-f-', count: 1 });
  await kept.run();
  assert.deepEqual(kept.names(), ['create', 'close', 'deleteFresh', 'update']);
  assert.match(kept.calls.at(-1)[2].remark, /^TRƯỢT CỔNG KIỂM/);
  assert.equal(kept.state.gate.n1.status, 'fail');
  assert.deepEqual(kept.links, []);
  assert.ok(!kept.names().includes('deleteProfiles') && !kept.names().includes('deleteTest'));
}));

// ---- create by email in one step ------------------------------------------------

test('create by email: one request adds the new email to the vault and creates; one that already has a profile is a skipped row', () => withCountry(undefined, async () => {
  const t = setup({ accounts: [{ email: 'has@example.com', profileId: 'p9' }] });
  // the first save is not under test: it reports its own failure on the row
  await t.actions.quickCreate({ mode: 'email', emails: ['New@Example.com', 'has@example.com'], country: 'VN' });
  const job = t.jobs.at(-1);
  assert.deepEqual(job.items.map((i) => i.key), ['new@example.com', 'has@example.com']);
  await t.run();
  assert.equal(t.created().length, 1);
  assert.equal(t.created()[0].name, 'new@example.com');
  assert.deepEqual(t.links, [['new@example.com', 'n1', '1']]);
  assert.deepEqual(t.row('has@example.com').slice(1), ['skipped', 'đã có profile — bỏ qua']);
}));

test('create by email: without a free slot the vault is not touched', () => withCountry(undefined, async () => {
  const t = setup({ profiles: [{ id: 'old', no: '1', name: 'x' }], limit: 1 });
  await assert.rejects(async () => t.actions.quickCreate({ mode: 'email', emails: ['a@example.com'], country: 'VN' }), /Không đủ chỗ/);
  assert.deepEqual(t.accounts, []);
  assert.equal(t.jobs.length, 0);
}));

// ---- the country comes from the proxy (owner 2026-12-03) -----------------------

test('a proxy whose country is not measured is never given out; with none left the row says why, nothing is created, no fallback', () => withCountry('VN', async () => {
  const t = setup({ countries: { 1: 'VN' }, state: { prefs: { country: 'VN' } } });
  await t.actions.quickCreate({ mode: 'count', prefix: 'TEST-c-', count: 1 });
  const r = await t.run();
  assert.equal(r.failed, 1);
  assert.equal(t.created().length, 0, 'neither UI_NEW_PROFILE_COUNTRY nor the saved choice stands in');
  assert.equal(t.row('TEST-c-01')[2], 'Thiếu 1 proxy thử trống');
  assert.ok(t.logs.includes('Chưa rõ nước: 2 proxy'), t.logs.join(' | '));
  assert.deepEqual(t.names(), [], 'no probe profile, nothing opened');
}));

test('measured proxies are picked by the usual limit rule; an account tied to an unmeasured proxy gets a plain reason', () => withCountry(undefined, async () => {
  const t = setup({ countries: { 1: 'VN', 7: 'VN' }, proxyLimit: 1 });
  await t.actions.quickCreate({ mode: 'count', prefix: 'TEST-m-', count: 2 });
  await t.run();
  assert.deepEqual(t.created().map((b) => b.proxyid), ['7'], 'only #7 is measured; #8 is skipped');
  assert.equal(t.row('TEST-m-02')[2], 'Thiếu 1 proxy thử trống');
  assert.ok(t.logs.includes('Chưa rõ nước: 1 proxy'), t.logs.join(' | '));
  const tied = setup({ countries: { 1: 'VN' }, accounts: [{ email: 'old@example.com', profileId: null, proxyId: '7' }] });
  tied.actions.createFor({ emails: ['old@example.com'] });
  await tied.run();
  assert.equal(tied.created().length, 0);
  assert.match(tied.row('old@example.com')[2], /^Proxy \S+: chưa rõ nước$/);
}));

test('the raw profile list (with proxy logins) goes to proxyCountries on the server; a failed country read fails the rows plainly', () => withCountry(undefined, async () => {
  const raw = [{ profile_id: 'x', user_proxy_config: { proxy_host: 'h', proxy_user: 'u', proxy_password: 'p' } }];
  const t = setup({ raw });
  await t.actions.quickCreate({ mode: 'count', prefix: 'TEST-r-', count: 1 });
  await t.run();
  assert.equal(t.countryCalls[0].profiles, raw);
  const s = setup({ ads: { proxyCountries: async () => { throw new Error('API down'); } } });
  await s.actions.quickCreate({ mode: 'count', prefix: 'TEST-e-', count: 1 });
  assert.equal((await s.run()).failed, 1);
  assert.match(s.row('TEST-e-01')[2], /^Chưa đọc được proxy: thử lại$/);
  assert.equal(s.created().length, 0);
}));

// ---- a profile with no email: delete and export -------------------------------

const LONE = { id: 'lone', no: '3', name: 'khong-email' };
const SAVED = { file: '/x/lone.json', bundle: { cookies: [1, 2], cache: { bytes: 3e6 } } };

test('delete of a real profile with no email goes through retire, only after its exact name is typed', async () => {
  const t = setup({ profiles: [LONE], retire: async () => SAVED });
  assert.throws(() => t.actions.delete({ profileIds: ['lone'] }), /Gõ đúng tên/);
  assert.throws(() => t.actions.delete({ profileIds: ['lone'], mode: 'delete', confirm: { lone: LONE.name } }), /Lưu dữ liệu rồi xóa/);
  assert.deepEqual(t.retired, []);
  t.actions.delete({ profileIds: ['lone'], confirm: { lone: LONE.name } });
  await t.run();
  assert.deepEqual(t.retired, ['lone']);
  assert.match(t.row('lone')[2], /^Đã xóa · đã lưu dữ liệu$/);
  assert.deepEqual(t.names(), [], 'no delete command outside retire');
});

test('delete of an unnamed profile needs its id typed, never an empty box', async () => {
  const t = setup({ profiles: [{ id: 'lone', no: '3', name: '' }], retire: async () => SAVED });
  assert.throws(() => t.actions.delete({ profileIds: ['lone'], confirm: { lone: '' } }), /Gõ đúng mã/);
  t.actions.delete({ profileIds: ['lone'], confirm: { lone: 'lone' } });
  await t.run();
  assert.deepEqual(t.retired, ['lone']);
});

test('delete with no email: an open profile is refused', async () => {
  const t = setup({ profiles: [LONE], open: true, retire: async () => SAVED });
  assert.throws(() => t.actions.delete({ profileIds: ['lone'], confirm: { lone: LONE.name } }), /đang mở/);
  assert.deepEqual(t.retired, []);
});

test('delete with no email: when the real retire refuses, the row says nothing was deleted and nothing else is tried', async () => {
  // No `retire` replaced: retireProfile itself refuses this fake wrapper (it cannot read noise seeds).
  const t = setup({ profiles: [LONE] });
  t.actions.delete({ profileIds: ['lone'], confirm: { lone: LONE.name } });
  const r = await t.run();
  assert.equal(r.failed, 1);
  assert.match(t.row('lone')[2], /^Chưa xóa gì\. Profile giữ nguyên$/);
  assert.deepEqual(t.names(), []);
});

test('export of a profile with no email is allowed', async () => {
  const t = setup({ profiles: [LONE], ads: { getProfileConfig: async () => { throw new Error('STOP:config'); }, getCookies: async () => { throw new Error('STOP:cookies'); } } });
  t.actions.export({ profileIds: ['lone'] });
  await t.run();
  assert.equal(t.row('lone')[2], 'Lỗi. Xem log máy chủ', 'it got as far as AdsPower; the error text stays in the log');
});

// ---- score storage ------------------------------------------------------------

test('a create stores the public score of its gate run, without identity values', () => withCountry('VN', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'count', prefix: 'TEST-s-', count: 1 });
  await t.run();
  const [record] = t.state.scores;
  assert.deepEqual([record.profileId, record.name, record.source, record.verdict, record.score], ['n1', 'TEST-s-01', 'new', 'pass', 91.5]);
  assert.deepEqual(record.groups, SCORE.groups);
  assert.ok(!/111111|222222/.test(JSON.stringify(t.state.scores)));
  assert.ok(!('score' in t.state.gate.n1), 'the gate record keeps its own shape');
}));

test('runNewProfileGate keeps the checks long enough to score them; a gate that could not measure has no score', async () => {
  const created = { profile_id: 'p1', fingerprint_config: { canvas: '1', webgl_image: '1', client_rects: '1' }, chrome_version: '155', host_os: 'windows', hardware_preset: 'desktop_rtx4060', launch_args: ['a'], languages: ['vi-VN'], country: 'VN', screen_resolution: '1920_1080' };
  const r = await runNewProfileGate({ newProfileVersions: () => ['155'] }, created, { measure: async () => ({ probe: {}, gate: {}, kernel: '156' }) });
  assert.equal(r.score.score < 100, true);
  assert.ok(r.score.groups.some((g) => g.key === 'version' && g.state === 'fail'));
  assert.ok(r.score.groups.some((g) => g.key === 'realChrome' && g.state === 'unmeasured'));
  const none = await runNewProfileGate({ newProfileVersions: () => ['155'] }, created, { measure: async () => { throw new Error('no browser'); } });
  assert.ok(!('score' in none));
});

test('scores: unknown check codes give no score but no crash; history is capped; the quality view takes the newest per profile', async () => {
  const { scoreOfVerdict, recordScore, qualityView, markScoreDeleted, MAX_SCORES } = await import('./scores.js');
  assert.match(scoreOfVerdict({ checks: [{ id: 'nope', ok: true, enforced: true, detail: '' }] }).error, /nope/);
  assert.deepEqual(scoreOfVerdict({ checks: [] }), { score: null, error: null });
  const state = {};
  const entry = (profileId, verdict = 'pass') => ({ profileId, name: profileId, source: 'new', verdict });
  recordScore(state, entry('a'), { ...SCORE, score: 50 });
  recordScore(state, entry('a'), { ...SCORE, score: 90 });
  recordScore(state, entry('b'), { ...SCORE, score: 70 });
  assert.equal(recordScore(state, entry('c'), null), null, 'nothing measured: no record');
  markScoreDeleted(state, 'b');
  const view = qualityView(state);
  assert.deepEqual(view.profiles.map((p) => [p.profileId, p.score, p.exists]).sort(), [['a', 90, true], ['b', 70, false]]);
  assert.equal(view.summary.average, 80);
  assert.deepEqual(view.history.map((h) => h.score), [50, 90, 70]);
  assert.deepEqual([view.summary.lost[0].key, view.summary.lost[0].pointsLost], ['voices', 4]);
  for (let i = 0; i < MAX_SCORES + 5; i++) recordScore(state, entry(`x${i}`), SCORE);
  assert.equal(state.scores.length, MAX_SCORES);
});

test('state.json keeps scores and the last country across a restart; an old file without them still reads', () => {
  const file = path.join(path.dirname(limitFile()), 'state.json');
  const state = { login: {}, emails: {}, fidelity: {}, gate: {}, jobs: [], scores: [{ profileId: 'a', score: 90 }], prefs: { country: 'VN' } };
  stateModule.createPersister(state, file).flush();
  const back = loadState(file);
  assert.deepEqual([back.scores, back.prefs], [state.scores, state.prefs]);
  fs.writeFileSync(file, '{"jobs":[]}');
  assert.deepEqual([loadState(file).scores, loadState(file).prefs], [[], {}]);
});

test('a rebuilt profile is scored from its gate checks', async () => {
  const { BUNDLE_DIR, saveBundle } = await import('../browser/session/index.js');
  const target = path.join(BUNDLE_DIR, `uitest-score-${process.pid}.json`);
  saveBundle({
    format: 'adspower-session-bundle', version: 1, exported_at: 'x', cookies: [], source: { profile_id: 'src1', name: 'TEST-score' }, fingerprint: { measured: { userAgent: 'x' } },
    config: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/155.0.1.1 Safari/537.36', engine_version: '155.0.1.1', user_proxy_config: { proxy_soft: 'other', proxy_host: 'h' } },
  }, target);
  try {
    const state = { gate: {} };
    let job;
    const actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */, listMailboxes: async () => null, /* never the real email system */ proxyBook: false,   ads: { getKernelSettings: () => ({ versions: [{ version: '155', weight: 1 }] }), testProxy: () => ({ proxyid: '1' }), setNewProfileAppearance: async () => ({}), createProfile: async () => ({ profile_id: 'new1', profile_no: '3', chrome_version: '155' }), getCookies: async () => [] },
      state, persist: () => {}, monitor: { profiles: [], openIds: new Set(), profile: () => null, tick: () => {} }, store: { byProfile: () => null },
      jobs: { create: (j) => { job = j; return {}; }, claims: new Map() }, limitFile: limitFile(),
      runRebuiltGate: async () => ({ verdict: 'pass', passed: 1, total: 1, fails: [], reported: [], checks: [{ id: 'version', ok: true, enforced: true, detail: '' }] }),
    });
    actions.import({ files: [path.basename(target)], test: true });
    await job.run({ update: () => {}, log: () => {}, checkCancel: () => {} });
    assert.deepEqual(state.scores?.map((x) => [x.profileId, x.name, x.source, x.verdict, x.score]), [['new1', 'TEST-score', 'rebuilt', 'pass', 100]]);
  } finally {
    fs.rmSync(target, { force: true });
  }
});

// ---- leftovers of the Mac round -----------------------------------------------

test('a job that ran to the end with a failed row does not end as done; its follow-up still runs', async () => {
  const state = { jobs: [] };
  const jobs = new JobManager({ hub: { send: () => {} }, state, persist: () => {} });
  let after = 0;
  const job = jobs.create({ kind: 'x', title: 'x', items: [{ key: 'a', label: 'a' }, { key: 'b', label: 'b' }], after: () => after++, run: async (ctx) => { ctx.update('a', 'done'); ctx.update('b', 'error', 'boom'); } });
  await new Promise((r) => setImmediate(r));
  assert.equal(job.status, 'failed');
  assert.equal(job.error, '1/2 dòng lỗi');
  assert.equal(after, 1);
  const fine = jobs.create({ kind: 'x', title: 'y', items: [{ key: 'a', label: 'a' }], run: async (ctx) => ctx.update('a', 'warn') });
  await new Promise((r) => setImmediate(r));
  assert.equal(fine.status, 'done');
});

test('an unmeasured bundle of a gate-locked profile is not answered with "export it again"', () => {
  const err = { code: 'UNMEASURED_BUNDLE' };
  assert.match(unmeasuredRefusalText(err, {}), /bấm "Xuất"/);
  const locked = unmeasuredRefusalText(err, { locked: 'không đạt kiểm tra: cores' });
  assert.match(locked, /Profile gốc bị khóa/);
  assert.doesNotMatch(locked, /bấm "Xuất"|đóng profile gốc/);
});

// ---- found by the independent grading --------------------------------------------

test('create by email: at a full plan, an email that only needs linking to a recycle-bin entry is not refused for slots', () => withCountry('VN', async () => {
  const t = setup({ profiles: [{ id: 'old', no: '1', name: 'x' }], limit: 1 });
  t.ads.call = async (cmd) => ({ list: cmd === 'get-proxy-list' ? PROXIES : cmd === 'get-recycle-bin-list' ? [{ profile_id: 'bin1', profile_no: '4', name: 'back@example.com' }] : [] });
  await t.actions.quickCreate({ mode: 'email', emails: ['back@example.com'] });
  assert.match(t.jobs.at(-1).title, /Tự gắn 1 email/);
  await t.run();
  assert.equal(t.row('back@example.com')[1], 'skipped');
  assert.deepEqual(t.links.map((l) => l.slice(0, 2)), [['back@example.com', 'bin1']]);
  assert.deepEqual(t.created(), []);
}));

test('purging a removed email also drops the scores of its failed, deleted attempts', async () => {
  const { purgeSavedData } = await import('./retention.js');
  const state = { login: {}, fidelity: {}, emails: {}, gate: {}, scores: [{ profileId: 'gone', name: 'TEST-a@example.com' }, { profileId: 'other', name: 'b@example.com' }] };
  purgeSavedData({ email: 'test-a@example.com', profileIds: [] }, { state, persist: () => {} });
  assert.deepEqual(state.scores.map((r) => r.profileId), ['other']);
});

test('a job with a failed login row does not end as done', async () => {
  const jobs = new JobManager({ hub: { send: () => {} }, state: { jobs: [] }, persist: () => {} });
  const job = jobs.create({ kind: 'login', title: 'x', items: [{ key: 'a', label: 'a' }], run: async (ctx) => ctx.update('a', 'login-failed') });
  await new Promise((r) => setImmediate(r));
  assert.equal(job.status, 'failed');
});

test('create by email: an email already in the vault is not linked by name, so it needs a slot', () => withCountry('VN', async () => {
  const t = setup({ profiles: [{ id: 'old', no: '1', name: 'kept@example.com' }], limit: 1, accounts: [{ email: 'kept@example.com', profileId: null, proxyId: null }] });
  await assert.rejects(async () => t.actions.quickCreate({ mode: 'email', emails: ['kept@example.com', 'z@example.com'] }), /Không đủ chỗ: còn 0\/1$/);
  assert.deepEqual(t.accounts.map((a) => a.email), ['kept@example.com'], 'nothing added');
}));
