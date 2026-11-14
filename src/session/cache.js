// Back up and put back AdsPower's per-profile browser data folder:
//   <cache root>\<profile_id>_<suffix>   (default root C:\.ADSPOWER_GLOBAL\cache, suffix e.g. "_i7krmy")
// It is a full Chrome user-data dir: localStorage, IndexedDB, history, saved passwords, extensions.
//
// Measured 2026-11-14 on TEST profiles (#40, #41):
// - delete-browser removes this folder; restore-recycle-bin does not bring it back, and the folder
//   does not exist before the profile's first open (same for a newly created profile).
// - Copying a backup into <id>_<suffix> before the first open: localStorage, IndexedDB and cookies
//   all come back, both for the restored profile (fingerprint 21/21 unchanged) and for a brand-new one.
// The folder holds login data (encrypted for this Windows user) and must stay under data/ (git-ignored).
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../adspower/index.js';

export const CACHE_ROOT = process.env.ADS_CACHE_DIR || 'C:\\.ADSPOWER_GLOBAL\\cache';
export const CACHE_BACKUP_DIR = path.join(PROJECT_ROOT, 'data', 'cache-backups');

// Folders Chrome rebuilds by itself (HTTP cache, compiled code, GPU/shader caches, crash dumps).
// Skipping them cut profile #15's backup from 63 MB to about 14 MB.
const SKIP = new Set([
  'Default/Cache', 'Default/Code Cache', 'Default/GPUCache', 'Default/GPUCache64',
  'Default/DawnGraphiteCache64', 'Default/DawnWebGPUCache64', 'GrShaderCache', 'GrShaderCache64',
  'GPUPersistentCache', 'GraphiteDawnCache', 'ShaderCache', 'Crashpad',
]);

/** Absolute path of a profile's cache folder, or null when it does not exist (deleted / never opened). */
export function findCacheDir(profileId, root = CACHE_ROOT) {
  if (!fs.existsSync(root)) return null;
  const name = fs.readdirSync(root).find((d) => d.startsWith(`${profileId}_`));
  return name ? path.join(root, name) : null;
}

function stats(dir) {
  let bytes = 0;
  let files = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!e.isFile()) continue;
    files++;
    bytes += fs.statSync(path.join(e.parentPath ?? e.path, e.name)).size;
  }
  return { bytes, files };
}

/**
 * Copy a CLOSED profile's cache folder to data/cache-backups/<id>-<stamp>/.
 * @returns {{backup_dir:string, folder:string, bytes:number, files:number, backed_up_at:string}}
 *          backup_dir is relative to the project root
 */
export function backupCache(profileId, { root = CACHE_ROOT, stamp = new Date().toISOString().replace(/[:.]/g, '-') } = {}) {
  const src = findCacheDir(profileId, root);
  if (!src) throw new Error(`No cache folder for ${profileId} under ${root} (never opened, or a different cache root: set ADS_CACHE_DIR)`);
  const dest = path.join(CACHE_BACKUP_DIR, `${profileId}-${stamp}`);
  fs.mkdirSync(CACHE_BACKUP_DIR, { recursive: true });
  fs.cpSync(src, dest, {
    recursive: true,
    filter: (p) => !SKIP.has(path.relative(src, p).split(path.sep).join('/')),
  });
  return { backup_dir: path.relative(PROJECT_ROOT, dest), folder: path.basename(src), ...stats(dest), backed_up_at: new Date().toISOString() };
}

/**
 * Copy a backup into the cache folder of `profileId` (the restored one, or a new one).
 * The profile must be closed and must not have a cache folder yet (i.e. not opened since restore/create),
 * so this never overwrites data a browser has written.
 * @param {{backup_dir:string, folder:string}} cache bundle.cache
 */
export function restoreCache(cache, profileId, { root = CACHE_ROOT } = {}) {
  const backup = path.resolve(PROJECT_ROOT, cache.backup_dir);
  if (!fs.existsSync(backup)) throw new Error(`Cache backup not found: ${cache.backup_dir}`);
  const existing = findCacheDir(profileId, root);
  if (existing) {
    throw new Error(`${profileId} already has a cache folder (${path.basename(existing)}): it was opened after restore/create. Not overwriting.`);
  }
  const suffix = cache.folder.slice(cache.folder.indexOf('_')); // "_i7krmy"
  const target = path.join(root, `${profileId}${suffix}`);
  fs.cpSync(backup, target, { recursive: true });
  return { folder: path.basename(target), ...stats(target) };
}
