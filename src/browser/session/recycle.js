// AdsPower recycle bin: deleted profiles stay restorable for 30 days.
//
// Measured 2026-11-14 on TEST profiles (#27, #31):
// - restore-recycle-bin brings back the SAME profile_id and profile_no, name, cookies,
//   and an identical in-browser fingerprint (21/21 probe fields).
// - localStorage and IndexedDB do NOT survive delete + restore (they do survive close + reopen):
//   AdsPower removes the local cache folder C:\.ADSPOWER_GLOBAL\cache\<profile_id>_<suffix> on delete.
// - get-recycle-bin-list returns { list, page, limit }; items have
//   profile_id, profile_no, name, group_name, remark, delete_time (unix seconds).

export const RECYCLE_DAYS = 30;

/** The recycle-bin entry for `profileId`, or null. Walks every page (100 per page). */
export async function findInRecycleBin(ads, profileId) {
  for (let page = 1; page < 1000; page++) {
    const data = await ads.call('get-recycle-bin-list', { page, limit: 100 });
    const list = data?.list ?? [];
    const hit = list.find((x) => x.profile_id === profileId);
    if (hit) {
      const deletedAt = Number(hit.delete_time) * 1000;
      const daysLeft = deletedAt ? RECYCLE_DAYS - (Date.now() - deletedAt) / 86_400_000 : null;
      return { ...hit, daysLeft: daysLeft === null ? null : Math.round(daysLeft * 10) / 10 };
    }
    if (list.length < 100) return null;
  }
  return null;
}

/** Restore one profile into `groupId` and confirm it is listed again. */
export async function restoreFromRecycleBin(ads, profileId, groupId) {
  await ads.call('restore-recycle-bin', { profile_id: [profileId], group_id: String(groupId || '0') });
  const back = await ads.getProfile(profileId);
  if (!back) throw new Error(`restore-recycle-bin returned without error but ${profileId} is not listed`);
  return back;
}
