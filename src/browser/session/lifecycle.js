// Retire a profile (save everything, then delete it) and bring it back later:
// first from the AdsPower recycle bin (same profile, identical fingerprint, within 30 days),
// otherwise by recreating it from the saved bundle (cookies, UA, proxy, measured WebGL/CPU/memory).
// With a cache backup, the browser data folder (localStorage, IndexedDB, history, saved passwords,
// extensions) is put back in both cases.
import { exportProfile, proxyProblem, kernelCheck, kernelDownloaded, allowedKernels } from './export.js';
import { importBundle, checkStoredCookies } from './import.js';
import { saveBundle, loadBundle, validateBundle } from './bundle.js';
import { toImportCookies } from './cookies.js';
import { findInRecycleBin, restoreFromRecycleBin } from './recycle.js';
import { backupCache, restoreCache, restoreCacheIntoNew, checkCacheBackup } from './cache.js';
import { canCopySeeds, seedsProblem, configFromMeasurement } from './fingerprint.js';
import { settingsForBundle, noiseGaps } from './settings.js';

/** Why this bundle would lose the launch settings on a recreate, or null. */
function settingsProblem(bundle) {
  if (bundle.settings) return null;
  const cause = bundle.fingerprint?.gaps?.find((g) => g.startsWith('launch settings NOT read'));
  return 'the launch settings (screen, languages, WebRTC, MAC address ...) were not read: a recreated profile would lose them' + (cause ? ` [${cause}]` : '');
}

/**
 * retire stopped before deleting anything. Rule 1 (CLAUDE.md): the caller stops and reports; it never
 * deletes the profile another way. The message deliberately does not start with "Not retiring" (older
 * callers matched that prefix to fall back to a plain delete).
 */
export class RetireRefused extends Error {
  constructor(profileId, problems, { file = null } = {}) {
    const list = [].concat(problems);
    super(`Retire of ${profileId} stopped, nothing was deleted: ${list.join('; ')}` +
      (file ? ` (the bundle saved so far is ${file})` : ''));
    this.name = 'RetireRefused';
    this.profileId = profileId;
    this.problems = list;
    this.file = file;
  }
}

/**
 * Rule 1: read back what retire saved and check it is enough to bring the profile back, before the delete.
 * Reads the bundle from disk (not the object in memory), the cookies AdsPower holds now (the profile is
 * closed, so they must be exactly the bundle's), and the whole cache backup (checkCacheBackup).
 * Recreate must be possible: same kernel / proxy checks importBundle makes, measured fingerprint, all four
 * noise seeds. Never returns cookie values or seed values.
 * @returns {Promise<{ok:boolean, problems:string[], cookies:number, cache:{files:number, bytes:number}|null, kernel:string|null}>}
 */
export async function checkRetireBundle(ads, profileId, file) {
  let saved;
  try {
    saved = loadBundle(file);
  } catch (err) {
    return { ok: false, problems: [`the saved bundle does not read back (${err.message})`], cookies: 0, cache: null, kernel: null };
  }
  const problems = [];
  if (saved.source?.profile_id !== profileId) problems.push(`the saved bundle is for ${saved.source?.profile_id}`);
  if (saved.deleted_at) problems.push('the saved bundle is already marked deleted');

  const cookies = await checkStoredCookies(ads, profileId, saved.cookies);
  if (!cookies.ok || cookies.extra.length) {
    problems.push(`bundle cookies differ from AdsPower's (${cookies.missing.length} not in AdsPower, ` +
      `${cookies.valueDiff.length} changed, ${cookies.extra.length} not in the bundle)`);
  }

  const kernel = kernelCheck(saved.config.ua, saved.config.engine_version, { allowed: allowedKernels(ads) });
  if (kernel.problem) problems.push(kernel.problem);
  else {
    const notDownloaded = await kernelDownloaded(ads, kernel.version);
    if (notDownloaded) problems.push(notDownloaded);
  }
  if (!saved.config.engine_version) problems.push('the Chrome version that last ran the profile ("Last Version") was not recorded');
  const proxy = proxyProblem(saved.config.user_proxy_config);
  if (proxy) problems.push(proxy);

  if (!saved.fingerprint?.measured) problems.push('the fingerprint was not measured');
  const settings = settingsProblem(saved);
  if (settings) problems.push(settings);
  const seeds = seedsProblem(saved.noise?.seeds);
  if (seeds) problems.push(seeds);

  let cache = null;
  if (!saved.cache) {
    problems.push('the bundle has no cache backup');
  } else {
    const c = checkCacheBackup(saved.cache, profileId);
    problems.push(...c.problems);
    if (saved.config.engine_version && c.lastVersion !== saved.config.engine_version) {
      problems.push(`"Last Version" in the cache backup (${c.lastVersion ?? 'none'}) is not the recorded ${saved.config.engine_version}`);
    }
    cache = { files: c.files, bytes: c.bytes };
  }
  return { ok: problems.length === 0, problems, cookies: saved.cookies.length, cache, kernel: kernel.version };
}

/**
 * Rule 1 (CLAUDE.md, owner 2026-11-15): the ONLY way a real profile is deleted. Runs on command without
 * a per-profile confirmation, so it never deletes unless the way back is on disk and checked:
 *   export with the fingerprint measured and the noise seeds read -> back up the browser data folder ->
 *   save the bundle -> checkRetireBundle (reads both back) -> delete -> stamp deleted_at.
 * Any failing step throws (RetireRefused or the step's own error) BEFORE the delete.
 * Measuring and the cache backup are not optional any more.
 * @param {object} [options]
 * @param {boolean} [options.show] measure with a visible window (default hidden, see exportProfile)
 * @returns {Promise<{file:string, bundle:object, check:object}>}
 */
export async function retireProfile(ads, profileId, options = {}) {
  if (options.measure === false || options.cache === false) {
    throw new RetireRefused(profileId, 'retire always measures the fingerprint and backs up the browser data folder (rule 1); measure:false / cache:false are not accepted');
  }
  if (!canCopySeeds(ads)) {
    throw new RetireRefused(profileId, 'the AdsPower wrapper cannot read noise seeds yet (ads.readNoiseSeeds), so the bundle would lose the canvas / webgl image / audio fingerprint');
  }
  if ((await ads.getActive(profileId)).active) throw new RetireRefused(profileId, 'the profile is open; close it first');

  const bundle = await exportProfile(ads, profileId, { measure: true, show: options.show });
  // Problems the export already shows: stop before copying anything.
  const early = [bundle.config.kernel?.problem, proxyProblem(bundle.config.user_proxy_config), seedsProblem(bundle.noise?.seeds), settingsProblem(bundle)].filter(Boolean);
  if (early.length) throw new RetireRefused(profileId, early);

  // exportProfile's measurement closed the browser with closeAndConfirm, so the folder is not in use.
  if ((await ads.getActive(profileId)).active) throw new RetireRefused(profileId, 'the profile was opened during export');
  try {
    bundle.cache = backupCache(profileId);
  } catch (err) {
    throw new RetireRefused(profileId, `backing up the browser data folder failed: ${err.message}`);
  }
  bundle.layers.push('cache');
  const file = saveBundle(bundle);

  const check = await checkRetireBundle(ads, profileId, file);
  if (!check.ok) throw new RetireRefused(profileId, check.problems, { file });
  if ((await ads.getActive(profileId)).active) throw new RetireRefused(profileId, 'the profile was opened after the backup', { file });

  // `retire` tells the wrapper this delete comes from here, with the checked bundle (see deleteProfiles).
  await ads.deleteProfiles([profileId], { retire: { bundleFile: file } });
  if (await ads.getProfile(profileId)) throw new Error(`delete-browser returned but ${profileId} is still listed`);
  bundle.deleted_at = new Date().toISOString();
  bundle.retire_check = { checked_at: bundle.deleted_at, cookies: check.cookies, cache: check.cache, kernel: check.kernel };
  saveBundle(bundle, file);
  return { file, bundle, check };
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
  let cacheRestored = null;
  if (bundle.cache && options.cache !== false) {
    // Priming open (hidden, no tabs) BEFORE the backup goes in: see restoreCacheIntoNew in cache.js.
    await ads.withProfile(created.profile_id, async () => {}, { ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0' });
    cacheRestored = restoreCacheIntoNew(bundle.cache, created.profile_id);
  }
  return {
    method: 'recreated',
    ...created,
    cacheRestored,
    fingerprintGaps: [
      ...(bundle.fingerprint?.measured ? [] : ['fingerprint was not measured at export: WebGL/CPU/memory not copied, noise seeds new']),
      ...(bundle.fingerprint?.measured && !bundle.noise?.seeds
        ? ['bundle has no noise seeds (exported before they could be read): canvas / webgl image / audio noise new, audio noise mode = wrapper default (on)']
        : []),
      // Recomputed, not bundle.fingerprint.gaps: an old bundle's list names core counts that can be set today.
      ...(bundle.fingerprint?.measured
        ? configFromMeasurement(bundle.fingerprint.measured, { noiseSeeds: Boolean(bundle.noise?.seeds), speech: bundle.settings?.config.speech_switch }).gaps
        : []),
      ...settingsForBundle(bundle).gaps,
      ...(created.rebuildGaps ?? []),
      ...noiseGaps(bundle.noise?.seeds),
      ...(created.launchArgs?.written === false ? [`launch args NOT written (${created.launchArgs.error}): a shown window is not coherent with the pinned screen`] : []),
      ...(created.languages?.written === false ? [`languages NOT written (${created.languages.error}): AdsPower matches them by IP (adds fr-FR on a VN proxy)`] : []),
      ...(created.noiseSeeds?.written === false ? [`noise seeds NOT written (${created.noiseSeeds.error}): canvas/webgl image/audio will differ`] : []),
      ...(created.clientHints?.written === false ? [`client hints NOT written (${created.clientHints.error}): uaData (platformVersion) follows the UA`] : []),
    ],
  };
}
