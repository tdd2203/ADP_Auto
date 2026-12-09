// "Hiện cửa sổ": bring an OPEN profile's browser window to the front (owner 2026-12-05, many screens hide it). The work is
// src/browser/adspower/window-show.js (browser-level commands only: no tab, no page script); this checks the id and the state
// and says the three outcomes in words of six or fewer: "Profile chưa mở", "Đang mở ẩn", "Chưa hiện được".
import { HttpError } from './jobs.js';
import { logDetail } from './error-reply.js';

const ID = /^[A-Za-z0-9]{1,64}$/;
const SAYS = { WINDOW_NOT_OPEN: 'Profile chưa mở', WINDOW_HIDDEN_MODE: 'Đang mở ẩn' };

export function createShowWindow({ ads, monitor, show }) {
  return async function showWindow(body) {
    const id = typeof body?.profileId === 'string' ? body.profileId : '';
    if (!ID.test(id)) throw new HttpError(400, 'Mã không hợp lệ');
    if (!monitor.openIds?.has(id)) throw new HttpError(409, SAYS.WINDOW_NOT_OPEN);
    try {
      await show(ads, id);
      return { shown: true };
    } catch (err) {
      if (SAYS[err?.code]) throw new HttpError(409, SAYS[err.code]);
      logDetail(err, `hiện cửa sổ ${id}`);
      throw new HttpError(500, 'Chưa hiện được');
    }
  };
}
