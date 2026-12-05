// Editing a profile's remark from the page (details dialog, "Ghi chú" column). Two things must never happen:
//   * the page holds the remark MASKED (maskProxyText): saving it back must not write "***" over a real value;
//   * the verify gate's mark in a remark (gate-mark.js) is a lock: editing never removes or forges it.
// Nothing of a remark is logged or put on a job; the unmasked text never leaves this module.
import { markedUnchecked } from '../browser/adspower/gate-mark.js';
import { maskProxyText } from './error-reply.js';
import { publicProfile } from './monitor.js';
import { createProfileAccess } from './profile-access.js';
import { HttpError } from './jobs.js';

export const MAX_REMARK = 500;
const lines = (s) => String(s ?? '').replace(/\r\n?/g, '\n');
const isMark = (s) => markedUnchecked({ remark: String(s).trimStart() });

/**
 * The text to store when the person turned `shown` (the masked form of `raw`) into `next`: every masked line they
 * left as it was becomes its original line again.
 * @returns {string|null} null: an original cannot be told or would show; nothing may be written
 */
export function restoreMasked(raw, next, passwords = []) {
  const original = raw.split('\n');
  const shown = maskProxyText(raw, passwords).split('\n');
  if (shown.length !== original.length) return next.includes('***') ? null : next;
  const hidden = new Set(shown.filter((m, i) => m !== original[i]));
  if (!hidden.size) return next; // nothing was hidden: any "***" is the person's own text
  const wanted = next.split('\n');
  const out = [...wanted];
  const restored = [];
  for (const text of hidden) {
    const from = original.filter((_, i) => shown[i] === text);
    const at = wanted.flatMap((w, i) => (w === text ? [i] : []));
    if (!at.length) continue; // the whole line was removed on purpose
    // Lines that look the same but hide different values: only all of them, in order, can be told apart.
    if (at.length > from.length || (at.length < from.length && new Set(from).size > 1)) return null;
    at.forEach((i, k) => {
      out[i] = from[k];
      restored.push(i);
    });
  }
  // A changed line that still carries "***" would store the stars in place of what they hid.
  if (wanted.some((w, i) => w.includes('***') && !restored.includes(i) && !original.includes(w))) return null;
  // A restored line must still be hidden where it now stands (a value masked only because of the line above it).
  const again = maskProxyText(out.join('\n'), passwords).split('\n');
  if (restored.some((i) => again[i] !== wanted[i])) return null;
  return out.join('\n');
}

export function createRemarkEditor({ ads, monitor, jobs, rereadMs }) {
  const saving = new Set();
  const { busy, read, refresh, known, confirmedWrite } = createProfileAccess({ ads, monitor, jobs, rereadMs });

  /** @param {{profileId:string, remark:string, base:string}} body base: the masked text the person started from */
  return async function save({ profileId, remark, base } = {}) {
    const id = known(profileId);
    if (typeof remark !== 'string' || typeof base !== 'string') throw new HttpError(400, 'Ghi chú không hợp lệ');
    const next = lines(remark);
    if (next.length > MAX_REMARK) throw new HttpError(400, `Tối đa ${MAX_REMARK} ký tự`);
    if (/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(next)) throw new HttpError(400, 'Ghi chú có ký tự lạ');
    if (isMark(next)) throw new HttpError(400, 'Chữ này dành cho hệ thống');
    if (busy(id) || saving.has(id)) throw new HttpError(409, 'Profile đang bận');
    saving.add(id);
    try {
      const profile = await read(id);
      if (!profile) throw new HttpError(404, 'Không thấy profile');
      const raw = lines(profile.remark);
      if (isMark(raw)) throw new HttpError(409, 'Ghi chú đang khóa');
      const passwords = [profile.user_proxy_config?.proxy_password];
      const shown = maskProxyText(raw, passwords);
      if (lines(base) !== shown) {
        refresh(profile);
        throw new HttpError(409, 'Ghi chú vừa đổi: bấm Esc');
      }
      if (next === shown) return { changed: false, remark: shown };
      const text = restoreMasked(raw, next, passwords);
      if (text === null) throw new HttpError(400, 'Giữ nguyên hoặc xóa dòng ***');
      if (isMark(text)) throw new HttpError(400, 'Chữ này dành cho hệ thống');
      if (busy(id)) throw new HttpError(409, 'Profile đang bận'); // a job may have taken it while it was read
      const now = await confirmedWrite(id, { send: () => ads.updateProfile(id, { remark: text }), held: (p) => lines(p.remark).trim() === text.trim(), failed: 'Chưa lưu được ghi chú', field: 'remark' });
      return { changed: true, remark: publicProfile(now).remark };
    } finally {
      saving.delete(id);
    }
  };
}
