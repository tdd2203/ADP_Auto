// The score a new profile is EXPECTED to get with the chosen settings, before anything is created. Pure.
//
// Nothing is claimed without a measurement: the only evidence is the default settings on two machines of one chip
// (setting-options.js MEASURED; docs/bang-cham-thong-so.md, rounds 2, 7 and 8). Elsewhere every group is unmeasured.
// A group a changed setting can touch loses its measured PASS (it counts neither way). A measured FAILURE stays:
// nothing shows that a change repairs it, and dropping it would raise the score. A value the gate rejects fails its
// group, with that value's source. On a machine, version or screen never measured there is no score at all. The numbers go through scoreProfile, so the arithmetic is the one of a measured profile.
import { SCORE_GROUPS, EXTRA_KEYS, scoreProfile } from './profile-score.js';
import { validateOverrides, effectiveDraw } from './new-profile-settings.js';
import { EDITABLE, SOURCES, MEASURED, listValue, layoutFor, declaresLayout } from './setting-options.js';
import { COUNTRY_LANGUAGE_LISTS } from './languages.js';
import { DEFAULT_KERNEL_VERSIONS } from './kernel-settings.js';
import { detectHostOs, assertHostOs, hostGpuChip } from '../../platform/index.js';

/**
 * What was measured on the default settings of the drawn machines. Absent group: not measured on every one of them
 * (automation: on none).
 */
function evidenceFor(machines) {
  const rows = machines.map((p) => MEASURED.machines[p.key]);
  if (!rows.length || rows.some((r) => !r)) return new Map();
  const seen = new Map(SCORE_GROUPS.filter((g) => g.codes.length).map((g) => [g.key, { ok: true, source: SOURCES.fleetGate }]));
  seen.set('realChrome', { ok: false, source: rows[0].realChrome });
  for (const key of ['webrtc', 'externalSites']) if (rows.every((r) => r[key])) seen.set(key, { ok: true, source: rows[0][key] });
  return seen;
}

/** Groups whose measured pass no longer holds once the setting differs from the default. */
const TOUCHES = {
  webrtc: ['webrtc', 'externalSites'],
  speech_switch: ['voices', 'externalSites'],
  webgpu_switch: ['webgpu', 'gpuCaps', 'externalSites'],
  canvas: ['canvasStable', 'dedup', 'externalSites'],
  webgl_image: ['dedup', 'externalSites'],
  audio: ['audioStable', 'dedup', 'externalSites'],
  client_rects: ['externalSites'],
  media_devices: ['externalSites'],
  mac_address_config: ['externalSites'],
  device_name_switch: ['externalSites'],
  location: ['externalSites'],
  do_not_track: ['externalSites'],
};

/** The group a value the gate rejects fails. */
const REJECTS = { hardware_preset: 'gpuLabel', speech_switch: 'voices', webgpu_switch: 'webgpu', canvas: 'dedup', webgl_image: 'dedup', audio: 'dedup' };

/** Groups outside the gate that depend on the claimed macOS version: not covered while one not visited can be drawn. */
const BY_SYSTEM = ['externalSites'];
/** Groups a profile that declares a layout of monitors changes: measured only with one screen. */
const BY_LAYOUT = ['screen', 'launchArgs', 'externalSites'];

/** Why there is no score, first reason that applies. */
const NO_SCORE = {
  host: 'Máy đang chạy công cụ chưa được đo',
  chrome: 'Có bản Chrome được rút chưa đo',
  machine: 'Có cấu hình máy được rút chưa đo',
  screen: 'Có cỡ màn hình được rút chưa đo',
};

const TEXT = {
  pass: 'Đã đạt khi đo cấu hình mặc định',
  fail: 'Đã trượt khi đo cấu hình mặc định',
  rejected: 'Giá trị đã chọn bị cổng kiểm loại',
  changed: 'Đổi so với bản đã đo, chưa đo lại',
  never: 'Chưa từng đo mục này',
  elsewhere: 'Chưa đo trên máy hoặc nước này',
  system: 'Có bản macOS được rút chưa đo',
  layout: 'Chưa đo cách khai nhiều màn',
};

/**
 * @param {object} args
 * @param {string} args.country
 * @param {'windows'|'mac'} [args.os]
 * @param {string|null} [args.hostChip]
 * @param {'laptop'|'desktop'|null} [args.hostForm] default: this computer's; null: both forms
 * @param {object} [args.settings] choices being looked at; values the gate rejects are accepted here and fail
 * @param {object} [args.kernelSettings] ads.getKernelSettings(); default: the built-in list
 * @returns {{kind:'du-kien', label:'dự kiến', score:number|null, reason:string|null (why score is null),
 *   coveredWeight:number, totalWeight:number,
 *   groups:{key:string, label:string, weight:number, state:'pass'|'fail'|'unmeasured', reason:string, source:object|null}[],
 *   risks:{key:string, label:string, value:string, rating:'rui-ro'|'bi-cong-loai', reason:string}[]}}
 */
export function forecastScore({ country, os, hostChip, hostForm, hostLayout: given, settings = {}, kernelSettings } = {}) {
  const hostLayout = layoutFor({ os, hostChip, hostForm, hostLayout: given });
  const hostOs = assertHostOs(os ?? detectHostOs());
  const chip = hostChip !== undefined ? hostChip : (hostOs === 'mac' ? hostGpuChip() : null);
  const code = String(country ?? '').trim().toUpperCase();
  const ctx = { os: hostOs, hostChip: chip, hostForm, hostLayout, country: code };
  validateOverrides(settings, ctx, { allowRejected: true });

  // Every value in force (chosen, else default) with its rating. Machines: those really drawn (the screen choice
  // can leave one out); the screens in force are theirs.
  const { machines, screens } = effectiveDraw(settings, ctx);
  const drawn = machines.map((p) => p.key);
  const inForce = { hardware_preset: drawn };
  const risks = [];
  const changed = new Set();
  const rejected = new Map(); // group -> source of the value the gate rejects
  for (const [key, spec] of Object.entries(EDITABLE)) {
    const own = key === 'screens' ? { ...ctx, machines: drawn } : ctx;
    const usual = spec.default(own);
    const picked = spec.byCountry ? settings[key]?.[code] : settings[key];
    const value = inForce[key] ?? picked ?? usual;
    if (!spec.multi && value !== usual) for (const g of TOUCHES[key]) changed.add(g);
    for (const v of [value].flat()) {
      const found = spec.options(own).find((o) => o.value === v);
      if (found?.rating === 'bi-cong-loai') rejected.set(REJECTS[key], found.source);
      // A default list holds only drawable values: a rejected machine is only ever a chosen one.
      if (found && (found.rating === 'rui-ro' || found.rating === 'bi-cong-loai')) {
        risks.push({ key, label: spec.label, value: found.label, rating: found.rating, reason: found.reason });
      }
    }
  }

  const versions = (kernelSettings?.versions ?? DEFAULT_KERNEL_VERSIONS).filter((v) => v.weight > 0).map((v) => String(v.version));
  const lists = settings.language_lists?.[code] ?? (COUNTRY_LANGUAGE_LISTS[code] ?? []).map(listValue);
  let why = null;
  if (hostOs !== MEASURED.os || chip !== MEASURED.chip) why = NO_SCORE.host;
  else if (!versions.every((v) => MEASURED.chromeVersions.includes(v))) why = NO_SCORE.chrome;
  else if (!drawn.length || !drawn.every((k) => MEASURED.machines[k])) why = NO_SCORE.machine;
  else if (!screens.every((s) => drawn.some((k) => MEASURED.machines[k].screens.includes(s)))) why = NO_SCORE.screen;
  const sameMachine = why === null;
  const newSystem = machines.some((p) => p.os === 'mac' && p.ua_system_version.some((s) => !MEASURED.outsideSystems.includes(s)));
  const evidence = evidenceFor(machines);
  const layout = machines.some(declaresLayout);
  // Another country: what depends on it was not seen.
  const otherCountry = new Set(code === MEASURED.country && lists.length ? [] : ['languages', 'timezone', 'externalSites']);

  const rows = SCORE_GROUPS.map((g) => {
    if (rejected.has(g.key)) return { g, ok: false, reason: TEXT.rejected, source: rejected.get(g.key) };
    if (g.key === 'automation') return { g, ok: null, reason: TEXT.never, source: null };
    const seen = evidence.get(g.key);
    if (!seen || !sameMachine || otherCountry.has(g.key)) return { g, ok: null, reason: TEXT.elsewhere, source: null };
    if (seen.ok && layout && BY_LAYOUT.includes(g.key)) return { g, ok: null, reason: TEXT.layout, source: null };
    if (seen.ok && newSystem && BY_SYSTEM.includes(g.key)) return { g, ok: null, reason: TEXT.system, source: null };
    if (seen.ok && changed.has(g.key)) return { g, ok: null, reason: TEXT.changed, source: null };
    return { g, ok: seen.ok, reason: seen.ok ? TEXT.pass : TEXT.fail, source: seen.source };
  });

  const checks = rows.filter((r) => r.g.codes.length && r.ok !== null)
    .flatMap((r) => r.g.codes.map((id) => ({ id, ok: r.ok, enforced: true, detail: r.reason })));
  const extras = Object.fromEntries(rows.filter((r) => EXTRA_KEYS.includes(r.g.key)).map((r) => [r.g.key, { ok: r.ok }]));
  const result = scoreProfile({ checks }, extras);
  return {
    kind: 'du-kien',
    label: 'dự kiến',
    // Never a number for an unmeasured machine, even when a rejected value is known to fail there.
    score: sameMachine ? result.score : null,
    reason: why,
    coveredWeight: sameMachine ? result.required.max + result.advanced.max : 0,
    totalWeight: SCORE_GROUPS.reduce((n, g) => n + g.weight, 0),
    groups: rows.map((r) => ({ key: r.g.key, label: r.g.label, weight: r.g.weight, state: r.ok === null ? 'unmeasured' : r.ok ? 'pass' : 'fail', reason: r.reason, source: r.source })),
    risks,
  };
}
