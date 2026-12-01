// The fingerprint_config of a NEW profile, as one coherent machine on this host. Single place for
// every default, so the Windows and Mac settings can be read side by side.
//
// Source of each value: the reference CAPTCHA-root-cause guide (2026-11-30, Apple Silicon) and this
// project's own measurements on the Windows host (2026-12-01, scripts/adspower-gate-measure.mjs).
//
//   field                  windows                         mac                       why
//   hardware (GPU, cores,  the preset's                    the preset's              one real machine
//     memory 8, WebGPU)
//   random_ua OS version   left to the CLI (this PC's OS)  the preset's macOS list   chip <-> macOS must match
//   screen_resolution      'none' (follow computer)        'none'                    a pinned size is coherent only
//                                                                                    while the window stays hidden;
//                                                                                    opened visibly it breaks
//                                                                                    CSS-vs-JS (measured win at
//                                                                                    125 %, reference mac Retina).
//                                                                                    See host-screen.js
//   webrtc                 forward                         forward                   owner 2026-12-01
//   canvas / webgl_image   1 (noise)                       1 (noise)                 owner "config E": never the
//   client_rects / audio   1                               1                         host's own hashes
//   speech_switch          0 (computer voices)             0                         the replaced list has no
//                                                                                    local voice (measured win:
//                                                                                    22 voices, 0 local; mac
//                                                                                    reference: fixed 67)
//   media_devices          1 (noise, count from local)     1                         reference batch mode
//   mac_address_config     model 1 (match)                 model 1                   reference batch mode
//   device_name_switch     1 (mask)                        1                         reference batch mode
//
// Caller-supplied values always win (tests, noise-mode 'clean', the control profile).
import { applyHardwarePreset } from './hardware-presets.js';
import { assertHostOs } from './host-os.js';

/**
 * @param {object} fp      caller's fingerprint_config (wins over every default)
 * @param {object} preset  the machine (hardware-presets.js)
 * @param {'windows'|'mac'} os host OS
 * @returns {object} a new fingerprint_config; `fp` is not mutated
 */
export function newProfileFingerprint(fp = {}, preset, os) {
  assertHostOs(os);
  const out = applyHardwarePreset(fp, preset);
  const dflt = (key, value) => { if (out[key] === undefined) out[key] = value; };

  if (os === 'mac') {
    // The macOS versions this chip really runs. A fixed `ua` makes the API ignore random_ua, so leave it.
    if (!out.ua && preset?.ua_system_version) {
      out.random_ua = { ua_browser: ['chrome'], ...(out.random_ua ?? {}) };
      if (out.random_ua.ua_system_version === undefined) out.random_ua.ua_system_version = [...preset.ua_system_version];
    }
  }
  dflt('screen_resolution', 'none');
  dflt('webrtc', 'forward');
  dflt('canvas', '1');
  dflt('webgl_image', '1');
  dflt('client_rects', '1');
  dflt('speech_switch', '0');
  dflt('media_devices', '1');
  dflt('mac_address_config', { model: '1', address: '' });
  dflt('device_name_switch', '1');
  return out;
}
