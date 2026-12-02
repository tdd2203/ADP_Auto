// Unit tests for the hardware-preset table, picker and merge helpers. Pure code, no AdsPower needed.
// Run: node --test   (or: npm test)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WINDOWS_PRESETS, CPU_VALUES, DEVICE_MEMORY, PRESET_FIELDS,
  LAPTOP_SCREENS, DESKTOP_SCREENS, screenPoolFor, pickScreenResolution,
  pickPreset, generateHardwarePlan, applyHardwarePreset, screenLaunchArgs, WINDOW_FRACTIONS,
} from './hardware-presets.js';
import { languagesForWrite, languagesForCountry, languagesForNewProfile, COUNTRY_LANGUAGES } from './languages.js';

// Deterministic PRNG (mulberry32) so the statistical test is reproducible.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RENDERER_RE = /^ANGLE \((NVIDIA|Intel|AMD), .+ \(0x[0-9A-Fa-f]{8}\) Direct3D11 vs_5_0 ps_5_0, D3D11\)$/;

test('every preset is internally coherent and well-formed', () => {
  assert.ok(WINDOWS_PRESETS.length >= 3, 'need a few archetypes');
  const keys = new Set();
  for (const p of WINDOWS_PRESETS) {
    assert.ok(!keys.has(p.key), `duplicate preset key ${p.key}`);
    keys.add(p.key);
    assert.ok(CPU_VALUES.includes(p.hardware_concurrency), `${p.key}: cores ${p.hardware_concurrency} not in CPU set`);
    assert.equal(p.device_memory, DEVICE_MEMORY, `${p.key}: device_memory must be ${DEVICE_MEMORY} (W3C cap)`);
    assert.equal(p.webgl, '2', `${p.key}: webgl must be "2"`);
    assert.match(p.webgl_config.unmasked_renderer, RENDERER_RE, `${p.key}: renderer string shape`);
    // The vendor token inside the renderer must match the parenthetical of unmasked_vendor.
    const vendorInRenderer = RENDERER_RE.exec(p.webgl_config.unmasked_renderer)[1];
    assert.equal(p.webgl_config.unmasked_vendor, `Google Inc. (${vendorInRenderer})`, `${p.key}: vendor mismatch`);
  }
});

test('the list keeps integrated and discrete GPUs and more than one core count', () => {
  const cores = new Set(WINDOWS_PRESETS.map((p) => p.hardware_concurrency));
  assert.ok(cores.size >= 2, 'presets should not all share one core count');
  const vendors = new Set(WINDOWS_PRESETS.map((p) => RENDERER_RE.exec(p.webgl_config.unmasked_renderer)[1]));
  assert.ok(vendors.has('Intel') && (vendors.has('NVIDIA') || vendors.has('AMD')), 'integrated + discrete listed (discrete at weight 0 on this host)');
});

test('pickPreset lands in the right weight band for boundary randoms (pool-agnostic)', () => {
  const pool = WINDOWS_PRESETS.filter((p) => p.weight > 0);
  const total = pool.reduce((s, p) => s + p.weight, 0);
  let acc = 0;
  for (const p of pool) {
    const mid = (acc + p.weight / 2) / total; // random landing in the middle of this preset's band
    assert.equal(pickPreset(WINDOWS_PRESETS, () => mid).key, p.key, `mid of ${p.key}`);
    acc += p.weight;
  }
  assert.equal(pickPreset(WINDOWS_PRESETS, () => 0).key, pool[0].key);
  assert.equal(pickPreset(WINDOWS_PRESETS, () => 0.999999).key, pool[pool.length - 1].key);
});

test('pickPreset never returns a weight-0 preset and throws when all are 0', () => {
  const presets = [
    { key: 'a', weight: 0, hardware_concurrency: '4', device_memory: '8', webgl: '2', webgl_config: {} },
    { key: 'b', weight: 5, hardware_concurrency: '8', device_memory: '8', webgl: '2', webgl_config: {} },
  ];
  for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
    assert.equal(pickPreset(presets, () => r).key, 'b');
  }
  assert.throws(() => pickPreset([{ key: 'z', weight: 0 }], () => 0), /weight above 0/);
});

test('pickPreset honours weights over many draws (within tolerance)', () => {
  const rng = mulberry32(12345);
  const N = 20000;
  const counts = Object.create(null);
  for (let i = 0; i < N; i++) {
    const k = pickPreset(WINDOWS_PRESETS, rng).key;
    counts[k] = (counts[k] ?? 0) + 1;
  }
  const total = WINDOWS_PRESETS.reduce((s, p) => s + p.weight, 0);
  for (const p of WINDOWS_PRESETS) {
    const expected = p.weight / total;
    const actual = (counts[p.key] ?? 0) / N;
    assert.ok(Math.abs(actual - expected) < 0.02, `${p.key}: ${actual.toFixed(3)} vs expected ${expected.toFixed(3)}`);
  }
});

test('every preset has a valid form factor and a non-empty screen pool', () => {
  const RES_RE = /^\d{3,4}_\d{3,4}$/;
  for (const p of WINDOWS_PRESETS) {
    assert.ok(p.form === 'laptop' || p.form === 'desktop', `${p.key}: form must be laptop/desktop, got ${p.form}`);
    const pool = screenPoolFor(p);
    assert.ok(pool.length >= 1, `${p.key}: empty screen pool`);
    for (const s of pool) {
      assert.match(s.res, RES_RE, `${p.key}: bad resolution ${s.res}`);
      assert.ok(Number.isInteger(s.weight) && s.weight > 0, `${p.key}: bad screen weight ${s.weight}`);
    }
  }
});

test('screenPoolFor maps form -> pool (laptop default)', () => {
  assert.equal(screenPoolFor({ form: 'desktop' }), DESKTOP_SCREENS);
  assert.equal(screenPoolFor({ form: 'laptop' }), LAPTOP_SCREENS);
  assert.equal(screenPoolFor({}), LAPTOP_SCREENS, 'unknown/absent form falls back to laptop');
  assert.equal(screenPoolFor(undefined), LAPTOP_SCREENS);
});

test('both screen pools weight 1920x1080 highest and use AdsPower <w>_<h> format', () => {
  for (const pool of [LAPTOP_SCREENS, DESKTOP_SCREENS]) {
    const top = pool.slice().sort((a, b) => b.weight - a.weight)[0];
    assert.equal(top.res, '1920_1080', 'the heaviest entry must be 1920_1080');
  }
});

test('pickScreenResolution lands in the right weight band (laptop 5/3/2, desktop 3/2)', () => {
  const laptop = WINDOWS_PRESETS.find((p) => p.form === 'laptop');
  const desktop = WINDOWS_PRESETS.find((p) => p.form === 'desktop');
  // laptop total 10: 1920(0..5) 1366(5..8) 1536(8..10)
  assert.equal(pickScreenResolution(laptop, () => 0), '1920_1080');
  assert.equal(pickScreenResolution(laptop, () => 0.45), '1920_1080');
  assert.equal(pickScreenResolution(laptop, () => 0.55), '1366_768');
  assert.equal(pickScreenResolution(laptop, () => 0.85), '1536_864');
  assert.equal(pickScreenResolution(laptop, () => 0.999999), '1536_864'); // fallback branch
  // desktop total 5: 1920(0..3) 2560(3..5)
  assert.equal(pickScreenResolution(desktop, () => 0), '1920_1080');
  assert.equal(pickScreenResolution(desktop, () => 0.5), '1920_1080');
  assert.equal(pickScreenResolution(desktop, () => 0.7), '2560_1440');
  assert.equal(pickScreenResolution(desktop, () => 0.999999), '2560_1440');
});

test('pickScreenResolution only returns resolutions from the preset pool', () => {
  const rng = mulberry32(999);
  const laptop = WINDOWS_PRESETS.find((p) => p.form === 'laptop');
  const allowed = new Set(LAPTOP_SCREENS.map((s) => s.res));
  for (let i = 0; i < 2000; i++) assert.ok(allowed.has(pickScreenResolution(laptop, rng)));
});

test('generateHardwarePlan returns exactly `count` presets, all from the pool', () => {
  const allowed = new Set(WINDOWS_PRESETS.map((p) => p.key));
  for (const n of [1, 2, 3, 5, 10, 23, 150]) {
    const plan = generateHardwarePlan(n, { random: mulberry32(n) });
    assert.equal(plan.length, n, `count ${n}`);
    for (const p of plan) assert.ok(allowed.has(p.key), `plan item ${p.key} not in pool`);
  }
});

test('generateHardwarePlan never repeats a machine in adjacent slots (>=2 distinct presets)', () => {
  for (let seed = 1; seed <= 30; seed++) {
    for (const n of [2, 3, 4, 5, 10, 23, 50]) {
      const plan = generateHardwarePlan(n, { random: mulberry32(seed * 7 + n) });
      for (let i = 1; i < plan.length; i++) {
        assert.notEqual(plan[i].key, plan[i - 1].key, `seed ${seed} n ${n}: adjacent repeat at ${i} (${plan[i].key})`);
      }
    }
  }
});

test('generateHardwarePlan holds the weight mix exactly when count is a multiple of total weight', () => {
  const total = WINDOWS_PRESETS.reduce((s, p) => s + p.weight, 0); // 10
  const plan = generateHardwarePlan(total * 3, { random: mulberry32(42) }); // 30
  const counts = Object.create(null);
  for (const p of plan) counts[p.key] = (counts[p.key] ?? 0) + 1;
  for (const p of WINDOWS_PRESETS) {
    assert.equal(counts[p.key] ?? 0, p.weight * 3, `${p.key}: exact quota`);
  }
});

test('generateHardwarePlan is deterministic for a fixed random', () => {
  const a = generateHardwarePlan(23, { random: mulberry32(7) }).map((p) => p.key);
  const b = generateHardwarePlan(23, { random: mulberry32(7) }).map((p) => p.key);
  assert.deepEqual(a, b);
});

test('generateHardwarePlan rejects bad count and all-zero weights', () => {
  assert.throws(() => generateHardwarePlan(0), /positive integer/);
  assert.throws(() => generateHardwarePlan(-3), /positive integer/);
  assert.throws(() => generateHardwarePlan(2.5 - 2.5), /positive integer/); // 0
  assert.throws(() => generateHardwarePlan(3, { presets: [{ key: 'z', weight: 0 }] }), /weight above 0/);
});

test('generateHardwarePlan with a single weighted preset repeats (documented limit, still valid length)', () => {
  const one = [{ key: 'solo', weight: 1, hardware_concurrency: '8', device_memory: '8', webgl: '2', webgl_config: {} }];
  const plan = generateHardwarePlan(4, { presets: one, random: mulberry32(1) });
  assert.equal(plan.length, 4);
  assert.ok(plan.every((p) => p.key === 'solo'));
});

test('screenLaunchArgs: force-scale-1 + a window strictly smaller than the screen (outer<=avail)', () => {
  for (const res of ['1920_1080', '1366_768', '2560_1440', '1536_864']) {
    const [W, H] = res.split('_').map(Number);
    for (let i = 0; i < 40; i++) {
      const args = screenLaunchArgs(res, mulberry32(i + 1));
      assert.equal(args[0], '--force-device-scale-factor=1');
      const m = /^--window-size=(\d+),(\d+)$/.exec(args[1]);
      assert.ok(m, `bad window arg ${args[1]}`);
      const w = Number(m[1]); const h = Number(m[2]);
      assert.ok(w > 0 && w < W, `${res}: width ${w} not in (0,${W})`);
      assert.ok(h > 0 && h < H, `${res}: height ${h} not in (0,${H})`);
    }
  }
});

test('screenLaunchArgs varies the window size across profiles', () => {
  const seen = new Set();
  for (let i = 0; i < 60; i++) seen.add(screenLaunchArgs('1920_1080', mulberry32(i * 13 + 1))[1]);
  assert.ok(seen.size >= 2, 'window size should vary between profiles');
  assert.ok(WINDOW_FRACTIONS.length >= 2);
});

test('screenLaunchArgs rejects a bad resolution', () => {
  assert.throws(() => screenLaunchArgs('nope'), /bad screen_resolution/);
  assert.throws(() => screenLaunchArgs(''), /bad screen_resolution/);
  assert.throws(() => screenLaunchArgs(undefined), /bad screen_resolution/);
});

test('applyHardwarePreset fills missing fields and never mutates input', () => {
  const preset = WINDOWS_PRESETS[2];
  const fp = {};
  const out = applyHardwarePreset(fp, preset);
  assert.deepEqual(fp, {}, 'input not mutated');
  for (const key of PRESET_FIELDS) assert.deepEqual(out[key], preset[key], `${key} set`);
});

test('applyHardwarePreset lets caller values win', () => {
  const preset = WINDOWS_PRESETS.find((p) => p.key === 'desktop_rtx4060ti');
  const caller = {
    hardware_concurrency: '2',
    webgl_config: { unmasked_vendor: 'Google Inc. (Custom)', unmasked_renderer: 'ANGLE (Custom)' },
  };
  const out = applyHardwarePreset(caller, preset);
  assert.equal(out.hardware_concurrency, '2', 'caller cores kept');
  assert.equal(out.webgl_config.unmasked_renderer, 'ANGLE (Custom)', 'caller GPU kept');
  assert.equal(out.device_memory, '8', 'preset fills the untouched field');
  assert.equal(out.webgl, '2', 'preset fills webgl');
});

test('languagesForCountry is case-insensitive and null on unknown', () => {
  assert.deepEqual(languagesForCountry('vn'), COUNTRY_LANGUAGES.VN);
  assert.deepEqual(languagesForCountry(' US '), COUNTRY_LANGUAGES.US);
  assert.equal(languagesForCountry('ZZ'), null);
  assert.equal(languagesForCountry(undefined), null);
  // no country in the table injects fr-FR on a VN array
  assert.ok(!COUNTRY_LANGUAGES.VN.includes('fr-FR'), 'VN must not carry fr-FR');
});

test('languagesForWrite: one shape ({ language, language_switch, page_language_switch }), API key is `language`', () => {
  const out = languagesForWrite({ language: ['vi-VN', 'vi', 'en-US', 'en'], language_switch: '0', page_language_switch: '1' });
  assert.deepEqual(out, { language: ['vi-VN', 'vi', 'en-US', 'en'], language_switch: '0', page_language_switch: '1' });
  assert.deepEqual(languagesForWrite({ language: ['en-US'] }), { language: ['en-US'] }, 'nothing is filled in silently');
  assert.throws(() => languagesForWrite({ languages: ['en-US'] }), /unknown field "languages"/, 'the old Z/V shape is refused');
  const src = ['en-US', 'en'];
  assert.notEqual(languagesForWrite({ language: src }).language, src, 'returns a copy, not the caller array');
});

test('languagesForWrite rejects bad input before any API call', () => {
  assert.throws(() => languagesForWrite({ language: [] }), /empty/);
  assert.throws(() => languagesForWrite({}), /no language field/);
  assert.throws(() => languagesForWrite({ language: ['en-US', 123] }), /must be a string/);
  assert.throws(() => languagesForWrite({ language: ['en US'] }), /not a valid BCP-47/);
  assert.throws(() => languagesForWrite({ language: ['en-US'], language_switch: 'x' }), /language_switch/);
  assert.throws(() => languagesForWrite({ language: ['en-US'], page_language_switch: 2 }), /page_language_switch/);
});

test('languagesForNewProfile: explicit list wins, then a known country, otherwise COUNTRY_UNKNOWN', () => {
  assert.deepEqual(languagesForNewProfile({ country: 'vn' }), COUNTRY_LANGUAGES.VN);
  assert.notEqual(languagesForNewProfile({ country: 'vn' }), COUNTRY_LANGUAGES.VN, 'a copy');
  assert.deepEqual(languagesForNewProfile({ languages: ['en-SG', 'en'], country: 'vn' }), ['en-SG', 'en']);
  for (const opts of [undefined, {}, { country: '' }, { country: 'ZZ' }, { country: 'SG' }]) {
    assert.throws(() => languagesForNewProfile(opts), (e) => e.code === 'COUNTRY_UNKNOWN', JSON.stringify(opts));
  }
  assert.throws(() => languagesForNewProfile({ languages: [], country: 'vn' }), /empty/);
});

test('the per-country table is clean (no stray French, all tags valid)', () => {
  for (const [code, langs] of Object.entries(COUNTRY_LANGUAGES)) {
    assert.doesNotThrow(() => languagesForWrite({ language: langs }), `${code} tags must be valid`);
    if (code === 'FR' || code === 'CA') continue; // FR has fr-*, CA is officially bilingual
    assert.ok(!langs.some((l) => /^fr\b/i.test(l)), `${code} must not carry a French tag`);
  }
});

test('on this Intel host only Intel gen-12lp machines are drawn; the discrete cards stay listed with weight 0', () => {
  const drawn = WINDOWS_PRESETS.filter((p) => p.weight > 0);
  assert.ok(drawn.length >= 4, 'a few machines');
  for (const p of drawn) {
    assert.equal(p.gpu_vendor, 'intel', p.key);
    assert.equal(p.gpu_arch, 'gen-12lp', p.key);
    // Never the host's own card (Intel Arc 140T, xe-lpg).
    assert.doesNotMatch(p.webgl_config.unmasked_renderer, /Arc\(TM\) 140T|0x00007D51/, p.key);
  }
  assert.ok(new Set(drawn.map((p) => p.form)).size === 2, 'laptops and desktops');
  assert.ok(new Set(drawn.map((p) => p.hardware_concurrency)).size >= 3, 'several core counts');
  for (const key of ['desktop_rtx3060', 'desktop_rtx4060', 'desktop_rtx4060ti', 'gaming_laptop_rtx4060', 'desktop_rx7600']) {
    assert.equal(WINDOWS_PRESETS.find((p) => p.key === key)?.weight, 0, key);
  }
  for (let i = 0; i < 500; i++) assert.equal(pickPreset().gpu_vendor, 'intel');
});
