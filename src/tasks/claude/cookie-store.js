// Persist a profile's cookies, re-saving when the claude.ai login changes.
// We export the WHOLE claude.ai cookie set (not a single chosen cookie) — the owner
// decides how to use it. claude.ai carries the login in `sessionKey` and, since
// ~Nov 2026, also `sessionKeyV3`; we watch BOTH for change detection so a fresh login
// is never missed, while everything (routingHint, lastActiveOrg, cf_*, …) is exported.
// claude.ai uses an ABSOLUTE session expiry (~1 month) — visiting does NOT extend it
// (measured 2026-11-15) — so the session cookies only change on a fresh login.
//
// Files: data/cookies/<profile_id>.json (full snapshot) and data/cookies/sessions.txt
// (one line per email: email------<JSON array of that account's claude.ai cookies>).
// data/ is git-ignored.
import { connectCdp } from '../../browser/adspower/cdp.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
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

const isClaudeDomain = (c) => /(^|\.)claude\.ai$/.test(c.domain);

/** Every claude.ai cookie — the full set we export (the owner decides how to use it). */
export function getClaudeCookies(cookies) {
  return cookies.filter(isClaudeDomain);
}

// The login lives in sessionKey and (since ~Nov 2026) sessionKeyV3; watch both.
const SESSION_NAMES = ['sessionKey', 'sessionKeyV3'];

/** Signature of the claude.ai session cookies — same signature ⇒ same login. */
export function sessionSignature(cookies) {
  return getClaudeCookies(cookies)
    .filter((c) => SESSION_NAMES.includes(c.name))
    .map((c) => `${c.name}=${c.value}`)
    .sort()
    .join('|');
}

/** The claude.ai session token value (sessionKey, else sessionKeyV3), or null. Kept for reference. */
export function getSessionKey(cookies) {
  const pick = (name) => cookies.find((x) => x.name === name && isClaudeDomain(x))?.value ?? null;
  return pick('sessionKey') ?? pick('sessionKeyV3');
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

/** Write a full cookie snapshot for a profile (all cookies, plus a claude.ai session signature). */
export function saveCookies(profileId, cookies, extra = {}) {
  fs.mkdirSync(DIR, { recursive: true });
  const claude = getClaudeCookies(cookies);
  const find = (name) => claude.find((x) => x.name === name) ?? null;
  const expIso = (c) => (c && c.expires > 0 ? new Date(c.expires * 1000).toISOString() : null);
  const sk = find('sessionKey');
  const skV3 = find('sessionKeyV3');
  const record = {
    profileId,
    savedAt: new Date().toISOString(),
    // For reference only; the full set lives in `cookies` below.
    sessionKey: sk?.value ?? null,
    sessionKeyExpires: expIso(sk),
    sessionKeyV3: skV3?.value ?? null,
    sessionKeyV3Expires: expIso(skV3),
    sessionSignature: sessionSignature(cookies),
    claudeCookieCount: claude.length,
    cookieCount: cookies.length,
    cookies,
    ...extra,
  };
  fs.writeFileSync(storePath(profileId), JSON.stringify(record, null, 2));
  return record;
}

/**
 * Read current cookies for an open profile and re-save a full snapshot when the
 * claude.ai login changed (sessionKey or sessionKeyV3), or on the first save.
 * The WHOLE claude.ai cookie set is exported — the owner decides how to use it.
 * With `email`, sessions.txt carries that account's full claude.ai cookie set as
 * JSON on one line (email------<json array>), kept current every sync.
 * @returns {Promise<{status:'saved-new'|'updated'|'unchanged'|'no-session', claudeCookieCount:number}>}
 */
export async function syncSessionCookies(ws, profileId, { email, log = () => {} } = {}) {
  const cookies = await readAllCookies(ws);
  const claude = getClaudeCookies(cookies);
  if (!claude.length) {
    log(`  ${profileId}: no claude.ai cookies (logged out?) — nothing saved`);
    return { status: 'no-session', claudeCookieCount: 0 };
  }
  const stored = loadStored(profileId);
  const changed = !stored || stored.sessionSignature !== sessionSignature(cookies);
  if (changed) saveCookies(profileId, cookies, email ? { email } : {});
  // sessions.txt holds the FULL claude.ai cookie set for this email (owner's to use).
  if (email) upsertSessionLine(email, JSON.stringify(claude));
  const status = changed ? (stored ? 'updated' : 'saved-new') : 'unchanged';
  log(`  ${profileId}: claude cookies ${status} (${claude.length})${email ? ' (+ sessions.txt)' : ''}`);
  return { status, claudeCookieCount: claude.length };
}
