// Profiles in AdsPower's recycle bin that the owner took off the dashboard (2026-12-08, «chỉ cần xoá trên chỗ quản lý
// là được»): AdsPower lets no outside program delete a profile from its bin for good (measured 2026-12-08: a second
// delete-browser on a trashed TEST- profile is refused), so "Xóa khỏi danh sách" only hides it here. AdsPower keeps
// it in its bin until its 30 days end; nothing is sent to AdsPower.
import fs from 'node:fs';
import path from 'node:path';
import { UI_DATA_DIR } from './state.js';
import { HttpError } from './jobs.js';

export const HIDDEN_TRASH_FILE = path.join(UI_DATA_DIR, 'hidden-trash.json');
export const CONFIRM_WORD = 'CONFIRM';
export const HIDE_MAX = 200;

/** { [profileId]: hiddenAt } */
export function readHiddenTrash(file = HIDDEN_TRASH_FILE) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data.ids === 'object' && !Array.isArray(data.ids) ? data.ids : {};
  } catch {
    return {};
  }
}

function writeHiddenTrash(ids, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ids }, null, 2));
  fs.renameSync(tmp, file);
}

/**
 * Hide recycle-bin profiles from the dashboard. Only profiles that are in the bin right now (and on no current
 * profile) are hidden; an email that still points at one is taken out with it for good (accounts.js drop).
 * @param {object} o
 * @param {string[]} o.profileIds
 * @param {string} o.confirm  must be exactly CONFIRM_WORD (the owner typed it in the box)
 * @param {{profile_id:string}[]} o.bin  the recycle bin as read now
 * @param {Set<string>} o.listed  ids of the current profiles
 * @param {object} o.store  the account store (byProfile, drop)
 * @param {Set<string>} [o.busy]  ids a job holds
 */
export function hideTrash({ profileIds, confirm, bin, listed, store, busy = new Set(), file = HIDDEN_TRASH_FILE, now = Date.now() }) {
  if (confirm !== CONFIRM_WORD) throw new HttpError(400, `Gõ đúng ${CONFIRM_WORD} để xóa khỏi danh sách.`);
  const ids = [...new Set([].concat(profileIds ?? []).map(String))];
  if (!ids.length) throw new HttpError(400, 'Chưa chọn profile nào.');
  if (ids.length > HIDE_MAX) throw new HttpError(400, `Tối đa ${HIDE_MAX} profile một lần.`);
  const inBin = new Set(bin.map((x) => String(x.profile_id)));
  const bad = ids.filter((id) => !inBin.has(id) || listed.has(id) || busy.has(id));
  if (bad.length) throw new HttpError(409, `Không còn trong thùng rác hoặc đang bận: ${bad.length} profile. Chưa xóa gì, tải lại rồi thử lại.`);
  const hidden = readHiddenTrash(file);
  for (const id of ids) hidden[id] = now;
  writeHiddenTrash(hidden, file); // first: a failed write leaves every email as it was
  // The email goes with it (owner 2026-12-08, «xoá rồi sao lại bị vậy»: no "Email without profile" row left behind),
  // for good (owner 2026-12-08, «xoá là xoá hẳn luôn k cần lưu»): no "Email đã xóa" record, no undo. An email
  // removed earlier and still waiting with this profile goes too.
  const gone = new Set(ids);
  const emails = new Set(ids.map((id) => store.byProfile(id)?.email).filter(Boolean));
  for (const t of store.removed?.() ?? []) {
    if (t.purgedAt || !(t.profileIds ?? []).some((id) => gone.has(String(id)))) continue;
    const live = store.find?.(t.email);
    if (live?.profileId && !gone.has(String(live.profileId))) continue; // back in the list on another profile: kept
    emails.add(t.email);
  }
  for (const email of emails) store.drop(email);
  return { ok: true, hidden: ids.length };
}

/** A kept vault copy may predate a hide: rows hidden since are taken out when it is served (their email with them). */
export function withoutHidden(vault, hidden = readHiddenTrash()) {
  if (!vault || !Object.keys(hidden).length) return vault;
  const gone = (x) => x?.status === 'stored' && hidden[x.profile?.id];
  return {
    ...vault,
    unlinked: (vault.unlinked ?? []).filter((u) => !gone(u)),
    accounts: (vault.accounts ?? []).filter((a) => !gone(a)),
  };
}
