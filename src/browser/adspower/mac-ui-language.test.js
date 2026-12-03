// Round 10: this computer's system language must not show through a new Mac profile that declares another one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyProfile } from './fingerprint-verify.js';
import { COUNTRY_LANGUAGE_LISTS } from './languages.js';
import { GATE_PROBE } from './gate-probe.js';
import { MAC_PRESETS, MAC_UI_LANGUAGES, macUiLanguageArgs, macUiExpectation, parseMacMonitors } from '../../platform/index.js';

const studio = MAC_PRESETS.find((p) => p.key === 'mac_studio_m4_max_16c');
const HOST = parseMacMonitors({ separateSpaces: true, scrollerStyle: 0, screens: [{ frame: [0, 0, 3840, 2160], visible: [0, 0, 3840, 2130], scale: 1, depth: 24, p3: true }] });
const leads = [...new Set(Object.values(COUNTRY_LANGUAGE_LISTS).flat().map((l) => l[0]))];

test('every first language of the country table has a UI language and a measured expectation', () => {
  assert.deepEqual(leads.filter((l) => !MAC_UI_LANGUAGES[l] || !macUiExpectation(l)), []);
  assert.equal(macUiExpectation('zh-TW'), null);
  // The expected voice and message are those of the language AdsPower gives the browser.
  assert.deepEqual(macUiExpectation('en-PH'), macUiExpectation('en-US'));
  assert.deepEqual(macUiExpectation('en-CA'), macUiExpectation('en-US'));
});

test('en-PH is an English browser: en-US stands before fil in every list that leads with en-PH', () => {
  assert.deepEqual(macUiLanguageArgs('en-PH'), ['-AppleLanguages', '(en-US)']);
  for (const list of COUNTRY_LANGUAGE_LISTS.PH.filter((l) => l[0] === 'en-PH')) {
    assert.ok(list.includes('en-US') && (!list.includes('fil') || list.indexOf('en-US') < list.indexOf('fil')), String(list));
  }
});

/** The `languages` check of a page that reads `ui` on a profile with this list. */
function languagesCheck({ languages, ui, headless = true, hostLayout = HOST, os = 'mac', preset = studio }) {
  const gate = { uiLocale: ui.locale, voiceDefaultLang: ui.voice, requiredMessage: ui.message };
  return verifyProfile({ os, probe: { languages: languages.join(',') }, gate, preset, languages, headless, hostLayout, launchArgs: macUiLanguageArgs(languages[0]), switches: {} })
    .checks.find((c) => c.id === 'languages');
}
const EN = { locale: 'en-US', voice: 'en-US', message: 'Please fill out this field.' };
const VI = { locale: 'vi', voice: 'vi-VN', message: 'Vui lòng điền vào trường này.' };

test('gate: the browser must speak the first language of the profile, hidden and shown', () => {
  for (const headless of [true, false]) {
    const en = ['en-US', 'en', 'vi-VN', 'vi'];
    assert.equal(languagesCheck({ languages: en, ui: EN, headless }).ok, true);
    assert.equal(languagesCheck({ languages: ['vi-VN', 'vi'], ui: VI, headless }).ok, true);
    // Each item of this computer's language alone fails it.
    for (const key of ['locale', 'voice', 'message']) {
      const bad = languagesCheck({ languages: en, ui: { ...EN, [key]: VI[key] }, headless });
      assert.equal(bad.ok, false, key);
      assert.match(bad.detail, new RegExp(`uiLanguage\\(${headless ? 'hidden' : 'shown'}\\)`));
    }
    assert.equal(languagesCheck({ languages: en, ui: { locale: undefined, voice: null, message: null }, headless }).ok, false, 'not read');
  }
});

test('gate: reported only where the profile need not declare this computer, and absent on Windows', () => {
  const en = ['en-US', 'en'];
  const rebuilt = languagesCheck({ languages: en, ui: VI, hostLayout: null });
  assert.equal(rebuilt.ok, true);
  assert.match(rebuilt.detail, /reported only.*defaultVoice="vi-VN"/);
  // An unmeasured first language: voice and message are not checked, the locale still is.
  const unmeasured = languagesCheck({ languages: ['zh-TW', 'zh'], ui: { ...VI, locale: 'zh-TW' } });
  assert.equal(unmeasured.ok, true, unmeasured.detail);
  assert.match(unmeasured.detail, /never measured/);
  const leaked = languagesCheck({ languages: ['zh-TW', 'zh'], ui: VI });
  assert.equal(leaked.ok, false);
  assert.match(leaked.detail, /locale="vi" is not zh/);
  const win = languagesCheck({ languages: en, ui: VI, os: 'windows', preset: {} });
  assert.equal(win.ok, true);
  assert.doesNotMatch(win.detail, /uiLanguage/);
  // The navigator list is still held exactly.
  assert.equal(verifyProfile({ os: 'mac', probe: { languages: 'vi-VN,vi' }, gate: {}, preset: studio, languages: en, hostLayout: null }).checks.find((c) => c.id === 'languages').ok, false);
});

test('gate: an unmeasured first language says that -AppleLanguages is not required of it', () => {
  const detail = (languages) => verifyProfile({ os: 'mac', probe: {}, gate: {}, preset: studio, languages, hostLayout: HOST, launchArgs: macUiLanguageArgs(languages[0]), switches: {} })
    .checks.find((c) => c.id === 'launchArgs').detail;
  assert.match(detail(['zh-TW', 'zh']), /-AppleLanguages not required: the first language "zh-TW" was never measured/);
  assert.doesNotMatch(detail(['en-US', 'en']), /not required/);
});

test('the gate probe reads the three items', () => {
  for (const key of ['uiLocale', 'voiceDefaultLang', 'requiredMessage']) assert.ok(GATE_PROBE.includes(`out.${key} =`), key);
});
