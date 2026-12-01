// Coherent Windows hardware presets for NEW profiles, plus an optional per-country language pin.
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
// and (opt-in) pin a clean per-country languages array.
//
// Scope: NEW profiles only (createProfile with no kernel version requested). The recreate-from-bundle
// path keeps the source machine's exact hardware and never calls into here.
//
// Constraints (measured / project rules):
// - device_memory is W3C/Chromium-capped at 8: every preset reports "8" (never higher).
// - the `ads` CLI accepts hardware_concurrency only in {2,4,6,8,16,32}; every preset stays inside it.
//   (Note: 12 — the common 6C/12T mainstream count — is NOT available, so mainstream desktops use 8.)
// - the GPU is pinned via fingerprint_config.webgl = "2" + webgl_config { unmasked_vendor,
//   unmasked_renderer } — the exact shape configFromMeasurement (src/session/fingerprint.js) uses.
// - never sets the kernel or UA (rule 7 stays with createProfile/kernel.js).
//
// Renderer-string format follows the two strings AdsPower generated on this host and the API session
// measured (RTX 2070 "0x00001F14", Intel Arc 140T "0x00007D51"):
//   ANGLE (<vendor>, <model> (0x<8 hex device id>) Direct3D11 vs_5_0 ps_5_0, D3D11)
// The device-id hex of the models below are real PCI ids from public databases, NOT measured on this
// host. The FORMAT is proven; the exact hex is not AdsPower-verified. Spot-check against real AdsPower
// output if exactness matters (see src/adspower/README.md, "Hardware presets").

/** hardware_concurrency values the `ads` CLI create schema accepts. */
export const CPU_VALUES = ['2', '4', '6', '8', '16', '32'];
/** deviceMemory is capped at 8 by the platform; every preset reports this. */
export const DEVICE_MEMORY = '8';

/**
 * @typedef {Object} HardwarePreset
 * @property {string} key    stable id, returned by createProfile as `hardware_preset`
 * @property {string} label  human description
 * @property {number} weight relative share in the weighted draw (0 = never picked)
 * @property {'laptop'|'desktop'} form  machine form factor; decides the screen-resolution pool
 * @property {string} hardware_concurrency one of CPU_VALUES
 * @property {string} device_memory always DEVICE_MEMORY
 * @property {'2'} webgl
 * @property {{unmasked_vendor:string, unmasked_renderer:string}} webgl_config
 */

const angle = (vendor, model, hex) =>
  `ANGLE (${vendor}, ${model} (0x${hex}) Direct3D11 vs_5_0 ps_5_0, D3D11)`;

function makePreset(key, { label, weight, form, cores, vendor, model, hex }) {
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
    hardware_concurrency: cores,
    device_memory: DEVICE_MEMORY,
    webgl: '2',
    webgl_config: {
      unmasked_vendor: `Google Inc. (${vendor})`,
      unmasked_renderer: angle(vendor, model, hex),
    },
  };
}

/**
 * Curated coherent Windows machines. Weights bias the mix toward the commonest real PCs (integrated-
 * GPU laptops), but every machine is internally consistent. Sum of weights is arbitrary.
 * @type {HardwarePreset[]}
 */
// Owner 2026-12-01 ("thiết bị có thể tăng chất lượng lên, đừng đểu quá"): the fleet skews to strong,
// current machines — no weak 4-core/old-iGPU specs. All GPUs are current-gen (NVIDIA 40-series /
// AMD RX 7000), CPUs are 8 or 16 logical cores. NOTE device_memory stays '8': that is the W3C/Chromium
// cap every browser reports (a 16/32 GB PC also reports 8), NOT a cheap spec — raising it would leak
// the real machine, so RAM "quality" is bounded by the platform, not by this table.
export const WINDOWS_PRESETS = [
  // Modern thin-and-light laptop (integrated) — the floor of the fleet, still an 8-thread CPU.
  makePreset('ultrabook_iris_xe', {
    label: 'Ultrabook · Intel Iris Xe Graphics', weight: 2, form: 'laptop', cores: '8',
    vendor: 'Intel', model: 'Intel(R) Iris(R) Xe Graphics', hex: '00009A49',
  }),
  // Current gaming laptop (discrete).
  makePreset('gaming_laptop_rtx4060', {
    label: 'Gaming laptop · NVIDIA GeForce RTX 4060 Laptop GPU', weight: 2, form: 'laptop', cores: '16',
    vendor: 'NVIDIA', model: 'NVIDIA GeForce RTX 4060 Laptop GPU', hex: '000028E0',
  }),
  // Mid-to-high current-gen desktops.
  makePreset('desktop_rtx4060ti', {
    label: 'Desktop · NVIDIA GeForce RTX 4060 Ti', weight: 3, form: 'desktop', cores: '16',
    vendor: 'NVIDIA', model: 'NVIDIA GeForce RTX 4060 Ti', hex: '00002803',
  }),
  makePreset('desktop_rtx4070', {
    label: 'Desktop · NVIDIA GeForce RTX 4070', weight: 3, form: 'desktop', cores: '16',
    vendor: 'NVIDIA', model: 'NVIDIA GeForce RTX 4070', hex: '00002786',
  }),
  makePreset('desktop_rtx4080', {
    // High-end GPU -> high-end CPU: 32 logical cores (i9-13900K / Ryzen 9 7950X), not a mid 16, so the
    // GPU and core count stay coherent (owner 2026-12-01: upgrade but keep the parameters consistent).
    label: 'High-end desktop · NVIDIA GeForce RTX 4080', weight: 2, form: 'desktop', cores: '32',
    vendor: 'NVIDIA', model: 'NVIDIA GeForce RTX 4080', hex: '00002704',
  }),
  makePreset('desktop_rx7800xt', {
    label: 'AMD desktop · Radeon RX 7800 XT', weight: 2, form: 'desktop', cores: '16',
    vendor: 'AMD', model: 'AMD Radeon RX 7800 XT', hex: '0000747E',
  }),
];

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
  let assigned = quotas.reduce((s, q) => s + q.base, 0);
  quotas.sort((a, b) => b.rem - a.rem);
  for (let i = 0; assigned < n; i++, assigned++) quotas[i % quotas.length].base++;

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

// ---- per-country language pin (opt-in) ------------------------------------------------------
//
// Measured 2026-12-01: a language pin merged into fingerprint_config before create did not take effect
// (navigator.languages kept AdsPower's IP-derived value, e.g. the injected "vi-VN,vi,fr-FR,fr,en-US,en"
// on a VN proxy). The robust, owner-approved route ("Fix fr-FR qua API", 2026-12-01) is the direct
// Local-API update AFTER create — AdsPower.writeLanguages (index.js), the same path as the noise seeds.
// NOTE the AdsPower field is `language` (singular) with language_switch:'0'; `languages` (plural) is
// ignored. This module owns only the per-country table and the pure validator (languageFields); the
// write and the createProfile wiring live in index.js.
//
// OPT-IN, off by default: createProfile(params, { country } | { languages }) pins; with neither given,
// the language fields are left alone (never guessed). OPEN QUESTION still unsolved: getting the proxy
// country reliably at create time (createProfile is not given it; the API returns no resolved country
// when proxy_detection is off) — so the caller passes `country`.

/** Clean navigator.languages per country. Primary locale + plain language + English fallback. */
export const COUNTRY_LANGUAGES = {
  VN: ['vi-VN', 'vi', 'en-US', 'en'],
  US: ['en-US', 'en'],
  GB: ['en-GB', 'en-US', 'en'],
  CA: ['en-CA', 'fr-CA', 'en-US', 'en'],
  AU: ['en-AU', 'en-US', 'en'],
  FR: ['fr-FR', 'fr', 'en-US', 'en'],
  DE: ['de-DE', 'de', 'en-US', 'en'],
  ES: ['es-ES', 'es', 'en-US', 'en'],
  IT: ['it-IT', 'it', 'en-US', 'en'],
  NL: ['nl-NL', 'nl', 'en-US', 'en'],
  JP: ['ja-JP', 'ja', 'en-US', 'en'],
  KR: ['ko-KR', 'ko', 'en-US', 'en'],
  TH: ['th-TH', 'th', 'en-US', 'en'],
  ID: ['id-ID', 'id', 'en-US', 'en'],
  PH: ['en-PH', 'fil-PH', 'fil', 'en-US', 'en'],
  BR: ['pt-BR', 'pt', 'en-US', 'en'],
  RU: ['ru-RU', 'ru', 'en-US', 'en'],
  IN: ['en-IN', 'hi-IN', 'hi', 'en-US', 'en'],
};

/**
 * The clean languages array for a country code, or null when the country is unknown. Pure.
 * @param {string} country ISO-3166 alpha-2 (case-insensitive)
 * @returns {string[]|null}
 */
export function languagesForCountry(country) {
  const code = String(country ?? '').trim().toUpperCase();
  return COUNTRY_LANGUAGES[code] ?? null;
}

/** A BCP-47-ish language tag: a 2-3 letter primary subtag plus optional subtags. Lenient on purpose. */
const LANG_TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/;

/**
 * Validate and build the fingerprint_config language fields for the direct Local-API update
 * (AdsPower.writeLanguages). Pure; throws before any API call on bad input.
 *
 * NOTE the AdsPower field is `language` (singular); `languages` (plural, the JS navigator property) is
 * ignored by the API (measured 2026-12-01: sending `languages` left navigator.languages at en-US,en).
 * The input param is `languages` for readability; the output key is `language`.
 * @param {{languages:string[], language_switch?:'0'|'1', page_language_switch?:'0'|'1'}} fields
 *   languages: a non-empty array of BCP-47-ish tags. `language_switch` defaults to '0' — don't derive
 *   the language from the IP, which is exactly what stops the fr-FR injection — and page_language_switch
 *   to '1' (match the UI language to the list).
 * @returns {{language:string[], language_switch:'0'|'1', page_language_switch:'0'|'1'}}
 */
export function languageFields({ languages, language_switch = '0', page_language_switch = '1' } = {}) {
  if (!Array.isArray(languages) || !languages.length) {
    throw new Error('languageFields: `languages` must be a non-empty array of BCP-47 tags');
  }
  const bad = languages.filter((t) => typeof t !== 'string' || !LANG_TAG.test(t));
  if (bad.length) throw new Error(`languageFields: invalid language tag(s): ${bad.join(', ')}`);
  for (const [k, v] of [['language_switch', language_switch], ['page_language_switch', page_language_switch]]) {
    if (v !== '0' && v !== '1') throw new Error(`languageFields: ${k} must be "0" or "1", got ${JSON.stringify(v)}`);
  }
  return { language: [...languages], language_switch, page_language_switch };
}
