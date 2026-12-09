// The fingerprint_config of a NEW profile, as one coherent machine on this host. Single place for
// every default, so the Windows and Mac settings can be read side by side.
//
// Source of each value: the reference CAPTCHA-root-cause guide (2026-11-30, Apple Silicon) and this
// project's own measurements on the Windows host (2026-12-01, scripts/browser/adspower-gate-measure.mjs).
//
//   field                  windows                         mac                       why
//   hardware (GPU, cores,  the preset's                    the preset's              one real machine
//     memory 8, WebGPU)
//   random_ua OS version   left to the CLI (this PC's OS)  the preset's macOS list   chip <-> macOS must match
//   ua / client_hints      AdsPower draws them             createProfile: UA pinned  measured mac 2026-12-03:
//                                                          to the kernel's build,    drawn hints gave x86 on 1 of 6,
//                                                          all 7 hints written       the drawn build never the kernel's
//   screen_resolution      pinned, drawn from the          'none' + stored           owner 2026-12-01 (Windows):
//                          preset's form-factor pool,      --screen-info of a        pinned + stored launch_args
//                          launch_args stored on the       screen of the preset      (screenLaunchArgs) is coherent
//                          profile by createProfile        (macScreenLaunchArgs)     hidden and visible, dpr 1.
//                                                                                    Mac, hidden: a pin gives dpr 1,
//                                                                                    --screen-info dpr 2 (measured)
//   webrtc                 forward                         forward                   owner 2026-12-01
//   canvas / audio         1 (noise)                       0 / 1 (mode clean,        owner 2026-12-06: fewer than 10
//                                                                                    accounts per platform; no noise
//                                                                                    detectable in rounds 21-24
//   webgl_image /          1 / 1 (mode batch)              0 / 0 (mode clean,        rounds 20-24 (2026-12-06): off
//     client_rects                                          noise-modes.js)           removes the WebGL readPixels
//                                                                                    leak; Windows: middle refused
//   speech_switch          0 (computer voices)             0                         the replaced list has no
//                                                                                    local voice (measured win:
//                                                                                    22 voices, 0 local; mac
//                                                                                    reference: fixed 67)
//   PROVISIONAL, owner has not decided (2026-12-01): the next three lines
//   media_devices          1 (noise, count from local)     1                         reference batch mode
//   mac_address_config     model 1 (match)                 model 1                   reference batch mode
//   device_name_switch     1 (mask)                        1                         reference batch mode
//   fonts                  ['all']                         ['all']                   these four were AdsPower's own
//   automatic_timezone     1 (by the proxy's IP)           1                         defaults; sent so a profile does
//   location_switch /      1 / ask                         1 / ask                   not depend on them. Measured win,
//     location                                                                       hidden (2026-12-02, adspower-
//   do_not_track           default (no DNT)                default                   explicit-fields.mjs): same page
//                                                                                    values as without. Mac: reference
//   timezone               a fixed zone of the proxy's country, automatic_timezone 0: owner 2026-12-10. Set by
//                          planNewProfile (new-profile-plan.js); here only when the country is unknown (by IP).
//
// Caller-supplied values always win (tests, noise-mode 'clean', the control profile).
import { applyHardwarePreset, pickScreenResolution } from './hardware-presets.js';
import { assertHostOs, HOST_TRAITS } from '../../platform/index.js';
import { noiseFields, defaultNoiseMode } from './noise-modes.js';

/**
 * @param {object} fp      caller's fingerprint_config (wins over every default)
 * @param {object} preset  the machine (hardware-presets.js)
 * @param {'windows'|'mac'} os host OS
 * @param {() => number} [random] draws the pinned screen; float in [0,1)
 * @returns {object} a new fingerprint_config; `fp` is not mutated
 */
export function newProfileFingerprint(fp = {}, preset, os, random = Math.random) {
  assertHostOs(os);
  const out = applyHardwarePreset(fp, preset);
  const dflt = (key, value) => { if (out[key] === undefined) out[key] = value; };

  // The OS versions this machine really runs (Mac presets). A fixed `ua` makes the API ignore random_ua.
  if (!out.ua && preset?.ua_system_version) {
    out.random_ua = { ua_browser: ['chrome'], ...(out.random_ua ?? {}) };
    if (out.random_ua.ua_system_version === undefined) out.random_ua.ua_system_version = [...preset.ua_system_version];
  }
  dflt('screen_resolution', HOST_TRAITS[os].screen === 'pinned' ? pickScreenResolution(preset, random) : 'none');
  dflt('webrtc', 'forward');
  // Noise mode of a new profile (noise-modes.js): clean on macOS, batch (all on) on Windows. A caller's own fields win.
  for (const [key, value] of Object.entries(noiseFields(defaultNoiseMode(os)))) dflt(key, value);
  dflt('speech_switch', '0');
  // Provisional (owner has not decided): kept as on the verify-gate branch.
  dflt('media_devices', '1');
  dflt('mac_address_config', { model: '1', address: '' });
  dflt('device_name_switch', '1');
  dflt('fonts', ['all']);
  // A caller's own zone or coordinates only count with the by-IP switch off.
  dflt('automatic_timezone', out.timezone === undefined ? '1' : '0');
  dflt('location_switch', out.longitude === undefined && out.latitude === undefined ? '1' : '0');
  dflt('location', 'ask');
  dflt('do_not_track', 'default');
  return out;
}
