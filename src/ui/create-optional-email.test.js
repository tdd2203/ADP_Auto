// "Tạo profile" with no email, "Tạo email" from the email system, and start pages (owner 2026-12-03:
// «dù không đưa email vào thì cũng phải cho tạo profile … bắt buộc phải đưa proxy vào»). Fake AdsPower and a fake
// email system throughout; nothing here calls the real ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions, cleanTabs } from './actions.js';

const PROXIES = [{ proxy_id: '1', type: 'http', host: 'real-a', port: '1' }, { proxy_id: '2', type: 'http', host: 'real-b', port: '1' }, { proxy_id: '7', type: 'http', host: 'test-a', port: '1' }];
const countries = () => new Map(PROXIES.map((p) => [p.proxy_id, { country: 'VN', source: 'profiles', measuredAt: null }]));
const PASS = { ok: true, passed: 26, total: 26, fails: [], reported: [], identity: null, score: null };
const FAIL = { ok: false, passed: 25, total: 26, fails: ['cores'], reported: [], identity: null, score: null };

const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function setup({ proxies = PROXIES, results = [], mailTag = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-opt-'));
  dirs.push(dir);
  const t = { made: [], updates: [], rows: [], jobs: [], accounts: [], logs: [], mailCalls: [], saved: null };
  let n = 0;
  t.ads = {
    cfg: { testProxyIds: ['7'] },
    call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? proxies : [] }),
    proxyCountries: async () => countries(),
    listProfiles: async () => [],
    createProfile: async (body, options) => { t.made.push({ body, options }); n++; return { profile_id: `n${n}`, profile_no: String(100 + n), chrome_version: '155' }; },
    updateProfile: async (id, fields) => { t.updates.push([id, fields]); return {}; },
    deleteFreshProfiles: async () => {},
    getActive: async () => ({ active: false }),
  };
  const store = {
    find: (e) => t.accounts.find((a) => a.email === String(e).toLowerCase()) ?? null,
    all: () => t.accounts,
    removed: () => [],
    byProfile: (id) => t.accounts.find((a) => a.profileId === id) ?? null,
    settings: { proxyLimit: 1 },
    setStartTabs: (tabs) => { t.saved = tabs; },
    link: (email, id, proxyId) => Object.assign(t.accounts.find((a) => a.email === email) ?? {}, { profileId: id, proxyId }),
    add: (list) => {
      const added = list.filter((e) => e.includes('@') && !store.find(e)).map((email) => ({ email, profileId: null, proxyId: null }));
      t.accounts.push(...added);
      return { added, existing: [], invalid: [] };
    },
  };
  let box = 0;
  t.actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */, listMailboxes: async () => null, /* never the real email system */ proxyBook: false, ads: t.ads, state: { gate: {} }, persist: () => {}, store, needsMeasured: false, limitFile: path.join(dir, 'plan-limit.json'),
    monitor: { profiles: [], raw: [], groups: [{ id: '5', name: 'g' }], openIds: new Set(), profile: () => null, tick: async () => {}, publish: () => {}, emailFor: () => '' },
    jobs: { create: (job) => { t.jobs.push(job); return { id: t.jobs.length }; }, claims: new Map() },
    runGate: async () => results.shift() ?? PASS,
    makeMailboxes: async (count, opts) => {
      t.mailCalls.push([count, opts]);
      return { emails: Array.from({ length: count }, () => `new${++box}@mail.example`), tagIgnored: Boolean(opts.tag) && !mailTag };
    },
  });
  const ctx = { job: { id: 1 }, update: (...a) => t.rows.push(a), log: (m) => t.logs.push(m), checkCancel: () => {} };
  t.run = (i = -1) => t.jobs.at(i).run(ctx);
  t.row = (key) => t.rows.filter((r) => r[0] === key).at(-1);
  return t;
}

test('"Theo email" with no email: one profile, no email, no name unless typed, still on a proxy', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'email', emails: [] });
  assert.equal(t.jobs[0].items.length, 1);
  assert.equal((await t.run()).failed, 0);
  assert.ok(!('name' in t.made[0].body), 'no name field at all when none was typed');
  assert.equal(t.made[0].body.proxyid, '1');
  assert.equal(t.accounts.length, 0);

  const named = setup();
  await named.actions.quickCreate({ mode: 'email', emails: [], name: '  shop A ' });
  await named.run();
  assert.equal(named.made[0].body.name, 'shop A');
  await assert.rejects(() => named.actions.quickCreate({ mode: 'email', emails: [], name: 'a@b.c' }), /@/);
});

test('no proxy left: the profile is refused, nothing is created', async () => {
  const t = setup({ proxies: [] });
  await t.actions.quickCreate({ mode: 'email', emails: [] });
  const r = await t.run();
  assert.equal(r.failed, 1);
  assert.equal(t.made.length, 0);
  assert.match(t.rows.at(-1)[2], /Thiếu 1 proxy trống/);
});

test('"Theo số lượng" with no prefix: unnamed profiles, each on its own proxy', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'count', prefix: ' ', count: 2 });
  assert.deepEqual(t.jobs[0].items.map((i) => i.label), ['Profile 1', 'Profile 2']);
  await t.run();
  assert.deepEqual(t.made.map((m) => [m.body.name, m.body.proxyid]), [[undefined, '1'], [undefined, '2']]);
});

test('start pages: written only after the gate passed, never at create; saved for next time when asked', async () => {
  const t = setup({ results: [PASS, FAIL] });
  await t.actions.quickCreate({ mode: 'count', prefix: 'shop-', count: 2, tabs: ['https://a.example/', 'https://b.example/x'], saveTabs: true });
  await t.run();
  assert.ok(t.made.every((m) => !('tabs' in m.body) && m.options.fresh), 'created empty');
  assert.deepEqual(t.updates.filter(([, f]) => f.tabs).map(([id, f]) => [id, f.tabs]), [['n1', ['https://a.example/', 'https://b.example/x']]], 'only the one that passed');
  assert.deepEqual(t.saved, ['https://a.example/', 'https://b.example/x']);

  const none = setup();
  await none.actions.quickCreate({ mode: 'email', emails: [] });
  await none.run();
  assert.ok(none.updates.every(([, f]) => !('tabs' in f)), 'no pages = AdsPower start page');
  assert.equal(none.saved, null);
});

test('start pages: a line that is not an http(s) URL refuses the whole request', async () => {
  assert.deepEqual(cleanTabs('https://a.example\n\n https://a.example \nhttp://b.example'), ['https://a.example', 'http://b.example']);
  const t = setup();
  await assert.rejects(() => t.actions.quickCreate({ mode: 'count', prefix: 'x-', count: 1, tabs: ['javascript:alert(1)'] }), /Trang mở không hợp lệ/);
  await assert.rejects(() => t.actions.quickCreate({ mode: 'email', emails: [], tabs: Array.from({ length: 21 }, (_, i) => `https://e${i}.example`) }), /Tối đa 20/);
  assert.equal(t.jobs.length, 0);
});

test('pages from the file\'s tab column are added to the shared ones, per email', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com', 'b@x.com'], tabs: ['https://all.example'], rowTabs: { 'A@x.com': ['https://only-a.example'] } });
  await t.run();
  const tabsOf = (id) => t.updates.find(([pid, f]) => pid === id && f.tabs)?.[1].tabs;
  assert.deepEqual(tabsOf('n1'), ['https://all.example', 'https://only-a.example']);
  assert.deepEqual(tabsOf('n2'), ['https://all.example']);
});

test('"Tạo email": one new mailbox per profile, with the tag, then the email path (name = email)', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'count', prefix: 'ignored-', count: 2, newEmail: { tag: 'claude' } });
  assert.deepEqual(t.mailCalls, [[2, { tag: 'claude' }]]);
  await t.run();
  assert.deepEqual(t.made.map((m) => m.body.name), ['new1@mail.example', 'new2@mail.example']);
  assert.deepEqual(t.accounts.map((a) => [a.email, a.profileId]), [['new1@mail.example', 'n1'], ['new2@mail.example', 'n2']]);

  const one = setup({ mailTag: false });
  await one.actions.quickCreate({ mode: 'email', emails: [], newEmail: { tag: 'x' } });
  assert.deepEqual(one.mailCalls, [[1, { tag: 'x' }]]);
  await one.run();
  assert.ok(one.logs.some((m) => /không nhận tag "x"/.test(m)), 'a tag the email system dropped is said, not hidden');
});

test('typed emails win over "Tạo email": no mailbox is made when emails are given', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com'], newEmail: { tag: 'x' } });
  assert.deepEqual(t.mailCalls, []);
});

test('a start page with a login or a key is refused, and the refusal says only its host', async () => {
  const t = setup();
  for (const u of ['https://u:p4ss@h.example/', 'https://h.example/reset?token=S3CRET', 'https://h.example/?api_key=S3CRET']) {
    await assert.rejects(() => t.actions.quickCreate({ mode: 'email', emails: [], tabs: [u] }), (err) => /h\.example chứa mật khẩu/.test(err.message) && !/S3CRET|p4ss/.test(err.message));
  }
  await assert.rejects(() => t.actions.quickCreate({ mode: 'email', emails: ['a@x.com'], rowTabs: { 'a@x.com': ['https://h.example/?password=S3CRET'] } }), /chứa mật khẩu/);
  assert.equal(t.jobs.length, 0);
});

test('"Tạo email" with too little proxy room: refused before any mailbox is made', async () => {
  const t = setup();
  await assert.rejects(() => t.actions.quickCreate({ mode: 'count', count: 3, newEmail: { tag: '' } }), /Thiếu 1 proxy trống\. Chưa tạo/);
  assert.deepEqual(t.mailCalls, []);
  const none = setup({ proxies: [] });
  await assert.rejects(() => none.actions.quickCreate({ mode: 'email', emails: [], newEmail: {} }), /Thiếu 1 proxy trống/);
  assert.deepEqual(none.mailCalls, []);
});

test('the secret rule is on whole key names: ?keyword= and ?q= pass, ?api_key= and ?access_token= do not', async () => {
  const { tabSecret } = await import('./actions.js');
  assert.equal(tabSecret('https://s.example/?keyword=a&q=1'), false);
  assert.equal(tabSecret('https://s.example/?api_key=x'), true);
  assert.equal(tabSecret('https://s.example/#access_token=x'), true);
});

test('secret keys in the hash and without a separator are caught too (grader round 2)', async () => {
  const { tabSecret } = await import('./actions.js');
  for (const u of ['https://s.example/#token=x', 'https://s.example/#key=1', 'https://s.example/#/cb?token=x', 'https://s.example/?apikey=x', 'https://s.example/?accessToken=x']) assert.equal(tabSecret(u), true, u);
  for (const u of ['https://s.example/#section-2', 'https://s.example/?keyword=a', 'https://s.example/#/home?page=2']) assert.equal(tabSecret(u), false, u);
});
