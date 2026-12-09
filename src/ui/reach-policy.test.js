// Connection tests are kept and reused, not renewed by themselves (owner 2026-12-05, «proxy không nhất thiết phải chạy test
// liên tục»): a connecting proxy is valid 12 h, one that did not 1 h; the reach route answers from the kept result unless
// `force` or nothing is kept; the actions (create, assign, change proxy) still test right before they use a proxy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower, ProxyHolds } from '../browser/adspower/index.js';
import { createProxyHealth, OK_VALID_MS, DOWN_VALID_MS, ACTION_REUSE_MS, FORCE_MAX } from './proxy-health.js';
import { createProxyBookUi } from './proxy-book-ui.js';
import { openLocalDb } from './local-db.js';
import { REUSE_OK_MS } from './actions.js';

const px = (i) => ({ id: String(i), host: `192.0.2.${i}`, port: '8000', type: 'http' });
const H = 3_600_000;

test('windows: ok 12 h, did not connect 1 h; after it the result is kept, marked old, and not renewed by itself', async () => {
  assert.equal(OK_VALID_MS, 12 * H);
  assert.equal(DOWN_VALID_MS, H);
  assert.equal(ACTION_REUSE_MS, 10_000);
  let t = 1_000_000;
  let calls = 0;
  const h = createProxyHealth({ now: () => t, wait: async () => {}, reach: async (p) => { calls += 1; return p.id === '2' ? { ok: false, why: 'bị từ chối kết nối' } : p.id === '3' ? { ok: false, why: 'sai đăng nhập proxy' } : { ok: true, ms: 5 }; } });
  for (const i of [1, 2, 3]) await h.reach(px(i));
  assert.deepEqual([1, 2, 3].map((i) => h.stored(px(i)).kind), ['ok', 'lost', 'auth']);
  t += 11 * H;
  assert.equal(h.stored(px(1)).valid, true, 'ok: still valid after 11 h');
  assert.equal(h.stored(px(2)).valid, false, 'lost: not after 1 h');
  assert.equal(h.stored(px(2)).kind, 'lost', 'but still kept');
  assert.equal(h.down(px(2)), null, 'an old failure no longer keeps the proxy out of the automatic pick');
  t += 2 * H;
  assert.equal(h.stored(px(1)).valid, false);
  assert.equal(h.stored(px(1)).kind, 'ok');
  assert.equal(calls, 3, 'nothing was tested again by itself');
  assert.equal(h.stored(px(9)), null, 'never tried: nothing kept');
});

test('what is kept comes back after a restart (load) and is stored by the database', async () => {
  const db = openLocalDb({ file: ':memory:' });
  let t = 5000;
  const h = createProxyHealth({ now: () => t, wait: async () => {}, reach: async () => ({ ok: true, ms: 1 }), onResult: (p, kind, at) => db.setHealth(p.id, p.host, p.port, kind, at) });
  await h.reach(px(1));
  assert.deepEqual(db.readHealth(), [{ id: '1', host: '192.0.2.1', port: '8000', kind: 'ok', at: 5000 }]);
  const again = createProxyHealth({ now: () => t + H, wait: async () => {}, reach: async () => { throw new Error('must not test'); } });
  again.load(db.readHealth());
  assert.deepEqual(again.stored(px(1)), { kind: 'ok', at: 5000, valid: true });
  db.syncProxies([{ proxyId: '7', host: 'x', port: '1' }]);
  assert.deepEqual(db.readHealth(), [], 'a proxy that is gone takes its test with it');
});

function book(n = 4) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reach-'));
  const rows = Array.from({ length: n }, (_, i) => i + 1).map((i) => ({ proxy_id: String(i), type: 'http', host: `192.0.2.${i}`, port: '8000', user: `u${i}`, password: 'FAKE-pw', remark: '', profile_count: '0', proxy_tags: [] }));
  class FakeAds extends AdsPower {
    constructor() { super({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', port: 53999, minGapMs: 0, slowGapMs: 0, testProxyIds: [], kernelBuild: () => '155.0.8059.40', proxyCountryFile: path.join(tmp, 'c.json'), proxyMetaFile: path.join(tmp, 'm.json'), kernelSettingsFile: path.join(tmp, 's.json'), kernelLedgerFile: path.join(tmp, 'l.jsonl'), newProfileSettingsFile: path.join(tmp, 'n.json'), proxyHolds: new ProxyHolds() }); }
    async call(command) { return command === 'get-proxy-list' ? { list: structuredClone(rows) } : { list: [] }; }
  }
  const tests = [];
  let now = 1_000_000;
  const health = createProxyHealth({ now: () => now, wait: async () => {}, gapMs: 0, reach: async (p) => { tests.push(p.id); return { ok: true, ms: 1 }; } });
  const ui = createProxyBookUi({ ads: new FakeAds(), jobs: { summary: (j) => j, list: () => [], create: () => ({}) }, monitor: { openIds: new Set(), profiles: [], raw: [], groups: [], profile: () => null, async tick() {} },
    store: { all: () => [], removed: () => [], byProfile: () => null, find: () => null, setProxy() {} }, on: true, rereadMs: [], health });
  return { ui, tests, health, advance: (ms) => { now += ms; } };
}

test('reach route: a kept result answers; nothing kept is tested once; force tests again; storedOnly never tests', async () => {
  const { ui, tests, advance } = book();
  const first = await ui.reach({ proxyIds: ['1', '2'] });
  assert.deepEqual(tests, ['1', '2'], 'missing: tested');
  assert.deepEqual(first.results, { 1: 'ok', 2: 'ok' });
  assert.deepEqual(first.old, []);
  for (let i = 0; i < 5; i++) await ui.reach({ proxyIds: ['1', '2'] }); // "opening Settings 5 times"
  assert.deepEqual(tests, ['1', '2'], 'five more asks: zero tests');
  const mixed = await ui.reach({ proxyIds: ['1', '3'] });
  assert.deepEqual(tests, ['1', '2', '3'], 'only the one with nothing kept');
  assert.deepEqual(Object.keys(mixed.checked).sort(), ['1', '3']);
  const peek = await ui.reach({ proxyIds: ['4'], storedOnly: true });
  assert.deepEqual(peek.results, {});
  assert.deepEqual(tests, ['1', '2', '3'], 'storedOnly: nothing tested');
  const forced = await ui.reach({ proxyIds: ['1', '2', '3'], force: true });
  assert.deepEqual(tests.slice(3).sort(), ['1', '2', '3'], 'force: tested again');
  assert.deepEqual(forced.old, []);
  advance(13 * H);
  const old = await ui.reach({ proxyIds: ['1'] });
  assert.deepEqual(old.old, ['1'], 'past 12 h: said to be old');
  assert.equal(tests.length, 6, 'and not tested by itself');
  assert.equal(old.results[1], 'ok');
  await assert.rejects(ui.reach({ proxyIds: Array.from({ length: FORCE_MAX + 1 }, (_, i) => String(i + 1)), force: true }), (e) => e.status === 400);
});

test('the list carries the kept test, so opening Cài đặt needs no request for it', async () => {
  const { ui, advance } = book();
  await ui.reach({ proxyIds: ['1'] });
  const list = await ui.list();
  const one = list.proxies.find((p) => p.proxyId === '1');
  assert.equal(one.health, 'ok');
  assert.ok(one.checkedAt > 0);
  assert.equal(one.healthOld, undefined);
  assert.equal(list.proxies.find((p) => p.proxyId === '2').health, undefined, 'never tried: nothing');
  advance(13 * H);
  assert.equal((await ui.freshList()).proxies.find((p) => p.proxyId === '1').healthOld, true);
});

test('action time is unchanged: health.reach(proxy) without force still tests, and reuses only a result younger than ACTION_REUSE_MS', async () => {
  let t = 1000;
  let calls = 0;
  const h = createProxyHealth({ now: () => t, wait: async () => {}, reach: async () => { calls += 1; return { ok: true, ms: 1 }; } });
  await h.reach(px(1));
  await h.reach(px(1));
  assert.equal(calls, 1, 'within the short window: reused');
  t += ACTION_REUSE_MS + 1;
  await h.reach(px(1));
  assert.equal(calls, 2, 'a valid 12 h result does NOT stand in for the test before a use');
  await h.reach(px(1), { force: true });
  assert.equal(calls, 3, 'force skips even the short window');
  const src = fs.readFileSync(new URL('./actions.js', import.meta.url), 'utf8');
  assert.match(src, /await health\.reach\(proxy, \{ okWithinMs: REUSE_OK_MS \}\)/);
  assert.ok(!/health\.stored|storedOnly/.test(src), 'actions never read the kept results');
});

test('owner 2026-12-07: the create reuses a "connects" of the same proxy younger than REUSE_OK_MS (the test of a paste); a failure, an older one, or another login is tested again', async () => {
  let t = 1000;
  let calls = 0;
  let ok = true;
  const h = createProxyHealth({ gapMs: 0, now: () => t, wait: async () => {}, reach: async () => { calls += 1; return ok ? { ok: true, ms: 5 } : { ok: false, why: 'không kết nối' }; } });
  await h.reach(px(1)); // the paste's test
  t += REUSE_OK_MS - 1;
  assert.deepEqual(await h.reach(px(1), { okWithinMs: REUSE_OK_MS }), { ok: true, ms: 5 });
  assert.equal(calls, 1, 'reused: not tested again');
  await h.reach(px(1));
  assert.equal(calls, 2, 'without the option nothing changes');
  t += REUSE_OK_MS;
  await h.reach(px(1), { okWithinMs: REUSE_OK_MS });
  assert.equal(calls, 3, 'older than the window: tested again');
  ok = false;
  await h.reach(px(2));
  ok = true;
  await h.reach(px(2), { okWithinMs: REUSE_OK_MS });
  assert.equal(calls, 5, 'a failure is never reused as a pass');
  await h.reach({ ...px(1), login: { user: 'khac', password: 'x' } }, { okWithinMs: REUSE_OK_MS });
  assert.equal(calls, 6, 'another login is another test');
});

test('a forced run with no ids is capped like one with ids: it never tests the whole book in one press', async () => {
  const big = book(FORCE_MAX + 1);
  await assert.rejects(big.ui.reach({ force: true }), (e) => e.status === 400 && /Tối đa/.test(e.message));
  assert.deepEqual(big.tests, [], 'nothing was tested');
  const small = book(4);
  const all = await small.ui.reach({ force: true });
  assert.equal(Object.keys(all.results).length, 4, 'a small book is still tested whole');
  const plain = await big.ui.reach({});
  assert.equal(Object.keys(plain.results).length, FORCE_MAX + 1, 'not forced: the kept-or-tested rule as before');
});
