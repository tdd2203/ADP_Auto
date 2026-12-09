import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NOISE_MODE_TABLE, NOISE_MODES, DEFAULT_NOISE_MODE, noiseFields, noiseSeedRules, noiseModeOf, noiseCreateFields, defaultNoiseMode,
} from './noise-modes.js';
import { newProfileFingerprint } from './new-profile-defaults.js';
import { MAC_PRESETS, WINDOWS_PRESETS } from './hardware-presets.js';

test('the table: middle, batch, clean and nothing else, four fields each', () => {
  assert.deepEqual(NOISE_MODES, ['middle', 'batch', 'clean']);
  assert.deepEqual(NOISE_MODE_TABLE.middle, { canvas: '1', webgl_image: '0', audio: '1', client_rects: '0' });
  assert.deepEqual(NOISE_MODE_TABLE.batch, { canvas: '1', webgl_image: '1', audio: '1', client_rects: '1' });
  assert.deepEqual(NOISE_MODE_TABLE.clean, { canvas: '0', webgl_image: '0', audio: '1', client_rects: '0' });
  assert.equal(DEFAULT_NOISE_MODE, 'clean');
  assert.ok(Object.isFrozen(NOISE_MODE_TABLE) && Object.isFrozen(NOISE_MODE_TABLE.middle));
  assert.throws(() => noiseFields('mid'), /unknown noise mode/);
  assert.throws(() => noiseFields('toString'), /unknown noise mode/);
  const copy = noiseFields('middle');
  copy.canvas = '0';
  assert.equal(NOISE_MODE_TABLE.middle.canvas, '1', 'a copy: the table cannot be changed through it');
});

test('seed rules per mode follow the fields', () => {
  assert.deepEqual(noiseSeedRules('middle'), { present: ['canvas_id', 'audio_id'], absent: ['webgl_image_id', 'client_rects_id'] });
  assert.deepEqual(noiseSeedRules('batch'), { present: ['canvas_id', 'webgl_image_id', 'audio_id', 'client_rects_id'], absent: [] });
  assert.deepEqual(noiseSeedRules('clean'), { present: ['audio_id'], absent: ['canvas_id', 'webgl_image_id', 'client_rects_id'] });
});

test('noiseModeOf: each mode from its config, strings or numbers; any other combination is null', () => {
  for (const mode of NOISE_MODES) assert.equal(noiseModeOf(NOISE_MODE_TABLE[mode]), mode);
  assert.equal(noiseModeOf({ canvas: 1, webgl_image: 0, audio: 1, client_rects: 0 }), 'middle');
  assert.equal(noiseModeOf({ ...noiseCreateFields('clean'), webrtc: 'forward', ua: 'x' }), 'clean', 'the three fields suffice; audio is the default');
  assert.equal(noiseModeOf({ canvas: '0', webgl_image: '1', audio: '1', client_rects: '0' }), null);
  assert.equal(noiseModeOf({ canvas: '1', webgl_image: '1', audio: '1', client_rects: '0' }), null);
  assert.equal(noiseModeOf({ canvas: '0', webgl_image: '0', audio: '0', client_rects: '0' }), null, 'audio off is no mode');
  assert.equal(noiseModeOf({ canvas: '1' }), null);
  assert.equal(noiseModeOf({}), null);
  for (const v of [undefined, null, 'x', 5]) assert.equal(noiseModeOf(v), null);
});

test('a new profile gets clean on macOS and batch on Windows; a caller field wins', () => {
  assert.equal(defaultNoiseMode('mac'), 'clean');
  assert.equal(defaultNoiseMode('windows'), 'batch');
  const macFp = newProfileFingerprint({}, MAC_PRESETS[0], 'mac');
  assert.deepEqual([macFp.canvas, macFp.webgl_image, macFp.client_rects, macFp.audio], ['0', '0', '0', '1']);
  assert.equal(noiseModeOf(macFp), 'clean');
  assert.equal(noiseModeOf(newProfileFingerprint(noiseFields('middle'), MAC_PRESETS[0], 'mac')), 'middle');
  assert.equal(noiseModeOf(newProfileFingerprint({}, WINDOWS_PRESETS[0], 'windows')), 'batch');
  assert.equal(noiseModeOf(newProfileFingerprint(noiseFields('clean'), MAC_PRESETS[0], 'mac')), 'clean');
  assert.equal(noiseModeOf(newProfileFingerprint(noiseFields('batch'), MAC_PRESETS[0], 'mac')), 'batch');
  assert.equal(noiseModeOf(newProfileFingerprint({ canvas: '0' }, MAC_PRESETS[0], 'mac')), 'clean');
});
