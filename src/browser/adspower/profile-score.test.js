// Unit tests for the profile score (pure). Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SCORE_GROUPS, EXTRA_KEYS, groupOfCheck, scoreProfile, summarizeScores } from './profile-score.js';
import { verifyProfile, newSeen, REQUIRED_NOISE_SEEDS } from './fingerprint-verify.js';
import { WINDOWS_PRESETS } from './hardware-presets.js';

const g = (result, key) => result.groups.find((x) => x.key === key);
const GATE_GROUPS = SCORE_GROUPS.filter((x) => x.codes.length);
const ALL_CODES = GATE_GROUPS.flatMap((x) => [...x.codes, ...x.companions]);
const check = (id, ok = true, enforced = true, detail = `${id} detail`) => ({ id, ok, enforced, detail });
const allPass = (over = {}) => ({ checks: ALL_CODES.map((id) => over[id] ?? check(id)) });
const allExtras = Object.fromEntries(EXTRA_KEYS.map((k) => [k, { ok: true }]));

test('weights are those of docs/bang-cham-thong-so.md: 17 gate groups = 42, 4 outside = 11', () => {
  const doc = fs.readFileSync(new URL('../../../docs/bang-cham-thong-so.md', import.meta.url), 'utf8');
  const section = (from, to) => doc.slice(doc.indexOf(from), doc.indexOf(to));
  const rows = (text) => text.split('\n').filter((l) => /^\| [^-|]/.test(l) && !l.startsWith('| Mục'))
    .map((l) => l.split('|').map((c) => c.trim()).filter(Boolean));
  const inside = rows(section('### 2.1', '### 2.2'));
  assert.equal(inside.length, GATE_GROUPS.length);
  for (const [names, , weight] of inside) {
    const codes = [...names.matchAll(/`(\w+)`/g)].map((m) => m[1]);
    const group = GATE_GROUPS.find((x) => x.codes.includes(codes[0]));
    assert.ok(group, names);
    assert.deepEqual([...group.codes].sort(), codes.sort(), names);
    assert.equal(group.weight, Number(weight), names);
  }
  const outside = rows(section('### 2.2', '## 3.'));
  assert.deepEqual(outside.map((r) => Number(r[2])), SCORE_GROUPS.filter((x) => !x.codes.length).map((x) => x.weight));
  assert.equal(GATE_GROUPS.reduce((n, x) => n + x.weight, 0), 42);
});

test('every check code the gate can produce is in exactly one group', () => {
  const source = fs.readFileSync(new URL('./fingerprint-verify.js', import.meta.url), 'utf8');
  const calls = [...source.matchAll(/\bcheck\(\s*([^,]+),/g)].map((m) => m[1].trim());
  const codes = new Set();
  for (const arg of calls) {
    const literal = /^(['`])(.*)\1$/.exec(arg)?.[2];
    assert.ok(literal, `check(${arg}, ...): the code is not a literal, this test cannot follow it`);
    if (literal === 'noise:${key}') [...REQUIRED_NOISE_SEEDS, 'client_rects_id'].forEach((k) => codes.add(`noise:${k}`));
    else if (literal === 'noiseExtra:${key}') ['canvas_id', 'webgl_image_id', 'client_rects_id'].forEach((k) => codes.add(`noiseExtra:${k}`));
    else if (literal === 'dedup${Name}') ['Canvas', 'Audio'].forEach((n) => codes.add(`dedup${n}`));
    else {
      assert.ok(!literal.includes('${'), `new templated check code ${literal}: expand it here`);
      codes.add(literal);
    }
  }
  assert.deepEqual([...codes].filter((c) => !groupOfCheck(c)), [], 'codes in no group');
  assert.deepEqual(ALL_CODES.filter((c) => !codes.has(c)), [], 'groups naming a code the gate does not have');
  assert.equal(new Set(ALL_CODES).size, ALL_CODES.length, 'a code in two groups');
});

test('an unknown check code is refused, not ignored', () => {
  assert.throws(() => scoreProfile({ checks: [check('version'), check('brandNew')] }), (e) => e.code === 'UNKNOWN_CHECK' && /brandNew/.test(e.message));
});

test('all gate groups pass, nothing outside measured: 100, outside items listed as chưa đo', () => {
  const r = scoreProfile(allPass());
  assert.equal(r.score, 100);
  assert.deepEqual(r.required, { got: 42, max: 42 });
  assert.deepEqual(r.advanced, { got: 0, max: 0 });
  assert.deepEqual(r.unmeasured.map((x) => x.key), EXTRA_KEYS);
  assert.ok(r.unmeasured.every((x) => x.state === 'unmeasured' && x.details[0] === 'chưa đo'));
});

test('one weighted sum over both parts; lost is heaviest first', () => {
  const r = scoreProfile(allPass({ cores: check('cores', false), screen: check('screen', false) }), { ...allExtras, externalSites: { ok: false } });
  assert.deepEqual(r.required, { got: 37, max: 42 });
  assert.deepEqual(r.advanced, { got: 9, max: 11 });
  assert.equal(r.score, 86.8); // 46 / 53
  assert.deepEqual(r.lost.map((x) => [x.key, x.weight]), [['screen', 3], ['hardware', 2], ['externalSites', 2]]);
  assert.deepEqual(g(r, 'hardware').details, ['cores detail']); // only the failed check
  assert.deepEqual(g(r, 'externalSites').details, ['không đạt (đo ngoài cổng kiểm)']);
});

test('a reported-only check is advanced: it costs points without touching the required part', () => {
  const r = scoreProfile(allPass({ canvasStable: check('canvasStable', false, false) }));
  assert.equal(g(r, 'canvasStable').part, 'advanced');
  assert.deepEqual(r.required, { got: 39, max: 39 });
  assert.deepEqual(r.advanced, { got: 0, max: 3 });
  assert.equal(r.score, 92.9);
});

test('what was not measured never counts as passed', () => {
  // timezone only reported because no country is known: the offsets alone do not pass the group.
  const noCountry = scoreProfile(allPass({ timezone: check('timezone', false, false, 'timezone="Asia/Saigon": country null unknown, cannot be checked') }));
  assert.equal(g(noCountry, 'timezone').state, 'unmeasured');
  assert.equal(noCountry.required.max, 39);
  // ...but a failed offset still fails it.
  const badOffset = scoreProfile(allPass({
    timezone: check('timezone', false, false, 'cannot be checked'), timezoneOffset: check('timezoneOffset', false),
  }));
  assert.equal(g(badOffset, 'timezone').state, 'fail');
  // An ENFORCED check that cannot be checked is a failure, as in the gate.
  const caps = scoreProfile(allPass({ gpuCaps: check('gpuCaps', false, true, 'gpuCaps: no capability reference, cannot be checked') }));
  assert.equal(g(caps, 'gpuCaps').state, 'fail');
  // Companions alone do not measure their group; a failed one still fails it.
  const only = (...ids) => ({ checks: ALL_CODES.filter((id) => !ids.includes(id)).map((id) => check(id)) });
  assert.equal(g(scoreProfile(only('dedupCanvas', 'dedupAudio')), 'dedup').state, 'unmeasured');
  assert.equal(g(scoreProfile(only('renderer', 'glVendor')), 'gpuLabel').state, 'unmeasured');
  assert.equal(g(scoreProfile({ checks: [check('hostGpu', false)] }), 'gpuLabel').state, 'fail');
  assert.equal(g(scoreProfile(allPass({ 'noise:audio_id': check('noise:audio_id', false) })), 'dedup').state, 'fail');
  // Nothing at all: no score, not 0 and not 100.
  const empty = scoreProfile({ checks: [] });
  assert.equal(empty.score, null);
  assert.equal(empty.unmeasured.length, SCORE_GROUPS.length);
});

test('extras: only { ok: true | false | null }; anything else is refused, never read as "not measured"', () => {
  assert.throws(() => scoreProfile(allPass(), { webRTC: { ok: true } }), /unknown extras key/);
  const bad = [false, null, {}, { OK: false }, { ok: 'yes' }, { ok: undefined }, { ok: false, details: 'lộ 2001:db8::1' }, new Map([['ok', false]])];
  for (const entry of bad) assert.throws(() => scoreProfile(allPass(), { webrtc: entry }), /extras\.webrtc must be/, String(JSON.stringify(entry)));
  for (const whole of [false, null, [], new Map([['webrtc', { ok: false }]])]) assert.throws(() => scoreProfile(allPass(), whole), /plain object/, String(whole));
  for (const absent of [undefined, {}, { webrtc: undefined }, { webrtc: { ok: null } }]) {
    assert.equal(g(scoreProfile(allPass(), absent), 'webrtc').state, 'unmeasured');
  }
});

test('no seed or identity value reaches the output', () => {
  const identity = { canvas: 'canvasHashSECRET', audio: '124.04347527516074', canvasSeed: 918273645, audioSeed: 564738291 };
  const checks = [
    check('dedupCanvas', false, true, 'duplicateCanvasHash(canvasHashSECRET)'),
    check('dedupCanvas', false, true, 'duplicateCanvasSeed(918273645)'),
    check('dedupAudio', true, true, 'audio identity not used by an earlier profile of this run'),
    check('audioStable', false, true, 'audioNonDeterministic(124.04347527516074/124.04347527599999)'),
    check('fonts', false, true, 'echo 564738291'),
  ];
  const r = scoreProfile({ checks, identity }, { webrtc: { ok: false } });
  const text = JSON.stringify([r, summarizeScores([r])]);
  for (const secret of ['SECRET', '918273645', '564738291', '124.043']) assert.ok(!text.includes(secret), secret);
  assert.deepEqual(g(r, 'dedup').details, ['duplicateCanvasHash', 'duplicateCanvasSeed']);
});

test('a real verdict of the Windows gate scores: failures only where the probe is wrong', () => {
  const preset = WINDOWS_PRESETS[0];
  const verdict = verifyProfile({
    os: 'windows', probe: { userAgent: 'x', hardwareConcurrency: 2 }, gate: { audioDeterministic: true }, kernel: '155.0.0.0',
    seeds: { canvas_id: 1, webgl_image_id: 2, audio_id: 3 }, preset, chromeVersion: '155', allowedVersions: ['155'], languages: ['vi-VN'], country: 'VN', seen: newSeen(),
  });
  const r = scoreProfile(verdict);
  assert.equal(g(r, 'audioStable').state, 'pass');
  assert.equal(g(r, 'dedup').state, 'pass');
  assert.equal(g(r, 'hardware').state, 'fail');
  assert.equal(g(r, 'canvasStable').part, 'advanced'); // reported only on Windows
  assert.equal(g(r, 'launchArgs').state, 'unmeasured'); // no pinned screen: the gate does not run it
});

test('summarizeScores: average of the scored profiles, groups ranked by points lost', () => {
  const a = scoreProfile(allPass()); // 100
  const b = scoreProfile(allPass({ screen: check('screen', false), voices: check('voices', false) })); // 37/42 = 88.1
  const c = scoreProfile(allPass({ voices: check('voices', false) })); // 40/42 = 95.2
  const none = scoreProfile({ checks: [] });
  const s = summarizeScores([a, b, c, none]);
  assert.equal(s.profiles, 4);
  assert.equal(s.scored, 3);
  assert.equal(s.average, 94.4);
  assert.deepEqual(s.lost.map((x) => [x.key, x.failed, x.measured, x.pointsLost]), [['voices', 2, 3, 4], ['screen', 1, 3, 3]]);
  assert.equal(s.unmeasured.find((x) => x.key === 'webrtc').profiles, 4);
  assert.equal(s.unmeasured.find((x) => x.key === 'screen').profiles, 1);
  assert.deepEqual(summarizeScores([]), { profiles: 0, scored: 0, average: null, lost: [], unmeasured: [] });
});
