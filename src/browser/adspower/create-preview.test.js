// The preview of a new profile is compared with what createProfile really sends (a fake API records the calls).
// Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower } from './index.js';
import { describeNewProfile } from './create-preview.js';
import { WINDOWS_PRESETS, MAC_PRESETS } from './hardware-presets.js';
import { REMARK_UNCHECKED } from './gate-mark.js';
import { COUNTRY_LANGUAGE_LISTS } from './languages.js';
import { parseScreenInfoArg } from '../../platform/index.js';

const BUILD = '155.0.8059.40';

class FakeAds extends AdsPower {
  calls = [];
  direct = [];
  constructor() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-preview-'));
    super({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', minGapMs: 0, slowGapMs: 0, kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'p.json'), kernelBuild: () => BUILD });
  }
  async assertAccount() {}
  async assertChromeKernelDownloaded() {}
  async call(command, params) {
    this.calls.push([command, structuredClone(params)]);
    return command === 'create-browser' ? { profile_id: 'abc123', profile_no: '1' } : {};
  }
}

/** createProfile against the fake: the create body, the launch args update and the direct writes. */
async function createFor(hostOs, preset, country) {
  const ads = new FakeAds();
  const direct = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    direct.push(JSON.parse(init.body).fingerprint_config);
    return { status: 200, text: async () => '{"code":0,"data":{}}' };
  };
  try {
    const created = await ads.createProfile({ name: 'TEST-preview', proxyid: '1', remark: REMARK_UNCHECKED }, { os: hostOs, preset, country, fresh: true });
    const body = ads.calls.find(([c]) => c === 'create-browser')[1];
    const launchArgs = ads.calls.find(([c]) => c === 'update-browser')?.[1].launch_args ?? null;
    return { created, body, launchArgs, direct: Object.assign({}, ...direct) };
  } finally {
    globalThis.fetch = real;
  }
}

const byKey = (items) => new Map(items.map((i) => [i.key, i]));

/** Flat payload field name -> value, as the preview keys them. */
function sentFields({ body, direct }) {
  const out = {};
  const { webgl_config: gl, ...rest } = body.fingerprint_config;
  Object.assign(out, rest);
  out['webgl_config.unmasked_vendor'] = gl.unmasked_vendor;
  out['webgl_config.unmasked_renderer'] = gl.unmasked_renderer;
  out['webgl_config.webgpu.webgpu_switch'] = gl.webgpu.webgpu_switch;
  const { client_hints: hints, ...languages } = direct;
  Object.assign(out, languages);
  for (const [k, v] of Object.entries(hints ?? {})) out[`client_hints.${k}`] = v;
  return out;
}

const CASES = [
  ['windows', WINDOWS_PRESETS, 'VN'],
  ['mac', MAC_PRESETS, 'VN'],
  ['windows', WINDOWS_PRESETS, 'us'],
  ['mac', MAC_PRESETS, 'us'],
];

for (const [hostOs, table, country] of CASES) {
  test(`${hostOs} ${country}: every described item equals what createProfile sends, for every preset`, async () => {
    for (const preset of table) {
      const made = await createFor(hostOs, preset, country);
      const items = byKey(describeNewProfile({ country, os: hostOs, preset }));
      const fields = sentFields(made);
      for (const [key, actual] of Object.entries(fields)) {
        const it = items.get(key);
        assert.ok(it, `${preset.key}: sent field ${key} is not described`);
        assert.notEqual(it.group, 'Khác', `${key} has no Vietnamese label`);
        const shown = key === 'ua' ? actual.replace(BUILD, '<bản dựng đầy đủ của nhân 155>') : actual;
        if (it.state === 'random') assert.ok(it.value.some((v) => JSON.stringify(v) === JSON.stringify(shown)), `${preset.key} ${key}: ${JSON.stringify(shown)} not in ${JSON.stringify(it.value)}`);
        else assert.deepEqual(it.value, shown, `${preset.key} ${key}`);
        if (it.state === 'on' || it.state === 'off') assert.equal(it.state, (key === 'mac_address_config' ? actual.model : actual) === '1' ? 'on' : 'off', key);
      }
      // ... and nothing is described as sent that is not.
      const extra = new Set(['kernel_version', 'hardware_preset', 'host_os', 'noise_seeds', 'screen', 'dpr', 'launch_args', 'timezone', 'proxy', 'group_id', 'data', 'remark']);
      for (const it of items.values()) {
        if (!extra.has(it.key) && it.value !== null) assert.ok(it.key in fields, `${preset.key}: ${it.key} is described but not sent`);
      }
      assert.equal(items.get('group_id').value, made.body.group_id);
      assert.equal(items.get('remark').value, made.body.remark);
      for (const k of ['cookie', 'password', 'fakey']) assert.equal(made.body[k], undefined);
      assert.deepEqual(items.get('hardware_preset').value.map((m) => m.key), [made.created.hardware_preset]);
      assert.deepEqual(items.get('kernel_version').value, [{ version: made.created.chrome_version, share: 1 }]);

      // Launch args: same switches; the fixed ones word for word.
      const shownArgs = items.get('launch_args').value;
      // The entry after -AppleLanguages is a value of its own: compared by place, not by name.
      const names = (list) => list.map((a, i) => (list[i - 1] === '-AppleLanguages' ? '(value)' : a.split('=')[0])).sort();
      assert.deepEqual(names(shownArgs), names(made.launchArgs));
      const at = shownArgs.indexOf('-AppleLanguages');
      if (hostOs === 'mac') {
        const sent = made.launchArgs[made.launchArgs.indexOf('-AppleLanguages') + 1];
        // US lists all lead with en-US: the very value is shown. VN lists lead with more than one: said as such.
        assert.equal(shownArgs[at + 1], country === 'us' ? sent : '<theo ngôn ngữ đầu của từng profile>');
        if (country === 'us') assert.equal(sent, '(en-US)');
        assert.equal(items.get('launch_args').state, 'random');
      } else assert.equal(at, -1);
      for (const a of shownArgs.filter((x) => !x.includes('<'))) assert.ok(made.launchArgs.includes(a), a);
      const screen = parseScreenInfoArg(made.launchArgs);
      if (screen) {
        assert.ok([items.get('screen').value].flat().includes(`${screen.width}x${screen.height}`));
        assert.equal(items.get('dpr').value, screen.dpr);
      } else {
        assert.equal(items.get('dpr').value, 1);
        assert.ok([items.get('screen_resolution').value].flat().includes(made.body.fingerprint_config.screen_resolution));
      }
    }
  });
}

test('whole pool: only presets with a weight, random items list the pool, never one made-up value', () => {
  const items = byKey(describeNewProfile({ country: 'VN', os: 'windows' }));
  const drawable = WINDOWS_PRESETS.filter((p) => p.weight > 0);
  assert.equal(items.get('hardware_preset').state, 'random');
  assert.deepEqual(items.get('hardware_preset').value.map((m) => m.key), drawable.map((p) => p.key));
  assert.ok(Math.abs(items.get('hardware_preset').value.reduce((s, m) => s + m.share, 0) - 1) < 1e-9);
  assert.deepEqual([...items.get('hardware_concurrency').value].sort(), [...new Set(drawable.map((p) => p.hardware_concurrency))].sort());
  assert.deepEqual([...items.get('screen_resolution').value].sort(), ['1366_768', '1536_864', '1920_1080', '2560_1440']);
  assert.deepEqual(items.get('language').value, COUNTRY_LANGUAGE_LISTS.VN);
  assert.equal(items.get('device_memory').state, 'fixed');
  assert.equal(items.get('client_hints').state, 'off');
  assert.equal(items.get('ua').state, 'off');
  assert.equal(items.get('random_ua').state, 'random');
  assert.equal(items.get('noise_seeds').state, 'random');
  assert.equal(items.get('data').state, 'off');
});

test('mac pool is limited to the host chip; its screens come from that machine', () => {
  const items = byKey(describeNewProfile({ country: 'VN', os: 'mac', hostChip: 'Apple M4 Max', hostForm: null }));
  assert.deepEqual(items.get('hardware_preset').value.map((m) => m.key), ['mac_m4_max_16c', 'mac_studio_m4_max_16c']);
  const desktop = byKey(describeNewProfile({ country: 'VN', os: 'mac', hostChip: 'Apple M4 Max', hostForm: 'desktop' }));
  assert.deepEqual([desktop.get('hardware_preset').value.map((m) => m.key), desktop.get('screen').value], [['mac_studio_m4_max_16c'], ['3840x2160', '2560x1440', '1920x1080', '3440x1440', '1920x1200', '2560x1080']]);
  assert.match(desktop.get('hardware_preset').note, /cùng chip và cùng dạng/);
  assert.deepEqual(items.get('screen').value, ['1512x982', '1728x1117', '3840x2160', '2560x1440', '1920x1080', '3440x1440', '1920x1200', '2560x1080']);
  assert.equal(items.get('client_hints.platform_version').state, 'random');
  assert.ok(items.get('client_hints.platform_version').value.every((v) => /^(15|26|27)\./.test(v)));
  assert.ok(!items.has('client_hints'));
  assert.throws(() => describeNewProfile({ country: 'VN', os: 'mac', hostChip: 'Apple M9' }), /no hardware preset/);
});

test('notes say only what holds for this host and pool', () => {
  const item = (key, args) => byKey(describeNewProfile({ country: 'VN', ...args })).get(key);
  const note = (key, args) => item(key, args).note ?? '';
  assert.doesNotMatch(item('screen_resolution', { os: 'windows' }).tech, /screen-info/);
  assert.match(item('screen_resolution', { os: 'mac', hostChip: 'Apple M4 Max' }).tech, /screen-info/);
  assert.match(note('hardware_preset', { os: 'mac', hostChip: 'Apple M4 Max' }), /cùng chip/);
  assert.doesNotMatch(note('hardware_preset', { os: 'mac', hostChip: null }), /cùng chip/);
  assert.doesNotMatch(note('hardware_preset', { os: 'mac', preset: MAC_PRESETS[0] }), /cùng chip/);
});

test('kernel settings: only weights above 0, with their shares', () => {
  const kernelSettings = { versions: [{ version: '155', weight: 3 }, { version: '156', weight: 1 }, { version: '157', weight: 0 }] };
  const items = byKey(describeNewProfile({ country: 'VN', os: 'windows', kernelSettings }));
  assert.deepEqual(items.get('kernel_version').value, [{ version: '155', share: 0.75 }, { version: '156', share: 0.25 }]);
  assert.equal(items.get('kernel_version').state, 'random');
  assert.deepEqual(items.get('random_ua').value.map((v) => v.ua_version), [['155'], ['156']]);
});

test('items are complete, in one block per group, with unique keys', () => {
  for (const [hostOs, extra] of [['windows', {}], ['mac', { hostChip: 'Apple M4 Max' }]]) {
    const items = describeNewProfile({ country: 'VN', os: hostOs, ...extra });
    assert.equal(new Set(items.map((i) => i.key)).size, items.length);
    const groups = items.map((i) => i.group).filter((g, i, all) => g !== all[i - 1]);
    assert.equal(new Set(groups).size, groups.length, groups.join(' | '));
    for (const i of items) assert.ok(i.label && ['on', 'off', 'fixed', 'random'].includes(i.state), i.key);
  }
});

test('an unknown country gives the very error the create path gives', async () => {
  for (const country of ['XX', '', undefined]) {
    const created = await createFor('windows', WINDOWS_PRESETS[0], country).then(() => null, (e) => e);
    assert.equal(created?.code, 'COUNTRY_UNKNOWN');
    assert.throws(() => describeNewProfile({ country, os: 'windows' }), (e) => e.code === 'COUNTRY_UNKNOWN' && e.message === created.message);
  }
});
