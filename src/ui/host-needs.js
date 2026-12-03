// What this machine asks of saved data. The fact itself lives in src/platform (HOST_TRAITS); the
// dashboard only reads it, so no operating-system branch exists here.
import { HOST_TRAITS, detectHostOs } from '../platform/index.js';

/** True where a profile can only be built from a bundle that carries a measurement of its source. */
export function hostNeedsMeasuredBundle(os) {
  try {
    return Boolean(HOST_TRAITS[os ?? detectHostOs()]?.rebuildNeedsMeasurement);
  } catch {
    return false; // unsupported host: nothing is created there anyway
  }
}

/**
 * The session layer's UNMEASURED_BUNDLE refusal in plain words, or null for any other error.
 * measuredFile: a measured bundle of the same source profile, when one exists. err.gone: the source is no
 * longer in the recycle bin.
 */
export function unmeasuredRefusalText(err, { measuredFile } = {}) {
  if (err?.code !== 'UNMEASURED_BUNDLE') return null;
  const what = measuredFile
    ? `Cách làm: dùng bản đã đo của profile này (${measuredFile}) ở tab "Dữ liệu đã xuất".`
    : err.gone
      ? 'Profile gốc không còn trong thùng rác nên không đo lại được: máy này không tạo được profile từ bản này. Cookie vẫn nằm trong file dữ liệu (data/bundles/).'
      : 'Cách làm: đóng profile gốc, bấm "Xuất" (máy này luôn đo; profile thật phải gắn email trước), rồi dùng bản mới. Gốc đã xóa chưa quá 30 ngày thì bấm "Khôi phục" ở tab "Dữ liệu đã xuất" để lấy từ thùng rác trước. Quá 30 ngày thì không đo lại được.';
  return `Chưa tạo gì. Bản dữ liệu này được lưu không đo fingerprint, nên máy này không dựng profile từ nó (profile dựng ra sẽ lộ là máy giả: sai màn hình, CPU, ngôn ngữ). ${what}`;
}
