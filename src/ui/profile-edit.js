// A profile's name and group, edited in place on the Profile list (owner 2026-12-04, «cho phép đổi tên, sửa lại
// nhóm»). Same shape as remark.js: the server checks the input, reads the profile before writing, refuses when what
// the person started from has changed or a job holds the profile, writes that one field, and reads it back.
import { maskProxyText } from './error-reply.js';
import { restoreMasked } from './remark.js';
import { createProfileAccess } from './profile-access.js';
import { HttpError, RowError } from './jobs.js';
import { EMAIL_RE } from './accounts.js';

export const MAX_NAME = 100;
// Starts that decide what may be done to a profile: the base layer takes every name starting "TEST" for a test one
// (src/browser/adspower createProfile; TEST- ones are deleted without retire, rule 1), PROBE- ones are the proxy
// probe's. A profile that already has one keeps it; no other takes it, in any letter case.
const RESERVED = ['TEST', 'PROBE-'];
const takesReserved = (next, old) => RESERVED.some((start) => next.toUpperCase().startsWith(start) && !old.startsWith(start));

function createEditor(deps, saving) {
  const access = createProfileAccess(deps);
  const free = (id) => {
    if (access.busy(id)) throw new HttpError(409, 'Profile đang bận');
  };

  /** One edit of one profile at a time; `work` gets the profile as AdsPower holds it now. */
  async function edit(profileId, work) {
    const id = access.known(profileId);
    free(id);
    if (saving.has(id)) throw new HttpError(409, 'Profile đang bận');
    saving.add(id);
    try {
      const profile = await access.read(id);
      if (!profile) throw new HttpError(404, 'Không thấy profile');
      return await work(id, profile);
    } finally {
      saving.delete(id);
    }
  }

  function write(id, change) {
    free(id); // a job may have taken it meanwhile
    return access.confirmedWrite(id, change);
  }

  return { edit, write, free, access };
}

/**
 * @param {object} deps
 * @param {{byProfile:(id:string)=>object|null}} [deps.store] the vault: a linked profile is named after its email
 * @param {(body:{profileId:string, email:string})=>Promise<{ok:boolean, text:string}>} [deps.linkName] actions.js
 *   linkByName: a profile renamed to an email gets that email as its own (owner 2026-12-08)
 * @param {{wanted:(groupId:any, groupName:any)=>any, id:(wanted:any)=>Promise<string>}} deps.groups actions.js: an
 *   existing group by id or name, else a new one, made once however many ask for that name
 */
export function createProfileEditor({ ads, monitor, jobs, store, groups, linkName, rereadMs }) {
  const { edit, write, free, access } = createEditor({ ads, monitor, jobs, rereadMs }, new Set());
  const maskedName = (p) => maskProxyText(p.name, [p.user_proxy_config?.proxy_password]);

  /** The email a rename gave the profile, linked in the vault; the name is written either way, so a refusal is only said. */
  async function linked(id, email) {
    if (!email || !linkName) return {};
    try {
      return { email: await linkName({ profileId: id, email }) };
    } catch (err) {
      return { email: { ok: false, text: err instanceof HttpError ? err.message : 'Chưa gắn được email' } };
    }
  }

  /** @param {{profileId:string, name:string, base:string}} body base: the shown name the person started from */
  async function rename({ profileId, name, base } = {}) {
    const id = access.known(profileId);
    if (typeof name !== 'string' || typeof base !== 'string') throw new HttpError(400, 'Tên không hợp lệ');
    if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(name)) throw new HttpError(400, 'Tên có ký tự lạ');
    const next = name.trim();
    if (next.length > MAX_NAME) throw new HttpError(400, `Tên tối đa ${MAX_NAME} ký tự`);
    // The vault names a linked profile after its email: left alone until the owner says what a rename means there.
    if (store?.byProfile(id)) throw new HttpError(409, 'Tên đang đi theo email');
    return edit(id, async (_, profile) => {
      const raw = String(profile.name ?? '');
      const shown = maskedName(profile);
      if (base !== shown) {
        access.refresh(profile);
        throw new HttpError(409, 'Tên vừa đổi: sửa lại');
      }
      if (next === shown.trim() && !EMAIL_RE.test(next)) return { changed: false, name: shown };
      const restored = restoreMasked(raw, next, [profile.user_proxy_config?.proxy_password]);
      if (restored === null) throw new HttpError(400, 'Xóa *** rồi lưu lại');
      // Owner 2026-12-08 («tên profile mặc định sẽ là tên email được gán vào. hoặc sử dụng email đó để coi là email gán
      // cho profile đó»): a name that is one email is written as the vault writes it (lower case) and that email is linked.
      const email = restored.length <= 254 && EMAIL_RE.test(restored) ? restored.toLowerCase() : null;
      const text = email ?? restored;
      if (takesReserved(text, raw)) throw new HttpError(400, 'Tên này cho phép xóa thẳng');
      if (store?.byProfile(id)) throw new HttpError(409, 'Tên đang đi theo email'); // linked while it was read
      if (text === raw.trim()) return { changed: false, name: shown, ...(await linked(id, email)) };
      const now = await write(id, { send: () => ads.updateProfile(id, { name: text }), held: (p) => String(p.name ?? '').trim() === text, failed: 'Chưa lưu được tên', field: 'name' });
      return { changed: true, name: maskedName(now), ...(await linked(id, email)) };
    });
  }

  /** @param {{profileId:string, groupId?:string, groupName?:string, base:string}} body groupId "0": no group.
   *  groupName: a typed name, an existing group of that name or a new one. base: the group id the person saw. */
  async function regroup({ profileId, groupId, groupName, base } = {}) {
    const id = access.known(profileId);
    const typed = groupName !== undefined && groupName !== null && groupName !== '';
    if (typeof base !== 'string' || (!typed && !/^(0|[1-9]\d{0,19})$/.test(String(groupId ?? '')))) throw new HttpError(400, 'Nhóm không hợp lệ');
    // Checked before anything is read or made: an id off the list or a bad new name is refused here.
    const wanted = groups.wanted(typed ? undefined : String(groupId), typed ? groupName : undefined);
    if (typed && wanted === '0') throw new HttpError(400, 'Nhóm không hợp lệ'); // only spaces: never "no group" by accident
    return edit(id, async (_, profile) => {
      const old = String(profile.group_id ?? '0');
      const nameOf = (gid) => (gid === '0' ? '' : monitor.groups?.find((g) => g.id === gid)?.name ?? '');
      if (base !== old) {
        access.refresh(profile);
        throw new HttpError(409, 'Nhóm vừa đổi: chọn lại');
      }
      if (wanted === old || wanted?.id === old) return { changed: false, groupId: old, groupName: String(profile.group_name ?? '') };
      free(id);
      // AdsPower answers success to a group_id on update-browser and ignores it (measured 2026-12-04, a TEST profile):
      // only its own move call counts. Asked first, so a move that cannot be made leaves no new group behind.
      if (typeof ads.moveProfile !== 'function') throw new HttpError(503, 'Chưa chuyển được nhóm');
      let target;
      try {
        target = String(await groups.id(wanted));
      } catch (err) {
        if (err instanceof RowError) throw new HttpError(502, err.message);
        throw err;
      }
      if (target === old) return { changed: false, groupId: old, groupName: String(profile.group_name ?? '') };
      const now = await write(id, { send: () => ads.moveProfile(id, target), held: (p) => String(p.group_id ?? '0') === target, failed: 'Chưa đổi được nhóm', field: 'group' });
      return { changed: true, groupId: String(now.group_id ?? '0'), groupName: String(now.group_name ?? '') || nameOf(target) };
    });
  }

  return { rename, regroup };
}
