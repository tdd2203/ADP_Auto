// Rebuild from a bundle on a Mac host (round 3). Before: the stored --screen-info was not carried, so a rebuilt
// profile reported the headless default 800x600, and the gate excused both `screen` and `launchArgs` and passed it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gateRebuilt, expectedOfBundle } from './gate.js';
import { importBundle, rebuildFingerprint } from './import.js';
import { settingsFromLaunch, screenForRebuild } from './settings.js';
import { newBundle } from './bundle.js';
import { screenSwitches } from '../adspower/noise.js';
import { MAC_PRESETS, macScreenLaunchArgs, macUserAgent, macClientHints, parseScreenInfoArg } from '../../platform/index.js';

const BUILD = '155.0.8059.40';
const m4max = MAC_PRESETS.find((p) => p.chip === 'Apple M4 Max');
const { unmasked_vendor: vendor, unmasked_renderer: renderer } = m4max.webgl_config;
const UA = macUserAgent(BUILD);
const REDUCED = UA.replace(BUILD, '155.0.0.0');
const ARGS = macScreenLaunchArgs(m4max, () => 0.5);
const arg = (list, name) => list.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const SCREEN = parseScreenInfoArg(ARGS);
const [WIN_W, WIN_H] = arg(ARGS, 'window-size').split(',').map(Number);
const LANGS = ['vi-VN', 'vi', 'en-US', 'en'];
const HINTS = macClientHints(m4max, () => 0);
const SEEDS = { canvas_id: 11, webgl_image_id: 12, audio_id: 13, client_rects_id: -14 };
const SWITCHES = { scaleFactor: null, windowSize: arg(ARGS, 'window-size'), screenInfo: arg(ARGS, 'screen-info'),
  windowPosition: arg(ARGS, 'window-position'), colorProfile: arg(ARGS, 'force-color-profile'), blinkOff: arg(ARGS, 'disable-blink-features') };
// What AdsPower launches a Mac profile of the new path with: no ScreenSize (screen_resolution 'none').
const LAUNCH = { langs: LANGS.join(','), screenSize: null, webrtcDisabled: false, webrtcAddress: true, webrtcStun: true, webrtcPolicy: false,
  speechReplaced: false, mediaDevices: false, mediaMask: { audioinput: 0, videoinput: 0, audiooutput: 1 }, macAddress: 'AA-BB-CC-DD-EE-FF', deviceName: 'Mac-TEST', webgpu: 'match' };

const screenString = (w, h, availH, dpr) => `${w} ${h} ${w} ${availH} 30 ${dpr}`;
const measuredSource = (screen = screenString(SCREEN.width, SCREEN.height, SCREEN.availHeight, 2)) => ({
  mode: 'hidden', userAgent: REDUCED, webgl: JSON.stringify({ vendor, renderer }), hardwareConcurrency: 16, deviceMemory: 8, languages: LANGS.join(','), screen,
  uaData: JSON.stringify({ platform: 'macOS', platformVersion: HINTS.platform_version, architecture: 'arm', bitness: '64', model: '', mobile: false, wow64: false,
    fullVersionList: [{ brand: 'Google Chrome', version: BUILD }] }),
});
// settings: null = a bundle exported without them (undefined would mean the default here).
const bundle = ({ settings = settingsFromLaunch(LAUNCH, SWITCHES), measured = measuredSource() } = {}) => newBundle({
  exported_at: '2026-12-03T00:00:00.000Z',
  source: { profile_id: 'abc1', profile_no: '9', name: 'TEST-mac', group_id: '0', remark: '' },
  layers: ['cookie', 'config', 'fingerprint'], cookies: [],
  config: { ua: UA, engine_version: BUILD, fingerprint_config: {}, user_proxy_config: { proxy_soft: 'other', proxy_host: 'h' } },
  fingerprint: { measured, gaps: [] }, settings, noise: { seeds: SEEDS },
});

/** What the gate reads on a rebuilt profile that was launched with `args` (null: nothing stored, headless default). */
function seen(args) {
  const s = args ? parseScreenInfoArg(args) : null;
  const [w, h] = args ? arg(args, 'window-size').split(',').map(Number) : [780, 500];
  return {
    kernel: BUILD, seeds: SEEDS,
    switches: args ? { scaleFactor: null, windowSize: arg(args, 'window-size'), screenInfo: arg(args, 'screen-info'),
      windowPosition: arg(args, 'window-position'), colorProfile: arg(args, 'force-color-profile'), blinkOff: args.some((a) => a.startsWith('--disable-blink-features=')) ? arg(args, 'disable-blink-features') : undefined } : { scaleFactor: null, windowSize: null },
    probe: { ...measuredSource(), canvas: 'c1' },
    gate: {
      navigatorPlatform: 'MacIntel', uaOsToken: 'Macintosh; Intel Mac OS X 10_15_7', uaFullVersion: BUILD,
      webgpuAdapter: true, webgpuVendor: 'apple', webgpuArch: 'metal-3', webgpuSubgroupMin: 32, webgpuSubgroupMax: 32, webglMaxVertexUniformVectors: 1024,
      screenW: s?.width ?? 800, screenH: s?.height ?? 600, availW: s?.width ?? 800, availH: s?.availHeight ?? 600, availTop: s?.availTop ?? 0, dpr: s?.dpr ?? 1,
      outerW: w, outerH: h, colorDepth: s?.colorDepth ?? 24, colorGamutP3: Boolean(args), cssScreenMatch: true, cssDprMatch: true,
      canvasDiff1b: 0, canvasSameUrl: true, canvasDecodedDiff: 0, audioDeterministic: true, audioA1: '1.0', voicesCount: 199, voicesLocal: 180,
      fontsMacOnly: 'Menlo', fontsWindowsOnly: '', timezone: 'Asia/Saigon', tzOffsets: '-420/-420',
    },
  };
}
const ads = { getActive: async () => ({ active: false }), getProfile: async () => ({ ip_country: 'vn' }) };
const gate = (b, measured) => gateRebuilt(ads, 'new1', b, { os: 'mac', hostChip: 'Apple M4 Max', measure: async () => measured });
const failing = (r) => r.checks.filter((c) => c.enforced && !c.ok).map((c) => c.id).sort();

test('the process of a Mac profile: all four stored screen switches are read', () => {
  assert.deepEqual(screenSwitches(`/x/SunBrowser --a ${ARGS.join(' ')} --z`), SWITCHES);
});

test('AdsPower puts its own colour profile before the stored one: Chrome takes the last, so that is the one read', () => {
  // Measured 2026-12-03 on the process of a new Mac profile: --force-color-profile=srgb ... --force-color-profile=display-p3-d65
  assert.equal(screenSwitches(`/x/SunBrowser --force-color-profile=srgb ${ARGS.join(' ')}`).colorProfile, 'display-p3-d65');
});

test('settings read from a Mac profile carry --screen-info, the window and the colour profile, screen_resolution none', () => {
  const s = settingsFromLaunch(LAUNCH, SWITCHES);
  assert.deepEqual(s.launch_args, ARGS);
  assert.equal(s.config.screen_resolution, 'none');
  assert.ok(!s.gaps.some((g) => g.startsWith('screen_resolution')), s.gaps.join(' | '));
});

test('gate on a Mac: a rebuilt profile showing the headless 800x600 with no stored args can never pass', async () => {
  const noScreen = settingsFromLaunch(LAUNCH, { scaleFactor: null, windowSize: null });
  for (const b of [bundle({ settings: noScreen }), bundle({ settings: null }), bundle()]) {
    const r = await gate(b, seen(null));
    assert.equal(r.verdict, 'fail');
    assert.ok(failing(r).includes('screen') && failing(r).includes('launchArgs'), failing(r).join());
  }
  // not even for a source whose own screen was never recorded and that is not a Mac profile (nothing drawn)
  const foreign = bundle({ settings: null, measured: { ...measuredSource(), uaData: JSON.stringify({ platform: 'Windows', architecture: 'x86' }) } });
  foreign.config.ua = UA.replace('Macintosh; Intel Mac OS X 10_15_7', 'Windows NT 10.0; Win64; x64');
  assert.ok(failing(await gate(foreign, seen(null))).includes('screen'));
});

test('gate on a Mac: the faithful rebuild passes every enforced check', async () => {
  const r = await gate(bundle(), seen(ARGS));
  assert.deepEqual([r.verdict, r.fails], ['pass', []]);
  for (const id of ['screen', 'launchArgs', 'hostGpu', 'version', 'timezone']) assert.ok(r.checks.some((c) => c.id === id && c.ok && c.enforced), id);
  const other = macScreenLaunchArgs(m4max, () => 0.01);
  assert.ok(failing(await gate(bundle(), seen(other))).includes('launchArgs'), 'another screen than the source\'s is not the rebuild');
});

test('host-chip rule on a rebuild: a source claiming another chip fails hostGpu; a chip outside the table is read from its renderer', async () => {
  const claim = (chip) => {
    const gl = renderer.replace('Apple M4 Max', chip);
    const b = bundle({ measured: { ...measuredSource(), webgl: JSON.stringify({ vendor, renderer: gl }) } });
    const m = seen(ARGS);
    m.probe.webgl = JSON.stringify({ vendor, renderer: gl });
    return [b, m];
  };
  const [b, m] = claim('Apple M3');
  assert.ok(failing(await gate(b, m)).includes('hostGpu'));
  const unknown = expectedOfBundle(claim('Apple M9 Max')[0], { os: 'mac' });
  assert.equal(unknown.preset.chip, 'Apple M9 Max');
});

test('rebuild on a Mac: same full UA build and Chrome version, screen_resolution none, launch args and all client hints written', async () => {
  const calls = [];
  const rec = (name) => async (...a) => { calls.push([name, ...a]); return {}; };
  const fake = {
    getKernelSettings: () => ({ versions: [{ version: '155', weight: 1 }] }), testProxy: () => ({ proxyid: '1' }),
    createProfile: async (p) => { calls.push(['create', p]); return { profile_id: 'new1', profile_no: '2', chrome_version: '155' }; },
    readNoiseSeeds: async () => SEEDS, writeNoiseSeeds: rec('seeds'), writeClientHints: rec('hints'), writeLanguages: rec('languages'), updateProfile: rec('update'), getCookies: async () => [],
  };
  const r = await importBundle(fake, bundle(), { test: true, os: 'mac' });
  const fp = calls.find((c) => c[0] === 'create')[1].fingerprint_config;
  assert.deepEqual([fp.ua, fp.browser_kernel_config, fp.screen_resolution], [UA, { type: 'chrome', version: '155' }, 'none']);
  assert.deepEqual(calls.find((c) => c[0] === 'update')[2], { launch_args: ARGS });
  assert.deepEqual(Object.keys(calls.find((c) => c[0] === 'hints')[2]).sort(), Object.keys(HINTS).sort());
  assert.deepEqual(r.rebuildGaps, []);
});

test('a Mac bundle without stored screen args gets a screen of its machine: same on every call, the source\'s own screen when it is one', async () => {
  const old = () => bundle({ settings: null, measured: measuredSource(screenString(800, 600, 600, 1)) });
  const a = screenForRebuild(old(), 'mac');
  assert.deepEqual(a, screenForRebuild(old(), 'mac'));
  assert.equal(a.screen_resolution, 'none');
  const s = parseScreenInfoArg(a.launch_args);
  assert.ok(m4max.screens.some((x) => x.width === s.width && x.height === s.height));
  assert.match(a.gap, /drawn/);
  assert.deepEqual(expectedOfBundle(old(), { os: 'mac' }).created.launch_args, a.launch_args);
  assert.equal(rebuildFingerprint(old(), { type: 'chrome', version: '155' }, { os: 'mac' }).screen_resolution, 'none');
  assert.equal((await gate(old(), seen(a.launch_args))).verdict, 'pass');
  for (const screen of m4max.screens) {
    const shown = bundle({ settings: null, measured: measuredSource(screenString(screen.width, screen.height, screen.height - 38, 2)) });
    assert.equal(parseScreenInfoArg(screenForRebuild(shown, 'mac').launch_args).width, screen.width);
  }
});

test('Windows rebuilds are untouched: nothing drawn, no screen_resolution added', () => {
  const b = bundle({ settings: null });
  assert.deepEqual(screenForRebuild(b, 'windows'), { launch_args: null, screen_resolution: null, gap: null });
  assert.equal(rebuildFingerprint(b, { type: 'chrome', version: '155' }, { os: 'windows' }).screen_resolution, undefined);
  assert.equal(expectedOfBundle(b, { os: 'windows' }).created.launch_args, null);
  assert.deepEqual(screenSwitches('/x/SunBrowser --force-device-scale-factor=1 --window-size=1,2 --window-position=3,4 --force-color-profile=srgb'),
    { scaleFactor: '1', windowSize: '1,2' });
});

test('the session code sees ADS_CACHE_DIR from .env (on a Mac there is no default folder)', (t) => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const file = path.join(root, '.env');
  const line = fs.existsSync(file) ? /^ADS_CACHE_DIR=(.+)$/m.exec(fs.readFileSync(file, 'utf8'))?.[1] : null;
  if (!line) return t.skip('no ADS_CACHE_DIR in .env');
  const env = { ...process.env };
  delete env.ADS_CACHE_DIR;
  const url = pathToFileURL(path.join(root, 'src/browser/session/index.js')).href;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `const s = await import(${JSON.stringify(url)}); process.stdout.write(s.CACHE_ROOT === process.env.ADS_CACHE_DIR && s.CACHE_ROOT ? 'ok' : 'empty-or-different')`], { env, encoding: 'utf8' });
  assert.equal(run.stdout, 'ok', run.stderr);
});
