// navigator.deviceMemory on a Mac (round 4). Measured on this host: real Google Chrome 155.0.8059.39 and 158 report 32
// on a 64 GB Apple M4 Max, while new profiles reported 8. Chromium 155 on desktop rounds RAM to a power of two and
// clamps it to 2..32 (approximated_device_memory.cc).
import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyProfile } from '../adspower/fingerprint-verify.js';
import { newProfileFingerprint } from '../adspower/new-profile-defaults.js';
import { MAC_PRESETS, WINDOWS_PRESETS } from '../adspower/hardware-presets.js';
import { configFromMeasurement } from './fingerprint.js';
import { expectedOfBundle, excused } from './gate.js';

const m4max = MAC_PRESETS.find((p) => p.chip === 'Apple M4 Max');

test('Mac presets report what a machine of that chip reports: Max and Ultra 32, the others 16', () => {
  for (const p of MAC_PRESETS) assert.equal(p.device_memory, /\b(Max|Ultra)$/.test(p.chip) ? '32' : '16', p.key);
});

test('a new profile is created with the preset memory: Mac M4 Max 32, Windows still 8', () => {
  assert.equal(newProfileFingerprint({}, m4max, 'mac').device_memory, '32');
  for (const p of WINDOWS_PRESETS) assert.equal(newProfileFingerprint({}, p, 'windows').device_memory, '8', p.key);
});

const memoryCheck = (preset, deviceMemory, os = 'mac') => verifyProfile({ os, preset, probe: { deviceMemory }, gate: {} })
  .checks.find((c) => c.id === 'memory');

test('gate memory check wants the value of the preset', () => {
  assert.equal(memoryCheck(m4max, 32).ok, true);
  const bad = memoryCheck(m4max, 8);
  assert.equal(bad.ok, false);
  assert.match(bad.detail, /^deviceMemory=8!=32/);
  assert.equal(memoryCheck(WINDOWS_PRESETS[0], 8, 'windows').ok, true);
  assert.equal(memoryCheck(WINDOWS_PRESETS[0], 32, 'windows').ok, false);
});

test('gate memory check without a preset value keeps 8 (a rebuild of an unknown card)', () => {
  assert.equal(memoryCheck({}, 8).ok, true);
  assert.equal(memoryCheck({}, 32).ok, false);
});

test('rebuild on a Mac copies 16 and 32; on Windows the accepted set is unchanged', () => {
  for (const mem of [8, 16, 32]) {
    const r = configFromMeasurement({ deviceMemory: mem }, { os: 'mac' });
    assert.equal(r.config.device_memory, String(mem));
    assert.ok(!r.gaps.some((g) => g.startsWith('deviceMemory')), String(mem));
  }
  for (const mem of [16, 32]) {
    const r = configFromMeasurement({ deviceMemory: mem }, { os: 'windows' });
    assert.equal(r.config.device_memory, undefined);
    assert.ok(r.gaps.includes(`deviceMemory ${mem}`));
  }
  assert.equal(configFromMeasurement({ deviceMemory: 8 }, { os: 'windows' }).config.device_memory, '8');
});

// Review of round 4: the rebuilt-profile gate on a Mac wanted the memory of the preset its card matches, so a copy
// reporting 32 of a source reporting 8 or 16 passed. A rebuild must report what its source reported.
const rebuiltMemory = (source, rebuilt, { os = 'mac', renderer = m4max.webgl_config.unmasked_renderer } = {}) => {
  const webgl = JSON.stringify({ vendor: m4max.webgl_config.unmasked_vendor, renderer });
  const bundle = { source: { profile_id: 'old1' }, config: {}, fingerprint: { measured: { webgl, deviceMemory: source, hardwareConcurrency: 16 } } };
  const probe = { webgl, deviceMemory: rebuilt };
  const check = verifyProfile({ os, preset: expectedOfBundle(bundle, { os }).preset, probe, gate: {} }).checks.find((c) => c.id === 'memory');
  return { ok: check.ok, excused: Boolean(excused(bundle, { probe, gate: {} }, os).memory) };
};
const passes = (r) => r.ok || r.excused;

test('rebuild gate on a Mac wants the memory of the source, whatever the preset of its card says', () => {
  for (const source of [8, 16, 32]) assert.equal(passes(rebuiltMemory(source, source)), true, `same ${source}`);
  for (const [source, rebuilt] of [[8, 32], [16, 32], [32, 16], [32, 8]]) assert.equal(passes(rebuiltMemory(source, rebuilt)), false, `${source} -> ${rebuilt}`);
  const unknown = { renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M9, Unspecified Version)' };
  assert.equal(passes(rebuiltMemory(32, 8, unknown)), false, 'unknown card');
  assert.equal(passes(rebuiltMemory(32, 32, unknown)), true, 'unknown card, same');
});

test('rebuild gate on Windows keeps wanting the value of the preset (or 8), the source only excusing', () => {
  const win = { os: 'windows', renderer: WINDOWS_PRESETS[0].webgl_config.unmasked_renderer };
  assert.deepEqual(rebuiltMemory(4, 8, win), { ok: true, excused: false });
  assert.deepEqual(rebuiltMemory(4, 4, win), { ok: false, excused: true });
});
