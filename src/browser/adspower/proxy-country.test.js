// Proxy country from AdsPower's own records, against a fake API. Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower, ProxyCountryError, PROXY_COUNTRY_MAX_AGE_MS } from './index.js';
import { COUNTRY_OPEN } from './proxy-country.js';

const PROXIES = [
  { proxy_id: '1', host: 'gw.example', port: '8000', user: 'alice', password: 'S3CRET-PASS' },
  { proxy_id: '2', host: 'gw.example', port: '8000', user: 'bob', password: 'S3CRET-PASS' },
  { proxy_id: '3', host: 'free.example', port: '9000', user: '' },
];

const profile = (id, proxy, ipCountry = '') => ({
  profile_id: id,
  ip_country: ipCountry,
  user_proxy_config: proxy ? { proxy_host: proxy.host.toUpperCase(), proxy_port: proxy.port, proxy_user: proxy.user } : { proxy_soft: 'no_proxy' },
});

/** get-proxy-list, get-browser-list and open/close against in-memory data; onDetect plays AdsPower's proxy check. */
class FakeAds extends AdsPower {
  calls = [];
  constructor({ proxies = PROXIES, profiles = [], onDetect = null, openAlready = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-country-'));
    super({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', minGapMs: 0, slowGapMs: 0, proxyCountryFile: path.join(dir, 'data', 'proxy-country.json') });
    Object.assign(this, { proxies, profiles, onDetect, active: openAlready });
  }
  async call(command, params) {
    this.calls.push([command, structuredClone(params)]);
    if (command === 'get-proxy-list') return { list: this.proxies };
    if (command === 'get-browser-list') {
      const ids = params.profile_id;
      return { list: structuredClone(ids ? this.profiles.filter((p) => ids.includes(p.profile_id)) : this.profiles) };
    }
    if (command === 'open-browser') {
      this.active = true;
      if (params.proxy_detection === '1') this.onDetect?.(this.profiles.find((p) => p.profile_id === params.profile_id));
      return { ws: { puppeteer: 'ws://x' } };
    }
    if (command === 'close-browser') { this.active = false; return {}; }
    if (command === 'get-browser-active') return { status: this.active ? 'Active' : 'Inactive' };
    throw new Error(`unexpected command ${command}`);
  }
  commands() { return this.calls.map(([c]) => c); }
}

const rejects = (promise, code) => assert.rejects(promise, (e) => e instanceof ProxyCountryError && e.code === code);

test('country of the profiles on the same host, port and user; read-only', async () => {
  const ads = new FakeAds({ profiles: [profile('a', PROXIES[0], 'vn'), profile('b', PROXIES[0], 'VN'), profile('c', PROXIES[1], 'us')] });
  assert.deepEqual(await ads.proxyCountry(1), { country: 'VN', source: 'profiles', measuredAt: null, profiles: 2 });
  assert.equal((await ads.proxyCountry('2')).country, 'US');
  assert.deepEqual([...new Set(ads.commands())].sort(), ['get-browser-list', 'get-proxy-list']);
});

test('nothing measured is an error, never a default; unknown proxy and disagreeing profiles too', async () => {
  const ads = new FakeAds({ profiles: [profile('a', PROXIES[0], 'vn'), profile('b', PROXIES[0], 'us'), profile('c', PROXIES[1], ''), profile('d', PROXIES[1], 'zzz')] });
  await rejects(ads.proxyCountry('3'), 'PROXY_COUNTRY_UNMEASURED');
  await rejects(ads.proxyCountry('2'), 'PROXY_COUNTRY_UNMEASURED');
  await rejects(ads.proxyCountry('99'), 'PROXY_NOT_FOUND');
  await assert.rejects(ads.proxyCountry('1'), (e) => e.code === 'PROXY_COUNTRY_CONFLICT' && e.countries.join() === 'US,VN');
});

test('many proxies cost one proxy list and one profile list; profiles the caller holds are not listed again', async () => {
  const ads = new FakeAds({ profiles: [profile('a', PROXIES[0], 'vn')] });
  const all = await ads.proxyCountries();
  assert.deepEqual([...all.keys()], ['1', '2', '3']);
  assert.equal(all.get('1').country, 'VN');
  assert.equal(all.get('3').error, 'PROXY_COUNTRY_UNMEASURED');
  assert.deepEqual(ads.commands(), ['get-proxy-list', 'get-browser-list']);
  ads.calls = [];
  assert.equal((await ads.proxyCountries({ proxyIds: [3], profiles: [profile('z', PROXIES[2], 'jp')] })).get('3').country, 'JP');
  assert.deepEqual(ads.commands(), ['get-proxy-list']);
});

test('measure: opens hidden with proxy detection, closes, remembers per proxy without any login in the file', async () => {
  const ads = new FakeAds({ profiles: [profile('new', PROXIES[2])], onDetect: (p) => { p.ip_country = 'vn'; } });
  const at = Date.parse('2026-12-03T00:00:00Z');
  const measured = await ads.measureProfileCountry('new', { now: () => at });
  assert.deepEqual(measured, { country: 'VN', source: 'open', measuredAt: '2026-12-03T00:00:00.000Z', proxyId: '3' });
  const opened = ads.calls.find(([c]) => c === 'open-browser')[1];
  assert.deepEqual(opened, { ...COUNTRY_OPEN, profile_id: 'new' });
  assert.equal(opened.proxy_detection, '1');
  assert.equal(opened.headless, '1');
  assert.equal(ads.active, false);
  assert.ok(!ads.commands().some((c) => /create|delete|update/.test(c)));

  // Remembered after the profile is gone.
  ads.profiles = [];
  assert.deepEqual(await ads.proxyCountry('3', { now: at + 1000 }), { country: 'VN', source: 'open', measuredAt: measured.measuredAt });
  // ...but not for ever, and not once the saved proxy points elsewhere.
  await rejects(ads.proxyCountry('3', { now: at + PROXY_COUNTRY_MAX_AGE_MS + 1 }), 'PROXY_COUNTRY_UNMEASURED');
  ads.proxies = [{ ...PROXIES[2], port: '9001' }];
  await rejects(ads.proxyCountry('3', { now: at + 1000 }), 'PROXY_COUNTRY_UNMEASURED');

  const file = fs.readFileSync(ads.cfg.proxyCountryFile, 'utf8');
  assert.doesNotMatch(file, /example|S3CRET|alice/);
});

test('a login never reaches the cache file or an error', async () => {
  const ads = new FakeAds({ profiles: [profile('new', PROXIES[0])], onDetect: (p) => { p.ip_country = 'vn'; } });
  await ads.measureProfileCountry('new');
  assert.doesNotMatch(fs.readFileSync(ads.cfg.proxyCountryFile, 'utf8'), /alice|S3CRET|gw\.example/i);
  const err = await ads.proxyCountry('3').catch((e) => e);
  assert.doesNotMatch(JSON.stringify([err.message, err]), /alice|S3CRET|free\.example/i);
});

test('measure: a fresh measurement beats the profiles', async () => {
  const ads = new FakeAds({ profiles: [profile('new', PROXIES[0])], onDetect: (p) => { p.ip_country = 'sg'; } });
  await ads.measureProfileCountry('new');
  ads.profiles.push(profile('old', PROXIES[0], 'vn'));
  assert.equal((await ads.proxyCountry('1')).country, 'SG');
});

test('measure refuses: no proxy, an old value, an open browser, a missing profile; nothing is opened', async () => {
  for (const [code, setup, id] of [
    ['PROFILE_NO_PROXY', { profiles: [profile('a', null)] }, 'a'],
    ['PROFILE_HAS_COUNTRY', { profiles: [profile('a', PROXIES[0], 'vn')] }, 'a'],
    ['PROFILE_OPEN', { profiles: [profile('a', PROXIES[0])], openAlready: true }, 'a'],
    ['PROFILE_NOT_FOUND', { profiles: [] }, 'a'],
  ]) {
    const ads = new FakeAds(setup);
    await rejects(ads.measureProfileCountry(id), code);
    assert.ok(!ads.commands().includes('open-browser') && !ads.commands().includes('close-browser'), code);
  }
});

test('measure: AdsPower records nothing -> error, browser closed, nothing remembered', async () => {
  const ads = new FakeAds({ profiles: [profile('new', PROXIES[2])] });
  await rejects(ads.measureProfileCountry('new', { timeoutMs: 20, pollMs: 5 }), 'PROXY_COUNTRY_UNMEASURED');
  assert.equal(ads.active, false);
  assert.ok(!fs.existsSync(ads.cfg.proxyCountryFile));
});

test('measure: the timeout runs on the injected clock', async () => {
  const ads = new FakeAds({ profiles: [profile('new', PROXIES[2])] });
  let clock = 0;
  await rejects(ads.measureProfileCountry('new', { timeoutMs: 20_000, pollMs: 1, now: () => (clock += 15_000) }), 'PROXY_COUNTRY_UNMEASURED');
  // one read before the open, two while open, one after: not twenty seconds of polling
  assert.ok(ads.commands().filter((c) => c === 'get-browser-list').length <= 4);
});

test('a measured profile is no longer "freshly created": the direct delete of rule 1 is off', async () => {
  const ads = new FakeAds({ profiles: [profile('new', PROXIES[2])], onDetect: (p) => { p.ip_country = 'vn'; } });
  const opens = [];
  const open = ads.openProfile.bind(ads);
  ads.openProfile = (id, options) => { opens.push(options); return open(id, options); };
  await ads.measureProfileCountry('new');
  assert.equal(opens[0].gateOpen, undefined);
});

// Owner 2026-12-09: a deleted profile's proxy could not be used again (its country came from that profile only).
test('keepProfileCountries: the country a profile about to be deleted tells is kept for its proxy, dated by its last open', async () => {
  const now = Date.parse('2026-12-09T00:00:00Z');
  const opened = Math.floor((now - 2 * 86_400_000) / 1000);
  const leaving = { ...profile('a', PROXIES[0], 'vn'), last_open_time: String(opened) };
  const ads = new FakeAds({ profiles: [leaving, profile('c', PROXIES[1], 'us')] });
  assert.deepEqual(await ads.keepProfileCountries([leaving], { now }), ['1']);
  ads.profiles = ads.profiles.filter((p) => p.profile_id !== 'a'); // deleted
  assert.deepEqual(await ads.proxyCountry('1', { now }), { country: 'VN', source: 'open', measuredAt: new Date(opened * 1000).toISOString() });
  assert.deepEqual([...new Set(ads.commands())].sort(), ['get-browser-list', 'get-proxy-list']); // nothing opened, nothing written to AdsPower
});

test('keepProfileCountries keeps nothing on doubt: other profiles disagree, an own measurement, no or old open, no country', async () => {
  const now = Date.parse('2026-12-09T00:00:00Z');
  const at = (days) => String(Math.floor((now - days * 86_400_000) / 1000));
  const a = { ...profile('a', PROXIES[0], 'vn'), last_open_time: at(1) };
  const ads = new FakeAds({ profiles: [a, profile('b', PROXIES[0], 'us')] });
  assert.deepEqual(await ads.keepProfileCountries([a], { now }), []); // conflict stays a conflict
  const stale = { ...profile('s', PROXIES[1], 'us'), last_open_time: at(40) };
  const none = { ...profile('n', PROXIES[1], 'us') };
  const blank = { ...profile('x', PROXIES[2], ''), last_open_time: at(1) };
  const ads2 = new FakeAds({ profiles: [stale, none, blank] });
  assert.deepEqual(await ads2.keepProfileCountries([stale, none, blank], { now }), []);
  assert.equal(fs.existsSync(ads2.cfg.proxyCountryFile), false);
});
