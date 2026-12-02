// One profile, one machine. Owner, 2026-12-03: "Mỗi máy một profile", then
// "máy nào sẽ tạo theo máy đó k được lẫn lộn như thế" (each computer makes its own profiles, to match
// itself; no mixing).
//
// Why: the pictures a profile draws come from the computer it is opened on. AdsPower changes the GPU
// label but not what the GPU can do (measured 2026-12-02 on the Windows host, src/browser/adspower/README.md).
// The owner saw profile 737 show one canvas on the Mac and another on the Windows PC (owner's observation,
// 2026-12-02; the project has not measured a second computer). One login seen with two canvases is what
// this rule prevents: an account used from two computers gets two profiles, each made on its own computer
// and logged in there, and a profile is opened only on the computer it has been used on.
//
// MIXED = a profile used on a computer of another system than the one its User-Agent claims (a macOS
// profile on the Windows PC, a Windows profile on the Mac, an Android or Linux profile on either). Six
// macOS profiles were in use on the Windows PC when the rule was made (measured 2026-12-03). A mixed
// profile is allowed only while it is an EXISTING one: it has been opened before, and it is placed on
// this computer by its browser-data folder or by the owner. It can then still be opened, because
// exporting or retiring it needs an open, and is returned as 'mixed' so that it gets made again for this
// computer. A mixed profile is never made anew: one that claims another system and is not known to have
// been opened before is refused whatever else is true of it, a rebuild whose folder was already put
// back included.
//
// What decides, in this order:
//   1. the owner's assignment of the profile away from this computer;
//   2. for a profile that claims another system: the test for an existing mixed profile, above;
//   3. the owner's assignment of the profile to this computer;
//   4. whether this computer holds the profile's browser-data folder. On Windows AdsPower makes that
//      folder at the first open (src/browser/session/cache.js; not measured on macOS), and the tool's
//      restore puts it back from a backup, so "holds the folder" is the best available sign of "has been
//      used here", not proof of it;
//   5. with no folder here: AdsPower's last_open_time. Opened before means it is used somewhere else;
//   6. with no folder here and never opened: it is new, and this computer becomes its home.
//
// This file only decides. Finding the folder, reading last_open_time and keeping the owner's assignments
// are the caller's job, so this folder still imports nothing from src/browser.
// Not built when this was written: nothing calls the rule (it is not wired into openProfile or
// createProfile), nothing stores an owner's assignment, nothing shows 'mixed'.
//
// NOT covered:
// - a profile opened on both computers (737, by the owner's account; its folder on the Mac was not
//   measured): on the computer whose system it does not claim it is 'mixed', and it stays allowed there
//   while its folder is there, until the owner assigns it away;
// - a folder deleted or lost on the profile's own computer: the profile is refused there until the owner
//   assigns it, or a restore puts the folder back before the open;
// - a bundle carried to another computer of the same system and rebuilt there: the new profile is 'new'
//   and the login travels with its cookies; no bundle records which computer made it;
// - opens and new profiles made in the AdsPower window itself, which this code never sees: one such open
//   makes the folder and so makes that computer look like home.

/** @typedef {'windows'|'mac'|'other'} OsFamily */
/** @typedef {'home'|'mixed'|'new'|'foreign'|'unchecked'|'unknown'} Place */

const OS_FAMILIES = ['windows', 'mac', 'other'];
const LABEL = { windows: 'Windows', mac: 'macOS', other: 'neither Windows nor macOS' };
const OWN_PROFILES = 'each computer makes its own profiles';

/**
 * The operating system a User-Agent claims, read from its platform part: the first parenthesised group,
 * "Mozilla/5.0 (<platform>) ...". Words elsewhere in the string say nothing about the platform.
 * A platform that names both Windows and a Mac is 'other'. An iPad in desktop mode sends a Mac platform
 * and is read as 'mac': the claim is what counts here.
 * @param {unknown} ua
 * @returns {OsFamily|null} null when there is no User-Agent to read
 */
export function uaOsFamily(ua) {
  const text = typeof ua === 'string' ? ua.trim() : '';
  if (!text) return null;
  const platform = /\(([^)]*)\)/.exec(text)?.[1] ?? '';
  // Phones and tablets first: an Android platform also says "Linux", an iPhone platform also says "Mac OS X".
  if (/\b(Android|iPhone|iPad|iPod)\b/i.test(platform)) return 'other';
  const windows = /\bWindows\s+NT\b/i.test(platform);
  const mac = /\bMacintosh\b/i.test(platform);
  if (windows && !mac) return 'windows';
  if (mac && !windows) return 'mac';
  return 'other';
}

/**
 * The operating system of the computer this process runs on. Unlike detectHostOs (host.js) it does not
 * look at the CPU and never throws: an Intel Mac is still a Mac for this rule.
 * @param {{platform?:string}} [env] injectable for tests
 * @returns {OsFamily}
 */
export function hostOsFamily({ platform = process.platform } = {}) {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'mac';
  return 'other';
}

/**
 * AdsPower's `last_open_time` (get-browser-list) as "has this profile ever been opened?".
 * A profile that was never opened reports "0" (measured 2026-12-03 on a new TEST- profile); an opened one
 * reports Unix seconds as a string (seen the same day: "1796231027").
 * @param {unknown} lastOpenTime
 * @returns {boolean|null} null when the field is missing, empty or not a number: not known
 */
export function openedBeforeFrom(lastOpenTime) {
  if (typeof lastOpenTime !== 'string' && typeof lastOpenTime !== 'number') return null;
  if (String(lastOpenTime).trim() === '') return null;
  const seconds = Number(lastOpenTime);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return seconds > 0;
}

/** true / false as given, null for "not known"; anything else is a caller bug. */
function triState(value, name) {
  if (value === true || value === false) return value;
  if (value === null || value === undefined) return null;
  throw new Error(`checkProfileHost: ${name} must be true, false or null, got ${JSON.stringify(value)}`);
}

function assertOsFamily(hostOs, who) {
  if (!OS_FAMILIES.includes(hostOs)) {
    throw new Error(`${who}: hostOs must be one of ${OS_FAMILIES.join(', ')}, got ${JSON.stringify(hostOs)}`);
  }
}

/**
 * Does a claimed system match the computer? true / false when the two can be compared. null when they
 * cannot: there is no claim, or both are 'other', which is a bucket of different systems.
 */
function osMatchOf(claimedOs, hostOs) {
  if (claimedOs === null) return null;
  if (claimedOs === 'other' && hostOs === 'other') return null;
  return claimedOs === hostOs;
}

/**
 * May this profile be opened on this computer?
 *
 *   the owner assigned it away from this computer                          -> 'foreign'    refused
 *   it claims another system than this computer, and
 *       it is not known to have been opened before                         -> 'foreign'    refused (a mixed profile is never made anew)
 *       opened before; the owner assigned it here, or its folder is here   -> 'mixed'      allowed, to be made again for this computer
 *       opened before; the folder could not be looked for                  -> 'unchecked'  refused
 *       opened before; no folder here                                      -> 'foreign'    refused
 *   it claims this system, or its claim cannot be compared, and
 *       the owner assigned it here, or its folder is here                  -> 'home'       allowed
 *       the folder could not be looked for (and it is not brand new)       -> 'unchecked'  refused
 *       no folder here; opened before                                      -> 'foreign'    refused
 *       no folder here; never opened; it claims this system                -> 'new'        allowed (this computer becomes its home)
 *       anything else                                                      -> 'unknown'    allowed, `reason` says what is missing
 *
 * A claim cannot be compared when the profile has no User-Agent, or when both the claim and this computer
 * are neither Windows nor macOS. A profile nobody has opened yet has no folder anywhere, so
 * `folderHere: null` together with `openedBefore: false` is read as "no folder here".
 * @param {object} [input]
 * @param {unknown} [input.ua]                 the profile's User-Agent
 * @param {OsFamily} [input.hostOs]            defaults to this computer
 * @param {boolean|null} [input.folderHere]    this computer holds the profile's browser-data folder; null = could not look
 * @param {boolean|null} [input.openedBefore]  the profile has been opened on some computer (openedBeforeFrom); null = not known
 * @param {'home'|'away'|null} [input.ownerPick] the owner's assignment of this profile for this computer
 * @returns {{ok:boolean, place:Place, profileOs:OsFamily|null, hostOs:OsFamily, osMatch:boolean|null, reason:string|null}}
 *   osMatch: null when the claim cannot be compared
 */
export function checkProfileHost({ ua, hostOs = hostOsFamily(), folderHere, openedBefore, ownerPick = null } = {}) {
  assertOsFamily(hostOs, 'checkProfileHost');
  if (ownerPick !== null && ownerPick !== undefined && ownerPick !== 'home' && ownerPick !== 'away') {
    throw new Error(`checkProfileHost: ownerPick must be 'home', 'away' or null, got ${JSON.stringify(ownerPick)}`);
  }
  const before = triState(openedBefore, 'openedBefore');
  let folder = triState(folderHere, 'folderHere');
  if (folder === null && before === false) folder = false; // never opened anywhere: no folder anywhere

  const profileOs = uaOsFamily(ua);
  const osMatch = osMatchOf(profileOs, hostOs);
  const verdict = (ok, place, reason) => ({ ok, place, profileOs, hostOs, osMatch, reason });
  const allow = (place, reason = null) => verdict(true, place, reason);
  const refuse = (place, reason) => verdict(false, place, reason);
  const noFolder = 'this computer holds no browser-data folder for it';
  const unchecked = 'whether this computer holds its browser-data folder could not be checked';
  const elsewhere = `${noFolder} although it has been opened before: it was opened on another computer, or its folder here was deleted`;

  if (ownerPick === 'away') return refuse('foreign', 'the owner assigned it to another computer');

  if (osMatch === false) {
    const otherOs = `it claims ${LABEL[profileOs]} and this computer is ${LABEL[hostOs]}`;
    const mixed = 'a mixed profile, to be made again for this computer';
    if (before === false) return refuse('foreign', `nobody has opened it yet, and ${otherOs}: ${OWN_PROFILES}`);
    if (before === null) return refuse('foreign', `${otherOs}, and whether it has been opened before is not known: ${OWN_PROFILES}`);
    if (ownerPick === 'home') return allow('mixed', `the owner assigned it to this computer, but ${otherOs}: ${mixed}`);
    if (folder === true) return allow('mixed', `this computer holds its browser-data folder, but ${otherOs}: ${mixed}`);
    return folder === null ? refuse('unchecked', unchecked) : refuse('foreign', elsewhere);
  }

  if (ownerPick === 'home' || folder === true) return allow('home');
  if (folder === null) return refuse('unchecked', unchecked);
  if (before === true) return refuse('foreign', elsewhere);
  if (osMatch === null) {
    return allow('unknown', profileOs
      ? `${noFolder}, and neither its User-Agent nor this computer names Windows or macOS`
      : `${noFolder}, and it has no User-Agent to read`);
  }
  if (before === false) return allow('new');
  return allow('unknown', `${noFolder}; whether another computer has opened it is not known`);
}

/** The system an entry of `fingerprint_config.random_ua.ua_system_version` names ("Windows 11", "Mac OS X 13"). */
function systemNameFamily(name) {
  if (/^Windows\b/i.test(name) && !/^Windows\s+Phone\b/i.test(name)) return 'windows';
  if (/^(Mac\s*OS|macOS)\b/i.test(name)) return 'mac';
  return 'other';
}

/**
 * May a profile with these settings be MADE on this computer? Each computer makes its own profiles: a
 * profile that would claim another system is refused before it exists.
 * The claim comes from the fixed User-Agent when there is one; with a fixed User-Agent the API ignores
 * random_ua (measured 2026-11-14, src/browser/adspower/README.md). Otherwise it comes from every entry
 * of `random_ua.ua_system_version`. With neither, nothing names a system and the `ads` CLI fills in this
 * computer's own (same README): allowed, `osMatch: null`.
 * @param {object} [input]
 * @param {unknown} [input.ua]                         fingerprint_config.ua
 * @param {string|string[]|null} [input.systemVersions] fingerprint_config.random_ua.ua_system_version
 * @param {OsFamily} [input.hostOs]                    defaults to this computer
 * @returns {{ok:boolean, claimed:OsFamily[], hostOs:OsFamily, osMatch:boolean|null, reason:string|null}}
 *   osMatch: null when there is no claim, or a claim that cannot be compared
 */
export function checkProfileCreate({ ua, systemVersions, hostOs = hostOsFamily() } = {}) {
  assertOsFamily(hostOs, 'checkProfileCreate');
  const claims = [];
  const uaOs = uaOsFamily(ua);
  if (uaOs) {
    claims.push({ from: 'its User-Agent', os: uaOs });
  } else {
    for (const entry of [].concat(systemVersions ?? [])) {
      if (typeof entry !== 'string' || !entry.trim()) {
        throw new Error(`checkProfileCreate: systemVersions must hold non-empty strings, got ${JSON.stringify(entry)}`);
      }
      claims.push({ from: `ua_system_version ${JSON.stringify(entry.trim())}`, os: systemNameFamily(entry.trim()) });
    }
  }
  const claimed = claims.map((c) => c.os);
  const wrong = claims.find((c) => osMatchOf(c.os, hostOs) === false);
  if (wrong) {
    return { ok: false, claimed, hostOs, osMatch: false, reason: `${wrong.from} claims ${LABEL[wrong.os]} and this computer is ${LABEL[hostOs]}: ${OWN_PROFILES}` };
  }
  const compared = claims.length > 0 && claims.every((c) => osMatchOf(c.os, hostOs) === true);
  return { ok: true, claimed, hostOs, osMatch: compared ? true : null, reason: null };
}

/**
 * checkProfileHost that throws on a refusal.
 * `allowOtherHost: true` lets a refusal through for a profile whose name starts with TEST- (measurements
 * such as "a Mac User-Agent on this Windows host"). It never lets any other profile through.
 * @param {object} [input] the checkProfileHost input, plus:
 * @param {string} [input.profileId]
 * @param {string} [input.name]
 * @param {boolean} [input.allowOtherHost]
 * @returns {ReturnType<typeof checkProfileHost> & {overridden?:true}}
 * @throws {Error} err.code = 'WRONG_HOST', with err.place, err.profileOs and err.hostOs
 */
export function assertProfileHost({ profileId, name, allowOtherHost = false, ...input } = {}) {
  const verdict = checkProfileHost(input);
  if (verdict.ok) return verdict;
  if (allowOtherHost === true && String(name ?? '').startsWith('TEST-')) return { ...verdict, ok: true, overridden: true };
  const err = new Error(`Profile ${profileId ?? '(no id)'} is not opened on this computer: ${verdict.reason}. One profile, one machine (owner, 2026-12-03).`);
  err.code = 'WRONG_HOST';
  err.place = verdict.place;
  err.profileOs = verdict.profileOs;
  err.hostOs = verdict.hostOs;
  throw err;
}
