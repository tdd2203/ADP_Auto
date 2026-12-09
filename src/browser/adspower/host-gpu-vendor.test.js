// New Windows profiles draw only presets of the host's GPU family; the family the gate measured is remembered per host.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WINDOWS_PRESETS, GPU_FAMILY_CAPS, presetsForOs, windowsPresetsForVendor, pickPreset, generateHardwarePlan } from './hardware-presets.js';
import { familyOfGate, learnHostGpuFamily, learnedHostGpuFamily } from './host-gpu-family.js';

const drawable = (list) => list.filter((p) => p.weight > 0);

test('Intel host: the table is returned unchanged (same object, same weights, same draws)', () => {
  assert.equal(windowsPresetsForVendor('intel'), WINDOWS_PRESETS);
  assert.equal(presetsForOs('windows', { hostVendor: 'intel' }), WINDOWS_PRESETS);
  assert.deepEqual(drawable(WINDOWS_PRESETS).map((p) => p.gpu_vendor), Array(drawable(WINDOWS_PRESETS).length).fill('intel'));
  let s = 1;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  let t = 1;
  const rnd2 = () => ((t = (t * 16807) % 2147483647) / 2147483647);
  assert.deepEqual(generateHardwarePlan(20, { presets: presetsForOs('windows', { hostVendor: 'intel' }), random: rnd }).map((p) => p.key),
    generateHardwarePlan(20, { presets: WINDOWS_PRESETS, random: rnd2 }).map((p) => p.key));
});

test('unknown or several vendors: no guess, today\'s table', () => {
  assert.equal(windowsPresetsForVendor(null), WINDOWS_PRESETS);
  assert.equal(presetsForOs('windows', { hostVendor: null }), WINDOWS_PRESETS);
  assert.equal(windowsPresetsForVendor('matrox'), WINDOWS_PRESETS);
});

for (const vendor of ['nvidia', 'amd']) {
  test(`${vendor} host: only ${vendor} presets can be drawn, equal weights, the rest kept with 0`, () => {
    const list = presetsForOs('windows', { hostVendor: vendor });
    assert.equal(list.length, WINDOWS_PRESETS.length);
    assert.deepEqual(list.map((p) => p.key), WINDOWS_PRESETS.map((p) => p.key));
    const pool = drawable(list);
    assert.ok(pool.length > 0);
    assert.ok(pool.every((p) => p.gpu_vendor === vendor && p.weight === 1));
    assert.deepEqual(pool.map((p) => p.key), WINDOWS_PRESETS.filter((p) => p.gpu_vendor === vendor).map((p) => p.key));
    for (let i = 0; i < 50; i++) assert.equal(pickPreset(list, () => i / 50).gpu_vendor, vendor);
    assert.ok(generateHardwarePlan(12, { presets: list }).every((p) => p.gpu_vendor === vendor));
    // Every drawn preset carries its own vendor's capabilities for the gate.
    assert.ok(pool.every((p) => p.gpu_caps === GPU_FAMILY_CAPS[vendor]));
    // The table itself is not changed.
    assert.ok(WINDOWS_PRESETS.filter((p) => p.gpu_vendor === vendor).every((p) => p.weight === 0));
  });
}

test('weights above 0 of the host vendor are kept as they are', () => {
  const table = WINDOWS_PRESETS.map((p) => (p.key === 'desktop_rtx4060' ? { ...p, weight: 5 } : p));
  const pool = drawable(windowsPresetsForVendor('nvidia', table));
  assert.deepEqual(pool.map((p) => [p.key, p.weight]), [['desktop_rtx4060', 5]]);
});

test('familyOfGate: exactly one family of GPU_FAMILY_CAPS, else null', () => {
  const g = (min, max, vu) => ({ webgpuSubgroupMin: min, webgpuSubgroupMax: max, webglMaxVertexUniformVectors: vu });
  assert.equal(familyOfGate(g(8, 32, 4096), GPU_FAMILY_CAPS), 'intel');
  assert.equal(familyOfGate(g(32, 32, 4095), GPU_FAMILY_CAPS), 'nvidia');
  assert.equal(familyOfGate(g(32, 64, 4096), GPU_FAMILY_CAPS), 'amd');
  assert.equal(familyOfGate(g(16, 32, 4096), GPU_FAMILY_CAPS), null);
  assert.equal(familyOfGate(g(null, null, 4096), GPU_FAMILY_CAPS), null); // WebGPU off
  assert.equal(familyOfGate(undefined, GPU_FAMILY_CAPS), null);
});

test('learnHostGpuFamily: written per host, read back, damaged file = nothing learned', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu-family-'));
  const file = path.join(dir, 'host-gpu-family.json');
  try {
    assert.equal(learnedHostGpuFamily({ file, host: 'pc-a' }), null);
    const nv = { webgpuSubgroupMin: 32, webgpuSubgroupMax: 32, webglMaxVertexUniformVectors: 4095 };
    assert.equal(learnHostGpuFamily(nv, GPU_FAMILY_CAPS, { file, host: 'pc-a', profileId: 'k1', now: () => new Date('2026-12-10T00:00:00Z') }), 'nvidia');
    assert.equal(learnedHostGpuFamily({ file, host: 'pc-a' }), 'nvidia');
    assert.equal(learnedHostGpuFamily({ file, host: 'pc-b' }), null);
    // Numbers of no family change nothing.
    assert.equal(learnHostGpuFamily({ webgpuSubgroupMin: 4, webgpuSubgroupMax: 4, webglMaxVertexUniformVectors: 1 }, GPU_FAMILY_CAPS, { file, host: 'pc-a' }), null);
    assert.equal(learnedHostGpuFamily({ file, host: 'pc-a' }), 'nvidia');
    // A second host is kept beside the first.
    learnHostGpuFamily({ webgpuSubgroupMin: 8, webgpuSubgroupMax: 32, webglMaxVertexUniformVectors: 4096 }, GPU_FAMILY_CAPS, { file, host: 'pc-b' });
    const all = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(Object.fromEntries(Object.entries(all).map(([h, r]) => [h, r.family])), { 'pc-a': 'nvidia', 'pc-b': 'intel' });
    assert.equal(all['pc-a'].profile_id, 'k1');
    fs.writeFileSync(file, '{not json');
    assert.equal(learnedHostGpuFamily({ file, host: 'pc-a' }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
