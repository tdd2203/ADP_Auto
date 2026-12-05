// The copy of the proxy list that is served at once (swr-cache.js, proxy-book-ui.js): a hit does not call AdsPower, one
// rebuild at a time, every write makes the copy stale, a rebuild that began before a write is not "fresh", and the copy is
// the public shape (no password). The page's side is measured by scripts/ui-proxy-first-paint.browser.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSwr } from './swr-cache.js';
import { createProxyBookUi } from './proxy-book-ui.js';
import { JobManager } from './jobs.js';

const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };

test('the first answer is built, the next ones come from the copy without building', async () => {
  let n = 0;
  const swr = createSwr(async () => ++n, { staleMs: 1000, now: () => 0 });
  assert.deepEqual(await swr.serve(), { value: 1, stale: false, age: 0 });
  assert.deepEqual(await swr.serve(), { value: 1, stale: false, age: 0 });
  assert.equal(swr.builds, 1);
});

test('an old copy is served at once with `stale`, and exactly one rebuild starts', async () => {
  let t = 0; let n = 0; const g = gate();
  const swr = createSwr(async () => { n += 1; if (n > 1) await g.p; return n; }, { staleMs: 1000, now: () => t });
  await swr.serve();
  t = 5000;
  const a = await swr.serve(); const b = await swr.serve(); const c = await swr.serve();
  assert.deepEqual([a.value, a.stale, b.value, c.stale], [1, true, 1, true], 'the old copy, flagged');
  assert.equal(swr.builds, 2, 'one rebuild for three asks');
  assert.equal(swr.running, true);
  g.open();
  await swr.fresh();
  assert.equal(swr.running, false);
  assert.deepEqual(await swr.serve(), { value: 2, stale: false, age: 0 }, 'the next ask has the new copy');
});

test('invalidate: the copy is stale; a build that began before it is waited for, then a new one runs', async () => {
  let n = 0; const g = gate();
  const swr = createSwr(async () => { n += 1; if (n === 1) await g.p; return n; });
  const first = swr.fresh(); // build 1 is running (it read before the write below)
  swr.invalidate();
  g.open();
  assert.equal(await first, 2, 'not the build that began before the write');
  assert.equal(swr.builds, 2);
  swr.invalidate();
  const s = await swr.serve();
  assert.deepEqual([s.value, s.stale], [2, true]);
});

test('a failed rebuild keeps the old copy; warm never throws', async () => {
  let n = 0;
  const swr = createSwr(async () => { n += 1; if (n === 2) throw new Error('AdsPower down'); return n; }, { staleMs: 0, now: () => (n ? 10 : 0) });
  await swr.serve();
  const s = await swr.serve(); // starts build 2, which fails in the background
  assert.equal(s.value, 1);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await swr.serve()).value, 1, 'the old copy still stands');
  const dead = createSwr(async () => { throw new Error('no'); });
  assert.equal(await dead.warm(), false);
});

function stand() {
  const calls = [];
  const book = [{ proxyId: '1', name: 'VN-01', type: 'http', host: '203.0.113.10', port: '8080', user: 'u1', password: 'FAKE-pw-1', country: 'VN', tags: [], usedBy: 0, test: false }];
  const ads = {
    calls,
    async listProxies() { calls.push('list'); return book.map((p) => ({ ...p })); },
    async proxyTags() { calls.push('tags'); return []; },
    async addProxies(list) { return list.map((x) => ({ line: x.line, proxyId: '9', type: 'http', host: x.proxy?.host, port: x.proxy?.port, existed: false })); },
    async renameProxy(id, name) { return { proxyId: id, name }; },
    async setProxyTags(id, tags) { return { proxyId: id, tags }; },
    async createGroup() { return { group_id: '7', created: true }; },
  };
  const hub = { send() {} };
  const jobs = new JobManager({ hub, state: { jobs: [] }, persist() {} });
  const monitor = { profile: () => null, tick: async () => {} };
  const parse = (text) => text.split('\n').filter(Boolean).map((l, i) => { const [host, port, user, pass] = l.split(':'); return { line: i + 1, proxy: { type: null, host, port, user, pass } }; });
  const ui = createProxyBookUi({ ads, jobs, monitor, on: true, parse });
  return { ads, ui, jobs };
}
const route = async (ui, method, path, body) => {
  let out = null;
  const req = { method };
  const res = {};
  await ui.handle(req, res, new URL(`http://x${path}`), { readJson: async () => body, sendJson: (_r, status, data) => { out = { status, data }; } });
  return out;
};

test('GET /api/proxy-book: the second open is served from the copy, with no password in it', async () => {
  const { ads, ui } = stand();
  const a = await route(ui, 'GET', '/api/proxy-book');
  const before = ads.calls.length;
  const b = await route(ui, 'GET', '/api/proxy-book');
  assert.equal(ads.calls.length, before, 'no AdsPower call for the second answer');
  assert.deepEqual(b.data, a.data);
  assert.equal(b.data.stale, undefined);
  assert.ok(!JSON.stringify(b.data).includes('FAKE-pw-1'));
  assert.equal(b.data.proxies[0].user, 'u1');
});

test('every write route makes the copy stale; the next open serves it flagged and renews it once', async () => {
  const writes = [['add', { text: '203.0.113.50:80:u:p' }], ['rename', { proxyId: '1', name: 'x' }], ['tags', { proxyId: '1', tags: ['a'] }], ['group', { name: 'G' }]];
  for (const [name, body] of writes) {
    const { ads, ui } = stand();
    await route(ui, 'GET', '/api/proxy-book');
    const built = ui.builds;
    await route(ui, 'POST', `/api/proxy-book/${name}`, body).catch(() => {});
    const next = await route(ui, 'GET', '/api/proxy-book');
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(ui.builds > built, `${name}: the list was built again`);
    const lists = ads.calls.filter((c) => c === 'list').length;
    assert.ok(lists >= 2, `${name}: AdsPower was asked again`);
    assert.ok(next.data.on === true, name);
  }
});

test('a job that ends, or a profile created, invalidates through invalidate()', async () => {
  const { ads, ui } = stand();
  await ui.cachedList();
  ui.invalidate();
  const s = await ui.cachedList();
  assert.equal(s.stale, true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal((await ui.cachedList()).stale, undefined, 'renewed');
  assert.equal(ads.calls.filter((c) => c === 'list').length, 2);
});

test('while a rebuild runs, three opens cause no second build', async () => {
  const { ads, ui } = stand();
  await ui.cachedList();
  const g = gate();
  const real = ads.listProxies;
  ads.listProxies = async function (...a) { await g.p; return real.apply(this, a); };
  ui.invalidate();
  await Promise.all([ui.cachedList(), ui.cachedList(), ui.cachedList()]);
  const builds = ui.builds;
  assert.equal(builds, 2, 'the first build and one rebuild');
  g.open();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ui.builds, 2);
});
