import test from 'node:test';
import assert from 'node:assert/strict';
import { uaOsFamily, hostOsFamily, openedBeforeFrom, checkProfileHost, checkProfileCreate, assertProfileHost } from './profile-host.js';
import * as platform from './index.js';

const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.8059.40 Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.8059.40 Safari/537.36';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36';

const place = (input) => {
  const v = checkProfileHost(input);
  return [v.ok, v.place];
};

// ---- uaOsFamily ---------------------------------------------------------------

test('uaOsFamily reads the operating system a User-Agent claims', () => {
  assert.equal(uaOsFamily(WIN), 'windows');
  assert.equal(uaOsFamily(MAC), 'mac');
  assert.equal(uaOsFamily(ANDROID), 'other');
  assert.equal(uaOsFamily(IPHONE), 'other'); // says "Mac OS X" but is not a Mac
  assert.equal(uaOsFamily(LINUX), 'other');
  assert.equal(uaOsFamily('Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/155.0.0.0 Safari/537.36'), 'other');
  assert.equal(uaOsFamily('Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1; Microsoft; Lumia 950) AppleWebKit/537.36 Chrome/52.0 Mobile Safari/537.36'), 'other');
});

test('uaOsFamily returns null when there is no User-Agent', () => {
  for (const ua of [null, undefined, '', '   ', 42, {}]) assert.equal(uaOsFamily(ua), null);
});

test('uaOsFamily looks at the platform part only', () => {
  // "Tripod" contains "ipod"; a product token after the platform must not turn a Windows profile into 'other'.
  assert.equal(uaOsFamily('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/155 Tripod/1.0'), 'windows');
  // "Windows NT" after the platform does not make a Mac profile a Windows one.
  assert.equal(uaOsFamily('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/155.0.0.0 Safari/537.36 Windows NT 10.0'), 'mac');
  // No platform part at all.
  assert.equal(uaOsFamily('Windows NT 10.0 Chrome/155'), 'other');
});

test('uaOsFamily tolerates spacing and casing, and refuses to guess a platform that names both systems', () => {
  assert.equal(uaOsFamily('Mozilla/5.0 (Windows  NT 10.0; Win64; x64) Chrome/155'), 'windows');
  assert.equal(uaOsFamily('mozilla/5.0 (windows nt 10.0; win64; x64) chrome/155'), 'windows');
  assert.equal(uaOsFamily('MOZILLA/5.0 (MACINTOSH; INTEL MAC OS X 10_15_7) CHROME/155'), 'mac');
  assert.equal(uaOsFamily('Mozilla/5.0 (Macintosh; Windows NT 10.0) Chrome/155'), 'other');
});

test('uaOsFamily reads an iPad in desktop mode as the Mac it claims to be', () => {
  assert.equal(uaOsFamily('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'), 'mac');
});

// ---- hostOsFamily, openedBeforeFrom -------------------------------------------

test('hostOsFamily names the computer without looking at the CPU', () => {
  assert.equal(hostOsFamily({ platform: 'win32' }), 'windows');
  assert.equal(hostOsFamily({ platform: 'darwin' }), 'mac');
  assert.equal(hostOsFamily({ platform: 'linux' }), 'other');
  const expected = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'other';
  assert.equal(hostOsFamily(), expected);
});

test('openedBeforeFrom: "0" is never opened, a time is opened, anything else is not known', () => {
  assert.equal(openedBeforeFrom('0'), false); // measured on a new TEST- profile
  assert.equal(openedBeforeFrom(0), false);
  assert.equal(openedBeforeFrom('1796231027'), true);
  assert.equal(openedBeforeFrom(1796231027), true);
  // A missing or unreadable field must not turn a used profile into a new one.
  for (const v of [undefined, null, '', '   ', 'abc', NaN, -1, '-5', true, false, {}, []]) assert.equal(openedBeforeFrom(v), null, JSON.stringify(v));
});

// ---- checkProfileHost: no mixing, over the whole input space ------------------

const UAS = { WIN, MAC, LINUX, ANDROID, none: null };
const FAMILY = { WIN: 'windows', MAC: 'mac', LINUX: 'other', ANDROID: 'other', none: null };
const TRI = [true, false, null];

/** Every input the rule can get: 5 claims x 3 computers x folder x history x the owner's assignment = 405. */
function* everyInput() {
  for (const [uaName, ua] of Object.entries(UAS)) {
    for (const hostOs of ['windows', 'mac', 'other']) {
      for (const folderHere of TRI) for (const openedBefore of TRI) for (const ownerPick of ['home', 'away', null]) {
        const claims = FAMILY[uaName];
        // Known to be another system than the computer; "other" on "other" cannot be compared.
        const otherSystem = claims !== null && claims !== hostOs && !(claims === 'other' && hostOs === 'other');
        yield { input: { ua, hostOs, folderHere, openedBefore, ownerPick }, otherSystem, label: `${uaName} on ${hostOs}, folder ${folderHere}, opened ${openedBefore}, pick ${ownerPick}` };
      }
    }
  }
}

test('no input makes a new mixed profile: another system is allowed only for a profile opened before', () => {
  let checked = 0;
  for (const { input, otherSystem, label } of everyInput()) {
    if (!otherSystem || input.openedBefore === true) continue;
    const v = checkProfileHost(input);
    assert.deepEqual([v.ok, v.place], [false, 'foreign'], label);
    checked += 1;
  }
  assert.equal(checked, 144); // 8 claim/computer pairs of different systems x 3 folder x 2 histories x 3 picks
});

test("'mixed' is given only to an existing profile of another system that is placed on this computer", () => {
  let mixed = 0;
  for (const { input, otherSystem, label } of everyInput()) {
    const v = checkProfileHost(input);
    const expected = otherSystem && input.openedBefore === true && input.ownerPick !== 'away' && (input.folderHere === true || input.ownerPick === 'home');
    assert.equal(v.place === 'mixed', expected, label);
    if (v.place === 'mixed') {
      assert.equal(v.ok, true, label);
      assert.match(v.reason, /a mixed profile, to be made again for this computer/, label);
      mixed += 1;
    }
  }
  assert.equal(mixed, 32); // 8 pairs x (folder here without a pick + picked home with any folder state) = 8 x 4
});

test('every verdict is one of the six places, allowed exactly for home, mixed, new and unknown', () => {
  for (const { input, label } of everyInput()) {
    const v = checkProfileHost(input);
    assert.ok(['home', 'mixed', 'new', 'foreign', 'unchecked', 'unknown'].includes(v.place), label);
    assert.equal(v.ok, ['home', 'mixed', 'new', 'unknown'].includes(v.place), label);
    assert.equal(v.reason === null, v.place === 'home' || v.place === 'new', label);
    if (input.ownerPick === 'away') assert.deepEqual([v.ok, v.place], [false, 'foreign'], label);
  }
});

// ---- checkProfileHost: the cases measured on the live account -----------------

test('the profiles of the Windows PC stay usable there, and 737 is refused at a first open on the Mac', () => {
  // 15 Windows profiles with their folder here, 737 among them.
  assert.deepEqual(
    checkProfileHost({ ua: WIN, hostOs: 'windows', folderHere: true, openedBefore: true }),
    { ok: true, place: 'home', profileOs: 'windows', hostOs: 'windows', osMatch: true, reason: null },
  );
  // Six macOS profiles with their folder on the Windows PC, all opened before: still open, to export or retire them.
  const six = checkProfileHost({ ua: MAC, hostOs: 'windows', folderHere: true, openedBefore: true });
  assert.deepEqual([six.ok, six.place, six.osMatch], [true, 'mixed', false]);
  assert.match(six.reason, /holds its browser-data folder, but it claims macOS and this computer is Windows/);
  // 737 on a Mac that has never opened it.
  assert.deepEqual(place({ ua: WIN, hostOs: 'mac', folderHere: false, openedBefore: true }), [false, 'foreign']);
  // 737 on the Mac after it was opened there: mixed, until the owner assigns it away.
  assert.deepEqual(place({ ua: WIN, hostOs: 'mac', folderHere: true, openedBefore: true }), [true, 'mixed']);
  assert.deepEqual(place({ ua: WIN, hostOs: 'mac', folderHere: true, openedBefore: true, ownerPick: 'away' }), [false, 'foreign']);
  // The six profiles with no folder here and a last_open_time.
  for (const ua of [MAC, WIN, LINUX]) assert.deepEqual(place({ ua, hostOs: 'windows', folderHere: false, openedBefore: true }), [false, 'foreign']);
});

test('a rebuild that would make a mixed profile again is refused, even with its folder already put back', () => {
  for (const folderHere of TRI) {
    const v = checkProfileHost({ ua: MAC, hostOs: 'windows', folderHere, openedBefore: false });
    assert.deepEqual([v.ok, v.place], [false, 'foreign'], `folder ${folderHere}`);
    assert.match(v.reason, /nobody has opened it yet, and it claims macOS and this computer is Windows: each computer makes its own profiles/);
  }
  // Unknown history is not "existing".
  const unknown = checkProfileHost({ ua: MAC, hostOs: 'windows', folderHere: true, openedBefore: null, ownerPick: 'home' });
  assert.deepEqual([unknown.ok, unknown.place], [false, 'foreign']);
  assert.match(unknown.reason, /whether it has been opened before is not known/);
  // An input the rule does not know changes nothing, and the TEST- override is not for a real profile.
  const rebuilt = { ua: MAC, hostOs: 'windows', folderHere: true, openedBefore: false, profileId: 'k1r', name: 'Clean-H-01' };
  assert.throws(() => assertProfileHost({ ...rebuilt, continuesHome: true }), { code: 'WRONG_HOST' });
  assert.throws(() => assertProfileHost({ ...rebuilt, allowOtherHost: true }), { code: 'WRONG_HOST' });
  // Made again for this computer, it is simply new.
  assert.deepEqual(place({ ua: WIN, hostOs: 'windows', folderHere: false, openedBefore: false }), [true, 'new']);
});

test('a phone or Linux profile is another system on a Windows or Mac computer', () => {
  for (const ua of [LINUX, ANDROID]) {
    assert.deepEqual(place({ ua, hostOs: 'windows', folderHere: false, openedBefore: false }), [false, 'foreign']);
    assert.deepEqual(place({ ua, hostOs: 'mac', folderHere: true, openedBefore: true }), [true, 'mixed']);
  }
  assert.deepEqual(place({ ua: WIN, hostOs: 'other', folderHere: false, openedBefore: false }), [false, 'foreign']);
});

// ---- checkProfileHost: same system --------------------------------------------

test('a profile of this system is at home with its folder here, new when nobody has opened it', () => {
  for (const openedBefore of TRI) assert.deepEqual(place({ ua: WIN, hostOs: 'windows', folderHere: true, openedBefore }), [true, 'home']);
  assert.deepEqual(
    checkProfileHost({ ua: WIN, hostOs: 'windows', folderHere: false, openedBefore: false }),
    { ok: true, place: 'new', profileOs: 'windows', hostOs: 'windows', osMatch: true, reason: null },
  );
  assert.deepEqual(place({ ua: MAC, hostOs: 'mac', folderHere: false, openedBefore: false }), [true, 'new']);
  // Never opened anywhere means no folder anywhere, so an unchecked folder does not matter.
  assert.deepEqual(place({ ua: MAC, hostOs: 'mac', folderHere: null, openedBefore: false }), [true, 'new']);
});

test('same system, no folder here, opened before: refused without calling the cause a fact', () => {
  const v = checkProfileHost({ ua: WIN, hostOs: 'windows', folderHere: false, openedBefore: true });
  assert.deepEqual([v.ok, v.place], [false, 'foreign']);
  assert.match(v.reason, /opened on another computer, or its folder here was deleted/);
});

test('when the folder cannot be checked, a profile that is not brand new is refused', () => {
  // The Mac today: no cache root is configured there, so nothing can be looked for.
  for (const openedBefore of [true, null]) {
    for (const ua of [MAC, null]) {
      const v = checkProfileHost({ ua, hostOs: 'mac', folderHere: null, openedBefore });
      assert.deepEqual([v.ok, v.place], [false, 'unchecked'], `${ua} ${openedBefore}`);
      assert.match(v.reason, /could not be checked/);
    }
  }
  assert.deepEqual(place({ ua: WIN, hostOs: 'mac', folderHere: null, openedBefore: true }), [false, 'unchecked']);
  // Leaving the inputs out is the same as null.
  assert.deepEqual(place({ ua: WIN, hostOs: 'windows' }), [false, 'unchecked']);
});

test('what the rule cannot tell is allowed, marked unknown, and says what is missing', () => {
  const historyUnknown = checkProfileHost({ ua: WIN, hostOs: 'windows', folderHere: false, openedBefore: null });
  assert.deepEqual([historyUnknown.ok, historyUnknown.place], [true, 'unknown']);
  assert.match(historyUnknown.reason, /whether another computer has opened it is not known/);

  const noUa = checkProfileHost({ ua: '', hostOs: 'windows', folderHere: false, openedBefore: false });
  assert.deepEqual([noUa.ok, noUa.place, noUa.osMatch], [true, 'unknown', null]);
  assert.match(noUa.reason, /no User-Agent to read/);

  const bothOther = checkProfileHost({ ua: LINUX, hostOs: 'other', folderHere: false, openedBefore: false });
  assert.deepEqual([bothOther.ok, bothOther.place, bothOther.osMatch], [true, 'unknown', null]);
  assert.match(bothOther.reason, /neither its User-Agent nor this computer names Windows or macOS/);
});

// ---- checkProfileHost: the owner's assignment ---------------------------------

test("the owner's assignment settles an existing profile, either way", () => {
  const away = checkProfileHost({ ua: WIN, hostOs: 'windows', folderHere: true, openedBefore: true, ownerPick: 'away' });
  assert.deepEqual([away.ok, away.place], [false, 'foreign']);
  assert.match(away.reason, /owner assigned it to another computer/);

  // A folder lost on the profile's own computer.
  assert.deepEqual(place({ ua: WIN, hostOs: 'windows', folderHere: false, openedBefore: true, ownerPick: 'home' }), [true, 'home']);
  assert.deepEqual(place({ ua: WIN, hostOs: 'windows', folderHere: null, openedBefore: true, ownerPick: 'home' }), [true, 'home']);
  const otherOs = checkProfileHost({ ua: MAC, hostOs: 'windows', folderHere: false, openedBefore: true, ownerPick: 'home' });
  assert.deepEqual([otherOs.ok, otherOs.place], [true, 'mixed']);
  assert.match(otherOs.reason, /owner assigned it to this computer, but it claims macOS/);
});

test('checkProfileHost refuses input it would otherwise misread', () => {
  assert.throws(() => checkProfileHost({ ua: WIN, hostOs: 'Windows', folderHere: true }), /hostOs must be one of/);
  assert.throws(() => checkProfileHost({ ua: WIN, hostOs: 'win32', folderHere: true }), /hostOs must be one of/);
  assert.throws(() => checkProfileHost({ ua: WIN, hostOs: 'windows', folderHere: 'false' }), /folderHere must be true, false or null/);
  assert.throws(() => checkProfileHost({ ua: WIN, hostOs: 'windows', folderHere: false, openedBefore: 1 }), /openedBefore must be true, false or null/);
  assert.throws(() => checkProfileHost({ ua: WIN, hostOs: 'windows', folderHere: true, ownerPick: 'Home' }), /ownerPick must be/);
  assert.throws(() => checkProfileHost({ ua: WIN, hostOs: 'windows', folderHere: true, ownerPick: true }), /ownerPick must be/);
});

// ---- checkProfileCreate -------------------------------------------------------

test('each computer makes its own profiles: a fixed User-Agent of another system is refused', () => {
  assert.deepEqual(checkProfileCreate({ ua: WIN, hostOs: 'windows' }), { ok: true, claimed: ['windows'], hostOs: 'windows', osMatch: true, reason: null });
  assert.deepEqual(checkProfileCreate({ ua: MAC, hostOs: 'mac' }), { ok: true, claimed: ['mac'], hostOs: 'mac', osMatch: true, reason: null });

  const macOnWindows = checkProfileCreate({ ua: MAC, hostOs: 'windows' });
  assert.deepEqual([macOnWindows.ok, macOnWindows.osMatch], [false, false]);
  assert.match(macOnWindows.reason, /its User-Agent claims macOS and this computer is Windows: each computer makes its own profiles/);
  for (const [ua, hostOs] of [[WIN, 'mac'], [WIN, 'other'], [LINUX, 'windows'], [ANDROID, 'windows'], [ANDROID, 'mac'], [IPHONE, 'mac']]) {
    assert.equal(checkProfileCreate({ ua, hostOs }).ok, false, `${ua} on ${hostOs}`);
  }
});

test('checkProfileCreate reads random_ua.ua_system_version when there is no fixed User-Agent', () => {
  assert.deepEqual(checkProfileCreate({ systemVersions: ['Windows 11'], hostOs: 'windows' }), { ok: true, claimed: ['windows'], hostOs: 'windows', osMatch: true, reason: null });
  assert.equal(checkProfileCreate({ systemVersions: 'Mac OS X 13', hostOs: 'mac' }).ok, true);
  assert.equal(checkProfileCreate({ systemVersions: ['macOS 14'], hostOs: 'mac' }).osMatch, true);

  const macOnWindows = checkProfileCreate({ systemVersions: ['Mac OS X 13'], hostOs: 'windows' });
  assert.equal(macOnWindows.ok, false);
  assert.match(macOnWindows.reason, /ua_system_version "Mac OS X 13" claims macOS and this computer is Windows/);
  // One entry of another system is enough: AdsPower may draw it.
  assert.equal(checkProfileCreate({ systemVersions: ['Windows 11', 'Mac OS X 14'], hostOs: 'windows' }).ok, false);
  for (const name of ['Android 14', 'iOS 17', 'Linux', 'Windows Phone 10']) {
    assert.equal(checkProfileCreate({ systemVersions: [name], hostOs: 'windows' }).ok, false, name);
  }
  // A fixed User-Agent wins: the API ignores random_ua then.
  assert.equal(checkProfileCreate({ ua: WIN, systemVersions: ['Mac OS X 13'], hostOs: 'windows' }).ok, true);
  assert.equal(checkProfileCreate({ ua: MAC, systemVersions: ['Windows 11'], hostOs: 'windows' }).ok, false);
});

test('checkProfileCreate with nothing that names a system is allowed and says it compared nothing', () => {
  for (const input of [{}, { ua: null }, { ua: '', systemVersions: [] }, { systemVersions: null }]) {
    assert.deepEqual(checkProfileCreate({ ...input, hostOs: 'windows' }), { ok: true, claimed: [], hostOs: 'windows', osMatch: null, reason: null });
  }
  assert.deepEqual(checkProfileCreate({ ua: LINUX, hostOs: 'other' }), { ok: true, claimed: ['other'], hostOs: 'other', osMatch: null, reason: null });
  assert.throws(() => checkProfileCreate({ ua: WIN, hostOs: 'Windows' }), /hostOs must be one of/);
  assert.throws(() => checkProfileCreate({ systemVersions: [11], hostOs: 'windows' }), /systemVersions must hold non-empty strings/);
  assert.throws(() => checkProfileCreate({ systemVersions: ['  '], hostOs: 'windows' }), /systemVersions must hold non-empty strings/);
});

// ---- assertProfileHost --------------------------------------------------------

test('assertProfileHost returns the verdict for every allowed place', () => {
  assert.equal(assertProfileHost({ ua: WIN, profileId: 'k1abc', hostOs: 'windows', folderHere: true }).place, 'home');
  assert.equal(assertProfileHost({ ua: MAC, profileId: 'k1abc', hostOs: 'windows', folderHere: true, openedBefore: true }).place, 'mixed');
  assert.equal(assertProfileHost({ ua: WIN, profileId: 'k1abc', hostOs: 'windows', folderHere: false, openedBefore: false }).place, 'new');
  assert.equal(assertProfileHost({ ua: WIN, profileId: 'k1abc', hostOs: 'windows', folderHere: false, openedBefore: null }).place, 'unknown');
});

test('assertProfileHost throws WRONG_HOST for both refusals and names the profile and the reason', () => {
  assert.throws(
    () => assertProfileHost({ ua: WIN, profileId: 'k1abc', name: 'Clean-H-01', hostOs: 'mac', folderHere: false, openedBefore: true }),
    (err) => err.code === 'WRONG_HOST' && err.place === 'foreign' && err.profileOs === 'windows' && err.hostOs === 'mac' &&
      /Profile k1abc is not opened on this computer: this computer holds no browser-data folder for it/.test(err.message),
  );
  assert.throws(
    () => assertProfileHost({ ua: MAC, profileId: 'k1abc', name: 'Clean-H-01', hostOs: 'mac', openedBefore: true }),
    (err) => err.code === 'WRONG_HOST' && err.place === 'unchecked' && /could not be checked/.test(err.message),
  );
});

test('allowOtherHost lets only TEST- profiles through, and only when it is exactly true', () => {
  const foreign = { ua: MAC, hostOs: 'windows', folderHere: false, openedBefore: true };
  const allowed = assertProfileHost({ ...foreign, profileId: 'k1t', name: 'TEST-auto-xoa-duoc-mac', allowOtherHost: true });
  assert.deepEqual([allowed.ok, allowed.overridden, allowed.place], [true, true, 'foreign']);
  const unchecked = assertProfileHost({ ua: WIN, hostOs: 'windows', profileId: 'k1t', name: 'TEST-x', allowOtherHost: true });
  assert.deepEqual([unchecked.ok, unchecked.overridden, unchecked.place], [true, true, 'unchecked']);

  // A real profile, whatever the caller asks for.
  assert.throws(() => assertProfileHost({ ...foreign, profileId: 'k1r', name: 'Clean-H-01', allowOtherHost: true }), { code: 'WRONG_HOST' });
  // A name that merely contains TEST-, or no name at all.
  assert.throws(() => assertProfileHost({ ...foreign, profileId: 'k1r', name: 'my TEST-1', allowOtherHost: true }), { code: 'WRONG_HOST' });
  assert.throws(() => assertProfileHost({ ...foreign, profileId: 'k1r', allowOtherHost: true }), { code: 'WRONG_HOST' });
  // A TEST- profile without the flag, or with a truthy value that is not true.
  assert.throws(() => assertProfileHost({ ...foreign, profileId: 'k1t', name: 'TEST-x' }), { code: 'WRONG_HOST' });
  assert.throws(() => assertProfileHost({ ...foreign, profileId: 'k1t', name: 'TEST-x', allowOtherHost: 'false' }), { code: 'WRONG_HOST' });
  assert.throws(() => assertProfileHost({ ...foreign, profileId: 'k1t', name: 'TEST-x', allowOtherHost: 1 }), { code: 'WRONG_HOST' });
});

// ---- entry point --------------------------------------------------------------

test('the platform entry point exports the rule', () => {
  assert.equal(platform.checkProfileHost, checkProfileHost);
  assert.equal(platform.checkProfileCreate, checkProfileCreate);
  assert.equal(platform.assertProfileHost, assertProfileHost);
  assert.equal(platform.uaOsFamily, uaOsFamily);
  assert.equal(platform.hostOsFamily, hostOsFamily);
  assert.equal(platform.openedBeforeFrom, openedBeforeFrom);
});
