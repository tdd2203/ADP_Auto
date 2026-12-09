// Kernel list with weights (rule 7) and the ledger that counts new profiles for the quota.
//   data/kernel-settings.json  { versions: [{ version: "157", weight: 5 }, ...], updated_at }
//   data/kernel-ledger.jsonl   one line per new profile created by quota: { at, profile_id, version }
// data/ is git-ignored. Several processes (dashboard, CLI, scripts) share these files, so picking a
// version and recording the created profile happen under one lock file.
import fs from 'node:fs';
import path from 'node:path';
import { KernelVersionError, isChromeDownloaded } from './kernel.js';

/**
 * Used until the list is saved once (the dashboard edits it), so every new install starts here. Owner, 2026-12-10
 * (2026-12-07 on the owner's own Mac): new profiles use Chrome 158 only, on Windows and macOS alike. 155, 156 and 157
 * stay at weight 0 so bundles of those versions can still be recreated.
 */
export const DEFAULT_KERNEL_VERSIONS = Object.freeze([
  { version: '155', weight: 0 },
  { version: '156', weight: 0 },
  { version: '157', weight: 0 },
  { version: '158', weight: 1 },
]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A file system error in our words: its own message holds the full path. The code stays on the error. */
export function diskError(file, err, doing = 'ghi') {
  return Object.assign(new Error(`Không ${doing} được data/${path.basename(file)} (${err?.code ?? 'lỗi tệp'}).`), { code: err?.code });
}

/** Run file system work on a data file; whatever it throws comes out as a diskError. */
export function onDisk(file, work, doing) {
  try {
    return work();
  } catch (err) {
    throw err?.code ? diskError(file, err, doing) : err; // no code: not the file system's, and no path in it
  }
}

/**
 * @param {string} file
 * @returns {{versions:{version:string, weight:number}[], updated_at:string|null, is_default:boolean}}
 */
export function readKernelSettings(file) {
  if (!fs.existsSync(file)) {
    return { versions: DEFAULT_KERNEL_VERSIONS.map((v) => ({ ...v })), updated_at: null, is_default: true };
  }
  const data = JSON.parse(onDisk(file, () => fs.readFileSync(file, 'utf8'), 'đọc'));
  return { versions: data.versions, updated_at: data.updated_at ?? null, is_default: false };
}

/**
 * Check a kernel list. Throws KernelVersionError with `code` (and `version`) the dashboard can show:
 *   EMPTY, BAD_VERSION, DUPLICATE, BAD_WEIGHT (missing, negative or not a whole number),
 *   ZERO_TOTAL (every weight is 0), NOT_LISTED (not in get-kernel-list),
 *   NOT_DOWNLOADED (weight > 0 but not downloaded in AdsPower).
 * Weight 0 = kept in the list (a bundle with that version can still be recreated) but never
 * given to a new profile.
 * @param {{version:string|number, weight:number}[]} versions
 * @param {object[]} kernelList get-kernel-list (Chrome)
 * @returns {{version:string, weight:number}[]} normalised copy
 */
export function validateKernelVersions(versions, kernelList) {
  if (!Array.isArray(versions) || versions.length === 0) {
    throw new KernelVersionError('the kernel list is empty: keep at least one version', { code: 'EMPTY' });
  }
  const seen = new Set();
  const clean = versions.map((entry) => {
    const version = String(entry?.version ?? '').trim();
    if (!/^\d+$/.test(version)) throw new KernelVersionError(`"${version}" is not a Chrome major version (e.g. 157)`, { code: 'BAD_VERSION', version });
    if (seen.has(version)) throw new KernelVersionError(`Chrome ${version} is listed twice`, { code: 'DUPLICATE', version });
    seen.add(version);
    const weight = entry?.weight;
    if (!Number.isInteger(weight) || weight < 0) {
      throw new KernelVersionError(`Chrome ${version}: set a weight, a whole number 0 or more (got ${JSON.stringify(weight)})`, { code: 'BAD_WEIGHT', version });
    }
    if (!kernelList.some((k) => String(k.kernel_type).toLowerCase() === 'chrome' && String(k.kernel) === version)) {
      throw new KernelVersionError(`Chrome ${version} is not a kernel AdsPower offers (get-kernel-list)`, { code: 'NOT_LISTED', version });
    }
    if (weight > 0 && !isChromeDownloaded(kernelList, version)) {
      throw new KernelVersionError(`Chrome ${version} is not downloaded in AdsPower: download it there first, or set its weight to 0`, { code: 'NOT_DOWNLOADED', version });
    }
    return { version, weight };
  });
  if (!clean.some((v) => v.weight > 0)) {
    throw new KernelVersionError('every weight is 0: at least one version needs a weight above 0 for new profiles', { code: 'ZERO_TOTAL' });
  }
  return clean;
}

/**
 * Save the list. Saving a different list starts a new quota block (the count restarts).
 * @returns the saved settings
 */
export function writeKernelSettings(file, versions) {
  const current = readKernelSettings(file);
  const same = !current.is_default && JSON.stringify(current.versions) === JSON.stringify(versions);
  const data = { versions, updated_at: same ? current.updated_at : new Date().toISOString() };
  onDisk(file, () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
    fs.renameSync(tmp, file);
  });
  return { ...data, is_default: false };
}

/**
 * Versions of new profiles created since `since` (ISO time, null = all), oldest first.
 * @returns {string[]}
 */
export function readLedgerVersions(file, since = null) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of onDisk(file, () => fs.readFileSync(file, 'utf8'), 'đọc').split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // a torn last line from a crash: skip it
    }
    if (!since || entry.at > since) out.push(String(entry.version));
  }
  return out;
}

export function appendLedger(file, { profile_id, version }) {
  onDisk(file, () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), profile_id, version }) + '\n');
  });
}

/**
 * Run fn while holding `<file>` as a lock (created exclusively). Works across processes.
 * A lock older than staleMs (left by a killed process) is taken over.
 */
export async function withFileLock(lockFile, fn, { waitMs = 120_000, staleMs = 180_000, busy = 'Kernel quota lock is busy' } = {}) {
  onDisk(lockFile, () => fs.mkdirSync(path.dirname(lockFile), { recursive: true }));
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      fs.writeFileSync(lockFile, `${process.pid} ${new Date().toISOString()}\n`, { flag: 'wx' });
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw diskError(lockFile, err);
      try {
        if (Date.now() - fs.statSync(lockFile).mtimeMs > staleMs) {
          onDisk(lockFile, () => fs.rmSync(lockFile, { force: true }));
          continue;
        }
      } catch {
        continue; // removed meanwhile: try again
      }
      if (Date.now() > deadline) throw new Error(`${busy} (data/${path.basename(lockFile)}): another process holds it`);
      await sleep(200);
    }
  }
  try {
    return await fn();
  } finally {
    onDisk(lockFile, () => fs.rmSync(lockFile, { force: true }));
  }
}
