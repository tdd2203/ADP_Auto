// The server's memory of connection tests: what did not connect is left out for a while, a wrong login is told apart,
// a proxy is not tried twice within seconds, and the book's list says which are down.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProxyHealth, reachKind, RETEST_AFTER_MS } from './proxy-health.js';
import { createProxyBookUi } from './proxy-book-ui.js';

test('a wrong login is told apart from a proxy that cannot be reached', () => {
  assert.deepEqual([{ ok: true }, { ok: false, why: 'sai đăng nhập proxy' }, { ok: false, why: 'proxy đòi đăng nhập' }, { ok: false, why: 'quá 8 giây' }, { ok: null }].map(reachKind), ['ok', 'auth', 'auth', 'lost', 'unknown']);
});

test('down for a while, tried at most once in a few seconds, shared when asked together, forgotten for an edited proxy', async () => {
  let t = 1000;
  let tries = 0;
  const h = createProxyHealth({ now: () => t, gapMs: 10, lostMs: 100, reach: async () => { tries++; return { ok: false, why: 'x' }; } });
  const p = { id: '1', host: 'A.example', port: '80' };
  await Promise.all([h.reach(p), h.reach(p)]);
  await h.reach(p);
  assert.equal(tries, 1);
  assert.equal(h.down({ proxyId: '1', host: 'a.example', port: 80 }), 'lost', 'a view of the book is the same proxy');
  assert.equal(h.down({ ...p, port: '81' }), null);
  t += 11;
  await h.reach(p);
  assert.equal(tries, 2);
  t += 100;
  assert.equal(h.down(p), null);
});

test('the book list says which proxy is down, and nothing else about it', async () => {
  const health = createProxyHealth({ reach: async () => ({ ok: false, why: 'sai đăng nhập proxy' }) });
  await health.reach({ id: '2', host: '192.0.2.2', port: '80' });
  const ads = { listProxies: async () => [{ proxyId: '1', host: '192.0.2.1', port: '80', usedBy: 0 }, { proxyId: '2', host: '192.0.2.2', port: '80', usedBy: 0 }], proxyTags: async () => [] };
  const ui = createProxyBookUi({ ads, jobs: {}, monitor: {}, on: true, health });
  assert.deepEqual((await ui.list()).proxies.map((p) => p.reach), [undefined, 'auth']);
});

test('a test that throws is remembered too: no new one within the gap, never counted as down', async () => {
  let t = 1000;
  let tries = 0;
  const h = createProxyHealth({ now: () => t, gapMs: 10, endpointGapMs: 0, reach: async () => { tries++; throw new Error('boom'); } });
  const p = { id: '1', host: '192.0.2.1', port: '80' };
  await assert.rejects(h.reach(p), /boom/);
  await assert.rejects(h.reach(p), /boom/);
  assert.equal(tries, 1);
  assert.equal(h.down(p), null);
  t += 11;
  await assert.rejects(h.reach(p), /boom/);
  assert.equal(tries, 2);
});

test('spacing goes by what is tested, not by the saved id; logins of one host:port start apart', async () => {
  let t = 1000;
  const starts = [];
  const h = createProxyHealth({ now: () => t, gapMs: 10_000, endpointGapMs: 1000, wait: async (ms) => { t += ms; }, reach: async (p) => { starts.push([p.id, t]); return { ok: false, why: 'x' }; } });
  const p = { id: '1', type: 'http', host: '192.0.2.1', port: '80', login: { user: 'u', password: 'p' } };
  await h.reach(p);
  await h.reach({ ...p, id: '2' }); // the same proxy saved twice
  assert.deepEqual(starts, [['1', 1000]]);
  assert.equal(h.down({ proxyId: '2', host: '192.0.2.1', port: '80' }), 'lost', 'the shared answer counts for it too');
  await h.reach({ ...p, id: '3', login: { user: 'other', password: 'p' } });
  await h.reach({ ...p, id: '4', login: { user: 'u', password: 'changed' } });
  await h.reach({ ...p, id: '5', host: '192.0.2.2' });
  assert.deepEqual(starts.slice(1), [['3', 2000], ['4', 3000], ['5', 3000]]);
});

test('the memory has a size limit and forgets the old', async () => {
  let t = 1000;
  const h = createProxyHealth({ now: () => t, gapMs: 10, endpointGapMs: 1, max: 5, lostMs: 100, okMs: 100, wait: async () => {}, reach: async () => ({ ok: false, why: 'x' }) });
  const p = (i) => ({ id: String(i), host: `h${i}.example`, port: '80' });
  for (let i = 0; i < 20; i++) await h.reach(p(i));
  assert.equal(h.size, 5);
  assert.equal(h.down(p(0)), null, 'the oldest is gone');
  assert.equal(h.down(p(19)), 'lost');
  t += 1000;
  await h.reach(p(50));
  assert.equal(h.size, 1);
});

test('an old failure is not believed by a plan or a pre-check (RETEST_AFTER_MS), a young one is; both still show as down', () => {
  let clock = 1_000_000_000_000;
  const h = createProxyHealth({ now: () => clock });
  const px = (id) => ({ id: String(id), host: `h${id}.example`, port: '80' });
  h.load([{ ...px(1), kind: 'lost', at: clock - RETEST_AFTER_MS - 1000 }, { ...px(2), kind: 'lost', at: clock - 10_000 }, { ...px(3), kind: 'ok', at: clock - 5000 }]);
  const all = [px(1), px(2), px(3)];
  assert.deepEqual(h.downIds(all), ['1', '2'], 'both failures are still remembered (the list shows them)');
  assert.deepEqual(h.oldDownIds(all), ['1']);
  assert.deepEqual(h.recentDownIds(all), ['2'], 'only the young one keeps a proxy out of a plan');
  clock += RETEST_AFTER_MS;
  assert.deepEqual(h.recentDownIds(all), [], 'later the young one is old too');
  assert.ok(RETEST_AFTER_MS >= 60_000 && RETEST_AFTER_MS <= 600_000, 'a few minutes');
});
