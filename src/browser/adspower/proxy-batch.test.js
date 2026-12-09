// setProxyTagsMany and changeProfileProxies, against a fake API: read counts, validation, isolation. Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { AdsPower, CHANGE_MAX, SNAPSHOT_MAX_AGE_MS, LINES_MAX, ProxyBookError, ProxyHolds, TAGS_MAX } from './index.js';
import { digest, ofProxy } from './proxy-country.js';

// Every login holds "zz": the scans look for nothing else.
const proxy = (id) => ({ proxy_id: String(id), type: 'http', host: 'gw.example', port: String(8000 + id), user: `zzUSER${id}`, password: `zzPASS${id}-9f8e`, remark: '', profile_count: '0', proxy_tags: [] });
const configOf = (p) => ({ proxy_host: p.host, proxy_port: p.port, proxy_user: p.user, proxy_password: p.password });
let ports = 48000;

class FakeAds extends AdsPower {
  calls = [];
  open = new Set();
  constructor({ n = 12, countries = {}, profileCount = 10, realistic = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-batch-'));
    super({ apiKey: 'zzKEY', testApiKey: 'zzTKEY', cliPath: 'unused', port: ports++, minGapMs: 0, slowGapMs: 0, testProxyIds: [], proxyHolds: new ProxyHolds(),
      proxyCountryFile: path.join(dir, 'proxy-country.json'), proxyMetaFile: path.join(dir, 'proxy-meta.json'),
      kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'n.json') });
    // proxies 1..profileCount are on profiles p1..; the others are free.
    this.proxies = Array.from({ length: n }, (_, i) => proxy(i + 1));
    this.profiles = Array.from({ length: profileCount }, (_, i) => ({ profile_id: `p${i + 1}`, name: `TEST-p${i + 1}`, ip_country: 'vn', user_proxy_config: configOf(this.proxies[i]) }));
    if (realistic) { // AdsPower's own use fields, kept up to date by update-browser
      for (const q of this.proxies) { q.profile_count = '0'; q.related_profile_no = []; }
      this.profiles.forEach((p, i) => { p.profile_no = String(i + 1); this.proxies[i].profile_count = '1'; this.proxies[i].related_profile_no = [String(i + 1)]; });
    }
    this.realistic = realistic;
    this.dir = dir;
    this.fail = {};
    fs.writeFileSync(this.cfg.proxyCountryFile, JSON.stringify({ proxies: Object.fromEntries(this.proxies.map((p) => [p.proxy_id, { country: countries[p.proxy_id] ?? 'VN', measuredAt: new Date().toISOString(), endpoint: digest(ofProxy(p)) }])) }));
  }
  async assertAccount(a) { return a; }
  async call(command, params, options) {
    this.calls.push([command, structuredClone(params), options?.account]);
    await new Promise((r) => setImmediate(r));
    const thrown = this.fail[command]?.(params);
    if (thrown) throw thrown;
    if (command === 'get-proxy-list') return { list: structuredClone(this.proxies) };
    if (command === 'get-browser-list') return { list: structuredClone(this.profiles) };
    if (command === 'get-browser-active') return { status: this.open.has(params.profile_id) ? 'Active' : 'Inactive' };
    if (command === 'update-browser') {
      const profile = this.profiles.find((p) => p.profile_id === params.profile_id);
      const to = this.proxies.find((p) => p.proxy_id === params.proxyid);
      if (this.realistic) {
        for (const q of this.proxies) {
          const ep = (x) => `${x.host} ${x.port} ${x.user}`;
          if (ep(q) === `${profile.user_proxy_config.proxy_host} ${profile.user_proxy_config.proxy_port} ${profile.user_proxy_config.proxy_user}`) { q.profile_count = String(Number(q.profile_count) - 1); q.related_profile_no = q.related_profile_no.filter((x) => x !== profile.profile_no); }
          if (ep(q) === ep(to)) { q.profile_count = String(Number(q.profile_count) + 1); q.related_profile_no = [...q.related_profile_no, profile.profile_no]; }
        }
      }
      profile.user_proxy_config = configOf(to);
      return {};
    }
    return {};
  }
  count(command) { return this.calls.filter(([c]) => c === command).length; }
  sent(command) { return this.calls.filter(([c]) => c === command).map(([, p]) => p); }
  meta() { try { return JSON.parse(fs.readFileSync(this.cfg.proxyMetaFile, 'utf8')).proxies; } catch { return {}; } }
  files() { return fs.readdirSync(this.dir).map((f) => fs.readFileSync(path.join(this.dir, f), 'utf8')).join('\n'); }
}

const SECRET = /zz(user|pass)|9f8e/i;
const clean = (ads, ...things) => {
  for (const t of things) assert.doesNotMatch(inspect(t, { depth: 10, breakLength: Infinity }) + JSON.stringify(t), SECRET);
  assert.doesNotMatch(ads.files(), SECRET);
};
const fails = async (promise, code) => {
  const err = await promise.then((v) => assert.fail(`expected ${code}, got ${JSON.stringify(v)}`), (e) => e);
  assert.ok(err instanceof ProxyBookError, inspect(err));
  assert.equal(err.code, code, err.message);
  return err;
};

// ---- setProxyTagsMany ---------------------------------------------------------

test('setProxyTagsMany: ONE proxy-list read for 1 and for 10 proxies, no profile-list read, one write', async () => {
  for (const n of [1, 10]) {
    const ads = new FakeAds();
    const ids = Array.from({ length: n }, (_, i) => i + 1);
    const out = await ads.setProxyTagsMany(ids, { add: ['eu'] });
    assert.equal(out.length, n);
    assert.ok(out.every((r) => r.ok && r.tags.join() === 'eu'));
    assert.deepEqual(ads.calls.map(([c]) => c), ['get-proxy-list']);
    assert.equal(Object.keys(ads.meta()).length, n);
  }
});

test('setProxyTagsMany: adds, removes, keeps the other tags, order of the input, repeats once', async () => {
  const ads = new FakeAds();
  await ads.setProxyTags('2', ['a', 'b']);
  const out = await ads.setProxyTagsMany([3, '2', 3, '99'], { add: ['c'], remove: ['a'] });
  assert.deepEqual(out, [{ proxyId: '3', ok: true, tags: ['c'] }, { proxyId: '2', ok: true, tags: ['b', 'c'] }, { proxyId: '99', ok: false, code: 'not-found' }]);
  clean(ads, out);
});

test('setProxyTagsMany: a proxy that would pass the tag cap is left as it was, the others go on', async () => {
  const ads = new FakeAds();
  await ads.setProxyTags('1', Array.from({ length: TAGS_MAX }, (_, i) => `t${i}`));
  const out = await ads.setProxyTagsMany([1, 2], { add: ['x'] });
  assert.deepEqual(out, [{ proxyId: '1', ok: false, code: 'too-many-tags' }, { proxyId: '2', ok: true, tags: ['x'] }]);
  assert.equal((await ads.setProxyTagsMany([1], { remove: ['t0'], add: ['x'] }))[0].tags.length, TAGS_MAX);
});

test('setProxyTagsMany: every bad input sends nothing (0 ads calls)', async () => {
  const ads = new FakeAds();
  const sparse = [1, 2]; sparse[3] = 4;
  for (const bad of [[], undefined, null, 'x', sparse, [0], [-1], [1.5], ['a'], ['1,2'], [{}], [1, null], [' 1']]) {
    await fails(ads.setProxyTagsMany(bad, { add: ['x'] }), 'PROXY_LIST_INVALID');
  }
  await fails(ads.setProxyTagsMany(Array.from({ length: LINES_MAX + 1 }, (_, i) => i + 1), { add: ['x'] }), 'PROXY_LIST_TOO_LONG');
  for (const opts of [{}, { add: [] }, { add: 'x' }, { add: [1] }, { add: [''] }, { add: ['  '] }, { add: ['a\nb'] }, { add: ['x'.repeat(31)] },
    { add: Array.from({ length: 11 }, (_, i) => `t${i}`) }, { remove: [null] }, { add: ['a'], remove: ['a'] }]) {
    await fails(ads.setProxyTagsMany([1], opts), 'PROXY_TAG_INVALID');
  }
  assert.equal(ads.calls.length, 0);
});

test('setProxyTagsMany: a tag that is a proxy password is refused after the one read, nothing is written', async () => {
  const ads = new FakeAds();
  const err = await fails(ads.setProxyTagsMany([1, 2], { add: ['ok', 'zzPASS2-9f8e'] }), 'PROXY_SECRET_IN_TEXT');
  clean(ads, err);
  assert.deepEqual(ads.calls.map(([c]) => c), ['get-proxy-list']);
  assert.deepEqual(ads.meta(), {});
});

test('setProxyTagsMany: two calls at once lose no update', async () => {
  const ads = new FakeAds();
  await Promise.all([
    ads.setProxyTagsMany([1, 2, 3], { add: ['a'] }),
    ads.setProxyTagsMany([2, 3, 4], { add: ['b'] }),
    ads.setProxyTags('3', ['c']),
    ads.setProxyTagsMany([3], { add: ['d'] }),
  ]);
  const tags = Object.fromEntries((await ads.listProxies()).map((p) => [p.proxyId, p.tags]));
  assert.deepEqual(tags['1'], ['a']);
  assert.deepEqual(tags['2'].sort(), ['a', 'b']);
  assert.deepEqual([...tags['3']].sort(), ['c', 'd']); // the single setProxyTags('3', ['c']) replaces what the two batches wrote before it
  assert.deepEqual(tags['4'], ['b']);
});

test('setProxyTags runs in the same turn as the batch: a write started second waits for the first', async () => {
  const ads = new FakeAds();
  const order = [];
  await Promise.all([
    ads.setProxyTagsMany([1], { add: ['a'] }).then(() => order.push('many')),
    ads.setProxyTags('2', ['b']).then(() => order.push('one')),
  ]);
  assert.deepEqual(order, ['many', 'one']);
  const reads = ads.calls.map(([c]) => c);
  assert.deepEqual(reads, ['get-proxy-list', 'get-proxy-list'], 'second read starts after the first call ended');
});

// ---- changeProfileProxies -----------------------------------------------------

const rowsFor = (n) => Array.from({ length: n }, (_, i) => ({ profileId: `p${i + 1}`, proxyId: String(11 + i) })); // p_i -> free proxy

test('changeProfileProxies: ONE proxy-list and ONE profile-list read for 1 and for 2 rows; per row only get-browser-active and update-browser', async () => {
  for (const n of [1, 2]) {
    const ads = new FakeAds({ n: 12, profileCount: 10 });
    const out = await ads.changeProfileProxies(rowsFor(n));
    assert.equal(out.length, n);
    assert.equal(ads.count('get-proxy-list'), 1);
    assert.equal(ads.count('get-browser-list'), 1);
    assert.equal(ads.count('get-browser-active'), 2 * out.filter((r) => r.changed).length);
  }
});

test('changeProfileProxies: N=10 rows cost 1 + 1 list reads (a loop of changeProfileProxy costs 10 + 10)', async () => {
  const mk = () => new FakeAds({ n: 22, profileCount: 10 });
  const rows = Array.from({ length: 10 }, (_, i) => ({ profileId: `p${i + 1}`, proxyId: String(11 + i) }));
  const ads = mk();
  const out = await ads.changeProfileProxies(rows);
  assert.deepEqual(out.map((r) => [r.ok, r.changed]), Array(10).fill([true, true]));
  assert.equal(ads.count('get-proxy-list'), 1);
  assert.equal(ads.count('get-browser-list'), 1);
  assert.equal(ads.count('get-browser-active'), 20);
  assert.equal(ads.count('update-browser'), 10);
  assert.deepEqual(ads.sent('update-browser')[0], { proxyid: '11', profile_id: 'p1' });
  const loop = mk();
  for (const r of rows) await loop.changeProfileProxy(r.profileId, r.proxyId);
  assert.equal(loop.count('get-proxy-list'), 10);
  assert.equal(loop.count('get-browser-list'), 10);
  clean(ads, out);
});

test('changeProfileProxies: every bad input sends nothing (0 ads calls)', async () => {
  const ads = new FakeAds();
  const sparse = [{ profileId: 'p1', proxyId: '11' }]; sparse[2] = { profileId: 'p2', proxyId: '12' };
  const good = { profileId: 'p1', proxyId: '11' };
  for (const bad of [[], undefined, null, 'x', {}, sparse, [null], [1], [{}], [{ profileId: 'p1' }], [{ proxyId: '1' }], [{ profileId: 'p 1', proxyId: '1' }],
    [{ profileId: 'p1', proxyId: ['1'] }], [{ profileId: 'p1', proxyId: 1.5 }], [good, null]]) {
    await fails(ads.changeProfileProxies(bad), 'PROXY_LIST_INVALID');
  }
  await fails(ads.changeProfileProxies(Array.from({ length: CHANGE_MAX + 1 }, (_, i) => ({ profileId: `q${i}`, proxyId: String(i + 1) }))), 'PROXY_LIST_TOO_LONG');
  assert.equal(ads.calls.length, 0);
});

test('changeProfileProxies: a failing row does not stop the others; each guard of the single function gives its code', async () => {
  const ads = new FakeAds({ n: 14, profileCount: 10, countries: { 14: 'US' } });
  ads.open.add('p2');
  const out = await ads.changeProfileProxies([
    { profileId: 'p1', proxyId: '11' },            // ok
    { profileId: 'p2', proxyId: '12' },            // open
    { profileId: 'nobody', proxyId: '8' },         // profile not found
    { profileId: 'p3', proxyId: '99' },            // proxy not found
    { profileId: 'p4', proxyId: '5' },             // in use by p5
    { profileId: 'p5', proxyId: '14' },            // other country -> warning only
    { profileId: 'p6', proxyId: '6' },             // already on it
    { profileId: 'p7', proxyId: '13', acceptCountryChange: true }, // ok
  ]);
  assert.deepEqual(out.map((r) => r.ok ? (r.changed ? 'changed' : r.warning ? 'warning' : 'same') : r.code),
    ['changed', 'PROFILE_OPEN', 'PROFILE_NOT_FOUND', 'PROXY_NOT_FOUND', 'PROXY_IN_USE', 'warning', 'same', 'changed']);
  assert.deepEqual(out[5].warning, { from: 'VN', to: 'US' });
  assert.deepEqual(ads.sent('update-browser'), [{ proxyid: '11', profile_id: 'p1' }, { proxyid: '13', profile_id: 'p7' }]);
  clean(ads, out);
});

test('changeProfileProxies: acceptCountryChange is a boolean or absent; anything else refuses the whole call with 0 ads calls', async () => {
  const ads = new FakeAds({ n: 14, countries: { 13: 'US', 14: 'US' } });
  for (const bad of ['true', 'false', 'yes', 1, 0, null, {}]) {
    await fails(ads.changeProfileProxies([{ profileId: 'p2', proxyId: '14', acceptCountryChange: true }, { profileId: 'p1', proxyId: '13', acceptCountryChange: bad }]), 'PROXY_LIST_INVALID');
  }
  assert.equal(ads.calls.length, 0);
  const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '13', acceptCountryChange: false }, { profileId: 'p2', proxyId: '14', acceptCountryChange: true }]);
  assert.deepEqual(out.map((r) => [r.ok, r.changed]), [[true, false], [true, true]]);
  assert.equal(ads.count('update-browser'), 1);
});

test('changeProfileProxies: a proxy without a measured country gives PROXY_COUNTRY_UNMEASURED', async () => {
  const ads = new FakeAds({ n: 13 });
  fs.writeFileSync(ads.cfg.proxyCountryFile, JSON.stringify({ proxies: {} }));
  const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '12', acceptCountryChange: true }]);
  assert.deepEqual(out.map((r) => r.code), ['PROXY_COUNTRY_UNMEASURED']);
  assert.equal(ads.count('update-browser'), 0);
});

test('changeProfileProxies: a profile that opens between the check and the write gives PROFILE_OPEN, the next row still goes', async () => {
  const ads = new FakeAds({ n: 13 });
  let asked = 0;
  ads.fail['get-browser-active'] = (params) => { if (params.profile_id === 'p2' && ++asked === 2) ads.open.add('p2'); };
  const out = await ads.changeProfileProxies([{ profileId: 'p2', proxyId: '11' }, { profileId: 'p1', proxyId: '12' }]);
  assert.deepEqual(out.map((r) => r.code ?? 'ok'), ['PROFILE_OPEN', 'ok']);
  assert.deepEqual(ads.sent('update-browser'), [{ proxyid: '12', profile_id: 'p1' }]);
});

test('changeProfileProxies: the write failing, or an unknown error, is that row only and carries no login', async () => {
  const ads = new FakeAds({ n: 13 });
  ads.fail['update-browser'] = (params) => (params.profile_id === 'p1' ? new Error(`boom ${JSON.stringify(params)} zzPASS1-9f8e`) : null);
  ads.fail['get-browser-active'] = (params) => (params.profile_id === 'p2' ? new Error('zzUSER2 gw.example') : null);
  const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }, { profileId: 'p2', proxyId: '12' }, { profileId: 'p3', proxyId: '13' }]);
  assert.deepEqual(out.map((r) => r.code), ['PROFILE_PROXY_FAILED', 'PROFILE_STATE_UNREADABLE', undefined]);
  assert.equal(out[2].ok, true);
  clean(ads, out);
  assert.equal((await ads.pickFreeProxies(1)).length, 1, 'a failed row holds nothing back');
});

test('changeProfileProxies: the later of two rows on one proxy or one profile is refused with nothing sent for it', async () => {
  const ads = new FakeAds({ n: 14 });
  const out = await ads.changeProfileProxies([
    { profileId: 'p1', proxyId: '11' },
    { profileId: 'p2', proxyId: '11' },   // same proxy
    { profileId: 'p1', proxyId: '12' },   // same profile
    { profileId: 'p3', proxyId: '13' },
  ]);
  assert.deepEqual(out.map((r) => r.ok ? 'changed' : r.code), ['changed', 'DUPLICATE_PROXY', 'DUPLICATE_PROFILE', 'changed']);
  assert.deepEqual(ads.sent('update-browser').map((p) => p.profile_id), ['p1', 'p3']);
  assert.equal(ads.sent('get-browser-active').filter((p) => p.profile_id === 'p2').length, 0);
});

test('changeProfileProxies: a proxy a pick holds is in use, and the batch holds nothing afterwards', async () => {
  const ads = new FakeAds({ n: 13 });
  const picked = await ads.pickFreeProxies(1); // proxy 11
  const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: picked[0].proxyId }, { profileId: 'p2', proxyId: '12' }]);
  assert.deepEqual(out.map((r) => r.code ?? 'ok'), ['PROXY_IN_USE', 'ok']);
  ads.releaseProxies([picked[0].proxyId]);
  assert.equal((await ads.changeProfileProxy('p1', '11')).changed, true);
});

test('changeProfileProxies: mayShare moves rows onto a proxy another profile is on, two rows to one proxy too; without it PROXY_IN_USE', async () => {
  const rows = [{ profileId: 'p1', proxyId: '3' }, { profileId: 'p2', proxyId: '3' }]; // proxy 3 has p3 on it
  const ads = new FakeAds({ n: 12, realistic: true });
  assert.deepEqual((await ads.changeProfileProxies(rows, { mayShare: () => true })).map((r) => r.code ?? r.changed), [true, true]);
  assert.deepEqual(ads.sent('update-browser').map((p) => [p.profile_id, p.proxyid]), [['p1', '3'], ['p2', '3']]);
  const without = new FakeAds({ n: 12, realistic: true });
  assert.deepEqual((await without.changeProfileProxies(rows)).map((r) => r.code), ['PROXY_IN_USE', 'DUPLICATE_PROXY']);
  assert.equal(without.count('update-browser'), 0);
});

test('changeProfileProxies: the account asked keys every command', async () => {
  const ads = new FakeAds({ n: 12 });
  await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }], { account: 'test' });
  assert.deepEqual([...new Set(ads.calls.map((c) => c[2]))], ['test']);
});

test('changeProfileProxies: a read that fails gives PROXY_READ_FAILED and writes nothing', async () => {
  const ads = new FakeAds({ n: 12 });
  ads.fail['get-browser-list'] = () => new Error('zzPASS1-9f8e');
  const err = await fails(ads.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }]), 'PROXY_READ_FAILED');
  clean(ads, err);
  assert.equal(ads.count('update-browser'), 0);
});

// ---- unknown outcomes ----------------------------------------------------------

const timedOut = () => Object.assign(new Error('timed out zzPASS1-9f8e'), { timedOut: true });

test('an update-browser timeout is PROFILE_PROXY_UNVERIFIED + maybeChanged in the batch; a refusal is PROFILE_PROXY_FAILED without the flag; never retried', async () => {
  const ads = new FakeAds({ n: 14 });
  ads.fail['update-browser'] = (params) => (params.profile_id === 'p1' ? timedOut() : params.profile_id === 'p2' ? new Error('refused') : null);
  const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }, { profileId: 'p2', proxyId: '12' }, { profileId: 'p3', proxyId: '13' }]);
  assert.deepEqual(out.map((r) => [r.code ?? 'ok', r.maybeChanged]), [['PROFILE_PROXY_UNVERIFIED', true], ['PROFILE_PROXY_FAILED', undefined], ['ok', undefined]]);
  assert.equal(ads.sent('update-browser').length, 3, 'one send per row, no retry');
  clean(ads, out);
});

test('changeProfileProxy (single): a timeout keeps the code callers know and adds maybeChanged', async () => {
  const ads = new FakeAds({ n: 12 });
  ads.fail['update-browser'] = () => timedOut();
  const err = await fails(ads.changeProfileProxy('p1', '11'), 'PROFILE_PROXY_FAILED');
  assert.equal(err.maybeChanged, true);
  ads.fail['update-browser'] = () => new Error('refused');
  assert.equal((await fails(ads.changeProfileProxy('p2', '12'), 'PROFILE_PROXY_FAILED')).maybeChanged, false);
  clean(ads, err);
});

test('a get-browser-active timeout is PROFILE_STATE_UNREADABLE in the batch (nothing written); the single function still lets it through', async () => {
  const ads = new FakeAds({ n: 12 });
  ads.fail['get-browser-active'] = () => timedOut();
  const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }]);
  assert.deepEqual(out.map((r) => r.code), ['PROFILE_STATE_UNREADABLE']);
  assert.equal(ads.count('update-browser'), 0);
  clean(ads, out);
  await assert.rejects(ads.changeProfileProxy('p1', '11'), (e) => !(e instanceof ProxyBookError) && e.timedOut === true);
});

// ---- the view of a long batch ----------------------------------------------------

const clock = () => { const c = { t: 0, now: () => c.t }; return c; };

test('N=10 on a fast clock reads 1 + 1; N=50 with 1 s per write reads a pair per 10 s window', async () => {
  for (const [n, pairs] of [[10, 1], [50, 5]]) {
    const ads = new FakeAds({ n: 120, profileCount: 60 });
    const c = clock();
    ads.fail['update-browser'] = () => { c.t += 1000; };
    const rows = Array.from({ length: n }, (_, i) => ({ profileId: `p${i + 1}`, proxyId: String(61 + i) }));
    const out = await ads.changeProfileProxies(rows, { now: c.now });
    assert.ok(out.every((r) => r.ok && r.changed));
    assert.equal(ads.count('get-proxy-list'), pairs, `N=${n}`);
    assert.equal(ads.count('get-browser-list'), pairs, `N=${n}`);
  }
  assert.equal(SNAPSHOT_MAX_AGE_MS, 10_000);
});

test('an old view is read again: a proxy deleted, or taken by someone else, since the first read is refused', async () => {
  const ads = new FakeAds({ n: 15 });
  const c = clock();
  ads.fail['update-browser'] = () => { // after the first write, another process acts and time passes
    if (c.t === 0) {
      ads.proxies = ads.proxies.filter((p) => p.proxy_id !== '13');
      ads.profiles.push({ profile_id: 'other', name: 'TEST-other', ip_country: 'vn', user_proxy_config: configOf(ads.proxies.find((p) => p.proxy_id === '14')) });
    }
    c.t += SNAPSHOT_MAX_AGE_MS + 1;
  };
  const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }, { profileId: 'p2', proxyId: '13' }, { profileId: 'p3', proxyId: '14' }, { profileId: 'p4', proxyId: '15' }], { now: c.now });
  assert.deepEqual(out.map((r) => r.code ?? 'ok'), ['ok', 'PROXY_NOT_FOUND', 'PROXY_IN_USE', 'ok']);
  assert.deepEqual(ads.sent('update-browser').map((p) => p.profile_id), ['p1', 'p4']);
  assert.equal(ads.count('get-proxy-list'), 2, 'one read again, not one per row');
});

test('a read again that fails gives that row PROXY_READ_FAILED, nothing sent for it', async () => {
  const ads = new FakeAds({ n: 13 });
  const c = clock();
  ads.fail['update-browser'] = () => { c.t += SNAPSHOT_MAX_AGE_MS + 1; ads.fail['get-proxy-list'] = () => new Error('zzPASS1-9f8e'); };
  const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }, { profileId: 'p2', proxyId: '12' }], { now: c.now });
  assert.deepEqual(out.map((r) => r.code ?? 'ok'), ['ok', 'PROXY_READ_FAILED']);
  assert.equal(ads.count('update-browser'), 1);
  clean(ads, out);
});

test('rows see each other: a proxy an earlier row freed is usable; after an unverified row its old place stays taken', async () => {
  const ads = new FakeAds({ n: 12 });
  const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }, { profileId: 'p2', proxyId: '1' }]);
  assert.deepEqual(out.map((r) => [r.ok, r.changed]), [[true, true], [true, true]]);
  const maybe = new FakeAds({ n: 12 });
  maybe.fail['update-browser'] = (params) => (params.profile_id === 'p1' ? timedOut() : null);
  const out2 = await maybe.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }, { profileId: 'p2', proxyId: '1' }]);
  assert.deepEqual(out2.map((r) => r.code ?? 'ok'), ['PROFILE_PROXY_UNVERIFIED', 'PROXY_IN_USE']);
});

test('the holds mark is taken BEFORE the read: a hold released while the lists are read still blocks', async () => {
  const ads = new FakeAds({ n: 12 });
  const [held] = await ads.pickFreeProxies(1); // 11
  ads.fail['get-browser-list'] = () => { ads.releaseProxies([held.proxyId]); };
  const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: held.proxyId }]);
  assert.deepEqual(out.map((r) => r.code), ['PROXY_IN_USE']);
});

test('the profile itself does not count as a user of the proxy it is asked to go to (profile list says proxyid = target, config says another)', async () => {
  const ads = new FakeAds({ n: 12 });
  ads.profiles[0].proxyid = '11';
  const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }]);
  assert.deepEqual(out.map((r) => [r.ok, r.changed]), [[true, true]]);
});

// ---- round 2: counts, overlay, clock -------------------------------------------------

test('with AdsPower use counts (profile_count, related_profile_no) a proxy an earlier row freed is usable, and the one it took is not', async () => {
  const ads = new FakeAds({ n: 12, realistic: true });
  const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }, { profileId: 'p2', proxyId: '1' }, { profileId: 'p3', proxyId: '2' }]);
  assert.deepEqual(out.map((r) => r.code ?? 'ok'), ['ok', 'ok', 'ok']);
  const single = new FakeAds({ n: 12, realistic: true });
  await fails(single.changeProfileProxy('p2', '1'), 'PROXY_IN_USE'); // the single function reads the list as it is: still p1's
});

/** Proxy 13 is the same endpoint as 11, saved twice. */
const withTwin = (ads) => {
  ads.proxies.push({ ...proxy(11), proxy_id: '13' });
  const cache = JSON.parse(fs.readFileSync(ads.cfg.proxyCountryFile, 'utf8'));
  cache.proxies['13'] = { country: 'VN', measuredAt: new Date().toISOString(), endpoint: digest(ofProxy(ads.proxies.at(-1))) };
  fs.writeFileSync(ads.cfg.proxyCountryFile, JSON.stringify(cache));
};

test('after an unverified row neither its old nor its new endpoint goes to another row, with or without a read again', async () => {
  for (const reread of [false, true]) {
    const ads = new FakeAds({ n: 12, realistic: true });
    withTwin(ads);
    const c = clock();
    ads.fail['update-browser'] = (params) => { if (reread) c.t += SNAPSHOT_MAX_AGE_MS + 1; return params.profile_id === 'p1' ? timedOut() : null; }; // the list never shows p1's write
    const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }, { profileId: 'p2', proxyId: '13' }, { profileId: 'p3', proxyId: '1' }], { now: c.now });
    assert.deepEqual(out.map((r) => r.code ?? 'ok'), ['PROFILE_PROXY_UNVERIFIED', 'PROXY_IN_USE', 'PROXY_IN_USE'], `reread ${reread}`);
    assert.equal(ads.count('get-proxy-list'), reread ? 2 : 1);
    assert.deepEqual(ads.sent('update-browser').map((p) => p.profile_id), ['p1']);
  }
});

test('a finished move is put back on a list read again that does not show it yet', async () => {
  const ads = new FakeAds({ n: 12, realistic: true });
  const c = clock();
  const lag = true;
  const snapshotLists = structuredClone([ads.proxies, ads.profiles]);
  ads.fail['update-browser'] = () => { c.t += SNAPSHOT_MAX_AGE_MS + 1; };
  ads.fail['get-proxy-list'] = () => { if (ads.sent('update-browser').length && lag) { ads.proxies = structuredClone(snapshotLists[0]); } };
  ads.fail['get-browser-list'] = () => { if (ads.sent('update-browser').length && lag) { ads.profiles = structuredClone(snapshotLists[1]); } };
  const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }, { profileId: 'p2', proxyId: '1' }], { now: c.now });
  assert.deepEqual(out.map((r) => r.code ?? 'ok'), ['ok', 'ok'], 'p1 left proxy 1 although the list read again still shows it there');
});

test('a clock that steps back does not freeze the view: a negative age is expired', async () => {
  const ads = new FakeAds({ n: 13 });
  const c = clock();
  c.t = 1_000_000;
  ads.fail['update-browser'] = () => { c.t = 0; };
  await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }, { profileId: 'p2', proxyId: '12' }], { now: c.now });
  assert.equal(ads.count('get-proxy-list'), 2);
});

test('a move the list read again already shows is not counted twice (a profile AdsPower counts but does not list keeps the proxy in use)', async () => {
  const ads = new FakeAds({ n: 12, realistic: true });
  ads.proxies[0].profile_count = '2';
  ads.proxies[0].related_profile_no = ['1']; // the count says two, the list of numbers names only p1
  const c = clock();
  ads.fail['update-browser'] = () => { c.t += SNAPSHOT_MAX_AGE_MS + 1; };
  const out = await ads.changeProfileProxies([{ profileId: 'p1', proxyId: '11' }, { profileId: 'p2', proxyId: '1' }], { now: c.now });
  assert.deepEqual(out.map((r) => r.code ?? 'ok'), ['ok', 'PROXY_IN_USE']);
});
