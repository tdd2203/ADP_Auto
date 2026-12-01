// Unit tests for the offline IANA time-zone -> ISO-2 country map. Pure code, no AdsPower / network.
// Run: node --test   (or: npm test)
import test from 'node:test';
import assert from 'node:assert/strict';
import { timezoneToCountry, TIMEZONE_COUNTRY, ZONES_BY_COUNTRY } from './timezones.js';
import { COUNTRY_LANGUAGES } from '../adspower/hardware-presets.js';

test('maps the measured VN proxy zones to VN', () => {
  assert.equal(timezoneToCountry('Asia/Saigon'), 'VN');       // what the API audit measured
  assert.equal(timezoneToCountry('Asia/Ho_Chi_Minh'), 'VN');  // the canonical zone
});

test('maps a spread of common zones to the right country', () => {
  const cases = {
    'America/New_York': 'US', 'America/Los_Angeles': 'US', 'Pacific/Honolulu': 'US', 'US/Eastern': 'US',
    'Europe/London': 'GB', 'Europe/Paris': 'FR', 'Europe/Berlin': 'DE', 'Europe/Madrid': 'ES',
    'Europe/Rome': 'IT', 'Europe/Amsterdam': 'NL', 'Asia/Tokyo': 'JP', 'Asia/Seoul': 'KR',
    'Asia/Bangkok': 'TH', 'Asia/Jakarta': 'ID', 'Asia/Manila': 'PH', 'America/Sao_Paulo': 'BR',
    'Europe/Moscow': 'RU', 'Asia/Kolkata': 'IN', 'America/Toronto': 'CA', 'Australia/Sydney': 'AU',
    'Asia/Singapore': 'SG', 'Asia/Dubai': 'AE', 'Europe/Istanbul': 'TR',
  };
  for (const [tz, cc] of Object.entries(cases)) {
    assert.equal(timezoneToCountry(tz), cc, `${tz} should map to ${cc}`);
  }
});

test('unknown, empty and non-string zones return null (caller leaves the default)', () => {
  assert.equal(timezoneToCountry('UTC'), null);
  assert.equal(timezoneToCountry('Etc/GMT+3'), null);
  assert.equal(timezoneToCountry('Mars/Olympus'), null);
  assert.equal(timezoneToCountry(''), null);
  assert.equal(timezoneToCountry(null), null);
  assert.equal(timezoneToCountry(undefined), null);
  assert.equal(timezoneToCountry(42), null);
});

test('trims surrounding whitespace', () => {
  assert.equal(timezoneToCountry('  Asia/Saigon  '), 'VN');
});

test('every country with a clean language list has at least one zone, and it resolves back', () => {
  for (const cc of Object.keys(COUNTRY_LANGUAGES)) {
    const zones = ZONES_BY_COUNTRY[cc];
    assert.ok(Array.isArray(zones) && zones.length, `${cc} (in COUNTRY_LANGUAGES) has no time-zone coverage`);
    for (const z of zones) assert.equal(timezoneToCountry(z), cc, `${z} should resolve to ${cc}`);
  }
});

test('every country code is ISO-2 upper-case and every zone appears once', () => {
  const seen = new Map();
  for (const [cc, zones] of Object.entries(ZONES_BY_COUNTRY)) {
    assert.match(cc, /^[A-Z]{2}$/, `country code ${cc} is not ISO-2 upper-case`);
    for (const z of zones) {
      assert.equal(seen.has(z), false, `zone ${z} is listed under both ${seen.get(z)} and ${cc}`);
      seen.set(z, cc);
    }
  }
  // The flattened map has exactly the de-duplicated zones.
  assert.equal(Object.keys(TIMEZONE_COUNTRY).length, seen.size);
});
