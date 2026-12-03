// Round 7 (out/score/round-07/new/, 2026-12-03): new Mac profiles showed ad-auction APIs, browsingTopics and
// XSLTProcessor that real Chrome on this host does not; a stored --disable-blink-features switch removes them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { settingsFromLaunch, screenForRebuild } from './settings.js';
import { newBundle } from './bundle.js';
import { screenSwitches } from '../adspower/noise.js';
import { verifyProfile } from '../adspower/fingerprint-verify.js';
import { MAC_PRESETS, MAC_API_SURFACE_ARG, macScreenLaunchArgs } from '../../platform/index.js';

const m4max = MAC_PRESETS.find((p) => p.chip === 'Apple M4 Max');
const ARGS = macScreenLaunchArgs(m4max, () => 0.5);
const LAUNCH = { langs: 'vi-VN,vi', screenSize: null, webrtcDisabled: false, webrtcAddress: true, webrtcStun: true, webrtcPolicy: false,
  speechReplaced: false, mediaDevices: false, mediaMask: null, macAddress: 'AA-BB-CC-DD-EE-FF', deviceName: 'Mac-TEST', webgpu: 'match' };
const line = (args) => `/x/SunBrowser --extended-parameters=abc --force-color-profile=srgb ${args.join(' ')} --z`;
const launchCheck = (switches, launchArgs) => verifyProfile({ os: 'mac', probe: {}, gate: {}, switches, launchArgs, preset: m4max }).checks.find((c) => c.id === 'launchArgs');

test('the stored screen args of a new Mac profile end with the switch', () => {
  assert.equal(ARGS.at(-1), MAC_API_SURFACE_ARG);
  for (const name of ['AdInterestGroupAPI', 'Fledge', 'TopicsAPI', 'XSLT']) assert.ok(MAC_API_SURFACE_ARG.includes(name), name);
});

test('gate: a stored switch must reach the process; a profile that never stored it is not asked for it', () => {
  const switches = screenSwitches(line(ARGS));
  assert.equal(launchCheck(switches, ARGS).ok, true);
  assert.equal(launchCheck({ ...switches, blinkOff: undefined }, ARGS).ok, false);
  assert.equal(launchCheck({ ...switches, blinkOff: 'Fledge' }, ARGS).ok, false);
  const old = ARGS.filter((a) => a !== MAC_API_SURFACE_ARG);
  assert.equal(launchCheck(screenSwitches(line(old)), old).ok, true);
});

test('rebuild: the switch is carried from a source that has it and never added to one that has not', () => {
  assert.deepEqual(settingsFromLaunch(LAUNCH, screenSwitches(line(ARGS))).launch_args, ARGS);
  const old = ARGS.filter((a) => a !== MAC_API_SURFACE_ARG);
  assert.deepEqual(settingsFromLaunch(LAUNCH, screenSwitches(line(old))).launch_args, old);
  // a switch of another value is not carried
  assert.deepEqual(settingsFromLaunch(LAUNCH, screenSwitches(line([...old, '--disable-blink-features=Other']))).launch_args, old);
  // a bundle with no stored screen gets a drawn screen, without the switch
  const measured = { mode: 'hidden', uaData: JSON.stringify({ platform: 'macOS' }), webgl: JSON.stringify(m4max.webgl_config && { renderer: m4max.webgl_config.unmasked_renderer }), hardwareConcurrency: 16, screen: '800 600 800 600 24 1' };
  const bundle = newBundle({ exported_at: '2026-12-03T00:00:00.000Z', source: { profile_id: 'a' }, layers: ['cookie'], cookies: [], config: {}, fingerprint: { measured, gaps: [] }, settings: null });
  const drawn = screenForRebuild(bundle, 'mac').launch_args;
  assert.ok(drawn.length === 4 && !drawn.includes(MAC_API_SURFACE_ARG), drawn.join(' '));
});
