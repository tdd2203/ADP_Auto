// Cài đặt › Cấu hình profile opens without waiting for AdsPower (owner 2026-12-05, «load rất lâu»): the countries of the
// proxies are a copy served at once (swr-cache.js), renewed in the background one build at a time, made old by every write
// that can change them, and read at start even when AdsPower is closed then. The page's side is measured by
// scripts/ui-settings-speed.browser.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower } from '../browser/adspower/index.js';
import { createNewProfileConfig } from './new-profile-config.js';
import { createProxyBookUi } from './proxy-book-ui.js';
import { createSwr } from './swr-cache.js';
import { JobManager } from './jobs.js';

const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function setup({ read, retryMs = 0, warmRetryMs = [10] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-speed-'));
  dirs.push(dir);
  const ads = new AdsPower({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', minGapMs: 0, slowGapMs: 0, hostChip: 'Apple M4 Max',
    kernelSettingsFile: path.join(dir, 'k.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), proxyCountryFile: path.join(dir, 'pc.json'),
    newProfileSettingsFile: path.join(dir, 'new-profile-settings.json') });
  const counter = { reads: 0 };
  ads.proxyCountries = async () => {
    counter.reads += 1;
    return read ? read(counter.reads) : new Map([['1', { country: 'VN', source: 'profiles', measuredAt: null }]]);
  };
  ads.call = async () => { throw new Error('no AdsPower call expected'); };
  const cfg = createNewProfileConfig({ ads, rawProfiles: () => [], os: 'mac', retryMs, warmRetryMs });
  return { ads, cfg, counter };
}

test('cold start: get() answers at once with the settings and no countries, while AdsPower is still reading', async () => {
  const g = gate();
  const t = setup({ read: async () => { await g.p; return new Map([['1', { country: 'VN', source: 'profiles', measuredAt: null }]]); } });
  const v = t.cfg.get(); // returned while the read is still gated: it did not wait
  await tick(1);
  assert.equal(v.countries, null);
  assert.equal(v.countriesLoading, true);
  assert.ok(v.catalog.some((i) => i.editable), 'the settings are there');
  assert.equal(t.counter.reads, 1, 'one read started in the background');
  t.cfg.get(); t.cfg.get();
  assert.equal(t.counter.reads, 1, 'asking again does not start a second read');
  g.open();
  await tick();
  const w = t.cfg.get();
  assert.deepEqual(w.countries, [{ code: 'VN', proxies: 1 }]);
  assert.equal(w.countriesLoading, false);
  assert.equal(w.country, 'VN');
});

test('cache hit: the next views do not read AdsPower at all', async () => {
  const t = setup();
  await t.cfg.proxies();
  for (let i = 0; i < 5; i++) assert.equal(t.cfg.get().countriesStale, false);
  assert.equal(t.counter.reads, 1);
  assert.equal((await t.cfg.proxies()).stale, false);
  assert.equal(t.counter.reads, 1, '/api/proxy-countries is the same copy');
});

test('forget(): the old copy is served at once, flagged, and exactly ONE refresh runs however many ask', async () => {
  const g = gate();
  const t = setup({ read: async (n) => { if (n > 1) await g.p; return new Map([['1', { country: n > 1 ? 'US' : 'VN', source: 'profiles', measuredAt: null }]]); } });
  await t.cfg.proxies();
  t.cfg.forget();
  const views = [t.cfg.get(), t.cfg.get(), t.cfg.get()];
  assert.ok(views.every((v) => v.countriesStale && v.countries[0].code === 'VN'), 'the old list, flagged');
  await tick(1);
  assert.equal(t.counter.reads, 2, 'one refresh for three asks');
  g.open();
  await tick();
  const w = t.cfg.get();
  assert.equal(w.countriesStale, false);
  assert.equal(w.countries[0].code, 'US');
  assert.equal(t.counter.reads, 2);
});

test('/api/proxy-countries: ?fresh waits for a read made after now, the plain ask does not wait', async () => {
  const g = gate();
  const t = setup({ read: async (n) => { if (n > 1) await g.p; return new Map([['1', { country: 'VN', source: 'profiles', measuredAt: null }]]); } });
  await t.cfg.proxies();
  t.cfg.forget();
  const t0 = Date.now();
  const plain = await t.cfg.proxies();
  assert.ok(plain.stale && Date.now() - t0 < 50);
  const fresh = t.cfg.proxies({ fresh: true });
  let done = false;
  fresh.then(() => { done = true; });
  await tick();
  assert.equal(done, false, 'waits for the new read');
  g.open();
  assert.equal((await fresh).stale, false);
});

// Every route of the proxy book that writes makes the countries old; a read-only route does not.
test('proxy book: each write route forgets the countries, the read-only routes do not', async () => {
  const WRITES = [['add', { text: '203.0.113.50:80:u:p' }], ['rename', { proxyId: '1', name: 'x' }], ['tags', { proxyId: '1', tags: ['a'] }], ['group', { name: 'G' }], ['note', { proxyId: '1', note: 'n' }], ['tags-many', { proxyIds: ['1'], add: ['a'] }], ['delete', { proxyIds: ['1'] }], ['change', { profileId: 'p', proxyId: '1' }], ['change-many', { profileIds: ['p'] }]];
  const READS = [['preview', { text: '203.0.113.50:80' }], ['detect', {}], ['reach', {}], ['lines', { proxyIds: ['1'] }], ['accounts', { proxyIds: ['1'] }]];
  for (const [list, expect] of [[WRITES, true], [READS, false]]) {
    for (const [name, body] of list) {
      let forgot = 0;
      const ads = { async listProxies() { return []; }, async proxyTags() { return []; }, async addProxies(l) { return l.map((x) => ({ line: x.line, proxyId: '9', type: 'http', host: 'h', port: '1', existed: false })); }, async renameProxy() { return {}; }, async setProxyTags() { return {}; }, async createGroup() { return { group_id: '7', created: true }; } };
      const jobs = new JobManager({ hub: { send() {} }, state: { jobs: [] }, persist() {} });
      const ui = createProxyBookUi({ ads, jobs, monitor: { profile: () => null, tick: async () => {} }, on: true, onWrite: () => { forgot += 1; }, parse: (text) => text.split('\n').filter(Boolean).map((l, i) => ({ line: i + 1, proxy: { type: null, host: l, port: '1' } })) });
      await ui.handle({ method: 'POST' }, {}, new URL(`http://x/api/proxy-book/${name}`), { readJson: async () => body, sendJson() {} }).catch(() => {});
      assert.equal(forgot > 0, expect, `${name}: ${expect ? 'forgets' : 'does not forget'}`);
    }
  }
  let forgot = 0;
  const ui = createProxyBookUi({ ads: {}, jobs: new JobManager({ hub: { send() {} }, state: { jobs: [] }, persist() {} }), monitor: {}, on: true, onWrite: () => { forgot += 1; } });
  ui.invalidate();
  assert.equal(forgot, 1, 'a write made elsewhere (a profile created or deleted) forgets too');
  const jobs = new JobManager({ hub: { send() {} }, state: { jobs: [] }, persist() {} });
  createProxyBookUi({ ads: {}, jobs, monitor: {}, on: true, onWrite: () => { forgot += 1; } });
  jobs.onEnded({ status: 'done', kind: 'create' });
  assert.equal(forgot, 2, 'a job that ends forgets');
});

test('start with AdsPower closed: no crash, asks again later, the view fills in once it answers', async () => {
  let up = false;
  const t = setup({ retryMs: 5, read: async () => { if (!up) throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:50325'), { code: 'ECONNREFUSED' }); return new Map([['1', { country: 'VN', source: 'profiles', measuredAt: null }]]); } });
  const job = t.cfg.warm();
  await tick(30);
  const down = t.cfg.get();
  assert.equal(down.countries, null);
  assert.equal(down.countriesError, true, 'says it could not read');
  assert.equal(down.countriesLoading, false);
  assert.ok(down.catalog.length, 'the settings still show');
  assert.ok(t.counter.reads >= 2, 'tried again');
  up = true;
  await tick(60);
  const ok = t.cfg.get();
  assert.equal(ok.countriesError, false);
  assert.deepEqual(ok.countries, [{ code: 'VN', proxies: 1 }]);
  const reads = t.counter.reads;
  await tick(40);
  assert.equal(t.counter.reads, reads, 'the retries stopped');
  job.stop();
});

test('a failed refresh keeps the old list on screen, and says so', async () => {
  let n = 0;
  const t = setup({ read: async () => { n += 1; if (n > 1) throw new Error('down'); return new Map([['1', { country: 'VN', source: 'profiles', measuredAt: null }]]); } });
  await t.cfg.proxies();
  t.cfg.forget();
  t.cfg.get();
  await tick();
  const v = t.cfg.get();
  assert.deepEqual(v.countries, [{ code: 'VN', proxies: 1 }]);
  assert.equal(v.countriesStale, true);
  assert.equal(v.countriesError, true, 'the failure is marked beside the copy');
  assert.equal(t.cfg.get({ fresh: true }).countriesError, true, 'asking again now starts a build at once');
  await tick();
  assert.ok(t.counter.reads >= 3);
});

test('the error marker clears at the next success', async () => {
  let n = 0;
  const t = setup({ read: async () => { n += 1; if (n === 2) throw new Error('down'); return new Map([['1', { country: 'VN', source: 'profiles', measuredAt: null }]]); } });
  await t.cfg.proxies();
  t.cfg.forget(); t.cfg.get();
  await tick();
  assert.equal(t.cfg.get().countriesError, true);
  t.cfg.get({ fresh: true });
  await tick();
  t.cfg.get();
  await tick();
  const v = t.cfg.get();
  assert.equal(v.countriesError, false);
  assert.equal(v.countriesStale, false);
});

test('proxy book: a stale copy whose rebuild failed says so (refreshError)', async () => {
  let fail = false;
  const ads = { async listProxies() { if (fail) throw new Error('down'); return []; }, async proxyTags() { return []; } };
  const ui = createProxyBookUi({ ads, jobs: new JobManager({ hub: { send() {} }, state: { jobs: [] }, persist() {} }), monitor: {}, on: true });
  await ui.cachedList();
  fail = true;
  ui.invalidate();
  await ui.cachedList();
  await tick();
  const r = await ui.cachedList();
  assert.equal(r.refreshError, true);
  assert.equal(r.stale, true);
});

test('/api/accounts/proxy-changed makes the countries old (after the write, not before)', () => {
  const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  assert.match(server, /pathname === '\/api\/accounts\/proxy-changed'\) \{\s*const out = actions\.proxyChanged\([^)]*\)\);\s*newProfileConfig\.forget\(\);/);
});

test('swr peek: no copy -> null and one background build; not again before retryMs after a failure', async () => {
  let t = 0; let n = 0;
  const swr = createSwr(async () => { n += 1; throw new Error('x'); }, { retryMs: 1000, now: () => t });
  assert.equal(swr.peek(), null);
  await tick();
  assert.equal(n, 1);
  assert.ok(swr.error);
  swr.peek(); swr.peek();
  await tick();
  assert.equal(n, 1, 'too soon');
  t = 2000;
  swr.peek();
  await tick();
  assert.equal(n, 2);
});

test('the server wires it: get() is not awaited, the warm-up and the write routes forget', () => {
  const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  assert.match(server, /view: newProfileConfig\.get\(/);
  assert.match(server, /onWrite: \(\) => \{ newProfileConfig\.forget\(\);/);
  assert.match(server, /newProfileConfig\.warm\(\)/);
});
