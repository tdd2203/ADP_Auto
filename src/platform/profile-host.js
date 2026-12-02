// One profile, one machine (owner, 2026-12-03: "Mỗi máy một profile").
//
// Why: the pictures a profile draws come from the computer it is opened on. AdsPower changes the GPU
// label but not what the GPU can do (measured 2026-12-02 on the Windows host, src/browser/adspower/README.md).
// The owner saw profile 737 show one canvas on the Mac and another on the Windows PC (owner's observation,
// 2026-12-02; the project has not measured a second computer). One login seen with two canvases is what
// this rule prevents: an account used from two computers gets two profiles, each made on its own computer
// and logged in there, and a profile is opened only on the computer that has opened it before.
//
// What decides: has THIS computer opened the profile before, i.e. does it hold the profile's browser-data
// folder? The User-Agent decides only for a profile that has never been opened here. It does not name a
// profile's home: a profile that claims macOS but has been used on the Windows PC stays on the Windows
// PC, and is reported as 'home-other-os' so that the owner can see it.
//
// This file only decides. Looking for the folder and reading AdsPower's last_open_time is the caller's
// job, so this folder still imports nothing from src/browser.
//
// NOT covered:
// - a profile already opened on both computers: both are 'home' to it, the owner has to pick one;
// - a browser-data folder that was deleted or lost (cache cleared, profile restored from the recycle
//   bin): it looks like "never opened here";
// - opens from the AdsPower window itself, which this code never sees.

/** @typedef {'windows'|'mac'|'other'} OsFamily */
/** @typedef {'home'|'home-other-os'|'new'|'foreign'|'unknown'} Place */

const OS_FAMILIES = ['windows', 'mac', 'other'];
const LABEL = { windows: 'Windows', mac: 'macOS', other: 'neither Windows nor macOS' };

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

/** true / false as given, null for "not known"; anything else is a caller bug. */
function triState(value, name) {
  if (value === true || value === false) return value;
  if (value === null || value === undefined) return null;
  throw new Error(`checkProfileHost: ${name} must be true, false or null, got ${JSON.stringify(value)}`);
}

/**
 * May this profile be opened on this computer?
 *
 *   opened here before                                     -> 'home'           allowed
 *   opened here before, but it claims the other system     -> 'home-other-os'  allowed, to be shown to the owner
 *   never opened here, opened on another computer          -> 'foreign'        refused
 *   never opened here, claims the other system             -> 'foreign'        refused
 *   never opened anywhere, claims this system              -> 'new'            allowed (this computer becomes its home)
 *   anything this rule cannot tell                         -> 'unknown'        allowed, `reason` says what is missing
 *
 * "Claims the other system" needs a Windows or macOS User-Agent; a profile that claims neither has no
 * system to compare.
 * @param {object} [input]
 * @param {unknown} [input.ua]              the profile's User-Agent
 * @param {OsFamily} [input.hostOs]         defaults to this computer
 * @param {boolean|null} [input.openedHere]   this computer holds the profile's browser-data folder; null = not checked
 * @param {boolean|null} [input.openedBefore] the profile has been opened on some computer; null = not known
 * @returns {{ok:boolean, place:Place, profileOs:OsFamily|null, hostOs:OsFamily, osMatch:boolean|null, reason:string|null}}
 *   osMatch: null when the profile claims neither Windows nor macOS
 */
export function checkProfileHost({ ua, hostOs = hostOsFamily(), openedHere, openedBefore } = {}) {
  if (!OS_FAMILIES.includes(hostOs)) {
    throw new Error(`checkProfileHost: hostOs must be one of ${OS_FAMILIES.join(', ')}, got ${JSON.stringify(hostOs)}`);
  }
  const here = triState(openedHere, 'openedHere');
  const before = triState(openedBefore, 'openedBefore');
  const profileOs = uaOsFamily(ua);
  const osMatch = profileOs === 'windows' || profileOs === 'mac' ? profileOs === hostOs : null;
  const verdict = (ok, place, reason) => ({ ok, place, profileOs, hostOs, osMatch, reason });
  const otherOs = `it claims ${LABEL[profileOs]} and this computer is ${LABEL[hostOs]}`;

  if (here === null) return verdict(true, 'unknown', 'whether this computer has opened it before was not checked');
  if (here) {
    return osMatch === false
      ? verdict(true, 'home-other-os', `this computer has opened it before, but ${otherOs}`)
      : verdict(true, 'home', null);
  }
  if (before === true) return verdict(false, 'foreign', 'it has been opened on another computer and never on this one');
  if (osMatch === false) return verdict(false, 'foreign', `this computer has never opened it, and ${otherOs}`);
  if (osMatch === null) {
    return verdict(true, 'unknown', profileOs ? 'this computer has never opened it, and its User-Agent claims neither Windows nor macOS' : 'this computer has never opened it, and it has no User-Agent to read');
  }
  if (before === false) return verdict(true, 'new', null);
  return verdict(true, 'unknown', 'this computer has never opened it; whether another computer has is not known');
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
