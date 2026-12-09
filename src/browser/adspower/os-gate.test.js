import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { detectHostOs, assertHostOs, versionNumber, describeScreen, screenInfoArg } from '../../platform/index.js';
import { WINDOWS_PRESETS, MAC_PRESETS, presetsForOs, generateHardwarePlan, CPU_VALUES } from './hardware-presets.js';
import { newProfileFingerprint } from './new-profile-defaults.js';
import { verifyProfile, identityOf, newSeen, addSeen, parseResolution, newProfileVersions } from './fingerprint-verify.js';
import { parseDelimitedText, parseXlsxBuffer, recordsFromRows, parseTemplateFile, buildProxyPayload, parseProxyString, parseTabs } from './template.js';
import { finishedIds, idsByName, judge, GATE_OPEN, planBatch, splitPending, fillFields, emptyCreateBody, noiseOverrides, seenFromReport, languagesForRow, hiddenWindowSize, selectRows, createOptions } from './batch-create.js';
import { AdsPower, AdsCliError } from './index.js';
import { COUNTRY_LANGUAGE_LISTS, languagesForNewProfile, numberLanguageVariants, variantForName } from './languages.js';
import { offsetsOfZone, zoneIsInCountry } from './timezones.js';
import { screenSwitches } from './noise.js';
import { FINGERPRINT_PROBE } from './fingerprint-probe.js';
import { GATE_PROBE } from './gate-probe.js';
import { startProbeServer } from './probe-server.js';

// ---- host detection -------------------------------------------------------------------------
test('detectHostOs: Windows x64 and macOS arm64 only', () => {
  assert.equal(detectHostOs({ platform: 'win32', arch: 'x64' }), 'windows');
  assert.equal(detectHostOs({ platform: 'darwin', arch: 'arm64' }), 'mac');
  for (const env of [{ platform: 'darwin', arch: 'x64' }, { platform: 'win32', arch: 'arm64' }, { platform: 'linux', arch: 'x64' }]) {
    assert.throws(() => detectHostOs(env), (e) => e.code === 'UNSUPPORTED_HOST');
  }
  assert.throws(() => assertHostOs('linux'), (e) => e.code === 'UNSUPPORTED_HOST');
});

// ---- presets ---------------------------------------------------------------------------------
test('Mac presets: 15 machines, unique keys, every core count is one AdsPower accepts', () => {
  assert.equal(MAC_PRESETS.length, 15);
  assert.equal(new Set(MAC_PRESETS.map((p) => p.key)).size, 15);
  const drawable = presetsForOs('mac', { hostChip: null }); // the table itself (a Mac host narrows it: mac-new-profile.test.js)
  assert.ok(drawable.length > 0);
  for (const p of drawable) {
    assert.ok(CPU_VALUES.includes(p.hardware_concurrency), `${p.key} cores ${p.hardware_concurrency}`);
    assert.equal(p.os, 'mac');
    assert.ok(['16', '32'].includes(p.device_memory), `${p.key} memory ${p.device_memory}`); // mac-memory.test.js
    assert.equal(p.gpu_vendor, 'apple');
    assert.ok(p.webgl_config.unmasked_renderer.includes(`Metal Renderer: ${p.chip},`));
    assert.equal(p.webgl_config.webgpu.webgpu_switch, '1');
  }
  assert.equal(drawable.length, 15);
  assert.ok(!CPU_VALUES.includes('14'));
  assert.deepEqual([...new Set(MAC_PRESETS.map((p) => p.hardware_concurrency))].sort(), ['10', '12', '16', '24', '8']);
  assert.equal(presetsForOs('windows', { hostVendor: null }), WINDOWS_PRESETS);
  for (const p of WINDOWS_PRESETS) assert.deepEqual(p.webgl_config.webgpu, { webgpu_switch: '1' });
  for (const p of WINDOWS_PRESETS) assert.ok(['intel', 'nvidia', 'amd'].includes(p.gpu_vendor) && p.os === 'windows');
  const plan = generateHardwarePlan(20, { presets: drawable });
  for (let i = 1; i < plan.length; i++) assert.notEqual(plan[i].key, plan[i - 1].key);
});

test('newProfileFingerprint: per-OS defaults, caller wins', () => {
  const win = newProfileFingerprint({}, WINDOWS_PRESETS[0], 'windows');
  assert.match(win.screen_resolution, /^\d+_\d+$/, 'Windows: pinned (owner 2026-12-01)');
  assert.equal(win.random_ua, undefined);
  const m3 = MAC_PRESETS.find((p) => p.chip === 'Apple M3');
  const mac = newProfileFingerprint({}, m3, 'mac');
  assert.equal(mac.screen_resolution, 'none');
  assert.deepEqual(mac.random_ua.ua_system_version, m3.ua_system_version);
  for (const fp of [win, mac]) {
    assert.equal(fp.webrtc, 'forward');
    assert.equal(fp.speech_switch, '0');
    assert.equal(fp.canvas, '0');
    // Noise mode: clean on both hosts (canvas, WebGL image + clientRects off; owner 2026-12-10 for Windows); middle is refused on Windows.
    assert.equal(fp.webgl_image, '0');
    assert.equal(fp.client_rects, '0');
    assert.equal(fp.audio, '1');
    assert.equal(fp.media_devices, '1');
    assert.equal(fp.device_name_switch, '1');
    assert.deepEqual(fp.mac_address_config, { model: '1', address: '' });
    assert.equal(fp.device_memory, fp === win ? '8' : m3.device_memory);
    assert.deepEqual([fp.fonts, fp.automatic_timezone, fp.location_switch, fp.location, fp.do_not_track], [['all'], '1', '1', 'ask', 'default']);
  }
  for (const half of [{ latitude: '2' }, { longitude: '1' }]) assert.equal(newProfileFingerprint(half, WINDOWS_PRESETS[0], 'windows').location_switch, '0');
  const off = newProfileFingerprint({ automatic_timezone: '0', location_switch: '0' }, WINDOWS_PRESETS[0], 'windows');
  assert.deepEqual([off.automatic_timezone, off.location_switch], ['0', '0'], 'an explicit switch is kept');
  const own = newProfileFingerprint({ timezone: 'Asia/Saigon', longitude: '1', latitude: '2', fonts: ['Arial'], do_not_track: 'true', location: 'block' }, WINDOWS_PRESETS[0], 'windows');
  assert.deepEqual([own.automatic_timezone, own.location_switch, own.fonts, own.do_not_track, own.location], ['0', '0', ['Arial'], 'true', 'block']);
  const forced = newProfileFingerprint({ canvas: '0', screen_resolution: '1366_768', speech_switch: '1' }, WINDOWS_PRESETS[0], 'windows');
  assert.equal(forced.canvas, '0');
  assert.equal(forced.screen_resolution, '1366_768');
  assert.equal(forced.speech_switch, '1');
  assert.equal(newProfileFingerprint({ ua: 'x' }, m3, 'mac').random_ua, undefined);
});

test('a 1-profile plan is not always the same machine, and shares stay within one place', () => {
  const keys = new Set();
  for (let i = 0; i < 200; i++) keys.add(generateHardwarePlan(1)[0].key);
  // Every preset with a weight is reached; a weight-0 one never is.
  assert.deepEqual([...keys].sort(), WINDOWS_PRESETS.filter((p) => p.weight > 0).map((p) => p.key).sort(), `single-profile plans reached ${[...keys].join(', ')}`);
  const total = WINDOWS_PRESETS.reduce((s, p) => s + p.weight, 0);
  for (const n of [1, 3, 7, 10, 23]) {
    const plan = generateHardwarePlan(n);
    assert.equal(plan.length, n);
    for (const p of WINDOWS_PRESETS) {
      const got = plan.filter((x) => x.key === p.key).length;
      const exact = (n * p.weight) / total;
      assert.ok(got >= Math.floor(exact) && got <= Math.ceil(exact), `${p.key} n=${n}: ${got} vs ${exact}`);
    }
  }
});

// ---- the gate, both OSes ---------------------------------------------------------------------
const winPreset = WINDOWS_PRESETS.find((p) => p.key === 'ultrabook_iris_xe');
const uaData = (over = {}) => JSON.stringify({
  platform: 'Windows', platformVersion: '15.0.0', architecture: 'x86', bitness: '64',
  fullVersionList: [{ brand: 'Not A Brand', version: '99.0.0.0' }, { brand: 'Google Chrome', version: '155.0.8059.39' }], ...over,
});
const chList = (v) => ({ fullVersionList: [{ brand: 'Google Chrome', version: v }] });
const LANGS = ['vi-VN', 'vi', 'en-US', 'en'];
const ARGS = ['--force-device-scale-factor=1', '--window-size=1152,648'];
const goodWin = () => ({
  probe: {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
    uaData: uaData(), hardwareConcurrency: 8, deviceMemory: 8, languages: LANGS.join(','), canvas: 'aaa',
    webgl: JSON.stringify({ vendor: winPreset.webgl_config.unmasked_vendor, renderer: winPreset.webgl_config.unmasked_renderer }),
  },
  gate: {
    navigatorPlatform: 'Win32', uaOsToken: 'Windows NT 10.0; Win64; x64', webgpuAdapter: true, webgpuVendor: 'intel', webgpuArch: 'gen-12lp', webgpuSubgroupMin: 8, webgpuSubgroupMax: 32, webglMaxVertexUniformVectors: 4096,
    screenW: 1920, screenH: 1080, availW: 1920, availH: 1040, dpr: 1, outerW: 1136, outerH: 640, availTop: 0, cssScreenMatch: true,
    canvasDiff1b: 4, canvasSameUrl: false, canvasDecodedDiff: 27, audioDeterministic: true, audioA1: '172.8', audioA2: '172.8',
    voicesCount: 22, voicesLocal: 3, fontsWindowsOnly: 'Segoe UI,Calibri', fontsMacOnly: '', timezone: 'Asia/Saigon', tzOffsets: '-420/-420',
  },
  kernel: '155.0.8059.40',
  seeds: { canvas_id: 11, webgl_image_id: 12, audio_id: 13, client_rects_id: 14 },
  switches: { scaleFactor: '1', windowSize: '1152,648' },
});
const winArgs = (over = {}) => ({
  os: 'windows', preset: winPreset, chromeVersion: '155', allowedVersions: ['155'], screenResolution: '1920_1080', launchArgs: ARGS, languages: LANGS, country: 'VN', ...goodWin(), ...over,
});

test('windows gate: a coherent machine passes; canvas wobble is reported, not enforced', () => {
  const r = verifyProfile(winArgs());
  assert.deepEqual(r.fails, []);
  const canvas = r.checks.find((c) => c.id === 'canvasStable');
  assert.equal(canvas.ok, false);
  assert.equal(canvas.enforced, false);
});

test('windows gate: every single incoherent value fails', () => {
  const g = goodWin();
  const p = (over) => ({ probe: { ...g.probe, ...over } });
  const u = (over) => p({ uaData: uaData(over) });
  const x = (over) => ({ gate: { ...g.gate, ...over } });
  const cases = {
    arch: u({ architecture: 'arm' }),
    bitness: u({ bitness: '32' }),
    'version: UA-CH': u(chList('156.0.1.1')),
    'version: UA-CH missing': u({ fullVersionList: undefined }),
    'version: UA': p({ userAgent: g.probe.userAgent.replace('155', '156') }),
    'version: kernel': { kernel: '156.0.8078.36' },
    'version: kernel unread': { kernel: null },
    'version: created with another': { chromeVersion: '156' },
    'version: settings unread': { allowedVersions: undefined },
    osIdentity: x({ navigatorPlatform: 'MacIntel' }),
    'osIdentity: UA token': x({ uaOsToken: 'Macintosh; Intel Mac OS X 10_15_7' }),
    osVersion: u({ platformVersion: '11.0.0' }),
    cores: p({ hardwareConcurrency: 4 }),
    memory: p({ deviceMemory: 16 }),
    renderer: p({ webgl: JSON.stringify({ vendor: winPreset.webgl_config.unmasked_vendor, renderer: 'ANGLE (NVIDIA, x)' }) }),
    webgpu: x({ webgpuVendor: 'nvidia' }),
    'webgpu: no adapter': x({ webgpuAdapter: false }),
    'webgpu-arch': x({ webgpuArch: 'xe-lpg' }),
    'webgl-vendor': p({ webgl: JSON.stringify({ vendor: 'Google Inc. (NVIDIA)', renderer: winPreset.webgl_config.unmasked_renderer }) }),
    'screen-css': x({ cssScreenMatch: false }),
    'screen-size': x({ screenW: 800, screenH: 600, availW: 800, availH: 600, outerW: 700, outerH: 500 }),
    'screen-fit: wider than the screen': x({ outerW: 3000 }),
    'screen-fit: under the taskbar': x({ outerH: 1060 }),
    'screen-fit: zero': x({ outerW: 0, outerH: 0 }),
    'screen-dpr': x({ dpr: 1.25 }),
    'launch args not stored': { switches: { scaleFactor: null, windowSize: null } },
    'launch args: other window': { switches: { scaleFactor: '1', windowSize: '1280,900' } },
    'launch args unread': { switches: null },
    audioStable: x({ audioDeterministic: false }),
    voices: x({ voicesLocal: 0 }),
    'fonts-foreign': x({ fontsMacOnly: 'Menlo' }),
    'fonts-unreadable': x({ fontsMacOnly: 'ERR: x' }),
    'fonts-own-missing': x({ fontsWindowsOnly: '' }),
    'languages: stray fr-FR': p({ languages: 'vi-VN,vi,fr-FR,fr,en-US,en' }),
    'languages: missing one': p({ languages: 'vi-VN,vi,en-US' }),
    'languages: order': p({ languages: 'en-US,en,vi-VN,vi' }),
    'languages: none expected': { languages: undefined },
    'languages: empty expectation': { languages: [] },
    'timezone: another country': x({ timezone: 'America/New_York', tzOffsets: '300/240' }),
    'timezone: neighbour with the same offset': x({ timezone: 'Asia/Jakarta' }),
    'timezone: Date disagrees': x({ tzOffsets: '300/240' }),
    'timezone: Date unread': x({ tzOffsets: undefined }),
    noise: { seeds: { ...g.seeds, canvas_id: null } },
  };
  for (const [name, over] of Object.entries(cases)) {
    const r = verifyProfile(winArgs(over));
    assert.equal(r.ok, false, `${name} should fail`);
    assert.equal(r.fails.length, 1, `${name}: exactly one failing check, got ${r.fails.join(' | ')}`);
  }
});

test('version gate enforces rule 7, not just the version that was drawn (the run that passed on 156)', () => {
  const g = goodWin();
  const on156 = {
    chromeVersion: '156', kernel: '156.0.8078.36',
    probe: { ...g.probe, userAgent: g.probe.userAgent.replace('155', '156'), uaData: uaData(chList('156.0.8078.74')) },
  };
  const r = verifyProfile(winArgs(on156));
  assert.equal(r.fails.length, 1);
  assert.match(r.fails[0], /^version kernel=156 ua=156 uaCH=156 created=156 allowed=155$/);
  assert.equal(verifyProfile(winArgs({ ...on156, allowedVersions: ['155', '156'] })).ok, true, 'allowed once the settings give it a weight');
  assert.deepEqual(newProfileVersions({ versions: [{ version: '155', weight: 1 }, { version: '156', weight: 0 }, { version: '157', weight: 2 }] }), ['155', '157']);
  assert.deepEqual(newProfileVersions(undefined), []);
});

test('languages gate names the stray language', () => {
  const r = verifyProfile(winArgs({ probe: { ...goodWin().probe, languages: 'vi-VN,vi,fr-FR,fr,en-US,en' } }));
  assert.deepEqual(r.fails, ['languages="vi-VN,vi,fr-FR,fr,en-US,en"!=vi-VN,vi,en-US,en stray: fr-FR,fr']);
});

test('the gate has no light mode: without probe or gate data it fails', () => {
  for (const over of [{ probe: null }, { gate: undefined }, { probe: 'ERR' }]) {
    assert.deepEqual(verifyProfile(winArgs(over)).fails, ['noMeasurement(the probe returned no data)']);
  }
});

test('uaData unreadable (page without a secure context) fails every check that needs it', () => {
  const r = verifyProfile(winArgs({ probe: { ...goodWin().probe, uaData: 'ERR: x' } }));
  assert.ok(['version', 'arch', 'bitness', 'os=', 'Windows platformVersion'].every((p) => r.fails.some((f) => f.startsWith(p))), r.fails.join(' | '));
});

test('windows gate: presets with no measured WebGPU architecture are gated on the vendor only', () => {
  const g = goodWin();
  const noArch = { ...winPreset, gpu_arch: undefined };
  assert.equal(verifyProfile(winArgs({ preset: noArch, gate: { ...g.gate, webgpuArch: 'anything' } })).ok, true);
  assert.equal(verifyProfile(winArgs({ preset: noArch, gate: { ...g.gate, webgpuVendor: 'amd' } })).ok, false);
});

test('screenSwitches reads only the two switches, quoted or not', () => {
  assert.deepEqual(screenSwitches('"C:\\x\\SunBrowser.exe" --a --force-device-scale-factor=1 "--window-size=1152,648" --z'), { scaleFactor: '1', windowSize: '1152,648' });
  assert.deepEqual(screenSwitches('x.exe --no-window-size=1,2'), { scaleFactor: null, windowSize: null });
  assert.deepEqual(screenSwitches(null), { scaleFactor: null, windowSize: null });
});

test('verify page is served from this computer', async () => {
  const server = await startProbeServer();
  try {
    assert.match(server.url, /^http:\/\/localhost:\d+\/$/);
    assert.equal((await fetch(server.url)).status, 200);
    assert.equal(server.hits(), 1);
  } finally { await server.close(); }
  // No script may hand an outside address to a fingerprint or gate probe, directly or through a constant.
  const dir = path.join(import.meta.dirname, '..', '..', '..', 'scripts', 'browser');
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.mjs'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/(?:FINGERPRINT_PROBE|GATE_PROBE|\bPROBE), \{ url: ([^ }]+)/g)) {
      const value = /^[A-Z_]+$/.test(m[1]) ? new RegExp(`const ${m[1]} = ([^;]+);`).exec(src)?.[1] : m[1];
      assert.match(String(value), /^(probeServer|server)\.url$/, `${f}: ${m[0]}`);
    }
  }
});

test('windows gate: Windows 10 platformVersion passes, duplicate seeds fail, noise off needs no seeds', () => {
  const g = goodWin();
  assert.equal(verifyProfile(winArgs({ probe: { ...g.probe, uaData: uaData({ platformVersion: '10.0.0' }) } })).ok, true);
  const seen = addSeen(newSeen(), identityOf({ os: 'windows', seeds: g.seeds }));
  assert.equal(verifyProfile(winArgs({ seen: newSeen() })).ok, true);
  const empty = newSeen();
  verifyProfile(winArgs({ seen: empty }));
  assert.equal(empty.canvas.size + empty.audio.size, 0, 'the gate never reserves a value itself');
  assert.deepEqual(verifyProfile(winArgs({ seen })).fails, ['duplicateCanvasSeed(11)', 'duplicateAudioSeed(13)']);
  assert.equal(verifyProfile(winArgs({ noise: false, seeds: { canvas_id: null, webgl_image_id: null, audio_id: null } })).ok, true);
});

const m4max = MAC_PRESETS.find((p) => p.chip === 'Apple M4 Max');
const MAC_ARGS = ['--screen-info={3024x1964 devicePixelRatio=2 colorDepth=30 workAreaTop=76 isInternal=1}', '--window-size=1280,900'];
const macUa = (over = {}) => uaData({ platform: 'macOS', platformVersion: '15.6.1', architecture: 'arm', ...chList('155.0.8059.40'), ...over });
const goodMac = () => ({
  probe: {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
    uaData: macUa(),
    hardwareConcurrency: 16, deviceMemory: 32, languages: 'en-US,en', canvas: 'hash-1',
    webgl: JSON.stringify({ vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Max, Unspecified Version)' }),
  },
  gate: {
    navigatorPlatform: 'MacIntel', uaOsToken: 'Macintosh; Intel Mac OS X 10_15_7', webgpuAdapter: true, webgpuVendor: 'apple', webgpuArch: 'metal-3',
    webgpuSubgroupMin: 32, webgpuSubgroupMax: 32, webglMaxVertexUniformVectors: 1024, uaFullVersion: '155.0.8059.40',
    screenW: 1512, screenH: 982, availW: 1512, availH: 944, availTop: 38, dpr: 2, colorDepth: 30, colorGamutP3: true, outerW: 1280, outerH: 900, cssScreenMatch: true, cssDprMatch: true,
    canvasDiff1b: 0, canvasSameUrl: true, canvasDecodedDiff: 21, audioDeterministic: true, audioA1: '124.04', audioA2: '124.04',
    voicesCount: 199, voicesLocal: 180, fontsWindowsOnly: '', fontsMacOnly: 'Menlo,Monaco', timezone: 'America/New_York', tzOffsets: '300/240',
  },
  kernel: '155.0.8059.40',
  seeds: { canvas_id: 11, webgl_image_id: 12, audio_id: 13, client_rects_id: 14 },
  switches: { scaleFactor: null, windowSize: '1280,900', screenInfo: MAC_ARGS[0].slice('--screen-info='.length) },
});
const macArgs = (over = {}) => ({ os: 'mac', preset: m4max, chromeVersion: '155', allowedVersions: ['155'], languages: ['en-US', 'en'], country: 'us', launchArgs: MAC_ARGS, screenResolution: 'none', hostChip: 'Apple M4 Max', ...goodMac(), ...over });

test('mac gate: a coherent Apple Silicon Mac passes hidden; x86, old macOS, wrong chip, canvas wobble, 67 voices fail', () => {
  assert.deepEqual(verifyProfile(macArgs()).fails, []);
  const g = goodMac();
  const cases = {
    'x86 roll': { probe: { ...g.probe, uaData: macUa({ architecture: 'x86' }) } },
    'macOS older than the chip': { probe: { ...g.probe, uaData: macUa({ platformVersion: '14.6.0' }) } },
    'wrong chip': { probe: { ...g.probe, webgl: JSON.stringify({ vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)' }) } },
    'wrong webgl vendor': { probe: { ...g.probe, webgl: JSON.stringify({ vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Max, Unspecified Version)' }) } },
    'voices unreadable': { gate: { ...g.gate, voicesCount: null } },
    'canvas diff1b': { gate: { ...g.gate, canvasDiff1b: 13 } },
    'canvas sameUrl': { gate: { ...g.gate, canvasSameUrl: false } },
    'fake 67 voices': { gate: { ...g.gate, voicesCount: 67, voicesLocal: 5 } },
    'webgpu not apple': { gate: { ...g.gate, webgpuVendor: 'intel' } },
    'windows fonts': { gate: { ...g.gate, fontsWindowsOnly: 'Segoe UI' } },
    'windows identity': { gate: { ...g.gate, navigatorPlatform: 'Win32' } },
  };
  for (const [name, over] of Object.entries(cases)) {
    const r = verifyProfile(macArgs(over));
    assert.equal(r.fails.length, 1, `${name}: ${r.fails.join(' | ')}`);
  }
});

test('mac gate: M4 Max chip name does not match plain M4; noise off requires decodedDiff 0; visible window needs a menu bar', () => {
  const g = goodMac();
  const m4 = MAC_PRESETS.find((p) => p.chip === 'Apple M4');
  const r = verifyProfile(macArgs({ preset: m4 }));
  assert.ok(r.fails.some((f) => f.startsWith('renderer=')));
  assert.equal(verifyProfile(macArgs({ noise: false })).ok, false);
  assert.equal(verifyProfile(macArgs({ noise: false, gate: { ...g.gate, canvasDecodedDiff: 0 } })).ok, true);
  const shown = { ...g.gate, screenW: 1728, screenH: 1117, availW: 1728, availH: 1010, availTop: 0 };
  // as in the reference: the window is compared with the screen, not with the area above the Dock
  assert.equal(verifyProfile(macArgs({ headless: false, hostDisplays: [{ width: 1728, height: 1117, dpr: 2 }], gate: { ...shown, availTop: 33, outerH: 1060 } })).ok, true);
  assert.equal(verifyProfile(macArgs({ headless: false, hostDisplays: [{ width: 1728, height: 1117, dpr: 2 }], gate: shown })).ok, false); // no menu bar
  assert.equal(verifyProfile(macArgs({ headless: false, hostDisplays: [{ width: 1728, height: 1117, dpr: 2 }], gate: { ...shown, availTop: 33 } })).ok, true);
  assert.equal(verifyProfile(macArgs({ headless: false, hostDisplays: [{ width: 1728, height: 1117, dpr: 2 }], gate: { ...shown, availTop: 33, outerW: 3000 } })).ok, false); // window wider than the screen
  assert.equal(verifyProfile(macArgs({ gate: { ...g.gate, voicesLocal: 0 } })).ok, true); // reference rule: only the 67 count
});

test('mac dedup is by rendered canvas hash and audio value, and by the seeds', () => {
  const g = goodMac();
  const id = identityOf({ os: 'mac', ...g });
  assert.deepEqual(id, { canvas: 'hash-1', audio: '124.04', canvasSeed: 11, audioSeed: 13 });
  const seen = addSeen(newSeen(), id);
  assert.deepEqual(verifyProfile(macArgs({ seen })).fails, ['duplicateCanvasHash(hash-1)', 'duplicateCanvasSeed(11)', 'duplicateAudioHash(124.04)', 'duplicateAudioSeed(13)']);
  assert.deepEqual(identityOf({ os: 'windows', seeds: { canvas_id: 1, audio_id: 2 } }), { canvas: 1, audio: 2 });
});

test('windows gate: pinned size, hidden and shown; the measured broken window fails; a none profile follows the host', () => {
  const g = goodWin();
  for (const headless of [true, false]) assert.equal(verifyProfile(winArgs({ headless })).ok, true);
  // the visible-window result measured on this host without launch args: pin 1920x1080 -> 1536x864, CSS
  // mismatch, window larger than the available area, dpr 1.25
  const visible = { ...g.gate, screenW: 1536, screenH: 864, availW: 1536, availH: 832, dpr: 1.25, outerW: 1906, outerH: 1073, cssScreenMatch: false };
  assert.equal(verifyProfile(winArgs({ gate: visible, headless: false })).ok, false);
  const host = { width: 2304, height: 1440, dpr: 1.25 };
  const none = { screenResolution: 'none', launchArgs: null, switches: { scaleFactor: null, windowSize: '1280,900' }, hostScreen: host };
  const asHost = { ...g.gate, screenW: 2304, screenH: 1440, availW: 2304, availH: 1392, dpr: 1.25, outerW: 1263, outerH: 892 };
  assert.equal(verifyProfile(winArgs({ ...none, gate: asHost })).ok, true);
  assert.match(verifyProfile(winArgs({ ...none, hostScreen: null, gate: asHost })).fails.join(), /cannot be checked/, 'no pin and no host screen: 800x600 must not slip through');
  assert.equal(verifyProfile(winArgs({ ...none, gate: { ...asHost, dpr: 1 } })).ok, false);
  assert.equal(verifyProfile(winArgs({ ...none, gate: { ...asHost, screenW: 800, screenH: 600, availW: 800, availH: 600, outerW: 762, outerH: 571, dpr: 1 } })).ok, false);
});

test('host screen: scale detection and the --screen-info argument', () => {
  const s = describeScreen({ logicalW: 2304, logicalH: 1440, workH: 1392, physW: 2880, physH: 1800 });
  assert.deepEqual(s, { width: 2304, height: 1440, availHeight: 1392, dpr: 1.25, physicalWidth: 2880, physicalHeight: 1800, taskbarPhysical: 60 });
  assert.equal(screenInfoArg(s), '--screen-info={2880x1800 devicePixelRatio=1.25 workAreaBottom=60}');
  assert.equal(describeScreen({ logicalW: 1920, logicalH: 1080, workH: 1040, physW: 1920, physH: 1080 }).dpr, 1);
  assert.throws(() => describeScreen({ logicalW: 1920, logicalH: 1080, workH: 1040, physW: 2560, physH: 1440 }), /not a known Windows scale/);
  assert.throws(() => describeScreen({ logicalW: NaN, logicalH: 1080, workH: 1040, physW: 1920, physH: 1080 }), /unreadable/);
});

test('hidden window size always fits the host screen', () => {
  assert.equal(hiddenWindowSize(0), '1200,880');
  assert.equal(hiddenWindowSize(5, { width: 2304, height: 1440, availHeight: 1392 }), '1400,940');
  for (let i = 0; i < 8; i++) {
    const [w, h] = hiddenWindowSize(i, { width: 1366, height: 768, availHeight: 728 }).split(',').map(Number);
    assert.ok(w <= 1366 && h <= 728, `${w}x${h}`);
  }
});

test('helpers', () => {
  assert.ok(versionNumber('15.1.0') > versionNumber('14.6.1'));
  assert.deepEqual(parseResolution('1920_1080'), [1920, 1080]);
  assert.equal(parseResolution('none'), null);
});

// ---- template -----------------------------------------------------------------------------------
function zipDeflate(files) { // minimal ZIP writer, enough for the reader under test
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = zlib.deflateRawSync(Buffer.from(text, 'utf8'));
    const n = Buffer.from(name, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(data.length, 18); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(data.length, 20); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, n, data);
    central.push(ch, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('template: csv with quotes, tsv, helper rows, tabs, proxies', () => {
  const rows = parseDelimitedText('﻿name,tab,proxytype,proxy,cookie\r\n"a@x.com","https://a.com;https://b.com",socks5,"1.2.3.4:1080:u:p:w","[{""k"":1}]"\nnoproxy,,,,\n');
  const { records, skippedHelperRows } = recordsFromRows(rows);
  assert.equal(records.length, 1);
  assert.equal(skippedHelperRows, 1);
  assert.deepEqual(records[0].tabs, ['https://a.com', 'https://b.com']);
  assert.equal(records[0].cookie, '[{"k":1}]');
  assert.deepEqual(buildProxyPayload(records[0]).user_proxy_config, { proxy_soft: 'other', proxy_type: 'socks5', proxy_host: '1.2.3.4', proxy_port: '1080', proxy_user: 'u', proxy_password: 'p:w' });
  assert.deepEqual(parseProxyString('u:p@h:8080'), { host: 'h', port: '8080', user: 'u', password: 'p' });
  assert.deepEqual(parseTabs('ftp://x, https://ok.com'), ['https://ok.com']);
  assert.deepEqual(parseDelimitedText('name\tproxyid\nx\t7\n', '\t'), [['name', 'proxyid'], ['x', '7']]);
});

test('template: a row without a proxy is refused (never the real IP)', () => {
  assert.throws(() => buildProxyPayload({ rowNumber: 2, name: 'n', proxytype: 'noproxy' }), (e) => e.code === 'NO_PROXY');
  assert.throws(() => buildProxyPayload({ rowNumber: 2, name: 'n', proxytype: '' }), (e) => e.code === 'NO_PROXY');
  assert.throws(() => buildProxyPayload({ rowNumber: 2, name: 'n', proxytype: 'http', proxy: 'bad' }), (e) => e.code === 'BAD_PROXY');
  assert.deepEqual(buildProxyPayload({ proxyid: '9' }), { proxyid: '9' });
});

test('template: xlsx with shared strings, inline strings, empty and self-closing cells', () => {
  const xlsx = zipDeflate({
    'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>name</t></si><si><t>proxyid</t></si><si><t>tab</t></si><si><r><t>a&amp;b</t></r><r><t>@x.com</t></r></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2"><v>12</v></c><c r="C2" t="inlineStr"><is><t>https://a.com</t></is></c></row>' +
      '<row r="3"><c r="A3" t="inlineStr"><is><t>socks5</t></is></c><c r="B3"/></row>' +
      '</sheetData></worksheet>',
  });
  assert.deepEqual(parseXlsxBuffer(xlsx)[1], ['a&b@x.com', '12', 'https://a.com']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-'));
  const file = path.join(dir, 't.xlsx');
  fs.writeFileSync(file, xlsx);
  const { records, skippedHelperRows } = parseTemplateFile(file);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(skippedHelperRows, 1);
  assert.deepEqual(records.map((r) => [r.name, r.proxyid, r.tabs]), [['a&b@x.com', '12', ['https://a.com']]]);
});

// ---- batch planning -----------------------------------------------------------------------------
test('batch: plan per OS, resume split, data only after the gate, clean mode allowed and middle refused on Windows', () => {
  const recs = [1, 2, 3, 4].map((i) => ({ rowNumber: i + 1, name: `n${i}`, proxyid: '5', tabs: ['https://a.com'], cookie: 'c', password: 'p', username: 'u', fakey: 'f', platform: 'x.com', remark: 'r', countrycode: i === 1 ? 'vn' : 'us' }));
  for (const host of ['windows', 'mac']) {
    const prepared = planBatch(recs, host);
    assert.equal(prepared.length, 4);
    assert.ok(prepared.every((p) => p.preset.os === host));
    const body = emptyCreateBody(prepared[0], '3', {});
    assert.deepEqual(Object.keys(body).sort(), ['fingerprint_config', 'group_id', 'name', 'proxyid', 'remark']);
  }
  const prepared = planBatch(recs, 'windows');
  const { pending, skipped } = splitPending(prepared, new Set(['n2']));
  assert.deepEqual([pending.length, skipped.length], [3, 1]);
  // resume is by profile id: a reused name, a leftover twin or a half-done profile is INCOMPLETE
  const fin = finishedIds({ items: [
    { name: 'n2', status: 'ok', profile_id: 'p2' }, { name: 'n3', status: 'fill_failed', profile_id: 'p3' },
    { name: 'n4', status: 'ok_unverified', profile_id: 'p4' }, { name: 'n1', status: 'leftover', profile_id: 'p1x' },
  ] });
  assert.deepEqual([...fin].sort(), ['p2', 'p4']);
  const split = (profiles) => {
    const r = splitPending(prepared, idsByName(profiles), { finished: fin });
    return [r.pending, r.skipped, r.incomplete].map((l) => l.map((p) => p.record.name));
  };
  assert.deepEqual(split([{ name: 'n2', profile_id: 'p2' }, { name: 'n3', profile_id: 'p3' }, { name: 'n4', profile_id: 'p4' }]), [['n1'], ['n2', 'n4'], ['n3']]);
  // n2 finished as p2, but a second empty profile with the same name sits next to it -> not done
  assert.deepEqual(split([{ name: 'n2', profile_id: 'p2' }, { name: 'n2', profile_id: 'p2-twin' }])[2], ['n2']);
  // n2 was finished as p2, then retired; a new, never-finished profile reuses the name -> not done
  assert.deepEqual(split([{ name: 'n2', profile_id: 'p9' }])[2], ['n2']);
  // a measurement with no data never passes
  assert.equal(judge({ os: 'windows', measured: { probe: {}, gate: undefined }, preset: prepared[0].preset, created: { chrome_version: '155' } }).ok, false);
  assert.equal(judge({ os: 'windows', measured: undefined, preset: prepared[0].preset }).ok, false);
  // judge passes on what createProfile returned
  const good = goodWin();
  const createdAs = { chrome_version: '155', languages: LANGS, country: 'VN', screen_resolution: '1920_1080', launch_args: ARGS };
  const ok = judge({ os: 'windows', measured: good, created: createdAs, preset: winPreset, allowedVersions: ['155'], seen: newSeen(), headless: true, noise: true });
  assert.deepEqual([ok.fails, ok.identity], [[], { canvas: 11, audio: 13 }]);
  assert.match(judge({ os: 'windows', measured: good, created: { ...createdAs, country: 'US' }, preset: winPreset, allowedVersions: ['155'] }).fails.join(), /is not in US/, 'judge hands the country to the gate');
  assert.equal(judge({ os: 'windows', measured: good, created: { ...createdAs, languages: null }, preset: winPreset, allowedVersions: ['155'] }).ok, false);
  assert.equal(judge({ os: 'windows', measured: good, created: { ...createdAs, screen_resolution: '1366_768' }, preset: winPreset, allowedVersions: ['155'] }).ok, false);
  assert.equal(splitPending(prepared, new Set(['n2']), { allowDuplicateNames: true }).pending.length, 4);
  assert.deepEqual(Object.keys(fillFields(recs[0])).sort(), ['cookie', 'fakey', 'password', 'platform', 'tabs', 'username']);
  assert.deepEqual(fillFields({ tabs: [] }), {});
  assert.deepEqual(noiseOverrides('clean', 'windows'), { canvas: '0', webgl_image: '0', client_rects: '0' });
  assert.deepEqual(noiseOverrides('clean', 'mac'), { canvas: '0', webgl_image: '0', client_rects: '0' });
  assert.deepEqual(noiseOverrides('batch', 'windows'), { canvas: '1', webgl_image: '1', client_rects: '1' });
  assert.deepEqual(noiseOverrides('middle', 'mac'), { canvas: '1', webgl_image: '0', client_rects: '0' });
  assert.throws(() => noiseOverrides('middle', 'windows'), (e) => e.code === 'MIDDLE_REFUSED');
  assert.throws(() => planBatch([{ rowNumber: 2, name: 'x', proxytype: 'noproxy', tabs: [] }], 'windows'), (e) => e.code === 'NO_PROXY');
  assert.deepEqual(prepared.map((p) => p.languages.join()), ['vi-VN,vi,en-US,en', 'en-US,en', 'en-US,en', 'en-US,en']);
  assert.deepEqual(languagesForRow(recs[0], { country: 'us' }), LANGS, "the row's own country wins");
  assert.deepEqual(languagesForRow({ countrycode: '' }, { country: 'us' }), ['en-US', 'en']);
  assert.deepEqual(languagesForRow(recs[0], { languages: ['en-SG', 'en'] }), ['en-SG', 'en'], 'an explicit list wins');
  for (const r of [{ ...recs[3], countrycode: '' }, { ...recs[3], countrycode: 'sg' }]) {
    assert.throws(() => planBatch([recs[0], r], 'windows'), (e) => e.code === 'COUNTRY_UNKNOWN' && /row 5 \(n4\)/.test(e.message));
  }
  const seen = seenFromReport({ items: [{ status: 'ok', identity: { canvas: 1, audio: 2 } }, { status: 'failed', identity: { canvas: 9, audio: 9 } }] });
  assert.deepEqual([[...seen.canvas], [...seen.audio]], [[1], [2]]);
});

// ---- rule 1: direct delete only for profiles this run created empty ---------------------------------
class FakeAds extends AdsPower {
  constructor() {
    super({
      cliPath: 'unused', apiKey: 'k', testApiKey: 't', account: 'real',
      kernelBuild: (version) => `${version}.0.8059.40`, // a Mac profile pins its UA to the kernel's build
      kernelSettingsFile: path.join(os.tmpdir(), `ks-${process.pid}.json`),
      kernelLedgerFile: path.join(os.tmpdir(), `kl-${process.pid}.jsonl`),
      newProfileSettingsFile: path.join(os.tmpdir(), `np-${process.pid}-none.json`), // never the person's saved settings
    });
    this.profiles = [];
    this.log = [];
    this.n = 0;
  }

  async call(command, params, { account = this.account } = {}) {
    this.log.push([command, account, params]);
    if (command === 'get-opened-browser') {
      if (this.loggedIn && account !== this.loggedIn) throw new AdsCliError(command, 'API Key mismatch');
      return { list: [] };
    }
    if (command === 'create-browser') {
      const p = { profile_id: `id${++this.n}`, profile_no: String(this.n), name: params.name };
      this.profiles.push(p);
      return p;
    }
    if (command === 'get-browser-list') {
      const ids = params.profile_id;
      return { list: this.profiles.filter((p) => !ids || ids.includes(p.profile_id)) };
    }
    if (command === 'delete-browser') {
      this.profiles = this.profiles.filter((p) => !params.profile_id.includes(p.profile_id));
      return {};
    }
    if (command === 'update-browser') {
      if (this.failUpdate) throw new AdsCliError(command, 'boom');
      return {};
    }
    if (command === 'open-browser') { this.lastOpen = params; return { ws: { puppeteer: 'ws://x' } }; }
    if (command === 'get-browser-active') return { status: 'Inactive' };
    if (command === 'get-kernel-list') return { list: [{ kernel_type: 'Chrome', kernel: '155', is_downloaded: true }] };
    throw new Error(`unexpected command ${command}`);
  }
}
const freshCreate = (ads, name, extra = {}) =>
  ads.createProfile({ name, proxyid: '5', ...extra }, { fresh: true, os: 'windows', country: 'VN' });

/** Run fn with a FakeAds whose direct Local API update goes to a stub instead of the network. */
async function withFake(fn) {
  const ads = new FakeAds();
  fs.writeFileSync(ads.cfg.kernelSettingsFile, JSON.stringify({ versions: [{ version: '155', weight: 1 }, { version: '156', weight: 0 }], updated_at: new Date().toISOString() }));
  const realFetch = globalThis.fetch;
  ads.direct = [];
  globalThis.fetch = async (url, init) => {
    ads.direct.push({ url, key: init.headers.Authorization, body: JSON.parse(init.body) });
    return { status: 200, text: async () => JSON.stringify(ads.failDirect ? { code: -1, msg: 'boom' } : { code: 0, data: {} }) };
  };
  try {
    return await fn(ads);
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(ads.cfg.kernelSettingsFile, { force: true });
    fs.rmSync(ads.cfg.kernelLedgerFile, { force: true });
    fs.rmSync(`${ads.cfg.kernelLedgerFile}.lock`, { force: true, recursive: true });
  }
}

test('deleteFreshProfiles: only empty profiles created by this run, never after a write', async () => {
  await withFake(async (ads) => {
    await assert.rejects(() => freshCreate(ads, 'real-a', { cookie: '[]x' }), /must be created empty/);
    await assert.rejects(() => freshCreate(ads, 'real-a', { tabs: ['https://a.com'] }), /must be created empty/);
    await assert.rejects(() => freshCreate(ads, 'real-a', { password: 'p' }), /must be created empty/);
    assert.equal(ads.profiles.length, 0);

    const a = await freshCreate(ads, 'real-a');
    const b = await freshCreate(ads, 'real-b');
    const c = await ads.createProfile({ name: 'real-c', proxyid: '5' }, { os: 'windows', country: 'VN' }); // not fresh
    assert.equal(a.host_os, 'windows');
    assert.equal(ads.isFresh(a.profile_id), true);
    assert.equal(ads.isFresh(c.profile_id), false);

    await assert.rejects(() => ads.deleteFreshProfiles([a.profile_id, c.profile_id]), (e) => e.code === 'DELETE_REFUSED');
    await assert.rejects(() => ads.deleteFreshProfiles(['made-up']), (e) => e.code === 'DELETE_REFUSED');
    assert.equal(ads.profiles.length, 3, 'a refused batch deletes nothing');

    await ads.updateProfile(b.profile_id, { tabs: ['https://a.com'] }); // data written -> no longer fresh
    // an open ends freshness, except the gate's own open
    const d = await freshCreate(ads, 'real-d');
    await ads.openProfile(d.profile_id, GATE_OPEN);
    assert.equal(ads.isFresh(d.profile_id), true);
    assert.ok(!('gateOpen' in ads.lastOpen), 'gateOpen is not sent to the CLI');
    await ads.openProfile(d.profile_id, { headless: '0' });
    assert.equal(ads.isFresh(d.profile_id), false);
    await assert.rejects(() => ads.deleteFreshProfiles([d.profile_id]), (e) => e.code === 'DELETE_REFUSED');
    ads.profiles = ads.profiles.filter((p) => p.profile_id !== d.profile_id);
    await assert.rejects(() => ads.deleteFreshProfiles([b.profile_id]), (e) => e.code === 'DELETE_REFUSED');

    ads.profiles.find((p) => p.profile_id === a.profile_id).name = 'renamed-by-user';
    await assert.rejects(() => ads.deleteFreshProfiles([a.profile_id]), /renamed/);
    ads.profiles.find((p) => p.profile_id === a.profile_id).name = 'real-a';
    await ads.deleteFreshProfiles([a.profile_id]);
    assert.deepEqual(ads.profiles.map((p) => p.name), ['real-b', 'real-c']);
    await assert.rejects(() => ads.deleteFreshProfiles([a.profile_id]), (e) => e.code === 'DELETE_REFUSED'); // once only

    // the old rule still holds for everything else
    await assert.rejects(() => ads.deleteProfiles([c.profile_id]), (e) => e.code === 'DELETE_REFUSED');
  });
});

test('createProfile stores launch args and languages without ending freshness; a gate failure can be deleted', async () => {
  await withFake(async (ads) => {
    const p = await freshCreate(ads, 'real-a');
    const langs = languagesForNewProfile({ country: 'VN', variant: variantForName('real-a') });
    const stored = ads.log.find(([c]) => c === 'update-browser');
    assert.deepEqual(stored[2], { profile_id: p.profile_id, launch_args: p.launch_args });
    assert.match(p.screen_resolution, /^\d+_\d+$/);
    const sent = ads.log.find(([c]) => c === 'create-browser')[2].fingerprint_config;
    assert.deepEqual([sent.fonts, sent.automatic_timezone, sent.timezone, sent.location_switch, sent.location, sent.do_not_track], [['all'], '0', 'Asia/Ho_Chi_Minh', '1', 'ask', 'default'], 'the create request carries them');
    assert.equal(p.launch_args[0], '--force-device-scale-factor=1');
    assert.deepEqual(sent.webgl_config.webgpu, { webgpu_switch: '1' }, 'webgpu is sent, not left to the default');
    assert.equal(ads.log.find(([c]) => c === 'create-browser')[2].launch_args, undefined, 'create-browser does not take launch_args');
    assert.deepEqual(ads.direct.map((d) => d.body), [{ profile_id: p.profile_id, fingerprint_config: { language: langs, language_switch: '0', page_language_switch: '1' } }]);
    assert.deepEqual([p.languages, p.country], [langs, 'VN']);
    assert.equal(ads.isFresh(p.profile_id), true, 'the merge trap: the internal store must not end freshness');
    await ads.openProfile(p.profile_id, GATE_OPEN);
    await ads.deleteFreshProfiles([p.profile_id]);
    assert.equal(ads.profiles.length, 0);

    // every public write does end it
    for (const write of [
      (id) => ads.updateProfile(id, { launch_args: p.launch_args }),
      (id) => ads.writeLanguages(id, { language: ['en-US'] }),
      (id) => ads.writeNoiseSeeds(id, { canvas_id: 1 }),
      (id) => ads.writeClientHints(id, { platform: 'Windows', platform_version: '15.0.0', architecture: 'x86', model: '', mobile: '0' }),
    ]) {
      const q = await freshCreate(ads, 'real-q');
      await write(q.profile_id);
      assert.equal(ads.isFresh(q.profile_id), false);
      await assert.rejects(() => ads.deleteFreshProfiles([q.profile_id]), (e) => e.code === 'DELETE_REFUSED');
    }
  });
});

test('createProfile options.kernel: only a weight above 0, counted like a draw, never with a named version', async () => {
  await withFake(async (ads) => {
    const p = await ads.createProfile({ name: 'real-k', proxyid: '5' }, { os: 'windows', country: 'VN', kernel: '155' });
    assert.deepEqual([p.chrome_version, p.kernel_pick], ['155', 'quota']);
    assert.match(fs.readFileSync(ads.cfg.kernelLedgerFile, 'utf8'), /"155"/);
    for (const kernel of ['156', '157', 'latest']) {
      for (const name of ['real-k', 'TEST-k']) {
        await assert.rejects(() => ads.createProfile({ name, proxyid: '5' }, { os: 'windows', country: 'VN', kernel }), (e) => e.code === 'NOT_IN_LIST' && /rule 7/.test(e.message));
      }
    }
    await assert.rejects(() => ads.createProfile({ name: 'real-k', proxyid: '5', fingerprint_config: { browser_kernel_config: { version: '155' } } }, { kernel: '155' }), /NEW profiles only/);
    assert.equal(ads.profiles.length, 1, 'a refusal creates nothing');
  });
});

test('createProfile: a failed store is an error that names the profile, and that profile can still be deleted', async () => {
  for (const flag of ['failUpdate', 'failDirect']) {
    await withFake(async (ads) => {
      ads[flag] = true;
      const err = await freshCreate(ads, 'real-a').then(() => null, (e) => e);
      assert.match(err.message, /boom.*profile id1 was created and still exists/);
      assert.equal(err.profile.profile_id, 'id1');
      await ads.deleteFreshProfiles(['id1']);
      assert.equal(ads.profiles.length, 0);
    });
  }
});

test('createProfile: a failure after the profile exists (ledger) names it, and a fresh one can still be deleted', async () => {
  await withFake(async (ads) => {
    try {
      const real = ads.cfg.kernelLedgerFile;
      const call = ads.call.bind(ads);
      ads.call = async (command, ...rest) => {
        const res = await call(command, ...rest);
        if (command === 'create-browser') fs.mkdirSync(real);
        return res;
      };
      const err = await freshCreate(ads, 'real-a').then(() => null, (e) => e);
      assert.equal(err?.profile?.profile_id, 'id1', String(err));
      assert.match(err.message, /profile id1 was created and still exists/);
      await ads.deleteFreshProfiles(['id1']);
      assert.equal(ads.profiles.length, 0);
    } finally {
      fs.rmSync(ads.cfg.kernelLedgerFile, { recursive: true, force: true });
    }
  });
});

test('dedup fails when the identity could not be read', () => {
  assert.ok(verifyProfile(macArgs({ seen: newSeen(), probe: { ...goodMac().probe, canvas: null } })).fails.includes('noCanvasHash'));
  assert.ok(verifyProfile(winArgs({ seen: newSeen(), seeds: null })).fails.includes('noAudioSeed'));
});

test('createProfile: a new profile with an unknown country is refused before anything is created', async () => {
  await withFake(async (ads) => {
    for (const opts of [{}, { country: 'SG' }]) {
      await assert.rejects(() => ads.createProfile({ name: 'x', proxyid: '5' }, { os: 'windows', ...opts }), (e) => e.code === 'COUNTRY_UNKNOWN');
    }
    assert.deepEqual(ads.log, [], 'no API call at all');
    const p = await ads.createProfile({ name: 'x', proxyid: '5' }, { os: 'windows', languages: ['en-SG', 'en'] });
    assert.deepEqual(p.languages, ['en-SG', 'en']);
  });
});

test('createProfile: the recreate path (version named) is untouched', async () => {
  await withFake(async (ads) => {
    const p = await ads.createProfile({ name: 'x', proxyid: '5', fingerprint_config: { random_ua: { ua_version: ['155'] } } });
    assert.equal(p.kernel_pick, 'named');
    for (const k of ['hardware_preset', 'host_os', 'screen_resolution', 'launch_args', 'languages', 'country', 'fingerprint_config']) assert.equal(p[k], null, k);
    assert.deepEqual(ads.log.find(([c]) => c === 'create-browser')[2].fingerprint_config,
      { random_ua: { ua_version: ['155'] }, browser_kernel_config: { type: 'chrome', version: 'ua_auto' }, audio: '1' });
    assert.ok(!ads.log.some(([c]) => c === 'update-browser'));
    assert.deepEqual(ads.direct, []);
    await assert.rejects(() => ads.createProfile({ name: 'x', proxyid: '5', fingerprint_config: { random_ua: { ua_version: ['155'] } } }, { fresh: true }), /NEW profiles only/);
  });
});

test('createProfile: caller screen none -> no launch args; caller size -> its own launch args; mac -> screen-info', async () => {
  await withFake(async (ads) => {
    const make = (fp, opts = { os: 'windows' }) => ads.createProfile({ name: 'x', proxyid: '5', fingerprint_config: fp }, { country: 'VN', ...opts });
    assert.equal((await make({ screen_resolution: 'none' })).launch_args, null);
    const sized = await make({ screen_resolution: '1366_768' });
    assert.equal(sized.screen_resolution, '1366_768');
    const [w, h] = sized.launch_args[1].split('=')[1].split(',').map(Number);
    assert.ok(w < 1366 && h < 728);
    const mac = await make({}, { os: 'mac' });
    assert.deepEqual([mac.host_os, mac.screen_resolution], ['mac', 'none']);
    assert.match(mac.launch_args[0], /^--screen-info=\{\d+x\d+ devicePixelRatio=[12] /); // a MacBook or a Mac Studio monitor
  });
});

test('TEST profiles are created, written and deleted on the test account, real ones on the real account', async () => {
  await withFake(async (ads) => {
    const t = await freshCreate(ads, 'TEST-x');
    assert.ok(ads.log.every(([, account]) => account === 'test'), JSON.stringify(ads.log.map((l) => l.slice(0, 2))));
    assert.equal(ads.direct[0].key, 'Bearer t');
    ads.log = [];
    await ads.deleteFreshProfiles([t.profile_id]);
    assert.deepEqual(ads.log.map(([c, a]) => `${c} ${a}`), ['get-opened-browser test', 'get-browser-list test', 'get-browser-active test', 'delete-browser test']);
    const r = await freshCreate(ads, 'real-x');
    assert.equal(ads.direct[1].key, 'Bearer k');
    ads.loggedIn = 'test'; // the other account is logged in now: nothing may be deleted
    await assert.rejects(() => ads.deleteFreshProfiles([r.profile_id]), /mismatch/);
    assert.equal(ads.profiles.length, 1);
  });
});

test('FINGERPRINT_PROBE has exactly the keys bundles are compared on (compareFingerprints compares every key)', () => {
  const keys = [...FINGERPRINT_PROBE.matchAll(/^ {2}out\.(\w+) =/gm)].map((m) => m[1]);
  assert.deepEqual(keys, ['url', 'userAgent', 'uaData', 'platform', 'languages', 'secureContext', 'hardwareConcurrency', 'deviceMemory', 'maxTouchPoints',
    'doNotTrack', 'webdriver', 'screen', 'window', 'plugins', 'timezone', 'tzOffsetMin', 'canvas', 'webgl', 'webglImage', 'audio', 'fonts', 'clientRects', 'mediaDevices', 'voices']);
});

test('createProfile refuses a preset of the other OS', async () => {
  const ads = new FakeAds();
  await assert.rejects(
    () => ads.createProfile({ name: 'x', proxyid: '5' }, { os: 'windows', country: 'VN', preset: MAC_PRESETS[2] }),
    /is a mac machine but this host is windows/,
  );
});

// ---- timezone ------------------------------------------------------------------------------------
test('timezones: country zones and offsets, whatever spelling', () => {
  for (const [zone, country, want] of [['Asia/Saigon', 'VN', true], ['Asia/Ho_Chi_Minh', 'vn', true], ['Asia/Jakarta', 'VN', false], ['Asia/Makassar', 'ID', true],
    ['America/Los_Angeles', 'US', true], ['America/Toronto', 'US', false], [null, 'VN', false], ['nonsense', 'VN', false], ['Asia/Saigon', null, null], ['Asia/Saigon', 'XX', null]]) {
    assert.equal(zoneIsInCountry(zone, country), want, `${zone} in ${country}`);
  }
  assert.deepEqual(['Asia/Saigon', 'America/New_York', 'Asia/Kolkata', 'Australia/Sydney', 'UTC', 'nonsense', undefined].map(offsetsOfZone),
    ['-420/-420', '300/240', '-330/-330', '-660/-600', '0/0', null, null]);
  for (const c of Object.keys(COUNTRY_LANGUAGE_LISTS)) assert.equal(zoneIsInCountry('nonsense', c), false, `${c}: zones known`);
});

test('timezone gate: no country -> the country part is reported, the offset part still fails', () => {
  const g = goodWin();
  const r = verifyProfile(winArgs({ country: null }));
  const tz = r.checks.find((c) => c.id === 'timezone');
  assert.deepEqual([r.fails, tz.ok, tz.enforced], [[], false, false]);
  assert.match(tz.detail, /cannot be checked/);
  assert.equal(verifyProfile(winArgs({ country: null, gate: { ...g.gate, tzOffsets: '0/0' } })).fails.length, 1);
  assert.match(verifyProfile(winArgs({ gate: { ...g.gate, timezone: 'America/New_York', tzOffsets: '300/240' } })).fails[0], /America\/New_York" is not in VN/);
  assert.ok(!verifyProfile(winArgs({ country: null, gate: { ...g.gate, timezone: null } })).ok);
});

// ---- language variants ----------------------------------------------------------------------------
test('language variants: VN has the three lists, every list of every country is clean and distinct', () => {
  assert.deepEqual(COUNTRY_LANGUAGE_LISTS.VN, [['vi-VN', 'vi', 'en-US', 'en'], ['vi-VN', 'vi'], ['en-US', 'en', 'vi-VN', 'vi']]);
  for (const [code, lists] of Object.entries(COUNTRY_LANGUAGE_LISTS)) {
    assert.ok(lists.length >= 1 && new Set(lists.map(String)).size === lists.length, code);
    // English and at most one other language of the country (the usual list is real Chrome's default, which may lack it)
    const own = new Set(lists.flat().map((t) => t.split('-')[0]).filter((t) => t !== 'en'));
    assert.ok(own.size <= 1, `${code}: ${[...own]}`);
    for (const l of lists) {
      if (!['FR', 'CA'].includes(code)) assert.ok(!l.some((t) => /^fr\b/i.test(t)), `${code}: ${l}`);
      assert.deepEqual(languagesForNewProfile({ country: code, variant: lists.indexOf(l) }), l);
    }
  }
  for (const variant of [-1, 0.5, '1', null]) assert.throws(() => languagesForNewProfile({ country: 'VN', variant }), /whole number/);
});

test('language variants: rotate per country, survive --offset / --limit and a resume, explicit list wins', () => {
  // vn and us alternate: numbering by plain row would give every vn row an even number
  const recs = Array.from({ length: 12 }, (_, i) => ({ rowNumber: i + 2, name: `r${i}`, proxyid: '5', tabs: [], countrycode: i % 2 ? 'us' : 'VN' }));
  const langs = (rows, opts) => planBatch(rows, 'windows', opts).map((p) => p.languages.join());
  const whole = numberLanguageVariants(recs);
  const vn = COUNTRY_LANGUAGE_LISTS.VN.map(String);
  assert.deepEqual(langs(whole).filter((_, i) => i % 2 === 0), [...vn, ...vn]);
  assert.deepEqual(langs(whole.slice(5, 9)), langs(whole).slice(5, 9), 'a part of the template keeps the lists of the whole');
  assert.deepEqual(langs(numberLanguageVariants(recs)), langs(whole), 'a second run draws nothing new');
  assert.ok(langs(whole, { languages: ['en-SG', 'en'] }).every((l) => l === 'en-SG,en'));
  const noCode = numberLanguageVariants(recs.map((r) => ({ ...r, countrycode: '' })), 'vn');
  assert.deepEqual(langs(noCode, { country: 'vn' }), [...vn, ...vn, ...vn, ...vn], 'rows without a code use --country');
  assert.deepEqual(planBatch(whole, 'windows').map((p) => p.country).slice(0, 2), ['VN', 'us']);
  assert.equal(recs[0].langVariant, undefined, 'the records are not changed');
});

test('language variants: createProfile picks by number, else by name (a retry gets the same), explicit list wins', async () => {
  await withFake(async (ads) => {
    const make = async (name, opts) => (await ads.createProfile({ name, proxyid: '5' }, { os: 'windows', country: 'VN', ...opts })).languages;
    for (const [i, l] of COUNTRY_LANGUAGE_LISTS.VN.entries()) assert.deepEqual(await make('a', { languageVariant: i }), l);
    assert.deepEqual(await make('same@x.com'), await make('same@x.com'));
    assert.deepEqual(await make('a', { languages: ['vi-VN'], languageVariant: 2 }), ['vi-VN']);
  });
  const n = 300;
  const counts = [0, 0, 0];
  for (let i = 0; i < n; i++) counts[variantForName(`user${i}@x.com`) % 3]++;
  for (const c of counts) assert.ok(c > n / 3 - 30 && c < n / 3 + 30, counts.join());
});

test('language variants: the gate accepts the list written for THAT profile and no other variant', () => {
  const g = goodWin();
  for (const written of COUNTRY_LANGUAGE_LISTS.VN) {
    for (const shown of COUNTRY_LANGUAGE_LISTS.VN) {
      const r = verifyProfile(winArgs({ languages: written, probe: { ...g.probe, languages: shown.join(',') } }));
      assert.equal(r.ok, written === shown, `written ${written}, shown ${shown}`);
    }
  }
});

test('timezone gate: a country that has no known zones fails (a typo must not switch the check off)', () => {
  for (const country of ['Vietnam', 'XK', 'V']) assert.match(verifyProfile(winArgs({ country })).fails.join(), /cannot be checked/, country);
});

test('GATE_PROBE: tzOffsets is what the gate computes for the zone', () => {
  assert.match(GATE_PROBE, /^ {2}out\.timezone = Intl\.DateTimeFormat\(\)\.resolvedOptions\(\)\.timeZone;$/m);
  const line = /^ {2}out\.tzOffsets = (.+);$/m.exec(GATE_PROBE)[1];
  const before = process.env.TZ;
  try {
    for (const zone of ['America/New_York', 'Asia/Saigon', 'Australia/Sydney']) {
      process.env.TZ = zone;
      assert.equal(new Function(`return ${line}`)(), offsetsOfZone(zone), zone);
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test('batch driver: rows are numbered per country before the cut, and the country reaches createProfile', () => {
  const all = Array.from({ length: 6 }, (_, i) => ({ rowNumber: i + 2, name: `r${i}`, proxyid: '5', tabs: [], countrycode: i === 0 ? 'us' : '' }));
  assert.deepEqual(selectRows(all, { country: 'vn' }).map((r) => r.langVariant), [0, 0, 1, 2, 3, 4]);
  assert.deepEqual(selectRows(all, { country: 'vn', offset: 2, limit: 2 }).map((r) => [r.name, r.langVariant]), [['r2', 1], ['r3', 2]]);
  const tasks = planBatch(selectRows(all, { country: 'vn' }), 'windows', { country: 'vn' });
  assert.deepEqual(tasks.slice(0, 2).map((t) => createOptions(t, 'windows').country), ['us', 'vn']);
  const o = createOptions(tasks[2], 'windows', { fresh: true });
  assert.deepEqual(o, { preset: tasks[2].preset, os: 'windows', languages: ['vi-VN', 'vi'], country: 'vn', fresh: true });
  // the driver must use both, or the tests above prove nothing about it
  const driver = fs.readFileSync(new URL('../../../scripts/browser/adspower-batch-create.mjs', import.meta.url), 'utf8');
  for (const wiring of ['const records = selectRows(all, args);', 'planBatch(records, os, { country: args.country, languages: args.languages })',
    'createOptions(task, os, { fresh: true, kernel })', 'judge({ os, measured: m.measured, created: m, ']) assert.ok(driver.includes(wiring), wiring);
  // a row that names the --country itself counts together with the rows that leave it blank
  assert.deepEqual(selectRows([{ countrycode: 'vn' }, { countrycode: '' }, { countrycode: 'VN' }], { country: 'vn' }).map((r) => r.langVariant), [0, 1, 2]);
  for (const countrycode of ['vnm', 'xk']) {
    assert.throws(() => planBatch([{ ...all[0], countrycode }], 'windows', { languages: ['vi-VN', 'vi'] }), (e) => e.code === 'COUNTRY_UNKNOWN', 'refused before anything is created');
  }
  assert.equal(planBatch([{ ...all[0], countrycode: '' }], 'windows', { languages: ['vi-VN', 'vi'] })[0].country, null);
  assert.equal(driver.match(/ads\.createProfile\(/g).length, driver.match(/createOptions\(task, os/g).length);
});

test('language lists: only the languages of the country (and English), and how many lists', () => {
  const own = { VN: 'vi', US: '', GB: '', CA: 'fr', AU: '', FR: 'fr', DE: 'de', ES: 'es', IT: 'it', NL: 'nl', JP: 'ja', KR: 'ko', TH: 'th', ID: 'id', PH: 'fil', BR: 'pt', RU: 'ru', IN: 'hi' };
  assert.deepEqual(Object.keys(COUNTRY_LANGUAGE_LISTS).sort(), Object.keys(own).sort());
  // en-GB: what real Chrome reports first on a Mac set to Australian or Indian English
  const british = ['AU', 'IN'];
  for (const [code, lists] of Object.entries(COUNTRY_LANGUAGE_LISTS)) {
    assert.equal(lists.length, { US: 1, GB: 2, AU: 2 }[code] ?? 3, code);
    for (const tag of lists.flat()) {
      const [lang, region] = tag.split('-');
      assert.ok(lang === 'en' || lang === own[code], `${code}: ${tag}`);
      assert.ok(!region || region === code || tag === 'en-US' || (tag === 'en-GB' && british.includes(code)), `${code}: ${tag}`);
    }
  }
});

test('language variants: profiles without a name do not all share one list', async () => {
  await withFake(async (ads) => {
    const seen = new Set();
    for (let i = 0; i < 40; i++) seen.add(String((await ads.createProfile({ proxyid: '5' }, { os: 'windows', country: 'VN' })).languages));
    assert.equal(seen.size, 3);
  });
});

// ---- canvas read-back by kernel major (values measured 2026-12-07, out/score/round-29/) ---------------------------
const READS_155 = { canvasDiff1b: 0, canvasDiffMax1b: 0, canvasSameUrl: true, canvasSettledDiff: 0, canvasTwinDiff: 0, canvasTwinSameUrl: true, canvasFreshSameUrl: true };
const READS_158 = { ...READS_155, canvasDiff1b: 14, canvasDiffMax1b: 1, canvasSameUrl: false }; // installed Chrome 158 and kernel 158
const canvasCheck = (major, reads, over = {}) => {
  const g = goodMac();
  const kernel = `${major}.0.0.1`;
  return verifyProfile(macArgs({ kernel, gate: { ...g.gate, canvasDecodedDiff: 0, ...reads }, noise: false, ...over })).checks.find((c) => c.id === 'canvasStable');
};

test('canvas read-back: kernel 155 must read the same every time, as before; the 158 step fails there', () => {
  assert.equal(canvasCheck(155, READS_155).ok, true);
  assert.equal(canvasCheck(155, READS_158).ok, false);
  assert.equal(canvasCheck(155, { ...READS_155, canvasDiff1b: 14 }).ok, false);
  assert.equal(canvasCheck(155, { ...READS_155, canvasSameUrl: false }).ok, false);
  for (const major of [156, 157, 159]) assert.equal(canvasCheck(major, READS_158).ok, false, `${major}: not measured, no step accepted`);
});

test('canvas read-back: kernel 158 must show exactly the step Chrome 158 shows, and be stable otherwise', () => {
  assert.equal(canvasCheck(158, READS_158).ok, true);
  const wrong = {
    'no step at all': READS_155,
    'a larger step': { canvasDiff1b: 15 },
    'a smaller step': { canvasDiff1b: 13 },
    'a step of 2': { canvasDiffMax1b: 2 },
    'read canvas exports like a never-read one': { canvasSameUrl: true },
    'third read differs': { canvasSettledDiff: 1 },
    'twin canvas reads differ': { canvasTwinDiff: 1 },
    'twin canvas exports differ': { canvasTwinSameUrl: false },
    'never-read canvases differ': { canvasFreshSameUrl: false },
    'history not measured': { canvasSettledDiff: undefined },
  };
  for (const [name, over] of Object.entries(wrong)) assert.equal(canvasCheck(158, { ...READS_158, ...over }).ok, false, name);
  assert.match(canvasCheck(158, { ...READS_158, canvasDiff1b: 15 }).detail, /canvasInstability\(diff1b=15.*Chrome 158 steps 14\/1/);
});

test('canvas read-back: canvas noise is told apart on 155 and on 158 by the same decodedDiff rule', () => {
  for (const [major, reads, decodedDiff] of [[155, READS_155, 20], [158, READS_158, 15]]) { // noise-on profiles of round 29
    assert.equal(canvasCheck(major, reads, { gate: { ...goodMac().gate, ...reads, canvasDecodedDiff: decodedDiff } }).ok, false, `${major}: judged as canvas off`);
    assert.equal(canvasCheck(major, reads, { noise: true, gate: { ...goodMac().gate, ...reads, canvasDecodedDiff: decodedDiff } }).ok, true, `${major}: judged as canvas on`);
  }
});
