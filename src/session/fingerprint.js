// Measure a profile's fingerprint inside its browser and turn it into fingerprint_config fields,
// so a recreated profile gets as close as the Local API allows.
//
// Measured 2026-11-14 (#15 vs recreated #18 and TEST #20):
// - webgl:'2' + webgl_config {unmasked_vendor, unmasked_renderer} taken from the probe reproduces
//   the source's WebGL vendor/renderer exactly.
// - canvas / webgl image / audio noise use a per-profile seed that the API cannot read or write:
//   turning noise off gives the real machine values, which also differ. Not transferable.
// - userAgentData.platformVersion (e.g. 13.4.1) has no fingerprint_config field; with a fixed `ua`
//   AdsPower derives it from the UA string (10.15.7) and ignores random_ua. The API session measured
//   the alternative (no `ua`, random_ua {ua_version:["157"], ua_system_version:["Mac OS X 13"]}):
//   platformVersion becomes 13.x with a random minor and the Chrome build is random too, and
//   ua_version only takes a major version. We keep the fixed `ua` (exact UA string and Chrome build);
//   only the recycle-bin restore gives an exact platformVersion.
// - hardware_concurrency only accepts default/2/4/6/8/16/32 in the CLI schema.
import { evaluateInNewTab } from '../adspower/cdp.js';
import { FINGERPRINT_PROBE } from '../adspower/fingerprint-probe.js';

const PROBE_URL = 'https://example.com/'; // neutral https page: secure context, touches no account
const CPU_VALUES = ['2', '4', '6', '8', '16', '32'];
const MEMORY_VALUES = ['2', '4', '6', '8'];

/** Run the probe in an already-open browser (CDP websocket). */
export function probeFingerprint(ws) {
  return evaluateInNewTab(ws, FINGERPRINT_PROBE, { url: PROBE_URL, timeoutMs: 60_000 });
}

/**
 * fingerprint_config fields that reproduce what was measured, plus the list of things that cannot be reproduced.
 * @param {object} fp result of probeFingerprint
 * @returns {{config: object, gaps: string[]}}
 */
export function configFromMeasurement(fp) {
  const config = {};
  // Per-profile values the API cannot read or set. Each MAY differ after a recreate
  // (measured: #15 vs #18 differed in canvas/webglImage/audio; TEST #35 vs #37 in canvas/webglImage/voices).
  const gaps = ['canvas noise seed', 'webgl image noise seed', 'audio noise seed', 'speech voices list'];

  try {
    const gl = JSON.parse(fp.webgl);
    if (gl?.vendor && gl?.renderer) {
      config.webgl = '2';
      config.webgl_config = { unmasked_vendor: gl.vendor, unmasked_renderer: gl.renderer };
    }
  } catch {
    gaps.push('webgl vendor/renderer (not measured)');
  }

  const cpu = String(fp.hardwareConcurrency ?? '');
  if (CPU_VALUES.includes(cpu)) config.hardware_concurrency = cpu;
  else if (cpu) gaps.push(`hardwareConcurrency ${cpu} (API accepts ${CPU_VALUES.join('/')})`);

  const mem = String(fp.deviceMemory ?? '');
  if (MEMORY_VALUES.includes(mem)) config.device_memory = mem;
  else if (mem && mem !== 'null') gaps.push(`deviceMemory ${mem}`);

  try {
    const ua = JSON.parse(fp.uaData);
    if (ua?.platformVersion) gaps.push(`uaData.platformVersion ${ua.platformVersion} (no API field; derived from UA)`);
  } catch {
    // uaData missing: nothing to report
  }
  return { config, gaps };
}
