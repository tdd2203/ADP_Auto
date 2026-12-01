// Windows verify gate for freshly-created NEW profiles. A profile is created WITHOUT startup tabs, its
// browser is opened hidden, the fingerprint probe (fingerprint-probe.js) runs over CDP and the four
// noise seeds are read from the process (noise.js); this module then checks the profile is a coherent,
// non-leaking Windows machine whose noise seeds are unique in the batch. A failing profile is deleted
// and re-created (see scripts/adspower-create-verified.mjs), killing AdsPower's bad random_ua rolls.
//
// Distilled from the reference batch script's `validateProbe`, but ADAPTED FOR WINDOWS. Per check:
//   - Chrome MAJOR version === expected (rule 7: UA === kernel === 155).
//   - architecture === 'x86' AND bitness === '64'.  <-- INVERSION vs the Apple reference, which
//     required 'arm' and KILLED 'x86'. On a real Windows x64 PC navigator.userAgentData reports
//     architecture 'x86' / bitness '64'; 'arm' (ARM Windows, rare) or a '32' bitness is the
//     implausible roll to REJECT here. (The exact value is confirmed by the live calibration run and
//     can be overridden via expectedArch / expectedBitness.)
//   - hardware_concurrency === the preset's core count, so GPU and cores belong to ONE real machine.
//   - deviceMemory === 8 (W3C/Chromium cap; a NEW profile must report 8, not the host's real 16/32).
//   - WebGL unmasked renderer === the preset's pinned Windows GPU string (Intel/NVIDIA/AMD D3D11).
//   - NOISE is on (owner "config E"): each profile carries a canvas / webgl_image / audio seed, so its
//     rendered hashes are not the host's. The SEEDS (stable per profile, read from the browser process)
//     are what we DEDUP on — NOT the probe's canvas hash: on this Windows host GPU-2D canvas readback is
//     non-deterministic even in real Chrome (measured 2026-12-01), so the toDataURL hash wobbles between
//     reads and is not a stable identity.
//   REMOVED vs the reference (Windows GPU-2D non-determinism, measured — not a tamper signal here):
//     the canvas `diff1b === 0` / `sameUrl === true` determinism gate, and the `webgpu === 'apple'`
//     check.

/** architecture / bitness a real Windows x64 machine reports via navigator.userAgentData. */
export const WINDOWS_ARCH = 'x86';
export const WINDOWS_BITNESS = '64';

/** The noise seeds that must exist for a config-E new profile (clientRects is written but unproven). */
export const REQUIRED_NOISE_SEEDS = ['canvas_id', 'webgl_image_id', 'audio_id'];

/** The WebGL unmasked renderer string out of a probe (probe.webgl is a JSON string). null on error. */
export function rendererOf(probe) {
  try {
    const w = typeof probe?.webgl === 'string' ? JSON.parse(probe.webgl) : probe?.webgl;
    return w?.renderer ?? null;
  } catch {
    return null;
  }
}

/** The Chrome major version a probe reports (from the UA string, then the UA-CH full version). */
export function probeChromeMajor(probe) {
  const fromUa = /Chrome\/(\d+)/.exec(String(probe?.userAgent ?? ''))?.[1];
  if (fromUa) return fromUa;
  return /(\d+)/.exec(String(probe?.uaFullVersion ?? ''))?.[1] ?? null;
}

/**
 * Check one probed + seeded profile against its intended Windows preset. Pure (does NOT mutate `seen`).
 * The caller adds a PASSING profile's seeds to `seen` itself, so a failed-and-deleted profile never
 * reserves a seed value.
 *
 * @param {object} args
 * @param {object} args.probe    FINGERPRINT_PROBE output (architecture, bitness, hardwareConcurrency,
 *                               deviceMemory, webgl, userAgent, uaFullVersion, canvas, ...)
 * @param {{canvas_id:number|null, webgl_image_id:number|null, audio_id:number|null, client_rects_id:number|null}} args.seeds
 *                               the four noise seeds read from the running browser (noise.js)
 * @param {import('./hardware-presets.js').HardwarePreset} args.preset the intended machine
 * @param {string|number} args.chromeVersion expected Chrome major (e.g. '155')
 * @param {{canvas:Set<number>, audio:Set<number>}} [args.seen] seeds already taken by PASSED profiles
 * @param {string} [args.expectedArch]    default 'x86'
 * @param {string} [args.expectedBitness] default '64'
 * @returns {{ok:boolean, fails:string[]}} fails is empty on pass
 */
export function verifyWindowsProfile({
  probe, seeds, preset, chromeVersion, seen,
  expectedArch = WINDOWS_ARCH, expectedBitness = WINDOWS_BITNESS,
}) {
  const fails = [];

  const uaMajor = probeChromeMajor(probe);
  if (uaMajor !== String(chromeVersion)) fails.push(`version=${uaMajor}!=${chromeVersion}`);

  if (probe?.architecture !== expectedArch) fails.push(`arch=${JSON.stringify(probe?.architecture)}!=${expectedArch}`);
  if (probe?.bitness !== expectedBitness) fails.push(`bitness=${JSON.stringify(probe?.bitness)}!=${expectedBitness}`);

  if (Number(probe?.hardwareConcurrency) !== Number(preset?.hardware_concurrency)) {
    fails.push(`cores=${probe?.hardwareConcurrency}!=${preset?.hardware_concurrency}`);
  }

  if (Number(probe?.deviceMemory) !== 8) fails.push(`deviceMemory=${probe?.deviceMemory}!=8`);

  const renderer = rendererOf(probe);
  const expectedRenderer = preset?.webgl_config?.unmasked_renderer ?? null;
  if (!renderer || (expectedRenderer && renderer !== expectedRenderer)) {
    fails.push(`renderer=${JSON.stringify(renderer)}!=${JSON.stringify(expectedRenderer)}`);
  }

  for (const key of REQUIRED_NOISE_SEEDS) {
    if (seeds?.[key] === null || seeds?.[key] === undefined) fails.push(`noiseOff(${key})`);
  }

  if (seen) {
    if (seeds?.canvas_id != null && seen.canvas?.has(seeds.canvas_id)) fails.push(`duplicateCanvasSeed(${seeds.canvas_id})`);
    if (seeds?.audio_id != null && seen.audio?.has(seeds.audio_id)) fails.push(`duplicateAudioSeed(${seeds.audio_id})`);
  }

  return { ok: fails.length === 0, fails };
}

/** A fresh dedup set for a batch: { canvas:Set, audio:Set }. Add a PASSED profile's seeds with addSeen. */
export function newSeen() {
  return { canvas: new Set(), audio: new Set() };
}

/** Record a passed profile's seeds so later profiles in the batch dedup against them. */
export function addSeen(seen, seeds) {
  if (seeds?.canvas_id != null) seen.canvas.add(seeds.canvas_id);
  if (seeds?.audio_id != null) seen.audio.add(seeds.audio_id);
  return seen;
}
