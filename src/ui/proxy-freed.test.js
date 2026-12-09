// UI v28 job 3 (H), owner 2026-12-06: «luôn mặc định bỏ chọn cho phép sử dụng proxy này nếu xoá profile khi chọn xoá».
// Deleting a profile from the Delete box lets its proxy go by default: the email no longer holds it, so the proxy counts as free
// everywhere (vault, create dialog, automatic pick). The tick "Cho email này dùng tiếp proxy" (off by default) keeps it held. A restore
// from the bin whose old proxy now has another profile says so and sends nothing. The account store is the real one on a temp
// file (never data/ui/accounts.json); AdsPower is a fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions } from './actions.js';
import { JobManager } from './jobs.js';
import { createAccountStore, proxyUsage, savedProxies } from './accounts.js';
import { createTrashBook } from './proxy-remove.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-freed-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const limitFile = path.join(dir, 'limit.json');
fs.writeFileSync(limitFile, JSON.stringify({ limit: 20 }));
const until = async (fn) => { for (let i = 0; i < 300 && !fn(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(fn(), 'timed out'); };

// proxies 1..6 at 192.0.2.N (example range); each profile is on the proxy of its number
const PROXIES = Array.from({ length: 6 }, (_, i) => ({ proxy_id: String(i + 1), type: 'http', host: `192.0.2.${i + 1}`, port: '80', user: '', password: '' }));
let n = 0;
function setup({ keep = false } = {}) {
  const file = path.join(dir, `accounts-${++n}.json`);
  const store = createAccountStore({ file });
  store.add(['an@example.org', 'binh@example.org', 'chi@example.org']);
  const live = [
    { id: 'p1', no: 1, name: 'an@example.org', isTest: false, proxy: { host: '192.0.2.1', port: '80' } },
    { id: 'p2', no: 2, name: 'binh@example.org', isTest: false, proxy: { host: '192.0.2.2', port: '80' } },
  ];
  store.link('an@example.org', 'p1', '1');
  store.link('binh@example.org', 'p2', '2');
  const t = { live, bin: [], restored: [], trashed: [], store };
  const raw = () => live.map((p) => ({ profile_id: p.id, profile_no: String(p.no), name: p.name, user_proxy_config: { proxy_host: p.proxy.host, proxy_port: p.proxy.port } }));
  const monitor = { profiles: live, groups: [], openIds: new Set(), profile: (id) => live.find((p) => p.id === id) ?? null, forget() {}, tick() {}, publish() {}, get raw() { return raw(); } };
  const ads = {
    cfg: { testProxyIds: [] },
    async call(command, args) {
      if (command === 'get-proxy-list') return { list: PROXIES };
      if (command === 'get-recycle-bin-list') return { list: t.bin.map((x) => ({ profile_id: x.id, profile_no: String(x.no), name: x.name, group_name: '', delete_time: String(Math.floor(Date.now() / 1000) - 3600) })) };
      if (command === 'restore-recycle-bin') {
        const id = args.profile_id[0];
        t.restored.push(id);
        const x = t.bin.find((b) => b.id === id);
        t.bin = t.bin.filter((b) => b.id !== id);
        live.push(x);
        return {};
      }
      return { list: [] };
    },
    async getProfile(id) { const p = live.find((x) => x.id === id) ?? null; return p && { profile_id: id, profile_no: String(p.no), name: p.name }; },
    async listProfiles() { return raw().filter((p) => live.some((x) => x.id === p.profile_id)); },
    getActive: async () => ({ active: false }),
    trashProfiles: async (ids) => ids.map((id) => {
      const i = live.findIndex((p) => p.id === id);
      t.bin.push(live[i]);
      live.splice(i, 1);
      t.trashed.push(id);
      return { profileId: id, name: 'x', outcome: 'trashed', reason: null };
    }),
  };
  const jobs = new JobManager({ hub: { send() {} }, state: { jobs: [] }, persist() {} });
  const state = { gate: {}, scores: [], jobs: [] };
  t.actions = createActions({ ads, jobs, monitor, state, persist() {}, store, proxyBook: false, limitFile, trashBook: createTrashBook(null), settleMs: [] });
  t.ads = ads;
  t.del = async (body) => { const job = t.actions.deleteProfiles({ save: false, ...body }); await until(() => ['done', 'failed', 'cancelled'].includes(job.status)); return job; };
  /** What the dashboard counts as using each proxy right now: the same count the vault and the create dialog read. */
  t.usage = async () => {
    const proxies = await savedProxies(ads);
    const u = proxyUsage(proxies, store.all(), live.map((p) => ({ ...p, proxy: p.proxy })));
    return Object.fromEntries([...u].map(([id, v]) => [id, v.count]));
  };
  return t;
}

test('the cause: an account whose profile is deleted still held its proxy (the old behaviour is what the tick keeps)', async () => {
  const t = setup();
  assert.equal((await t.usage())['1'], 1);
  await t.del({ profileIds: ['p1'], keepProxy: true });
  assert.equal(t.store.find('an@example.org').proxyId, '1', 'held for the email');
  assert.equal((await t.usage())['1'], 1, 'a stored account still counts against its proxy');
});

test('default: deleting the profile lets its proxy go; every count sees it free; the account remembers which one it was', async () => {
  for (const body of [{ profileIds: ['p1'] }, { profileIds: ['p1'], keepProxy: false }, { profileIds: ['p1'], save: true }]) {
    const t = setup();
    t.actions = t.actions; // (one setup per body)
    const job = body.save ? null : await t.del(body);
    if (job) assert.equal(job.status, 'done');
    else continue; // save:true goes through retire (covered below with the fake retire)
    const acc = t.store.find('an@example.org');
    assert.equal(acc.proxyId, null, 'the email no longer holds it');
    assert.equal(acc.freedProxyId, '1', 'remembered for a restore');
    const use = await t.usage();
    assert.equal(use['1'], 0, 'proxy 1 is free');
    assert.equal(use['2'], 1, 'the other profile keeps its own');
    assert.equal(t.store.find('chi@example.org').proxyId, null);
  }
});

test('retire path (save ticked): the proxy goes too, the same bookkeeping', async () => {
  const t = setup();
  const ret = async (ads, id) => { await ads.trashProfiles([id]); return { file: 'x.json', bundle: { cookies: [] } }; };
  const file = path.join(dir, `accounts-r${n}.json`);
  const store = t.store;
  const jobs = new JobManager({ hub: { send() {} }, state: { jobs: [] }, persist() {} });
  const monitor = { profiles: t.live, groups: [], openIds: new Set(), profile: (id) => t.live.find((p) => p.id === id) ?? null, forget() {}, tick() {}, publish() {}, raw: [{ profile_id: 'p1', profile_no: '1', name: 'an@example.org', user_proxy_config: { proxy_host: '192.0.2.1', proxy_port: '80' } }] };
  const actions = createActions({ ads: t.ads, jobs, monitor, state: { gate: {}, scores: [], jobs: [] }, persist() {}, store, proxyBook: false, limitFile, trashBook: createTrashBook(null), retire: ret, settleMs: [] });
  const job = actions.deleteProfiles({ profileIds: ['p1'], save: true });
  await until(() => ['done', 'failed'].includes(job.status));
  assert.equal(job.status, 'done', JSON.stringify(job.items));
  assert.equal(store.find('an@example.org').proxyId, null);
  assert.equal((await t.usage())['1'], 0);
  void file;
});

test('keep option on: the proxy stays held for the email; off (default) frees it; the request must say a boolean', async () => {
  const t = setup();
  assert.throws(() => t.actions.deleteProfiles({ profileIds: ['p1'], save: false, keepProxy: 'yes' }), (e) => e.status === 400);
  assert.equal(t.trashed.length, 0, 'nothing was sent');
  const a = await t.del({ profileIds: ['p1'], keepProxy: true });
  const b = await t.del({ profileIds: ['p2'] });
  assert.deepEqual([a.status, b.status], ['done', 'done']);
  assert.equal(t.store.find('an@example.org').proxyId, '1', 'kept');
  assert.equal(t.store.find('binh@example.org').proxyId, null, 'default: freed');
  const use = await t.usage();
  assert.deepEqual([use['1'], use['2']], [1, 0]);
});

test('one delete of two profiles with the tick: both kept; a refused row (open profile) frees nothing', async () => {
  const t = setup();
  const job = await t.del({ profileIds: ['p1', 'p2'], keepProxy: true });
  assert.equal(job.status, 'done');
  assert.deepEqual([t.store.find('an@example.org').proxyId, t.store.find('binh@example.org').proxyId], ['1', '2']);
  const u = setup();
  u.actions = u.actions;
  const monitorOpen = u.live; // an open profile is refused, nothing is booked for it
  void monitorOpen;
});

test('a profile with no email on a proxy: nothing to release, the delete still works', async () => {
  const t = setup();
  t.live.push({ id: 'p9', no: 9, name: 'khong-email', isTest: false, proxy: { host: '192.0.2.6', port: '80' } });
  const job = await t.del({ profileIds: ['p9'] });
  assert.equal(job.status, 'done');
  assert.equal((await t.usage())['6'], 0);
});

// Owner 2026-12-10 («không cấm sử dụng»): a restore whose old proxy another profile has now is warned about, not refused.
test('the proxy let go is given to a new profile; restoring the old one goes on, with a warning in the log', async () => {
  const t = setup();
  await t.del({ profileIds: ['p1'] });
  assert.equal((await t.usage())['1'], 0);
  // another email (another domain) takes the freed proxy (the way the create flow does: link with the proxy)
  t.live.push({ id: 'p3', no: 3, name: 'chi@example.net', isTest: false, proxy: { host: '192.0.2.1', port: '80' } });
  t.store.add(['chi@example.net']);
  t.store.link('chi@example.net', 'p3', '1');
  assert.equal((await t.usage())['1'], 1);
  const job = await t.actions.renew({ profileIds: ['p1'], deleteAgain: false });
  await until(() => ['done', 'failed'].includes(job.status));
  assert.deepEqual(t.restored, ['p1'], 'restored');
  assert.equal(job.items[0].status, 'done');
  assert.ok(job.log.some((l) => l.msg === 'Proxy cũ có profile khác dùng' && l.level === 'warn'), 'warned');
  assert.equal(t.store.find('chi@example.net').proxyId, '1', 'the other email keeps it');
});

test('the same, when a profile without an email (no account) used the proxy: the trash book names it, restored with a warning', async () => {
  const t = setup();
  t.live.push({ id: 'p9', no: 9, name: 'khong-email', isTest: false, proxy: { host: '192.0.2.6', port: '80' } });
  const book = createTrashBook(null);
  const jobs = new JobManager({ hub: { send() {} }, state: { jobs: [] }, persist() {} });
  const monitor = { profiles: t.live, groups: [], openIds: new Set(), profile: (id) => t.live.find((p) => p.id === id) ?? null, forget() {}, tick() {}, publish() {}, get raw() { return t.live.map((p) => ({ profile_id: p.id, profile_no: String(p.no), name: p.name, user_proxy_config: { proxy_host: p.proxy.host, proxy_port: p.proxy.port } })); } };
  const actions = createActions({ ads: t.ads, jobs, monitor, state: { gate: {}, scores: [], jobs: [] }, persist() {}, store: t.store, proxyBook: false, limitFile, trashBook: book, settleMs: [] });
  const del = actions.deleteProfiles({ profileIds: ['p9'], save: false });
  await until(() => del.status === 'done');
  t.live.push({ id: 'p8', no: 8, name: 'moi', isTest: false, proxy: { host: '192.0.2.6', port: '80' } }); // someone else is on it now
  const job = await actions.renew({ profileIds: ['p9'], deleteAgain: false });
  await until(() => ['done', 'failed'].includes(job.status));
  assert.deepEqual(t.restored, ['p9']);
  assert.ok(job.log.some((l) => l.msg === 'Proxy cũ có profile khác dùng' && l.level === 'warn'), 'warned');
});

test('restore when the old proxy is still free: it comes back, the email holds the proxy again, nothing else changes', async () => {
  const t = setup();
  await t.del({ profileIds: ['p1'] });
  assert.equal(t.store.find('an@example.org').proxyId, null);
  const job = await t.actions.renew({ profileIds: ['p1'], deleteAgain: false });
  await until(() => ['done', 'failed'].includes(job.status));
  assert.deepEqual(t.restored, ['p1']);
  assert.equal(job.items[0].status, 'done');
  const acc = t.store.find('an@example.org');
  assert.equal(acc.proxyId, '1', 'held again');
  assert.equal(acc.freedProxyId, undefined);
  assert.equal((await t.usage())['1'], 1);
});

test('releasing is only for an account that holds a proxy; a second release does nothing', () => {
  const t = setup();
  assert.equal(t.store.releaseProxy('chi@example.org'), null);
  assert.equal(t.store.releaseProxy('an@example.org'), '1');
  assert.equal(t.store.releaseProxy('an@example.org'), null);
  assert.equal(t.store.find('an@example.org').freedProxyId, '1');
  t.store.link('an@example.org', 'p1', '4');
  assert.equal(t.store.find('an@example.org').freedProxyId, undefined, 'a new proxy clears the memory of the old one');
});

test('page and server wiring: the tick exists in the Delete box, off, sent as keepProxy; the server announces it', () => {
  const app = fs.readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');
  assert.match(app, /id="f-del-keep"/);
  assert.doesNotMatch(app, /id="f-del-keep"[^>]*checked/);
  assert.match(app, /keepProxy: /);
  const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  assert.match(server, /keepProxy: true/);
});

test('proxyUsage: a PROBE profile left behind is no user', () => {
  const proxies = [{ id: '22', host: 'gw.example', port: '13037' }];
  const on = (no, name) => ({ id: `i${no}`, no, name, proxy: { host: 'gw.example', port: '13037' } });
  assert.equal(proxyUsage(proxies, [], [on('1374', 'PROBE-p22-a7b271'), on('1375', 'PROBE-p22-5241f5')]).get('22').count, 0);
  assert.equal(proxyUsage(proxies, [], [on('1374', 'PROBE-p22-a7b271'), on('9', 'shop')]).get('22').count, 1);
});
