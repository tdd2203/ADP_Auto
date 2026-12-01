// Unit tests for the Windows verify gate (pure). Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { WINDOWS_PRESETS } from './hardware-presets.js';
import {
  verifyWindowsProfile, rendererOf, probeChromeMajor, newSeen, addSeen, screenCoherenceFails,
  WINDOWS_ARCH, WINDOWS_BITNESS, REQUIRED_NOISE_SEEDS,
} from './fingerprint-verify.js';

const PRESET = WINDOWS_PRESETS.find((p) => p.key === 'ultrabook_iris_xe'); // Intel Iris Xe, 8 cores

function goodProbe(preset = PRESET, { chrome = '155' } = {}) {
  return {
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome}.0.0.0 Safari/537.36`,
    uaFullVersion: `${chrome}.0.7258.100`,
    architecture: WINDOWS_ARCH, bitness: WINDOWS_BITNESS,
    hardwareConcurrency: Number(preset.hardware_concurrency),
    deviceMemory: 8,
    webgl: JSON.stringify({ vendor: preset.webgl_config.unmasked_vendor, renderer: preset.webgl_config.unmasked_renderer, params: 'p' }),
    canvas: 'canvasHashA', webglImage: 'webglHashA', audio: '0.00123',
  };
}
const goodSeeds = () => ({ canvas_id: 111, webgl_image_id: 222, audio_id: 333, client_rects_id: -5 });
const base = (over = {}) => ({ probe: goodProbe(), seeds: goodSeeds(), preset: PRESET, chromeVersion: '155', seen: newSeen(), ...over });

test('a coherent Windows config-E profile passes every gate', () => {
  const r = verifyWindowsProfile(base());
  assert.ok(r.ok, `expected pass, got: ${r.fails.join(', ')}`);
  assert.deepEqual(r.fails, []);
});

test('architecture "arm" (bad Windows roll) fails — this is the Apple->Windows inversion', () => {
  const r = verifyWindowsProfile(base({ probe: { ...goodProbe(), architecture: 'arm' } }));
  assert.ok(!r.ok);
  assert.ok(r.fails.some((f) => f.startsWith('arch=')), r.fails.join(','));
});

test('bitness "32" fails', () => {
  const r = verifyWindowsProfile(base({ probe: { ...goodProbe(), bitness: '32' } }));
  assert.ok(r.fails.some((f) => f.startsWith('bitness=')));
});

test('wrong core count fails (GPU<->cores must match one machine)', () => {
  const r = verifyWindowsProfile(base({ probe: { ...goodProbe(), hardwareConcurrency: 4 } }));
  assert.ok(r.fails.some((f) => f.startsWith('cores=')));
});

test('deviceMemory != 8 fails', () => {
  for (const mem of [4, 16, 32]) {
    const r = verifyWindowsProfile(base({ probe: { ...goodProbe(), deviceMemory: mem } }));
    assert.ok(r.fails.some((f) => f.startsWith('deviceMemory=')), `mem ${mem}`);
  }
});

test('WebGL renderer not matching the preset GPU fails', () => {
  const wrong = JSON.stringify({ renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 2070 (0x00001F14) Direct3D11 vs_5_0 ps_5_0, D3D11)' });
  const r = verifyWindowsProfile(base({ probe: { ...goodProbe(), webgl: wrong } }));
  assert.ok(r.fails.some((f) => f.startsWith('renderer=')));
});

test('a correct renderer for its own preset passes', () => {
  for (const preset of WINDOWS_PRESETS) {
    const r = verifyWindowsProfile(base({ probe: goodProbe(preset), preset }));
    assert.ok(r.ok, `${preset.key}: ${r.fails.join(', ')}`);
  }
});

test('missing noise seed (noise off) fails for each required seed', () => {
  for (const key of REQUIRED_NOISE_SEEDS) {
    const seeds = goodSeeds();
    seeds[key] = null;
    const r = verifyWindowsProfile(base({ seeds }));
    assert.ok(r.fails.some((f) => f === `noiseOff(${key})`), `${key}: ${r.fails.join(',')}`);
  }
});

test('wrong Chrome major version fails (rule 7)', () => {
  const r = verifyWindowsProfile(base({ probe: goodProbe(PRESET, { chrome: '158' }) }));
  assert.ok(r.fails.some((f) => f.startsWith('version=')));
});

test('duplicate canvas / audio seeds are caught against `seen`', () => {
  const seen = newSeen();
  const first = verifyWindowsProfile(base({ seen }));
  assert.ok(first.ok);
  addSeen(seen, goodSeeds()); // first profile passed -> reserve its seeds

  // same canvas_id -> duplicate
  const dupCanvas = verifyWindowsProfile(base({ seen, seeds: { ...goodSeeds(), audio_id: 999 } }));
  assert.ok(dupCanvas.fails.some((f) => f.startsWith('duplicateCanvasSeed')), dupCanvas.fails.join(','));

  // same audio_id -> duplicate
  const dupAudio = verifyWindowsProfile(base({ seen, seeds: { ...goodSeeds(), canvas_id: 999 } }));
  assert.ok(dupAudio.fails.some((f) => f.startsWith('duplicateAudioSeed')), dupAudio.fails.join(','));

  // both different -> ok
  const unique = verifyWindowsProfile(base({ seen, seeds: { canvas_id: 777, webgl_image_id: 888, audio_id: 666, client_rects_id: 1 } }));
  assert.ok(unique.ok, unique.fails.join(','));
});

test('verifyWindowsProfile does not mutate `seen` (caller reserves on pass)', () => {
  const seen = newSeen();
  verifyWindowsProfile(base({ seen }));
  assert.equal(seen.canvas.size, 0, 'the check must not add seeds itself');
  assert.equal(seen.audio.size, 0);
});

test('expectedArch / expectedBitness overrides work (calibration escape hatch)', () => {
  const probe = { ...goodProbe(), architecture: 'arm64', bitness: '64' };
  assert.ok(!verifyWindowsProfile(base({ probe })).ok, 'arm64 fails the default x86 gate');
  assert.ok(verifyWindowsProfile(base({ probe, expectedArch: 'arm64' })).ok, 'override accepts arm64');
});

test('rendererOf parses probe.webgl (string or object) and tolerates junk', () => {
  assert.equal(rendererOf({ webgl: JSON.stringify({ renderer: 'R' }) }), 'R');
  assert.equal(rendererOf({ webgl: { renderer: 'R2' } }), 'R2');
  assert.equal(rendererOf({ webgl: 'not json' }), null);
  assert.equal(rendererOf({}), null);
});

test('probeChromeMajor reads the UA then the UA-CH full version', () => {
  assert.equal(probeChromeMajor({ userAgent: 'x Chrome/155.0.0.0 y' }), '155');
  assert.equal(probeChromeMajor({ userAgent: 'no chrome here', uaFullVersion: '156.0.1.2' }), '156');
  assert.equal(probeChromeMajor({}), null);
});

// ---- screen coherence (shown window) --------------------------------------------------------
const coherentScreen = { screen: '1920 1080 1920 1032 24 1', cssDevice: [1920, 1080], cssScreenMatch: true, dpr: 1, availW: 1920, availH: 1032, outerW: 1280, outerH: 720 };

test('screenCoherenceFails passes a coherent shown window', () => {
  assert.deepEqual(screenCoherenceFails(coherentScreen), []);
});

test('screenCoherenceFails catches the three real mismatches (dpr, CSS!=screen, outer>avail)', () => {
  assert.ok(screenCoherenceFails({ ...coherentScreen, dpr: 1.25 }).some((f) => f.startsWith('dpr=')));
  assert.ok(screenCoherenceFails({ ...coherentScreen, cssScreenMatch: false }).some((f) => f.startsWith('cssScreenMismatch')));
  assert.ok(screenCoherenceFails({ ...coherentScreen, outerW: 1906, outerH: 1073 }).some((f) => f.startsWith('outer(')));
});

test('verifyWindowsProfile only enforces screen coherence when shown (headless:false)', () => {
  const badScreen = { ...goodProbe(), ...coherentScreen, dpr: 1.25, cssScreenMatch: false, outerW: 1906, outerH: 1073 };
  // hidden (default): screen is not checked, so the identity-only probe still passes
  assert.ok(verifyWindowsProfile(base({ probe: badScreen })).ok, 'hidden ignores screen');
  // shown: the screen mismatches now fail
  const shown = verifyWindowsProfile(base({ probe: badScreen, headless: false }));
  assert.ok(!shown.ok);
  assert.ok(shown.fails.some((f) => f.startsWith('dpr=') || f.startsWith('cssScreenMismatch') || f.startsWith('outer(')));
  // shown + coherent screen passes
  assert.ok(verifyWindowsProfile(base({ probe: { ...goodProbe(), ...coherentScreen }, headless: false })).ok);
});
