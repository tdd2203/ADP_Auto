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

// Plain-text export, one line per account. Change SESSION_SEP / formatSessionLine
// here to change the on-disk format everywhere.
export const SESSION_SEP = '------';
export function formatSessionLine(email, value) {
  return `${email}${SESSION_SEP}${value}`;
}
export function sessionsFilePath() {
  return path.join(DIR, 'sessions.txt');
}

// Insert or replace the line for `email` in data/cookies/sessions.txt.
export function upsertSessionLine(email, value) {
  fs.mkdirSync(DIR, { recursive: true });
  const f = sessionsFilePath();
  const lines = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean) : [];
  const line = formatSessionLine(email, value);
  const idx = lines.findIndex((l) => l.startsWith(email + SESSION_SEP));
  if (idx >= 0) lines[idx] = line; else lines.push(line);
  fs.writeFileSync(f, lines.join('\n') + '\n');
  return line;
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
 * When `email` is given, also keep its line in sessions.txt (email------sessionKey)
 * current.
 * @returns {Promise<{status:'saved-new'|'updated'|'unchanged'|'no-session', sessionKey:string|null}>}
 */
export async function syncSessionCookies(ws, profileId, { email, log = () => {} } = {}) {
  const cookies = await readAllCookies(ws);
  const current = getSessionKey(cookies);
  if (!current) {
    log(`  ${profileId}: no claude.ai sessionKey (logged out?) — nothing saved`);
    return { status: 'no-session', sessionKey: null };
  }
  const stored = loadStored(profileId);
  const changed = !stored || stored.sessionKey !== current;
  if (changed) saveCookies(profileId, cookies, email ? { email } : {});
  if (email) upsertSessionLine(email, current); // keep email------sessionKey line current
  const status = changed ? (stored ? 'updated' : 'saved-new') : 'unchanged';
  log(`  ${profileId}: sessionKey ${status}${email ? ' (+ sessions.txt)' : ''}`);
  return { status, sessionKey: current };
}
