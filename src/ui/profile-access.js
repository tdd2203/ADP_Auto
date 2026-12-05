// What every edit made in place on the Profile list does around its one write (remark.js, profile-edit.js): read the
// profile from AdsPower first, and put what AdsPower holds into the picture the page sees.
import { publicProfile } from './monitor.js';
import { HttpError } from './jobs.js';

/** Said when a write may or may not have happened; the page shows a waiting mark, never either value. */
export const UNSURE = 'Chưa rõ: Làm mới';
const REREAD_MS = [2_000, 8_000, 20_000];

export function createProfileAccess({ ads, monitor, jobs, rereadMs = REREAD_MS }) {
  const busy = (id) => Boolean(jobs?.claims?.has(id));

  async function read(id) {
    try {
      return await ads.getProfile(id);
    } catch (err) {
      console.error(`[ui] sửa tại chỗ: không đọc được profile (${err?.code ?? err?.name ?? 'lỗi'})`);
      throw new HttpError(502, 'Chưa đọc được profile: thử lại');
    }
  }

  /** Put what AdsPower now holds into the picture the page sees, then have the list read again. */
  function refresh(item) {
    const id = String(item.profile_id);
    const swap = (list, value, key) => (list ?? []).forEach((x, i) => String(x[key]) === id && (list[i] = value));
    swap(monitor.raw, item, 'profile_id');
    swap(monitor.profiles, publicProfile(item), 'id');
    monitor.publish?.();
    Promise.resolve(monitor.tick?.({ full: true })).catch(() => {});
  }

  /** The id asked for, when it names a profile on the list. The rule for an id is src/browser/adspower's. */
  function known(profileId) {
    const id = String(profileId ?? '');
    if (!/^[A-Za-z0-9]{1,64}$/.test(id) || !monitor.profile(id)) throw new HttpError(404, 'Không thấy profile');
    return id;
  }

  const readAgain = () => Promise.resolve(monitor.tick?.({ full: true })).catch(() => {});

  /** Mark one field as unknown on the page's copy and keep reading until AdsPower answers: any read replaces it. */
  function waitFor(id, field) {
    const mark = (p) => (p.id === id ? { ...p, unsure: { ...p.unsure, [field]: true } } : p);
    (monitor.profiles ?? []).forEach((p, i, list) => (list[i] = mark(p)));
    monitor.publish?.();
    for (const ms of rereadMs) {
      setTimeout(async () => {
        if (!monitor.profile(id)?.unsure?.[field]) return;
        const item = await ads.getProfile(id).catch(() => null);
        if (item) refresh(item);
      }, ms).unref?.();
    }
    readAgain();
  }

  /**
   * One write, then a read back: the page is only ever given what AdsPower then lists, never what was sent (owner
   * 2026-12-04, «đổi tên và group cũng phải thay đổi trênn adspower»). `held` says whether the read shows the change;
   * a write that threw although AdsPower did it counts as done. When the read fails too, nobody knows (the CLI can die
   * after AdsPower applied the change), and that is what is said; only an error that itself says nothing was changed
   * is told as one.
   */
  async function confirmedWrite(id, { send, held, failed, field }) {
    let error = null;
    try {
      await send();
    } catch (err) {
      // Never the message: it may repeat what was sent.
      console.error(`[ui] sửa tại chỗ: không ghi được (${err?.code ?? err?.name ?? 'lỗi'})`);
      error = err;
    }
    let now = null;
    let unread = false;
    try {
      now = await ads.getProfile(id);
    } catch {
      unread = true;
    }
    const gone = () => new HttpError(404, 'Không thấy profile');
    const ignored = error?.code === 'PROFILE_MOVE_IGNORED';
    if (unread) {
      if (error?.code === 'PROFILE_NOT_FOUND') {
        readAgain();
        throw gone();
      }
      // The move call read back and saw no change, or refused its own input and sent nothing.
      if (ignored || String(error?.code ?? '').startsWith('INVALID_')) {
        readAgain();
        throw new HttpError(502, ignored ? 'AdsPower không đổi nhóm' : failed);
      }
      waitFor(id, field);
      throw new HttpError(504, UNSURE);
    }
    if (!now) {
      readAgain();
      throw gone();
    }
    refresh(now);
    if (!held(now)) throw new HttpError(502, ignored ? 'AdsPower không đổi nhóm' : failed);
    return now;
  }

  return { busy, read, refresh, known, confirmedWrite };
}
