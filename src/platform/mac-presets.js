// ---- Apple Silicon Mac presets (host = macOS arm64) -------------------------------------------
//
// The 14 machines of the reference batch script (chip <-> logical cores <-> oldest macOS that chip
// shipped with <-> the macOS versions AdsPower may draw for it). One row is one real Mac: the gate
// (fingerprint-verify.js) rejects a profile whose architecture is not 'arm', whose macOS is older than
// `min_os`, whose core count or WebGL chip differs, or whose WebGPU adapter is not Apple's.
//
// Every core count in the table (8, 10, 12, 16, 24) is accepted by AdsPower (measured on the Windows
// host 2026-12-01; the reference notes 14 is refused, which was measured here too).
// NOT MEASURED on a Mac from this repository: the values are the reference's (measured by its author
// on Apple Silicon). Run `npm run ads:verify` on a Mac to measure them here.

function makeMacPreset(chip, { cores, minOs, uaSys, weight, form }) {
  return {
    key: `mac_${chip.toLowerCase().replace(/^apple /, '').replace(/\s+/g, '_')}_${cores}c`,
    label: `${chip} · ${cores} cores`,
    weight,
    form,
    os: 'mac',
    gpu_vendor: 'apple',
    chip,
    min_os: minOs,
    ua_system_version: uaSys,
    hardware_concurrency: cores,
    device_memory: '8',
    webgl: '2',
    webgl_config: {
      unmasked_vendor: 'Google Inc. (Apple)',
      unmasked_renderer: `ANGLE (Apple, ANGLE Metal Renderer: ${chip}, Unspecified Version)`,
      webgpu: { webgpu_switch: '1' },
    },
  };
}

const MAC_15_26 = ['Mac OS X 15', 'Mac OS X 26'];
const MAC_14_15_26 = ['Mac OS X 14', 'Mac OS X 15', 'Mac OS X 26'];
const MAC_14_15 = ['Mac OS X 14', 'Mac OS X 15'];

/** Same shape as the Windows presets (hardware-presets.js, which checks the core counts). */
export const MAC_PRESETS = [
  makeMacPreset('Apple M4', { cores: '10', minOs: '15.1.0', uaSys: MAC_15_26, weight: 16, form: 'laptop' }),
  makeMacPreset('Apple M4 Pro', { cores: '12', minOs: '15.1.0', uaSys: MAC_15_26, weight: 18, form: 'laptop' }),
  makeMacPreset('Apple M4 Max', { cores: '16', minOs: '15.1.0', uaSys: MAC_15_26, weight: 14, form: 'laptop' }),
  makeMacPreset('Apple M3', { cores: '8', minOs: '14.1.0', uaSys: MAC_14_15_26, weight: 13, form: 'laptop' }),
  makeMacPreset('Apple M3 Pro', { cores: '12', minOs: '14.1.0', uaSys: MAC_14_15_26, weight: 12, form: 'laptop' }),
  makeMacPreset('Apple M3 Max', { cores: '16', minOs: '14.1.0', uaSys: MAC_14_15_26, weight: 9, form: 'laptop' }),
  makeMacPreset('Apple M2', { cores: '8', minOs: '13.2.0', uaSys: MAC_14_15, weight: 5, form: 'laptop' }),
  makeMacPreset('Apple M2 Pro', { cores: '10', minOs: '13.2.0', uaSys: MAC_14_15, weight: 3, form: 'laptop' }),
  makeMacPreset('Apple M2 Pro', { cores: '12', minOs: '13.2.0', uaSys: MAC_14_15, weight: 3, form: 'laptop' }),
  makeMacPreset('Apple M2 Max', { cores: '12', minOs: '13.2.0', uaSys: MAC_14_15, weight: 2, form: 'laptop' }),
  makeMacPreset('Apple M2 Ultra', { cores: '24', minOs: '13.4.0', uaSys: MAC_14_15, weight: 1, form: 'desktop' }),
  makeMacPreset('Apple M1', { cores: '8', minOs: '12.0.0', uaSys: MAC_14_15, weight: 1, form: 'laptop' }),
  makeMacPreset('Apple M1 Pro', { cores: '10', minOs: '12.0.0', uaSys: MAC_14_15, weight: 1, form: 'laptop' }),
  makeMacPreset('Apple M1 Max', { cores: '10', minOs: '12.0.0', uaSys: MAC_14_15, weight: 2, form: 'laptop' }),
];
