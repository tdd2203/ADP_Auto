import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { detectHostOs, assertHostOs } from './host-os.js';
import { WINDOWS_PRESETS, MAC_PRESETS, presetsForOs, generateHardwarePlan, CPU_VALUES } from './hardware-presets.js';
import { newProfileFingerprint } from './new-profile-defaults.js';
import { verifyProfile, identityOf, newSeen, addSeen, versionNumber, parseResolution } from './fingerprint-verify.js';
import { parseDelimitedText, parseXlsxBuffer, recordsFromRows, parseTemplateFile, buildProxyPayload, parseProxyString, parseTabs } from './template.js';
import { finishedIds, idsByName, judge, GATE_OPEN, planBatch, splitPending, fillFields, emptyCreateBody, noiseOverrides, seenFromReport, languagesForRow, hiddenWindowSize } from './batch-create.js';
import { AdsPower } from './index.js';
import { describeScreen, screenInfoArg } from './host-screen.js';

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
test('Mac presets: 14 machines, unique keys, every core count is one AdsPower accepts', () => {
  assert.equal(MAC_PRESETS.length, 14);
  assert.equal(new Set(MAC_PRESETS.map((p) => p.key)).size, 14);
  const drawable = presetsForOs('mac');
  assert.ok(drawable.length > 0);
  for (const p of drawable) {
    assert.ok(CPU_VALUES.includes(p.hardware_concurrency), `${p.key} cores ${p.hardware_concurrency}`);
    assert.equal(p.os, 'mac');
    assert.equal(p.device_memory, '8');
    assert.equal(p.gpu_vendor, 'apple');
    assert.ok(p.webgl_config.unmasked_renderer.includes(`Metal Renderer: ${p.chip},`));
    assert.equal(p.webgl_config.webgpu.webgpu_switch, '1');
  }
  assert.equal(drawable.length, 14);
  assert.ok(!CPU_VALUES.includes('14'));
  assert.deepEqual([...new Set(MAC_PRESETS.map((p) => p.hardware_concurrency))].sort(), ['10', '12', '16', '24', '8']);
  assert.equal(presetsForOs('windows'), WINDOWS_PRESETS);
  for (const p of WINDOWS_PRESETS) assert.ok(['intel', 'nvidia', 'amd'].includes(p.gpu_vendor) && p.os === 'windows');
  const plan = generateHardwarePlan(20, { presets: drawable });
  for (let i = 1; i < plan.length; i++) assert.notEqual(plan[i].key, plan[i - 1].key);
});

test('newProfileFingerprint: per-OS defaults, caller wins', () => {
  const win = newProfileFingerprint({}, WINDOWS_PRESETS[0], 'windows');
  assert.equal(win.screen_resolution, 'none');
  assert.equal(win.random_ua, undefined);
  const m3 = MAC_PRESETS.find((p) => p.chip === 'Apple M3');
  const mac = newProfileFingerprint({}, m3, 'mac');
  assert.equal(mac.screen_resolution, 'none');
  assert.deepEqual(mac.random_ua.ua_system_version, m3.ua_system_version);
  for (const fp of [win, mac]) {
    assert.equal(fp.webrtc, 'forward');
    assert.equal(fp.speech_switch, '0');
    assert.equal(fp.canvas, '1');
    assert.equal(fp.webgl_image, '1');
    assert.equal(fp.media_devices, '1');
    assert.equal(fp.device_name_switch, '1');
    assert.deepEqual(fp.mac_address_config, { model: '1', address: '' });
    assert.equal(fp.device_memory, '8');
  }
  const forced = newProfileFingerprint({ canvas: '0', screen_resolution: '1366_768', speech_switch: '1' }, WINDOWS_PRESETS[0], 'windows');
  assert.equal(forced.canvas, '0');
  assert.equal(forced.screen_resolution, '1366_768');
  assert.equal(forced.speech_switch, '1');
  assert.equal(newProfileFingerprint({ ua: 'x' }, m3, 'mac').random_ua, undefined);
});

test('a 1-profile plan is not always the same machine, and shares stay within one place', () => {
  const keys = new Set();
  for (let i = 0; i < 200; i++) keys.add(generateHardwarePlan(1)[0].key);
  assert.equal(keys.size, WINDOWS_PRESETS.length, `single-profile plans reached ${[...keys].join(', ')}`);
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
const winPreset = WINDOWS_PRESETS.find((p) => p.key === 'mainstream_iris_xe');
const goodWin = () => ({
  probe: {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
    uaFullVersion: '155.0.7900.1', architecture: 'x86', bitness: '64', uaPlatform: 'Windows', uaPlatformVersion: '15.0.0',
    hardwareConcurrency: 8, deviceMemory: 8, languages: 'vi-VN,vi,en-US,en', canvas: 'aaa',
    webgl: JSON.stringify({ vendor: winPreset.webgl_config.unmasked_vendor, renderer: winPreset.webgl_config.unmasked_renderer }),
  },
  gate: {
    navigatorPlatform: 'Win32', uaOsToken: 'Windows NT 10.0; Win64; x64', webgpuAdapter: true, webgpuVendor: 'intel', webgpuArch: 'gen-12lp',
    screenW: 2304, screenH: 1440, dpr: 1.25, outerW: 1263, outerH: 892, availTop: 0, cssScreenMatch: true,
    canvasDiff1b: 4, canvasSameUrl: false, canvasDecodedDiff: 27, audioDeterministic: true, audioA1: '172.8', audioA2: '172.8',
    voicesCount: 22, voicesLocal: 3, fontsWindowsOnly: 'Segoe UI,Calibri', fontsMacOnly: '',
  },
  seeds: { canvas_id: 11, webgl_image_id: 12, audio_id: 13, client_rects_id: 14 },
});
const winArgs = (over = {}) => {
  const g = goodWin();
  return { os: 'windows', preset: winPreset, chromeVersion: '155', screenResolution: 'none', hostScreen: { width: 2304, height: 1440, dpr: 1.25 }, languages: ['vi-VN', 'vi', 'en-US', 'en'], ...g, ...over };
};

test('windows gate: a coherent machine passes; canvas wobble is reported, not enforced', () => {
  const r = verifyProfile(winArgs());
  assert.deepEqual(r.fails, []);
  const unpinned = verifyProfile(winArgs({ languages: undefined, probe: { ...goodWin().probe, languages: 'vi-VN,vi,fr-FR,fr,en-US,en' } }));
  assert.equal(unpinned.ok, true);
  assert.match(unpinned.checks.find((c) => c.id === 'languages').detail, /languagesNotPinned\(vi-VN,vi,fr-FR/);
  const canvas = r.checks.find((c) => c.id === 'canvasStable');
  assert.equal(canvas.ok, false);
  assert.equal(canvas.enforced, false);
});

test('windows gate: every single incoherent value fails', () => {
  const g = goodWin();
  const cases = {
    arch: { probe: { ...g.probe, architecture: 'arm' } },
    version: { probe: { ...g.probe, uaFullVersion: '156.0.1.1' } },
    osIdentity: { gate: { ...g.gate, navigatorPlatform: 'MacIntel' } },
    osVersion: { probe: { ...g.probe, uaPlatformVersion: '11.0.0' } },
    cores: { probe: { ...g.probe, hardwareConcurrency: 4 } },
    memory: { probe: { ...g.probe, deviceMemory: 16 } },
    renderer: { probe: { ...g.probe, webgl: JSON.stringify({ renderer: 'ANGLE (NVIDIA, x)' }) } },
    webgpu: { gate: { ...g.gate, webgpuVendor: 'nvidia' } },
    'screen-css': { gate: { ...g.gate, cssScreenMatch: false } },
    'screen-size': { gate: { ...g.gate, screenW: 800, screenH: 600, outerW: 700, outerH: 500 } },
    'screen-fit': { gate: { ...g.gate, outerW: 3000 } },
    'screen-dpr': { gate: { ...g.gate, dpr: 1 } },
    audioStable: { gate: { ...g.gate, audioDeterministic: false } },
    voices: { gate: { ...g.gate, voicesLocal: 0 } },
    'fonts-foreign': { gate: { ...g.gate, fontsMacOnly: 'Menlo' } },
    'fonts-own-missing': { gate: { ...g.gate, fontsWindowsOnly: '' } },
    'webgpu-arch': { gate: { ...g.gate, webgpuArch: 'xe-lpg' } },
    'webgl-vendor': { probe: { ...g.probe, webgl: JSON.stringify({ vendor: 'Google Inc. (NVIDIA)', renderer: winPreset.webgl_config.unmasked_renderer }) } },
    languages: { probe: { ...g.probe, languages: 'vi-VN,vi,fr-FR,fr,en-US,en' } },
    noise: { seeds: { ...g.seeds, canvas_id: null } },
  };
  for (const [name, over] of Object.entries(cases)) {
    const r = verifyProfile(winArgs(over));
    assert.equal(r.ok, false, `${name} should fail`);
    assert.equal(r.fails.length, 1, `${name}: exactly one failing check, got ${r.fails.join(' | ')}`);
  }
});

test('windows gate: Windows 10 platformVersion passes, duplicate seeds fail, noise off needs no seeds', () => {
  const g = goodWin();
  assert.equal(verifyProfile(winArgs({ probe: { ...g.probe, uaPlatformVersion: '10.0.0' } })).ok, true);
  const seen = addSeen(newSeen(), g.seeds);
  assert.deepEqual(verifyProfile(winArgs({ seen })).fails, ['duplicateCanvasSeed(11)', 'duplicateAudioSeed(13)']);
  assert.equal(verifyProfile(winArgs({ noise: false, seeds: { canvas_id: null, webgl_image_id: null, audio_id: null } })).ok, true);
});

const m4max = MAC_PRESETS.find((p) => p.chip === 'Apple M4 Max');
const goodMac = () => ({
  probe: {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
    uaFullVersion: '155.0.7900.1', architecture: 'arm', bitness: '64', uaPlatform: 'macOS', uaPlatformVersion: '15.6.1',
    hardwareConcurrency: 16, deviceMemory: 8, languages: 'en-US,en', canvas: 'hash-1',
    webgl: JSON.stringify({ vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Max, Unspecified Version)' }),
  },
  gate: {
    navigatorPlatform: 'MacIntel', uaOsToken: 'Macintosh; Intel Mac OS X 10_15_7', webgpuAdapter: true, webgpuVendor: 'apple', webgpuArch: 'metal-3',
    screenW: 800, screenH: 600, outerW: 1280, outerH: 900, availTop: 0, cssScreenMatch: true, // hidden: no real screen
    canvasDiff1b: 0, canvasSameUrl: true, canvasDecodedDiff: 21, audioDeterministic: true, audioA1: '124.04', audioA2: '124.04',
    voicesCount: 199, voicesLocal: 180, fontsWindowsOnly: '', fontsMacOnly: 'Menlo,Monaco',
  },
  seeds: null,
});
const macArgs = (over = {}) => ({ os: 'mac', preset: m4max, chromeVersion: '155', screenResolution: 'none', ...goodMac(), ...over });

test('mac gate: a coherent Apple Silicon Mac passes hidden; x86, old macOS, wrong chip, canvas wobble, 67 voices fail', () => {
  assert.deepEqual(verifyProfile(macArgs()).fails, []);
  const g = goodMac();
  const cases = {
    'x86 roll': { probe: { ...g.probe, architecture: 'x86' } },
    'macOS older than the chip': { probe: { ...g.probe, uaPlatformVersion: '14.6.0' } },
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
  const shown = { ...g.gate, screenW: 1728, screenH: 1117 };
  assert.equal(verifyProfile(macArgs({ headless: false, gate: shown })).ok, false); // no menu bar
  assert.equal(verifyProfile(macArgs({ headless: false, gate: { ...shown, availTop: 33 } })).ok, true);
  assert.equal(verifyProfile(macArgs({ headless: false, gate: { ...shown, availTop: 33, outerW: 3000 } })).ok, false); // window wider than the screen
  assert.equal(verifyProfile(macArgs({ gate: { ...g.gate, voicesLocal: 0 } })).ok, true); // reference rule: only the 67 count
});

test('mac dedup is by rendered canvas hash and audio value', () => {
  const g = goodMac();
  const id = identityOf({ os: 'mac', ...g });
  assert.deepEqual(id, { canvas: 'hash-1', audio: '124.04' });
  const seen = addSeen(newSeen(), id);
  assert.deepEqual(verifyProfile(macArgs({ seen })).fails, ['duplicateCanvasHash(hash-1)', 'duplicateAudioHash(124.04)']);
  assert.deepEqual(identityOf({ os: 'windows', seeds: { canvas_id: 1, audio_id: 2 } }), { canvas: 1, audio: 2 });
});

test('windows gate: a pinned size is still honoured when a profile was created with one', () => {
  const g = goodWin();
  const pinnedGate = { ...g.gate, screenW: 1920, screenH: 1080, dpr: 1, outerW: 1902, outerH: 1071 };
  assert.equal(verifyProfile(winArgs({ screenResolution: '1920_1080', gate: pinnedGate })).ok, true);
  // the visible-window result measured on this host: pin 1920x1080 -> 1536x864, CSS mismatch, window too wide
  const visible = { ...g.gate, screenW: 1536, screenH: 864, dpr: 1.25, outerW: 1906, outerH: 1073, cssScreenMatch: false };
  assert.equal(verifyProfile(winArgs({ screenResolution: '1920_1080', gate: visible, headless: false })).ok, false);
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
test('batch: plan per OS, resume split, data only after the gate, clean mode refused on Windows', () => {
  const recs = [1, 2, 3, 4].map((i) => ({ rowNumber: i + 1, name: `n${i}`, proxyid: '5', tabs: ['https://a.com'], cookie: 'c', password: 'p', username: 'u', fakey: 'f', platform: 'x.com', remark: 'r', countrycode: i === 1 ? 'vn' : '' }));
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
  assert.equal(judge({ os: 'windows', measured: { probe: {}, gate: undefined }, task: prepared[0], chromeVersion: '155' }).ok, false);
  assert.equal(judge({ os: 'windows', measured: undefined, task: prepared[0], chromeVersion: '155' }).ok, false);
  assert.equal(splitPending(prepared, new Set(['n2']), { allowDuplicateNames: true }).pending.length, 4);
  assert.deepEqual(Object.keys(fillFields(recs[0])).sort(), ['cookie', 'fakey', 'password', 'platform', 'tabs', 'username']);
  assert.deepEqual(fillFields({ tabs: [] }), {});
  assert.throws(() => noiseOverrides('clean', 'windows'), (e) => e.code === 'CLEAN_REFUSED');
  assert.deepEqual(noiseOverrides('clean', 'mac'), { canvas: '0', webgl_image: '0', client_rects: '0' });
  assert.deepEqual(noiseOverrides('batch', 'windows'), {});
  assert.throws(() => planBatch([{ rowNumber: 2, name: 'x', proxytype: 'noproxy', tabs: [] }], 'windows'), (e) => e.code === 'NO_PROXY');
  assert.deepEqual(languagesForRow(recs[0], 'us'), ['vi-VN', 'vi', 'en-US', 'en']);
  assert.deepEqual(languagesForRow(recs[1], 'us'), ['en-US', 'en']);
  assert.equal(languagesForRow(recs[1], ''), null);
  const seen = seenFromReport({ items: [{ status: 'ok', identity: { canvas: 1, audio: 2 } }, { status: 'failed', identity: { canvas: 9, audio: 9 } }] });
  assert.deepEqual([[...seen.canvas], [...seen.audio]], [[1], [2]]);
});

// ---- rule 1: direct delete only for profiles this run created empty ---------------------------------
class FakeAds extends AdsPower {
  constructor() {
    super({
      cliPath: 'unused', apiKey: 'k',
      kernelSettingsFile: path.join(os.tmpdir(), `ks-${process.pid}.json`),
      kernelLedgerFile: path.join(os.tmpdir(), `kl-${process.pid}.jsonl`),
    });
    this.profiles = [];
    this.n = 0;
  }

  async call(command, params) {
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
    if (command === 'update-browser') return {};
    if (command === 'open-browser') { this.lastOpen = params; return { ws: { puppeteer: 'ws://x' } }; }
    if (command === 'get-kernel-list') return { list: [{ kernel_type: 'Chrome', kernel: '155', is_downloaded: true }] };
    throw new Error(`unexpected command ${command}`);
  }
}
const freshCreate = (ads, name, extra = {}) =>
  ads.createProfile({ name, proxyid: '5', ...extra }, { fresh: true, os: 'windows', autoLanguageFromProxy: false });

test('deleteFreshProfiles: only empty profiles created by this run, never after a write', async () => {
  const ads = new FakeAds();
  fs.writeFileSync(ads.cfg.kernelSettingsFile, JSON.stringify({ versions: [{ version: '155', weight: 1 }], updated_at: new Date().toISOString() }));
  try {
    await assert.rejects(() => freshCreate(ads, 'real-a', { cookie: '[]x' }), /must be created empty/);
    await assert.rejects(() => freshCreate(ads, 'real-a', { tabs: ['https://a.com'] }), /must be created empty/);
    await assert.rejects(() => freshCreate(ads, 'real-a', { password: 'p' }), /must be created empty/);
    assert.equal(ads.profiles.length, 0);

    const a = await freshCreate(ads, 'real-a');
    const b = await freshCreate(ads, 'real-b');
    const c = await ads.createProfile({ name: 'real-c', proxyid: '5' }, { os: 'windows', autoLanguageFromProxy: false }); // not fresh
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
  } finally {
    fs.rmSync(ads.cfg.kernelSettingsFile, { force: true });
    fs.rmSync(ads.cfg.kernelLedgerFile, { force: true });
    fs.rmSync(`${ads.cfg.kernelLedgerFile}.lock`, { force: true, recursive: true });
  }
});

test('createProfile refuses a preset of the other OS', async () => {
  const ads = new FakeAds();
  await assert.rejects(
    () => ads.createProfile({ name: 'x', proxyid: '5' }, { os: 'windows', preset: MAC_PRESETS[2] }),
    /is a mac machine but this host is windows/,
  );
});
