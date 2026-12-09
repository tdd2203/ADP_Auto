// New-profile settings: the catalogue and its ratings, saving, what createProfile then sends, the preview and the
// forecast score. A fake API records the calls. Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower, SettingsError, PROJECT_ROOT } from './index.js';
import { describeNewProfile } from './create-preview.js';
import { parameterCatalog } from './param-catalog.js';
import { forecastScore } from './score-forecast.js';
import { EDITABLE, LOCKED, RATINGS, SOURCES, layoutFor } from './setting-options.js';
import { verifyProfile } from './fingerprint-verify.js';
import { applySettings, writeNewProfileSettings, resetNewProfileSettings, NARROWED } from './new-profile-settings.js';
import { WINDOWS_PRESETS, MAC_PRESETS, presetsForOs } from './hardware-presets.js';
import { parseScreenLayout, parseScreenInfoArg } from '../../platform/index.js';

const BUILD = '158.0.8127.37';
const M4 = 'Apple M4 Max';
// Both machines of the chip unless a test names the host's form: nothing here depends on the computer running it.
const MAC = { os: 'mac', hostChip: M4, hostForm: null };
const DESKTOP = { ...MAC, hostForm: 'desktop' };
const NOTEBOOK = { ...MAC, hostForm: 'laptop' };
const WIN = { os: 'windows', hostChip: null };
const preset = (key) => [...MAC_PRESETS, ...WINDOWS_PRESETS].find((p) => p.key === key);
const m4 = preset('mac_m4_max_16c');

class FakeAds extends AdsPower {
  calls = [];
  direct = [];
  constructor(options = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-settings-'));
    super({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', minGapMs: 0, slowGapMs: 0, hostChip: M4, hostForm: null, kernelBuild: () => BUILD,
      kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'),
      newProfileSettingsFile: path.join(dir, 'data', 'new-profile-settings.json'), ...options });
  }
  async assertAccount() { this.calls.push(['account']); }
  async assertChromeKernelDownloaded() {}
  async call(command, params) {
    this.calls.push([command, structuredClone(params)]);
    return command === 'create-browser' ? { profile_id: 'abc123', profile_no: '1' } : {};
  }
  damage(text) {
    fs.mkdirSync(path.dirname(this.cfg.newProfileSettingsFile), { recursive: true });
    fs.writeFileSync(this.cfg.newProfileSettingsFile, text);
  }
  async create(options = {}, params = {}) {
    const real = globalThis.fetch;
    this.calls = [];
    this.direct = [];
    globalThis.fetch = async (_url, init) => {
      this.direct.push(JSON.parse(init.body).fingerprint_config);
      return { status: 200, text: async () => '{"code":0,"data":{}}' };
    };
    try {
      const result = await this.createProfile({ name: 'TEST-settings', proxyid: '1', ...params }, { os: 'mac', preset: m4, country: 'VN', fresh: true, ...options });
      const body = this.calls.find(([c]) => c === 'create-browser')[1];
      return { result, body, fp: body.fingerprint_config, launchArgs: this.calls.find(([c]) => c === 'update-browser')?.[1].launch_args ?? null,
        languages: this.direct.find((d) => d.language)?.language };
    } finally {
      globalThis.fetch = real;
    }
  }
}

const refused = (fn, code) => assert.throws(fn, (e) => e instanceof SettingsError && e.code === code);
const CONTEXTS = [MAC, DESKTOP, NOTEBOOK, { os: 'mac', hostChip: 'Apple M3', hostForm: null }, { os: 'mac', hostChip: null, hostForm: null }, WIN]
  .flatMap((c) => ['VN', 'US', 'JP'].map((country) => ({ ...c, country })));
const rejected = (promise, code) => assert.rejects(promise, (e) => e instanceof SettingsError && e.code === code);
const allOptions = () => CONTEXTS.flatMap((ctx) => Object.entries(EDITABLE).flatMap(([key, spec]) => spec.options(ctx).map((o) => ({ ctx, key, ...o }))));

// ---- the catalogue ------------------------------------------------------------------------------

/** What the quoted sentence must contain to show THAT rating of THAT value on that host: [basis, ...words]. */
function proof({ ctx, key, value, rating }) {
  const mac = ctx.os === 'mac';
  const table = {
    'hardware_preset hop-ly': ['do', value, '100%'],
    'hardware_preset bi-cong-loai': ['luat', "check('hostGpu'", 'preset?.chip === hostChip'],
    'screens hop-ly': ['do', value, 'dpr 2', '26 kiểm, 0 trượt'],
    'hardware_preset=mac_studio_m4_max_16c hop-ly': ['do', '8/8 đạt 26/26', 'Mac Studio 4'],
    'screens=3840x2160 hop-ly': ['do', '3840x2160@1', '8/8 đạt 26/26'],
    'screens=2560x1440 hop-ly': ['do', '2560x1440@1', '8/8 đạt 26/26'],
    'language_lists hop-ly': ['do', `\`${value}\``, 'cổng `languages` đạt'],
    'webrtc=forward hop-ly': ['do', '`forward`', 'IP thật của máy | 0 ở 3/3'],
    'webrtc=local rui-ro': ['luat', "'local' shows the real IP"],
    'speech_switch=0 hop-ly': ['do', '`speech_switch` `0`', 'cổng `voices` đạt 6/6'],
    'speech_switch=1 bi-cong-loai': mac ? ['luat', "`'1'` replace", 'khác đúng 67'] : ['luat', "`'1'` replace", 'replaced voice list has no local voice', '0 local'],
    'webgpu_switch=1 hop-ly': ['do', '`webgpu_switch` `1`', 'cổng `webgpu` đạt 6/6'],
    'webgpu_switch=0 bi-cong-loai': mac ? ['luat', "'0': WebGPU disabled", 'webgpuAdapter === true'] : ['luat', '`webgpu_switch` 0', 'trả `null`'],
    'webgpu_switch=2 rui-ro': ['do', '`webgpu_switch` 2', 'máy thật'],
    'canvas=1 rui-ro': ['do', 'Nhiễu canvas phát hiện được'],
    // rounds 20-24: clean (canvas off) measured on a Mac; middle (webgl_image + client_rects off) passes the gate; Windows has no rules for either
    'canvas=0 hop-ly': ['do', 'Chrome 158 thật ở cả ba hash', 'lô ≤ 10'],
    'webgl_image=1 rui-ro': ['do', 'Phép WebGL lộ mạnh', 'biến mất ở M'],
    'webgl_image=0 hop-ly': ['do', 'Chrome 158 thật ở cả ba hash'],
    'webgl_image=0 rui-ro': ['do', 'PNG của canvas WebGL', 'bị nhiễu canvas đổi 1 đơn vị'],
    'webgl_image=0 bi-cong-loai': ['luat', 'middleNoise: false'],
    'canvas=1 bi-cong-loai': ['luat', 'middleNoise: false'], // Windows: canvas on beside the default (off) others is the middle combination
    'client_rects=0 hop-ly': ['do', 'Nhiễu khung chữ không hiện ra ở phép thử nào'],
    'client_rects=0 bi-cong-loai': ['luat', 'middleNoise: false'],
    'audio=1 hop-ly': mac ? ['do', '`audio` `1`', '`dedupAudio` đạt 6/6'] : ['do', "`audio: '1'`", 'có khác, **chép được**'],
    'audio=0 bi-cong-loai': ['luat', "**không có** `audio: '1'`", 'không có `audio_id`', 'cùng hash audio'],
    'media_devices=0 rui-ro': ['luat', "MediaDevicesMask      '0': neither", "The computer's own"],
    'mac_address_config=0 rui-ro': ['luat', 'model 0: absent', "The computer's own"],
    'device_name_switch=0 rui-ro': ['luat', "DeviceName                           '0': absent", "The computer's own"],
  };
  return table[`${key}=${value} ${rating}`] ?? table[`${key} ${rating}`];
}

const text = (file) => fs.readFileSync(path.join(PROJECT_ROOT, file), 'utf8');

test('every rating other than chua-do quotes the sentence that shows that value, with its kind of ground', () => {
  const rows = allOptions();
  assert.ok(rows.length > 200);
  for (const o of rows) {
    const where = `${o.ctx.os}/${o.ctx.hostChip}/${o.ctx.country} ${o.key}=${o.value} ${o.rating}`;
    assert.ok(RATINGS.includes(o.rating), where);
    if (o.rating === 'chua-do') {
      assert.deepEqual([o.basis, o.source], [null, null], where);
      continue;
    }
    const expected = proof(o);
    assert.ok(expected, `${where}: no expected proof; a new rating needs one`);
    const [basis, ...words] = expected;
    assert.equal(o.basis, basis, where);
    assert.ok(o.source, `${where} has no source`);
    const quoted = [o.source.quote, o.source.and?.quote].filter(Boolean).join(' | ');
    for (const word of words) assert.ok(quoted.includes(word), `${where}: "${quoted}" does not show ${word}`);
    if (basis === 'do') assert.ok(o.source.measured, `${where}: measured without a date`);
    if (o.rating === 'bi-cong-loai') assert.equal(o.basis, 'luat', where);
  }
  // What was measured on the M4 Max is claimed on no other Mac chip, nor on Windows.
  for (const o of rows) {
    if (o.basis === 'do' && o.ctx.os === 'mac') assert.equal(o.ctx.hostChip, M4, `${o.key}=${o.value}`);
    if (o.ctx.os === 'windows' && o.basis === 'do') assert.ok(['webgpu_switch=2', 'audio=1'].includes(`${o.key}=${o.value}`), `${o.key}=${o.value}`);
  }
});

test('every source quotes text that really is in that file', () => {
  for (const source of [...Object.values(SOURCES), ...allOptions().map((o) => o.source).filter(Boolean)].flatMap((x) => [x, x.and].filter(Boolean))) {
    assert.ok(text(source.file).includes(source.quote), `${source.file} does not contain ${JSON.stringify(source.quote)}`);
    if (source.measured) assert.match(source.measured, /^2026-\d\d-\d\d$/);
  }
});

const RAW = path.join(PROJECT_ROOT, 'out', 'score', 'round-02');
test('the sentences transcribed from round 2 say what its raw files hold', { skip: !fs.existsSync(RAW) && 'out/ is not in git' }, () => {
  const rows = JSON.parse(fs.readFileSync(path.join(RAW, 'profiles.json'), 'utf8')).profiles;
  assert.equal(rows.length, 6);
  const passed = (r, id) => r.gate.checks.find((c) => c.id === id)?.ok === true;
  for (const r of rows) {
    assert.equal(r.preset, 'mac_m4_max_16c');
    const fp = r.created.fingerprint_config;
    assert.deepEqual([fp.webrtc, fp.speech_switch, fp.webgl_config.webgpu.webgpu_switch, fp.webgl_image, fp.audio, fp.canvas], ['forward', '0', '1', '1', '1', '1']);
    for (const id of ['languages', 'voices', 'webgpu', 'noise:webgl_image_id', 'audioStable', 'dedupAudio']) assert.ok(passed(r, id), id);
    assert.match(r.gate.checks.find((c) => c.id === 'voices').detail, /^voices=199 local=180/);
    assert.match(r.gate.checks.find((c) => c.id === 'webgpu').detail, /"apple"\/"metal-3"/);
  }
  const lists = rows.map((r) => r.created.languages.join(','));
  for (const list of ['vi-VN,vi', 'vi-VN,vi,en-US,en', 'en-US,en,vi-VN,vi']) assert.equal(lists.filter((l) => l === list).length, 2, list);
  const web = JSON.parse(fs.readFileSync(path.join(RAW, 'external.json'), 'utf8'));
  const settings = JSON.stringify(web).match(/"webrtcSetting":"\w+"/g);
  assert.deepEqual(settings, Array(3).fill('"webrtcSetting":"forward"'));
});

test('what a person reads (reasons, lock reasons, labels, notes, score rows): short, no code names, no inside talk', () => {
  const BANNED = ['vòng', 'chủ dự án', 'chốt', 'mã âm thanh', 'mã đồ họa', 'preset', 'seed', 'gate', 'fingerprint', 'hash', 'switch',
    'luật', 'lẫn tiếng', 'sau các lần sửa', 'client hints', 'wow64'];
  const catalogs = [MAC, WIN].flatMap((ctx) => parameterCatalog({ ...ctx, country: 'VN' }));
  const score = [MAC, WIN].flatMap((ctx) => forecastScore({ country: 'VN', ...ctx, settings: { speech_switch: '1' } }).groups);
  const reasons = [...allOptions().map((o) => o.reason), ...Object.values(LOCKED), ...catalogs.map((c) => c.lockReason).filter(Boolean),
    ...score.map((x) => x.reason), NARROWED,
    ...forecastScore({ country: 'VN', ...DESKTOP, hostLayout: THREE }).groups.map((x) => x.reason),
    ...[WIN, { ...MAC, kernelSettings: { versions: [{ version: '156', weight: 1 }] } }, { ...MAC, settings: { hardware_preset: ['mac_m3_8c'] } }].map((ctx) => forecastScore({ country: 'VN', ...ctx }).reason),
    ...forecastScore({ country: 'VN', ...MAC, settings: { hardware_preset: ['mac_m4_max_16c'] } }).groups.map((x) => x.reason)];
  for (const reason of reasons) assert.ok(reason && reason.split(/\s+/).length <= 12, `too long: ${reason}`);
  const labels = [...catalogs.map((c) => c.label), ...score.map((x) => x.label), ...Object.values(EDITABLE).map((e) => e.label)];
  const preview = [MAC, WIN, { ...DESKTOP, hostLayout: THREE }].flatMap((ctx) => describeNewProfile({ country: 'VN', ...ctx }));
  const notes = [...preview.map((i) => i.note).filter(Boolean), preview.find((i) => i.key === 'proxy').value];
  assert.ok(notes.length > 20);
  for (const note of notes) assert.doesNotMatch(note, /'[^']*'|\[|--[a-z]|createProfile|proxyid|random_ua|fr-FR|\bCLI\b|\bDNT\b/, note);
  for (const words of [...reasons, ...labels, ...notes]) {
    for (const word of BANNED) assert.ok(!words.toLowerCase().includes(word), `"${word}" in: ${words}`);
    const plain = words.replace(/Web(GL|GPU|RTC)|AdsPower|macOS/g, '');
    assert.doesNotMatch(plain, /[_`{}=]|[a-z][A-Z]|\w\(\)/, words);
  }
  const tech = Object.fromEntries(catalogs.filter((c) => c.tech).map((c) => [c.key, c.tech]));
  assert.deepEqual([tech.hardware_concurrency, tech.device_memory, tech['client_hints.wow64']], ['hardwareConcurrency', 'deviceMemory', 'client_hints.wow64']);
  assert.match(tech.noise_seeds, /canvas_id/);
});

for (const ctx of [MAC, WIN]) {
  test(`${ctx.os}: the catalogue lists every item of a new profile, editable or locked with a reason; defaults are what is sent`, () => {
    const items = describeNewProfile({ country: 'VN', ...ctx });
    const catalog = parameterCatalog({ ...ctx, country: 'VN' });
    assert.deepEqual(catalog.map((c) => c.describes), items.map((i) => i.key));
    for (const entry of catalog) {
      if (!entry.editable) {
        assert.ok(entry.lockReason, `${entry.key} is locked without a reason`);
        assert.deepEqual(entry.options, []);
        continue;
      }
      assert.deepEqual(entry.current, entry.default);
      for (const v of [entry.default].flat()) {
        const o = entry.options.find((x) => x.value === v);
        assert.ok(o, `${entry.key}: default ${v} is not an option`);
        assert.notEqual(o.rating, 'bi-cong-loai', `${entry.key}: the default is rejected`);
      }
      const shown = items.find((i) => i.key === entry.describes).value;
      if (entry.multi) continue;
      assert.deepEqual(entry.default, entry.key === 'mac_address_config' ? shown.model : shown, entry.key);
    }
    assert.equal(catalog.filter((c) => c.editable).length, Object.keys(EDITABLE).length);
  });
}

test('rule 7 and the other derived items are locked; without a country no value is claimed', () => {
  const catalog = parameterCatalog({ ...MAC });
  for (const key of ['kernel_version', 'browser_kernel_config', 'ua', 'client_hints.platform', 'client_hints.platform_version']) {
    assert.equal(catalog.find((c) => c.key === key).editable, false, key);
  }
  assert.equal(parameterCatalog({ ...WIN }).find((c) => c.key === 'random_ua').editable, false);
  assert.deepEqual(catalog.find((c) => c.key === 'language_lists').options, []);
  assert.equal(catalog.find((c) => c.key === 'timezone').default, null);
});

test('ratings the owner asked to see as measured', () => {
  const of = (ctx, key, value) => EDITABLE[key].options({ country: 'VN', ...ctx }).find((o) => o.value === value);
  assert.equal(of(MAC, 'canvas', '1').rating, 'rui-ro');
  assert.match(of(MAC, 'canvas', '1').reason, /phát hiện được/);
  assert.equal(of(MAC, 'canvas', '1').basis, 'do');
  for (const [key, value] of [['speech_switch', '0'], ['webgpu_switch', '1']]) assert.equal(of(WIN, key, value).rating, 'chua-do', `windows ${key}=${value}`);
  assert.equal(of(WIN, 'canvas', '1').rating, 'bi-cong-loai'); // beside the Windows defaults (off) it makes the middle combination
  assert.equal(of({ ...WIN, noise: { canvas: '0', webgl_image: '1', client_rects: '1' } }, 'canvas', '1').rating, 'chua-do'); // batch: round 7 was measured on a Mac
  // Noise modes (rounds 20-24): on the measured Mac, clean = canvas off (risk, measured), clean = the new default on macOS, middle passes, batch = leak.
  assert.deepEqual([of(MAC, 'canvas', '0').rating, of(MAC, 'canvas', '0').basis], ['hop-ly', 'do']);
  assert.match(of(MAC, 'canvas', '0').reason, /Chrome thật.*dưới 10 tài khoản/);
  assert.deepEqual([of(MAC, 'webgl_image', '0').rating, of(MAC, 'client_rects', '0').rating], ['hop-ly', 'hop-ly']);
  // canvas on beside webgl_image off (the "middle" combination): a known light leak -> rui-ro, by what was measured only
  const MIDDLE = { ...MAC, noise: { canvas: '1', webgl_image: '0', client_rects: '0' } };
  assert.deepEqual([of(MIDDLE, 'canvas', '1').rating, of(MIDDLE, 'webgl_image', '0').rating, of(MIDDLE, 'webgl_image', '0').basis], ['rui-ro', 'rui-ro', 'do']);
  assert.match(of(MIDDLE, 'webgl_image', '0').reason, /còn chỗ lộ nhẹ/);
  assert.match(of(MAC, 'webgl_image', '0').reason, /như Chrome thật/);
  assert.equal(of(MIDDLE, 'client_rects', '0').rating, 'hop-ly');
  for (const ctx of [MAC, MIDDLE]) for (const key of ['canvas', 'webgl_image', 'client_rects']) for (const o of EDITABLE[key].options({ country: 'VN', ...ctx })) assert.doesNotMatch(o.reason, /không khớp/);
  const BATCH = { ...MAC, noise: { canvas: '1', webgl_image: '1', client_rects: '1' } };
  assert.deepEqual([of(BATCH, 'webgl_image', '1').rating, of(BATCH, 'webgl_image', '1').basis], ['rui-ro', 'do']);
  assert.match(of(BATCH, 'webgl_image', '1').reason, /lộ WebGL/);
  assert.equal(of(MAC, 'webgl_image', '1').rating, 'chua-do', 'webgl_image on alone is no measured combination');
  assert.equal(of(MAC, 'client_rects', '1').rating, 'chua-do');
  // per-field: both values offered, never locked; an unmeasured combination (webgl_image on with the others off) is chua-do
  for (const key of ['canvas', 'webgl_image', 'client_rects']) {
    assert.deepEqual(EDITABLE[key].options({ country: 'VN', ...MAC }).map((o) => o.value).sort(), ['0', '1'], key);
    for (const o of EDITABLE[key].options({ country: 'VN', ...MAC })) assert.notEqual(o.rating, 'bi-cong-loai', `${key}=${o.value}`);
  }
  assert.equal(of({ ...MAC, noise: { canvas: '0', webgl_image: '1', client_rects: '0' } }, 'canvas', '0').rating, 'chua-do');
  assert.equal(of({ ...MAC, noise: { canvas: '1', webgl_image: '1', client_rects: '1' } }, 'canvas', '1').rating, 'rui-ro', 'batch is a measured combination');
  // another Mac chip: nothing claimed; Windows (owner 2026-12-10): noise off is the default, not measured there (chua-do);
  // only the middle combination (canvas on, the other two off) is still refused by the host rules
  assert.equal(of({ os: 'mac', hostChip: 'Apple M3' }, 'webgl_image', '0').rating, 'chua-do');
  for (const [key, value] of [['canvas', '0'], ['webgl_image', '0'], ['client_rects', '0']]) assert.equal(of(WIN, key, value).rating, 'chua-do', `windows ${key}=${value}`);
  const WIN_MIDDLE = { ...WIN, noise: { canvas: '1', webgl_image: '0', client_rects: '0' } };
  for (const key of ['webgl_image', 'client_rects']) assert.equal(of(WIN_MIDDLE, key, '0').rating, 'bi-cong-loai', `windows middle ${key}=0`);
  assert.deepEqual([EDITABLE.webgl_image.default(MAC), EDITABLE.client_rects.default(MAC), EDITABLE.canvas.default(MAC)], ['0', '0', '0']);
  assert.deepEqual([EDITABLE.webgl_image.default(WIN), EDITABLE.client_rects.default(WIN), EDITABLE.canvas.default(WIN)], ['0', '0', '0']);
  for (const [key, value] of [['audio', '0'], ['speech_switch', '1'], ['webgpu_switch', '0']]) {
    assert.equal(of(MAC, key, value).rating, 'bi-cong-loai', `${key}=${value}`);
  }
  assert.equal(of(MAC, 'hardware_preset', 'mac_m3_8c').rating, 'bi-cong-loai');
  assert.equal(of(MAC, 'webrtc', 'forward').rating, 'hop-ly');
  assert.equal(of({ os: 'mac', hostChip: 'Apple M3' }, 'webrtc', 'forward').rating, 'chua-do');
});

// ---- saving ------------------------------------------------------------------------------------

test('save keeps only what differs, merges language lists per country, and resets', async () => {
  const ads = new FakeAds();
  assert.deepEqual(ads.getNewProfileSettings().overrides, {});
  await ads.setNewProfileSettings({ webrtc: 'proxy', canvas: '0', screens: [...STUDIO_SCREENS, ...LAPTOP_SCREENS] }, { os: 'mac' });
  assert.deepEqual(ads.getNewProfileSettings().overrides, { webrtc: 'proxy' });
  await ads.setNewProfileSettings({ language_lists: { VN: ['vi-VN,vi'] } }, { os: 'mac' });
  await ads.setNewProfileSettings({ language_lists: { US: ['en-US,en'], GB: ['en-US,en,en-GB'] } }, { os: 'mac' });
  assert.deepEqual(ads.getNewProfileSettings().overrides.language_lists, { VN: ['vi-VN,vi'], GB: ['en-US,en,en-GB'] }); // US has only that list
  await ads.setNewProfileSettings({ language_lists: { VN: null }, webrtc: null }, { os: 'mac' });
  assert.deepEqual(ads.getNewProfileSettings().overrides, { language_lists: { GB: ['en-US,en,en-GB'] } });
  await ads.setNewProfileSettings({ webrtc: 'local' }, { os: 'mac' }); // a risk may be saved
  assert.deepEqual((await ads.resetNewProfileSettings(['webrtc'])).overrides, { language_lists: { GB: ['en-US,en,en-GB'] } });
  assert.deepEqual((await ads.resetNewProfileSettings()).overrides, {});
  assert.deepEqual(ads.getNewProfileSettings().overrides, {});
});

const refusals = {
  SETTING_UNKNOWN: [{ nope: '1' }, { fingerprint_config: {} }, { cookie: 'x' }, { gate: false }, { constructor: null }],
  SETTING_LOCKED: ['kernel_version', 'browser_kernel_config', 'ua', 'random_ua', 'client_hints', 'client_hints.platform', 'language_switch', 'timezone', 'device_memory', 'remark']
    .map((key) => ({ [key]: 'x' })),
  SETTING_VALUE: [{ webrtc: 'sideways' }, { webrtc: ['forward'] }, { screens: [] }, { screens: ['800x600'] }, { screens: ['1512x982', '1512x982'] },
    { hardware_preset: 'mac_m4_max_16c' }, { language_lists: { XX: ['en'] } }, { language_lists: { VN: [] } }, { language_lists: { VN: ['fr-FR'] } }],
  SETTING_REJECTED: [{ speech_switch: '1' }, { webgpu_switch: '0' }, { audio: '0' }, { hardware_preset: ['mac_m3_8c'] }],
};
for (const [code, patches] of Object.entries(refusals)) {
  test(`save refuses with ${code} and writes nothing`, async () => {
    const ads = new FakeAds();
    await ads.setNewProfileSettings({ webrtc: 'proxy' }, { os: 'mac' });
    const before = fs.readFileSync(ads.cfg.newProfileSettingsFile, 'utf8');
    for (const patch of patches) await rejected(ads.setNewProfileSettings({ location: 'block', ...patch }, { os: 'mac' }), code);
    assert.equal(fs.readFileSync(ads.cfg.newProfileSettingsFile, 'utf8'), before);
  });
}

test('save: canvas off is allowed on macOS (clean, measured) and on Windows (its default since 2026-12-10); middle stays refused on Windows', async () => {
  const ads = new FakeAds();
  await ads.setNewProfileSettings({ canvas: '0' }, { os: 'mac' }); // the macOS default: nothing to keep
  assert.equal(ads.getNewProfileSettings().overrides.canvas, undefined);
  await ads.setNewProfileSettings({ canvas: '1' }, { os: 'mac' });
  assert.equal(ads.getNewProfileSettings().overrides.canvas, '1');
  const win = new FakeAds({ hostChip: null });
  await win.setNewProfileSettings({ canvas: '0' }, { os: 'windows' }); // the Windows default now: nothing to keep
  assert.equal(win.getNewProfileSettings().overrides.canvas, undefined);
  // canvas on with webgl_image and client_rects off is the middle combination: still refused on Windows
  await rejected(win.setNewProfileSettings({ canvas: '1' }, { os: 'windows' }), 'SETTING_REJECTED');
});

test('windows: a screen choice alone takes out the machines that have none of the sizes', async () => {
  const ads = new FakeAds({ hostChip: null });
  await ads.setNewProfileSettings({ screens: ['1366_768'] }, { os: 'windows' }); // desktops have none
  for (let i = 0; i < 25; i++) {
    const made = await ads.create({ os: 'windows', preset: undefined });
    assert.equal(preset(made.result.hardware_preset).form, 'laptop');
    assert.equal(made.fp.screen_resolution, '1366_768');
  }
});

// ---- machines and screens follow each other -----------------------------------------------------

const LAPTOP = 'mac_m4_max_16c';
const STUDIO = 'mac_studio_m4_max_16c';
const LAPTOP_SCREENS = ['1512x982', '1728x1117'];
const STUDIO_SCREENS = ['2560x1440', '3840x2160']; // both are monitors of the measuring computer
const entry = (settings, key) => parameterCatalog({ ...MAC, country: 'VN', settings }).find((c) => c.key === key);

test('choosing a machine is enough: its screens follow, offered and drawn', async () => {
  const ads = new FakeAds();
  const saved = (await ads.setNewProfileSettings({ hardware_preset: [STUDIO] }, { os: 'mac' })).overrides;
  assert.deepEqual(saved, { hardware_preset: [STUDIO] });
  const screens = entry(saved, 'screens');
  assert.deepEqual([screens.options.map((o) => o.value), screens.default, screens.current], [STUDIO_SCREENS, STUDIO_SCREENS, STUDIO_SCREENS]);
  assert.deepEqual(describeNewProfile({ country: 'VN', ...MAC, settings: saved }).find((i) => i.key === 'screen').value, STUDIO_SCREENS);
});

test('changing the machines rewrites a saved screen choice that no longer fits', async () => {
  const ads = new FakeAds();
  const set = async (patch) => (await ads.setNewProfileSettings(patch, { os: 'mac' })).overrides;
  await set({ screens: ['1512x982', '3840x2160'] });
  assert.deepEqual(await set({ hardware_preset: [LAPTOP] }), { hardware_preset: [LAPTOP], screens: ['1512x982'] });
  // the machine added back gets all its sizes, the narrowed one stays narrowed
  assert.deepEqual(await set({ hardware_preset: [LAPTOP, STUDIO] }), { screens: ['1512x982', ...STUDIO_SCREENS] });
  // nothing of the old choice fits: the new machine's sizes, which is its default and so is not stored
  await set({ screens: ['1512x982'] });
  assert.deepEqual(await set({ hardware_preset: [STUDIO] }), { hardware_preset: [STUDIO] });
  // the same when the machine choice is dropped
  await set({ screens: ['3840x2160'] });
  assert.deepEqual((await ads.resetNewProfileSettings(['hardware_preset'], { os: 'mac' })).overrides, { screens: ['3840x2160', ...LAPTOP_SCREENS] });
  // naming both in one change keeps both as said: a size of a machine that is left out is refused
  await rejected(ads.setNewProfileSettings({ hardware_preset: [LAPTOP], screens: ['3840x2160'] }, { os: 'mac' }), 'SETTING_VALUE');
  await set({ hardware_preset: [STUDIO], screens: ['3840x2160'] });
  await rejected(ads.setNewProfileSettings({ screens: ['1512x982'] }, { os: 'mac' }), 'SETTING_VALUE');
});

test('a screen choice alone leaves out the other machine, and every view says so', async () => {
  const ads = new FakeAds();
  const saved = (await ads.setNewProfileSettings({ screens: LAPTOP_SCREENS }, { os: 'mac' })).overrides;
  assert.deepEqual(saved, { screens: LAPTOP_SCREENS });
  for (let i = 0; i < 25; i++) assert.equal((await ads.create({ preset: undefined })).result.hardware_preset, LAPTOP);
  const item = describeNewProfile({ country: 'VN', ...MAC, settings: saved }).find((i) => i.key === 'hardware_preset');
  assert.deepEqual([item.value.map((m) => m.key), item.overridden, item.note], [[LAPTOP], true, NARROWED]);
  const machines = entry(saved, 'hardware_preset');
  assert.deepEqual([machines.current, machines.default, machines.note], [[LAPTOP], [LAPTOP, STUDIO], NARROWED]);
  assert.equal(entry({}, 'hardware_preset').note, undefined);
});

test('SETTINGS_BROKEN: a damaged file is reported, createProfile throws before anything, and reset clears it', async () => {
  for (const text of ['{', '[]', '{"version":2,"overrides":{}}', '{"version":1}', '']) {
    const ads = new FakeAds();
    ads.damage(text);
    refused(() => ads.getNewProfileSettings(), 'SETTINGS_BROKEN');
    try { ads.getNewProfileSettings(); } catch (e) { assert.match(e.message, /data\//); assert.ok(!e.message.includes(path.dirname(ads.cfg.newProfileSettingsFile)), 'no full path'); }
    await rejected(ads.setNewProfileSettings({ webrtc: 'proxy' }, { os: 'mac' }), 'SETTINGS_BROKEN');
    await assert.rejects(ads.create(), (e) => e.code === 'SETTINGS_BROKEN');
    assert.deepEqual(ads.calls, [], text);
    await ads.resetNewProfileSettings();
    await ads.create();
  }
});

test('a hand-edited or outdated file is checked again at create: nothing is created', async () => {
  for (const [overrides, code] of [[{ speech_switch: '1' }, 'SETTING_REJECTED'], [{ ua: 'x' }, 'SETTING_LOCKED'], [{ what: 1 }, 'SETTING_UNKNOWN'],
    [{ hardware_preset: ['mac_m3_8c'] }, 'SETTING_REJECTED'], [{ screens: ['800x600'] }, 'SETTING_VALUE']]) {
    const ads = new FakeAds();
    ads.damage(JSON.stringify({ version: 1, overrides }));
    await assert.rejects(ads.create(), (e) => e.code === code, JSON.stringify(overrides));
    assert.deepEqual(ads.calls, []);
  }
});

test('one write at a time: a save waits while another holds the file, then lands', async () => {
  const ads = new FakeAds();
  const file = ads.cfg.newProfileSettingsFile;
  await ads.setNewProfileSettings({ webrtc: 'proxy' }, { os: 'mac' });
  fs.writeFileSync(`${file}.lock`, 'someone else');
  let done = false;
  const saving = ads.setNewProfileSettings({ location: 'block' }, { os: 'mac' }).then(() => { done = true; });
  const resetting = ads.resetNewProfileSettings(['webrtc']);
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(done, false);
  assert.deepEqual(ads.getNewProfileSettings().overrides, { webrtc: 'proxy' });
  fs.rmSync(`${file}.lock`);
  await Promise.all([saving, resetting]);
  assert.deepEqual(ads.getNewProfileSettings().overrides, { location: 'block' });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]); // no lock, no temporary file
});

test('a lock held too long: SETTINGS_BUSY in Vietnamese, without a path, nothing written', async () => {
  const ads = new FakeAds();
  const file = ads.cfg.newProfileSettingsFile;
  await ads.setNewProfileSettings({ webrtc: 'proxy' }, { os: 'mac' });
  fs.writeFileSync(`${file}.lock`, 'someone else');
  const busy = (e) => e instanceof SettingsError && e.code === 'SETTINGS_BUSY' && /thử lại/.test(e.message) && !/[\\/]|\.json|\.lock/.test(e.message);
  await assert.rejects(writeNewProfileSettings(file, { location: 'block' }, MAC, { waitMs: 250, staleMs: 60_000 }), busy);
  await assert.rejects(resetNewProfileSettings(file, undefined, { waitMs: 250, staleMs: 60_000 }), busy);
  assert.deepEqual(ads.getNewProfileSettings().overrides, { webrtc: 'proxy' });
  // another failure inside the write is not reported as busy
  fs.rmSync(`${file}.lock`);
  await assert.rejects(writeNewProfileSettings(file, { nope: '1' }, MAC), (e) => e.code === 'SETTING_UNKNOWN');
});

test('a failed write leaves the old file, no temporary file and no lock', async (t) => {
  const ads = new FakeAds();
  const file = ads.cfg.newProfileSettingsFile;
  await ads.setNewProfileSettings({ webrtc: 'proxy' }, { os: 'mac' });
  t.mock.method(fs, 'renameSync', () => { throw new Error('disk full'); });
  await assert.rejects(ads.setNewProfileSettings({ location: 'block' }, { os: 'mac' }), /disk full/);
  assert.deepEqual(ads.getNewProfileSettings().overrides, { webrtc: 'proxy' });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
});

// ---- createProfile ------------------------------------------------------------------------------

const CHOICE = { webrtc: 'proxy', client_rects: '1', // '0' is the default of macOS (middle)
   media_devices: '0', mac_address_config: '0', device_name_switch: '0', location: 'block', do_not_track: 'true', webgpu_switch: '2', screens: ['1512x982'], language_lists: { VN: ['vi-VN,vi'] } };

test('createProfile sends the saved choices; the caller still wins; settings: null ignores them', async () => {
  const ads = new FakeAds();
  const usual = await ads.create();
  await ads.setNewProfileSettings(CHOICE, { os: 'mac' });
  for (let i = 0; i < 12; i++) {
    const made = await ads.create({ languageVariant: i });
    for (const key of ['webrtc', 'client_rects', 'media_devices', 'device_name_switch', 'location', 'do_not_track']) assert.equal(made.fp[key], CHOICE[key], key);
    assert.deepEqual(made.fp.mac_address_config, { model: '0', address: '' });
    assert.equal(made.fp.webgl_config.webgpu.webgpu_switch, '2');
    assert.match(made.launchArgs[0], /^--screen-info=\{3024x1964 /);
    assert.deepEqual(made.languages, ['vi-VN', 'vi']);
    assert.equal(made.result.hardware_preset, 'mac_m4_max_16c');
  }
  assert.equal(m4.webgl_config.webgpu.webgpu_switch, '1'); // the shared preset table is not touched
  assert.equal(m4.screens.length, 2);
  const own = await ads.create({ languages: ['en-US', 'en'] }, { fingerprint_config: { webrtc: 'disabled' } });
  assert.equal(own.fp.webrtc, 'disabled');
  assert.deepEqual(own.languages, ['en-US', 'en']);
  const ignored = await ads.create({ settings: null });
  assert.deepEqual(ignored.fp, usual.fp);
});

test('a drawn machine and a drawn screen follow the choice', async () => {
  const ads = new FakeAds({ hostChip: null });
  await ads.setNewProfileSettings({ hardware_preset: ['desktop_uhd770_rpl'], screens: ['2560_1440', '1920_1080'] }, { os: 'windows' });
  for (let i = 0; i < 25; i++) {
    const made = await ads.create({ os: 'windows', preset: undefined });
    assert.equal(made.result.hardware_preset, 'desktop_uhd770_rpl');
    assert.ok(['2560_1440', '1920_1080'].includes(made.fp.screen_resolution), made.fp.screen_resolution);
  }
});

test('a forced machine with none of the chosen screens: refused before anything is created', async () => {
  const ads = new FakeAds({ hostChip: null });
  await ads.setNewProfileSettings({ hardware_preset: ['ultrabook_iris_xe'], screens: ['1366_768'] }, { os: 'windows' });
  await assert.rejects(ads.create({ os: 'windows', preset: preset('desktop_uhd770_rpl') }), (e) => e.code === 'SETTING_VALUE');
  assert.ok(!ads.calls.some(([c]) => c === 'create-browser'));
});

test('rule 7: kernel, User-Agent and client hints sent are the same with and without settings', async (t) => {
  t.mock.method(Math, 'random', () => 0.3); // the same draws in both runs
  const everything = { ...CHOICE, canvas: '1', language_lists: { VN: ['en-US,en,vi-VN,vi'] } };
  for (const [hostOs, extra, choice] of [
    ['mac', {}, everything],
    ['windows', { os: 'windows', preset: preset('ultrabook_iris_xe') }, { ...everything, canvas: '0', screens: ['1366_768', '1920_1080'] }], // canvas on alone is the middle combination there, refused
  ]) {
    const ads = new FakeAds(hostOs === 'mac' ? {} : { hostChip: null });
    const sent = (made) => ({
      ua: made.fp.ua, browser_kernel_config: made.fp.browser_kernel_config, random_ua: made.fp.random_ua,
      client_hints: ads.direct.find((d) => d.client_hints)?.client_hints, chrome_version: made.result.chrome_version,
    });
    const without = sent(await ads.create(extra));
    await ads.setNewProfileSettings(choice, { os: hostOs });
    const withSettings = sent(await ads.create(extra));
    assert.deepEqual(withSettings, without, hostOs);
    assert.deepEqual(without.browser_kernel_config, { type: 'chrome', version: 'ua_auto' });
    if (hostOs === 'mac') assert.ok(without.ua.includes(BUILD) && without.client_hints.architecture === 'arm');
    else assert.deepEqual(without.random_ua.ua_version, ['158']);
  }
});

test('rule 7: applying settings never adds a kernel, User-Agent or client hints field', () => {
  // createFingerprint pins the version afterwards, so a version slipped in here would not even show in what is sent.
  const choice = { ...CHOICE, speech_switch: '0', canvas: '1', webgl_image: '1', audio: '1', hardware_preset: ['mac_m4_max_16c'] };
  assert.deepEqual(Object.keys(choice).sort(), Object.keys(EDITABLE).sort()); // every setting there is
  for (const caller of [{}, { random_ua: { ua_system_version: ['Mac OS X 15'] } }]) {
    const { fp } = applySettings(choice, { preset: m4, fp: caller });
    for (const key of ['ua', 'random_ua', 'browser_kernel_config', 'client_hints']) assert.deepEqual(fp[key], caller[key], key);
  }
});

test('a recreate from a bundle never reads the settings file', async () => {
  const params = { fingerprint_config: { webrtc: 'forward', random_ua: { ua_version: ['155'] } } };
  const recreate = { fresh: false, preset: undefined, country: undefined };
  const clean = await new FakeAds().create(recreate, params);
  const ads = new FakeAds();
  await ads.setNewProfileSettings(CHOICE, { os: 'mac' });
  assert.deepEqual((await ads.create(recreate, params)).body, clean.body);
  ads.damage('{');
  assert.deepEqual((await ads.create(recreate, params)).body, clean.body);
});

test('settings change neither the gate nor the empty create it needs', async () => {
  const ads = new FakeAds();
  const usual = await ads.create();
  await ads.setNewProfileSettings(CHOICE, { os: 'mac' });
  const chosen = await ads.create();
  for (const key of ['cookie', 'password', 'tabs', 'username', 'fakey', 'platform']) assert.equal(chosen.body[key], undefined, key);
  assert.equal(ads.isFresh(chosen.result.profile_id), true);
  const enforced = ({ result }) => verifyProfile({
    os: 'mac', probe: {}, gate: {}, kernel: null, seeds: {}, preset: m4, chromeVersion: '155', allowedVersions: ['155'], hostChip: M4,
    languages: result.languages, country: result.country, screenResolution: result.screen_resolution, launchArgs: result.launch_args,
  }).checks.filter((c) => c.enforced).map((c) => c.id);
  assert.deepEqual(enforced(chosen), enforced(usual));
  assert.ok(enforced(chosen).length > 15);
  for (const file of ['fingerprint-verify.js', 'batch-create.js', '../../platform/gate-rules.js', 'gate-probe.js']) {
    assert.doesNotMatch(fs.readFileSync(new URL(file, import.meta.url), 'utf8'), /new-profile-settings|setting-options/, file);
  }
});

// ---- preview -----------------------------------------------------------------------------------

test('the preview with settings equals what createProfile then sends, and marks the changed items', async () => {
  const ads = new FakeAds();
  await ads.setNewProfileSettings(CHOICE, { os: 'mac' });
  const made = await ads.create();
  const items = new Map(describeNewProfile({ country: 'VN', ...MAC, preset: m4, settings: ads.getNewProfileSettings().overrides }).map((i) => [i.key, i]));
  for (const key of ['webrtc', 'client_rects', 'media_devices', 'mac_address_config', 'device_name_switch', 'location', 'do_not_track']) {
    assert.deepEqual(items.get(key).value, made.fp[key], key);
    assert.equal(items.get(key).overridden, true, key);
  }
  assert.equal(items.get('webgl_config.webgpu.webgpu_switch').value, '2');
  assert.equal(items.get('webgl_config.webgpu.webgpu_switch').state, 'on');
  assert.deepEqual(items.get('screen').value, '1512x982');
  assert.deepEqual(items.get('language').value, ['vi-VN', 'vi']);
  assert.deepEqual([...items.values()].filter((i) => i.overridden).map((i) => i.key).sort(),
    ['client_rects', 'device_name_switch', 'do_not_track', 'language', 'location', 'mac_address_config', 'media_devices', 'screen', 'webgl_config.webgpu.webgpu_switch', 'webrtc']);
  // another country: its lists were not chosen
  assert.ok(!describeNewProfile({ country: 'US', ...MAC, settings: { language_lists: { VN: ['vi-VN,vi'] } } }).some((i) => i.overridden));
  const catalog = parameterCatalog({ ...MAC, country: 'VN', settings: CHOICE });
  assert.equal(catalog.find((c) => c.key === 'webrtc').current, 'proxy');
  assert.deepEqual(catalog.find((c) => c.key === 'language_lists').current, ['vi-VN,vi']);
  refused(() => describeNewProfile({ country: 'VN', ...MAC, settings: { audio: '0' } }), 'SETTING_REJECTED');
});

// ---- forecast ----------------------------------------------------------------------------------

// The measured MacBook Pro: choosing the machine is enough, its screens follow. The Mac Studio has no source yet.
// The score was measured on Chrome 155; the default kernel list is now 158 only (2026-12-10), which is not measured, so these tests name 155.
const K155 = { versions: [{ version: '155', weight: 1 }] };
const forecast = ({ settings = {}, ...extra } = {}) => {
  const ctx = { ...MAC, kernelSettings: K155, ...extra };
  const one = ctx.os === 'mac' && ctx.hostChip === M4 ? { hardware_preset: [LAPTOP] } : {};
  return forecastScore({ country: 'VN', ...ctx, settings: { ...one, ...settings } });
};
const state = (f, key) => f.groups.find((x) => x.key === key).state;

test('forecast of the defaults on the measured machine: 47 of 50, labelled, automation never measured', () => {
  const f = forecast();
  // 50 measured weight less the outside sites: never visited with a macOS 27 profile, which the machine can draw
  assert.deepEqual([f.kind, f.label, f.score, f.reason, f.coveredWeight, f.totalWeight], ['du-kien', 'dự kiến', 93.8, null, 48, 53]);
  assert.equal(state(f, 'externalSites'), 'unmeasured');
  assert.equal(state(f, 'osVersion'), 'pass');
  assert.equal(state(f, 'realChrome'), 'fail');
  assert.equal(state(f, 'automation'), 'unmeasured');
  assert.deepEqual(f.risks.map((r) => r.key), [], 'the default (noise off) carries no risk: fewer than 10 accounts per platform');
  for (const g of f.groups) assert.equal(Boolean(g.source), g.state !== 'unmeasured', g.key);
});

test('forecast claims nothing elsewhere', () => {
  for (const args of [WIN, { os: 'mac', hostChip: 'Apple M3' }, { os: 'mac', hostChip: null }, { kernelSettings: { versions: [{ version: '155', weight: 1 }, { version: '156', weight: 1 }] } }]) {
    const f = forecast(args);
    assert.deepEqual([f.score, f.coveredWeight], [null, 0], JSON.stringify(args));
  }
  const us = forecast({ country: 'US' });
  for (const key of ['languages', 'timezone', 'externalSites']) assert.equal(state(us, key), 'unmeasured', key);
  assert.ok(us.score < 93.8);
});

test('forecast: a rejected value on an unmeasured machine fails its group, with its source, and gives no score', () => {
  for (const args of [WIN, { os: 'mac', hostChip: 'Apple M3' }]) {
    const f = forecast({ ...args, settings: { speech_switch: '1', audio: '0' } });
    assert.deepEqual([f.score, f.coveredWeight], [null, 0]);
    for (const key of ['voices', 'dedup']) {
      assert.equal(state(f, key), 'fail');
      assert.ok(f.groups.find((x) => x.key === key).source, key);
    }
  }
  for (const g of forecast({ settings: { speech_switch: '1' } }).groups) assert.equal(Boolean(g.source), g.state !== 'unmeasured', g.key);
});

test('a changed setting never adds points: its groups go unmeasured, a rejected value fails', () => {
  const base = forecast();
  let tried = 0;
  for (const [key, spec] of Object.entries(EDITABLE)) {
    if (spec.multi) continue;
    for (const o of spec.options({ ...MAC, country: 'VN' })) {
      if (o.value === spec.default({ ...MAC, country: 'VN' })) continue;
      const f = forecast({ settings: { [key]: o.value } });
      tried += 1;
      assert.ok(f.score <= base.score, `${key}=${o.value}: ${f.score}`);
      assert.ok(f.coveredWeight <= base.coveredWeight, `${key}=${o.value}`);
      assert.equal(state(f, 'realChrome'), 'fail');
      assert.equal(state(f, 'externalSites'), 'unmeasured', `${key}=${o.value}`);
      for (const g of f.groups) if (g.state === 'pass') assert.equal(state(base, g.key), 'pass');
      if (o.rating === 'bi-cong-loai') assert.ok(f.groups.some((g) => g.state === 'fail' && g.key !== 'realChrome'), `${key}=${o.value}`);
    }
  }
  assert.equal(tried, 17); // every other value of every single-value setting
  assert.equal(state(forecast({ settings: { webrtc: 'proxy' } }), 'webrtc'), 'unmeasured');
  assert.equal(state(forecast({ settings: { speech_switch: '1' } }), 'voices'), 'fail');
  const otherChip = forecast({ settings: { hardware_preset: ['mac_m3_8c'] } });
  assert.deepEqual([state(otherChip, 'gpuLabel'), otherChip.score, otherChip.coveredWeight], ['fail', null, 0]);
  // choosing among measured screens and lists changes nothing
  assert.equal(forecast({ settings: { screens: ['1512x982'], language_lists: { VN: ['vi-VN,vi'] } } }).score, 93.8);
  refused(() => forecast({ settings: { kernel_version: '156' } }), 'SETTING_LOCKED');
});

test('the Mac Studio: rated from the round that measured it, its items outside the gate only where measured', () => {
  const of = (key, value) => EDITABLE[key].options({ ...MAC, country: 'VN' }).find((o) => o.value === value);
  for (const [key, value] of [['hardware_preset', STUDIO], ...STUDIO_SCREENS.map((s) => ['screens', s])]) {
    assert.deepEqual([of(key, value).rating, of(key, value).basis], ['hop-ly', 'do'], value);
  }
  const f = forecastScore({ country: 'VN', ...DESKTOP, kernelSettings: K155 });
  assert.deepEqual([f.score, f.coveredWeight, f.reason], [93.3, 45, null]);
  assert.deepEqual(['webrtc', 'externalSites', 'automation', 'realChrome', 'screen', 'osVersion'].map((k) => state(f, k)),
    ['unmeasured', 'unmeasured', 'unmeasured', 'fail', 'pass', 'pass']);
  assert.equal(f.groups.find((x) => x.key === 'realChrome').source, SOURCES.studioRealChrome);
  assert.deepEqual([forecastScore({ country: 'VN', ...NOTEBOOK, kernelSettings: K155 }).score, forecastScore({ country: 'VN', ...MAC, kernelSettings: K155, settings: { screens: [...LAPTOP_SCREENS, ...STUDIO_SCREENS] } }).score], [93.8, 93.3]);
});

test('why there is no score: another computer, another Chrome, a machine never measured', () => {
  const why = (args) => { const f = forecastScore({ country: 'VN', ...DESKTOP, kernelSettings: K155, ...args }); return [f.score, f.coveredWeight, f.reason]; };
  assert.deepEqual(why(WIN), [null, 0, 'Máy đang chạy công cụ chưa được đo']);
  assert.deepEqual(why({ kernelSettings: { versions: [{ version: '156', weight: 1 }] } }), [null, 0, 'Có bản Chrome được rút chưa đo']);
  assert.deepEqual(why({ settings: { hardware_preset: ['mac_m3_8c'] } }), [null, 0, 'Có cấu hình máy được rút chưa đo']);
});

test('a computer draws only its own kind of Mac: the other one is not offered and cannot be saved', async () => {
  for (const [host, drawn, other, otherScreens, words] of [
    [DESKTOP, STUDIO, LAPTOP, LAPTOP_SCREENS, /máy để bàn, không rút máy xách tay/],
    [NOTEBOOK, LAPTOP, STUDIO, STUDIO_SCREENS, /máy xách tay, không rút máy để bàn/],
  ]) {
    assert.deepEqual(presetsForOs('mac', host).filter((p) => p.weight > 0).map((p) => p.key), [drawn]);
    const catalog = parameterCatalog({ ...host, country: 'VN' });
    const machines = catalog.find((c) => c.key === 'hardware_preset');
    assert.deepEqual([machines.default, machines.options.some((o) => o.value === other)], [[drawn], false]);
    assert.ok(!catalog.find((c) => c.key === 'screens').options.some((o) => otherScreens.includes(o.value)));
    const ads = new FakeAds({ hostForm: host.hostForm });
    await assert.rejects(ads.setNewProfileSettings({ hardware_preset: [other] }, { os: 'mac' }), (e) => e.code === 'SETTING_REJECTED' && words.test(e.message));
    await assert.rejects(ads.setNewProfileSettings({ hardware_preset: [drawn, other] }, { os: 'mac' }), (e) => e.code === 'SETTING_REJECTED');
    await rejected(ads.setNewProfileSettings({ screens: otherScreens }, { os: 'mac' }), 'SETTING_VALUE');
    assert.deepEqual(ads.getNewProfileSettings().overrides, {});
    const made = await ads.create({ preset: undefined });
    assert.equal(made.result.hardware_preset, drawn);
    // a file saved before: refused with the same words, nothing created
    ads.damage(JSON.stringify({ version: 1, overrides: { hardware_preset: [other] } }));
    await assert.rejects(ads.create({ preset: undefined }), (e) => e.code === 'SETTING_REJECTED' && words.test(e.message));
    assert.ok(!ads.calls.some(([c]) => c === 'create-browser'));
  }
});

test('the host form is read from this computer when none is given', () => {
  const own = (args) => parameterCatalog({ country: 'VN', os: 'mac', hostChip: M4, ...args }).find((c) => c.key === 'hardware_preset').default;
  assert.deepEqual(own({}), presetsForOs('mac', { hostChip: M4 }).filter((p) => p.weight > 0).map((p) => p.key));
  assert.deepEqual(own({ hostForm: null }), [LAPTOP, STUDIO]);
});

// ---- a desktop Mac that was read: one screen, completed from its own monitors ----------------------

const monitor = (x, y, width, height) => Object.freeze({ x, y, width, height, dpr: 1, colorDepth: 24, p3: true, top: 30, bottom: 0, left: 0, right: 0 });
const THREE = { monitors: [monitor(0, 0, 3840, 2160), monitor(0, 2160, 2560, 1440), monitor(-3840, 0, 3840, 2160)], classicScrollbars: false };
const ONE_5K = { monitors: [monitor(0, 0, 5120, 2880)], classicScrollbars: true };
const screensIn = (args) => parseScreenLayout(args).length;

test('the preview shows what a new profile of a read computer is sent: one screen, as createProfile sends it', async () => {
  const item = describeNewProfile({ country: 'VN', ...DESKTOP, hostLayout: THREE }).find((i) => i.key === 'screen');
  assert.deepEqual([item.value, item.label], [STUDIO_SCREENS, 'Màn hình']);
  assert.match(item.note, /Khai một màn/);
  const ads = new FakeAds({ hostForm: 'desktop', hostMonitors: () => THREE });
  const drawn = new Set();
  for (let i = 0; i < 20; i++) {
    const made = await ads.create({ preset: undefined });
    assert.equal(screensIn(made.launchArgs), 1);
    const { width, height } = parseScreenInfoArg(made.launchArgs);
    assert.ok(item.value.includes(`${width}x${height}`), `${width}x${height}`);
    drawn.add(`${width}x${height}`);
  }
  assert.equal(drawn.size, 2);
});

test('screens of a read computer: the two sizes are offered whatever it has, and a saved choice of one holds', async () => {
  const screens = (layout) => parameterCatalog({ ...DESKTOP, country: 'VN', hostLayout: layout }).find((c) => c.key === 'screens');
  for (const layout of [THREE, ONE_5K, null]) assert.deepEqual(screens(layout).options.map((o) => o.value), STUDIO_SCREENS);
  for (const [size, width] of [['2560x1440', 2560], ['3840x2160', 3840]]) {
    const ads = new FakeAds({ hostForm: 'desktop', hostMonitors: () => ONE_5K });
    await ads.setNewProfileSettings({ screens: [size] }, {});
    for (let i = 0; i < 6; i++) {
      const made = await ads.create({ preset: undefined, os: undefined });
      assert.deepEqual([screensIn(made.launchArgs), parseScreenInfoArg(made.launchArgs).width], [1, width]);
    }
  }
  for (const size of ['5120x2880', '1920x1080']) await rejected(new FakeAds({ hostForm: 'desktop', hostMonitors: () => ONE_5K }).setNewProfileSettings({ screens: [size] }, {}), 'SETTING_VALUE');
});

test('the monitors are this computer\'s only when the arguments describe no other computer', () => {
  const layout = { monitors: [], classicScrollbars: false };
  assert.equal(layoutFor({ hostLayout: layout }), layout);
  assert.deepEqual([layoutFor({ os: 'mac' }), layoutFor({ hostChip: M4 }), layoutFor({ hostForm: null }), layoutFor({ ...DESKTOP, hostLayout: null })], [null, null, null, null]);
});
