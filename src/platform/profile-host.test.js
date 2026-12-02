import test from 'node:test';
import assert from 'node:assert/strict';
import { uaOsFamily, hostOsFamily, checkProfileHost, assertProfileHost } from './profile-host.js';
import * as platform from './index.js';

const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.8059.40 Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.8059.40 Safari/537.36';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36';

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

// ---- hostOsFamily -------------------------------------------------------------

test('hostOsFamily names the computer without looking at the CPU', () => {
  assert.equal(hostOsFamily({ platform: 'win32' }), 'windows');
  assert.equal(hostOsFamily({ platform: 'darwin' }), 'mac');
  assert.equal(hostOsFamily({ platform: 'linux' }), 'other');
  const expected = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'other';
  assert.equal(hostOsFamily(), expected);
});

// ---- checkProfileHost ---------------------------------------------------------

test('a profile this computer has opened before is at home here', () => {
  for (const openedBefore of [true, false, null]) {
    const v = checkProfileHost({ ua: WIN, hostOs: 'windows', openedHere: true, openedBefore });
    assert.deepEqual(v, { ok: true, place: 'home', profileOs: 'windows', hostOs: 'windows', osMatch: true, reason: null });
  }
  // A profile with no readable system is at home here too.
  assert.equal(checkProfileHost({ ua: LINUX, hostOs: 'windows', openedHere: true }).place, 'home');
  assert.equal(checkProfileHost({ ua: null, hostOs: 'mac', openedHere: true }).place, 'home');
});

test('opened here before but claiming the other system: allowed and flagged, never moved by this rule', () => {
  // The 10 macOS-UA profiles of the live account, if the Windows PC is where they have been used.
  const v = checkProfileHost({ ua: MAC, hostOs: 'windows', openedHere: true, openedBefore: true });
  assert.equal(v.ok, true);
  assert.equal(v.place, 'home-other-os');
  assert.equal(v.osMatch, false);
  assert.match(v.reason, /opened it before, but it claims macOS and this computer is Windows/);
  // Profile 737 on the Mac after the owner opened it there: same shape, the other way round.
  assert.equal(checkProfileHost({ ua: WIN, hostOs: 'mac', openedHere: true }).place, 'home-other-os');
});

test('a profile opened on another computer and never here is refused, whatever it claims', () => {
  // Same operating system on both computers: the case a User-Agent check alone lets through.
  const sameOs = checkProfileHost({ ua: WIN, hostOs: 'windows', openedHere: false, openedBefore: true });
  assert.equal(sameOs.ok, false);
  assert.equal(sameOs.place, 'foreign');
  assert.match(sameOs.reason, /opened on another computer and never on this one/);
  // Profile 737 the first time it is opened on the Mac.
  assert.equal(checkProfileHost({ ua: WIN, hostOs: 'mac', openedHere: false, openedBefore: true }).ok, false);
  // A profile with no readable system.
  assert.equal(checkProfileHost({ ua: null, hostOs: 'windows', openedHere: false, openedBefore: true }).ok, false);
});

test('a profile never opened here that claims the other system is refused', () => {
  for (const openedBefore of [false, null]) {
    const v = checkProfileHost({ ua: MAC, hostOs: 'windows', openedHere: false, openedBefore });
    assert.equal(v.ok, false);
    assert.equal(v.place, 'foreign');
    assert.match(v.reason, /never opened it, and it claims macOS and this computer is Windows/);
  }
  assert.equal(checkProfileHost({ ua: WIN, hostOs: 'mac', openedHere: false, openedBefore: false }).ok, false);
  assert.equal(checkProfileHost({ ua: WIN, hostOs: 'other', openedHere: false, openedBefore: false }).ok, false);
});

test('a profile nobody has opened yet, made for this system, is new here', () => {
  assert.deepEqual(
    checkProfileHost({ ua: WIN, hostOs: 'windows', openedHere: false, openedBefore: false }),
    { ok: true, place: 'new', profileOs: 'windows', hostOs: 'windows', osMatch: true, reason: null },
  );
  assert.equal(checkProfileHost({ ua: MAC, hostOs: 'mac', openedHere: false, openedBefore: false }).place, 'new');
});

test('what the rule cannot tell is allowed, marked unknown, and says what is missing', () => {
  const notChecked = checkProfileHost({ ua: MAC, hostOs: 'windows' });
  assert.deepEqual([notChecked.ok, notChecked.place], [true, 'unknown']);
  assert.match(notChecked.reason, /was not checked/);

  const historyUnknown = checkProfileHost({ ua: WIN, hostOs: 'windows', openedHere: false, openedBefore: null });
  assert.deepEqual([historyUnknown.ok, historyUnknown.place], [true, 'unknown']);
  assert.match(historyUnknown.reason, /whether another computer has is not known/);

  const noSystem = checkProfileHost({ ua: LINUX, hostOs: 'windows', openedHere: false, openedBefore: false });
  assert.deepEqual([noSystem.ok, noSystem.place, noSystem.osMatch], [true, 'unknown', null]);
  assert.match(noSystem.reason, /claims neither Windows nor macOS/);

  const noUa = checkProfileHost({ ua: '', hostOs: 'windows', openedHere: false });
  assert.deepEqual([noUa.ok, noUa.place], [true, 'unknown']);
  assert.match(noUa.reason, /no User-Agent/);
});

test('checkProfileHost refuses input it would otherwise misread', () => {
  assert.throws(() => checkProfileHost({ ua: WIN, hostOs: 'Windows', openedHere: true }), /hostOs must be one of/);
  assert.throws(() => checkProfileHost({ ua: WIN, hostOs: 'win32', openedHere: true }), /hostOs must be one of/);
  assert.throws(() => checkProfileHost({ ua: WIN, hostOs: 'windows', openedHere: 'false' }), /openedHere must be true, false or null/);
  assert.throws(() => checkProfileHost({ ua: WIN, hostOs: 'windows', openedHere: false, openedBefore: 1 }), /openedBefore must be true, false or null/);
});

// ---- assertProfileHost --------------------------------------------------------

test('assertProfileHost returns the verdict for every allowed place', () => {
  assert.equal(assertProfileHost({ ua: WIN, profileId: 'k1abc', hostOs: 'windows', openedHere: true }).place, 'home');
  assert.equal(assertProfileHost({ ua: MAC, profileId: 'k1abc', hostOs: 'windows', openedHere: true }).place, 'home-other-os');
  assert.equal(assertProfileHost({ ua: WIN, profileId: 'k1abc', hostOs: 'windows', openedHere: false, openedBefore: false }).place, 'new');
  assert.equal(assertProfileHost({ ua: WIN, profileId: 'k1abc', hostOs: 'windows' }).place, 'unknown');
});

test('assertProfileHost throws WRONG_HOST and names the profile and the reason', () => {
  assert.throws(
    () => assertProfileHost({ ua: WIN, profileId: 'k1abc', name: 'Clean-H-01', hostOs: 'mac', openedHere: false, openedBefore: true }),
    (err) => err.code === 'WRONG_HOST' && err.place === 'foreign' && err.profileOs === 'windows' && err.hostOs === 'mac' &&
      /Profile k1abc is not opened on this computer: it has been opened on another computer/.test(err.message),
  );
});

test('allowOtherHost lets only TEST- profiles through, and only when it is exactly true', () => {
  const foreign = { ua: MAC, hostOs: 'windows', openedHere: false, openedBefore: true };
  const allowed = assertProfileHost({ ...foreign, profileId: 'k1t', name: 'TEST-auto-xoa-duoc-mac', allowOtherHost: true });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.overridden, true);
  assert.equal(allowed.place, 'foreign');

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

// ---- wiring -------------------------------------------------------------------

test('the platform entry point exports the rule', () => {
  assert.equal(platform.checkProfileHost, checkProfileHost);
  assert.equal(platform.assertProfileHost, assertProfileHost);
  assert.equal(platform.uaOsFamily, uaOsFamily);
  assert.equal(platform.hostOsFamily, hostOsFamily);
});
