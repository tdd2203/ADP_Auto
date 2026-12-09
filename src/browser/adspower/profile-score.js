// Score of one profile on a 100-point scale, from the verify gate's verdict (fingerprint-verify.js) plus the
// items measured outside the gate. Pure. Weights: docs/bang-cham-thong-so.md, sections 2.1 and 2.2.
//
// Two parts (owner):
//   required  the gate checks that are ENFORCED
//   advanced  gate checks that are only REPORTED on this host / run, and the section 2.2 items; they never
//             delete a profile but cost points
// The part of a gate group therefore follows the verdict: a group whose checks were all only reported
// (canvasStable on Windows) counts as advanced.
//
// score = 100 * (required.got + advanced.got) / (required.max + advanced.max), one decimal: ONE weighted sum
// over the measured groups of both parts. pass = weight, fail = 0, unmeasured = left out of max and listed.
// Nothing measured -> score null (neither 0 nor 100).
//
// The output never carries noise seeds or identity values. For the same reason `extras` takes only a verdict per
// item, no free text: those results come from pages that print IP addresses and hashes. The caller keeps its own
// details.

const group = (part, key, label, weight, codes, companions = []) =>
  Object.freeze({ key, label, part, weight, codes: Object.freeze(codes), companions: Object.freeze(companions) });

/**
 * codes       the checks that measure the group: without one of them in the verdict the group is unmeasured
 * companions  checks the doc's table has no row for, filed under the nearest row (no weight of their own):
 *             a failed one fails the group, a passed one alone does not measure it
 */
export const SCORE_GROUPS = Object.freeze([
  // ---- section 2.1: inside the gate -------------------------------------------------------------
  group('required', 'version', 'Phiên bản Chrome khớp User-Agent và nhân', 3, ['version']),
  group('required', 'arch', 'Kiến trúc CPU và số bit', 3, ['arch', 'bitness']),
  group('required', 'osIdentity', 'Danh tính hệ điều hành', 3, ['osIdentity']),
  group('required', 'osVersion', 'Phiên bản hệ điều hành', 2, ['osVersion']),
  group('required', 'hardware', 'Số nhân CPU và bộ nhớ', 2, ['cores', 'memory']),
  group('required', 'gpuLabel', 'Tên card và hãng GPU trong WebGL', 3, ['renderer', 'glVendor'], ['hostGpu']),
  group('required', 'webgpu', 'WebGPU', 3, ['webgpu']),
  group('required', 'gpuCaps', 'Giới hạn năng lực GPU', 2, ['gpuCaps']),
  group('required', 'screen', 'Màn hình và cửa sổ', 3, ['screen']),
  group('required', 'launchArgs', 'Tham số khởi chạy đã lưu', 1, ['launchArgs']),
  group('required', 'canvasStable', 'Canvas ổn định', 3, ['canvasStable']),
  group('required', 'audioStable', 'Audio ổn định', 2, ['audioStable']),
  group('required', 'voices', 'Giọng đọc', 2, ['voices']),
  group('required', 'fonts', 'Font theo hệ điều hành', 2, ['fonts']),
  group('required', 'languages', 'Ngôn ngữ', 3, ['languages']),
  group('required', 'timezone', 'Múi giờ theo nước của proxy', 3, ['timezone', 'timezoneOffset']),
  group('required', 'dedup', 'Nhiễu riêng, không trùng profile khác', 2, ['dedupCanvas', 'dedupAudio'],
    ['noise:canvas_id', 'noise:webgl_image_id', 'noise:audio_id', 'noise:client_rects_id', 'noiseExtra:canvas_id', 'noiseExtra:webgl_image_id', 'noiseExtra:client_rects_id']),
  // ---- section 2.2: outside the gate (given by the caller through `extras`) ---------------------
  group('advanced', 'realChrome', 'Khớp Chrome thật cùng máy', 3, []),
  group('advanced', 'automation', 'Dấu vết tự động hóa', 3, []),
  group('advanced', 'webrtc', 'WebRTC không lộ IP thật', 3, []),
  group('advanced', 'externalSites', 'Trang chấm bên ngoài', 2, []),
]);

/** Keys `extras` accepts: the groups no gate check covers. */
export const EXTRA_KEYS = Object.freeze(SCORE_GROUPS.filter((g) => !g.codes.length).map((g) => g.key));

const GROUP_OF = new Map(SCORE_GROUPS.flatMap((g) => [...g.codes, ...g.companions].map((code) => [code, g])));

/** The group of a gate check code, or null. */
export const groupOfCheck = (code) => GROUP_OF.get(code) ?? null;

const NOT_MEASURED = 'chưa đo';
const MASK = '[đã ẩn]';
const FAILED_OUTSIDE = 'không đạt (đo ngoài cổng kiểm)';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A detail without values that identify the fingerprint (the gate puts them in dedup and audio messages). */
function scrubber(identity) {
  // Short values are left to the patterns: replacing them everywhere would eat ordinary numbers.
  const known = Object.values(identity ?? {}).filter((v) => v !== null && v !== undefined).map(String).filter((v) => v.length >= 4);
  return (detail) => {
    let out = String(detail)
      .replace(/\b(duplicate\w+)\([^)]*\)/g, '$1')
      .replace(/\b(audioNonDeterministic)\([^)]*\)/g, '$1');
    for (const v of known) out = out.replace(new RegExp(escapeRe(v), 'g'), MASK);
    return out;
  };
}

// Only a REPORTED check may say it could not run; an enforced one that cannot be checked is a failure.
const couldNotRun = (c) => !c.enforced && !c.ok && /cannot be checked/.test(String(c.detail));

function gateGroup(g, checks, scrub) {
  const own = checks.filter((c) => g.codes.includes(c.id) || g.companions.includes(c.id));
  const skipped = own.filter(couldNotRun);
  const measured = own.filter((c) => !couldNotRun(c));
  const failed = measured.filter((c) => !c.ok);
  const complete = measured.some((c) => g.codes.includes(c.id)) && !skipped.length;
  const state = failed.length ? 'fail' : complete ? 'pass' : 'unmeasured';
  const part = measured.length && measured.every((c) => !c.enforced) ? 'advanced' : g.part;
  const details = state === 'fail' ? failed.map((c) => scrub(c.detail))
    : state === 'pass' ? []
      : skipped.length ? skipped.map((c) => scrub(c.detail)) : [NOT_MEASURED];
  // What the checks of this group saw (checks without a value add nothing; none -> no `value` key at all).
  const seen = [...new Set(measured.map((c) => c.value).filter((v) => typeof v === 'string' && v))];
  return { key: g.key, label: g.label, part, weight: g.weight, state, details, ...(seen.length ? { value: seen.join(' · ') } : {}) };
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v));

function extraGroup(g, extra) {
  // A malformed entry must not pass for "not measured": a reported failure would cost nothing.
  if (extra !== undefined && !(isPlainObject(extra) && Object.keys(extra).join() === 'ok' && [true, false, null].includes(extra.ok))) {
    throw new Error(`scoreProfile: extras.${g.key} must be exactly { ok: true | false | null }`);
  }
  const ok = extra?.ok ?? null;
  const state = ok === null ? 'unmeasured' : ok ? 'pass' : 'fail';
  const details = state === 'unmeasured' ? [NOT_MEASURED] : state === 'fail' ? [FAILED_OUTSIDE] : [];
  return { key: g.key, label: g.label, part: g.part, weight: g.weight, state, details };
}

const oneDecimal = (n) => Math.round(n * 10) / 10;

/**
 * @param {{checks:{id:string, ok:boolean, enforced:boolean, detail:string}[], identity?:object}} verdict
 *        verifyProfile's or judge's result. No checks (nothing could be measured) -> every gate group unmeasured.
 * @param {Partial<Record<'realChrome'|'automation'|'webrtc'|'externalSites', {ok:boolean|null}>>} [extras]
 *        results of the section 2.2 items; absent or ok null = unmeasured
 * @returns {{score:number|null, required:{got:number, max:number}, advanced:{got:number, max:number},
 *            groups:{key:string, label:string, part:'required'|'advanced', weight:number,
 *                    state:'pass'|'fail'|'unmeasured', details:string[]}[],
 *            lost:object[], unmeasured:object[]}}  lost: the failed groups, heaviest first
 * @throws {Error} err.code = 'UNKNOWN_CHECK' for a check code in no group; also on malformed extras
 */
export function scoreProfile(verdict, extras = {}) {
  if (!Array.isArray(verdict?.checks)) throw new Error('scoreProfile: verdict.checks is missing (pass the result of verifyProfile or judge)');
  const unknown = [...new Set(verdict.checks.map((c) => c.id).filter((id) => !GROUP_OF.has(id)))];
  if (unknown.length) {
    throw Object.assign(new Error(`scoreProfile: check code(s) in no score group: ${unknown.join(', ')}. Add them to SCORE_GROUPS.`), { code: 'UNKNOWN_CHECK' });
  }
  if (!isPlainObject(extras)) throw new Error('scoreProfile: extras must be a plain object');
  const stray = Object.keys(extras).filter((k) => !EXTRA_KEYS.includes(k));
  if (stray.length) throw new Error(`scoreProfile: unknown extras key(s) ${stray.join(', ')} (allowed: ${EXTRA_KEYS.join(', ')})`);

  const scrub = scrubber(verdict.identity);
  const groups = SCORE_GROUPS.map((g) => (g.codes.length ? gateGroup(g, verdict.checks, scrub) : extraGroup(g, extras[g.key])));
  const parts = { required: { got: 0, max: 0 }, advanced: { got: 0, max: 0 } };
  for (const g of groups) {
    if (g.state === 'unmeasured') continue;
    parts[g.part].max += g.weight;
    if (g.state === 'pass') parts[g.part].got += g.weight;
  }
  const max = parts.required.max + parts.advanced.max;
  return {
    score: max ? oneDecimal((100 * (parts.required.got + parts.advanced.got)) / max) : null,
    ...parts,
    groups,
    lost: groups.filter((g) => g.state === 'fail').sort((a, b) => b.weight - a.weight),
    unmeasured: groups.filter((g) => g.state === 'unmeasured'),
  };
}

/**
 * Many profiles, for a quality screen.
 * @param {ReturnType<typeof scoreProfile>[]} list
 * @returns {{profiles:number, scored:number, average:number|null,
 *            lost:{key:string, label:string, part:string, weight:number, failed:number, measured:number, pointsLost:number}[],
 *            unmeasured:{key:string, label:string, weight:number, profiles:number}[]}}
 *   average: mean score of the profiles that have one. lost: groups that failed somewhere, most points first.
 */
export function summarizeScores(list) {
  if (!Array.isArray(list)) throw new Error('summarizeScores: pass a list of scoreProfile results');
  const scored = list.filter((s) => typeof s?.score === 'number');
  const rows = SCORE_GROUPS.map((g) => {
    const seen = list.flatMap((s) => s.groups.filter((x) => x.key === g.key));
    const failed = seen.filter((x) => x.state === 'fail');
    const measured = seen.filter((x) => x.state !== 'unmeasured');
    // Required somewhere -> required (the part can differ between hosts).
    const part = measured.length && measured.every((x) => x.part === 'advanced') ? 'advanced' : g.part;
    return {
      key: g.key, label: g.label, part, weight: g.weight, failed: failed.length, measured: measured.length,
      pointsLost: failed.length * g.weight, unmeasured: seen.length - measured.length,
    };
  });
  return {
    profiles: list.length,
    scored: scored.length,
    average: scored.length ? oneDecimal(scored.reduce((n, s) => n + s.score, 0) / scored.length) : null,
    lost: rows.filter((r) => r.failed).sort((a, b) => b.pointsLost - a.pointsLost || b.weight - a.weight)
      .map(({ unmeasured: _, ...r }) => r),
    unmeasured: rows.filter((r) => r.unmeasured).sort((a, b) => b.unmeasured - a.unmeasured || b.weight - a.weight)
      .map((r) => ({ key: r.key, label: r.label, weight: r.weight, profiles: r.unmeasured })),
  };
}
