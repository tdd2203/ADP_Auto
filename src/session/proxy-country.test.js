// Unit tests for proxy exit-country detection, the per-proxy cache, and the language-cleaning glue.
// The AdsPower wrapper and the network are mocked (no browser is opened, no request is made).
// Run: node --test   (or: npm test)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeCountry, parseGeoCountry, countryFromProbe, proxyCacheKey, geoEndpoints, buildExitProbe,
  readCache, cacheGet, writeCacheEntry, detectExitCountry, cleanLanguagesForProfile, DEFAULT_MAX_AGE_MS,
} from './proxy-country.js';
import { COUNTRY_LANGUAGES } from '../adspower/hardware-presets.js';

// A fresh temp cache-file path per use; caller unlinks it.
function tmpCacheFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'adsproxy-')), 'cache.json');
}

/**
 * Mock AdsPower. withProfile returns the next probe WITHOUT running the callback (so the real CDP eval is
 * never invoked). `throwOpens` = number of leading withProfile calls that throw (to test the fallback).
 */
function fakeAds({ probes = [], writeMode = 'ok', throwOpens = 0 } = {}) {
  const calls = { withProfile: [], writeLanguages: [] };
  let i = 0;
  const ads = {
    calls,
    async withProfile(profileId, _fn, options) {
      calls.withProfile.push({ profileId, options });
      if (calls.withProfile.length <= throwOpens) throw new Error('navigate blocked by proxy');
      const probe = probes[Math.min(i, probes.length - 1)];
      i += 1;
      return probe;
    },
    async writeLanguages(profileId, fields) {
      calls.writeLanguages.push({ profileId, fields });
      if (writeMode === 'throw') throw new Error('Local API down');
      return { ok: true };
    },
  };
  if (writeMode === 'absent') delete ads.writeLanguages;
  return ads;
}

// ---- pure helpers ---------------------------------------------------------------------------

test('normalizeCountry keeps ISO-2, upper-cases, rejects everything else', () => {
  assert.equal(normalizeCountry('vn'), 'VN');
  assert.equal(normalizeCountry(' Us '), 'US');
  assert.equal(normalizeCountry('Vietnam'), null);
  assert.equal(normalizeCountry('U'), null);
  assert.equal(normalizeCountry(''), null);
  assert.equal(normalizeCountry(undefined), null);
});

test('parseGeoCountry reads the ISO-2 field of the common free services', () => {
  assert.equal(parseGeoCountry({ ip: 'x', country_code: 'VN', country: 'Vietnam' }), 'VN'); // ipwho.is
  assert.equal(parseGeoCountry({ country: 'US' }), 'US');                                    // ipinfo.io
  assert.equal(parseGeoCountry({ country_code: 'de', country: 'Germany' }), 'DE');           // ipapi.co
  assert.equal(parseGeoCountry({ countryCode: 'FR', country: 'France' }), 'FR');             // ip-api.com
  assert.equal(parseGeoCountry({ country: 'Vietnam' }), null); // full name only -> rejected
  assert.equal(parseGeoCountry(null), null);
  assert.equal(parseGeoCountry('VN'), null);
});

test('countryFromProbe prefers the offline timezone over the IP-geo response', () => {
  assert.deepEqual(countryFromProbe({ timezone: 'Asia/Saigon', geo: { country_code: 'US' } }),
    { country: 'VN', source: 'timezone', timezone: 'Asia/Saigon' });
  assert.deepEqual(countryFromProbe({ timezone: 'Mars/Olympus', geo: { country_code: 'US' } }),
    { country: 'US', source: 'ip-geo', timezone: 'Mars/Olympus' });
  assert.deepEqual(countryFromProbe({ timezone: null, geo: null }),
    { country: null, source: null, timezone: null });
  assert.deepEqual(countryFromProbe({}), { country: null, source: null, timezone: null });
});

test('proxyCacheKey is stable, id-based or hashed, and never contains the password', () => {
  assert.equal(proxyCacheKey('13'), 'id:13');
  assert.equal(proxyCacheKey({ proxyid: '13' }), 'id:13');
  assert.equal(proxyCacheKey({ id: '7' }), 'id:7');
  const a = proxyCacheKey({ proxy_soft: 'other', proxy_type: 'socks5', proxy_host: 'p.example', proxy_port: '1080', proxy_user: 'u', proxy_password: 'secret' });
  const b = proxyCacheKey({ proxy_soft: 'other', proxy_type: 'socks5', proxy_host: 'p.example', proxy_port: '1080', proxy_user: 'u', proxy_password: 'DIFFERENT' });
  assert.equal(a, b, 'password must not change the key');
  assert.match(a, /^cfg:[0-9a-f]{16}$/);
  assert.ok(!a.includes('secret'));
  const c = proxyCacheKey({ proxy_soft: 'other', proxy_host: 'other.example', proxy_port: '1080' });
  assert.notEqual(a, c, 'a different host must change the key');
  // wrapper shape is accepted
  assert.equal(proxyCacheKey({ user_proxy_config: { proxy_host: 'p.example', proxy_port: '1080' } }),
    proxyCacheKey({ proxy_host: 'p.example', proxy_port: '1080' }));
  assert.equal(proxyCacheKey(null), null);
  assert.equal(proxyCacheKey({ proxy_soft: 'no_proxy' }), null); // nothing identifying
});

test('geoEndpoints is empty by default and opt-in via env', () => {
  assert.deepEqual(geoEndpoints({}), []);
  assert.deepEqual(geoEndpoints({ ADS_GEO_ENDPOINTS: 'https://a/ , https://b/' }), ['https://a/', 'https://b/']);
  assert.deepEqual(geoEndpoints({ ADS_IPINFO_TOKEN: 'tok' }), ['https://ipinfo.io/json?token=tok']);
  // explicit endpoints win over the token
  assert.deepEqual(geoEndpoints({ ADS_GEO_ENDPOINTS: 'https://a/', ADS_IPINFO_TOKEN: 'tok' }), ['https://a/']);
});

test('buildExitProbe embeds the endpoints and omits credentials', () => {
  const { url, expression } = buildExitProbe(['https://a/'], 'about:blank');
  assert.equal(url, 'about:blank');
  assert.match(expression, /resolvedOptions\(\)\.timeZone/);
  assert.match(expression, /"https:\/\/a\/"/);
  assert.match(expression, /credentials: 'omit'/);
  // default url and no endpoints
  const d = buildExitProbe();
  assert.equal(d.url, 'https://example.com/');
  assert.match(d.expression, /const endpoints = \[\];/);
});

// ---- cache ----------------------------------------------------------------------------------

test('writeCacheEntry round-trips and cacheGet honours the TTL', () => {
  const file = tmpCacheFile();
  try {
    const now = Date.parse('2026-12-01T00:00:00Z');
    writeCacheEntry(file, 'id:13', { country: 'VN', timezone: 'Asia/Saigon', source: 'timezone', detected_at: new Date(now).toISOString() });
    const cache = readCache(file);
    assert.equal(cache.proxies['id:13'].country, 'VN');
    // fresh within TTL
    assert.ok(cacheGet(cache, 'id:13', { maxAgeMs: DEFAULT_MAX_AGE_MS, now: now + 1000 }));
    // stale past TTL
    assert.equal(cacheGet(cache, 'id:13', { maxAgeMs: 1000, now: now + 2000 }), null);
    // unknown key / no key
    assert.equal(cacheGet(cache, 'id:99', { now }), null);
    assert.equal(cacheGet(cache, null, { now }), null);
  } finally {
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

test('readCache returns an empty cache for a missing or corrupt file (never throws)', () => {
  assert.deepEqual(readCache(path.join(os.tmpdir(), 'does-not-exist-xyz.json')), { version: 1, proxies: {} });
});

// ---- detectExitCountry (mocked open) --------------------------------------------------------

test('detectExitCountry resolves VN from the timezone and caches it per proxy', async () => {
  const file = tmpCacheFile();
  try {
    const ads = fakeAds({ probes: [{ timezone: 'Asia/Saigon', geo: null }] });
    const res = await detectExitCountry(ads, { profileId: 'p1', proxyId: '13', cacheFile: file, env: {} });
    assert.equal(res.country, 'VN');
    assert.equal(res.source, 'timezone');
    assert.equal(res.cached, false);
    assert.equal(ads.calls.withProfile.length, 1);
    // minimal open flags so AdsPower opens no extra tabs
    assert.equal(ads.calls.withProfile[0].options.ip_tab, '0');
    // written to cache
    assert.equal(readCache(file).proxies['id:13'].country, 'VN');

    // second call hits the cache: no open
    const ads2 = fakeAds({ probes: [{ timezone: 'Europe/Paris' }] });
    const cached = await detectExitCountry(ads2, { profileId: 'p1', proxyId: '13', cacheFile: file, env: {} });
    assert.equal(cached.country, 'VN');
    assert.equal(cached.cached, true);
    assert.equal(ads2.calls.withProfile.length, 0);
  } finally {
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

test('detectExitCountry falls back to about:blank when the neutral page is blocked', async () => {
  const ads = fakeAds({ probes: [{ timezone: 'Asia/Tokyo' }], throwOpens: 1 });
  const res = await detectExitCountry(ads, { profileId: 'p1', proxyId: '1', maxAgeMs: 0, env: {} });
  assert.equal(res.country, 'JP');
  assert.equal(ads.calls.withProfile.length, 2); // first threw, retried
});

test('detectExitCountry returns null (not throw) when both opens fail', async () => {
  const ads = fakeAds({ probes: [{}], throwOpens: 2 });
  const res = await detectExitCountry(ads, { profileId: 'p1', proxyId: '1', maxAgeMs: 0, env: {} });
  assert.equal(res.country, null);
  assert.match(res.reason, /probe failed/);
});

test('detectExitCountry uses the IP-geo field only when the timezone is unmapped', async () => {
  const ads = fakeAds({ probes: [{ timezone: 'Mars/Olympus', geo: { country_code: 'GB' } }] });
  const res = await detectExitCountry(ads, { profileId: 'p1', proxyId: '1', maxAgeMs: 0, env: {} });
  assert.equal(res.country, 'GB');
  assert.equal(res.source, 'ip-geo');
});

test('detectExitCountry needs a profileId when the cache misses', async () => {
  const ads = fakeAds({ probes: [{ timezone: 'Asia/Saigon' }] });
  const res = await detectExitCountry(ads, { proxyId: '1', maxAgeMs: 0 });
  assert.equal(res.country, null);
  assert.equal(ads.calls.withProfile.length, 0);
  assert.match(res.reason, /no profileId/);
});

// ---- cleanLanguagesForProfile (mocked writeLanguages) ---------------------------------------

test('cleanLanguagesForProfile pins the clean list for a known country', async () => {
  const ads = fakeAds({ probes: [{ timezone: 'Asia/Saigon' }] });
  const res = await cleanLanguagesForProfile(ads, 'p1', { proxyId: '13', maxAgeMs: 0, env: {} });
  assert.equal(res.country, 'VN');
  assert.equal(res.applied, true);
  assert.deepEqual(res.languages, COUNTRY_LANGUAGES.VN);
  assert.equal(ads.calls.writeLanguages.length, 1);
  assert.deepEqual(ads.calls.writeLanguages[0].fields, { languages: COUNTRY_LANGUAGES.VN });
});

test('cleanLanguagesForProfile skips (no write) when the country has no clean list', async () => {
  const ads = fakeAds({ probes: [{ timezone: 'Asia/Singapore' }] }); // SG not in COUNTRY_LANGUAGES
  const res = await cleanLanguagesForProfile(ads, 'p1', { proxyId: '1', maxAgeMs: 0, env: {} });
  assert.equal(res.country, 'SG');
  assert.equal(res.applied, false);
  assert.match(res.skipped, /no clean language list/);
  assert.equal(ads.calls.writeLanguages.length, 0);
});

test('cleanLanguagesForProfile skips when the exit country cannot be resolved', async () => {
  const ads = fakeAds({ probes: [{ timezone: 'Mars/Olympus', geo: null }] });
  const res = await cleanLanguagesForProfile(ads, 'p1', { proxyId: '1', maxAgeMs: 0, env: {} });
  assert.equal(res.country, null);
  assert.equal(res.applied, false);
  assert.equal(ads.calls.writeLanguages.length, 0);
});

test('cleanLanguagesForProfile dryRun reports the list but does not write', async () => {
  const ads = fakeAds({ probes: [{ timezone: 'Europe/Paris' }] });
  const res = await cleanLanguagesForProfile(ads, 'p1', { proxyId: '1', maxAgeMs: 0, env: {}, dryRun: true });
  assert.deepEqual(res.languages, COUNTRY_LANGUAGES.FR);
  assert.equal(res.applied, false);
  assert.match(res.skipped, /dry run/);
  assert.equal(ads.calls.writeLanguages.length, 0);
});

test('cleanLanguagesForProfile is fail-safe when writeLanguages throws', async () => {
  const ads = fakeAds({ probes: [{ timezone: 'Asia/Saigon' }], writeMode: 'throw' });
  const res = await cleanLanguagesForProfile(ads, 'p1', { proxyId: '1', maxAgeMs: 0, env: {} });
  assert.equal(res.country, 'VN');
  assert.equal(res.applied, false);
  assert.match(res.error, /Local API down/);
});

test('cleanLanguagesForProfile reports when the API zone has no writeLanguages yet', async () => {
  const ads = fakeAds({ probes: [{ timezone: 'Asia/Saigon' }], writeMode: 'absent' });
  const res = await cleanLanguagesForProfile(ads, 'p1', { proxyId: '1', maxAgeMs: 0, env: {} });
  assert.equal(res.country, 'VN');
  assert.equal(res.applied, false);
  assert.match(res.skipped, /writeLanguages unavailable/);
});
