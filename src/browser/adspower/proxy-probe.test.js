// Probe profiles for a proxy's country (rule 1, second exception), against a fake API. Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower, ProbeError, PROBE_PREFIX } from './index.js';
import { COUNTRY_OPEN } from './proxy-country.js';
import { ProbeRegistry, assertDeletable, probeProxyCountry } from './proxy-probe.js';
import { FRESH_FORBIDDEN } from './new-profile-plan.js';

const PROXIES = [
  { proxy_id: '1', host: 'gw.example', port: '8001', user: 'alice', password: 'S3CRET-PASS' },
  { proxy_id: '2', host: 'gw.example', port: '8002', user: 'bob', password: 'S3CRET-PASS' },
  { proxy_id: '3', host: 'gw.example', port: '8003', user: 'carol' },
];
const configOf = (p) => ({ proxy_host: p.host, proxy_port: p.port, proxy_user: p.user });
const realProfile = (id, proxy, ipCountry = '') => ({ profile_id: id, name: `shop-${id}`, ip_country: ipCountry, user_proxy_config: configOf(proxy) });

/**
 * AdsPower in memory. hooks: during(profile, ads) runs inside the proxy check of an open; fail[command] throws;
 * stuck: close-browser leaves the browser open.
 */
class FakeAds extends AdsPower {
  calls = [];
  direct = [];
  open = new Set();
  made = 0;
  constructor({ profiles = [], country = 'vn', during = null, fail = {}, stuck = false, proxies = PROXIES } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-probe-'));
    super({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', minGapMs: 0, slowGapMs: 0, kernelBuild: () => '158.0.8127.37',
      proxyCountryFile: path.join(dir, 'proxy-country.json'), kernelSettingsFile: path.join(dir, 's.json'),
      kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'n.json'),
      resolveHost: async (host) => [{ address: host === 'inner.example' ? '127.0.0.1' : '192.0.2.10', family: 4 }] });
    Object.assign(this, { dir, proxies, profiles, country, during, fail, stuck });
  }
  closeAndConfirm(id) { return super.closeAndConfirm(id, { timeoutMs: 5 }); }
  async assertAccount(account) { return account; }
  async assertChromeKernelDownloaded() {}
  async call(command, params, options) {
    // The wrapper's own call() does the probe bookkeeping: run it, with the queue replaced by this fake.
    this.schedule = (_slow, fn) => { this.schedule = (_s, f) => f(); return this.answer(command, params, fn); };
    return super.call(command, params, options);
  }
  async answer(command, params) {
    this.calls.push([command, structuredClone(params)]);
    if (this.fail[command]) throw this.fail[command](params, this);
    if (command === 'get-proxy-list') return { list: this.proxies };
    if (command === 'get-browser-list') {
      const ids = params.profile_id;
      return { list: structuredClone(ids ? this.profiles.filter((p) => ids.includes(p.profile_id)) : this.profiles) };
    }
    if (command === 'create-browser') {
      const profile_id = `probe${++this.made}`;
      this.profiles.push({ profile_id, profile_no: String(700 + this.made), name: params.name, ip_country: '', last_open_time: '0', user_proxy_config: configOf(this.proxies.find((p) => p.proxy_id === params.proxyid)) });
      return { profile_id, profile_no: String(700 + this.made) };
    }
    if (command === 'open-browser') {
      this.open.add(params.profile_id);
      const profile = this.find(params.profile_id);
      profile.last_open_time = String(Math.floor(Date.now() / 1000));
      if (params.proxy_detection === '1' && this.country) profile.ip_country = this.country;
      await this.during?.(profile, this);
      return { ws: { puppeteer: 'ws://x' } };
    }
    if (command === 'close-browser') { if (!this.stuck) this.open.delete(params.profile_id); return {}; }
    if (command === 'get-browser-active') return { status: this.open.has(params.profile_id) ? 'Active' : 'Inactive' };
    if (command === 'get-opened-browser') return { list: [...this.open].map((user_id) => ({ user_id })) };
    if (command === 'delete-browser') { this.profiles = this.profiles.filter((p) => !params.profile_id.includes(p.profile_id)); return {}; }
    return {};
  }
  find(id) { return this.profiles.find((p) => p.profile_id === id); }
  sent(command) { return this.calls.filter(([c]) => c === command).map(([, p]) => p); }
  probe(id = '1', options = {}) { return this.probeProxyCountry(id, { timeoutMs: 20, pollMs: 2, ...options }); }
}

const fails = async (promise, code) => {
  const err = await promise.then(() => assert.fail(`expected ${code}`), (e) => e);
  assert.equal(err.code, code, err.message);
  return err;
};
/** A refusal keeps the probe: no delete was sent and the profile is still there. */
const kept = async (ads, code, promise = ads.probe()) => {
  const err = await fails(promise, code);
  assert.ok(err instanceof ProbeError, err.message);
  assert.deepEqual([err.profileId, err.probeDeleted, err.proxyId], ['probe1', false, '1']);
  assert.equal(ads.sent('delete-browser').length, 0);
  assert.ok(ads.find('probe1'));
  return err;
};

test('a probe: created empty on the proxy, opened once hidden with the proxy check, deleted at once, remembered', async () => {
  const ads = new FakeAds();
  const made = await ads.probe('2');
  assert.deepEqual([made.proxyId, made.country, made.source, made.probed, made.profileId], ['2', 'VN', 'open', true, 'probe1']);
  const [body] = ads.sent('create-browser');
  assert.deepEqual(Object.keys(body).sort(), ['fingerprint_config', 'group_id', 'name', 'proxyid']);
  assert.match(body.name, /^PROBE-p2-[0-9a-f]{6}$/);
  assert.equal(body.proxyid, '2');
  // rule 7: the kernel and the User-Agent are named and equal
  assert.deepEqual(body.fingerprint_config.browser_kernel_config, { type: 'chrome', version: 'ua_auto' });
  assert.deepEqual(body.fingerprint_config.random_ua.ua_version, ['158']);
  assert.deepEqual(ads.sent('open-browser'), [{ ...COUNTRY_OPEN, profile_id: 'probe1' }]);
  assert.equal(ads.sent('update-browser').length, 0);
  assert.deepEqual(ads.sent('delete-browser'), [{ profile_id: ['probe1'] }]);
  const order = ads.calls.map(([c]) => c);
  assert.ok(order.indexOf('close-browser') < order.indexOf('delete-browser'));
  assert.equal(ads.profiles.length, 0);
  assert.equal(ads.isFresh('probe1'), false);
  assert.ok(!fs.existsSync(path.join(ads.dir, 'l.jsonl')), 'a probe is not counted in the kernel ledger');
  assert.equal((await ads.proxyCountry('2')).country, 'VN');
  const again = await ads.probe('2');
  assert.deepEqual([again.probed, again.country, ads.made], [false, 'VN', 1]);
});

test('a measurement that fails after a good open still deletes the probe: no country, close error', async () => {
  const silent = new FakeAds({ country: '' });
  const err = await fails(silent.probe(), 'PROXY_COUNTRY_UNMEASURED');
  assert.deepEqual([err.profileId, err.probeDeleted, silent.profiles.length], ['probe1', true, 0]);
  // close-browser reports an error although the browser is gone
  const flaky = new FakeAds({ fail: { 'close-browser': (p, self) => { self.open.delete(p.profile_id); return new Error('close broke'); } } });
  assert.equal((await flaky.probe()).country, 'VN');
  assert.equal(flaky.profiles.length, 0);
});

test('refused: not a probe of this process, or not named like one, before AdsPower is asked anything', async () => {
  const ads = new FakeAds({ profiles: [{ ...realProfile('a', PROXIES[0], 'us'), name: 'PROBE-p1-000000' }] });
  const registry = new ProbeRegistry();
  await fails(assertDeletable(ads, registry, 'a'), 'PROBE_NOT_OURS');
  registry.add('a', { name: 'shop-a', account: 'real', endpoint: 'x' });
  registry.note('open-browser', { ...COUNTRY_OPEN, profile_id: 'a' });
  await fails(assertDeletable(ads, registry, 'a'), 'PROBE_NAME');
  assert.equal(ads.calls.length, 0);
});

test('refused: the name no longer starts as it was created', async () => {
  const ads = new FakeAds({ during: (p) => { p.name = 'shop-9'; } });
  await kept(ads, 'PROBE_NAME');
});

for (const field of ['username', 'domain_name', 'platform', 'remark']) {
  test(`refused: the profile is no longer empty (${field})`, async () => {
    const ads = new FakeAds({ during: (p) => { p[field] = 'x'; } });
    await kept(ads, 'PROBE_NOT_EMPTY');
  });
}

test('refused: the profile is no longer on the proxy it was created on', async () => {
  const ads = new FakeAds({ during: (p) => { p.user_proxy_config = configOf(PROXIES[2]); p.ip_country = ''; } , country: '' });
  await kept(ads, 'PROBE_NOT_EMPTY');
});

for (const [what, write] of [
  ['an update', (ads, id) => ads.updateProfile(id, { name: 'PROBE-x' })],
  ['a raw command', (ads, id) => ads.call('update-browser', { profile_id: id, remark: '' })],
  ['the direct fingerprint update', (ads, id) => ads.writeLanguages(id, { language: ['vi-VN'], language_switch: '0', page_language_switch: '1' })],
]) {
  test(`refused: something was written after the create (${what})`, async () => {
    const real = globalThis.fetch;
    globalThis.fetch = async () => ({ status: 200, text: async () => '{"code":0,"data":{}}' });
    try {
      const ads = new FakeAds({ during: (p, self) => write(self, p.profile_id) });
      await kept(ads, 'PROBE_WRITTEN');
    } finally {
      globalThis.fetch = real;
    }
  });
}

test('refused: opened a second time', async () => {
  let again = true;
  const ads = new FakeAds({ during: async (p, self) => { if (again) { again = false; await self.openProfile(p.profile_id, COUNTRY_OPEN); } } });
  await kept(ads, 'PROBE_OPEN_COUNT');
});

test('refused: never opened (the measurement broke before the open)', async () => {
  const ads = new FakeAds();
  const answer = ads.answer.bind(ads);
  ads.answer = async (command, params) => {
    if (command === 'get-browser-active' && !ads.sent('close-browser').length) throw new Error('API hiccup');
    return answer(command, params);
  };
  const err = await kept(ads, 'PROBE_OPEN_COUNT');
  assert.match(err.measureError.message, /API hiccup/);
  assert.equal(ads.sent('open-browser').length, 0);
});

for (const [what, options] of [
  ['shown', { ...COUNTRY_OPEN, headless: '0' }],
  ['without the proxy check', { ...COUNTRY_OPEN, proxy_detection: '0' }],
  ['with something extra', { ...COUNTRY_OPEN, launch_args: ['https://example.com'] }],
]) {
  test(`refused: the one open was ${what}`, async () => {
    const ads = new FakeAds();
    const open = ads.openProfile.bind(ads);
    ads.openProfile = (id) => open(id, options);
    if (options.proxy_detection === '0') ads.country = '';
    ads.during = (p) => { if (options.proxy_detection === '0') p.ip_country = 'vn'; };
    await kept(ads, 'PROBE_OPEN_OPTIONS');
  });
}

test('refused: the browser does not close', async () => {
  const ads = new FakeAds({ stuck: true });
  await kept(ads, 'PROBE_STILL_OPEN');
});

test('a delete AdsPower refuses is reported with the profile id; the country is not lost', async () => {
  const ads = new FakeAds({ fail: { 'delete-browser': () => new Error('server busy') } });
  const err = await fails(ads.probe(), 'PROBE_DELETE_FAILED');
  assert.deepEqual([err.profileId, err.probeDeleted, err.country], ['probe1', false, 'VN']);
});

test('only a probe of this process can go: leftovers are listed and never deleted', async () => {
  const leftover = { ...realProfile('old', PROXIES[2]), name: `${PROBE_PREFIX}p3-abcdef` };
  const ads = new FakeAds({ profiles: [leftover, realProfile('a', PROXIES[1], 'us')] });
  assert.deepEqual(await ads.listProbeOrphans(), [{ profileId: 'old', name: leftover.name, createdHere: false }]);
  await ads.probeUnmeasuredProxies({ timeoutMs: 20, pollMs: 2 });
  assert.deepEqual(ads.sent('delete-browser').flatMap((p) => p.profile_id).sort(), ['probe1', 'probe2']);
  assert.ok(ads.find('old') && ads.find('a'));
  await assert.rejects(ads.deleteFreshProfiles('old'), (e) => e.code === 'DELETE_REFUSED');
  await assert.rejects(ads.deleteProfiles('old'), (e) => e.code === 'DELETE_REFUSED');
  assert.equal(typeof ads.deleteProbe, 'undefined');
});

test('a kept probe is listed as made here, and a probe is not "fresh": the other direct delete stays off', async () => {
  const ads = new FakeAds({ stuck: true });
  await fails(ads.probe(), 'PROBE_STILL_OPEN');
  assert.deepEqual((await ads.listProbeOrphans()).map((o) => [o.profileId, o.createdHere]), [['probe1', true]]);
  await assert.rejects(ads.deleteFreshProfiles('probe1'), (e) => e.code === 'DELETE_REFUSED');
});

test('nothing is created for a known, unknown, disputed or busy proxy', async () => {
  const known = new FakeAds({ profiles: [realProfile('a', PROXIES[0], 'us')] });
  assert.deepEqual([(await known.probe('1')).country, known.made], ['US', 0]);
  await fails(known.probe('99'), 'PROXY_NOT_FOUND');
  const disputed = new FakeAds({ profiles: [realProfile('a', PROXIES[0], 'us'), realProfile('b', PROXIES[0], 'vn')] });
  await fails(disputed.probe('1'), 'PROXY_COUNTRY_CONFLICT');
  const busy = new FakeAds({ profiles: [realProfile('a', PROXIES[0])] });
  busy.open.add('a');
  assert.deepEqual((await fails(busy.probe('1'), 'PROXY_IN_USE')).profiles, ['a']);
  assert.deepEqual([known.made, disputed.made, busy.made], [0, 0, 0]);
  assert.equal(busy.sent('close-browser').length, 0);
});

test('PROXY_ADDRESS_LOCAL: a saved proxy at an address of this machine is never probed; the run goes on', async () => {
  const proxies = [{ ...PROXIES[0], host: '127.0.0.1' }, { ...PROXIES[1], host: 'inner.example' }, PROXIES[2]];
  const ads = new FakeAds({ proxies });
  await fails(ads.probe('1'), 'PROXY_ADDRESS_LOCAL');
  const api = new FakeAds({ proxies: [{ ...PROXIES[0], port: '50325' }] });
  api.cfg.port = '50325';
  await fails(api.probe('1'), 'PROXY_ADDRESS_LOCAL');
  const out = await ads.probeUnmeasuredProxies({ timeoutMs: 20, pollMs: 2 });
  assert.deepEqual([out.stopped, out.results.map((r) => [r.proxyId, r.status, r.code ?? r.country])], [null, [['1', 'skipped', 'PROXY_ADDRESS_LOCAL'], ['2', 'skipped', 'PROXY_ADDRESS_LOCAL'], ['3', 'measured', 'VN']]]);
  assert.deepEqual([ads.made, api.made], [1, 0]);
});

test('no raw message of a failed command is copied into a probe error or a run result', async () => {
  const said = () => new Error('boom /Users/someone/secret-path zzRAW');
  const raw = /zzRAW|\/Users\//;
  for (const command of ['create-browser', 'delete-browser']) {
    const ads = new FakeAds({ fail: { [command]: said } });
    const err = await ads.probe('1').then(() => assert.fail('should fail'), (e) => e);
    assert.doesNotMatch(err.message, raw, command);
  }
  const closing = new FakeAds();
  const answer = closing.answer.bind(closing);
  closing.answer = async (command, params) => { if (command === 'delete-browser') throw said(); return answer(command, params); };
  closing.closeAndConfirm = async () => {};
  const down = new FakeAds({ profiles: [realProfile('a', PROXIES[0])], fail: { 'get-opened-browser': said } });
  for (const ads of [closing, down]) {
    const out = await ads.probeUnmeasuredProxies({ timeoutMs: 20, pollMs: 2 });
    assert.doesNotMatch(JSON.stringify(out), raw);
  }
});

test('a create that fails after the profile exists: kept, named, and the run stops', async () => {
  const ads = new FakeAds();
  ads.createProfile = async (params) => {
    ads.profiles.push({ profile_id: 'half', name: params.name, user_proxy_config: configOf(PROXIES[0]) });
    throw Object.assign(new Error('update-browser broke /Users/someone'), { profile: { profile_id: 'half', profile_no: '9' } });
  };
  const out = await ads.probeUnmeasuredProxies({ timeoutMs: 20, pollMs: 2 });
  assert.deepEqual([out.stopped, out.notRun, out.kept.map((k) => [k.proxyId, k.profileId, k.code])], ['PROBE_KEPT', ['2', '3'], [['1', 'half', 'PROBE_CREATE_FAILED']]]);
  assert.match(out.kept[0].message, /half.*xóa qua retire/);
  assert.doesNotMatch(JSON.stringify(out), /\/Users\//);
  assert.equal(ads.sent('delete-browser').length, 0);
  assert.deepEqual((await ads.listProbeOrphans()).map((o) => [o.profileId, o.createdHere]), [['half', true]]);
});

test('PROBE_CREATE_FAILED keeps its own words in a run result and stays a ProbeError', async () => {
  const ads = new FakeAds({ fail: { 'create-browser': () => new Error('boom') } });
  const err = await fails(ads.probe('1'), 'PROBE_CREATE_FAILED');
  assert.deepEqual([err.name, /^PROBE-p1-/.test(err.probeName)], ['ProbeError', true]);
  const out = await ads.probeUnmeasuredProxies({ proxyIds: ['1'] });
  assert.match(out.results[0].message, /Không tạo được profile dò "PROBE-p1-/);
});

test('PROXY_NOT_FOUND: a proxy the list does not hold; nothing is created', async () => {
  const ads = new FakeAds();
  ads.proxies = ads.proxies.slice(1);
  const err = await fails(ads.probe('1'), 'PROXY_NOT_FOUND');
  assert.deepEqual([err.proxyId, ads.made], ['1', 0]);
});

test('speed: one read of each list before the create, one close, and the country is told once the probe is gone', async () => {
  const ads = new FakeAds({ profiles: [realProfile('a', PROXIES[1], 'us')] });
  const told = [];
  const out = await ads.probeUnmeasuredProxies({ proxyIds: ['1'], onCountry: (c) => told.push([c, ads.sent('close-browser').length, ads.sent('delete-browser').length]) });
  assert.equal(out.results[0].status, 'measured');
  assert.deepEqual(told, [[{ proxyId: '1', country: 'VN', profileId: 'probe1' }, 1, 1]]);
  const order = ads.calls.map(([command]) => command);
  const before = order.slice(0, order.indexOf('create-browser'));
  assert.deepEqual([before.filter((c) => c === 'get-proxy-list').length, before.filter((c) => c === 'get-browser-list').length], [1, 1]);
  assert.equal(ads.sent('get-proxy-list').length, 1);
  assert.equal(ads.sent('close-browser').length, 1);
  assert.equal(ads.sent('delete-browser').length, 1);
});

test('an expired measurement counts as unmeasured', async () => {
  const ads = new FakeAds();
  await ads.probe('1', { now: () => Date.parse('2026-10-01T00:00:00Z') });
  assert.equal((await ads.probe('1')).probed, true);
});

for (const text of ['The number of profiles exceeds the limit of 52, please delete', 'after creation the number of profiles exceeds the package limit']) {
  test(`no free slot is said plainly and nothing is deleted to make one: ${text.slice(-20)}`, async () => {
    const ads = new FakeAds({ profiles: [realProfile('a', PROXIES[1], 'us')], fail: { 'create-browser': () => new Error(text) } });
    const err = await fails(ads.probe('1'), 'PROBE_NO_SLOT');
    assert.match(err.message, /Hết chỗ/);
    assert.match(err.message, /AdsPower báo: exceeds the (limit of 52|package limit)\./);
    assert.deepEqual([ads.sent('delete-browser').length, ads.profiles.length], [0, 1]);
  });
}

test('many proxies: only the unmeasured ones, one at a time, with progress; a failed measurement goes on', async () => {
  const ads = new FakeAds({ profiles: [realProfile('a', PROXIES[1], 'us')] });
  ads.during = (p) => { if (p.user_proxy_config.proxy_port === '8001') p.ip_country = ''; };
  const seen = [];
  const out = await ads.probeUnmeasuredProxies({ timeoutMs: 20, pollMs: 2, onProgress: (p) => seen.push([p.index, p.total, p.result.proxyId, p.result.status, ads.profiles.length]) });
  assert.deepEqual(seen, [[1, 2, '1', 'failed', 1], [2, 2, '3', 'measured', 1]]);
  assert.deepEqual([out.stopped, out.notRun, out.results[0].code, out.results[0].probeDeleted, out.results[1].country], [null, [], 'PROXY_COUNTRY_UNMEASURED', true, 'VN']);
  assert.ok(out.results.every((r) => r.ms >= 0));
  const chosen = await ads.probeUnmeasuredProxies({ proxyIds: [2, 3], timeoutMs: 20, pollMs: 2 });
  assert.deepEqual(chosen.results.map((r) => [r.proxyId, r.status, r.country]), [['2', 'known', 'US'], ['3', 'known', 'VN']]);
});

test('many proxies: the run ends at the first probe that has to be kept: the second proxy is not probed', async () => {
  const stuck = new FakeAds({ stuck: true });
  const out = await stuck.probeUnmeasuredProxies({ timeoutMs: 20, pollMs: 2 });
  assert.deepEqual([out.stopped, out.notRun, stuck.made, out.results.length, out.kept.map((k) => [k.proxyId, k.profileId, k.code])],
    ['PROBE_KEPT', ['2', '3'], 1, 1, [['1', 'probe1', 'PROBE_STILL_OPEN']]]);
  assert.match(out.kept[0].message, /probe1.*xóa qua retire/);
  const full = new FakeAds({ fail: { 'create-browser': () => new Error('exceeds the limit of 52') } });
  const none = await full.probeUnmeasuredProxies();
  assert.deepEqual([none.stopped, none.results.length, none.notRun, none.kept], ['PROBE_NO_SLOT', 1, ['2', '3'], []]);
  // an error that leaves nothing behind does not end the run
  const down = new FakeAds({ fail: { 'get-opened-browser': () => new Error('ECONNREFUSED') }, profiles: [realProfile('a', PROXIES[0])] });
  const broken = await down.probeUnmeasuredProxies();
  assert.deepEqual([broken.stopped, broken.results.map((r) => r.status), broken.kept], [null, ['failed', 'measured', 'measured'], []]);
});

test('many proxies: a probe never opened is kept, says what to do, and ends the run', async () => {
  const ads = new FakeAds();
  const answer = ads.answer.bind(ads);
  ads.answer = async (command, params) => {
    if (command === 'get-browser-active' && params.profile_id === 'probe1' && !ads.sent('close-browser').length) throw new Error('API hiccup');
    return answer(command, params);
  };
  const out = await ads.probeUnmeasuredProxies({ timeoutMs: 20, pollMs: 2 });
  assert.deepEqual([out.stopped, out.results.map((r) => r.status), out.notRun], ['PROBE_KEPT', ['failed'], ['2', '3']]);
  assert.deepEqual(out.kept.map((k) => [k.profileId, k.code]), [['probe1', 'PROBE_OPEN_COUNT']]);
  assert.deepEqual(ads.profiles.map((p) => p.profile_id), ['probe1']);
});

// ---- written while the delete is being checked; opened from outside -----------------------------

/** Runs `then` inside the list call that checks the probe after it was closed. */
const whileChecking = (ads, then) => {
  const answer = ads.answer.bind(ads);
  let done = false;
  ads.answer = async (command, params) => {
    const list = await answer(command, params);
    if (!done && command === 'get-browser-list' && params.profile_id && ads.sent('close-browser').length > 0) { done = true; await then(ads.find(params.profile_id[0]), list.list[0]); }
    return list;
  };
};

test('refused: something is written while the check lists the profile, before the delete is sent', async () => {
  const ads = new FakeAds();
  whileChecking(ads, (p) => ads.updateProfile(p.profile_id, { name: p.name }));
  await kept(ads, 'PROBE_WRITTEN');
});

test('refused: AdsPower records an open this process did not send', async () => {
  const later = new FakeAds();
  whileChecking(later, (_p, listed) => { listed.last_open_time = String(Number(listed.last_open_time) + 60); });
  await kept(later, 'PROBE_OPENED_ELSEWHERE');
  // a second later is still another open: the stamp read while ours was open is compared exactly
  const soon = new FakeAds();
  whileChecking(soon, (_p, listed) => { listed.last_open_time = String(Number(listed.last_open_time) + 1); });
  await kept(soon, 'PROBE_OPENED_ELSEWHERE');
  // opened by someone between the create and the measurement's open
  const before = new FakeAds();
  const answer = before.answer.bind(before);
  before.answer = async (command, params) => {
    const out = await answer(command, params);
    if (command === 'create-browser') before.find(out.profile_id).last_open_time = '1700000000';
    return out;
  };
  await kept(before, 'PROBE_OPENED_ELSEWHERE');
  const unreadable = new FakeAds();
  whileChecking(unreadable, (_p, listed) => { delete listed.last_open_time; });
  await kept(unreadable, 'PROBE_OPENED_ELSEWHERE');
});

test('an open that fails is never deleted directly, stamped or not, and ends a run', async () => {
  for (const stamp of ['0', String(Math.floor(Date.now() / 1000))]) {
    const ads = new FakeAds({ fail: { 'open-browser': (p, self) => { self.find(p.profile_id).last_open_time = stamp; return new Error('Check proxy failed'); } } });
    const err = await kept(ads, 'PROBE_OPEN_FAILED');
    assert.match(err.message, /probe1.*xóa qua retire/);
    assert.match(err.measureError.message, /Check proxy failed/);
  }
  const many = new FakeAds({ fail: { 'open-browser': () => new Error('Check proxy failed') } });
  const out = await many.probeUnmeasuredProxies({ timeoutMs: 20, pollMs: 2 });
  assert.deepEqual([out.stopped, out.notRun, out.kept.map((k) => k.code)], ['PROBE_KEPT', ['2', '3'], ['PROBE_OPEN_FAILED']]);
});

test('without the stamp of our own open, in doubt the probe stays', async () => {
  // the open succeeds and no read ever saw a stamp
  for (const later of ['0', '1796303011']) {
    const ads = new FakeAds();
    const answer = ads.answer.bind(ads);
    ads.answer = async (command, params) => {
      const out = await answer(command, params);
      if (command === 'open-browser') ads.find(params.profile_id).last_open_time = '0';
      if (command === 'close-browser') ads.find(params.profile_id).last_open_time = later;
      return out;
    };
    await kept(ads, 'PROBE_OPENED_ELSEWHERE');
  }
});

test('the stamp is read at once after the open returns, before any wait', async () => {
  // another open lands 30 ms after ours, long before the first poll would come
  const ads = new FakeAds({ during: (p) => { setTimeout(() => { p.last_open_time = '1999999999'; }, 30); } });
  const answer = ads.answer.bind(ads);
  ads.answer = async (command, params) => {
    // the country shows only once the stamp has changed, so the measurement polls past it
    const out = await answer(command, params);
    if (command === 'get-browser-list' && params.profile_id) for (const p of out.list) if (p.last_open_time !== '1999999999') p.ip_country = '';
    return out;
  };
  await kept(ads, 'PROBE_OPENED_ELSEWHERE', ads.probe('1', { timeoutMs: 2000, pollMs: 120 }));
});

// ---- never the wrong profile --------------------------------------------------------------------

test('a filter that is ignored: the profile is still found by its id, no other country is read or remembered', async () => {
  const ads = new FakeAds({ profiles: [{ ...realProfile('a', PROXIES[1], 'us') }] });
  const answer = ads.answer.bind(ads);
  ads.answer = async (command, params) => answer(command, command === 'get-browser-list' ? { ...params, profile_id: undefined } : params);
  const made = await ads.probe('1');
  assert.deepEqual([made.country, (await ads.proxyCountry('1')).country, ads.sent('delete-browser')], ['VN', 'VN', [{ profile_id: ['probe1'] }]]);
  await assert.rejects(ads.measureProfileCountry('gone'), (e) => e.code === 'PROFILE_NOT_FOUND');
});

test('a User-Agent is read by id: another profile\'s entry is never taken for it', async () => {
  const ads = new FakeAds();
  const ua = (reply) => { ads.answer = async () => reply; return ads.getUAString('me'); };
  assert.equal(await ua([{ profile_id: 'other', ua: 'X' }, { profile_id: 'me', ua: 'Y' }]), 'Y');
  assert.equal(await ua([{ profile_id: 'other', ua: 'X' }]), null);
  assert.equal(await ua({ list: [{ ua: 'Z' }] }), 'Z');
  assert.equal(await ua([{ ua: 'X' }, { ua: 'Z' }]), null);
});

// ---- every way of naming a profile counts --------------------------------------------------------

for (const [what, command, params] of [
  ['move-browser user_ids', 'move-browser', (id) => ({ group_id: '1', user_ids: [id] })],
  ['a comma list', 'get-cloud-active', (id) => ({ user_ids: `x,${id}` })],
  ['user_id', 'update-browser', (id) => ({ user_id: id })],
  ['a key nobody listed', 'share-profile', (id) => ({ profiles: { source: id } })],
  ['the profile number', 'delete-cache-v2', () => ({ profile_no: ['701'], type: ['cookie'] })],
  ['the number under another spelling', 'delete-cache-v2', () => ({ profileNo: '701' })],
  ['the number as serialNumber', 'update-browser', () => ({ SerialNumber: ['701'] })],
  ['a JSON string', 'update-browser', (id) => JSON.stringify({ profile_id: id, name: 'x' })],
  ['a JSON string with the number', 'delete-cache-v2', () => '{"profile_no":["701"]}'],
  ['a bare id', 'new-fingerprint', (id) => id],
  ['a bare number', 'delete-cache-v2', () => '701'],
]) {
  test(`refused: a command that names the probe by ${what}`, async () => {
    const ads = new FakeAds({ during: (p, self) => self.call(command, params(p.profile_id)) });
    await kept(ads, 'PROBE_WRITTEN');
  });
}

test('an id that is not a probe of this process is not even closed', async () => {
  const ads = new FakeAds();
  const registry = new ProbeRegistry();
  const answer = ads.answer.bind(ads);
  ads.answer = async (command, params) => {
    if (command === 'get-browser-active' && !ads.sent('open-browser').length) { registry.drop(params.profile_id); throw new Error('API hiccup'); }
    return answer(command, params);
  };
  await fails(probeProxyCountry(ads, registry, '1', { timeoutMs: 20, pollMs: 2 }), 'PROBE_NOT_OURS');
  assert.deepEqual([ads.sent('close-browser').length, ads.sent('delete-browser').length], [0, 0]);
});

test('a busy proxy is seen whichever id field the opened list carries', async () => {
  for (const field of ['user_id', 'profile_id']) {
    const ads = new FakeAds({ profiles: [realProfile('a', PROXIES[0])] });
    const answer = ads.answer.bind(ads);
    ads.answer = async (command, params) => (command === 'get-opened-browser' ? { list: [{ [field]: 'a' }] } : answer(command, params));
    await fails(ads.probe('1'), 'PROXY_IN_USE');
  }
});

test('a PROBE profile is never sent for creation with anything in it', async () => {
  const base = { name: 'PROBE-p1-abcdef', proxyid: '1', fingerprint_config: { browser_kernel_config: { version: '155' } } };
  for (const field of ['cookie', 'password', 'fakey', 'tabs', 'platform', 'username', 'platform_account']) {
    assert.ok(FRESH_FORBIDDEN.includes(field), field);
    const ads = new FakeAds();
    await fails(ads.createProfile({ ...base, [field]: field === 'tabs' ? ['https://example.com'] : 'x' }), 'PROBE_NOT_EMPTY');
    await fails(ads.call('create-browser', { ...base, [field]: 'x' }), 'PROBE_NOT_EMPTY');
    assert.equal(ads.sent('create-browser').length, 0);
  }
  const empty = new FakeAds();
  await empty.createProfile({ ...base, cookie: '', tabs: [] });
  assert.equal(empty.sent('create-browser').length, 1);
});

test('no proxy login reaches an error, a result or the cache', async () => {
  const ads = new FakeAds({ country: '' });
  const out = await ads.probeUnmeasuredProxies({ timeoutMs: 20, pollMs: 2 });
  assert.doesNotMatch(JSON.stringify(out), /S3CRET|alice|gw\.example/);
});

test('a PROBE body given as a JSON string is checked too', async () => {
  const ads = new FakeAds();
  await fails(ads.call('create-browser', JSON.stringify({ name: 'PROBE-p1-abcdef', proxyid: '1', cookie: 'x' })), 'PROBE_NOT_EMPTY');
  assert.equal(ads.sent('create-browser').length, 0);
});
