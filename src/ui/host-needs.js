// What this machine asks of saved data. The fact itself lives in src/platform (HOST_TRAITS); the
// dashboard only reads it, so no operating-system branch exists here.
import { HOST_TRAITS, detectHostOs } from '../platform/index.js';
import { NOISE_MODES, defaultNoiseMode } from '../browser/adspower/batch-create.js';

/** True where a profile can only be built from a bundle that carries a measurement of its source. */
export function hostNeedsMeasuredBundle(os) {
  try {
    return Boolean(HOST_TRAITS[os ?? detectHostOs()]?.rebuildNeedsMeasurement);
  } catch {
    return false; // unsupported host: nothing is created there anyway
  }
}

/**
 * The noise modes (noise-modes.js) a new profile may be made with on this host, default first: batch always, middle
 * where HOST_TRAITS.middleNoise, clean where HOST_TRAITS.cleanNoise. The host's own default leads the list; the
 * page reads "first = default". Unknown host: none.
 */
export function hostNoiseModes(os) {
  try {
    const traits = HOST_TRAITS[os ?? detectHostOs()];
    if (!traits) return [];
    const can = { batch: true, middle: traits.middleNoise === true, clean: traits.cleanNoise === true };
    const list = NOISE_MODES.filter((m) => can[m]);
    const first = defaultNoiseMode(os ?? detectHostOs());
    return list.includes(first) ? [first, ...list.filter((m) => m !== first)] : list;
  } catch {
    return [];
  }
}

/**
 * The session layer's UNMEASURED_BUNDLE refusal in plain words, or null for any other error.
 * measuredFile: a measured bundle of the same source profile, when one exists. err.gone: the source is no
 * longer in the recycle bin. locked: why the source profile may not be used (gate), so it cannot be exported.
 */
export function unmeasuredRefusalText(err, { measuredFile, locked } = {}) {
  if (err?.code !== 'UNMEASURED_BUNDLE') return null;
  // Rows read this: short sentences (the reason of a lock is in that profile's details).
  const kept = 'Cookie còn trong bản lưu';
  const what = measuredFile
    ? `Dùng bản đã đo: ${measuredFile}`
    : err.gone
      ? `Không còn trong thùng rác. ${kept}`
      : locked
        ? `Profile gốc bị khóa. ${kept}`
        : 'Đóng profile gốc rồi bấm "Xuất". Đã xóa: khôi phục thùng rác';
  return `Chưa tạo gì. Bản lưu chưa đo fingerprint. ${what}`;
}
