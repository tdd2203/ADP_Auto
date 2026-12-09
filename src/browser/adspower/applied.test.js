// What createProfile says a new profile was given, against what a fake API received. Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower } from './index.js';
import { WINDOWS_PRESETS, MAC_PRESETS } from './hardware-presets.js';
import { appliedItems, describeNewProfile, shownLaunchArgs } from './create-preview.js';
import { EDITABLE } from './setting-options.js';
import { planNewProfile } from './new-profile-plan.js';
import { macHostScreenPreset, MAC_SCROLLBAR_ARG, MAC_API_SURFACE_ARG, MAC_COLOR_PROFILE_ARG } from '../../platform/index.js';
import { parameterCatalog } from './param-catalog.js';

const BUILD = '158.0.8127.37';

class FakeAds extends AdsPower {
  calls = [];
  constructor({ failUpdate = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-applied-'));
    super({ apiKey: 'zzAPIKEY', testApiKey: 'zzTESTKEY', cliPath: 'unused', minGapMs: 0, slowGapMs: 0, kernelBuild: () => BUILD,
      kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'p.json') });
    this.failUpdate = failUpdate;
  }
  async assertAccount() {}
  async assertChromeKernelDownloaded() {}
  async call(command, params) {
    this.calls.push([command, structuredClone(params)]);
    if (command === 'update-browser' && this.failUpdate) throw new Error('update broke');
    return command === 'create-browser' ? { profile_id: 'abc123', profile_no: '1' } : {};
  }
}

async function make(ads, params, options) {
  const direct = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    direct.push(JSON.parse(init.body).fingerprint_config);
    return { status: 200, text: async () => '{"code":0,"data":{}}' };
  };
  try {
    const result = await ads.createProfile(params, options);
    return { result, body: ads.calls.find(([c]) => c === 'create-browser')[1], launchArgs: ads.calls.find(([c]) => c === 'update-browser')?.[1].launch_args ?? null, direct: Object.assign({}, ...direct) };
  } finally {
    globalThis.fetch = real;
  }
}

const byKey = (items) => new Map(items.map((i) => [i.key, i]));

function sentFields({ body, direct }) {
  const { webgl_config: gl, ...rest } = body.fingerprint_config;
  const out = { ...rest, 'webgl_config.unmasked_vendor': gl.unmasked_vendor, 'webgl_config.unmasked_renderer': gl.unmasked_renderer, 'webgl_config.webgpu.webgpu_switch': gl.webgpu.webgpu_switch };
  const { client_hints: hints, ...languages } = direct;
  Object.assign(out, languages);
  for (const [k, v] of Object.entries(hints ?? {})) out[`client_hints.${k}`] = v;
  return out;
}

const ONOFF = { 1: 'Bật', 0: 'Tắt' };
/** What a sent value must read as. Written apart from the code under test. */
function expected(key, v) {
  if (key === 'browser_kernel_config') return 'Theo User-Agent';
  if (key === 'random_ua') return [`Chrome ${v.ua_version.join(' / ')}`, (v.ua_system_version ?? []).join(' / ')].filter(Boolean).join(', ');
  if (key === 'mac_address_config') return v.model === '1' ? 'Thay địa chỉ' : 'Của máy thật';
  if (key === 'fonts') return 'Mặc định của AdsPower';
  if (key === 'screen_resolution' && v !== 'none') return v.split('_').join('x');
  if (key === 'timezone') return v.split('_').join(' ');
  if (v === '') return '—';
  if (Array.isArray(v)) return v.join(', ');
  const words = { webrtc: { forward: 'Chuyển tiếp qua proxy' }, speech_switch: { 0: 'Giọng của máy' }, 'webgl_config.webgpu.webgpu_switch': { 1: 'Theo card đã khai' }, webgl: { 2: 'Tự khai' }, location: { ask: 'Hỏi trước' }, do_not_track: { default: 'Không gửi' }, screen_resolution: { none: 'Theo màn hình khai' } };
  const flags = ['canvas', 'webgl_image', 'audio', 'client_rects', 'language_switch', 'page_language_switch', 'automatic_timezone', 'location_switch', 'media_devices', 'device_name_switch', 'client_hints.mobile', 'client_hints.wow64'];
  return words[key]?.[v] ?? (flags.includes(key) ? ONOFF[v] : String(v));
}

const OWN = ['kernel_version', 'hardware_preset', 'host_os', 'screen', 'dpr', 'launch_args', 'timezone', 'proxy', 'group_id'];

for (const [hostOs, table] of [['mac', MAC_PRESETS], ['windows', WINDOWS_PRESETS]]) {
  test(`${hostOs}: every applied value is the value sent, and every field sent is listed`, async () => {
    for (const preset of table) {
      const made = await make(new FakeAds(), { name: 'TEST-applied', proxyid: '7', group_id: '5' }, { os: hostOs, preset, country: 'VN', fresh: true });
      const items = byKey(made.result.applied);
      assert.equal(items.size, made.result.applied.length, 'one item per key');
      const sent = sentFields(made);
      for (const [key, value] of Object.entries(sent)) assert.equal(items.get(key)?.value, expected(key, value), `${preset.key} ${key}`);
      for (const item of items.values()) assert.equal(typeof item.value, 'string', item.key);
      for (const key of items.keys()) assert.ok(key in sent || OWN.includes(key), `${preset.key}: ${key} was not sent`);
      assert.equal(items.get('launch_args').value, made.launchArgs.join(' '), 'every switch sent is shown');
      assert.equal(items.get('proxy').value, '#7');
      assert.equal(items.get('group_id').value, '#5');
      assert.equal(items.get('kernel_version').value, 'Chrome 158');
      const name = items.get('hardware_preset').value;
      assert.ok(preset.label.startsWith(name) && !/cores|Graphics|GeForce|Radeon/.test(name), name);
      assert.equal(items.get('hardware_preset').tech, `${preset.key}; ${preset.label}`);
      for (const i of items.values()) assert.ok(!['', '#', 'undefined', 'null', '[object Object]'].includes(i.value) && !/undefined|\[object/.test(i.value), `${preset.key} ${i.key}: ${i.value}`);
      if (hostOs === 'mac') assert.equal(items.get('client_hints.model').value, '—');
      assert.equal(items.get('timezone').value, 'Asia/Ho Chi Minh', 'the fixed zone of the proxy\'s country');
      assert.equal(items.get('timezone').tech, "timezone Asia/Ho_Chi_Minh; automatic_timezone '0'");
      assert.equal(items.get('automatic_timezone').value, 'Tắt');
      if (hostOs === 'mac') {
        assert.match(items.get('ua').value, /Chrome\/158\.0\.8127\.37/);
        // --screen-info is in device pixels, the item in CSS pixels
        const [, w, h] = /^--screen-info=\{(\d+)x(\d+)/.exec(made.launchArgs[0]);
        const dpr = Number(items.get('dpr').value);
        assert.equal(items.get('screen').value, `${w / dpr}x${h / dpr}`);
      } else assert.deepEqual([items.has('screen'), items.get('screen_resolution').value], [false, made.body.fingerprint_config.screen_resolution.replace('_', 'x')]);
      // the same shape and the same words as the preview
      const preview = byKey(describeNewProfile({ country: 'VN', os: hostOs, preset }));
      // both ways: whatever one list names, the other names the same way
      for (const item of items.values()) {
        assert.ok(item.group && item.label && ['on', 'off', 'fixed'].includes(item.state), item.key);
        assert.ok(preview.has(item.key), `${item.key} is applied but not in the preview`);
        assert.deepEqual([item.group, item.label], [preview.get(item.key).group, preview.get(item.key).label], item.key);
      }
      for (const shown of preview.values()) {
        if (items.has(shown.key)) assert.equal(shown.label, items.get(shown.key).label, shown.key);
        else assert.ok(['noise_seeds', 'data', 'remark', 'client_hints', 'ua', 'random_ua', 'dpr', 'screen'].includes(shown.key), `${shown.key} is previewed but not applied`);
      }
    }
  });
}
test('on/off fields carry the sent flag and its state', async () => {
  const { result } = await make(new FakeAds(), { name: 'TEST-applied', proxyid: '1', fingerprint_config: { canvas: '0', webrtc: 'proxy' } }, { os: 'mac', preset: MAC_PRESETS[0], country: 'VN' });
  const items = byKey(result.applied);
  assert.deepEqual([items.get('canvas').value, items.get('canvas').state, items.get('webgl_image').state], ['Tắt', 'off', 'off']); // webgl_image: off in the default mode (clean)
  assert.equal(items.get('webrtc').value, 'Theo proxy');
});

test('nothing secret comes through: seeds, cookie, password, 2FA key, proxy login, remark, API keys, unknown fields', async () => {
  const params = {
    name: 'TEST-applied', remark: 'zzREMARK', cookie: 'zzCOOKIE', username: 'zzUSERNAME', password: 'zzPASSWORD', fakey: 'zzFAKEY', platform: 'zzPLATFORM', tabs: ['zzTAB'],
    user_proxy_config: { proxy_soft: 'other', proxy_type: 'http', proxy_host: 'zzHOST', proxy_port: '1', proxy_user: 'zzPUSER', proxy_password: 'zzPPASS' },
    fingerprint_config: {
      canvas_id: 'zzCANVAS', webgl_image_id: 'zzWEBGL', audio_id: 'zzAUDIO', client_rects_id: 'zzRECTS', cookie: 'zzCOOKIE2', zz_unknown: 'zzUNKNOWN',
      mac_address_config: { model: '1', address: '', password: 'zzNESTED' }, fonts: ['all', { password: 'zzINLIST' }],
    },
  };
  const made = await make(new FakeAds(), params, { os: 'mac', preset: MAC_PRESETS[0], country: 'VN' });
  assert.match(JSON.stringify(made.body), /zzCANVAS/, 'the create body is not changed by this');
  const text = JSON.stringify(made.result.applied);
  assert.doesNotMatch(text, /zz/i);
  assert.doesNotMatch(text, /canvas_id|webgl_image_id|audio_id|client_rects_id|cookie|password|fakey|proxy_user|user_proxy_config|api_?key/i);
  assert.equal(byKey(made.result.applied).get('proxy').value, 'Proxy ghi trong profile');
  assert.equal(byKey(made.result.applied).get('mac_address_config').value, 'Thay địa chỉ');
});

test('null for a profile made from a named version, and for one whose writes did not all happen', async () => {
  const named = await make(new FakeAds(), { name: 'TEST-applied', proxyid: '1', fingerprint_config: { browser_kernel_config: { version: '155' } } }, {});
  assert.equal(named.result.applied, null);
  const err = await make(new FakeAds({ failUpdate: true }), { name: 'TEST-applied', proxyid: '1' }, { os: 'mac', preset: MAC_PRESETS[0], country: 'VN' }).then(() => assert.fail('should fail'), (e) => e);
  assert.equal(err.profile.applied, null);
  const real = await make(new FakeAds(), { name: 'shop', proxyid: '1' }, { os: 'mac', preset: MAC_PRESETS[0], country: 'VN' });
  assert.ok(Array.isArray(real.result.applied), 'a profile counted in the ledger too');
});

const BASE = { os: 'mac', preset: { key: 'm', label: 'Máy' }, version: '155', body: { proxyid: '1', group_id: '0', fingerprint_config: {} }, languageFields: {}, clientHints: null, country: 'VN' };

test('launch args: only known switches, each in its own strict shape; seeds and logins never', () => {
  const graded = ['--fingerprint-canvas=zzCANVASSEED', '--proxy-server=http://user:pass@host:1', '--screen-info={800x600 devicePixelRatio=2}'];
  assert.deepEqual(shownLaunchArgs(graded), ['--screen-info={800x600 devicePixelRatio=2}']);
  const good = ["--screen-info={800x600 devicePixelRatio=2 colorDepth=24 isInternal=0 label='LG ULTRAFINE (1)'}", '--window-size=800,600', '--window-position=-10,38', '--force-device-scale-factor=1.25', MAC_COLOR_PROFILE_ARG, '--force-color-profile=srgb', MAC_API_SURFACE_ARG, MAC_SCROLLBAR_ARG, '-AppleLanguages', '(vi)'];
  const bad = [...graded.slice(0, 2), '--canvas-id=555111', '--fingerprint-seed=555222', '--proxy-server=http://zzuser:zzpass@zzhost:1', '--window-size=800,600 --proxy-server=zzuser:zzpass@h',
    '--window-position=10,zz', '--window-position=1,2 --user-agent=zz', '--force-color-profile=zz:pass@h', '--force-color-profile=ZZ pass', '--blink-settings=zzpass', '--blink-settings=hideScrollbars=false,zz=1', '--disable-blink-features=zzuser:zzpass@h', '--disable-blink-features=A,555444', '--disable-blink-features=zzSeed,AnotherName', '-AppleLanguages', '(zzuser:zzpass@h)',
    '--screen-info={800x600 canvas_id=555333}', "--screen-info={800x600 label='x'}--proxy-server=zzuser:zzpass@h", '--user-agent=zz', '--force-device-scale-factor=1zz', 'zzuser:zzpass@zzhost'];
  const [item] = appliedItems({ ...BASE, launchArgs: [...bad, ...good] }).filter((i) => i.key === 'launch_args');
  assert.equal(item.value, good.join(' '));
  const labelled = shownLaunchArgs(["--screen-info={800x600 colorDepth=24 label='zzuser:zzpass@zzhost'}{0,0 1920x1080 label='Dell U2720Q'}"]);
  assert.deepEqual(labelled, ["--screen-info={800x600 colorDepth=24}{0,0 1920x1080 label='Dell U2720Q'}"]);
  const none = appliedItems({ ...BASE, launchArgs: bad });
  assert.deepEqual(none.filter((i) => ['launch_args', 'screen', 'dpr'].includes(i.key)).map((i) => [i.key, i.value, i.state]), [['launch_args', 'Không có', 'off']]);
  assert.doesNotMatch(JSON.stringify(none), /zz|555\d{3}|user:pass/i);
});

test('every switch a plan can produce is shown, for every machine, scroll bars and monitors of this computer included', () => {
  const host = { monitors: [{ x: 0, y: 0, width: 3840, height: 2160, dpr: 1, colorDepth: 30, p3: true, label: 'LG ULTRAFINE (1)', top: 30, bottom: 0, left: 0, right: 0 }, { x: 3840, y: 0, width: 1920, height: 1080, dpr: 1, colorDepth: 24, p3: false, label: 'Dell U2720Q', top: 30, bottom: 0, left: 0, right: 0 }] };
  const bars = { ...host, classicScrollbars: true };
  const produced = new Set();
  for (const [hostOs, table] of [['mac', [...MAC_PRESETS, ...MAC_PRESETS.map((p) => macHostScreenPreset(p, host)), ...MAC_PRESETS.map((p) => macHostScreenPreset(p, bars))]], ['windows', WINDOWS_PRESETS]]) {
    for (const preset of table) {
      for (let i = 0; i < 30; i++) {
        const args = planNewProfile({ fp: {}, preset, hostOs, random: () => (i + 0.5) / 30 }).launchArgs ?? [];
        for (const a of args) produced.add(a.split('=')[0]);
        assert.deepEqual(shownLaunchArgs(args), args, preset.key);
      }
    }
  }
  assert.deepEqual([...produced].sort(), ['--blink-settings', '--disable-blink-features', '--force-color-profile', '--force-device-scale-factor', '--screen-info', '--window-position', '--window-size']);
});

test('labels: at most five words, one label per key, no inside talk', () => {
  const host = { monitors: [{ x: 0, y: 0, width: 3840, height: 2160, dpr: 1, colorDepth: 30, p3: true, label: 'A', top: 30, bottom: 0, left: 0, right: 0 }, { x: 3840, y: 0, width: 1920, height: 1080, dpr: 1, colorDepth: 24, p3: false, label: 'B', top: 30, bottom: 0, left: 0, right: 0 }] };
  const hosts = [{ os: 'mac', hostChip: 'Apple M4 Max', hostForm: 'desktop', hostLayout: host }, { os: 'mac', hostChip: 'Apple M4 Max', hostForm: null, hostLayout: null }, { os: 'windows' }];
  const seen = new Map();
  const items = hosts.flatMap((h) => ['VN', 'US'].flatMap((country) => describeNewProfile({ country, ...h })));
  items.push(...appliedItems({ ...BASE, launchArgs: ['--screen-info={800x600 devicePixelRatio=2}'], body: { proxyid: '1', fingerprint_config: { screen_resolution: '800_600', automatic_timezone: '1' } } }));
  for (const item of items) {
    assert.ok(item.label.split(/\s+/).length <= 5, `${item.key}: ${item.label}`);
    assert.doesNotMatch(item.label, /gửi kèm|ghim|công cụ|cổng kiểm|dashboard|preset|seed|fingerprint/i, item.key);
    if (item.note) assert.doesNotMatch(item.note, /công cụ|dashboard|cổng kiểm|ghim|\btool\b|gate|preset/i, item.key);
    if (!seen.has(item.key)) seen.set(item.key, new Set());
    seen.get(item.key).add(item.label);
  }
  for (const [k, labels] of seen) assert.equal(labels.size, 1, `${k}: ${[...labels].join(' | ')}`);
  // the settings screen is built from the same items: still one entry per item, under the same rules
  const catalog = hosts.flatMap((h) => parameterCatalog({ country: 'VN', ...h }));
  assert.equal(parameterCatalog({ country: 'VN', ...hosts[0] }).length, describeNewProfile({ country: 'VN', ...hosts[0] }).length);
  for (const entry of catalog) {
    assert.ok(entry.label.split(/\s+/).length <= 5, `${entry.key}: ${entry.label}`);
    assert.doesNotMatch(entry.label, /gửi kèm|ghim|công cụ|cổng/i, entry.key);
  }
  for (const item of items) assert.doesNotMatch(item.label, /ghim|công cụ|cổng/i, item.key);
});

test('a machine is named alone; nothing reads empty', () => {
  const named_ = (label, os) => appliedItems({ ...BASE, os, preset: { key: 'k', label }, launchArgs: null }).find((i) => i.key === 'hardware_preset').value;
  assert.equal(named_('Mac Studio · Apple M4 Max · 16 cores', 'mac'), 'Mac Studio · Apple M4 Max');
  assert.equal(named_('Apple M1 · 8 cores', 'mac'), 'Apple M1');
  assert.equal(named_('Gaming laptop · NVIDIA GeForce RTX 4060 Laptop GPU', 'windows'), 'Gaming laptop');
  assert.equal(named_('', 'mac'), '—');
  const empty = appliedItems({ ...BASE, body: { proxyid: '1', fingerprint_config: { webrtc: '', fonts: [] } }, languageFields: { language: [] }, clientHints: { model: '', platform: '' }, launchArgs: null });
  for (const item of empty) assert.ok(item.value !== '' && item.value !== '#', item.key);
});

test('Blink features: only the names a plan really sends; unknown names are left out', () => {
  assert.deepEqual(shownLaunchArgs([MAC_API_SURFACE_ARG]), [MAC_API_SURFACE_ARG]);
  assert.deepEqual(shownLaunchArgs(['--disable-blink-features=zzSeed,Fledge,canvasIdValue,XSLT']), ['--disable-blink-features=Fledge,XSLT']);
  assert.deepEqual(shownLaunchArgs(['--disable-blink-features=zzSeed,fledge', '--disable-blink-features=', '--disable-blink-features=Fledge --proxy-server=zz@h']), []);
});

test('the group never reads "undefined"', () => {
  for (const [group_id, shown] of [[undefined, 'Chưa phân nhóm'], ['', 'Chưa phân nhóm'], ['0', 'Chưa phân nhóm'], [12, '#12'], [{}, 'Chưa phân nhóm']]) {
    const items = appliedItems({ ...BASE, body: { proxyid: '1', group_id, fingerprint_config: {} }, launchArgs: null });
    assert.equal(items.find((i) => i.key === 'group_id').value, shown);
    assert.doesNotMatch(JSON.stringify(items), /undefined/);
  }
});

test('one run: the same keys in the same order for every machine; words, not codes', async () => {
  for (const [hostOs, table] of [['mac', MAC_PRESETS], ['windows', WINDOWS_PRESETS]]) {
    const orders = new Set();
    for (const preset of table) {
      const { result } = await make(new FakeAds(), { name: 'TEST-applied', proxyid: '1' }, { os: hostOs, preset, country: 'VN' });
      orders.add(result.applied.map((i) => i.key).join(' '));
      for (const i of result.applied) {
        assert.equal(typeof i.value, 'string', i.key);
        if (['ua', 'launch_args', 'webgl_config.unmasked_renderer', 'webgl_config.unmasked_vendor'].includes(i.key) || i.key.startsWith('client_hints.')) continue;
        assert.ok(!['0', 'ua_auto', 'forward', 'ask', 'default', 'none', 'all', 'true', 'false'].includes(i.value), `${i.key}: ${i.value}`);
        assert.doesNotMatch(i.value, /[_{}\[\]]|preset|seed|fingerprint/i, i.key);
      }
    }
    assert.equal(orders.size, 1, [...orders].join('\n'));
  }
});

test('the words are those of the settings screen', () => {
  const ctx = { os: 'mac', hostChip: 'Apple M4 Max', hostForm: 'desktop', hostLayout: null };
  for (const [setting, field] of [['webrtc', 'webrtc'], ['speech_switch', 'speech_switch'], ['webgpu_switch', 'webgl_config.webgpu.webgpu_switch'], ['location', 'location'], ['do_not_track', 'do_not_track']]) {
    for (const option of EDITABLE[setting].options(ctx)) {
      const fp = field.startsWith('webgl_config') ? { webgl_config: { webgpu: { webgpu_switch: option.value } } } : { [field]: option.value };
      const item = appliedItems({ ...BASE, body: { proxyid: '1', group_id: '0', fingerprint_config: fp }, launchArgs: null }).find((i) => i.key === field);
      assert.equal(item.value, option.label, `${field} ${option.value}`);
    }
  }
});
