// Persist a profile's cookies, keyed by claude.ai sessionKey change detection.
// claude.ai uses an ABSOLUTE session expiry (~1 month from login) — visiting the
// site does NOT extend it (measured 2026-11-15). So the sessionKey only changes on
// a fresh login. On each login/refresh we read the current cookies, compare the
// sessionKey to what's stored, and re-save a full snapshot when it changed.
//
// Files live in data/cookies/<profile_id>.json (data/ is git-ignored).
import { connectCdp } from '../adspower/cdp.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = path.join(ROOT, 'data', 'cookies');

/** Read all browser cookies for an open profile via CDP (includes httpOnly). */
export async function readAllCookies(ws, { timeoutMs = 30_000 } = {}) {
  const cdp = await connectCdp(ws, { timeoutMs });
  try {
    const { cookies } = await cdp.send('Storage.getCookies');
    return cookies ?? [];
  } finally {
    cdp.close();
  }
}

/** The claude.ai session token value, or null if absent (logged out). */
export function getSessionKey(cookies) {
  const c = cookies.find((x) => x.name === 'sessionKey' && /(^|\.)claude\.ai$/.test(x.domain));
  return c ? c.value : null;
}

export function storePath(profileId) {
  return path.join(DIR, `${profileId}.json`);
}

/** Load the stored record for a profile, or null. */
export function loadStored(profileId) {
  const f = storePath(profileId);
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
}

/** Write a full cookie snapshot for a profile. */
export function saveCookies(profileId, cookies, extra = {}) {
  fs.mkdirSync(DIR, { recursive: true });
  const sk = cookies.find((x) => x.name === 'sessionKey' && /(^|\.)claude\.ai$/.test(x.domain));
  const record = {
    profileId,
    savedAt: new Date().toISOString(),
    sessionKey: sk ? sk.value : null,
    sessionKeyExpires: sk?.expires > 0 ? new Date(sk.expires * 1000).toISOString() : null,
    cookieCount: cookies.length,
    cookies,
    ...extra,
  };
  fs.writeFileSync(storePath(profileId), JSON.stringify(record, null, 2));
  return record;
}

/**
 * Read current cookies for an open profile, compare the sessionKey to what's
 * stored, and re-save a full snapshot when it changed (or on the first save).
 * @returns {Promise<{status:'saved-new'|'updated'|'unchanged'|'no-session', sessionKey:string|null}>}
 */
export async function syncSessionCookies(ws, profileId, { log = () => {} } = {}) {
  const cookies = await readAllCookies(ws);
  const current = getSessionKey(cookies);
  if (!current) {
    log(`  ${profileId}: no claude.ai sessionKey (logged out?) — nothing saved`);
    return { status: 'no-session', sessionKey: null };
  }
  const stored = loadStored(profileId);
  if (!stored) {
    saveCookies(profileId, cookies);
    log(`  ${profileId}: sessionKey saved (first time)`);
    return { status: 'saved-new', sessionKey: current };
  }
  if (stored.sessionKey === current) {
    log(`  ${profileId}: sessionKey unchanged`);
    return { status: 'unchanged', sessionKey: current };
  }
  saveCookies(profileId, cookies);
  log(`  ${profileId}: sessionKey changed → saved updated cookies`);
  return { status: 'updated', sessionKey: current };
}
