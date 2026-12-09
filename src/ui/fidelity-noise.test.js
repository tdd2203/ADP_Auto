// Fidelity rows for canvas / WebGL image after a recreate (2026-12-07): a null source seed no longer
// means "known, cannot be copied"; the rebuild turns that noise off, so the hash must match the source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { knownDiff, fingerprintNote, rowsFrom, weakFields, checkFingerprint } from './fidelity.js';

const seeds = (extra = {}) => ({ canvas_id: 11, webgl_image_id: 12, audio_id: 13, client_rects_id: 14, ...extra });
const NULL_NOTE = 'Gốc tắt nhiễu: phải khớp';
const NUM_NOTE = 'Chép bằng số nhiễu đã lưu: phải khớp';
const PROBLEM_NOTE = 'Số nhiễu đã lưu không dùng được: phải khớp';
const KNOWN_NOTE = 'Không chép được sang profile mới (đã biết)';
const note = (f, s) => fingerprintNote(f, { recreated: true, seeds: s, hintsWritten: true, hasHints: true });
const status = (f, s, expected, actual) =>
  rowsFrom('fingerprint', [{ field: f, label: f, expected, actual, known: knownDiff(f, s, true) }])[0].status;

for (const [field, key] of [['canvas', 'canvas_id'], ['webglImage', 'webgl_image_id']]) {
  test(`${field}: null source seed, hash differs -> real difference with its own note`, () => {
    const s = seeds({ [key]: null });
    assert.equal(knownDiff(field, s, true), false);
    assert.equal(status(field, s, 'a', 'b'), 'diff');
    assert.equal(note(field, s), NULL_NOTE);
    assert.ok(NULL_NOTE.split(/\s+/).length <= 8);
  });
  test(`${field}: numeric source seed, hash differs -> real difference, old note`, () => {
    assert.equal(knownDiff(field, seeds(), true), false);
    assert.equal(status(field, seeds(), 'a', 'b'), 'diff');
    assert.equal(note(field, seeds()), NUM_NOTE);
  });
  test(`${field}: no seeds at all -> still known`, () => {
    for (const none of [null, undefined]) {
      assert.equal(knownDiff(field, none, true), true);
      assert.equal(status(field, none, 'a', 'b'), 'known');
      assert.equal(note(field, none), KNOWN_NOTE);
    }
  });
  test(`${field}: seeds with a problem -> real difference, own note`, () => {
    for (const bad of [{ canvas_id: null, webgl_image_id: null, audio_id: null, client_rects_id: null }, { canvas_id: 1 }]) {
      assert.equal(knownDiff(field, bad, true), false);
      assert.equal(status(field, bad, 'a', 'b'), 'diff');
      assert.equal(note(field, bad), PROBLEM_NOTE);
    }
  });
  test(`${field}: null seed -> equal is weak, numeric seed -> equal counts`, () => {
    assert.match(weakFields(seeds({ [key]: null }))[field], /^Khớp nhưng chứng minh ít/);
    assert.equal(weakFields(seeds())[field], undefined);
    assert.equal(weakFields(null)[field], undefined);
    assert.equal(weakFields({ canvas_id: null })[field], undefined); // seeds problem: no claim
  });
  test(`${field}: equal values with null seed -> match`, () => {
    assert.equal(status(field, seeds({ [key]: null }), 'a', 'a'), 'ok');
  });
}

test('fields are independent: canvas null, webglImage numeric', () => {
  const s = seeds({ canvas_id: null });
  assert.equal(note('canvas', s), NULL_NOTE);
  assert.equal(note('webglImage', s), NUM_NOTE);
  assert.ok(weakFields(s).canvas);
  assert.equal(weakFields(s).webglImage, undefined);
});

test('audio: null audio_id -> differs is real, equal is weak (as before)', () => {
  const s = seeds({ audio_id: null });
  assert.equal(knownDiff('audio', s, true), false);
  assert.equal(status('audio', s, 'a', 'b'), 'diff');
  assert.equal(note('audio', s), NUM_NOTE);
  assert.match(weakFields(s).audio, /gốc tắt nhiễu audio/);
});

test('restore (not recreated): empty note for every field', () => {
  for (const f of ['canvas', 'webglImage', 'audio', 'voices', 'uaData.platformVersion', 'languages']) {
    assert.equal(fingerprintNote(f, { recreated: false, seeds: seeds({ canvas_id: null }), hintsWritten: true, hasHints: true }), '');
  }
});

test('checkFingerprint wiring: null canvas seed, equal row is info, differing row is diff', async () => {
  const measured = { mode: 'hidden', userAgent: 'ua', canvas: 'same', webglImage: 'old', audio: 'x' };
  const bundle = { fingerprint: { measured }, noise: { seeds: seeds({ canvas_id: null, webgl_image_id: null }) }, config: {} };
  const now = { ...measured, webglImage: 'new' };
  const calls = [];
  const ads = {
    getActive: async () => ({ active: false }),
    withProfile: async (id, fn, opts) => { calls.push(opts); return fn({ ws: 'ws://fake' }); },
  };
  const probe = (ws) => { assert.equal(ws, 'ws://fake'); return now; };
  const { rows, mode } = await checkFingerprint(ads, 'p1', bundle, true, true, probe);
  const row = (f) => rows.find((r) => r.field === f);
  assert.equal(mode, 'hidden');
  assert.deepEqual(calls, [{ headless: '1' }]);
  assert.equal(row('canvas').status, 'info');
  assert.match(row('canvas').note, /^Khớp nhưng chứng minh ít/);
  assert.equal(row('webglImage').status, 'diff');
  assert.equal(row('webglImage').note, NULL_NOTE);
  assert.equal(row('audio').status, 'ok');
  assert.equal(row('userAgent').status, 'ok');
});
