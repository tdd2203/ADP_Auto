// Per-email proxy in "Tạo profile" (owner 2026-12-03: «có thể lựa chọn email nào sử dụng proxy nào.») and the
// "Đo nước proxy" job (rule 1, second exception, through src/browser/adspower only). Fake AdsPower throughout.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions, pickRefusal } from './actions.js';
import { JobManager } from './jobs.js';
import { createProxyHealth, RETEST_AFTER_MS } from './proxy-health.js';

// 1, 2, 3 real (3 unmeasured); 7, 8 test.
const PROXIES = [
  { proxy_id: '1', type: 'http', host: 'real-a.example', port: '1' }, { proxy_id: '2', type: 'http', host: 'real-b.example', port: '1' },
  { proxy_id: '3', type: 'http', host: 'real-c.example', port: '1' }, { proxy_id: '7', type: 'http', host: 'test-a', port: '1' }, { proxy_id: '8', type: 'http', host: 'test-b', port: '1' },
];
const COUNTRY = { 1: 'VN', 2: 'VN', 7: 'VN', 8: 'VN' };
const countries = () => new Map(PROXIES.map((p) => [p.proxy_id, COUNTRY[p.proxy_id]
  ? { country: COUNTRY[p.proxy_id], source: 'profiles', measuredAt: null }
  : { error: 'PROXY_COUNTRY_UNMEASURED', message: 'chưa đo' }]));

const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
function limitFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-pick-'));
  dirs.push(dir);
  return path.join(dir, 'plan-limit.json');
}

function setup({ proxyLimit = 1, accounts = [], probe, extraAds = {}, reach, health, retest } = {}) {
  const t = { made: [], rows: [], jobs: [], accounts: [...accounts], logs: [], saved: null };
  let n = 0;
  t.ads = {
    cfg: { testProxyIds: ['7', '8'] },
    call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? PROXIES : [] }),
    proxyCountries: async () => countries(),
    listProfiles: async () => [],
    createProfile: async (body) => { t.made.push(body); n++; return { profile_id: `n${n}`, profile_no: String(100 + n), chrome_version: '155' }; },
    updateProfile: async () => ({}),
    getActive: async () => ({ active: false }),
    ...(probe ?? {}),
    ...extraAds,
  };
  const store = {
    find: (e) => t.accounts.find((a) => a.email === String(e).toLowerCase()) ?? null,
    all: () => t.accounts,
    removed: () => [],
    byProfile: (id) => t.accounts.find((a) => a.profileId === id) ?? null,
    settings: { proxyLimit },
    setStartTabs: (tabs) => { t.saved = tabs; },
    link: (email, id, proxyId) => Object.assign(t.accounts.find((a) => a.email === email) ?? {}, { profileId: id, proxyId }),
    add: (list) => {
      const added = list.filter((e) => e.includes('@') && !store.find(e)).map((email) => ({ email, profileId: null, proxyId: null }));
      t.accounts.push(...added);
      return { added, existing: [], invalid: [] };
    },
  };
  t.claims = new Map();
  t.actions = createActions({ ...(health ? { health } : {}), ...(retest ? { retest } : {}), reachOf: reach ?? (async () => ({ ok: true, ms: 1 })) /* never a real proxy */, listMailboxes: async () => null, /* never the real email system */ proxyBook: false, ads: t.ads, state: { gate: {} }, persist: () => {}, store, needsMeasured: false, limitFile: limitFile(),
    monitor: { profiles: [], raw: [], groups: [], openIds: new Set(), profile: () => null, tick: async () => {}, publish: () => {}, emailFor: () => '' },
    jobs: { create: (job) => { t.jobs.push(job); for (const c of job.claims ?? []) t.claims.set(c, t.jobs.length); return { id: t.jobs.length }; }, claims: t.claims },
    runGate: async () => ({ ok: true, passed: 26, total: 26, fails: [], reported: [], identity: null, score: null }),
  });
  const ctx = { job: { id: 1 }, update: (...a) => t.rows.push(a), log: (m) => t.logs.push(m), checkCancel: () => {} };
  t.ctx = ctx;
  t.run = (i = -1) => t.jobs.at(i).run(ctx);
  t.row = (key) => t.rows.filter((r) => r[0] === key).at(-1);
  t.proxyOf = (name) => t.made.find((b) => b.name === name)?.proxyid;
  return t;
}

test('pickRefusal: the automatic rules, never looser', () => {
  const c = countries();
  const real = { id: '1', type: 'http', test: false };
  assert.equal(pickRefusal({ proxy: real, test: false, countries: c, count: 0, limit: 1 }), null);
  assert.match(pickRefusal({ proxy: null, test: false, countries: c, count: 0, limit: 1 }), /không còn/);
  assert.match(pickRefusal({ proxy: { id: '7', type: 'http', test: true }, test: false, countries: c, count: 0, limit: 1 }), /chỉ cho email TEST/);
  assert.match(pickRefusal({ proxy: real, test: true, countries: c, count: 0, limit: 1 }), /cần proxy thử/);
  assert.match(pickRefusal({ proxy: real, test: false, flagged: true, countries: c, count: 0, limit: 1 }), /chờ đổi/);
  assert.match(pickRefusal({ proxy: { id: '3', type: 'http', test: false }, test: false, countries: c, count: 0, limit: 1 }), /chưa rõ nước/);
  assert.match(pickRefusal({ proxy: real, test: false, countries: c, count: 1, limit: 1 }), /đang được dùng/);
});

test('request refused -> vault unchanged (nothing added, no start pages saved, no job)', async () => {
  const untouched = async (t, req, said) => {
    const before = JSON.stringify([t.accounts, t.saved]);
    await assert.rejects(() => t.actions.quickCreate({ mode: 'email', saveTabs: true, tabs: ['https://a.example/'], ...req }), said);
    assert.equal(JSON.stringify([t.accounts, t.saved]), before);
    assert.equal(t.jobs.length, 0);
  };
  const two = ['a@x.com', 'b@x.com'];
  // every picked proxy refused: not one email could be created
  await untouched(setup(), { emails: two, proxies: { 'a@x.com': '3', 'b@x.com': '7' } }, /Proxy real-c\.example: chưa rõ nước$/);
  // no proxy at all, or every one full
  await untouched(setup({ extraAds: { call: async () => ({ list: [] }) } }), { emails: two }, /Thiếu 2 proxy trống\. Chưa tạo/);
  const holders = ['1', '2'].map((p) => ({ email: `cu${p}@x.com`, profileId: `old${p}`, proxyId: p }));
  await untouched(setup({ accounts: holders, proxyLimit: 5 }), { emails: two }, /Thiếu 2 proxy trống/);
  // refusals found only after the rows were classified
  await untouched(setup(), { emails: two, rowTabs: { 'a@x.com': ['ftp://x'] } }, /Trang mở không hợp lệ/);
  await untouched(setup(), { emails: two, proxies: { 'a@x.com': 'abc' } }, /Proxy không hợp lệ/);
  const busy = setup();
  busy.claims.set('email:b@x.com', 9);
  await untouched(busy, { emails: two }, /Đang bận/);
  await untouched(setup(), { emails: ['xin chao'] }, /Không tạo profile nào/);
  // a read that fails inside addEmails comes before its write too (the saved proxies are read once, owner 2026-12-07)
  let reads = 0;
  const flaky = setup({ extraAds: { call: async (cmd) => { if (cmd === 'get-proxy-list') { reads++; throw new Error('đọc proxy lỗi'); } return { list: [] }; } } });
  await untouched(flaky, { emails: two }, /đọc proxy lỗi/);
  assert.equal(reads, 1, 'one read of the saved proxies for the whole check');
});

test('room for one of two: the request goes on, the other row is refused in the job', async () => {
  const t = setup({ accounts: [{ email: 'cu@x.com', profileId: 'gone', proxyId: '2' }] });
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com', 'b@x.com'] });
  const r = await t.run();
  assert.equal(r.failed, 1);
  assert.equal(t.made.length, 1);
});

test('all automatic: no picks sent, the old algorithm (fewest users, measured only)', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com', 'b@x.com'] });
  const r = await t.run();
  assert.equal(r.failed, 0);
  assert.deepEqual([t.proxyOf('a@x.com'), t.proxyOf('b@x.com')], ['1', '2']);
});

test('a picked proxy is tried before the create: a dead automatic pick is left out and the next one used', async () => {
  const tried = [];
  const t = setup({ reach: async (p) => { tried.push(p.id); return p.id === '1' ? { ok: false, why: 'quá 8 giây' } : { ok: true, ms: 120 }; } });
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com'] });
  const r = await t.run();
  assert.equal(r.failed, 0);
  assert.deepEqual(tried, ['1', '2']);
  assert.equal(t.proxyOf('a@x.com'), '2');
  assert.ok(t.logs.some((m) => /Proxy real-a\.example không kết nối · quá 8 giây/.test(m)));
  assert.ok(t.rows.some((x) => x[0] === 'a@x.com' && /thử kết nối proxy/.test(x[2])));
});

test('a proxy picked by hand that does not connect stops its row before any profile is made; the login reaches only the check', async () => {
  let login = null;
  const t = setup({ reach: async (p) => { login = p.login; return { ok: false, why: 'sai đăng nhập proxy' }; } });
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com'], proxies: { 'a@x.com': '2' } });
  const r = await t.run().catch((e) => e);
  assert.equal(t.made.length, 0);
  assert.equal(t.row('a@x.com')?.[1] ?? 'error', 'error');
  assert.deepEqual(Object.keys(login), ['user', 'password']);
  assert.equal(r?.failed ?? 1, 1);
});

test('no automatic pick connects within three tries: the row stops, naming them', async () => {
  const t = setup({ reach: async () => ({ ok: false, why: 'bị từ chối kết nối' }) });
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com'] });
  await t.run().catch(() => {});
  assert.equal(t.made.length, 0);
});

test("an account's own proxy that does not connect stops its row; a type the check cannot try goes on, said as untested", async () => {
  const tried = [];
  const own = setup({ accounts: [{ email: 'a@x.com', profileId: null, proxyId: '2' }], reach: async (p) => { tried.push(p.id); return { ok: false, why: 'quá 8 giây' }; } });
  await own.actions.quickCreate({ mode: 'email', emails: ['a@x.com'] });
  await own.run().catch(() => {});
  assert.equal(own.made.length, 0);
  assert.deepEqual(tried, ['2']); // its own proxy only: no automatic pick after it
  const odd = setup({ reach: async () => ({ ok: null, why: 'chưa thử được loại ssh' }) });
  const infos = [];
  odd.ctx.info = (k, f) => infos.push(f);
  await odd.actions.quickCreate({ mode: 'email', emails: ['b@x.com'] });
  await odd.run();
  assert.equal(odd.made.length, 1);
  assert.ok(infos.some((f) => f.proxy?.untested === 'chưa thử được loại ssh'));
});

test('all by hand: each email on the proxy picked for it', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com', 'b@x.com'], proxies: { 'a@x.com': '2', 'B@X.com ': '1' } });
  await t.run();
  assert.deepEqual([t.proxyOf('a@x.com'), t.proxyOf('b@x.com')], ['2', '1']);
});

test('mixed: an automatic row before a picked one does not take its place', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com', 'b@x.com'], proxies: { 'b@x.com': '1' } });
  const r = await t.run();
  assert.equal(r.failed, 0);
  assert.deepEqual([t.proxyOf('a@x.com'), t.proxyOf('b@x.com')], ['2', '1'], 'a would take #1 (lowest) without the hold');
});

test('the same proxy picked twice over the limit: the second row (another domain) is refused alone with a reason, the first goes on', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com', 'b@y.com', 'c@x.com'], proxies: { 'a@x.com': '1', 'b@y.com': '1' } });
  const job = t.jobs.at(-1);
  assert.deepEqual(job.items.map((i) => i.key), ['a@x.com', 'c@x.com', 'b@y.com']);
  await t.run();
  assert.equal(t.proxyOf('a@x.com'), '1');
  assert.equal(t.proxyOf('c@x.com'), '2');
  assert.equal(t.proxyOf('b@y.com'), undefined);
  assert.deepEqual(t.row('b@y.com').slice(1), ['skipped', 'Proxy real-a.example: đang được dùng']);
});

test('an unmeasured proxy, a test proxy for a real email, a missing proxy: each row refused alone; nothing is probed', async () => {
  let probed = 0;
  const t = setup({ probe: { probeUnmeasuredProxies: async () => { probed++; return { results: [], stopped: null, notRun: [] }; }, probeProxyCountry: async () => { probed++; } } });
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com'], proxies: { 'a@x.com': '3', 'b@x.com': '7', 'c@x.com': '99' } });
  await t.run();
  assert.match(t.row('a@x.com')[2], /Proxy real-c\.example: chưa rõ nước/);
  assert.match(t.row('b@x.com')[2], /chỉ cho email TEST/);
  assert.match(t.row('c@x.com')[2], /không còn nữa/);
  assert.equal(t.proxyOf('d@x.com'), '1');
  assert.equal(t.made.length, 1);
  assert.equal(probed, 0);
});

test('a pick checked again when its turn comes: taken meanwhile -> that row errors, no profile', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com'], proxies: { 'a@x.com': '1' } });
  t.accounts.push({ email: 'other@y.com', profileId: 'p9', proxyId: '1' }); // someone of another domain took #1 since the request
  const r = await t.run();
  assert.equal(r.failed, 1);
  assert.match(t.row('a@x.com')[2], /Proxy real-a\.example: đang được dùng/);
  assert.equal(t.made.length, 0);
});

test('a TEST email takes the test proxy picked for it; a non-number pick is refused before anything', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'email', emails: ['test-a@x.com'], proxies: { 'test-a@x.com': '8' } });
  await t.run();
  assert.equal(t.made[0].proxyid, '8');
  await assert.rejects(() => setup().actions.quickCreate({ mode: 'email', emails: ['a@x.com'], proxies: { 'a@x.com': '1; rm' } }), /Proxy không hợp lệ/);
});

// ---- Đo nước proxy --------------------------------------------------------------

/** What goes to the server console while a run lasts. */
function serverLog() {
  const lines = [];
  const { warn, error } = console;
  console.warn = console.error = (...a) => lines.push(a.join(' '));
  return { text: () => lines.join('\n'), stop: () => Object.assign(console, { warn, error }) };
}
/** Nothing a person reads (rows, job log) carries a code, an id, a path or the machinery; each sentence <= 6 words. */
function assertPlain(t) {
  const said = [...t.rows.map((r) => String(r[2] ?? '')), ...t.logs.map(String)].filter(Boolean);
  for (const s of said) {
    assert.doesNotMatch(s.toLowerCase(), /probe|pp\d|old9|retire|profile tạm|(^|[^\p{L}])(dò|đo)($|[^\p{L}])|data\//u, s);
    for (const part of s.split(/\.\s+|\s·\s/)) assert.ok(part.split(/\s+/).length <= 6, part);
  }
}

test('probe job: one row per unmeasured proxy, measured / failed shown, a probe left behind is named, orphans reported', async () => {
  const calls = [];
  const t = setup({ probe: {
    probeUnmeasuredProxies: async ({ proxyIds }) => {
      calls.push(proxyIds);
      return { results: [{ proxyId: proxyIds[0], status: 'measured', country: 'VN', profileId: 'pp1', probeDeleted: true, ms: 7100 }], stopped: null, notRun: [], kept: [] };
    },
    listProbeOrphans: async () => [{ profileId: 'old9', name: 'PROBE-p3-abcdef', createdHere: false }],
  } });
  await t.actions.probeProxies();
  const job = t.jobs.at(-1);
  assert.equal(job.kind, 'probe');
  assert.deepEqual(job.items.map((i) => i.key), ['proxy:3']);
  const server = serverLog();
  const r = await t.run().finally(server.stop);
  assert.deepEqual(calls, [['3']], 'only through src/browser/adspower, one proxy at a time');
  assert.deepEqual(t.row('proxy:3').slice(1), ['done', 'VN']);
  assert.deepEqual(r, { failed: 0, leftOver: 1 }, 'the result goes to the page: counts only');
  assert.match(server.text(), /PROBE-p3-abcdef id old9/, 'the owner finds it in the server log');
  assert.match(t.logs.join('\n'), /Xem danh sách profile AdsPower/);
  assertPlain(t);
});

for (const keptStops of [null, 'PROBE_KEPT']) test(`probe job: kept probe (PROBE_OPENED_ELSEWHERE, stopped ${keptStops}) is shown on its row; the run stops then or at PROBE_NO_SLOT`, async () => {
  COUNTRY[1] = undefined; // two unmeasured: 1 and 3
  try {
    const t = setup({ probe: {
      probeUnmeasuredProxies: async ({ proxyIds }) => (proxyIds[0] === '1'
        ? { results: [{ proxyId: '1', status: 'failed', code: 'PROBE_OPENED_ELSEWHERE', message: 'Profile dò pp2 bị mở từ nơi khác', profileId: 'pp2', probeDeleted: false }], stopped: keptStops, kept: [{ proxyId: '1', profileId: 'pp2', code: 'PROBE_OPENED_ELSEWHERE', message: 'mở từ nơi khác' }] }
        : { results: [{ proxyId: '3', status: 'failed', code: 'PROBE_NO_SLOT', message: 'Hết chỗ' }], stopped: 'PROBE_NO_SLOT', kept: [] }),
      listProbeOrphans: async () => [{ profileId: 'pp2', name: 'PROBE-p1-aaaaaa', createdHere: true }],
    } });
    await t.actions.probeProxies();
    const server = serverLog();
    const r = await t.run().finally(server.stop);
    assert.equal(t.row('proxy:1')[1], 'error');
    assert.equal(t.row('proxy:1')[2], 'Xem danh sách profile');
    assert.match(server.text(), /id pp2, PROBE_OPENED_ELSEWHERE.*cần retire/);
    assert.match(server.text(), /PROBE-p1-aaaaaa id pp2/);
    assertPlain(t);
    if (keptStops) {
      assert.deepEqual(t.row('proxy:3').slice(1), ['skipped', 'Xem danh sách profile']);
      assert.equal(r.failed, 1);
    } else {
      assert.equal(t.row('proxy:3')[2], 'Gói đã đầy');
      assert.equal(r.failed, 2);
    }
    assert.match(server.text(), new RegExp(`dừng: ${keptStops ?? 'PROBE_NO_SLOT'}`));
  } finally {
    COUNTRY[1] = 'VN';
  }
});

test('probe job: NO_SLOT on the first proxy leaves the next one "chưa đo"; a second run is refused while one is queued', async () => {
  COUNTRY[2] = undefined;
  try {
    const t = setup({ probe: {
      probeUnmeasuredProxies: async ({ proxyIds }) => ({ results: [{ proxyId: proxyIds[0], status: 'failed', code: 'PROBE_NO_SLOT', message: 'Hết chỗ' }], stopped: 'PROBE_NO_SLOT', kept: [] }),
      listProbeOrphans: async () => [],
    } });
    await t.actions.probeProxies();
    await assert.rejects(() => t.actions.probeProxies(), /Chờ cập nhật nước/);
    await t.run();
    assert.deepEqual(t.row('proxy:3').slice(1), ['skipped', 'Gói đã đầy']);
  } finally {
    COUNTRY[2] = 'VN';
  }
});

test('probe job: cancel stops before the next proxy (real JobManager); nothing to measure -> refused', async () => {
  COUNTRY[2] = undefined;
  try {
    const hub = { send: () => {} };
    const jobs = new JobManager({ hub, state: { jobs: [] }, persist: () => {} });
    let calls = 0;
    let release;
    const t = setup({ probe: {
      probeUnmeasuredProxies: async ({ proxyIds }) => { calls++; await new Promise((r) => (release = r)); return { results: [{ proxyId: proxyIds[0], status: 'measured', country: 'VN' }], stopped: null, kept: [] }; },
      listProbeOrphans: async () => [],
    } });
    const actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */, ...{ ads: t.ads, state: { gate: {} }, persist: () => {}, needsMeasured: false, limitFile: limitFile() }, store: { all: () => [], removed: () => [], settings: { proxyLimit: 1 }, find: () => null }, monitor: { profiles: [], raw: [], tick: async () => {} }, jobs });
    const job = await actions.probeProxies();
    while (!release) await new Promise((r) => setTimeout(r, 5));
    jobs.cancel(job.id);
    release();
    while (['queued', 'running'].includes(job.status)) await new Promise((r) => setTimeout(r, 5));
    assert.equal(job.status, 'cancelled');
    assert.equal(calls, 1, 'the second proxy was never probed');
  } finally {
    COUNTRY[2] = 'VN';
  }
  const none = setup({ probe: { probeUnmeasuredProxies: async () => assert.fail('must not run') } });
  COUNTRY[3] = 'VN';
  try {
    await assert.rejects(() => none.actions.probeProxies(), /Mọi proxy đã rõ nước/);
  } finally {
    COUNTRY[3] = undefined;
  }
});

test('probe job for the proxies just added: only those, neutral rows, no word of how the country is found', async () => {
  COUNTRY[2] = undefined; // two unmeasured: 2 and 3
  try {
    const seen = [];
    const t = setup({ probe: {
      probeUnmeasuredProxies: async ({ proxyIds }) => { seen.push(...proxyIds); return { results: [{ proxyId: proxyIds[0], status: 'failed', code: 'PROXY_IN_USE', message: 'Đo hỏng: profile dò' }], stopped: null, kept: [] }; },
      listProbeOrphans: async () => [],
    } });
    await t.actions.probeProxies({ proxyIds: ['3', '1'] });
    const job = t.jobs.at(-1);
    assert.equal(job.title, 'Thêm 1 proxy');
    await t.run();
    assert.deepEqual(seen, ['3']);
    assert.deepEqual(t.row('proxy:3').slice(1), ['error', 'Proxy đang mở']);
    assert.doesNotMatch(`${job.title} ${t.logs.join(' ')}`.toLowerCase(), /(^|[^\p{L}])(dò|đo)($|[^\p{L}])/u);
    await assert.rejects(() => t.actions.probeProxies({ proxyIds: ['1'] }), /Mọi proxy đã rõ nước/);
  } finally {
    COUNTRY[2] = 'VN';
  }
});

test('what did not connect for one row is not tried again for the next, and "no free one alive" is said', async () => {
  const tried = [];
  const t = setup({ reach: async (p) => { tried.push(p.id); return p.id === '1' ? { ok: false, why: 'quá 8 giây' } : { ok: true, ms: 1 }; } });
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com', 'b@x.com'] }); // two measured real proxies, one dead
  const r = await t.run();
  assert.equal(r.failed, 1);
  assert.equal(tried.filter((id) => id === '1').length, 1);
  assert.ok(t.rows.some((x) => x[0] === 'b@x.com' && x[2] === 'Hết proxy trống kết nối được'), JSON.stringify(t.rows.filter((x) => x[1] === 'error')));
});

// ---- D4: "Hết proxy trống" is not said while proxies are out only for an OLD failure ------------------------------------
const lostAt = (clock, ageMs) => [{ id: '1', host: 'real-a.example', port: '1', kind: 'lost', at: clock - ageMs }, { id: '2', host: 'real-b.example', port: '1', kind: 'lost', at: clock - ageMs }];

test('every free proxy is out for a failure older than the retest age: they are tried once more before "Hết proxy trống"', async () => {
  const clock = 1_800_000_000_000;
  const tried = [];
  const reach = async (p) => { tried.push(p.id); return { ok: true, ms: 1 }; };
  const health = createProxyHealth({ reach, now: () => clock });
  health.load(lostAt(clock, RETEST_AFTER_MS + 60_000));
  assert.deepEqual(health.downIds([{ id: '1', host: 'real-a.example', port: '1' }, { id: '2', host: 'real-b.example', port: '1' }]), ['1', '2'], 'both are out');
  const t = setup({ health, reach });
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com'] });
  const r = await t.run();
  assert.equal(r.failed, 0, JSON.stringify(t.rows.filter((x) => x[1] === 'error')));
  assert.ok(tried.length >= 2, `the old failures were tested again (${tried})`);
  assert.equal(t.made.length, 1, 'and a profile was made with one of them');
});

test('a failure younger than the retest age is not retried (it is still believed); and the retest happens once, not in a loop', async () => {
  const clock = 1_800_000_000_000;
  const tried = [];
  const reach = async (p) => { tried.push(p.id); return { ok: false, why: 'quá 8 giây' }; };
  const young = createProxyHealth({ reach, now: () => clock });
  young.load(lostAt(clock, 60_000));
  const t1 = setup({ health: young, reach });
  await t1.actions.quickCreate({ mode: 'email', emails: ['a@x.com'] });
  await t1.run();
  assert.deepEqual(tried, [], 'nothing was tested: they failed a minute ago');
  assert.ok(t1.rows.some((x) => x[2] === 'Hết proxy trống kết nối được'));
  const old = createProxyHealth({ reach, now: () => clock });
  old.load(lostAt(clock, RETEST_AFTER_MS + 1000));
  const t2 = setup({ health: old, reach });
  await t2.actions.quickCreate({ mode: 'email', emails: ['a@x.com'] });
  await t2.run();
  assert.deepEqual([...tried].sort(), ['1', '2'], 'each old failure is tested exactly once');
  assert.ok(t2.rows.some((x) => x[2] === 'Hết proxy trống kết nối được'), 'still dead: now it is said');
  assert.equal(t2.made.length, 0);
});

// ---- the retest before "Hết proxy trống" is bounded ---------------------------------------------------------------------
function manyOld(n) {
  const added = Array.from({ length: n }, (_, i) => ({ proxy_id: String(100 + i), type: 'http', host: `old-${i}.example`, port: '1' }));
  for (const p of added) { PROXIES.push(p); COUNTRY[p.proxy_id] = 'VN'; }
  return () => { for (const p of added) { PROXIES.splice(PROXIES.indexOf(p), 1); delete COUNTRY[p.proxy_id]; } };
}
const lostMany = (clock, ageMs, n) => Array.from({ length: n }, (_, i) => ({ id: String(100 + i), host: `old-${i}.example`, port: '1', kind: 'lost', at: clock - ageMs }));

test('the retest of old failures tries at most 5 proxies, 3 at a time', async () => {
  const undo = manyOld(10);
  try {
    const clock = 1_800_000_000_000;
    const tried = [];
    let now = 0;
    let most = 0;
    const reach = async (p) => {
      tried.push(p.id);
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 15));
      now--;
      return { ok: false, why: 'quá 8 giây' };
    };
    const health = createProxyHealth({ reach, now: () => clock, gapMs: 0 });
    health.load([...lostAt(clock, RETEST_AFTER_MS + 1000), ...lostMany(clock, RETEST_AFTER_MS + 1000, 10)]);
    const t = setup({ health, reach });
    await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com'] });
    await t.run();
    assert.ok(tried.length >= 1 && tried.length <= 5, `tried ${tried.length} old proxies, ${tried}`);
    assert.ok(most <= 3, `at most 3 at once (saw ${most})`);
  } finally {
    undo();
  }
});

test('the retest gives up after its time cap: a proxy that never answers does not hold the row', async () => {
  const undo = manyOld(2);
  try {
    const clock = 1_800_000_000_000;
    const reach = (p) => (/^old-/.test(p.host) || /^real-/.test(p.host) ? new Promise(() => {}) : Promise.resolve({ ok: true, ms: 1 }));
    const health = createProxyHealth({ reach, now: () => clock });
    health.load([...lostAt(clock, RETEST_AFTER_MS + 1000), ...lostMany(clock, RETEST_AFTER_MS + 1000, 2)]);
    const t = setup({ health, reach, retest: { ms: 60 } });
    await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com'] });
    const began = Date.now();
    await t.run();
    assert.ok(Date.now() - began < 3000, 'the row ended');
    assert.ok(t.rows.some((x) => x[2] === 'Hết proxy trống kết nối được' || x[1] === 'error'), JSON.stringify(t.rows));
  } finally {
    undo();
  }
});

// Owner 2026-12-08: «nếu 1 email chung gốc domain cho phép nó sử dụng chung proxy».
test('emails of one root domain may pick the same proxy; an email of another domain may not', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'email', emails: ['a@shop.example', 'b@mail.shop.example', 'c@other.example'], proxies: { 'a@shop.example': '1', 'b@mail.shop.example': '1', 'c@other.example': '1' } });
  await t.run();
  assert.deepEqual([t.proxyOf('a@shop.example'), t.proxyOf('b@mail.shop.example')], ['1', '1']);
  assert.equal(t.proxyOf('c@other.example'), undefined);
  assert.match(t.row('c@other.example')[2], /đang được dùng/);
});

test('a picked proxy an email of the same root domain holds is taken; a public mailbox provider is never a domain', async () => {
  const same = setup({ accounts: [{ email: 'old@shop.example', profileId: 'p9', proxyId: '1' }] });
  await same.actions.quickCreate({ mode: 'email', emails: ['n@shop.example'], proxies: { 'n@shop.example': '1' } });
  await same.run();
  assert.equal(same.proxyOf('n@shop.example'), '1');
  const gmail = setup({ accounts: [{ email: 'old@gmail.com', profileId: 'p9', proxyId: '1' }] });
  await assert.rejects(gmail.actions.quickCreate({ mode: 'email', emails: ['n@gmail.com'], proxies: { 'n@gmail.com': '1' } }), /đang được dùng/);
  assert.equal(gmail.jobs.length, 0);
});

test('the automatic pick never shares: a row with no pick still gets an unused proxy', async () => {
  const t = setup({ accounts: [{ email: 'old@shop.example', profileId: 'p9', proxyId: '1' }] });
  await t.actions.quickCreate({ mode: 'email', emails: ['n@shop.example'] });
  await t.run();
  assert.equal(t.proxyOf('n@shop.example'), '2');
});
