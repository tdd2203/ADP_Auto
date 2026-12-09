// "Tạo profile" refusals (grader 2026-12-03): a refused request leaves the vault as it was and makes no mailbox, a
// mailbox is made only as the last step before the job, nothing is half set up after the profile exists. And the
// owner's proxy rule (2026-12-03, «luôn chọn proxy chưa được sử dụng»): in both switch states a new profile gets a
// saved proxy no profile and no account uses. Fake AdsPower and email system; nothing here calls the real ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions } from './actions.js';

const PASS = { ok: true, passed: 26, total: 26, fails: [], reported: [], identity: null, score: null };
const FAIL = { ...PASS, ok: false, passed: 25, fails: ['cores'] };
const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const saved = (id, extra = {}) => ({ proxy_id: id, type: 'http', host: `p${id}.example`, port: '1', ...extra });

function setup({ proxies = [saved('1'), saved('2')], accounts = [], removed = [], profiles = [], proxyBook = false, proxyLimit = 1,
  limit, groups = [{ id: '5' }], ads: extra = {}, mail, gate = async () => PASS, linkThrows = false, countries, boxes = null, domains = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-refuse-'));
  dirs.push(dir);
  const limitFile = path.join(dir, 'plan-limit.json');
  if (limit) fs.writeFileSync(limitFile, JSON.stringify({ owner: { limit, at: 1 } }));
  const t = { order: [], made: [], jobs: [], rows: [], logs: [], updates: [], boxes: 0, pages: null, accounts: structuredClone(accounts), removed: structuredClone(removed), claims: new Map(), groups };
  t.ads = {
    cfg: { testProxyIds: ['7'] },
    call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? proxies : [] }),
    proxyCountries: async () => new Map(proxies.map((p) => [p.proxy_id, { country: countries?.[p.proxy_id] ?? 'VN', source: 'profiles' }])),
    listProxies: async () => proxies.map((p) => ({ proxyId: p.proxy_id, type: p.type, country: 'VN', tags: [], usedBy: 0, test: p.proxy_id === '7' })),
    pickFreeProxies: async (n, o) => {
      const free = proxies.filter((p) => ['http', 'socks5'].includes(p.type) && (p.proxy_id === '7') === Boolean(o.test) && !o.exclude.includes(p.proxy_id));
      if (!free.length) throw Object.assign(new Error('short'), { code: 'PROXY_FREE_SHORT', short: 1, noLanguage: 0, otherType: 1 });
      return [{ proxyId: free[0].proxy_id, country: 'VN' }];
    },
    releaseProxies: () => {},
    listProfiles: async () => [],
    createProfile: async (body) => { t.made.push(body); return { profile_id: `n${t.made.length}`, profile_no: String(100 + t.made.length), chrome_version: '155' }; },
    updateProfile: async (id, f) => { t.updates.push([id, f]); return {}; },
    closeAndConfirm: async () => {},
    deleteFreshProfiles: async () => {},
    getActive: async () => ({ active: true }),
    ...extra,
  };
  const store = {
    find: (e) => t.accounts.find((a) => a.email === String(e).toLowerCase()) ?? null,
    all: () => t.accounts,
    removed: () => t.removed,
    pendingRemoved: (e) => t.removed.find((r) => r.email === e && !r.purgedAt) ?? null,
    byProfile: (id) => t.accounts.find((a) => a.profileId === id) ?? null,
    settings: { proxyLimit },
    setStartTabs: (tabs) => { t.pages = tabs; },
    link: (email, id, proxyId) => {
      if (linkThrows) throw new Error('Không có email trong kho');
      Object.assign(t.accounts.find((a) => a.email === email), { profileId: id, proxyId });
    },
    add: (list) => {
      t.order.push('vault');
      const added = [];
      for (const email of list) {
        if (t.accounts.some((a) => a.email === email)) continue;
        const back = t.removed.findIndex((r) => r.email === email);
        const acc = back >= 0 ? t.removed.splice(back, 1)[0].account : { email, profileId: null, proxyId: null };
        t.accounts.push(acc);
        added.push(acc);
      }
      return { added, existing: [], invalid: [] };
    },
  };
  t.state = { gate: {} };
  t.actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */,
    ads: t.ads, state: t.state, persist: () => {}, store, listMailboxes: async () => boxes, listDomains: async () => domains, needsMeasured: true, limitFile, proxyBook,
    monitor: { profiles, raw: [], get groups() { return t.groups; }, openIds: new Set(), profile: (id) => profiles.find((p) => p.id === id) ?? null, tick: async () => {}, publish: () => {}, emailFor: () => '' },
    jobs: { create: (job) => { t.order.push('job'); t.jobs.push(job); for (const c of job.claims ?? []) t.claims.set(c, 1); return { id: t.jobs.length }; }, claims: t.claims },
    runGate: (...a) => gate(...a),
    makeMailboxes: async (n) => {
      t.order.push('mailbox');
      if (mail) return mail(n, t);
      return { emails: Array.from({ length: n }, () => `new${++t.boxes}@mail.example`), meta: {} };
    },
  });
  t.run = (i = -1) => t.jobs.at(i).run({ job: { id: 1 }, update: (...a) => t.rows.push(a), log: (m) => t.logs.push(m), checkCancel: () => {} });
  t.row = (key) => t.rows.filter((r) => r[0] === key).at(-1);
  return t;
}

/** Refused: the same error, and nothing happened: no mailbox, no vault write, no start pages, no job. */
async function refused(t, request, said) {
  const before = JSON.stringify([t.accounts, t.removed, t.pages]);
  await assert.rejects(() => t.actions.quickCreate({ saveTabs: true, tabs: ['https://a.example/'], ...request }), said);
  assert.deepEqual(t.order.filter((x) => x !== 'mailbox-attempt'), [], 'no mailbox, no vault write, no job');
  assert.equal(JSON.stringify([t.accounts, t.removed, t.pages]), before);
}

const NEW = { mode: 'count', count: 2, newEmail: { tag: '' } };
const busyAll = (ids) => ids.map((id) => ({ email: `cu${id}@x.com`, profileId: `old${id}`, proxyId: id }));
const failing = (cmd) => async (c) => { if (c === cmd) throw new Error(`đọc ${cmd} lỗi`); return { list: c === 'get-proxy-list' ? [saved('1'), saved('2')] : [] }; };

test('new mail, refused -> vault unchanged and no mailbox: count, room in the plan, group, tag with the book off', async () => {
  await refused(setup(), { ...NEW, count: 0 }, /Số lượng/);
  await refused(setup({ profiles: [{ id: 'a', no: 1, name: 'a', proxy: {} }], limit: 2 }), NEW, /Không đủ chỗ/);
  await refused(setup(), { ...NEW, groupId: '99' }, /Không có nhóm/);
  await refused(setup(), { ...NEW, proxyTag: 'x' }, /Chưa dùng được/);
});

test('new mail, refused -> no mailbox: not enough unused proxies (a limit above 1 does not help), either switch', async () => {
  for (const proxyBook of [false, true]) {
    await refused(setup({ proxyBook, proxyLimit: 5, accounts: busyAll(['2']) }), NEW, /Thiếu 1 proxy trống\. Chưa tạo/);
    await refused(setup({ proxyBook, proxies: [saved('1'), saved('2', { type: 'ssh' })] }), NEW, proxyBook ? /Thiếu 1 proxy, 1 sai loại/ : /Thiếu 1 proxy trống\. Chưa tạo/);
  }
});

test('new mail, refused -> no mailbox: every read that can fail comes first', async () => {
  await refused(setup({ ads: { call: failing('get-proxy-list') } }), NEW, /đọc get-proxy-list lỗi/);
  await refused(setup({ ads: { proxyCountries: async () => { throw new Error('nước lỗi'); } } }), NEW, /nước lỗi/);
  await refused(setup({ proxyBook: true, ads: { listProxies: async () => { throw new Error('sổ lỗi'); } } }), NEW, /sổ lỗi/);
});

test('new mail (owner 2026-12-07): the recycle bin and saved bundles are never read; a typed email that exists refuses', async () => {
  const calls = [];
  const t = setup({ ads: { call: async (c) => { calls.push(c); if (c === 'get-recycle-bin-list') throw new Error('bin read'); return { list: c === 'get-proxy-list' ? [saved('1'), saved('2')] : [] }; } } });
  await t.actions.quickCreate(NEW);
  assert.deepEqual(t.order, ['mailbox', 'vault', 'job']);
  assert.ok(!calls.includes('get-recycle-bin-list'), 'no recycle-bin read');
  assert.equal(calls.filter((c) => c === 'get-proxy-list').length, 1, 'saved proxies read once');
  const v = setup({ boxes: [{ email: 'an@mail.example' }], domains: { roots: [{ name: 'mail.example', subs: [] }] } });
  await refused(v, { mode: 'count', count: 1, newEmail: { tag: '', domain: 'mail.example', names: ['an'] } }, /Email đã có: an@mail\.example/);
});

test('new mail: the mailboxes come last, then the vault and the job with nothing refusing in between', async () => {
  const t = setup({ mail: (n, x) => { x.groups = []; return { emails: ['m1@mail.example', 'm2@mail.example'] }; } });
  await t.actions.quickCreate({ ...NEW, groupId: '5' });
  assert.deepEqual(t.order, ['mailbox', 'vault', 'job'], 'a group gone while the mailboxes were made does not refuse after them');
  await t.run();
  assert.deepEqual(t.made.map((b) => b.group_id), ['5', '5']);
});

test('new mail: no mailbox made at all -> refused, vault unchanged', async () => {
  const t = setup({ mail: () => ({ emails: [] }) });
  await assert.rejects(t.actions.quickCreate(NEW), /Không tạo được hộp thư nào/);
  assert.deepEqual([t.order, t.accounts], [['mailbox'], []]);
});

test('"Không tạo profile nào" is thrown before any write (also for a removed email that still holds a profile)', async () => {
  const gone = { email: 'bo@x.com', purgedAt: null, removedAt: 1, account: { email: 'bo@x.com', profileId: 'p-old', proxyId: null } };
  await refused(setup({ removed: [gone] }), { mode: 'email', emails: ['bo@x.com', 'xin chao'] }, /Không tạo profile nào/);
});

test('email path, refused -> vault unchanged: no proxy, plan full, group, busy email, a failed read', async () => {
  const two = { mode: 'email', emails: ['a@x.com', 'b@x.com'] };
  await refused(setup({ proxyLimit: 5, accounts: busyAll(['1', '2']) }), two, /Thiếu 2 proxy trống\. Chưa tạo/);
  await refused(setup({ profiles: [{ id: 'a', no: 1, name: 'a', proxy: {} }], limit: 2 }), two, /Không đủ chỗ/);
  await refused(setup(), { ...two, groupId: '99' }, /Không có nhóm/);
  const busy = setup();
  busy.claims.set('email:b@x.com', 9);
  await refused(busy, two, /Đang bận/);
  await refused(setup({ ads: { proxyCountries: async () => { throw new Error('nước lỗi'); } } }), two, /Chưa đọc được proxy: thử lại/);
  await refused(setup({ ads: { call: failing('get-recycle-bin-list') } }), two, /đọc get-recycle-bin-list lỗi/);
});

test('what takes a slot or a group away during the reads refuses before the write', async () => {
  const t = setup();
  t.ads.proxyCountries = async () => { t.groups = []; return new Map([['1', { country: 'VN' }], ['2', { country: 'VN' }]]); };
  await refused(t, { mode: 'email', emails: ['a@x.com'], groupId: '5' }, /Không có nhóm/);
});

test('an email refused only for its picked proxy is not written to the vault', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com', 'b@x.com'], proxies: { 'b@x.com': '99' } });
  assert.deepEqual(t.accounts.map((a) => a.email), ['a@x.com']);
  await t.run();
  assert.match(t.row('b@x.com')[2], /Proxy đã chọn: không còn nữa/);
});

test('linking goes on without proxies: the others are not written, their rows say why', async () => {
  const t = setup({ proxies: [], profiles: [{ id: 'p9', no: 9, name: 'co@x.com', proxy: {} }] });
  await t.actions.quickCreate({ mode: 'email', emails: ['co@x.com', 'moi@x.com'] });
  assert.deepEqual(t.accounts.map((a) => [a.email, a.profileId]), [['co@x.com', 'p9']]);
  await t.run();
  assert.match(t.row('moi@x.com')[2], /Thiếu 1 proxy trống\. Chưa tạo/);
});

// ---- the unused-proxy rule -------------------------------------------------

test('switch off, limit 5: a proxy any profile or account uses is never handed out; then "Thiếu 1 proxy trống"', async () => {
  const onOne = { id: 'x', no: 3, name: 'x', proxy: { host: 'p1.example', port: '1' } };
  const t = setup({ proxyLimit: 5, profiles: [onOne] });
  await t.actions.quickCreate({ mode: 'count', count: 2, prefix: 'shop-' });
  const r = await t.run();
  assert.deepEqual(t.made.map((b) => b.proxyid), ['2']);
  assert.equal(r.failed, 1);
  assert.match(t.row('shop-02')[2], /^Thiếu 1 proxy trống/);
});

test('two saved entries of one host:port count as one proxy', async () => {
  const t = setup({ proxies: [saved('1'), { ...saved('2'), host: 'p1.example' }], accounts: busyAll(['1']) });
  await refused(t, { mode: 'email', emails: ['a@x.com'] }, /Thiếu 1 proxy trống/);
});

test('an email keeps its own proxy only while no other profile is on it, in either switch state', async () => {
  for (const proxyBook of [false, true]) {
    const mine = { email: 'a@x.com', profileId: null, proxyId: '2' };
    const kept = setup({ proxyBook, accounts: [mine] });
    kept.actions.createFor({ emails: ['a@x.com'] });
    await kept.run();
    assert.deepEqual(kept.made.map((b) => b.proxyid), ['2']);
    for (const other of [{ profiles: [{ id: 'x', no: 3, name: 'x', proxy: { host: 'p2.example', port: '1' } }] }, { accounts: [mine, { email: 'b@y.com', profileId: 'bin', proxyId: '2' }] }]) {
      const moved = setup({ proxyBook, accounts: [mine], ...other });
      moved.actions.createFor({ emails: ['a@x.com'] });
      await moved.run();
      assert.deepEqual(moved.made.map((b) => b.proxyid), ['1'], `book ${proxyBook}`);
    }
  }
});

test('a saved proxy of another kind is never assigned automatically, and the shortage names it apart', async () => {
  for (const proxyBook of [false, true]) {
    const t = setup({ proxyBook, proxies: [saved('1', { type: 'https' })] });
    await t.actions.quickCreate({ mode: 'count', count: 1, prefix: 'shop-' });
    await t.run();
    assert.equal(t.made.length, 0);
    assert.match(t.row('shop-01')[2], /Thiếu 1 proxy trống/);
  }
  await refused(setup({ proxyBook: true, proxies: [saved('1', { type: 'ssh' })] }), { mode: 'email', emails: ['a@x.com'] }, /Thiếu 1 proxy, 1 sai loại/);
});

// ---- after the profile exists ----------------------------------------------

const byEmail = { mode: 'email', emails: ['a@x.com'] };

test('the check throwing: the profile is kept, locked, linked and said; nothing is deleted', async () => {
  let deleted = 0;
  const t = setup({ gate: async () => { throw new Error('vỡ'); }, ads: { deleteFreshProfiles: async () => { deleted++; } } });
  await t.actions.quickCreate(byEmail);
  assert.equal((await t.run()).failed, 1);
  assert.equal(t.state.gate.n1.status, 'fail');
  assert.equal(t.accounts[0].profileId, 'n1');
  assert.equal(deleted, 0);
  assert.match(t.row('a@x.com')[2], /#101: chưa kiểm được, đã khóa/);
});

test('linking failing after the profile passed: the row says so, the profile is not left marked unchecked', async () => {
  const t = setup({ linkThrows: true });
  await t.actions.quickCreate(byEmail);
  await t.run();
  assert.equal(t.row('a@x.com')[1], 'warn');
  assert.match(t.row('a@x.com')[2], /CHƯA gắn được a@x\.com/);
  assert.equal(t.updates.at(-1)[1].remark, 'Chưa có email');
});

test('linking failing for a kept failed profile does not stop its lock and remark', async () => {
  const t = setup({ linkThrows: true, gate: async () => FAIL, ads: { deleteFreshProfiles: async () => { throw new Error('written'); } } });
  await t.actions.quickCreate(byEmail);
  await t.run();
  assert.equal(t.row('a@x.com')[1], 'gate-failed');
  assert.match(t.updates.at(-1)[1].remark, /^TRƯỢT CỔNG KIỂM/);
});

test('remark and start pages not written: the row is a warning, not "done", and claims no pages', async () => {
  const t = setup({ ads: { updateProfile: async () => { throw new Error('API'); } } });
  await t.actions.quickCreate({ mode: 'count', count: 1, prefix: 'shop-', tabs: ['https://a.example/'] });
  await t.run();
  const [, status, text] = t.row('shop-01');
  assert.equal(status, 'warn');
  assert.match(text, /CHƯA ghi ghi chú, trang mở/);
  assert.doesNotMatch(text, /1 trang mở/);
});

test('an email being created cannot be linked to another profile meanwhile', () => {
  const t = setup({ accounts: [{ email: 'a@x.com', profileId: null, proxyId: null }], profiles: [{ id: 'p9', no: 9, name: 'z', proxy: {} }] });
  t.actions.createFor({ emails: ['a@x.com'] });
  assert.throws(() => t.actions.link({ email: 'a@x.com', profileId: 'p9' }), /Đang bận/);
});

// ---- the grader's cases (2026-12-03) ----------------------------------------

const onP1 = { profile_id: 'ext', profile_no: '9', name: 'ext', user_proxy_config: { proxy_host: 'p1.example', proxy_port: '1' } };
const listing = (all) => async (q) => (q?.name ? [] : all);

test('an email holding a proxy of another kind (or none stated) never gets a profile on it, either switch', async () => {
  for (const type of ['https', 'ssh', '']) {
    for (const proxyBook of [false, true]) {
      const t = setup({ proxyBook, proxies: [saved('1', { type }), saved('2')], accounts: [{ email: 'a@x.com', profileId: null, proxyId: '1' }] });
      await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com'] });
      await t.run();
      assert.deepEqual(t.made.map((b) => b.proxyid), ['2'], `${type || 'empty'} book=${proxyBook}`);
    }
  }
  const none = setup({ proxies: [saved('1', { type: '' })] });
  await none.actions.quickCreate({ mode: 'count', count: 1, prefix: '' });
  await none.run();
  assert.equal(none.made.length, 0);
});

test('a profile only AdsPower knows (monitor empty or stale) keeps its proxy', async () => {
  for (const proxyBook of [false, true]) {
    const t = setup({ proxyBook, ads: { listProfiles: listing([onP1]) } });
    await t.actions.quickCreate({ mode: 'count', count: 1, prefix: '' });
    await t.run();
    assert.deepEqual(t.made.map((b) => b.proxyid), ['2'], `book=${proxyBook}`);
    await refused(setup({ proxyBook, ads: { listProfiles: listing([onP1]) } }), NEW, /Thiếu 1 proxy trống\. Chưa tạo/);
  }
});

test('the profile list cannot be read: refused, nothing written, no mailbox, no profile; the text is the page\'s own', async () => {
  const broken = { listProfiles: async () => { throw new Error('/secret/path'); } };
  const { error } = console;
  console.error = () => {};
  try {
    const own = (e) => e.status === 502 && e.message === 'Chưa đọc được profile: thử lại';
    await refused(setup({ ads: broken }), NEW, own);
    await refused(setup({ ads: broken }), { mode: 'email', emails: ['a@x.com'] }, own);
    const t = setup({ ads: broken });
    await t.actions.quickCreate({ mode: 'count', count: 1, prefix: '' });
    await t.run();
    assert.equal(t.made.length, 0);
    await refused(setup({ ads: { proxyCountries: async () => { throw new Error('/secret/path'); } } }), { mode: 'email', emails: ['a@x.com'] },
      (e) => e.message === 'Chưa đọc được proxy: thử lại');
  } finally {
    console.error = error;
  }
});

test('two accounts without a profile holding one proxy: neither gets it', async () => {
  for (const proxyBook of [false, true]) {
    const t = setup({ proxyBook, accounts: ['a@x.com', 'b@y.com'].map((email) => ({ email, profileId: null, proxyId: '1' })) });
    t.actions.createFor({ emails: ['a@x.com'] });
    await t.run();
    assert.deepEqual(t.made.map((b) => b.proxyid), ['2'], `book=${proxyBook}`);
  }
});

// Owner 2026-12-10: a proxy in use is taken all the same (the page warns over the limit).
test('a pick of a second saved entry of a used host:port is taken', async () => {
  const t = setup({ proxies: [saved('1'), { ...saved('2'), host: 'p1.example' }], ads: { listProfiles: listing([onP1]) } });
  await t.actions.quickCreate({ mode: 'email', emails: ['n@x.com'], proxies: { 'n@x.com': '2' } });
  await t.run();
  assert.deepEqual(t.made.map((b) => b.proxyid), ['2']);
});

// Owner 2026-12-08: a profile renamed to an email (profile-edit.js) gets that email as its own.
test('linkByName: a new email is added and linked; one taken elsewhere, or a profile with another email, links nothing', async () => {
  const p = { id: 'p9', no: 9, name: 'z@x.com', proxy: {} };
  const t = setup({ accounts: [{ email: 'b@x.com', profileId: 'p8', proxyId: null }], profiles: [p, { id: 'p8', no: 8, name: 'b', proxy: {} }] });
  assert.deepEqual(await t.actions.linkByName({ profileId: 'p9', email: 'Z@x.com' }), { ok: true, text: 'Đã gắn z@x.com' });
  assert.equal(t.accounts.find((a) => a.email === 'z@x.com').profileId, 'p9');
  assert.deepEqual(await t.actions.linkByName({ profileId: 'p9', email: 'z@x.com' }), { ok: true, text: 'Đã gắn z@x.com' });
  assert.deepEqual(await t.actions.linkByName({ profileId: 'p9', email: 'c@x.com' }), { ok: false, text: 'Profile đã gắn z@x.com' });
  const before = structuredClone(t.accounts);
  const other = setup({ accounts: [{ email: 'b@x.com', profileId: 'p8', proxyId: null }], profiles: [{ ...p, id: 'p7' }] });
  assert.deepEqual(await other.actions.linkByName({ profileId: 'p7', email: 'b@x.com' }), { ok: false, text: 'b@x.com đã gắn profile khác' });
  assert.equal(other.accounts.length, 1);
  assert.deepEqual(await t.actions.linkByName({ profileId: 'p9', email: 'không phải' }), { ok: false, text: 'Không phải email' });
  assert.deepEqual(t.accounts, before);
});
