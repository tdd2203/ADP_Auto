// The fixed zone of a new profile (owner 2026-12-10: the proxy's country, not AdsPower's by-IP zone).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ZONE_WEIGHTS, newProfileZones, zoneForNewProfile, zonesForCountry, zoneIsInCountry } from './timezones.js';
import { localeZones } from './timezones.js';
import { planNewProfile } from './new-profile-plan.js';
import { describeNewProfile } from './create-preview.js';
import { WINDOWS_PRESETS, MAC_PRESETS } from './hardware-presets.js';
import { COUNTRY_LANGUAGE_LISTS } from './languages.js';

/** Every two-letter code; zonesForCountry knows which are countries. */
const ALL = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].flatMap((a) => [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((b) => a + b));

test('one-zone countries get that zone; the name sent is the IANA one', () => {
  assert.deepEqual(newProfileZones('VN'), [{ zone: 'Asia/Ho_Chi_Minh', weight: 1 }]);
  assert.equal(zoneForNewProfile('vn', () => 0.99), 'Asia/Ho_Chi_Minh');
  assert.equal(zoneForNewProfile('IN'), 'Asia/Kolkata');
  assert.equal(zoneForNewProfile('TH'), 'Asia/Bangkok');
});

test('every zone a country can get passes the gate check (zoneIsInCountry) and is a real zone', () => {
  for (const code of ALL) {
    for (const { zone, weight } of newProfileZones(code) ?? []) {
      assert.ok(weight > 0, `${code} ${zone}`);
      assert.equal(zoneIsInCountry(zone, code), true, `${code} ${zone}`);
    }
  }
  for (const [code, table] of Object.entries(ZONE_WEIGHTS)) {
    assert.ok(zonesForCountry(code).length > 1, `${code} has one zone: no table needed`);
    assert.equal(newProfileZones(code).length, Object.keys(table).length, `${code}: every listed zone is one of the country's`);
  }
});

test('every country of the language table gets a fixed zone', () => {
  const missing = Object.keys(COUNTRY_LANGUAGE_LISTS).filter((c) => !newProfileZones(c));
  assert.deepEqual(missing, []);
});

test('several zones: drawn by weight; unknown country or unlisted multi-zone: null (by IP)', () => {
  const draws = Array.from({ length: 1000 }, (_, i) => zoneForNewProfile('US', () => (i + 0.5) / 1000));
  const share = (z) => draws.filter((d) => d === z).length / 1000;
  assert.equal(share('America/New_York'), 0.47);
  assert.equal(share('America/Los_Angeles'), 0.17);
  assert.ok(!draws.includes('America/Adak') && !draws.includes('Pacific/Honolulu'));
  assert.equal(zoneForNewProfile('DE', () => 0.999), 'Europe/Berlin', 'never Busingen');
  assert.equal(zoneForNewProfile(undefined), null);
  assert.equal(zoneForNewProfile('XX'), null);
  assert.equal(zoneForNewProfile('GL'), null, 'several zones, no table');
});

test('planNewProfile: the country fixes the zone and turns off the by-IP zone, on both OSes', () => {
  for (const [hostOs, preset] of [['windows', WINDOWS_PRESETS[0]], ['mac', MAC_PRESETS[0]]]) {
    const { fp } = planNewProfile({ preset, hostOs, random: () => 0.5, country: 'VN' });
    assert.deepEqual([fp.automatic_timezone, fp.timezone], ['0', 'Asia/Ho_Chi_Minh'], hostOs);
    const unknown = planNewProfile({ preset, hostOs, random: () => 0.5 }).fp;
    assert.deepEqual([unknown.automatic_timezone, unknown.timezone], ['1', undefined], `${hostOs}: no country -> by IP, as before`);
    const own = planNewProfile({ fp: { timezone: 'Asia/Tokyo' }, preset, hostOs, country: 'VN' }).fp;
    assert.deepEqual([own.automatic_timezone, own.timezone], ['0', 'Asia/Tokyo'], 'a caller\'s zone wins');
    const byIp = planNewProfile({ fp: { automatic_timezone: '1' }, preset, hostOs, country: 'VN' }).fp;
    assert.deepEqual([byIp.automatic_timezone, byIp.timezone], ['1', undefined], 'a caller\'s by-IP switch wins');
  }
});

test('the create preview shows the fixed zone, or every zone that can be drawn', () => {
  const vn = describeNewProfile({ country: 'VN', os: 'windows' });
  const zone = vn.find((i) => i.key === 'timezone');
  assert.deepEqual([zone.value, zone.state], ['Asia/Ho_Chi_Minh', 'fixed']);
  assert.equal(vn.find((i) => i.key === 'automatic_timezone').value, '0');
  assert.equal(vn.filter((i) => i.key === 'timezone').length, 1, 'one item');
  const us = describeNewProfile({ country: 'US', os: 'mac', hostChip: 'Apple M4 Max', hostForm: null }).find((i) => i.key === 'timezone');
  assert.equal(us.state, 'random');
  assert.deepEqual(us.value, newProfileZones('US').map((z) => z.zone));
});

test('localeZones reads the method of newer Node and the getter of older Node', () => {
  assert.deepEqual(localeZones({ getTimeZones: () => ['Asia/Saigon'] }), ['Asia/Saigon']);
  assert.deepEqual(localeZones({ timeZones: ['Asia/Saigon'] }), ['Asia/Saigon']);
  assert.deepEqual(localeZones({}), []);
  assert.deepEqual(localeZones(null), []);
});
