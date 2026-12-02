// Unit tests for the Windows verify gate (pure). Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { WINDOWS_PRESETS, GPU_FAMILY_CAPS } from './hardware-presets.js';
import { GATE_RULES } from '../../platform/index.js';
import { verifyProfile, rendererOf, vendorOf, uaMajorOf, uaDataOf, newSeen, addSeen, identityOf, REQUIRED_NOISE_SEEDS } from './fingerprint-verify.js';

const PRESET = WINDOWS_PRESETS.find((p) => p.key === 'ultrabook_iris_xe'); // Intel Iris Xe, 8 cores
const LANGS = ['vi-VN', 'vi', 'en-US', 'en'];
const { arch: WINDOWS_ARCH, bitness: WINDOWS_BITNESS } = GATE_RULES.windows;

function goodProbe(preset = PRESET, { chrome = '155', arch = WINDOWS_ARCH, bitness = WINDOWS_BITNESS } = {}) {
  return {
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome}.0.0.0 Safari/537.36`,
    uaData: JSON.stringify({ platform: 'Windows', platformVersion: '15.0.0', architecture: arch, bitness, fullVersionList: [{ brand: 'Chromium', version: `${chrome}.0.7258.100` }] }),
    hardwareConcurrency: Number(preset.hardware_concurrency),
    deviceMemory: 8, languages: LANGS.join(','),
    webgl: JSON.stringify({ vendor: preset.webgl_config.unmasked_vendor, renderer: preset.webgl_config.unmasked_renderer, params: 'p' }),
    canvas: 'canvasHashA', webglImage: 'webglHashA', audio: '0.00123',
  };
}
const coherentScreen = { screenW: 1920, screenH: 1080, availW: 1920, availH: 1032, availTop: 0, outerW: 1280, outerH: 720, cssScreenMatch: true, dpr: 1 };
const goodGate = (preset = PRESET) => ({
  ...coherentScreen, navigatorPlatform: 'Win32', uaOsToken: 'Windows NT 10.0; Win64; x64', webgpuAdapter: true, webgpuVendor: preset.gpu_vendor, webgpuArch: preset.gpu_arch ?? 'x',
  webgpuSubgroupMin: preset.gpu_caps?.subgroup_min, webgpuSubgroupMax: preset.gpu_caps?.subgroup_max, webglMaxVertexUniformVectors: preset.gpu_caps?.webgl_max_vertex_uniform_vectors,
  canvasDiff1b: 4, canvasSameUrl: false, canvasDecodedDiff: 25, audioDeterministic: true, voicesCount: 22, voicesLocal: 3, fontsWindowsOnly: 'Segoe UI', fontsMacOnly: '', timezone: 'Asia/Saigon', tzOffsets: '-420/-420',
});
const goodSeeds = () => ({ canvas_id: 111, webgl_image_id: 222, audio_id: 333, client_rects_id: -5 });
const base = (over = {}) => ({
  os: 'windows', probe: goodProbe(), gate: goodGate(), kernel: '155.0.8059.40', seeds: goodSeeds(), preset: PRESET, chromeVersion: '155', allowedVersions: ['155'],
  languages: LANGS, country: 'VN', screenResolution: '1920_1080', launchArgs: ['--force-device-scale-factor=1', '--window-size=1280,720'],
  switches: { scaleFactor: '1', windowSize: '1280,720' }, seen: newSeen(), ...over,
});

test('a coherent Windows config-E profile passes every gate', () => {
  const r = verifyProfile(base());
  assert.ok(r.ok, `expected pass, got: ${r.fails.join(', ')}`);
  assert.deepEqual(r.fails, []);
});

test('architecture "arm" (bad Windows roll) fails — this is the Apple->Windows inversion', () => {
  const r = verifyProfile(base({ probe: goodProbe(PRESET, { arch: 'arm' }) }));
  assert.ok(!r.ok);
  assert.ok(r.fails.some((f) => f.startsWith('arch=')), r.fails.join(','));
});

test('bitness "32" fails', () => {
  const r = verifyProfile(base({ probe: goodProbe(PRESET, { bitness: '32' }) }));
  assert.ok(r.fails.some((f) => f.startsWith('bitness=')));
});

test('wrong core count fails (GPU<->cores must match one machine)', () => {
  const r = verifyProfile(base({ probe: { ...goodProbe(), hardwareConcurrency: 4 } }));
  assert.ok(r.fails.some((f) => f.startsWith('cores=')));
});

test('deviceMemory != 8 fails', () => {
  for (const mem of [4, 16, 32]) {
    const r = verifyProfile(base({ probe: { ...goodProbe(), deviceMemory: mem } }));
    assert.ok(r.fails.some((f) => f.startsWith('deviceMemory=')), `mem ${mem}`);
  }
});

test('WebGL renderer not matching the preset GPU fails', () => {
  const wrong = JSON.stringify({ renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 2070 (0x00001F14) Direct3D11 vs_5_0 ps_5_0, D3D11)' });
  const r = verifyProfile(base({ probe: { ...goodProbe(), webgl: wrong } }));
  assert.ok(r.fails.some((f) => f.startsWith('renderer=')));
});

test('a correct renderer for its own preset passes', () => {
  for (const preset of WINDOWS_PRESETS) {
    const r = verifyProfile(base({ probe: goodProbe(preset), gate: goodGate(preset), preset }));
    assert.ok(r.ok, `${preset.key}: ${r.fails.join(', ')}`);
  }
});

test('missing noise seed (noise off) fails for each required seed', () => {
  for (const key of REQUIRED_NOISE_SEEDS) {
    const seeds = goodSeeds();
    seeds[key] = null;
    const r = verifyProfile(base({ seeds }));
    assert.ok(r.fails.some((f) => f === `noiseOff(${key})`), `${key}: ${r.fails.join(',')}`);
  }
});

test('wrong Chrome major version fails (rule 7)', () => {
  const r = verifyProfile(base({ probe: goodProbe(PRESET, { chrome: '158' }) }));
  assert.ok(r.fails.some((f) => f.startsWith('version ')));
});

test('duplicate canvas / audio seeds are caught against `seen`', () => {
  const seen = newSeen();
  const first = verifyProfile(base({ seen }));
  assert.ok(first.ok);
  addSeen(seen, identityOf({ os: 'windows', seeds: goodSeeds() })); // first profile passed -> reserve its seeds

  // same canvas_id -> duplicate
  const dupCanvas = verifyProfile(base({ seen, seeds: { ...goodSeeds(), audio_id: 999 } }));
  assert.ok(dupCanvas.fails.some((f) => f.startsWith('duplicateCanvasSeed')), dupCanvas.fails.join(','));

  // same audio_id -> duplicate
  const dupAudio = verifyProfile(base({ seen, seeds: { ...goodSeeds(), canvas_id: 999 } }));
  assert.ok(dupAudio.fails.some((f) => f.startsWith('duplicateAudioSeed')), dupAudio.fails.join(','));

  // both different -> ok
  const unique = verifyProfile(base({ seen, seeds: { canvas_id: 777, webgl_image_id: 888, audio_id: 666, client_rects_id: 1 } }));
  assert.ok(unique.ok, unique.fails.join(','));
});

test('verifyProfile does not mutate `seen` (caller reserves on pass)', () => {
  const seen = newSeen();
  verifyProfile(base({ seen }));
  assert.equal(seen.canvas.size, 0, 'the check must not add seeds itself');
  assert.equal(seen.audio.size, 0);
});

test('a 32-bit or ARM roll fails with exactly the architecture reason', () => {
  assert.equal(verifyProfile(base({ probe: goodProbe(PRESET, { arch: 'arm' }) })).fails.length, 1);
  assert.equal(verifyProfile(base({ probe: goodProbe(PRESET, { bitness: '32' }) })).fails.length, 1);
});

test('rendererOf parses probe.webgl (string or object) and tolerates junk', () => {
  assert.equal(rendererOf({ webgl: JSON.stringify({ renderer: 'R' }) }), 'R');
  assert.equal(rendererOf({ webgl: { renderer: 'R2' } }), 'R2');
  assert.equal(rendererOf({ webgl: 'not json' }), null);
  assert.equal(rendererOf({}), null);
  assert.equal(vendorOf({ webgl: '{"vendor":"V"}' }), 'V');
  assert.equal(vendorOf({}), null);
  assert.deepEqual(uaDataOf({ uaData: 'ERR: x' }), { platform: null, platformVersion: null, architecture: null, bitness: null, fullVersion: null });
  assert.equal(uaDataOf(goodProbe()).fullVersion, '155.0.7258.100');
});

test('uaMajorOf reads the UA string only (UA-CH is compared separately)', () => {
  assert.equal(uaMajorOf({ userAgent: 'x Chrome/155.0.0.0 y' }), '155');
  assert.equal(uaMajorOf({ userAgent: 'no chrome here' }), null);
  assert.equal(uaMajorOf({}), null);
});

// ---- screen coherence: pinned + dpr 1, hidden and shown -------------------------------------------
test('screen gate catches the three real mismatches (dpr, CSS != screen, outer > avail), hidden and shown', () => {
  for (const headless of [true, false]) {
    assert.deepEqual(verifyProfile(base({ headless })).fails, []);
    for (const bad of [{ dpr: 1.25 }, { cssScreenMatch: false }, { outerW: 1930 }, { outerH: 1073 }, { screenW: 1536, screenH: 864 }]) {
      const r = verifyProfile(base({ headless, gate: { ...goodGate(), ...bad } }));
      assert.equal(r.fails.length, 1, JSON.stringify(bad));
      assert.ok(r.fails[0].startsWith('screen='), r.fails[0]);
    }
  }
});

test('stored launch args must be on the browser process', () => {
  const launchArgs = ['--force-device-scale-factor=1', '--window-size=1280,720'];
  assert.ok(verifyProfile(base({ launchArgs, switches: { scaleFactor: '1', windowSize: '1280,720' } })).ok);
  assert.ok(!verifyProfile(base({ launchArgs, switches: { scaleFactor: null, windowSize: '1280,720' } })).ok);
  for (const bad of [{ launchArgs, switches: null }, { launchArgs: null }, { launchArgs: undefined, switches: undefined }, { launchArgs: [] },
    { launchArgs: ['--foo'], switches: { scaleFactor: null, windowSize: null } }]) {
    assert.ok(!verifyProfile(base(bad)).ok, JSON.stringify(bad));
  }
});

test('a missing available area is not a pass', () => {
  assert.ok(!verifyProfile(base({ gate: { ...goodGate(), availW: undefined, availH: undefined } })).ok);
});

// ---- GPU capabilities beyond the label (gpuCaps) ------------------------------------------------------------
// Measured 2026-12-02 on this host (Intel Arc 140T): every preset showed subgroup 8/32 and WebGL vertex uniforms 4096,
// the real Intel adapter's, because AdsPower replaces only the WebGPU vendor / architecture label.
const HOST_INTEL = { webgpuSubgroupMin: 8, webgpuSubgroupMax: 32, webglMaxVertexUniformVectors: 4096 };
const caps = (id) => (r) => r.checks.find((c) => c.id === id);

test('gpuCaps: an NVIDIA or AMD preset showing the Intel adapter underneath fails with the measured values', () => {
  for (const preset of WINDOWS_PRESETS.filter((p) => p.gpu_vendor !== 'intel')) {
    const r = verifyProfile(base({ preset, probe: goodProbe(preset), gate: { ...goodGate(preset), ...HOST_INTEL } }));
    assert.ok(!r.ok, preset.key);
    const c = caps('gpuCaps')(r);
    assert.equal(c.ok, false, preset.key);
    assert.match(c.detail, /subgroup=8\/32 webglVertexUniforms=4096 != (nvidia 32\/32 4095|amd 32\/64 4096)/, preset.key);
    assert.deepEqual(r.fails, [c.detail], `${preset.key}: only gpuCaps fails`);
  }
});

test('gpuCaps: an Intel preset on the Intel host passes; each of the three values alone fails it', () => {
  for (const preset of WINDOWS_PRESETS.filter((p) => p.gpu_vendor === 'intel')) {
    const ok = verifyProfile(base({ preset, probe: goodProbe(preset), gate: { ...goodGate(preset), ...HOST_INTEL } }));
    assert.ok(ok.ok, `${preset.key}: ${ok.fails.join(', ')}`);
    for (const bad of [{ webgpuSubgroupMin: 32 }, { webgpuSubgroupMax: 64 }, { webglMaxVertexUniformVectors: 4095 }]) {
      const r = verifyProfile(base({ preset, probe: goodProbe(preset), gate: { ...goodGate(preset), ...HOST_INTEL, ...bad } }));
      assert.equal(caps('gpuCaps')(r).ok, false, `${preset.key} ${JSON.stringify(bad)}`);
    }
  }
});

test('gpuCaps: WebGPU missing (no adapter, no subgroup values) fails, never passes by default', () => {
  const r = verifyProfile(base({ gate: { ...goodGate(), webgpuAdapter: false, webgpuSubgroupMin: null, webgpuSubgroupMax: null } }));
  assert.equal(caps('gpuCaps')(r).ok, false);
});

test('gpuCaps: a Windows preset without a capability reference fails (cannot be checked); a Mac one is skipped', () => {
  const noCaps = { ...PRESET, key: 'nocaps', gpu_caps: null };
  const r = verifyProfile(base({ preset: noCaps, gate: { ...goodGate(), ...HOST_INTEL } }));
  assert.match(caps('gpuCaps')(r).detail, /no capability reference/);
  assert.equal(caps('gpuCaps')(r).ok, false);
  assert.equal(GATE_RULES.mac.gpuCapsRequired, false);
});

test('every Windows preset carries the capability set of its own vendor, and the vendors differ where references say', () => {
  for (const p of WINDOWS_PRESETS) {
    assert.ok(p.gpu_caps, `${p.key}: no gpu_caps`);
    assert.equal(p.gpu_caps, GPU_FAMILY_CAPS[p.gpu_vendor], p.key);
  }
  assert.notEqual(GPU_FAMILY_CAPS.nvidia.subgroup_min, GPU_FAMILY_CAPS.intel.subgroup_min);
  assert.notEqual(GPU_FAMILY_CAPS.amd.subgroup_max, GPU_FAMILY_CAPS.intel.subgroup_max);
  assert.equal(GPU_FAMILY_CAPS.nvidia.webgl_max_vertex_uniform_vectors, 4095);
});
