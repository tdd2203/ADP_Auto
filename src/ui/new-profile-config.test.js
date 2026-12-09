// The Cấu hình screen's server side: catalogue and expected score from src/browser/adspower, saving through its
// settings file (a temporary one here: the real data/new-profile-settings.json is never touched), the risky-value
// latch, short Vietnamese errors, and the proxy countries the page gets (no host, no login).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower, PROJECT_ROOT, SettingsError } from '../browser/adspower/index.js';
import { createNewProfileConfig, settingsError, countryChoices } from './new-profile-config.js';

const REAL_FILE = path.join(PROJECT_ROOT, 'data', 'new-profile-settings.json');
const realBefore = fs.existsSync(REAL_FILE) ? fs.statSync(REAL_FILE).mtimeMs : null;
const dirs = [];
test.after(() => {
  dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  assert.equal(fs.existsSync(REAL_FILE) ? fs.statSync(REAL_FILE).mtimeMs : null, realBefore, 'the real settings file was not written');
});

const COUNTRIES = new Map([
  ['1', { country: 'VN', source: 'profiles', measuredAt: null }],
  ['2', { country: 'VN', source: 'open', measuredAt: '2026-12-03T00:00:00Z' }],
  ['3', { error: 'PROXY_COUNTRY_UNMEASURED', message: 'Chưa đo' }],
  ['4', { country: 'US', source: 'profiles', measuredAt: null }],
]);

function setup({ countries = COUNTRIES } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-npc-'));
  dirs.push(dir);
  const ads = new AdsPower({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', minGapMs: 0, slowGapMs: 0, hostChip: 'Apple M4 Max',
    kernelSettingsFile: path.join(dir, 'k.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), proxyCountryFile: path.join(dir, 'pc.json'),
    newProfileSettingsFile: path.join(dir, 'new-profile-settings.json') });
  const seen = [];
  ads.proxyCountries = async (opts) => { seen.push(opts); return countries; };
  ads.call = async () => { throw new Error('no AdsPower call expected'); };
  const raw = [{ profile_id: 'p', user_proxy_config: { proxy_user: 'u', proxy_password: 'secret' } }];
  const cfg = createNewProfileConfig({ ads, rawProfiles: () => raw, os: 'mac' });
  return { ads, cfg, seen, raw, file: ads.cfg.newProfileSettingsFile };
}

test('get: country from the proxies (most proxies first), catalogue with editable and locked items, expected score', async () => {
  const t = setup();
  await t.cfg.proxies(); // the copy of the countries (the view never waits for it)
  const v = await t.cfg.get();
  assert.deepEqual(v.countries, [{ code: 'VN', proxies: 2 }, { code: 'US', proxies: 1 }]);
  assert.equal(v.country, 'VN');
  assert.equal(t.seen[0].profiles, t.raw, 'the raw list goes to proxyCountries');
  assert.ok(v.catalog.some((i) => i.editable) && v.catalog.some((i) => !i.editable && i.lockReason));
  assert.equal(v.forecast.kind, 'du-kien');
  assert.equal((await t.cfg.get({ country: 'us' })).country, 'US');
  assert.equal((await t.cfg.get({ country: 'JP' })).country, 'VN', 'a country no proxy has is not shown');
  assert.equal(fs.existsSync(t.file), false, 'reading writes nothing');
});

test('get with no measured proxy: no country, no score, language list not editable', async () => {
  const t = setup({ countries: new Map([['3', { error: 'PROXY_COUNTRY_UNMEASURED', message: 'x' }]]) });
  await t.cfg.proxies();
  const v = await t.cfg.get();
  assert.equal(v.country, null);
  assert.equal(v.forecast, null);
  assert.deepEqual(v.countries, []);
  assert.equal(v.catalog.find((i) => i.key === 'language_lists').options.length, 0);
});

test('forecast of unsaved choices writes nothing; a rejected value is shown failing, never saved', async () => {
  const t = setup();
  // The score is measured on Chrome 155 only; the default list is 158 (2026-12-10), which would leave every group unmeasured.
  fs.writeFileSync(t.ads.cfg.kernelSettingsFile, JSON.stringify({ versions: [{ version: '155', weight: 1 }, { version: '158', weight: 0 }], updated_at: new Date().toISOString() }));
  const base = t.cfg.forecast({ country: 'VN', settings: {} });
  const changed = t.cfg.forecast({ country: 'VN', settings: { webrtc: 'local', canvas: '0' } });
  assert.ok(changed.risks.some((r) => r.key === 'webrtc'));
  assert.ok(changed.groups.some((g) => g.state === 'fail' && g.reason));
  assert.ok(base.score === null || changed.score === null || changed.score <= base.score);
  assert.equal(fs.existsSync(t.file), false);
  assert.equal(t.cfg.forecast({ country: '' }), null);
  assert.throws(() => t.cfg.forecast({ country: 'VN', settings: { ua: 'x' } }), (e) => e.status === 409 && /bị khóa/.test(e.message) && !/ua/.test(e.message));
});

test('save: a risky value needs acceptRisk; a rejected one is refused in short words; reset goes back', async () => {
  const t = setup();
  await t.cfg.proxies();
  await assert.rejects(t.cfg.save({ patch: { webrtc: 'local' }, country: 'VN' }), (e) => e.status === 409 && e.risky?.[0].key === 'webrtc' && /rủi ro/.test(e.message));
  assert.equal(fs.existsSync(t.file), false, 'nothing written before the confirmation');
  const v = await t.cfg.save({ patch: { webrtc: 'local' }, country: 'VN', acceptRisk: true });
  assert.equal(v.saved.webrtc, 'local');
  assert.equal(JSON.parse(fs.readFileSync(t.file, 'utf8')).overrides.webrtc, 'local');
  await assert.rejects(t.cfg.save({ patch: { speech_switch: '1' }, country: 'VN', acceptRisk: true }), (e) => e.status === 400 && /^Giọng đọc: giá trị này bị loại/.test(e.message));
  await assert.rejects(t.cfg.save({ patch: { nope: '1' }, country: 'VN' }), (e) => /không còn trong cấu hình/.test(e.message) && !/nope/.test(e.message));
  await assert.rejects(t.cfg.save({ patch: {}, country: 'VN' }), /Chưa đổi mục nào/);
  const ok = await t.cfg.save({ patch: { location: 'block' }, country: 'VN' });
  assert.equal(ok.saved.location, 'block', 'a value that is not risky needs no confirmation');
  const back = await t.cfg.reset({ keys: ['webrtc'], country: 'VN' });
  assert.deepEqual(back.saved, { location: 'block' });
  assert.deepEqual((await t.cfg.reset({ country: 'VN' })).saved, {});
});

test('a damaged settings file is reported (not silently the defaults) and the reset clears it', async () => {
  const t = setup();
  fs.mkdirSync(path.dirname(t.file), { recursive: true });
  fs.writeFileSync(t.file, '{oops');
  const v = await t.cfg.get();
  assert.match(v.problem, /bị hỏng.*Đặt lại mặc định/);
  assert.ok(!v.problem.includes(t.file), 'no file path on the page');
  assert.deepEqual((await t.cfg.reset({})).problem, null);
});

test('errors: every SettingsError code becomes a short Vietnamese sentence without the code name', () => {
  for (const code of ['SETTING_UNKNOWN', 'SETTING_LOCKED', 'SETTING_VALUE', 'SETTING_REJECTED', 'SETTINGS_BROKEN', 'SETTINGS_BUSY']) {
    const e = settingsError(new SettingsError(code, `raw message for ${code} /tmp/x.json`, 'webrtc'));
    assert.ok(e.status >= 400 && e.message.length < 90, code);
    assert.ok(!/SETTING|\/tmp|raw message/.test(e.message), `${code}: ${e.message}`);
  }
  const other = new Error('x');
  assert.equal(settingsError(other), other);
});

test('proxy list for the page: id, country or a reason; nothing else', async () => {
  const t = setup();
  const { proxies: list } = await t.cfg.proxies();
  assert.deepEqual(list.map((p) => Object.keys(p).sort()), list.map(() => ['country', 'id', 'reason']));
  assert.deepEqual(list.map((p) => p.country), ['VN', 'VN', null, 'US']);
  assert.match(list[2].reason, /^chưa rõ nước$/);
  assert.deepEqual(countryChoices([{ country: 'US' }, { country: null }]), [{ code: 'US', proxies: 1 }]);
});
