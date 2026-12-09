// Proxies for many things at once (proxy-batch.js), driven through the routes the page calls, over the REAL proxy
// back end (src/browser/adspower) with a fake CLI: holds, changeProfileProxy and addProxies are not stand-ins.
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { AdsCliError, AdsPower, ProxyBookError, ProxyHolds } from '../browser/adspower/index.js';
import { digest, ofProxy } from '../browser/adspower/proxy-country.js';
import { createActions } from './actions.js';
import { CHANGE_TEXT, canonicalHost, createProxyBatch, isPrivateAddress, readList } from './proxy-batch.js';
import { parseProxyLines } from '../browser/adspower/index.js';
import { bookError, createProxyBookUi } from './proxy-book-ui.js';
import { errorReply } from './error-reply.js';
import { HttpError, JobManager } from './jobs.js';
import { publicProfile } from './monitor.js';
import { createProxyHealth, RETEST_AFTER_MS } from './proxy-health.js';

const PASS = 'zzPASS-batch-77';
const saved = (id, country = 'VN', extra = {}) => ({ proxy_id: String(id), type: 'http', host: `p${id}.example`, port: `80${id}`, user: `u${id}`, password: `${PASS}-${id}`, remark: '', profile_count: '0', proxy_tags: [], country, ...extra });
const configOf = (p) => ({ proxy_host: p.host, proxy_port: p.port, proxy_user: p.user, proxy_password: p.password });
let ports = 52000;
const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

class FakeAds extends AdsPower {
  calls = [];
  open = new Set();
  constructor({ proxies, profiles, testIds = ['9'], fail = {}, tags = {} }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-batch-'));
    dirs.push(dir);
    super({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', port: ports++, minGapMs: 0, slowGapMs: 0, testProxyIds: testIds, kernelBuild: () => '155.0.8059.40',
      proxyCountryFile: path.join(dir, 'proxy-country.json'), proxyMetaFile: path.join(dir, 'proxy-meta.json'), kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'n.json'),
      proxyHolds: new ProxyHolds(), resolveHost: async () => [{ address: '192.0.2.10', family: 4 }] });
    Object.assign(this, { dir, proxies, fail });
    this.profiles = profiles;
    const measured = proxies.filter((p) => p.country).map((p) => [p.proxy_id, { country: p.country, measuredAt: new Date().toISOString(), endpoint: digest(ofProxy(p)) }]);
    fs.writeFileSync(this.cfg.proxyCountryFile, JSON.stringify({ proxies: Object.fromEntries(measured) }));
    fs.writeFileSync(this.cfg.proxyMetaFile, JSON.stringify({ proxies: Object.fromEntries(Object.entries(tags).map(([id, t]) => [id, { endpoint: digest(ofProxy(proxies.find((p) => p.proxy_id === id))), tags: t }])) }));
  }
  async assertAccount(a) { return a; }
  async assertChromeKernelDownloaded() {}
  async call(command, params) {
    this.calls.push([command, structuredClone(params)]);
    const thrown = this.fail[command]?.(params, this);
    if (thrown) throw thrown;
    if (command === 'get-proxy-list') return { list: structuredClone(this.proxies) };
    if (command === 'get-browser-list') return { list: structuredClone(params?.profile_id ? this.profiles.filter((p) => [].concat(params.profile_id).includes(p.profile_id)) : this.profiles) };
    if (command === 'get-browser-active') return { status: this.open.has(params.profile_id) ? 'Active' : 'Inactive' };
    if (command === 'update-browser') {
      const profile = this.profiles.find((p) => p.profile_id === params.profile_id);
      if (params.proxyid) profile.user_proxy_config = configOf(this.proxies.find((p) => p.proxy_id === params.proxyid));
      return {};
    }
    if (command === 'create-proxy') {
      const [body] = params;
      const proxy_id = String(100 + this.proxies.length);
      this.proxies.push({ proxy_id, ...body, remark: '', profile_count: '0' });
      return { proxy_id: [proxy_id] };
    }
    return {};
  }
  sent(command) { return this.calls.filter(([c]) => c === command).map(([, p]) => p); }
  hostOf(id) { return this.profiles.find((p) => p.profile_id === id).user_proxy_config.proxy_host; }
}

/** Proxies 1-3: where profiles a, b, c are. 4 (VN), 5 (US), 6 (VN) free; 9 the free test proxy. */
function world({ proxies, profiles, tags = { 5: ['us'], 6: ['mobile'] }, fail, reachOf = async () => ({ ok: true, ms: 1 }), accounts = [], measure, planMs, parse, health } = {}) {
  const list = proxies ?? [saved(1), saved(2), saved(3), saved(4), saved(5, 'US'), saved(6), saved(9)];
  const owners = profiles ?? ['a', 'b', 'c'].map((id, i) => ({ profile_id: id, profile_no: String(i + 1), name: `${id}@x.com`, ip_country: 'vn', user_proxy_config: configOf(list[i]) }));
  const ads = new FakeAds({ proxies: list, profiles: owners, tags, fail });
  const hub = { sent: [], send(event, data) { this.sent.push(JSON.stringify([event, data])); } };
  const state = { jobs: [] };
  const jobs = new JobManager({ hub, state, persist() {} });
  const monitor = {
    openIds: new Set(),
    get profiles() { return this.list; },
    list: [],
    raw: [],
    profile: (id) => { const p = ads.profiles.find((x) => x.profile_id === id); return p ? publicProfile(p) : null; },
    tick: async () => {}, publish: () => {},
  };
  const store = {
    all: () => accounts, removed: () => [], find: (e) => accounts.find((a) => a.email === e) ?? null,
    byProfile: (id) => accounts.find((a) => a.profileId === id) ?? null,
    setProxy: (email, id) => { accounts.find((a) => a.email === email).proxyId = id; },
    settings: {},
  };
  const ui = createProxyBookUi({ ads, jobs, monitor, store, on: true, reachOf, planMs, ...(health ? { health } : {}), ...(parse ? { parse } : {}), rereadMs: [], measure: measure ?? (async () => {}) });
  return { ads, jobs, monitor, store, ui, hub, state, accounts };
}

const done = async (jobs, id) => {
  for (let i = 0; i < 400; i++) {
    const j = jobs.get(id);
    if (!['queued', 'running'].includes(j.status)) return j;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('job did not end');
};
/** The page's yes: ask first, then answer with the code the question carried. */
const yes = async (w, body) => {
  const q = await w.ui.changeMany(body);
  return q.ask ? w.ui.changeMany({ ...body, acceptCountryChange: true, confirm: q.confirm }) : q;
};
const writes = (ads) => ads.calls.filter(([c]) => /^(update|create|delete)/.test(c)).map(([c]) => c);
const refused = async (promise, status, text) => {
  const err = await promise.then((v) => assert.fail(`expected a refusal, got ${JSON.stringify(v)}`), (e) => e);
  assert.ok(err instanceof HttpError, String(err));
  assert.equal(err.status, status, err.message);
  assert.match(err.message, text);
  assert.ok(err.message.split(/\s+/).length <= 6, `at most 6 words: ${err.message}`);
  assert.doesNotMatch(err.message, /#\d/);
};
const rowsOf = (job) => Object.fromEntries(job.items.map((it) => [it.key, [it.status, it.detail]]));

test('change-many: a wrong request is refused whole and nothing is written', async () => {
  const w = world();
  const ask = (body) => w.ui.changeMany(body);
  await refused(ask({}), 400, /Chưa chọn profile/);
  await refused(ask({ profileIds: [] }), 400, /Chưa chọn profile/);
  await refused(ask({ profileIds: Array.from({ length: 201 }, (_, i) => `x${i}`) }), 413, /Tối đa 200/);
  await refused(ask({ profileIds: ['a', 'a'] }), 400, /bị trùng/);
  await refused(ask({ profileIds: [{ id: 'a' }] }), 400, /không hợp lệ/);
  await refused(ask({ profileIds: ['a', 'zz'] }), 404, /Không thấy profile/);
  await refused(ask({ profileIds: ['a'], way: 'magic' }), 400, /Cách gán/);
  await refused(ask({ profileIds: ['a'], way: 'tag' }), 400, /Chưa có tag/);
  await refused(ask({ profileIds: ['a'], way: 'tag', tag: 'nope' }), 400, /Không có tag này/);
  await refused(ask({ profileIds: ['a', 'b'], way: 'tag', tag: 'mobile' }), 409, /Thiếu 1 proxy tag "mobile"/);
  await refused(ask({ profileIds: ['a'], way: 'list', text: '' }), 400, /Chưa dán proxy/);
  await refused(ask({ profileIds: ['a'], way: 'list', text: 'new.example:1\nbroken' }), 400, /^Dòng 2: sai dạng$/);
  await refused(ask({ profileIds: ['a'], way: 'list', text: 'n.example:1\nn.example:1' }), 400, /^Dòng 2 trùng dòng 1$/);
  await refused(ask({ profileIds: ['a'], way: 'list', text: '127.0.0.1:80' }), 400, /địa chỉ máy này/);
  await refused(ask({ profileIds: ['a'], way: 'list', text: Array.from({ length: 201 }, (_, i) => `n${i}.example:1`).join('\n') }), 413, /Tối đa 200 dòng/);
  await refused(ask({ profileIds: ['a'], way: 'list', text: `p2.example:802:u2:${PASS}` }), 409, /^Dòng 1: proxy đang dùng$/);
  await refused(ask({ profileIds: ['a'], way: 'list', text: `p9.example:809:u9:${PASS}` }), 409, /chỉ cho TEST/);
  assert.deepEqual(writes(w.ads), []);
  assert.equal(w.jobs.list().length, 0);
});

test('change-many: not enough free proxies refuses the batch before any write', async () => {
  const w = world({ proxies: [saved(1), saved(2), saved(3), saved(4), saved(9)], tags: {} });
  await refused(w.ui.changeMany({ profileIds: ['a', 'b', 'c'] }), 409, /^Thiếu 2 proxy trống$/);
  assert.deepEqual([writes(w.ads), w.jobs.list().length], [[], 0]);
});

test('change-many: another country is asked once for the whole batch, nothing written until accepted', async () => {
  const w = world();
  const first = await w.ui.changeMany({ profileIds: ['a', 'b', 'c'] });
  assert.deepEqual(first.ask, { change: 1, unknown: 0, total: 3 });
  assert.deepEqual([writes(w.ads), w.jobs.list().length], [[], 0]);
  const r = await yes(w, { profileIds: ['a', 'b', 'c'] });
  const job = await done(w.jobs, r.job.id);
  assert.equal(job.status, 'done', JSON.stringify(job.items));
  assert.deepEqual(['a', 'b', 'c'].map((id) => w.ads.hostOf(id)).sort(), ['p4.example', 'p5.example', 'p6.example']);
  assert.equal(w.ads.sent('update-browser').length, 3);
  for (const body of w.ads.sent('update-browser')) assert.deepEqual(Object.keys(body).sort(), ['profile_id', 'proxyid'], 'only the proxy is written');
});

test('change-many: the same country is preferred, so no question; the vault follows; titles carry no "#N"', async () => {
  const accounts = [{ email: 'a@x.com', profileId: 'a', proxyId: '1' }];
  const w = world({ accounts });
  const r = await w.ui.changeMany({ profileIds: ['a', 'b'] });
  const job = await done(w.jobs, r.job.id);
  assert.equal(job.status, 'done');
  assert.deepEqual([w.ads.hostOf('a'), w.ads.hostOf('b')], ['p4.example', 'p6.example']);
  assert.equal(accounts[0].proxyId, '4');
  assert.equal(job.title, 'Đổi proxy · 2 profile');
  assert.doesNotMatch(JSON.stringify([job.title, job.items]), /#\d|zzPASS/);
});

test('change-many: an open or busy profile is refused alone and keeps its proxy; all of them refuses the request', async () => {
  const w = world();
  w.monitor.openIds.add('a');
  w.jobs.claims.set('b', 'other');
  const r = await w.ui.changeMany({ profileIds: ['a', 'b', 'c'] });
  const job = await done(w.jobs, r.job.id);
  assert.deepEqual(rowsOf(job).a, ['error', 'Đang mở: đóng trước']);
  assert.deepEqual(rowsOf(job).b, ['error', 'Đang chạy việc khác']);
  assert.equal(rowsOf(job).c[0], 'done');
  assert.deepEqual([w.ads.hostOf('a'), w.ads.hostOf('b'), w.ads.hostOf('c')], ['p1.example', 'p2.example', 'p4.example']);
  await refused(w.ui.changeMany({ profileIds: ['a'] }), 409, /Đang mở/);
});

test('change-many: one row failing in the middle does not stop the others; its proxy is given back', async () => {
  const w = world({ fail: { 'update-browser': (p) => (p.profile_id === 'b' ? new AdsCliError('update-browser', 'no') : null) } });
  const r = await yes(w, { profileIds: ['a', 'b', 'c'] });
  const job = await done(w.jobs, r.job.id);
  assert.deepEqual(job.items.map((it) => it.status), ['done', 'error', 'done']);
  assert.equal(rowsOf(job).b[1], 'AdsPower chưa đổi proxy');
  assert.equal(w.ads.hostOf('b'), 'p2.example', 'never left without a proxy');
  // everything not used is free to pick again: no hold is left behind
  const free = await w.ads.pickFreeProxies(3); // the two proxies left behind and the one the failed row did not take
  assert.equal(free.length, 3);
});

test('change-many: a write whose outcome cannot be read is marked unknown, never done or failed', async () => {
  let wrote = false;
  const w = world({
    fail: {
      'update-browser': () => { wrote = true; return new AdsCliError('update-browser', 'timed out'); },
      'get-browser-list': (params) => (wrote && params?.profile_id ? new AdsCliError('get-browser-list', 'down') : null),
    },
  });
  const r = await w.ui.changeMany({ profileIds: ['a'] });
  const job = await done(w.jobs, r.job.id);
  assert.deepEqual(rowsOf(job).a, ['unknown', 'Chưa rõ']);
});

test('change-many: a write that threw although AdsPower did it counts as done', async () => {
  const w = world({ fail: { 'update-browser': (p, ads) => { ads.profiles.find((x) => x.profile_id === p.profile_id).user_proxy_config = configOf(ads.proxies.find((x) => x.proxy_id === p.proxyid)); return new AdsCliError('update-browser', 'timed out'); } } });
  const r = await w.ui.changeMany({ profileIds: ['a'] });
  const job = await done(w.jobs, r.job.id);
  assert.equal(rowsOf(job).a[0], 'done');
});

test('change-many: an automatic proxy that does not connect is replaced; with none left the row keeps its proxy', async () => {
  const w = world({ reachOf: async (p) => (p.host === 'p4.example' ? { ok: false, why: 'x' } : { ok: true, ms: 1 }) });
  const r = await w.ui.changeMany({ profileIds: ['a'] });
  assert.equal((await done(w.jobs, r.job.id)).status, 'done');
  assert.equal(w.ads.hostOf('a'), 'p6.example');
  const none = world({ reachOf: async () => ({ ok: false, why: 'x' }) });
  const n = await none.ui.changeMany({ profileIds: ['a'] });
  const job = await done(none.jobs, n.job.id);
  assert.deepEqual(rowsOf(job).a, ['error', 'Proxy không kết nối']);
  assert.deepEqual(writes(none.ads), []);
});

test('change-many: a pasted list is saved and handed out in order; fewer lines keep the rest; the login stays inside', async () => {
  const measured = [];
  let w;
  w = world({
    measure: async (ctx, ids) => {
      measured.push(...ids);
      const file = w.ads.cfg.proxyCountryFile;
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const id of ids) data.proxies[id] = { country: 'VN', measuredAt: new Date().toISOString(), endpoint: digest(ofProxy(w.ads.proxies.find((p) => p.proxy_id === id))) };
      fs.writeFileSync(file, JSON.stringify(data));
    },
  });
  const text = `http://nu1:${PASS}@new1.example:1111\nhttp://nu2:${PASS}@new2.example:2222`;
  const ask = await w.ui.changeMany({ profileIds: ['a', 'b', 'c'], way: 'list', text });
  assert.deepEqual(ask.ask, { change: 0, unknown: 2, total: 2 });
  assert.deepEqual(writes(w.ads), [], 'asked before anything is saved');
  const logged = [];
  const { warn, error } = console;
  console.warn = console.error = (...a) => logged.push(a.join(' '));
  let job;
  try {
    const r = await yes(w, { profileIds: ['a', 'b', 'c'], way: 'list', text });
    assert.equal(r.job.lane, 'long');
    job = await done(w.jobs, r.job.id);
  } finally {
    Object.assign(console, { warn, error });
  }
  assert.equal(job.status, 'done', JSON.stringify(job.items));
  assert.deepEqual([w.ads.hostOf('a'), w.ads.hostOf('b'), w.ads.hostOf('c')], ['new1.example', 'new2.example', 'p3.example']);
  assert.deepEqual(rowsOf(job).c, ['skipped', 'Hết dòng: giữ nguyên']);
  assert.equal(measured.length, 2);
  assert.doesNotMatch(JSON.stringify([job, w.state, w.hub.sent, logged]), /zzPASS/);
});

test('tags-many: refused whole before the first write; then one tag on and off many proxies', async () => {
  const w = world({ tags: { 4: ['a'], 5: Array.from({ length: 10 }, (_, i) => `t${i}`) } });
  const tag = (body) => w.ui.tagMany(body);
  await refused(tag({}), 400, /Chưa chọn proxy/);
  await refused(tag({ proxyIds: Array.from({ length: 201 }, (_, i) => String(i)), add: 'x' }), 413, /Tối đa 200/);
  await refused(tag({ proxyIds: ['4'] }), 400, /chọn một/);
  await refused(tag({ proxyIds: ['4'], add: 'x', remove: 'y' }), 400, /chọn một/);
  await refused(tag({ proxyIds: ['4'], add: ' ' }), 400, /Chưa có tag/);
  await refused(tag({ proxyIds: ['4'], add: 'x'.repeat(31) }), 400, /Tag tối đa 30/);
  await refused(tag({ proxyIds: ['4', '77'], add: 'x' }), 404, /Không thấy proxy/);
  await refused(tag({ proxyIds: ['4'], remove: 'zzz' }), 400, /Không proxy nào có/);
  await refused(tag({ proxyIds: ['4', '5'], add: 'new' }), 400, /Tối đa 10 tag/);
  const before = fs.readFileSync(w.ads.cfg.proxyMetaFile, 'utf8');
  await assert.rejects(tag({ proxyIds: ['4', '6'], add: `${PASS}-1` }), (e) => e.code === 'PROXY_SECRET_IN_TEXT' || /mật khẩu/.test(e.message));
  assert.equal(fs.readFileSync(w.ads.cfg.proxyMetaFile, 'utf8'), before, 'nothing written');
  const on = await tag({ proxyIds: ['4', '6'], add: 'batch' });
  assert.deepEqual(on.results, [{ proxyId: '4', ok: true }, { proxyId: '6', ok: true }]);
  assert.deepEqual(on.proxies.filter((p) => p.tags.includes('batch')).map((p) => p.proxyId), ['4', '6']);
  const off = await tag({ proxyIds: ['4', '6'], remove: 'batch' });
  assert.deepEqual(off.proxies.find((p) => p.proxyId === '4').tags, ['a'], 'other tags stay');
  assert.doesNotMatch(JSON.stringify(off), /zzPASS/);
});

test('add with a tag for the whole paste: every saved line gets it; a bad tag saves nothing', async () => {
  const w = world();
  await refused(w.ui.add({ text: 'n.example:1:u:pw12345', tag: 'x'.repeat(31) }), 400, /Tag tối đa/);
  await assert.rejects(w.ui.add({ text: `n.example:1:u:${PASS}`, tag: `a ${PASS}` }), (e) => /mật khẩu/.test(e.message));
  assert.deepEqual(writes(w.ads), []);
  const r = await w.ui.add({ text: `http://u:${PASS}@n1.example:1\nhttp://u:${PASS}@n2.example:2`, tag: 'lot' });
  assert.equal(r.tagError, undefined);
  assert.deepEqual(r.proxies.filter((p) => p.tags.includes('lot')).map((p) => p.host), ['n1.example', 'n2.example']);
  assert.doesNotMatch(JSON.stringify(r), /zzPASS/);
});

test('routes: change-many answers 200 with the question, 202 with the job; tags-many 200; errors through errorReply', async () => {
  const w = world();
  const call = async (pathname, body) => {
    let out;
    try {
      await w.ui.handle({ method: 'POST' }, {}, new URL(`http://x${pathname}`), { readJson: async () => body, sendJson: (res, status, data) => (out = [status, data]) });
    } catch (err) {
      const r = errorReply(err, { translate: bookError, where: 'test' });
      out = [r.status, r.body];
    }
    return out;
  };
  assert.equal((await call('/api/proxy-book/change-many', { profileIds: ['a', 'b', 'c'] }))[0], 200);
  const [status, data] = await call('/api/proxy-book/change-many', { profileIds: ['a'] });
  assert.equal(status, 202);
  assert.equal(data.job.kind, 'change-proxy');
  await done(w.jobs, data.job.id);
  assert.equal((await call('/api/proxy-book/tags-many', { proxyIds: ['4'], add: 'q' }))[0], 200);
  assert.equal((await call('/api/proxy-book/change-many', { profileIds: 'a' }))[0], 400);
});

test('reach: every saved proxy is answered ok, lost or unknown; no login leaves', async () => {
  const w = world({ reachOf: async (p) => (p.id === '4' ? { ok: false, why: 'x' } : p.id === '5' ? { ok: null } : { ok: true, ms: 1 }) });
  const r = await w.ui.reach();
  assert.deepEqual([r.results['4'], r.results['5'], r.results['6']], ['lost', 'unknown', 'ok']);
  assert.equal(Object.keys(r.results).length, 7);
  assert.doesNotMatch(JSON.stringify(r), /zzPASS/);
});

test('the page scripts of index.html: each parses, they share one scope, no name is declared twice', () => {
  const read = (f) => fs.readFileSync(new URL(`./public/${f}`, import.meta.url), 'utf8');
  const files = [...read('index.html').matchAll(/<script[^>]*\ssrc="\/?([^"?]+)"/g)].map((m) => m[1]);
  assert.ok(files.length >= 3, files.join());
  for (const f of files) execFileSync(process.execPath, ['--check', fileURLToPath(new URL(`./public/${f}`, import.meta.url))], { stdio: 'pipe' });
  // A const declared in two files passes each check and leaves the live page blank; a function declared twice is
  // taken silently, the later one winning.
  assert.doesNotThrow(() => new vm.Script(files.map(read).join('\n;\n')));
  const names = files.flatMap((f) => [...read(f).matchAll(/^(?:async\s+)?(?:function\*?\s+|const\s+|let\s+|class\s+)([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]));
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
});


test('change-many: a dead same-country proxy does not leave the row stuck: the other country is asked, then used', async () => {
  const proxies = [saved(1, 'US'), saved(4), saved(5, 'US'), saved(9)];
  const owners = [{ profile_id: 'a', profile_no: '1', name: 'a@x.com', ip_country: 'us', user_proxy_config: configOf(proxies[0]) }];
  const w = world({ proxies, profiles: owners, tags: {}, reachOf: async (p) => (p.id === '5' ? { ok: false, why: 'x' } : { ok: true, ms: 1 }) });
  assert.deepEqual((await w.ui.changeMany({ profileIds: ['a'] })).ask, { change: 1, unknown: 0, total: 1 });
  const r = await yes(w, { profileIds: ['a'] });
  assert.equal((await done(w.jobs, r.job.id)).status, 'done');
  assert.equal(w.ads.hostOf('a'), 'p4.example');
});

test('reach: only the proxies asked for; a wrong list is refused', async () => {
  const w = world();
  assert.deepEqual(Object.keys((await w.ui.reach({ proxyIds: ['4', '6'] })).results).sort(), ['4', '6']);
  await refused(w.ui.reach({ proxyIds: 'all' }), 400, /Chưa chọn proxy/);
});

// ---- "Tạo profile" with one choice for the whole create ------------------------------------------------------------

function creating({ proxies, accounts = [], fail } = {}) {
  const w = world({ proxies, accounts, fail, profiles: [] , tags: { 5: ['us'], 6: ['mobile'] } });
  const made = [];
  w.ads.createProfile = async (body) => {
    made.push(body);
    const p = w.ads.proxies.find((x) => x.proxy_id === body.proxyid);
    w.ads.profiles.push({ profile_id: `n${made.length}`, profile_no: String(made.length), name: body.name ?? '', user_proxy_config: configOf(p) });
    w.ads.releaseProxies([body.proxyid]);
    return { profile_id: `n${made.length}`, profile_no: String(made.length), chrome_version: '155' };
  };
  w.ads.probeUnmeasuredProxies = async ({ proxyIds }) => {
    const file = w.ads.cfg.proxyCountryFile;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const id of proxyIds) data.proxies[id] = { country: 'VN', measuredAt: new Date().toISOString(), endpoint: digest(ofProxy(w.ads.proxies.find((p) => p.proxy_id === id))) };
    fs.writeFileSync(file, JSON.stringify(data));
    return { results: proxyIds.map(() => ({ status: 'measured', country: 'VN' })), kept: [] };
  };
  w.ads.listProbeOrphans = async () => [];
  // this fake makes the profile itself (the real class would remember it as new): the light-appearance step has nothing to write
  w.ads.setNewProfileAppearance = async () => ({ file: 'Preferences', color_scheme: 1, color_scheme2: 1 });
  const actions = createActions({ ads: w.ads, jobs: w.jobs, monitor: { ...w.monitor, profiles: [], groups: [], emailFor: () => '' }, state: { gate: {}, jobs: [] }, persist: () => {}, store: { ...w.store, link: () => {}, setStartTabs: () => {}, add: (list) => { const added = list.filter((e) => !accounts.some((a) => a.email === e)).map((email) => ({ email, profileId: null, proxyId: null })); accounts.push(...added); return { added, existing: [], invalid: [] }; } }, needsMeasured: false, limitFile: path.join(w.ads.dir, 'plan.json'), proxyBook: true,
    reachOf: async () => ({ ok: true, ms: 1 }), listMailboxes: async () => null, makeMailboxes: async () => assert.fail('no mailbox'),
    runGate: async () => ({ ok: true, passed: 1, total: 1, fails: [], reported: [], identity: null, score: null }) });
  return { ...w, actions, made };
}

test('create with a pasted list: refusals write nothing; lines go in order, the rest is picked automatically', async () => {
  const c = creating();
  const create = (body) => c.actions.quickCreate({ mode: 'count', count: 3, prefix: 'Shop', ...body });
  await refused(create({ proxyLines: 'a.example:1\nbroken' }), 400, /^Dòng 2: sai dạng$/);
  await refused(create({ proxyLines: 'a.example:1', proxyTag: 'us' }), 400, /một cách gán/);
  await refused(create({ proxyLines: 42 }), 400, /không hợp lệ/);
  await refused(create({ proxyTag: 'nope' }), 400, /Không có tag này/);
  await assert.rejects(create({ proxyTag: 'us' }), (e) => e.status === 400 && e.message === 'Thiếu 2 proxy tag "us"');
  await assert.rejects(c.actions.quickCreate({ mode: 'count', count: 9, prefix: 'Shop', proxyLines: 'a.example:1' }), (e) => e.status === 400 && /^Thiếu \d+ proxy trống\. Chưa tạo\.$/.test(e.message));
  await refused(c.actions.quickCreate({ mode: 'count', count: 1, prefix: 'TEST-x', proxyLines: 'a.example:1' }), 409, /TEST cần proxy thử/);
  assert.deepEqual([writes(c.ads), c.jobs.list().length, c.made.length], [[], 0, 0]);

  const job = await create({ proxyLines: `http://nu:${PASS}@new1.example:1111\nhttp://nu:${PASS}@new2.example:2222` });
  const end = await done(c.jobs, job.id);
  assert.equal(end.status, 'done', JSON.stringify(end.items));
  const hostOfMade = c.made.map((b) => c.ads.proxies.find((p) => p.proxy_id === b.proxyid).host);
  assert.deepEqual(hostOfMade.slice(0, 2), ['new1.example', 'new2.example']);
  assert.match(hostOfMade[2], /^p\d\.example$/, 'the third takes a free one');
  assert.doesNotMatch(JSON.stringify([end, c.hub.sent]), /zzPASS/);
});

test('create with a pasted list: extra lines are only saved; a line that cannot be saved fails its row alone', async () => {
  const c = creating({ fail: { 'create-proxy': (p) => (p[0].host === 'dead.example' ? new AdsCliError('create-proxy', 'no') : null) } });
  const text = 'http://dead.example:1\nhttp://ok.example:2\nhttp://extra.example:3';
  const job = await c.actions.quickCreate({ mode: 'count', count: 2, prefix: 'Shop', proxyLines: text });
  const end = await done(c.jobs, job.id);
  assert.deepEqual(end.items.map((it) => it.status), ['error', 'done']);
  assert.equal(end.items[0].detail, 'Dòng 1: AdsPower chưa lưu');
  assert.equal(end.items[0].info.retry, true);
  assert.equal(c.made.length, 1);
  assert.equal(c.ads.proxies.some((p) => p.host === 'extra.example'), true);
  assert.ok(end.log.some((l) => l.msg === 'Dư 1 dòng: đã lưu'));
});

test('create: a single name "test shop" is a real profile all the way: a real proxy picked by hand is accepted', async () => {
  const c = creating();
  const job = await c.actions.quickCreate({ mode: 'email', emails: [], name: 'test shop', proxyIds: ['4'] });
  assert.equal((await done(c.jobs, job.id)).status, 'done');
  assert.deepEqual(c.made.map((b) => b.proxyid), ['4']);
});

test('create by tag: an account keeps its own proxy only when that proxy carries the tag', async () => {
  const accounts = [{ email: 'a@x.com', profileId: null, proxyId: '4' }];
  const c = creating({ accounts });
  const job = await c.actions.quickCreate({ mode: 'email', emails: ['a@x.com'], proxyTag: 'mobile' });
  await done(c.jobs, job.id);
  assert.deepEqual(c.made.map((b) => b.proxyid), ['6']);
});

// ---- found by the review of 2026-12-04 ------------------------------------------------------------------------------

test('change-many: every name that starts with TEST takes a test proxy, never a real one', async () => {
  for (const name of ['TEST-abc@x.com', 'test.mail@x.com', 'TEST shop']) {
    const w = world();
    w.ads.profiles[0].name = name;
    const r = await w.ui.changeMany({ profileIds: ['a'] });
    const job = await done(w.jobs, r.job.id);
    assert.equal(job.status, 'done', name);
    assert.equal(w.ads.hostOf('a'), 'p9.example', name);
  }
});

test('change-many: asked when AdsPower records another country than the saved proxy; then it goes through', async () => {
  const proxies = [saved(1, 'US'), saved(5, 'US'), saved(9)];
  const owners = [{ profile_id: 'a', profile_no: '1', name: 'a@x.com', ip_country: 'vn', user_proxy_config: configOf(proxies[0]) }];
  const w = world({ proxies, profiles: owners, tags: {} });
  assert.deepEqual((await w.ui.changeMany({ profileIds: ['a'] })).ask, { change: 1, unknown: 0, total: 1 });
  const r = await yes(w, { profileIds: ['a'] });
  assert.equal((await done(w.jobs, r.job.id)).status, 'done');
  assert.equal(w.ads.hostOf('a'), 'p5.example');
});

test('change-many: a planned proxy taken meanwhile is replaced by another of the same country', async () => {
  const proxies = [saved(1, 'US'), saved(4), saved(5, 'US'), saved(6, 'US'), saved(9)];
  const owners = [{ profile_id: 'a', profile_no: '1', name: 'a@x.com', ip_country: 'us', user_proxy_config: configOf(proxies[0]) }];
  const w = world({ proxies, profiles: owners, tags: {} });
  await w.ads.pickFreeProxies(1, { exclude: ['4', '6'] }); // another run holds proxy 5
  const r = await w.ui.changeMany({ profileIds: ['a'] });
  const job = await done(w.jobs, r.job.id);
  assert.equal(job.status, 'done', JSON.stringify(job.items));
  assert.equal(w.ads.hostOf('a'), 'p6.example');
});

test('create: "Thử lại" on a pasted line that was not saved takes a free proxy; a tag short only by a hand pick is accepted', async () => {
  const c = creating({ fail: { 'create-proxy': (p) => (p[0].host === 'dead.example' ? new AdsCliError('create-proxy', 'no') : null) } });
  const job = await c.actions.quickCreate({ mode: 'count', count: 1, prefix: 'Shop', proxyLines: 'http://dead.example:1' });
  await done(c.jobs, job.id);
  const again = c.actions.retryCreate({ jobId: job.id, key: job.items[0].key });
  const end = await done(c.jobs, again.id);
  assert.equal(end.status, 'done', JSON.stringify(end.items));
  assert.equal(c.made.length, 1);
  const two = await c.actions.quickCreate({ mode: 'count', count: 2, prefix: 'Kho', proxyTag: 'us', proxyIds: ['6', ''] });
  assert.equal((await done(c.jobs, two.id)).status, 'done');
});

// ---- the round of fixes after the first grading ---------------------------------------------------------------------

test('a country change needs the code of its own question, once', async () => {
  const w = world();
  const body = { profileIds: ['a', 'b', 'c'] };
  const q = await w.ui.changeMany(body);
  for (const forged of [{ ...body, acceptCountryChange: true }, { ...body, acceptCountryChange: true, confirm: 'x' }, { profileIds: ['a', 'c'], way: 'tag', tag: 'mobile', acceptCountryChange: true, confirm: q.confirm }]) {
    const r = await w.ui.changeMany(forged).catch((e) => ({ refused: e.status }));
    assert.ok(!r.job, JSON.stringify(r));
  }
  assert.deepEqual(writes(w.ads), []);
  const job = await done(w.jobs, (await w.ui.changeMany({ ...body, acceptCountryChange: true, confirm: q.confirm })).job.id);
  assert.equal(job.status, 'done');
});

test('three dead free proxies of one country: the fourth is found, by the question and by the run', async () => {
  const proxies = [saved(1, 'US'), saved(4, 'US'), saved(5, 'US'), saved(6, 'US'), saved(7, 'US'), saved(9)];
  const owners = [{ profile_id: 'a', profile_no: '1', name: 'a@x.com', ip_country: 'us', user_proxy_config: configOf(proxies[0]) }];
  const dead = new Set(['4', '5', '6']);
  const w = world({ proxies, profiles: owners, tags: {}, reachOf: async (p) => (dead.has(p.id) ? { ok: false, why: 'x' } : { ok: true, ms: 1 }) });
  const r = await w.ui.changeMany({ profileIds: ['a'] });
  assert.equal((await done(w.jobs, r.job.id)).status, 'done');
  assert.equal(w.ads.hostOf('a'), 'p7.example');
});

test('a proxy that dies after the question: a row nobody asked about never changes country', async () => {
  const proxies = [saved(1, 'US'), saved(4, 'US'), saved(5), saved(9)];
  const owners = [{ profile_id: 'a', profile_no: '1', name: 'a@x.com', ip_country: 'us', user_proxy_config: configOf(proxies[0]) }];
  let asked = 0;
  const w = world({ proxies, profiles: owners, tags: {}, reachOf: async (p) => (p.id === '4' && asked++ > 0 ? { ok: false, why: 'x' } : { ok: true, ms: 1 }) });
  const r = await w.ui.changeMany({ profileIds: ['a'] });
  const job = await done(w.jobs, r.job.id);
  assert.deepEqual(rowsOf(job).a, ['warn', 'Khác nước: chưa đổi']);
  assert.equal(w.ads.hostOf('a'), 'p1.example');
});

test('holds are given back when a row breaks; a running batch claims its profiles and its proxy', async () => {
  let calls = 0;
  const broken = world({ reachOf: async () => { if (++calls > 1) throw new Error('boom'); return { ok: true, ms: 1 }; } });
  const { error } = console;
  console.error = () => {};
  try {
    await done(broken.jobs, (await broken.ui.changeMany({ profileIds: ['a'] })).job.id);
  } finally {
    console.error = error;
  }
  assert.equal((await broken.ads.pickFreeProxies(3)).length, 3, 'nothing stays held');
  const slow = world({ reachOf: async () => { await new Promise((r) => setTimeout(r, 40)); return { ok: true, ms: 1 }; } });
  const first = await slow.ui.changeMany({ profileIds: ['a'] });
  await refused(slow.ui.changeMany({ profileIds: ['a'] }), 409, /Đang chạy việc khác/);
  const second = await slow.ui.changeMany({ profileIds: ['b'] });
  await done(slow.jobs, first.job.id);
  await done(slow.jobs, second.job.id);
  assert.notEqual(slow.ads.hostOf('a'), slow.ads.hostOf('b'), 'two batches at once never take one proxy');
});

test('the question stops testing after its time: the job does the rest', async () => {
  const proxies = [saved(1), ...[4, 5, 6, 7, 8].map((n) => saved(n)), saved(9)];
  const owners = [{ profile_id: 'a', profile_no: '1', name: 'a@x.com', ip_country: 'vn', user_proxy_config: configOf(proxies[0]) }];
  let tried = 0;
  const w = world({ proxies, profiles: owners, tags: {}, planMs: 0, reachOf: async (p) => { tried++; return p.id === '8' ? { ok: true, ms: 1 } : { ok: false, why: 'x' }; } });
  const r = await w.ui.changeMany({ profileIds: ['a'] });
  assert.ok(tried <= 2, `the request tried ${tried}`);
  assert.equal((await done(w.jobs, r.job.id)).status, 'done');
  assert.equal(w.ads.hostOf('a'), 'p8.example');
});

// ---- the defects of the second grading (2026-12-04) -----------------------------------------------------------------

const six = (text) => assert.ok(String(text).split(/\s+/).filter((w) => w !== '·').length <= 6, `at most 6 words: ${text}`);

test('200 dead rows: the question is answered well inside the page\'s 120 s (the time is checked before every test)', async () => {
  const rows = Array.from({ length: 200 }, (_, i) => String(i + 1));
  const views = Array.from({ length: 400 }, (_, i) => ({ proxyId: String(i + 1), type: 'http', host: `p${i + 1}.example`, port: '80', usedBy: 0, country: 'VN', tags: [], test: false }));
  const savedList = views.map((v) => ({ proxy_id: v.proxyId, type: 'http', host: v.host, port: v.port }));
  let t = 0;
  let tried = 0;
  const waiting = [];
  const batch = createProxyBatch({
    ads: { listProxies: async () => views, call: async (command, params) => ({ list: command === 'get-proxy-list' && (params?.page ?? 1) === 1 ? savedList : [] }), cfg: { testProxyIds: [] } },
    jobs: { claims: new Map(), create: () => assert.fail('a question makes no job') },
    monitor: { openIds: new Set(), profile: (id) => ({ id, name: `s${id}`, country: 'us' }) },
    call: (f) => f(),
    reachOf: () => new Promise((resolve) => { tried++; waiting.push({ at: t + 8000, resolve }); }), // every test takes 8 s
    now: () => t,
  });
  let answer = null;
  const asked = batch.changeMany({ profileIds: rows }).then((r) => (answer = r));
  for (let i = 0; i < 5000 && !answer; i++) {
    await new Promise((r) => setImmediate(r));
    const next = waiting.sort((a, b) => a.at - b.at).shift();
    if (next) {
      t = next.at;
      next.resolve({ ok: false, why: 'x' });
    }
  }
  await asked;
  assert.equal(answer.ask.total, 200);
  assert.ok(t <= 30_000, `the request took ${t} ms of the fake clock`);
  assert.ok(tried <= 20, `the request tried ${tried} proxies; the job tests the rest`);
});

test('a test that never answers does not hold the question', async () => {
  const w = world();
  const batch = createProxyBatch({ ads: w.ads, jobs: w.jobs, monitor: w.monitor, call: (f) => f(), reachOf: () => new Promise(() => {}), planMs: 20, planSlackMs: 20 });
  const started = Date.now();
  assert.ok((await batch.changeMany({ profileIds: ['a', 'b', 'c'] })).ask);
  assert.ok(Date.now() - started < 5000);
});

test('the yes holds only for the pairs that were asked: another proxy, or the same one in another country, is asked again', async () => {
  const body = { profileIds: ['a', 'b', 'c'] };
  const other = world();
  const q = await other.ui.changeMany(body);
  await other.ads.pickFreeProxies(1, { exclude: ['4', '6'] }); // proxy 5, part of the question, is taken
  other.ads.proxies.push(saved(7, 'GB'));
  const put = (w, id, country) => {
    const data = JSON.parse(fs.readFileSync(w.ads.cfg.proxyCountryFile, 'utf8'));
    data.proxies[id] = { country, measuredAt: new Date().toISOString(), endpoint: digest(ofProxy(w.ads.proxies.find((p) => p.proxy_id === id))) };
    fs.writeFileSync(w.ads.cfg.proxyCountryFile, JSON.stringify(data));
  };
  put(other, '7', 'GB');
  other.ads.proxies.find((p) => p.proxy_id === '5').profile_count = '1';
  const again = await other.ui.changeMany({ ...body, acceptCountryChange: true, confirm: q.confirm });
  assert.ok(again.ask && !again.job, JSON.stringify(again));
  assert.notEqual(again.confirm, q.confirm);
  assert.deepEqual([writes(other.ads), other.jobs.list().length], [[], 0]);

  const moved = world();
  const first = await moved.ui.changeMany(body);
  put(moved, '5', 'GB'); // same proxy ids, another country than the one asked about
  const second = await moved.ui.changeMany({ ...body, acceptCountryChange: true, confirm: first.confirm });
  assert.ok(second.ask && !second.job, JSON.stringify(second));
  assert.deepEqual(writes(moved.ads), []);
  const r = await moved.ui.changeMany({ ...body, acceptCountryChange: true, confirm: second.confirm });
  assert.equal((await done(moved.jobs, r.job.id)).status, 'done');
});

test('the yes tests nothing new, so the same answer comes to the same deal', async () => {
  let tried = 0;
  const w = world();
  const body = { profileIds: ['a', 'b', 'c'] };
  const batch = createProxyBatch({ ads: w.ads, jobs: { claims: new Map(), create: (spec) => spec }, monitor: w.monitor, call: (f) => f(), reachOf: async () => { tried++; return { ok: true, ms: 1 }; } });
  const q = await batch.changeMany(body);
  const asked = tried;
  assert.ok(asked > 0, 'the question tests');
  assert.ok((await batch.changeMany({ ...body, acceptCountryChange: true, confirm: q.confirm })).job);
  assert.equal(tried, asked);
});

test('a used code is spent: the same batch in the same state is asked again', async () => {
  const w = world();
  const body = { profileIds: ['a', 'b', 'c'] };
  const start = structuredClone(w.ads.profiles);
  const q = await w.ui.changeMany(body);
  const yesBody = { ...body, acceptCountryChange: true, confirm: q.confirm };
  assert.equal((await done(w.jobs, (await w.ui.changeMany(yesBody)).job.id)).status, 'done');
  w.ads.profiles.splice(0, w.ads.profiles.length, ...start); // exactly as before
  const replay = await w.ui.changeMany(yesBody);
  assert.ok(replay.ask && !replay.job, JSON.stringify(replay));
  assert.equal(w.jobs.list().length, 1);
});

/** a keeps its country (US to US), b is asked about (GB to VN). `dies` stops connecting after the question. */
function twoRows(spare, dies) {
  const proxies = [saved(1, 'US'), saved(2, 'GB'), saved(4, 'US'), saved(5, 'VN'), ...spare, saved(9)];
  const owners = [
    { profile_id: 'a', profile_no: '1', name: 'a@x.com', ip_country: 'us', user_proxy_config: configOf(proxies[0]) },
    { profile_id: 'b', profile_no: '2', name: 'b@x.com', ip_country: 'gb', user_proxy_config: configOf(proxies[1]) },
  ];
  let asked = true;
  const w = world({ proxies, profiles: owners, tags: {}, reachOf: async (p) => (p.id === dies && !asked ? { ok: false, why: 'x' } : { ok: true, ms: 1 }) });
  return { w, go: async () => {
    const body = { profileIds: ['a', 'b'] };
    const q = await w.ui.changeMany(body);
    assert.deepEqual(q.ask, { change: 1, unknown: 0, total: 2 });
    asked = false;
    return done(w.jobs, (await w.ui.changeMany({ ...body, acceptCountryChange: true, confirm: q.confirm })).job.id);
  } };
}

test('with the yes given, a row nobody asked about still never changes country', async () => {
  const { w, go } = twoRows([saved(6, 'VN')], '4');
  const job = await go();
  assert.deepEqual(rowsOf(job).a, ['warn', 'Khác nước: chưa đổi']);
  assert.equal(w.ads.hostOf('a'), 'p1.example');
  assert.equal(w.ads.hostOf('b'), 'p5.example');
});

test('with the yes given, an asked row moves to the country asked about and to no third one', async () => {
  const { w, go } = twoRows([saved(7, 'JP')], '5');
  const job = await go();
  assert.deepEqual(rowsOf(job).b, ['warn', 'Khác nước: chưa đổi']);
  assert.equal(w.ads.hostOf('b'), 'p2.example');
  assert.equal(w.ads.hostOf('a'), 'p4.example');
});

test('a free proxy an email of the vault keeps is never held for a batch', async () => {
  const w = world({ accounts: [{ email: 'z@x.com', profileId: null, proxyId: '4' }] });
  const r = await w.ui.changeMany({ profileIds: ['a'] });
  assert.equal((await done(w.jobs, r.job.id)).status, 'done');
  assert.equal(w.ads.hostOf('a'), 'p6.example');
});

const LINES = `http://nu1:${PASS}@new1.example:1111\nhttp://nu2:${PASS}@new2.example:2222`;

test('the pasted list is emptied once saved, and when its job is cancelled before it starts', async () => {
  const lists = [];
  const parse = (text) => { const list = parseProxyLines(text); lists.push(list); return list; };
  const w = world({ parse });
  const r = await yes(w, { profileIds: ['a'], way: 'list', text: LINES.split('\n')[0] });
  await done(w.jobs, r.job.id);
  assert.deepEqual(lists.map((l) => l.length), lists.map(() => 0));

  lists.length = 0;
  const busy = world({ parse });
  let free;
  busy.jobs.create({ kind: 'x', title: 'x', items: [], run: () => new Promise((resolve) => (free = resolve)) });
  const queued = await yes(busy, { profileIds: ['a'], way: 'list', text: LINES.split('\n')[0] });
  assert.equal(queued.job.status, 'queued');
  assert.equal(lists.at(-1).length, 1, 'kept while it waits');
  busy.jobs.cancel(queued.job.id);
  assert.equal(lists.at(-1).length, 0);
  free();
});

test('create with a pasted list: emptied after use, and when cancelled while queued', async () => {
  const c = creating();
  const given = [];
  const add = c.ads.addProxies.bind(c.ads);
  c.ads.addProxies = (list, o) => { given.push(list); return add(list, o); };
  const job = await c.actions.quickCreate({ mode: 'count', count: 1, prefix: 'Shop', proxyLines: LINES.split('\n')[0] });
  await done(c.jobs, job.id);
  assert.deepEqual(given.map((l) => l.length), [0]);
  let free;
  c.jobs.create({ kind: 'x', title: 'x', items: [], run: () => new Promise((resolve) => (free = resolve)) });
  const list = readList(LINES.split('\n')[1]);
  const queued = c.actions.createByCount({ prefix: 'Kho', count: 1, list });
  assert.equal(list.length, 1);
  c.jobs.cancel(queued.id);
  assert.equal(list.length, 0);
  free();
});

test('a private or local address is refused however it is written', () => {
  for (const host of ['[::ffff:10.0.0.1]', '[::ffff:192.168.1.5]', '0x0a000001', '167772161', '0:0:0:0:0:ffff:a00:1']) {
    assert.ok(isPrivateAddress(host.replace(/^\[(.*)\]$/, '$1')), host);
  }
  for (const line of ['0x7f000001:80', '2130706433:80', '[::ffff:10.0.0.1]:80', '[::ffff:127.0.0.1]:80', '0x7f.1:80']) {
    assert.throws(() => readList(line), (e) => /^Dòng 1: (địa chỉ máy này|địa chỉ nội bộ|sai dạng|sai địa chỉ)$/.test(e.message), line);
  }
  assert.throws(() => readList('0x7f000001:80'), /địa chỉ máy này/);
  assert.throws(() => readList('[::ffff:10.0.0.1]:80'), /địa chỉ nội bộ/);
  for (const host of ['192.0.2.1', 'proxy.example', '8.8.8.8', '::ffff:8.8.8.8', '2001:db8::1', '10.example']) assert.ok(!isPrivateAddress(host), host);
  assert.equal(canonicalHost('0x7f000001'), '127.0.0.1');
});

test('tags-many: many proxies are written by one call to the back end, only those it changes', async () => {
  const w = world({ tags: { 4: ['batch'] } });
  const calls = [];
  const many = w.ads.setProxyTagsMany.bind(w.ads);
  w.ads.setProxyTagsMany = (ids, o) => { calls.push([ids, o]); return many(ids, o); };
  w.ads.setProxyTags = () => assert.fail('one proxy at a time');
  const r = await w.ui.tagMany({ proxyIds: ['4', '5', '6'], add: 'batch' });
  assert.deepEqual(calls, [[['5', '6'], { add: ['batch'] }]]);
  assert.deepEqual(r.results.map((x) => x.ok), [true, true, true]);
  w.ads.setProxyTagsMany = async (ids) => [{ proxyId: ids[0], ok: false, code: 'not-found' }, { proxyId: ids[1], ok: false, code: 'too-many-tags' }];
  const bad = await w.ui.tagMany({ proxyIds: ['4', '5'], remove: 'batch' });
  assert.deepEqual(bad.results.map((x) => x.error), ['Proxy không còn nữa', 'Tối đa 10 tag mỗi proxy']);
});

test('change-many: the rows of a batch are written by one call of at most 50', async () => {
  const w = world();
  w.ads.changeProfileProxy = () => assert.fail('one profile at a time');
  const calls = [];
  const many = w.ads.changeProfileProxies.bind(w.ads);
  w.ads.changeProfileProxies = (rows, o) => { calls.push(rows); return many(rows, o); };
  const r = await yes(w, { profileIds: ['a', 'b', 'c'] });
  assert.equal((await done(w.jobs, r.job.id)).status, 'done');
  assert.deepEqual(calls.map((c) => c.length), [3]);
  assert.deepEqual(calls[0].map((x) => x.acceptCountryChange).sort(), [false, false, true]);

  const n = 60; // the fake CLI answers a list in one page
  const proxies = Array.from({ length: n * 2 }, (_, i) => saved(i + 100));
  const owners = Array.from({ length: n }, (_, i) => ({ profile_id: `q${i}`, profile_no: String(i + 1), name: `q${i}@x.com`, ip_country: 'vn', user_proxy_config: configOf(proxies[i]) }));
  proxies.forEach((p, i) => (p.profile_count = i < n ? '1' : '0'));
  const big = world({ proxies, profiles: owners, tags: {} });
  const sizes = [];
  big.ads.changeProfileProxies = async (rows) => { sizes.push(rows.length); return rows.map((x) => ({ ...x, ok: true, changed: true })); };
  const job = await done(big.jobs, (await big.ui.changeMany({ profileIds: owners.map((o) => o.profile_id) })).job.id);
  assert.deepEqual(sizes, [50, 10]);
  assert.equal(job.status, 'done');
});

test('change-many: every code of the back end becomes its row; an unverified one is "Chưa rõ" and never sent again', async () => {
  const codes = ['PROFILE_PROXY_UNVERIFIED', 'PROFILE_STATE_UNREADABLE', 'DUPLICATE_PROFILE', 'DUPLICATE_PROXY', 'UNEXPECTED'];
  const got = {};
  for (const code of codes) {
    const w = world();
    let calls = 0;
    w.ads.changeProfileProxies = async (rows) => { calls++; return rows.map((x) => ({ ...x, ok: false, code, ...(code === 'PROFILE_PROXY_UNVERIFIED' ? { maybeChanged: true } : {}) })); };
    const { error } = console;
    console.error = () => {};
    try {
      const job = await done(w.jobs, (await w.ui.changeMany({ profileIds: ['a'] })).job.id);
      got[code] = [...rowsOf(job).a, Boolean(job.items[0].info?.retry), job.status];
    } finally {
      console.error = error;
    }
    assert.equal(calls, 1, code);
    six(got[code][1]);
    assert.equal((await w.ads.pickFreeProxies(3)).length, 3, 'no hold left');
  }
  assert.deepEqual(got.PROFILE_PROXY_UNVERIFIED, ['unknown', 'Chưa rõ', false, 'done']);
  assert.deepEqual(got.PROFILE_STATE_UNREADABLE, ['error', 'Chưa kiểm được: thử lại', true, 'failed']);
  assert.deepEqual(got.DUPLICATE_PROFILE.slice(0, 2), ['error', 'Profile bị trùng: chưa đổi']);
  assert.deepEqual(got.DUPLICATE_PROXY.slice(0, 2), ['error', 'Proxy bị trùng: chưa đổi']);
  assert.equal(got.UNEXPECTED[0], 'error');
  for (const text of Object.values(CHANGE_TEXT)) six(text);
});

test('change-many: a write that timed out is sent once and left unknown', async () => {
  const w = world({ fail: { 'update-browser': () => new AdsCliError('update-browser', 'timed out', { timedOut: true }) } });
  const { error } = console;
  console.error = () => {};
  try {
    const job = await done(w.jobs, (await w.ui.changeMany({ profileIds: ['a'] })).job.id);
    assert.deepEqual(rowsOf(job).a, ['unknown', 'Chưa rõ']);
  } finally {
    console.error = error;
  }
  assert.equal(w.ads.sent('update-browser').length, 1);
});

test('change-many: a whole call that breaks unexpectedly leaves its rows unknown', async () => {
  const w = world();
  w.ads.changeProfileProxies = async () => { throw new Error('boom'); };
  const { error } = console;
  console.error = () => {};
  try {
    const job = await done(w.jobs, (await w.ui.changeMany({ profileIds: ['a', 'b'] })).job.id);
    assert.deepEqual(Object.values(rowsOf(job)).map((x) => x[0]), ['unknown', 'unknown']);
    assert.ok(job.items.every((it) => it.sent), 'marked as sent before the call');
  } finally {
    console.error = error;
  }
});

// ---- the first grading of the server part (2026-12-04) ---------------------------------------------------------------

const hush = async (fn) => {
  const { error, warn } = console;
  console.error = console.warn = () => {};
  try {
    return await fn();
  } finally {
    Object.assign(console, { error, warn });
  }
};
const retryOf = (job) => job.items.map((it) => Boolean(it.info?.retry));

test('change-many: a whole call refused before any write gives rows that failed and may be asked again, not unknown', async () => {
  const w = world();
  w.ads.changeProfileProxies = async () => { throw new ProxyBookError('PROXY_READ_FAILED', 'x'); };
  const job = await done(w.jobs, (await w.ui.changeMany({ profileIds: ['a', 'b'] })).job.id);
  assert.deepEqual(Object.values(rowsOf(job)), Array(2).fill(['error', 'Chưa đọc được AdsPower: thử lại']));
  assert.deepEqual(retryOf(job), [true, true]);
});

test('change-many: a row whose open state could not be read may be asked again; a refused one may not', async () => {
  const w = world();
  w.ads.changeProfileProxies = async (rows) => rows.map((x, i) => ({ ...x, ok: false, code: i ? 'PROFILE_OPEN' : 'PROFILE_STATE_UNREADABLE' }));
  const job = await done(w.jobs, (await w.ui.changeMany({ profileIds: ['a', 'b'] })).job.id);
  assert.deepEqual(retryOf(job), [true, false]);
});

test('change-many: an error of one row keeps its own words, and the other rows go on', async () => {
  const w = world({ planMs: 0, reachOf: async (p) => (p.id === '4' ? { ok: false, why: 'x' } : { ok: true }) });
  const pick = w.ads.pickFreeProxies.bind(w.ads);
  let broken = false;
  w.ads.pickFreeProxies = (n, o) => { if (broken) throw new ProxyBookError('PROXY_READ_FAILED', 'x'); return pick(n, o); };
  const release = w.ads.releaseProxies.bind(w.ads);
  w.ads.releaseProxies = (ids) => { broken ||= ids.includes('4'); return release(ids); }; // from the replacement of 4 on
  const job = await hush(async () => done(w.jobs, (await w.ui.changeMany({ profileIds: ['a', 'b'] })).job.id));
  assert.deepEqual(rowsOf(job).a, ['error', 'Chưa đọc được AdsPower: thử lại']);
  assert.equal(rowsOf(job).b[0], 'done');
});

/** 60 profiles onto 60 free proxies: two lots (50 and 10). */
function lots(extra = {}) {
  const n = 60;
  const proxies = Array.from({ length: n * 2 }, (_, i) => saved(i + 100, 'VN', { profile_count: i < n ? '1' : '0' }));
  const owners = Array.from({ length: n }, (_, i) => ({ profile_id: `q${i}`, profile_no: String(i + 1), name: `q${i}@x.com`, ip_country: 'vn', user_proxy_config: configOf(proxies[i]) }));
  const w = world({ proxies, profiles: owners, tags: {}, ...extra });
  return { w, body: { profileIds: owners.map((o) => o.profile_id) } };
}

test('change-many: a lot that breaks leaves every row with the words of its own end, and the next lot still runs', async () => {
  const { w, body } = lots();
  const sizes = [];
  w.ads.changeProfileProxies = async (rows) => {
    sizes.push(rows.length);
    if (sizes.length === 1) throw new Error('boom');
    return rows.map((x) => ({ ...x, ok: true, changed: true }));
  };
  const job = await hush(async () => done(w.jobs, (await w.ui.changeMany(body)).job.id));
  assert.deepEqual(sizes, [50, 10]);
  assert.deepEqual(job.items.map((it) => it.status), [...Array(50).fill('unknown'), ...Array(10).fill('done')]);
  assert.ok(job.items.every((it) => it.detail && it.detail !== 'thử kết nối proxy' && it.detail !== 'đổi proxy'));
});

test('change-many: when the run itself breaks, no row keeps old words or none', async () => {
  const broken = lots();
  let tick = 0;
  const base = broken.w.jobs.context.bind(broken.w.jobs);
  broken.w.jobs.context = (job) => { const ctx = base(job); return { ...ctx, checkCancel: () => { if (++tick === 3) throw new TypeError('boom'); ctx.checkCancel(); } }; };
  const job = await hush(async () => done(broken.w.jobs, (await broken.w.ui.changeMany(broken.body)).job.id));
  assert.ok(job.items.every((it) => it.status === 'error' && it.detail === 'Lỗi máy chủ, xem log'), JSON.stringify(job.items.slice(0, 4)));

});

test('change-many: cancelled while testing, the rows say they were not changed', async () => {
  let release = null;
  let first = true;
  const w = world({ planMs: 0, reachOf: () => (first ? new Promise((r) => (release = r)) : Promise.resolve({ ok: true })) });
  const { job } = await w.ui.changeMany({ profileIds: ['a', 'b'] });
  while (!release) await new Promise((r) => setTimeout(r, 2));
  w.jobs.cancel(job.id);
  first = false;
  release({ ok: true });
  const end = await done(w.jobs, job.id);
  assert.deepEqual(Object.values(rowsOf(end)), Array(2).fill(['cancelled', 'Đã hủy: chưa đổi']));
  assert.deepEqual(writes(w.ads), []);
});

test('change-many: a vault that cannot be written does not turn a change into an unknown one', async () => {
  const w = world({ accounts: [{ email: 'a@x.com', profileId: 'a', proxyId: '1' }] });
  w.store.setProxy = () => { throw new Error('disk'); };
  const job = await hush(async () => done(w.jobs, (await w.ui.changeMany({ profileIds: ['a'] })).job.id));
  assert.deepEqual(rowsOf(job).a, ['warn', 'Đã đổi, chưa ghi kho']);
});

test('tags-many: a proxy that was sent and is not in the answer is unknown, not done', async () => {
  const w = world({ tags: {} });
  w.ads.setProxyTagsMany = async (ids) => [{ proxyId: ids[0], ok: true, tags: ['x'] }];
  const r = await w.ui.tagMany({ proxyIds: ['4', '6'], add: 'x' });
  assert.deepEqual(r.results, [{ proxyId: '4', ok: true }, { proxyId: '6', ok: false, error: 'Chưa rõ' }]);
});

test('the code of a question dies after ten minutes', async () => {
  const w = world();
  let t = 1000;
  const batch = createProxyBatch({ ads: w.ads, jobs: { claims: new Map(), create: (spec) => spec }, monitor: w.monitor, call: (f) => f(), reachOf: async () => ({ ok: true }), now: () => t });
  const body = { profileIds: ['a', 'b', 'c'] };
  const q = await batch.changeMany(body);
  t += 10 * 60_000 + 1;
  const late = await batch.changeMany({ ...body, acceptCountryChange: true, confirm: q.confirm });
  assert.ok(late.ask && !late.job, JSON.stringify(late));
  t += 10 * 60_000 - 1;
  assert.ok((await batch.changeMany({ ...body, acceptCountryChange: true, confirm: late.confirm })).job);
});

test('AdsPower lists that take too long: a short refusal, and no job is made afterwards', async () => {
  const w = world();
  let made = 0;
  const jobs = { claims: new Map(), create: () => made++ };
  const slow = { ...w.monitor };
  const list = w.ads.listProxies.bind(w.ads);
  const ads = { listProxies: async () => { await new Promise((r) => setTimeout(r, 60)); return list(); } };
  const real = createProxyBatch({ ads, jobs, monitor: slow, call: (f) => f(), requestMs: 20 });
  await refused(real.changeMany({ profileIds: ['a'] }), 504, /^AdsPower chậm: thử lại$/);
  let t = 0;
  const clocked = createProxyBatch({ ads: w.ads, jobs, monitor: slow, reachOf: async () => ({ ok: true }), now: () => t, requestMs: 90_000, call: async (f) => { const out = await f(); t += 100_000; return out; } });
  await refused(clocked.changeMany({ profileIds: ['a'] }), 504, /AdsPower chậm/);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(made, 0);
});

test('this machine and carrier or site-local networks are refused too', () => {
  for (const line of ['foo.localhost:80', 'localhost.localdomain:80', 'a.b.localhost:80', 'ip6-localhost:80']) assert.throws(() => readList(line), /địa chỉ máy này/, line);
  for (const host of ['100.64.0.1', '100.127.255.254', 'fec0::1', 'feff::1', 'foo.localhost', 'localhost.localdomain']) assert.ok(isPrivateAddress(host), host);
  for (const host of ['100.63.255.255', '100.128.0.1', 'localhost.example.com', 'mylocalhost.com', 'ff02::1']) assert.ok(!isPrivateAddress(host), host);
});

test('change-many: an answer that cannot be read breaks its own lot only', async () => {
  const { w, body } = lots();
  let calls = 0;
  w.ads.changeProfileProxies = async (rows) => (++calls === 1 ? null : rows.map((x) => ({ ...x, ok: true, changed: true })));
  const job = await hush(async () => done(w.jobs, (await w.ui.changeMany(body)).job.id));
  assert.equal(calls, 2);
  assert.deepEqual(job.items.map((it) => it.status), [...Array(50).fill('unknown'), ...Array(10).fill('done')]);
  assert.deepEqual(job.result, { failed: 0, unknown: 50 }, 'the rows of the broken lot are counted');
});

test('change-many: free proxies left out only by an OLD failure are tested when used, not reported as "Hết proxy trống"; a young failure still keeps one out', async () => {
  const lost = (id, at) => ({ id: String(id), host: `p${id}.example`, port: `80${id}`, kind: 'lost', at });
  const mk = (ageMs, reachOf) => {
    const clock = Date.now();
    const health = createProxyHealth({ reach: reachOf, gapMs: 0, now: () => clock });
    health.load([4, 5, 6].map((id) => lost(id, clock - ageMs))); // every free proxy of the world failed `ageMs` ago
    return world({ health, reachOf });
  };
  const tested = [];
  const reachOf = async (p) => { tested.push(p.host); return { ok: true, ms: 1 }; };
  const old = mk(RETEST_AFTER_MS + 60_000, reachOf);
  const r = await old.ui.changeMany({ profileIds: ['a'] });
  const job = await done(old.jobs, r.job.id);
  assert.equal(job.status, 'done', JSON.stringify(rowsOf(job)));
  assert.ok(tested.length > 0, 'the old failure was tested again, for real');
  assert.match(['p4.example', 'p6.example'].join(), new RegExp(old.ads.hostOf('a')), 'and the row moved to one of the free proxies');
  // a young failure is still believed: nothing is tested and the batch says what is missing
  tested.length = 0;
  const young = mk(30_000, reachOf);
  await assert.rejects(young.ui.changeMany({ profileIds: ['a'] }), (e) => e instanceof HttpError && /Thiếu/.test(e.message));
  assert.deepEqual(tested, []);
});
