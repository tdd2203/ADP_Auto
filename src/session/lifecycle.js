// Retire a profile (save everything, then delete it) and bring it back later:
// first from the AdsPower recycle bin (same profile, identical fingerprint, within 30 days),
// otherwise by recreating it from the saved bundle (cookies, UA, proxy, measured WebGL/CPU/memory).
// With a cache backup, the browser data folder (localStorage, IndexedDB, history, saved passwords,
// extensions) is put back in both cases.
import { exportProfile } from './export.js';
import { importBundle, checkStoredCookies } from './import.js';
import { saveBundle, validateBundle } from './bundle.js';
import { toImportCookies } from './cookies.js';
import { findInRecycleBin, restoreFromRecycleBin } from './recycle.js';
import { backupCache, restoreCache } from './cache.js';

/**
 * Export (with an in-browser fingerprint measurement), back up the browser data folder, save the bundle,
 * then delete the profile. Everything is written to disk BEFORE the delete; deleted_at is stamped after it.
 * This deletes a real profile: callers must have the owner's confirmation for this profile.
 * @param {object} [options]
 * @param {boolean} [options.measure] default true
 * @param {boolean} [options.cache]   default true: copy C:\.ADSPOWER_GLOBAL\cache\<id>_* to data/cache-backups/
 * @param {boolean} [options.show]    measure with a visible window (default hidden, see exportProfile)
 * @returns {Promise<{file:string, bundle:object}>}
 */
export async function retireProfile(ads, profileId, { measure = true, cache = true, show = false } = {}) {
  if ((await ads.getActive(profileId)).active) {
    throw new Error(`Profile ${profileId} is open. Close it before retiring it.`);
  }
  const bundle = await exportProfile(ads, profileId, { measure, show });
  // Rule 7: do not delete a profile that could not be recreated with UA = kernel in 155-157
  // (the recycle bin keeps it only 30 days; after that the bundle is the only way back).
  if (bundle.config.kernel?.problem) {
    throw new Error(`Not retiring ${profileId}: ${bundle.config.kernel.problem}. Nothing was deleted.`);
  }
  if (cache) {
    // exportProfile's measurement closed the browser with closeAndConfirm, so the folder is not in use.
    if ((await ads.getActive(profileId)).active) throw new Error(`Profile ${profileId} was opened during export; not copying its cache.`);
    bundle.cache = backupCache(profileId);
    bundle.layers.push('cache');
  }
  const file = saveBundle(bundle);

  await ads.deleteProfiles([profileId]);
  if (await ads.getProfile(profileId)) throw new Error(`delete-browser returned but ${profileId} is still listed`);
  bundle.deleted_at = new Date().toISOString();
  saveBundle(bundle, file);
  return { file, bundle };
}

/** Put the cache backup into a just-restored / just-created profile (before its first open). */
function putCacheBack(bundle, profileId, options) {
  if (!bundle.cache || options.cache === false) return null;
  return restoreCache(bundle.cache, profileId);
}

/**
 * Bring a retired profile back.
 * @param {object} [options]
 * @param {boolean} [options.recreate]       skip the recycle bin and always build a new profile
 * @param {boolean} [options.allowRecreate]  default true: recreate when the profile is no longer in the recycle bin
 * @param {boolean} [options.cache]          default true: copy the bundle's cache backup back, when it has one
 * @param {boolean} [options.test]           recreate as a TEST profile (see importBundle)
 * @param {string} [options.groupId]         group to restore / recreate into (default: the source group)
 * @param {string} [options.name]            name for a recreated profile (default: the source name)
 */
export async function restoreProfile(ads, bundle, options = {}) {
  validateBundle(bundle);
  const id = bundle.source.profile_id;
  const expected = toImportCookies(bundle.cookies);

  if (!options.recreate) {
    const existing = await ads.getProfile(id);
    if (existing) {
      return { method: 'already-exists', profile_id: id, profile_no: existing.profile_no, name: existing.name };
    }
    const hit = await findInRecycleBin(ads, id);
    if (hit) {
      const groupId = options.groupId ?? bundle.source.group_id ?? '0';
      let back;
      try {
        back = await restoreFromRecycleBin(ads, id, groupId);
      } catch (err) {
        err.message = `Restoring ${id} from the recycle bin failed: ${err.message}. ` +
          'It is still in the recycle bin; fix the cause (quota, daily restore limit, group) or use --recreate.';
        throw err;
      }
      const cacheRestored = putCacheBack(bundle, id, options);
      return {
        method: 'recycle-bin',
        profile_id: id,
        profile_no: back.profile_no,
        name: back.name,
        daysLeftBeforeRestore: hit.daysLeft,
        cookieCheck: await checkStoredCookies(ads, id, expected),
        cacheRestored,
        note: cacheRestored
          ? 'Same profile, fingerprint unchanged, browser data folder put back.'
          : 'Same profile, fingerprint unchanged. No cache backup: localStorage/IndexedDB were cleared by the delete.',
      };
    }
    if (options.allowRecreate === false) throw new Error(`${id} is not in the recycle bin (deleted more than 30 days ago?)`);
  }

  const created = await importBundle(ads, bundle, options);
  const cacheRestored = putCacheBack(bundle, created.profile_id, options);
  return {
    method: 'recreated',
    ...created,
    cacheRestored,
    fingerprintGaps: [
      ...(bundle.fingerprint?.measured ? [] : ['fingerprint was not measured at export: WebGL/CPU/memory not copied, noise seeds new']),
      ...(bundle.fingerprint?.gaps ?? []),
    ],
  };
}
