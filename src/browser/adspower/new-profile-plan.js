// What createProfile sends for a NEW profile (no Chrome version named), as pure steps: createProfile
// (index.js) sends their results, create-preview.js describes them. Pure apart from `random`.
import { newProfileFingerprint } from './new-profile-defaults.js';
import { screenLaunchArgs } from './hardware-presets.js';
import { clientHintsForWrite } from './client-hints.js';
import { languagesForWrite } from './languages.js';
import { pinChromeVersion } from './kernel.js';
import { parseResolution } from './fingerprint-verify.js';
import { zoneForNewProfile } from './timezones.js';
import { HOST_TRAITS, macScreenLaunchArgs, macClientHints, macUserAgent } from '../../platform/index.js';

export const DEFAULT_GROUP_ID = '0';

/** Fields that put data into a profile; a { fresh: true } create must not carry any of them. */
export const FRESH_FORBIDDEN = Object.freeze(['cookie', 'tabs', 'username', 'password', 'fakey', 'platform', 'platform_account']);

/**
 * One machine for one new profile, before the Chrome version is picked.
 * @param {object} args fp: caller's fingerprint_config; preset; hostOs; random: float in [0,1);
 *   country: the proxy's country (ISO alpha-2): the profile gets a fixed zone of it (timezones.js), not AdsPower's
 *   by-IP zone, unless the caller set a zone or the by-IP switch. Unknown country: by IP, as before.
 * @returns {{fp:object, traits:object, launchArgs:string[]|null, clientHints:object|null}}
 *   launchArgs and clientHints are written after the create (the create request does not take them)
 */
export function planNewProfile({ fp: own = {}, preset, hostOs, random = Math.random, country }) {
  const zone = own.timezone === undefined && own.automatic_timezone === undefined ? zoneForNewProfile(country, random) : null;
  let fp = newProfileFingerprint(zone ? { ...own, timezone: zone } : own, preset, hostOs, random);
  const traits = HOST_TRAITS[hostOs];
  let launchArgs = null;
  if (traits.screen === 'pinned' && parseResolution(fp.screen_resolution)) launchArgs = screenLaunchArgs(fp.screen_resolution, random);
  else if (traits.screen === 'screen-info' && fp.screen_resolution === 'none') launchArgs = macScreenLaunchArgs(preset, random);
  let clientHints = null;
  if (traits.clientHints) {
    // The CLI drops fingerprint_config.client_hints: written with the direct update after create.
    const { client_hints: given, ...rest } = fp;
    fp = rest;
    clientHints = clientHintsForWrite({ ...macClientHints(preset, random, fp.random_ua?.ua_system_version ?? preset.ua_system_version), ...given });
  }
  return { fp, traits, launchArgs, clientHints };
}

/** The fingerprint_config of the create request, with UA and kernel pinned to `version` (also the recreate path). */
export function createFingerprint(fp, version, allowed, source) {
  const out = pinChromeVersion(fp, version, allowed, source);
  // Audio noise on unless the caller says otherwise (owner, 2026-11-15). Without audio: '1'
  // AdsPower passes no audio seed and every profile has the same audio hash (measured).
  if (out.audio === undefined) out.audio = '1';
  return out;
}

/**
 * Hosts that pin the UA to the kernel's full build (traits.pinBuild).
 * @returns {{sent:object, recorded:object}} sent: the create request's fingerprint_config; recorded: createProfile's result
 */
export function pinUserAgentBuild(sent, fp, build) {
  const ua = macUserAgent(build);
  const { random_ua: _sent, ...request } = sent; // the API ignores it next to a fixed ua
  const { random_ua: _planned, ...kept } = fp;
  return { sent: { ...request, ua }, recorded: { ...kept, ua } };
}

/** The language fields written after create, before the first open. */
export function newProfileLanguageFields(languages) {
  return languagesForWrite({ language: languages, language_switch: '0', page_language_switch: '1' });
}
