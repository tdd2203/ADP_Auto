// Coherent hardware presets for NEW profiles (Mac machines: src/platform/mac-presets.js), their screen
// resolution and the launch args of a shown window. Languages: languages.js.
//
// Why (measured 2026-12-01, 3 TEST profiles, Chrome 155, hidden, VN test proxy):
// - AdsPower draws the WebGL renderer (GPU) and `hardware_concurrency` (CPU logical cores)
//   INDEPENDENTLY, so a new profile came out with WebGL "NVIDIA GeForce RTX 2070" and only 4 cores —
//   an impossible machine (an RTX 2070 rig does not ship with 4 threads). A site that cross-checks
//   GPU against core count sees a combination no real PC has.
// - On a VN proxy `navigator.languages` was "vi-VN,vi,fr-FR,fr,en-US,en": fr-FR is injected and does
//   not match the IP/timezone.
//
// Fix: pick ONE archetype (GPU <-> plausible core count) per new profile and pin all of it together,
// and pin a clean per-country languages array (languages.js).
//
// Scope: NEW profiles only (createProfile with no kernel version requested). The recreate-from-bundle
// path keeps the source machine's exact hardware and never calls into here.
//
// Constraints (measured / project rules):
// - device_memory: every WINDOWS preset reports "8" (unchanged). Chromium 155 itself clamps desktop deviceMemory to
//   32, not 8, and AdsPower took 16 and 32 on a Mac (measured 2026-12-03); the Mac presets carry 16 / 32
//   (mac-presets.js). What a real Windows Chrome 155 reports has not been measured.
// - hardware_concurrency: AdsPower accepts 2,3,4,6,8,10,12,16,20,24,32,64 (measured 2026-12-01: 10, 12
//   and 24 created and read back as navigator.hardwareConcurrency; 14 refused with exactly that list).
//   The CLI's own reference page still lists only 2/4/6/8/16/32 - it is out of date.
// - the GPU is pinned via fingerprint_config.webgl = "2" + webgl_config { unmasked_vendor,
//   unmasked_renderer } — the exact shape configFromMeasurement (src/browser/session/fingerprint.js) uses.
// - never sets the kernel or UA (rule 7 stays with createProfile/kernel.js).
//
// Renderer-string format follows the two strings AdsPower generated on this host and the API session
// measured (RTX 2070 "0x00001F14", Intel Arc 140T "0x00007D51"):
//   ANGLE (<vendor>, <model> (0x<8 hex device id>) Direct3D11 vs_5_0 ps_5_0, D3D11)
// The device-id hex of the models below are real PCI ids from public databases, NOT measured on this
// host. The FORMAT is proven; the exact hex is not AdsPower-verified. Spot-check against real AdsPower
// output if exactness matters (see src/browser/adspower/README.md, "Hardware presets").

import { MAC_PRESETS, macPresetsForChip, hostGpuChip, hostFormFactor, hostGpuVendor, detectHostOs } from '../../platform/index.js';
import { learnedHostGpuFamily } from './host-gpu-family.js';

export { MAC_PRESETS };

/** hardware_concurrency values AdsPower accepts (the API's own error message, measured 2026-12-01). */
export const CPU_VALUES = ['2', '3', '4', '6', '8', '10', '12', '16', '20', '24', '32', '64'];
/** device_memory of every Windows preset. */
export const DEVICE_MEMORY = '8';

/**
 * @typedef {Object} HardwarePreset
 * @property {string} key    stable id, returned by createProfile as `hardware_preset`
 * @property {string} label  human description
 * @property {number} weight relative share in the weighted draw (0 = never picked)
 * @property {'laptop'|'desktop'} form  machine form factor; decides the screen-resolution pool
 * @property {'windows'|'mac'} os
 * @property {string} gpu_vendor what the WebGPU adapter must report (adapter.info.vendor)
 * @property {string} [gpu_arch] same for adapter.info.architecture; only where measured
 * @property {string} hardware_concurrency one of CPU_VALUES
 * @property {string} device_memory DEVICE_MEMORY on Windows; '16' or '32' on Mac
 * @property {'2'} webgl
 * @property {{unmasked_vendor:string, unmasked_renderer:string, webgpu:{webgpu_switch:'1'}}} webgl_config
 */

const angle = (vendor, model, hex) =>
  `ANGLE (${vendor}, ${model} (0x${hex}) Direct3D11 vs_5_0 ps_5_0, D3D11)`;

/**
 * What a page reads about a GPU beyond its label, per vendor, on Chrome 155+ / Windows (D3D12 WebGPU, ANGLE D3D11
 * WebGL). Everything else measured (every WebGPU limit, the WGSL language features, the preferred canvas format, the
 * WebGL maxima and precisions) is the same for NVIDIA, AMD and Intel desktop GPUs: Dawn rounds limits to tiers and
 * ANGLE reports D3D11 feature-level constants (Dawn src/dawn/native/Limits.cpp, d3d12/PhysicalDeviceD3D12.cpp; ANGLE
 * src/libANGLE/renderer/d3d/d3d11/renderer11_utils.cpp).
 *
 * SunBrowser (AdsPower's Chrome) replaces only adapter.info vendor and architecture: its chrome.dll has exactly two
 * WebGPU keys, "GPUAdapterInfo.vendor" and "GPUAdapterInfo.architecture" (checked 2026-12-02, 155.0.8059.40). The values
 * below therefore always come from the REAL adapter, and a profile is coherent only when its claimed card belongs to
 * the vendor whose values the host really has.
 *
 *   intel  subgroup 8 / 32   measured on this host (Arc 140T, Chrome 158 and SunBrowser 155); min 8 on gen-12lp too
 *                            (Dawn commit e0d7445, 2024-12-04)
 *   nvidia subgroup 32 / 32  inferred from NVIDIA's fixed wave size 32 (Dawn uses D3D12 WaveLaneCountMin/Max); no
 *                            public Chrome dump found
 *   amd    subgroup 32 / 64  inferred from RDNA wave32/wave64; no public Chrome dump found
 *   WebGL MAX_VERTEX_UNIFORM_VECTORS: 4095 on NVIDIA (ANGLE D3D11 reserves one register there), 4096 on the others
 *   (ANGLE source; web3dsurvey Windows: >=4095 on 100 %, >=4096 on 69 % of reports).
 */
export const GPU_FAMILY_CAPS = Object.freeze({
  intel: Object.freeze({ subgroup_min: 8, subgroup_max: 32, webgl_max_vertex_uniform_vectors: 4096 }),
  nvidia: Object.freeze({ subgroup_min: 32, subgroup_max: 32, webgl_max_vertex_uniform_vectors: 4095 }),
  amd: Object.freeze({ subgroup_min: 32, subgroup_max: 64, webgl_max_vertex_uniform_vectors: 4096 }),
});

export function makePreset(key, { label, weight, form, cores, vendor, model, hex, arch }) {
  if (!CPU_VALUES.includes(cores)) {
    throw new Error(`hardware preset ${key}: hardware_concurrency ${cores} is not one of ${CPU_VALUES.join('/')}`);
  }
  if (form !== 'laptop' && form !== 'desktop') {
    throw new Error(`hardware preset ${key}: form must be 'laptop' or 'desktop', got ${JSON.stringify(form)}`);
  }
  return {
    key,
    label,
    weight,
    form,
    os: 'windows',
    // What the WebGPU adapter must report for this GPU (adapter.info.vendor), so WebGL and WebGPU
    // describe the same card.
    gpu_vendor: vendor.toLowerCase(),
    // adapter.info.architecture AdsPower reports for this card; only where measured (2026-12-01).
    ...(arch ? { gpu_arch: arch } : {}),
    // What the real adapter of this vendor reports beyond the label (GPU_FAMILY_CAPS); the gate compares it.
    gpu_caps: GPU_FAMILY_CAPS[vendor.toLowerCase()] ?? null,
    hardware_concurrency: cores,
    device_memory: DEVICE_MEMORY,
    webgl: '2',
    webgl_config: {
      unmasked_vendor: `Google Inc. (${vendor})`,
      unmasked_renderer: angle(vendor, model, hex),
      // '1' = WebGPU follows the WebGL strings. AdsPower's default does the same; sent so a profile does not
      // depend on it. Measured 2026-12-02 (TEST, 155, hidden, six presets, two profiles each way): adapter vendor /
      // architecture (page and worker), limits, features and the gate are the same with and without it.
      webgpu: { webgpu_switch: '1' },
    },
  };
}

/**
 * Curated coherent Windows machines. Weights bias the mix toward the commonest real PCs (integrated-
 * GPU laptops), but every machine is internally consistent. Sum of weights is arbitrary.
 * @type {HardwarePreset[]}
 */
// Owner 2026-12-01: NOT too cheap ("đừng đểu quá") but also NOT too high-end ("máy tầm trung thôi là
// được đừng cao quá") — a MID-RANGE fleet. No weak 4-core/old-iGPU specs, and no flagship 4080/32-core
// builds: mainstream 1080p/1440p gaming GPUs (RTX 3060 / 4060 / 4060 Ti, RX 7600) with 8–16 logical
// cores, plus a decent ultrabook as the floor. GPU<->cores stay coherent ("rà tính hợp lý"). NOTE
// device_memory stays '8' on Windows until a real Windows Chrome 155 is measured (older Chrome capped it at 8;
// Chromium 155 clamps desktop values to 32).
// `arch` = the WebGPU architecture, set only where it was measured; the gate then checks vendor AND
// architecture (vendor only on a preset without it). All six were measured on this host 2026-12-01, Chrome
// 155, hidden (gate-measure-20261201-170951, create-verified-hidden-20261201-170025 / -170156): Iris Xe,
// RTX 3060, 4060, 4060 Ti and RX 7600 on two or more profiles, the RTX 4060 Laptop on one.
// 2026-12-02 (OWNER DECISION PENDING before merge): only Intel gen-12lp machines are drawn on this host.
// AdsPower replaces only the WebGPU vendor / architecture label (GPU_FAMILY_CAPS); subgroup sizes, features, limits
// and the WebGL maxima stay the real Intel Arc 140T's. Measured on 13 + 6 TEST profiles (Chrome 155, hidden,
// gpu-surface-ads-20261202-110013 / -110305): every one of the six old presets showed subgroup 8/32 and WebGL
// MAX_VERTEX_UNIFORM_VECTORS 4096, so the RTX and RX presets contradict their own card (NVIDIA 32/32 and 4095,
// AMD 32/64) and the gate (gpuCaps) rejects them. They stay in the list with weight 0: a rebuild or an old report can
// still name them, a new profile is never one. On a host with an NVIDIA or AMD GPU the weights would have to be
// turned around; that is not measured.
// 2026-12-10: done automatically (presetsForOs -> windowsPresetsForVendor): on a host whose GPU family is NVIDIA or AMD
// (measured by the gate, else the PCI vendor) only that vendor's presets are drawn, with equal weights while theirs are
// 0. The NVIDIA / AMD GPU_FAMILY_CAPS are inferred, not measured on a real NVIDIA / AMD host.
// The Intel machines below: AdsPower labels each of them gen-12lp (measured, 2026-12-02), their real capabilities
// (Intel subgroup 8/32, 4096) are what this host shows, and none is the host's own model (Arc 140T, xe-lpg). Thread
// counts are those of the CPUs these iGPUs ship with; all are on AdsPower's accepted list. Device ids: public PCI ids.
export const WINDOWS_PRESETS = [
  // Thin-and-light laptops (Iris Xe: Tiger Lake i5-1135G7 8 threads, Alder Lake-P i5-1240P / i7-1260P 16 threads,
  // Raptor Lake-U i5-1335U 12 threads).
  makePreset('ultrabook_iris_xe', {
    label: 'Ultrabook · Intel Iris Xe Graphics (Tiger Lake)', weight: 2, form: 'laptop', cores: '8',
    vendor: 'Intel', model: 'Intel(R) Iris(R) Xe Graphics', hex: '00009A49', arch: 'gen-12lp',
  }),
  makePreset('laptop_iris_xe_adl', {
    label: 'Laptop · Intel Iris Xe Graphics (Alder Lake-P)', weight: 3, form: 'laptop', cores: '16',
    vendor: 'Intel', model: 'Intel(R) Iris(R) Xe Graphics', hex: '000046A6', arch: 'gen-12lp',
  }),
  makePreset('laptop_iris_xe_rpl', {
    label: 'Laptop · Intel Iris Xe Graphics (Raptor Lake-U)', weight: 2, form: 'laptop', cores: '12',
    vendor: 'Intel', model: 'Intel(R) Iris(R) Xe Graphics', hex: '0000A7A1', arch: 'gen-12lp',
  }),
  // Office / mid desktops without a graphics card (UHD 770: Alder Lake-S i5-12500 12 threads, Raptor Lake-S
  // i5-13500 20 threads).
  makePreset('desktop_uhd770_adl', {
    label: 'Desktop · Intel UHD Graphics 770 (Alder Lake-S)', weight: 2, form: 'desktop', cores: '12',
    vendor: 'Intel', model: 'Intel(R) UHD Graphics 770', hex: '00004680', arch: 'gen-12lp',
  }),
  makePreset('desktop_uhd770_rpl', {
    label: 'Desktop · Intel UHD Graphics 770 (Raptor Lake-S)', weight: 2, form: 'desktop', cores: '20',
    vendor: 'Intel', model: 'Intel(R) UHD Graphics 770', hex: '0000A780', arch: 'gen-12lp',
  }),
  // Weight 0 on this Intel host (gpuCaps): kept for rebuilds and old reports.
  makePreset('gaming_laptop_rtx4060', {
    label: 'Gaming laptop · NVIDIA GeForce RTX 4060 Laptop GPU', weight: 0, form: 'laptop', cores: '16',
    vendor: 'NVIDIA', model: 'NVIDIA GeForce RTX 4060 Laptop GPU', hex: '000028E0', arch: 'lovelace',
  }),
  makePreset('desktop_rtx3060', {
    label: 'Mid desktop · NVIDIA GeForce RTX 3060', weight: 0, form: 'desktop', cores: '8',
    vendor: 'NVIDIA', model: 'NVIDIA GeForce RTX 3060', hex: '00002503', arch: 'ampere',
  }),
  makePreset('desktop_rtx4060', {
    label: 'Mid desktop · NVIDIA GeForce RTX 4060', weight: 0, form: 'desktop', cores: '16',
    vendor: 'NVIDIA', model: 'NVIDIA GeForce RTX 4060', hex: '00002882', arch: 'lovelace',
  }),
  makePreset('desktop_rtx4060ti', {
    label: 'Upper-mid desktop · NVIDIA GeForce RTX 4060 Ti', weight: 0, form: 'desktop', cores: '16',
    vendor: 'NVIDIA', model: 'NVIDIA GeForce RTX 4060 Ti', hex: '00002803', arch: 'lovelace',
  }),
  makePreset('desktop_rx7600', {
    label: 'Mid AMD desktop · Radeon RX 7600', weight: 0, form: 'desktop', cores: '16',
    vendor: 'AMD', model: 'AMD Radeon RX 7600', hex: '00007480', arch: 'rdna-3',
  }),
];

for (const p of MAC_PRESETS) {
  if (!CPU_VALUES.includes(p.hardware_concurrency)) throw new Error(`mac preset ${p.key}: hardware_concurrency ${p.hardware_concurrency} is not accepted by AdsPower`);
}

/**
 * The Windows table narrowed to one GPU vendor: the presets of that vendor keep their weights when any is above 0,
 * otherwise each of them gets weight 1; every other preset gets weight 0 and stays in the list (a rebuild or an old
 * report can still name it). No vendor, or a vendor no preset has: the table unchanged. The table itself is returned
 * when no weight changes (an Intel host today).
 * @param {string|null} vendor 'intel' | 'nvidia' | 'amd'
 * @param {HardwarePreset[]} [presets]
 * @returns {HardwarePreset[]}
 */
export function windowsPresetsForVendor(vendor, presets = WINDOWS_PRESETS) {
  if (!vendor) return presets;
  const own = presets.filter((p) => p.gpu_vendor === vendor);
  if (!own.length) return presets;
  const keepWeights = own.some((p) => p.weight > 0);
  const weightOf = (p) => (p.gpu_vendor !== vendor ? 0 : keepWeights ? p.weight : 1);
  const out = presets.map((p) => (weightOf(p) === p.weight ? p : { ...p, weight: weightOf(p) }));
  return out.every((p, i) => p === presets[i]) ? presets : out;
}

/**
 * The GPU vendor family new Windows profiles of THIS computer must claim, or null (keep the table as it is):
 * the family the gate measured here (host-gpu-family.js) first, else the one PCI vendor of the display adapters
 * (src/platform/gpu-vendor.js). null off a Windows host (unit tests on a Mac, a preview of the other OS), and null
 * under `node --test` (NODE_TEST_CONTEXT), so the unit tests give the same result on an Intel, NVIDIA or AMD PC;
 * a test that wants a vendor passes presetsForOs(os, { hostVendor }).
 * @returns {string|null}
 */
export function hostWindowsGpuFamily() {
  if (process.env.NODE_TEST_CONTEXT) return null;
  try {
    if (detectHostOs() !== 'windows') return null;
  } catch {
    return null;
  }
  return learnedHostGpuFamily() ?? hostGpuVendor();
}

/**
 * The presets a host OS may draw from: Windows machines on a Windows host, Apple Silicon Macs on a Mac
 * host. On a Mac only the presets of the host's own GPU chip keep their weight (AdsPower replaces the GPU label,
 * never the GPU), and of those only the machines of the host's form factor (macPresetsForChip); the others stay in
 * the list with weight 0, so a rebuild or an old report can still name them. On Windows, for the same reason, only
 * the presets of the host's GPU vendor keep a weight (windowsPresetsForVendor).
 * @param {'windows'|'mac'} os
 * @param {{hostChip?:string|null, hostForm?:'laptop'|'desktop'|null, hostVendor?:string|null}} [opts] hostChip / hostForm:
 *        Mac only; default: both measured on this computer (null off a Mac). Without a chip: the table as it is.
 *        hostVendor: Windows only; default hostWindowsGpuFamily(). null: the table as it is
 * @returns {HardwarePreset[]}
 */
export function presetsForOs(os, { hostChip, hostForm, hostVendor } = {}) {
  if (os === 'windows') return windowsPresetsForVendor(hostVendor === undefined ? hostWindowsGpuFamily() : hostVendor);
  if (os === 'mac') {
    const chip = hostChip === undefined ? hostGpuChip() : hostChip;
    return chip ? macPresetsForChip(chip, hostForm === undefined ? hostFormFactor() : hostForm) : MAC_PRESETS;
  }
  throw new Error(`presetsForOs: unknown OS ${JSON.stringify(os)}`);
}

/**
 * Pick one preset by weight (independent weighted random). Pure apart from `random`.
 *
 * Deliberately NOT balanced across profiles (unlike the kernel share-draw in kernel.js): each new
 * profile is an independent machine, and a fixed cross-profile ratio would itself be a detectable
 * pattern. Variety is the goal; the weights only bias which machines are common.
 * @param {HardwarePreset[]} [presets]
 * @param {() => number} [random] returns a float in [0,1); default Math.random
 * @returns {HardwarePreset}
 */
export function pickPreset(presets = WINDOWS_PRESETS, random = Math.random) {
  const pool = presets.filter((p) => p.weight > 0);
  if (!pool.length) throw new Error('no hardware preset has a weight above 0');
  const total = pool.reduce((s, p) => s + p.weight, 0);
  let r = random() * total;
  for (const p of pool) {
    r -= p.weight;
    if (r < 0) return p;
  }
  return pool[pool.length - 1]; // float rounding fallback
}

/**
 * Plan `count` coherent Windows machines with NO two ADJACENT profiles sharing the same preset
 * (GPU + core count), distilled from the reference batch script's `generateHardwarePlan`:
 * largest-remainder quotas by weight (so the batch's mix is exact), then a greedy anti-adjacent
 * scheduler. Unlike pickPreset's independent per-profile draw, this is for creating a BATCH in one
 * run: it both holds the per-weight mix and removes the one cross-profile tell a random draw leaves —
 * the same machine appearing twice back-to-back on one host. Pure apart from `random`.
 *
 * Adjacency is avoided whenever feasible; with a single weighted preset and count > 1 it is
 * impossible and the plan repeats (documented limit, not an error).
 * @param {number} count how many profiles to plan (a positive integer)
 * @param {{presets?:HardwarePreset[], random?:() => number}} [opts] random: float in [0,1), default Math.random
 * @returns {HardwarePreset[]} length === count, each item one of `presets`
 */
export function generateHardwarePlan(count, { presets = WINDOWS_PRESETS, random = Math.random } = {}) {
  const n = Math.floor(count);
  if (!Number.isFinite(n) || n < 1) {
    throw new Error(`generateHardwarePlan: count must be a positive integer, got ${JSON.stringify(count)}`);
  }
  const pool = presets.filter((p) => p.weight > 0);
  if (!pool.length) throw new Error('generateHardwarePlan: no hardware preset has a weight above 0');
  const totalWeight = pool.reduce((s, p) => s + p.weight, 0);

  // 1. Largest-remainder quotas: floor each share, then hand out the leftover to the biggest remainders
  //    so the per-weight mix is exact for this batch (sum of quotas === n).
  const quotas = pool.map((p) => {
    const exact = (n * p.weight) / totalWeight;
    const base = Math.floor(exact);
    return { preset: p, base, rem: exact - base };
  });
  // The leftover places go to presets drawn at random in proportion to their remainder, each at most
  // once. (Handing them to the largest remainders in a fixed order, as the reference does, makes a
  // 1-profile plan return the SAME machine every run - measured 2026-12-01: five single-row runs, five
  // times office_intel_uhd.) Every preset still ends within one place of its exact share.
  let assigned = quotas.reduce((s, q) => s + q.base, 0);
  const open = quotas.filter((q) => q.rem > 0);
  while (assigned < n && open.length) {
    let r = random() * open.reduce((s, q) => s + q.rem, 0);
    let pick = open.length - 1;
    for (let i = 0; i < open.length; i++) {
      r -= open[i].rem;
      if (r < 0) { pick = i; break; }
    }
    open.splice(pick, 1)[0].base++;
    assigned++;
  }

  // 2. Greedy anti-adjacent scheduler keyed by preset.key (GPU + cores): prefer a bucket different from
  //    the previous one; if a bucket holds at least half of what is left, place it now or it would be
  //    forced adjacent later; otherwise weighted-random by remaining quota.
  const buckets = quotas.filter((q) => q.base > 0).map((q) => ({ preset: q.preset, remaining: q.base }));
  const plan = [];
  let prevKey = '';
  while (plan.length < n) {
    const remainingTotal = n - plan.length;
    const differ = buckets.filter((b) => b.remaining > 0 && b.preset.key !== prevKey);
    const avail = (differ.length ? differ : buckets.filter((b) => b.remaining > 0)).sort((a, b) => b.remaining - a.remaining);
    let chosen;
    if (avail[0].remaining * 2 >= remainingTotal) {
      chosen = avail[0];
    } else {
      let r = random() * avail.reduce((s, b) => s + b.remaining, 0);
      chosen = avail[avail.length - 1];
      for (const b of avail) {
        r -= b.remaining;
        if (r <= 0) { chosen = b; break; }
      }
    }
    plan.push(chosen.preset);
    chosen.remaining--;
    prevKey = chosen.preset.key;
  }
  return plan;
}

/** fingerprint_config fields a hardware preset sets. */
export const PRESET_FIELDS = ['hardware_concurrency', 'device_memory', 'webgl', 'webgl_config'];

/**
 * Merge a preset's hardware fields into a fingerprint_config WITHOUT overriding anything the caller
 * already set (caller values win, so tests and the recreate path can still force specifics). Pure;
 * returns a new object and never mutates `fp`. Touches only PRESET_FIELDS — never kernel, UA or
 * language fields.
 * @param {object} fp caller's fingerprint_config
 * @param {HardwarePreset} preset
 * @returns {object}
 */
export function applyHardwarePreset(fp = {}, preset) {
  const out = { ...fp };
  for (const key of PRESET_FIELDS) {
    if (out[key] === undefined) out[key] = preset[key];
  }
  return out;
}

// ---- screen resolution per machine form -----------------------------------------------------
//
// Why (measured 2026-12-01): with fingerprint_config.screen_resolution left at its default 'none'
// ("follow computer") an API profile opened HIDDEN reports screen 800x600 — a headless/automation
// tell. The `ads` CLI DOES forward screen_resolution (measured: '1920_1080' came out 1920x1080 even
// hidden), so each new profile is pinned to a realistic resolution. It is drawn from a pool that fits
// the preset's form factor (one real machine's screen), and NOT fixed across profiles — a single
// shared resolution would itself correlate profiles on one host. Format is AdsPower's '<w>_<h>'.
// 1920x1080 is weighted highest in both pools (the commonest real desktop/laptop resolution).

/** Realistic screen-resolution pools (AdsPower '<w>_<h>'), weighted toward 1920x1080. */
export const LAPTOP_SCREENS = [
  { res: '1920_1080', weight: 5 },
  { res: '1366_768', weight: 3 },
  { res: '1536_864', weight: 2 },
];
export const DESKTOP_SCREENS = [
  { res: '1920_1080', weight: 3 },
  { res: '2560_1440', weight: 2 },
];

/** The screen pool for a preset's form factor (laptop by default). */
export function screenPoolFor(preset) {
  return preset?.form === 'desktop' ? DESKTOP_SCREENS : LAPTOP_SCREENS;
}

/**
 * Pick one screen resolution for a preset, weighted toward 1920x1080. Pure apart from `random`.
 * @param {HardwarePreset} preset
 * @param {() => number} [random] float in [0,1); default Math.random
 * @returns {string} AdsPower screen_resolution, e.g. '1920_1080'
 */
export function pickScreenResolution(preset, random = Math.random) {
  const pool = screenPoolFor(preset);
  const total = pool.reduce((s, p) => s + p.weight, 0);
  let r = random() * total;
  for (const p of pool) {
    r -= p.weight;
    if (r < 0) return p.res;
  }
  return pool[pool.length - 1].res; // float rounding fallback
}

// ---- launch args for a SHOWN window (screen coherence) --------------------------------------
//
// Measured 2026-12-01 (TEST, Chrome 155, WINDOW SHOWN, host 2880x1800 @125%, screen_resolution
// 1920_1080): opening shown at the host's 125% scale made JS screen (1536x864, dpr 1.25) disagree with
// CSS device-width/height (1920x1080) and the outer window (1906x1073) was larger than the screen — three
// detectable mismatches. Opening with --force-device-scale-factor=1 (dpr 1, so JS screen == CSS device ==
// the pinned resolution) AND --window-size smaller than the avail area (outer <= avail) made everything
// coherent; a 1.5 factor stayed mismatched, only 1 matched. Hidden windows are already coherent, so the
// hidden verify gate does not see this — a SHOWN profile needs these args. The window size varies per
// profile (a single shared size across profiles on one host would itself correlate them).

/** Window-size fractions of the screen resolution; each keeps outer well under avail. Varied per profile. */
export const WINDOW_FRACTIONS = [0.60, 0.66, 0.72, 0.78];

/**
 * Launch args that make a SHOWN window coherent for a profile pinned to `screenResolution`
 * (AdsPower '<w>_<h>'): force device scale 1 (dpr 1, JS screen == CSS device) and a --window-size
 * smaller than the screen (outer <= avail), drawn from WINDOW_FRACTIONS so it varies per profile. Pure
 * apart from `random`. The width/height are always strictly below the screen, so outer <= avail holds.
 * @param {string} screenResolution e.g. '1920_1080'
 * @param {() => number} [random] float in [0,1); default Math.random
 * @returns {string[]} ['--force-device-scale-factor=1', '--window-size=W,H']
 */
export function screenLaunchArgs(screenResolution, random = Math.random) {
  const m = /^(\d{3,4})_(\d{3,4})$/.exec(String(screenResolution ?? ''));
  if (!m) throw new Error(`screenLaunchArgs: bad screen_resolution ${JSON.stringify(screenResolution)} (want '<w>_<h>')`);
  const W = Number(m[1]);
  const H = Number(m[2]);
  const frac = WINDOW_FRACTIONS[Math.min(WINDOW_FRACTIONS.length - 1, Math.floor(random() * WINDOW_FRACTIONS.length))];
  const w = Math.round((W * frac) / 2) * 2;
  const h = Math.round((H * frac) / 2) * 2;
  return ['--force-device-scale-factor=1', `--window-size=${w},${h}`];
}
