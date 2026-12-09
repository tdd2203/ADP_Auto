// "Tạo profile" with the proxy book switched on (owner 2026-12-03: «luôn tự động gán proxy chưa sử dụng cho profile
// lúc tạo»), against a stand-in AdsPower with the signatures of src/browser/adspower: pickFreeProxies, releaseProxies,
// listProxies. The live dashboard keeps the switch off until the back end has passed review.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions } from './actions.js';

const SAVED = ['1', '2', '3', '7'].map((id) => ({ proxy_id: id, type: 'http', host: `p${id}.example`, port: '1' }));
const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** 1 and 2 free real proxies (2 tagged "mobile"), 3 in use, 7 the test proxy. */
function setup({ proxyBook = true, accounts = [], used = { 3: 1 }, createFails = false, slow = false, mail, noLanguage = 0, countries = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-book-create-'));
  dirs.push(dir);
  const t = { made: [], jobs: [], rows: [], picks: [], released: [], boxes: 0, accounts: [...accounts], logs: [] };
  const views = () => SAVED.map(({ proxy_id: id }) => ({
    proxyId: id, type: 'http', country: countries[id] ?? 'VN', tags: id === '2' ? ['mobile'] : [], usedBy: used[id] ?? 0, test: id === '7',
  }));
  const held = new Set();
  const ads = {
    cfg: { testProxyIds: ['7'] },
    call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? SAVED : [] }),
    proxyCountries: async () => new Map(SAVED.map((p) => [p.proxy_id, { country: 'VN', source: 'profiles' }])),
    listProxies: async () => views(),
    pickFreeProxies: async (n, o = {}) => {
      t.picks.push(o);
      const free = views().filter((v) => v.test === Boolean(o.test) && v.usedBy === 0 && !held.has(v.proxyId)
        && !(o.exclude ?? []).includes(v.proxyId) && (!o.tag || v.tags.includes(o.tag)));
      if (free.length < n) throw Object.assign(new Error('còn 1 proxy chưa dùng nhưng chưa đo nước'), { code: 'PROXY_FREE_SHORT', short: n - free.length, noLanguage });
      free.slice(0, n).forEach((v) => held.add(v.proxyId));
      return free.slice(0, n);
    },
    releaseProxies: (ids) => { t.released.push(...ids); ids.forEach((id) => held.delete(id)); },
    listProfiles: async () => [],
    createProfile: async (body) => {
      if (createFails) throw new Error('AdsPower từ chối');
      if (slow) await new Promise((r) => setTimeout(r, 30));
      t.made.push(body);
      used[body.proxyid] = 1;
      return { profile_id: `n${t.made.length}`, profile_no: String(100 + t.made.length), chrome_version: '155' };
    },
    updateProfile: async () => ({}),
    getActive: async () => ({ active: false }),
  };
  const store = {
    find: (e) => t.accounts.find((a) => a.email === String(e).toLowerCase()) ?? null,
    all: () => t.accounts, removed: () => [], byProfile: () => null, settings: { proxyLimit: 1 },
    link: (email, id, proxyId) => Object.assign(t.accounts.find((a) => a.email === email) ?? {}, { profileId: id, proxyId }),
    add: (list) => {
      const added = list.filter((e) => !t.accounts.some((a) => a.email === e)).map((email) => ({ email, profileId: null, proxyId: null }));
      t.accounts.push(...added);
      return { added, existing: [], invalid: [] };
    },
    setStartTabs: () => {},
  };
  t.actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */, listMailboxes: async () => null, /* never the real email system */ ads, state: { gate: {} }, persist: () => {}, store, needsMeasured: false, limitFile: path.join(dir, 'plan-limit.json'), proxyBook,
    monitor: { profiles: [], raw: [], groups: [], openIds: new Set(), profile: () => null, tick: async () => {}, publish: () => {}, emailFor: () => '' },
    jobs: { create: (job) => { t.jobs.push(job); return { id: t.jobs.length }; }, claims: new Map() },
    runGate: async () => ({ ok: true, passed: 26, total: 26, fails: [], reported: [], identity: null, score: null }),
    makeMailboxes: mail ?? (async (n) => { t.boxes += n; return { emails: [] }; }),
  });
  t.run = () => t.jobs.at(-1).run({ job: { id: 1 }, update: (...a) => t.rows.push(a), log: (msg) => t.logs.push(msg), checkCancel: () => {} });
  return t;
}

test('on: each profile takes a different unused proxy from the book, and the picks are given back', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'count', count: 2, prefix: 'Shop' });
  const r = await t.run();
  assert.equal(r.failed, 0);
  assert.deepEqual(t.made.map((b) => b.proxyid), ['1', '2']);
  assert.deepEqual(t.released, ['1', '2']);
});

test('on: the tag chosen in the dialog reaches the pick; too few refuses the whole create before anything', async () => {
  const t = setup();
  await assert.rejects(t.actions.quickCreate({ mode: 'count', count: 2, prefix: 'Shop', proxyTag: 'mobile' }), (e) => e.status === 400 && e.message === 'Thiếu 1 proxy tag "mobile"');
  assert.deepEqual([t.jobs.length, t.picks.length, t.made.length], [0, 0, 0]);
  await t.actions.quickCreate({ mode: 'count', count: 1, prefix: 'Shop', proxyTag: 'mobile' });
  await t.run();
  assert.deepEqual(t.made.map((b) => b.proxyid), ['2']);
  assert.equal(t.picks[0].tag, 'mobile');
});

test('on: a proxy an account already holds (profile in the bin) is never handed out', async () => {
  const t = setup({ accounts: [{ email: 'cu@x.com', profileId: 'gone', proxyId: '1' }] });
  await t.actions.quickCreate({ mode: 'count', count: 1, prefix: 'Shop' });
  await t.run();
  assert.deepEqual(t.made.map((b) => b.proxyid), ['2']);
  assert.ok(t.picks[0].exclude.includes('1'));
});

test('on: a create that fails gives its proxy back', async () => {
  const t = setup({ createFails: true });
  await t.actions.quickCreate({ mode: 'count', count: 1, prefix: 'Shop' });
  await t.run().catch(() => {});
  assert.deepEqual(t.released, ['1']);
});

test('on: no mailbox is made when there are not enough unused proxies', async () => {
  const t = setup();
  await assert.rejects(t.actions.quickCreate({ mode: 'count', count: 3, newEmail: { tag: '' } }), /Thiếu 1 proxy trống\. Chưa tạo/);
  await assert.rejects(t.actions.quickCreate({ mode: 'count', count: 2, newEmail: { tag: '' }, proxyTag: 'mobile' }), /Thiếu 1 proxy tag "mobile"$/);
  assert.equal(t.boxes, 0);
});

test('on: proxies of a country without a language list are named apart from the shortage', async () => {
  const t = setup({ noLanguage: 2, used: { 1: 1, 2: 1, 3: 1 } });
  await t.actions.quickCreate({ mode: 'count', count: 1, prefix: 'Shop' });
  await t.run().catch(() => {});
  assert.ok(t.rows.some((x) => x[1] === 'error' && x[2] === 'Thiếu 1 proxy trống'), 'one sentence in the row');
  assert.ok(t.logs.includes('2 proxy nước chưa hỗ trợ'), t.logs.join(' | '));
  const m = setup({ countries: { 1: 'ZZ' } });
  await assert.rejects(m.actions.quickCreate({ mode: 'count', count: 2, newEmail: { tag: '' } }), /Thiếu 1 proxy, 1 sai nước/);
});

// Owner 2026-12-10 («quá thì sẽ cảnh báo ... nhưng vẫn cho sử dụng. không cấm sử dụng»): a named proxy is never refused for being in use.
test('on: two creates naming the same proxy at once: both get it, the one hold is given back', async () => {
  const t = setup({ slow: true });
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com'], proxies: { 'a@x.com': '1' } });
  await t.actions.quickCreate({ mode: 'email', emails: ['b@x.com'], proxies: { 'b@x.com': '1' } });
  const ctx = { job: { id: 1 }, update: (...a) => t.rows.push(a), log: () => {}, checkCancel: () => {} };
  const out = await Promise.all(t.jobs.map((j) => j.run(ctx)));
  assert.deepEqual(t.made.map((b) => b.proxyid), ['1', '1'], 'both profiles on the proxy');
  assert.deepEqual(out.map((r) => r.failed), [0, 0]);
  assert.deepEqual(t.released, ['1']);
});

test("on: an account's own kept proxy is held too: a second run at once is refused for it, then it is free to hold again", async () => {
  const t = setup({ slow: true, accounts: [{ email: 'a@x.com', profileId: null, proxyId: '2' }] });
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com'] });
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.com'] });
  const ctx = { job: { id: 1 }, update: (...a) => t.rows.push(a), log: () => {}, checkCancel: () => {} };
  const out = await Promise.all(t.jobs.map((j) => j.run(ctx)));
  assert.deepEqual(t.made.map((b) => b.proxyid), ['2']);
  assert.deepEqual(out.map((r) => r.failed).sort(), [0, 1]);
  assert.ok(t.rows.some((r) => r[1] === 'error' && r[2] === 'Proxy p2.example: đang được dùng'));
  assert.deepEqual(t.released, ['2'], 'released in finally');
});

test('off (the live dashboard): the book is never asked, and a tag is refused instead of ignored', async () => {
  const t = setup({ proxyBook: false });
  await assert.rejects(t.actions.quickCreate({ mode: 'count', count: 1, prefix: 'Shop', proxyTag: 'mobile' }), (e) => e.status === 503);
  await t.actions.quickCreate({ mode: 'count', count: 1, prefix: 'Shop' });
  await t.run();
  assert.equal(t.made.length, 1);
  assert.deepEqual([t.picks, t.released], [[], []]);
});
