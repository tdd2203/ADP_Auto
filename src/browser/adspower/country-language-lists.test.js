// Round 11: every list of the country table must be one AdsPower leaves as declared and a real user of that country can
// have. What AdsPower rewrites was measured on TEST- profiles (2026-12-04, out/score/round-11/cause1.json, cause2.json);
// real Chrome 158 keeps the same lists as set (realpref.json).
import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyProfile } from './fingerprint-verify.js';
import { COUNTRY_LANGUAGES, COUNTRY_LANGUAGE_LISTS } from './languages.js';
import { MAC_PRESETS, MAC_UI_LANGUAGES, macUiLanguageArgs, macUiExpectation, parseMacMonitors } from '../../platform/index.js';

const all = Object.entries(COUNTRY_LANGUAGE_LISTS).flatMap(([code, lists]) => lists.map((list) => ({ code, list })));
const join = (code) => COUNTRY_LANGUAGE_LISTS[code].map(String);

test('country table: the lists of the countries whose old lists AdsPower rewrote', () => {
  assert.deepEqual(join('GB'), ['en-GB,en-US,en', 'en-US,en,en-GB']);
  assert.deepEqual(join('CA'), ['en-US,en', 'en-US,en,fr-CA,fr', 'en-US,en,fr-CA']);
  assert.deepEqual(join('AU'), ['en-GB,en-US,en', 'en-GB,en-US,en,en-AU']);
  assert.deepEqual(join('PH'), ['en-US,en', 'en-US,en,fil-PH,fil', 'en-US,en,fil']);
  assert.deepEqual(join('IN'), ['en-GB,en-US,en', 'en-GB,en-US,en,hi', 'en-GB,en-US,en,en-IN']);
  assert.equal(all.length, 50);
});

test('country table: the usual list is what real Chrome reports for a Mac user of that country', () => {
  // Shipped defaults of Chrome 155 / 158 per UI language (pak.json); a Mac set to en-AU / en-IN runs en-GB, en-CA / en-PH en-US.
  for (const code of ['GB', 'AU', 'IN']) assert.deepEqual(COUNTRY_LANGUAGES[code], ['en-GB', 'en-US', 'en'], code);
  for (const code of ['US', 'CA', 'PH']) assert.deepEqual(COUNTRY_LANGUAGES[code], ['en-US', 'en'], code);
});

test('country table: no list has a shape AdsPower adds a tag to', () => {
  for (const { code, list } of all) {
    const said = `${code}: ${list}`;
    // Chrome on a Mac has no en-AU / en-CA / en-IN / en-PH browser: such a first tag also formats unlike real Chrome.
    if (list[0].startsWith('en-')) assert.ok(['en-US', 'en-GB'].includes(list[0]), said);
    if (list.some((t) => /^en-(?!US$|GB$)/.test(t))) assert.ok(list.includes('en-GB'), `${said}: AdsPower adds en-GB`);
    if (list[0] === 'en-GB') assert.deepEqual(list.slice(0, 3), ['en-GB', 'en-US', 'en'], `${said}: AdsPower adds en-US or en`);
    if (list.some((t) => t.startsWith('en-'))) assert.ok(list.includes('en'), `${said}: AdsPower adds en`);
  }
});

test('per country: every first language has its UI language and expectation', () => {
  for (const { code, list } of all) {
    assert.ok(MAC_UI_LANGUAGES[list[0]] && macUiExpectation(list[0]), `${code}: ${list}`);
  }
  assert.deepEqual(macUiLanguageArgs(COUNTRY_LANGUAGES.AU[0]), ['-AppleLanguages', '(en-GB)']);
  assert.deepEqual(macUiLanguageArgs(COUNTRY_LANGUAGES.CA[0]), ['-AppleLanguages', '(en-US)']);
  assert.equal(macUiExpectation(COUNTRY_LANGUAGES.IN[0]).voice, 'en-GB');
});

const studio = MAC_PRESETS.find((p) => p.key === 'mac_studio_m4_max_16c');
const HOST = parseMacMonitors({ separateSpaces: true, scrollerStyle: 0, screens: [{ frame: [0, 0, 3840, 2160], visible: [0, 0, 3840, 2130], scale: 1, depth: 24, p3: true }] });
function languagesCheck(declared, seen, headless) {
  const expect = macUiExpectation(declared[0]);
  return verifyProfile({ os: 'mac', probe: { languages: seen.join(',') }, gate: { uiLocale: declared[0], voiceDefaultLang: expect.voice, requiredMessage: expect.requiredMessage },
    preset: studio, languages: declared, headless, hostLayout: HOST, launchArgs: macUiLanguageArgs(declared[0]), switches: {} }).checks.find((c) => c.id === 'languages');
}

test('gate: passes each list of the table as declared and fails it with a tag the profile did not declare', () => {
  for (const { code, list } of all) {
    for (const headless of [true, false]) {
      assert.equal(languagesCheck(list, list, headless).ok, true, `${code}: ${list}`);
      for (const extra of ['en-GB', 'en-US'].filter((t) => !list.includes(t))) {
        const r = languagesCheck(list, [...list, extra], headless);
        assert.equal(r.ok, false, `${code}: ${list} + ${extra}`);
        assert.match(r.detail, new RegExp(`stray: ${extra}`));
      }
    }
  }
});

test('gate: what AdsPower made of the old lists still fails against them', () => {
  for (const [declared, seen] of [['en-GB,en', 'en-GB,en,en-US'], ['en-AU,en-US,en', 'en-AU,en-US,en,en-GB'], ['en-CA,en', 'en-CA,en,en-US,en-GB'], ['en-PH,en-US,en', 'en-PH,en-US,en,en-GB']]) {
    assert.equal(languagesCheck(declared.split(','), seen.split(','), true).ok, false, declared);
  }
});

test('gate: the declared tags in another order fail too', () => {
  assert.equal(languagesCheck(['en-GB', 'en-US', 'en'], ['en-GB', 'en', 'en-US'], true).ok, false);
});
