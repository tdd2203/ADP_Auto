// Saved data of an email account, from the moment the email is linked to a profile until the
// email is removed (owner's rule, 2026-11-15):
//   - first save: a bundle (cookies, UA, proxy, measured fingerprint) written when the email is linked
//   - afterwards only the COOKIES of that bundle are refreshed when they change; config and
//     fingerprint of the first save are the baseline and are never rewritten here
//   - REMOVE_GRACE_DAYS after an email is removed, every saved file of it is deleted for good
// Profiles with no email get none of this.
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../browser/adspower/index.js';
import { exportProfile, saveBundle, loadBundle, BUNDLE_DIR, CACHE_BACKUP_DIR } from '../browser/session/index.js';
import { storePath, sessionsFilePath, SESSION_SEP } from '../tasks/claude/cookie-store.js';
import { listBundles } from './bundles.js';
import { baselineBundles } from './vault.js';
import { profileNameFor } from './accounts.js';
import { hostNeedsMeasuredBundle } from './host-needs.js';

const SYNC_EVERY_MS = (Number(process.env.UI_COOKIE_SYNC_MIN) || 30) * 60_000;
const PURGE_EVERY_MS = 60 * 60_000;
const RETRY_FIRST_SAVE_MS = 6 * 60 * 60_000;

/** Order-independent text of a cookie list: equal text = nothing changed. */
function signature(cookies) {
  return cookies
    .map((c) => JSON.stringify(Object.keys(c).sort().map((k) => [k, c[k]])))
    .sort()
    .join('\n');
}

/** First save of a profile: a new bundle. measure opens the (closed) profile hidden once; measured: a measurement
 * from the profile's one open (the check after a create), used instead and nothing is opened. */
export async function saveBaseline(ads, profileId, { measure = true, measured = null } = {}) {
  const bundle = await exportProfile(ads, profileId, measured ? { measured } : { measure });
  const file = saveBundle(bundle);
  return { file: path.basename(file), bundle };
}

/**
 * Refresh the cookies inside a profile's baseline bundle when they differ from what AdsPower
 * stores now. Nothing else in the bundle is touched. An empty answer never replaces saved cookies.
 * @returns {Promise<{status:'no-baseline'|'empty'|'unchanged'|'updated', count?:number, before?:number}>}
 */
export async function syncCookies(ads, profileId) {
  const base = baselineBundles().get(profileId);
  if (!base) return { status: 'no-baseline' };
  const fresh = await ads.getCookies(profileId);
  if (!fresh.length) return { status: 'empty' };
  const file = path.join(BUNDLE_DIR, base.file);
  const bundle = loadBundle(file);
  if (signature(fresh) === signature(bundle.cookies)) return { status: 'unchanged', count: fresh.length };
  const before = bundle.cookies.length;
  bundle.cookies = fresh;
  bundle.cookies_updated_at = new Date().toISOString();
  saveBundle(bundle, file);
  return { status: 'updated', count: fresh.length, before };
}

const inside = (dir, target) => {
  const rel = path.relative(dir, target);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/**
 * Delete for good every saved file of a removed email: its bundles, their browser-data backups,
 * the cookie snapshot of the refresh tool and its line in sessions.txt, and the dashboard's own
 * records. The profile itself was deleted when the email was removed (AdsPower recycle bin).
 */
export function purgeSavedData(tomb, { state, persist }) {
  const ids = new Set(tomb.profileIds ?? []);
  const out = { bundles: 0, cacheBackups: 0, cookieFiles: 0 };
  for (const b of listBundles()) {
    if (b.error || !ids.has(b.source.id)) continue;
    const file = path.join(BUNDLE_DIR, b.file);
    const dir = loadBundle(file).cache?.backup_dir;
    const abs = dir ? path.resolve(PROJECT_ROOT, dir) : null;
    if (abs && inside(CACHE_BACKUP_DIR, abs) && fs.existsSync(abs)) {
      fs.rmSync(abs, { recursive: true, force: true });
      out.cacheBackups++;
    }
    fs.rmSync(file, { force: true });
    out.bundles++;
  }
  for (const id of ids) {
    const f = storePath(id);
    if (fs.existsSync(f)) {
      fs.rmSync(f, { force: true });
      out.cookieFiles++;
    }
    delete state.login[id];
    delete state.fidelity[id];
    delete state.emails[id];
    // Score records carry the profile name, which is the email.
    if (state.scores) state.scores = state.scores.filter((r) => r.profileId !== id);
    // The recycle bin keeps the profile longer than this: a lock must still be there if it comes back.
    if (state.gate?.[id]?.status === 'pass') delete state.gate[id];
    delete state.opens?.[id];
  }
  // An attempt that failed the gate and was deleted was never linked, but its score carries the email as its name.
  const named = profileNameFor(tomb.email).toLowerCase();
  if (state.scores) state.scores = state.scores.filter((r) => String(r.name).toLowerCase() !== named);
  const sessions = sessionsFilePath();
  if (fs.existsSync(sessions)) {
    const lines = fs.readFileSync(sessions, 'utf8').split(/\r?\n/).filter(Boolean);
    const kept = lines.filter((l) => !l.toLowerCase().startsWith(tomb.email + SESSION_SEP));
    if (kept.length !== lines.length) fs.writeFileSync(sessions, kept.length ? `${kept.join('\n')}\n` : '');
  }
  persist();
  return out;
}

/**
 * Background work: cookie refresh for linked profiles (every SYNC_EVERY_MS, and right after a
 * profile closes, which is when AdsPower stores its latest cookies) and the purge of removed emails.
 * @param {object} deps
 * @param {(profileId:string)=>void} deps.onMissing called for a linked profile that has no baseline yet
 * @param {boolean} [deps.needsMeasured] the first save has to measure, so it waits until the profile is closed
 * @param {number} [deps.retryMs] after a failed first save (firstSaveFailed), how long before another automatic
 *   one: each attempt opens the profile, and its close brings the profile straight back here
 */
export function createRetention({ ads, store, monitor, jobs, state, persist, hub, onMissing = () => {}, needsMeasured = hostNeedsMeasuredBundle(), retryMs = RETRY_FIRST_SAVE_MS }) {
  const failedAt = new Map();
  let chain = Promise.resolve();
  const queued = new Set();
  const last = {}; // profile id -> { at, status, count }

  async function one(id) {
    queued.delete(id);
    if (!store.byProfile(id)) return;
    if (jobs.claims.has(id)) {
      // A job is using the profile (often the one that just closed it): read once it is done.
      setTimeout(() => sync(id), 15_000).unref();
      return;
    }
    if (monitor.profilesAt && !monitor.profile(id)) return; // deleted: nothing to read
    try {
      const r = await syncCookies(ads, id);
      last[id] = { at: Date.now(), ...r };
      if (r.status === 'no-baseline' && !(Date.now() - failedAt.get(id) < retryMs)) {
        // Where a measurement is required an open profile cannot be saved yet: its close brings it back here.
        // Asked live: the monitor's list is only fresh while a page is connected.
        if (!(needsMeasured && (await ads.getActive(id)).active)) onMissing(id);
      }
      if (r.status === 'updated') hub?.send('vault-changed', { profileId: id });
    } catch (err) {
      last[id] = { at: Date.now(), status: 'error', error: err.message };
    }
  }

  /** Queue a cookie refresh for these profile ids (linked ones only; duplicates collapse). */
  function sync(ids) {
    for (const id of [].concat(ids ?? []).map(String)) {
      if (queued.has(id) || !store.byProfile(id)) continue;
      queued.add(id);
      chain = chain.then(() => one(id));
    }
    return chain;
  }

  function purgeDue(now = Date.now()) {
    const done = [];
    for (const tomb of store.removed()) {
      if (tomb.purgedAt || tomb.purgeAt > now) continue;
      try {
        const result = purgeSavedData(tomb, { state, persist });
        store.markPurged(tomb, result);
        done.push({ email: tomb.email, ...result });
        console.log(`Đã xóa hẳn dữ liệu của ${tomb.email}: ${result.bundles} bản lưu, ${result.cacheBackups} bản sao dữ liệu trình duyệt, ${result.cookieFiles} file cookie.`);
      } catch (err) {
        console.error(`Chưa xóa hẳn được dữ liệu của ${tomb.email}: ${err.message}`);
      }
    }
    if (done.length) hub?.send('vault-changed', {});
    return done;
  }

  return {
    sync,
    purgeDue,
    last,
    firstSaveFailed: (id) => failedAt.set(String(id), Date.now()),
    firstSaveDeferred: (id) => failedAt.delete(String(id)),
    start() {
      monitor.onClosed = (ids) => sync(ids);
      const all = () => (monitor.api.up === false ? null : sync(store.all().map((a) => a.profileId).filter(Boolean)));
      setTimeout(() => purgeDue(), 5_000).unref();
      setInterval(() => purgeDue(), PURGE_EVERY_MS).unref();
      setTimeout(all, 60_000).unref();
      setInterval(all, SYNC_EVERY_MS).unref();
    },
  };
}
