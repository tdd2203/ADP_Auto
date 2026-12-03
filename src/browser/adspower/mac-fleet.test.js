// Round 8: a less uniform, current Mac fleet. macOS 27, a Mac Studio with the host's two external monitor sizes, a
// desktop host that declares only desktops, and machine / OS version / screen / build drawn by ratio.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower } from './index.js';
import { presetsForOs, WINDOWS_PRESETS } from './hardware-presets.js';
import { chooseMachine, machineLedgerFile, readMachineLedger } from './machine-draw.js';
import { verifyProfile } from './fingerprint-verify.js';
import { screenForRebuild } from '../session/settings.js';
import { HOST_TRAITS, MAC_PRESETS, MAC_BUILD_WEIGHTS, MAC_SRGB_PROFILE_ARG, macClientHints, macFormOf, macScreenLaunchArgs, parseScreenInfoArg, versionNumber } from '../../platform/index.js';

const BUILD = '155.0.8059.40';
const laptop = MAC_PRESETS.find((p) => p.key === 'mac_m4_max_16c');
const studio = MAC_PRESETS.find((p) => p.key === 'mac_studio_m4_max_16c');
const hostPool = presetsForOs('mac', { hostChip: 'Apple M4 Max', hostForm: 'desktop' });
// A host whose form factor cannot be told keeps both M4 Max rows: the machine draw itself is tested on it.
const bothPool = presetsForOs('mac', { hostChip: 'Apple M4 Max', hostForm: null });
const drawable = (pool) => pool.filter((p) => p.weight > 0).map((p) => p.key);
const seeded = (seed) => { let n = seed; return () => { n = (n * 1103515245 + 12345) % 2147483648; return n / 2147483648; }; };
const screenOf = (preset, width, height) => ({ ...preset, screens: preset.screens.filter((s) => s.width === width && (!height || s.height === height)) });

test('macOS 27: every preset can report it, and every listed system has a released version the machine shipped with', () => {
  for (const p of MAC_PRESETS) {
    assert.ok(p.ua_system_version.includes('Mac OS X 27'), p.key);
    for (const system of p.ua_system_version) {
      assert.ok(p.system_weights[system] > 0, `${p.key} ${system}`);
      const { platform_version: v } = macClientHints(p, () => 0.999, [system]);
      assert.equal(v.split('.')[0], system.split(' ').pop(), `${p.key} ${system}`);
      assert.ok(versionNumber(v) >= versionNumber(p.min_os), `${p.key} ${v}`);
    }
  }
  assert.match(macClientHints(laptop, () => 0.999, ['Mac OS X 27']).platform_version, /^27\.2\.1$/);
});

test('a desktop host draws only the Mac Studio; the MacBook stays in the table with weight 0', () => {
  assert.deepEqual(drawable(hostPool), ['mac_studio_m4_max_16c']);
  assert.equal(hostPool.length, MAC_PRESETS.length);
  assert.equal(hostPool.find((p) => p.key === laptop.key).weight, 0);
  assert.deepEqual(drawable(presetsForOs('mac', { hostChip: 'Apple M4 Max', hostForm: 'laptop' })), ['mac_m4_max_16c']);
  assert.deepEqual(drawable(bothPool), ['mac_m4_max_16c', 'mac_studio_m4_max_16c']);
  // A desktop chip with only MacBook rows (a Mac mini M4 Pro) keeps them: an empty draw would stop every create.
  assert.deepEqual(drawable(presetsForOs('mac', { hostChip: 'Apple M4 Pro', hostForm: 'desktop' })), ['mac_m4_pro_12c']);
  assert.deepEqual(['Mac Studio', 'Mac mini', 'Mac Pro', 'iMac', 'MacBook Pro', 'MacBook Air', 'MacBook Neo', 'Apple Virtual Machine 1', undefined].map(macFormOf),
    ['desktop', 'desktop', 'desktop', 'desktop', 'laptop', 'laptop', 'laptop', null, null]);
  assert.deepEqual([studio.hardware_concurrency, studio.device_memory, studio.form], ['16', '32', 'desktop']);
  assert.equal(studio.webgl_config.unmasked_renderer, laptop.webgl_config.unmasked_renderer);
  assert.deepEqual(studio.ua_system_version, ['Mac OS X 27'], 'its menu bar was measured on 27 only');
  assert.deepEqual(studio.screens.filter((s) => s.measured).map((s) => [s.width, s.height, s.dpr, s.menuBar, s.colorDepth, s.p3]),
    [[3840, 2160, 1, 30, 24, true], [2560, 1440, 1, 30, 24, false]]);
});

test('a Mac Studio screen: dpr 1, external, menu bar 30, a listed Dock, the monitor own colour gamut', () => {
  for (const screen of studio.screens) {
    const docks = new Set();
    for (let seed = 1; seed <= 60; seed++) {
      const args = macScreenLaunchArgs(screenOf(studio, screen.width, screen.height), seeded(seed));
      const s = parseScreenInfoArg(args);
      assert.deepEqual([s.width, s.height, s.dpr, s.availTop, s.colorDepth], [screen.width, screen.height, 1, 30, 24]);
      assert.match(args[0], /isInternal=0\}$/);
      assert.equal(args.includes(MAC_SRGB_PROFILE_ARG), !screen.p3);
      assert.equal(args.filter((a) => a.startsWith('--force-color-profile=')).length, 1);
      docks.add(screen.height - 30 - s.availHeight);
    }
    assert.deepEqual([...docks].sort((a, b) => a - b), [0, 56, 70, 80]);
  }
  assert.match(macScreenLaunchArgs(laptop, () => 0)[0], /isInternal=1\}$/);
});

// ---- the draw -----------------------------------------------------------------------------------

test('ratio draw: machines and each machine OS versions never stray far from their weights', () => {
  for (const seed of [1, 7, 99]) {
    const random = seeded(seed);
    const history = [];
    for (let n = 1; n <= 200; n++) {
      const { preset, record } = chooseMachine({ pool: bothPool, history, random });
      assert.deepEqual(preset.ua_system_version, [record.system]);
      history.push(record);
      for (const p of [laptop, studio]) {
        const mine = history.filter((e) => e.preset === p.key);
        assert.ok(Math.abs(mine.length - (n * p.weight) / 20) < 1.5, `seed ${seed} n ${n} ${p.key}: ${mine.length}`);
        const total = p.ua_system_version.reduce((s, x) => s + p.system_weights[x], 0);
        for (const system of p.ua_system_version) {
          const got = mine.filter((e) => e.system === system).length;
          assert.ok(Math.abs(got - (mine.length * p.system_weights[system]) / total) < 1.5, `seed ${seed} n ${n} ${p.key} ${system}: ${got}/${mine.length}`);
        }
      }
    }
    // 20 : 55 : 25 on the laptop, 70 % laptops: exact after 200 profiles.
    const of = (key) => history.filter((e) => e.system === key).length;
    assert.ok(Math.abs(of('Mac OS X 27') - 88) <= 2 && Math.abs(of('Mac OS X 26') - 77) <= 2 && Math.abs(of('Mac OS X 15') - 35) <= 2);
  }
});

test('ratio draw: lines of another table do not count; a forced machine is counted; a named version is not drawn', () => {
  const stale = Array.from({ length: 50 }, () => ({ preset: laptop.key, among: 'mac_m4_max_16c=14', system: 'Mac OS X 15', systemsAmong: 'x' }));
  const seen = new Set();
  for (let seed = 1; seed < 40; seed++) seen.add(chooseMachine({ pool: bothPool, history: stale, random: seeded(seed * 977) }).record.preset);
  assert.deepEqual([...seen].sort(), [laptop.key, studio.key], 'a fresh count draws either');
  const forced = chooseMachine({ pool: bothPool, forced: studio, history: [], random: () => 0 });
  assert.deepEqual([forced.record.preset, forced.record.system], [studio.key, 'Mac OS X 27']);
  for (const fp of [{ ua: 'x' }, { random_ua: { ua_system_version: ['Mac OS X 15'] } }, { client_hints: { platform_version: '26.1.0' } }]) {
    const r = chooseMachine({ pool: bothPool, forced: laptop, fp, history: [] });
    assert.equal(r.preset, laptop);
    assert.deepEqual([r.record.system, r.record.build], [undefined, undefined]);
  }
});

test('Mac Studio fleet: screen and 27.x build each follow their shares, so it cannot collapse to one value', () => {
  const SCREEN_SHARES = Object.fromEntries(studio.screens.map((s) => [`${s.width}x${s.height}`, s.share]));
  assert.deepEqual(SCREEN_SHARES, { '3840x2160': 25, '2560x1440': 30, '1920x1080': 25, '3440x1440': 10, '1920x1200': 5, '2560x1080': 5 });
  assert.deepEqual({ ...MAC_BUILD_WEIGHTS['Mac OS X 27'] }, { '27.0.1': 15, '27.2.0': 25, '27.2.1': 60 });
  for (const seed of [3, 11, 4242]) {
    const random = seeded(seed);
    const history = [];
    for (let n = 1; n <= 100; n++) {
      const { preset, record } = chooseMachine({ pool: hostPool, history, random });
      assert.equal(preset.key, studio.key);
      assert.deepEqual(preset.screens.map((s) => `${s.width}x${s.height}`), [record.screen]);
      assert.deepEqual(preset.platform_versions, [record.build]);
      assert.equal(macClientHints(preset, random).platform_version, record.build);
      history.push(record);
      for (const [field, shares] of [['screen', SCREEN_SHARES], ['build', MAC_BUILD_WEIGHTS['Mac OS X 27']]]) {
        for (const [value, share] of Object.entries(shares)) {
          const got = history.filter((e) => e[field] === value).length;
          // The ratio draw keeps two values within about 1.5 profiles of their shares; six screens within 2.5.
          assert.ok(Math.abs(got - (n * share) / 100) < (field === 'screen' ? 2.5 : 1.5), `seed ${seed} n ${n} ${value}: ${got}`);
        }
      }
    }
    assert.ok(Math.abs(history.filter((e) => e.screen === '2560x1440').length - 30) <= 2);
    assert.equal(new Set(history.map((e) => e.screen)).size, 6);
    assert.equal(history.filter((e) => e.build === '27.2.1').length, 60);
  }
});

test('the screen is drawn among the saved choice; a pinned screen_resolution draws none; MacBook screens are not ratio-drawn', () => {
  for (let seed = 1; seed < 20; seed++) {
    const { record, preset } = chooseMachine({ pool: hostPool, screens: ['2560x1440'], history: [], random: seeded(seed) });
    assert.equal(record.screen, '2560x1440');
    assert.equal(preset.screens.length, 1);
  }
  const pinned = chooseMachine({ pool: hostPool, fp: { screen_resolution: '1920_1080' }, history: [] });
  assert.equal(pinned.record.screen, undefined);
  const book = chooseMachine({ pool: bothPool, forced: laptop, history: [] });
  assert.equal(book.record.screen, undefined);
  assert.equal(book.preset.screens.length, 2);
});

test('Windows keeps its independent draw: no ratio, no record', () => {
  assert.equal(HOST_TRAITS.windows.ratioDraw, false);
  assert.equal(HOST_TRAITS.mac.ratioDraw, true);
  const { preset, record } = chooseMachine({ pool: WINDOWS_PRESETS, history: null, random: () => 0 });
  assert.equal(preset, WINDOWS_PRESETS.find((p) => p.weight > 0));
  assert.equal(record, null);
});

class FakeAds extends AdsPower {
  constructor(options = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-fleet-'));
    super({ apiKey: 'k', testApiKey: 't', testProxyIds: ['1'], minGapMs: 0, slowGapMs: 0, hostChip: 'Apple M4 Max', kernelBuild: () => BUILD,
      kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'kernel-ledger.jsonl'), newProfileSettingsFile: path.join(dir, 'p.json'), ...options });
    this.n = 0;
  }
  async assertAccount() {}
  async assertChromeKernelDownloaded() {}
  async call(command) { return command === 'create-browser' ? { profile_id: `p${++this.n}`, profile_no: String(this.n) } : {}; }
}

test('createProfile on a Mac records the draw next to the kernel ledger; a TEST profile is not recorded', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ status: 200, text: async () => '{"code":0,"data":{}}' });
  try {
    const drawn = new FakeAds({ hostForm: 'desktop' });
    for (let i = 0; i < 4; i++) {
      const made = await drawn.createProfile({ name: `shop-${i}`, proxyid: '1' }, { os: 'mac', country: 'VN' });
      assert.equal(made.hardware_preset, studio.key, 'a desktop host never creates a MacBook');
    }
    assert.ok(new Set(readMachineLedger(machineLedgerFile(drawn.cfg.kernelLedgerFile)).map((e) => e.screen)).size >= 3, 'four profiles, not one or two screens');
    const ads = new FakeAds();
    const file = machineLedgerFile(ads.cfg.kernelLedgerFile);
    assert.equal(path.basename(file), 'kernel-ledger.machines.jsonl');
    await ads.createProfile({ name: 'TEST-a', proxyid: '1' }, { os: 'mac', preset: studio, country: 'VN' });
    assert.deepEqual(readMachineLedger(file), []);
    const made = await ads.createProfile({ name: 'shop-1', proxyid: '1' }, { os: 'mac', preset: studio, country: 'VN' });
    const [line] = readMachineLedger(file);
    assert.deepEqual([line.profile_id, line.preset, line.system], [made.profile_id, studio.key, 'Mac OS X 27']);
    assert.match(made.client_hints.platform_version, /^27\./);
    assert.match(made.launch_args[0], /devicePixelRatio=1 /);
  } finally {
    globalThis.fetch = real;
  }
});

// ---- the gate and the rebuild -------------------------------------------------------------------

/** What the gate reads on a coherent Mac Studio profile with these launch args. */
function observed(preset, args, { p3, platformVersion = '27.2.1' } = {}) {
  const s = parseScreenInfoArg(args);
  const arg = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
  const [w, h] = arg('window-size').split(',').map(Number);
  const brands = [{ brand: 'Google Chrome', version: BUILD }];
  return {
    os: 'mac', preset, chromeVersion: '155', allowedVersions: ['155'], languages: ['en-US', 'en'], country: 'us', launchArgs: args, screenResolution: 'none', hostChip: 'Apple M4 Max',
    kernel: BUILD, seeds: { canvas_id: 1, webgl_image_id: 2, audio_id: 3 },
    switches: { scaleFactor: null, windowSize: arg('window-size'), screenInfo: arg('screen-info'), blinkOff: arg('disable-blink-features') },
    probe: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
      uaData: JSON.stringify({ platform: 'macOS', platformVersion, architecture: 'arm', bitness: '64', fullVersionList: brands }),
      hardwareConcurrency: 16, deviceMemory: 32, languages: 'en-US,en', canvas: 'c', webgl: JSON.stringify({ vendor: preset.webgl_config.unmasked_vendor, renderer: preset.webgl_config.unmasked_renderer }) },
    gate: { navigatorPlatform: 'MacIntel', uaOsToken: 'Macintosh; Intel Mac OS X 10_15_7', uaFullVersion: BUILD, webgpuAdapter: true, webgpuVendor: 'apple', webgpuArch: 'metal-3',
      webgpuSubgroupMin: 32, webgpuSubgroupMax: 32, webglMaxVertexUniformVectors: 1024, screenW: s.width, screenH: s.height, availW: s.width, availH: s.availHeight, availTop: s.availTop,
      dpr: s.dpr, colorDepth: s.colorDepth, colorGamutP3: p3, outerW: w, outerH: h, cssScreenMatch: true, cssDprMatch: true, canvasDiff1b: 0, canvasSameUrl: true, canvasDecodedDiff: 0,
      audioDeterministic: true, audioA1: '1', audioA2: '1', voicesCount: 199, voicesLocal: 180, fontsWindowsOnly: '', fontsMacOnly: 'Menlo', timezone: 'America/New_York', tzOffsets: '300/240' },
  };
}
const failed = (input) => verifyProfile(input).checks.filter((c) => c.enforced && !c.ok).map((c) => c.id);

test('mac gate: a Mac Studio passes with its monitor gamut and fails with the other one', () => {
  for (const screen of studio.screens) {
    const args = macScreenLaunchArgs(screenOf(studio, screen.width, screen.height), () => 0.5);
    assert.deepEqual(failed(observed(studio, args, { p3: screen.p3 })), []);
    assert.deepEqual(failed(observed(studio, args, { p3: !screen.p3 })), ['screen']);
  }
  const args = macScreenLaunchArgs(screenOf(studio, 3840), () => 0.5);
  assert.deepEqual(failed(observed(laptop, args, { p3: true })), ['screen'], 'a MacBook has no such screen');
  assert.deepEqual(failed(observed(studio, args, { p3: true, platformVersion: '15.2.0' })), ['osVersion']);
});

test('mac gate: a rebuild screen carries no gamut, so the stored colour profile decides', () => {
  const args = macScreenLaunchArgs(screenOf(studio, 2560, 1440), () => 0.5);
  const rebuilt = { ...studio, screens: [parseScreenInfoArg(args)] };
  assert.deepEqual(failed(observed(rebuilt, args, { p3: false })), []);
  assert.deepEqual(failed(observed(rebuilt, args, { p3: true })), ['screen']);
});

test('rebuild of a source without stored screen args takes the machine that has its screen', () => {
  for (const screen of studio.screens) {
    const measured = { mode: 'hidden', screen: `${screen.width} ${screen.height} ${screen.width} ${screen.height - 30} 30 1`, hardwareConcurrency: 16,
      webgl: JSON.stringify({ renderer: studio.webgl_config.unmasked_renderer }), uaData: JSON.stringify({ platform: 'macOS', platformVersion: '27.2.1' }) };
    const { launch_args: args } = screenForRebuild({ source: { profile_id: 'a' }, exported_at: 'x', config: {}, fingerprint: { measured }, settings: null }, 'mac');
    const s = parseScreenInfoArg(args);
    assert.deepEqual([s.width, s.height, s.dpr], [screen.width, screen.height, 1]);
    assert.equal(args.includes(MAC_SRGB_PROFILE_ARG), !screen.p3);
  }
});
