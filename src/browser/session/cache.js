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
import { defaultCacheRoot } from '../../platform/index.js';
import { loadDotEnv } from '../adspower/config.js';

// The default comes from src/platform (known on Windows; on macOS ADS_CACHE_DIR must be set).
loadDotEnv(); // read here, at import: .env must be loaded first, or on a Mac (no default folder) the root is empty
export const CACHE_ROOT = process.env.ADS_CACHE_DIR || defaultCacheRoot() || '';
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
  if (!root || !fs.existsSync(root)) return null;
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

/** true when backupCache leaves this path out ("a/b/c" with "/" separators): it or a parent folder is in SKIP. */
function isSkipped(rel) {
  const parts = rel.split('/');
  for (let i = 1; i <= parts.length; i++) if (SKIP.has(parts.slice(0, i).join('/'))) return true;
  return false;
}

/** Relative path ("/" separators) -> absolute path of every file under dir; with `skip`, minus what backupCache leaves out. */
function listFiles(dir, { skip = false } = {}) {
  const out = new Map();
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!e.isFile()) continue;
    const full = path.join(e.parentPath ?? e.path, e.name);
    const rel = path.relative(dir, full).split(path.sep).join('/');
    if (skip && isSkipped(rel)) continue;
    out.set(rel, full);
  }
  return out;
}

/**
 * Rule 1 (CLAUDE.md): before retire deletes a profile, read the backup back and compare it with the
 * profile's cache folder, which is still there and closed. Every file backupCache was meant to copy must
 * be in the backup with the same bytes (read in full, so the backup is known to be readable), and the
 * backup must still match the size and file count the bundle recorded. Read-only.
 * @param {{backup_dir:string, folder:string, bytes:number, files:number}} cache bundle.cache
 * @returns {{ok:boolean, problems:string[], files:number, bytes:number, lastVersion:string|null}}
 *          lastVersion: content of "Last Version" in the backup (the Chrome version that last ran the profile)
 */
export function checkCacheBackup(cache, profileId, { root = CACHE_ROOT } = {}) {
  const problems = [];
  const backup = path.resolve(PROJECT_ROOT, cache.backup_dir);
  if (!fs.existsSync(backup)) return { ok: false, problems: [`cache backup folder missing: ${cache.backup_dir}`], files: 0, bytes: 0, lastVersion: null };
  const copied = listFiles(backup);
  let bytes = 0;
  for (const full of copied.values()) bytes += fs.statSync(full).size;
  if (!copied.size || !bytes) problems.push('cache backup is empty');
  if (copied.size !== cache.files || bytes !== cache.bytes) {
    problems.push(`cache backup holds ${copied.size} files / ${bytes} bytes but the bundle recorded ${cache.files} / ${cache.bytes}`);
  }
  const src = findCacheDir(profileId, root);
  if (!src) {
    problems.push(`the profile's cache folder is not under ${root} any more: cannot compare the backup with it`);
  } else {
    if (path.basename(src) !== cache.folder) problems.push(`cache folder is ${path.basename(src)} but the backup was taken from ${cache.folder}`);
    const missing = [];
    const differ = [];
    for (const [rel, full] of listFiles(src, { skip: true })) {
      const copy = copied.get(rel);
      if (!copy) missing.push(rel);
      else if (!fs.readFileSync(full).equals(fs.readFileSync(copy))) differ.push(rel);
    }
    const some = (list) => list.slice(0, 3).join(', ') + (list.length > 3 ? ', ...' : '');
    if (missing.length) problems.push(`${missing.length} file(s) of the cache folder are not in the backup (${some(missing)})`);
    if (differ.length) problems.push(`${differ.length} file(s) differ between the cache folder and the backup (${some(differ)})`);
  }
  const lv = copied.get('Last Version');
  const lastVersion = lv ? fs.readFileSync(lv, 'utf8').trim() || null : null;
  return { ok: problems.length === 0, problems, files: copied.size, bytes, lastVersion };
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
 * Top-level files the AdsPower launcher writes into a data folder at each open (API session, measured
 * 2026-11-15 from the launch line): StaticConfig / DynamicConfig / CookiesFile = "<hex32>",
 * WebGLFP = "<hex32>_Other", CustomIcon = "<hex32>.ico", plus its bookkeeping files. They belong to the
 * profile that wrote them and are never copied into another profile.
 * @param {string} rel path relative to the data folder, "/" separators
 */
export function isLauncherFile(rel) {
  if (rel.includes('/')) return false;
  return /^[0-9a-f]{32}/i.test(rel) || /^sf_.*\.txt$/.test(rel) || /_updated_time$/.test(rel) ||
    ['lockfile', 'DevToolsActivePort', 'BrowserMessage'].includes(rel);
}

/**
 * Put a backup into a profile RECREATED from the bundle (a new profile_id), which restoreProfile has
 * opened once already so AdsPower set it up with its own data folder.
 * Measured 2026-11-15 (TEST, Chrome 156, hidden, seeds written): any folder present before the new
 * profile's first open (even an empty Default/) or the source's launcher files copied over it make the
 * canvas and webgl image noise differ from the source; opening it once first, keeping its own launcher
 * files and copying everything else from the backup keeps them equal.
 * Removes what the priming open wrote (except the launcher files), then copies the backup minus the
 * source's launcher files. Only for a profile created moments ago in the same restore: nobody has used it.
 */
export function restoreCacheIntoNew(cache, profileId, { root = CACHE_ROOT } = {}) {
  const backup = path.resolve(PROJECT_ROOT, cache.backup_dir);
  if (!fs.existsSync(backup)) throw new Error(`Cache backup not found: ${cache.backup_dir}`);
  const dir = findCacheDir(profileId, root);
  if (!dir) throw new Error(`${profileId} has no data folder: open it once before copying the backup in (restoreProfile does)`);
  for (const name of fs.readdirSync(dir)) {
    if (!isLauncherFile(name)) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
  fs.cpSync(backup, dir, {
    recursive: true,
    filter: (p) => {
      const rel = path.relative(backup, p).split(path.sep).join('/');
      return !rel || !isLauncherFile(rel);
    },
  });
  return { folder: path.basename(dir), ...stats(dir) };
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
