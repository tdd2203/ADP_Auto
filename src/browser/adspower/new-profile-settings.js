// A person's choices for NEW profiles: checked, saved (data/new-profile-settings.json, only what differs from the
// default) and applied on top of createProfile's defaults. A recreate from a bundle never reads them. They change
// what is sent at create time only: the verify gate and its rules do not read them.
import fs from 'node:fs';
import path from 'node:path';
import { screenPoolFor, MAC_PRESETS } from './hardware-presets.js';
import { EDITABLE, LOCKED, defaultPool, machinesOf, screensOfPreset, listValue } from './setting-options.js';
import { COUNTRY_LANGUAGE_LISTS } from './languages.js';
import { onDisk, withFileLock } from './kernel-settings.js';

export class SettingsError extends Error {
  /** @param {'SETTING_UNKNOWN'|'SETTING_LOCKED'|'SETTING_VALUE'|'SETTING_REJECTED'|'SETTINGS_BROKEN'|'SETTINGS_BUSY'} code */
  constructor(code, message, key = null) {
    super(message);
    this.name = 'SettingsError';
    this.code = code;
    if (key) this.key = key;
  }
}

const isPlain = (v) => v !== null && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const bad = (key, message) => new SettingsError('SETTING_VALUE', message, key);

function checkKey(key) {
  if (own(EDITABLE, key)) return EDITABLE[key];
  if (own(LOCKED, key)) throw new SettingsError('SETTING_LOCKED', `Mục "${key}" bị khóa: ${LOCKED[key]}.`, key);
  throw new SettingsError('SETTING_UNKNOWN', `Không có mục cấu hình "${key}".`, key);
}

/** A Mac of the host's chip that is not offered is of the other form: say that, not "no such value". */
function refuseOtherForm(key, value, options, ctx) {
  if (key !== 'hardware_preset' || ctx.os !== 'mac' || options.some((o) => o.value === value)) return;
  const row = MAC_PRESETS.find((p) => p.key === value && p.chip === ctx.hostChip);
  if (!row) return;
  const kind = row.form === 'laptop' ? 'máy để bàn, không rút máy xách tay' : 'máy xách tay, không rút máy để bàn';
  throw new SettingsError('SETTING_REJECTED', `Mục "${EDITABLE[key].label}": không chọn được "${row.label}". Máy đang chạy công cụ là ${kind}.`, key);
}

function checkValues(key, options, values, allowRejected) {
  for (const v of values) {
    const found = options.find((o) => o.value === v);
    if (!found) throw bad(key, `Mục "${EDITABLE[key].label}": không có giá trị ${JSON.stringify(v)}.`);
    if (found.rating === 'bi-cong-loai' && !allowRejected) {
      throw new SettingsError('SETTING_REJECTED', `Mục "${EDITABLE[key].label}", giá trị "${found.label}": ${found.reason}.`, key);
    }
  }
}

function checkList(key, options, value, allowRejected) {
  if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length) {
    throw bad(key, `Mục "${EDITABLE[key].label}": chọn ít nhất một giá trị, không lặp.`);
  }
  checkValues(key, options, value, allowRejected);
}

/**
 * Throws SettingsError unless every override is a known, unlocked setting with values of this host.
 * @param {object} overrides
 * @param {{os:'windows'|'mac', hostChip:string|null}} ctx
 * @param {{allowRejected?:boolean}} [opts] allowRejected: for a forecast of a choice that cannot be saved
 */
export function validateOverrides(overrides, ctx, { allowRejected = false } = {}) {
  if (!isPlain(overrides)) throw bad(null, 'Cài đặt phải là một đối tượng.');
  for (const [key, value] of Object.entries(overrides)) {
    const spec = checkKey(key);
    if (spec.byCountry) {
      if (!isPlain(value)) throw bad(key, `Mục "${spec.label}": cần dạng { mã nước: [danh sách] }.`);
      for (const [country, lists] of Object.entries(value)) {
        if (!own(COUNTRY_LANGUAGE_LISTS, country)) throw bad(key, `Mục "${spec.label}": không có nước "${country}" trong bảng ngôn ngữ.`);
        checkList(key, spec.options({ ...ctx, country }), lists, allowRejected);
      }
    } else if (key === 'screens') {
      const options = spec.options({ ...ctx, machines: overrides.hardware_preset });
      const foreign = Array.isArray(value) && value.find((v) => !options.some((o) => o.value === v));
      if (foreign) throw bad(key, `Mục "${spec.label}": cỡ ${JSON.stringify(foreign)} không thuộc máy nào đang được rút.`);
      checkList(key, options, value, allowRejected);
    }
    else if (spec.multi) {
      const options = spec.options(ctx);
      for (const v of [value].flat()) refuseOtherForm(key, v, options, ctx);
      checkList(key, options, value, allowRejected);
    }
    else checkValues(key, spec.options(ctx), [value], allowRejected);
  }
  return overrides;
}

/** Shown on the machine item when the screen choice leaves a machine out. */
export const NARROWED = 'Thu theo cỡ màn hình đã chọn';

/**
 * What a draw is made from under these choices: the chosen machines (else the default pool) that have at least one
 * chosen screen, and the screens in force on them. A machine with none of the chosen sizes is simply not drawn.
 * @returns {{machines:object[], screens:string[]}}
 */
export function effectiveDraw(overrides, ctx) {
  const chosen = overrides?.screens;
  const machines = machinesOf({ ...ctx, machines: overrides?.hardware_preset })
    .filter((p) => !chosen || screensOfPreset(p).some((s) => chosen.includes(s)));
  const screens = [...new Set(machines.flatMap(screensOfPreset))].filter((s) => !chosen || chosen.includes(s));
  return { machines, screens };
}

/**
 * The screen choice after the machine choice changed: sizes no machine has are dropped, and a machine left without
 * any size gets all of its own. So choosing a machine never needs the screens to be edited too.
 */
function screensFor(overrides, ctx) {
  const machines = machinesOf({ ...ctx, machines: overrides.hardware_preset });
  const kept = new Set(overrides.screens.filter((s) => machines.some((p) => screensOfPreset(p).includes(s))));
  for (const p of machines) {
    const own = screensOfPreset(p);
    if (!own.some((s) => kept.has(s))) for (const s of own) kept.add(s);
  }
  return [...kept];
}

// ---- the file ---------------------------------------------------------------------------------

/** @returns {{overrides:object, updated_at:string|null}} no file: nothing chosen. A damaged file throws: never silently the defaults. */
export function readNewProfileSettings(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { overrides: {}, updated_at: null };
    throw new SettingsError('SETTINGS_BROKEN', `Không đọc được file cài đặt profile mới (data/${path.basename(file)}): ${err.code ?? 'lỗi đọc'}.`);
  }
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    // reported below
  }
  if (!isPlain(data) || data.version !== 1 || !isPlain(data.overrides)) {
    throw new SettingsError('SETTINGS_BROKEN', `File cài đặt profile mới bị hỏng (data/${path.basename(file)}): sửa file, hoặc đặt lại toàn bộ.`);
  }
  return { overrides: data.overrides, updated_at: data.updated_at ?? null };
}

function save(file, overrides) {
  const data = { version: 1, overrides, updated_at: new Date().toISOString() };
  const tmp = `${file}.${process.pid}.tmp`;
  onDisk(file, () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
      fs.renameSync(tmp, file);
    } finally {
      // gone after the rename; left behind only by a failed write (a folder in its way is not ours to remove)
      try { fs.rmSync(tmp, { force: true }); } catch { /* the write's own error is the one to report */ }
    }
  });
  return { overrides: data.overrides, updated_at: data.updated_at };
}

const BUSY = 'Cài đặt profile mới đang được ghi ở nơi khác';

/** One read-modify-write of the file at a time, across processes (the dashboard and a script). */
async function locked(file, fn, { waitMs = 15_000, staleMs = 30_000 } = {}) {
  try {
    return await withFileLock(`${file}.lock`, async () => fn(), { waitMs, staleMs, busy: BUSY });
  } catch (err) {
    // The lock's own message names the lock file: a person only needs to know to try again.
    if (String(err?.message).startsWith(BUSY)) throw new SettingsError('SETTINGS_BUSY', `${BUSY}: thử lại sau giây lát.`);
    throw err;
  }
}

const sameSet = (a, b) => a.length === b.length && a.every((v) => b.includes(v));

/** Entries equal to the default are not stored: a later change of the default then applies. */
function withoutDefaults(overrides, ctx) {
  const out = {};
  for (const [key, value] of Object.entries(overrides)) {
    const spec = EDITABLE[key];
    if (spec.byCountry) {
      const kept = Object.entries(value).filter(([country, lists]) => !sameSet(lists, spec.default({ ...ctx, country })));
      if (kept.length) out[key] = Object.fromEntries(kept);
    } else if (spec.multi ? !sameSet(value, spec.default({ ...ctx, machines: key === 'screens' ? overrides.hardware_preset : undefined })) : value !== spec.default(ctx)) out[key] = value;
  }
  return out;
}

/**
 * Change some settings. patch: key -> value; null puts the key back to its default. language_lists is merged per
 * country, and a country set to null goes back to all its lists. Nothing is written when anything is refused.
 */
export function writeNewProfileSettings(file, patch, ctx, lock) {
  return locked(file, () => applyPatch(file, patch, ctx), lock);
}

function applyPatch(file, patch, ctx) {
  if (!isPlain(patch)) throw bad(null, 'Cài đặt phải là một đối tượng.');
  const next = { ...readNewProfileSettings(file).overrides };
  for (const [key, value] of Object.entries(patch)) {
    const spec = checkKey(key);
    if (value === null) delete next[key];
    else if (spec.byCountry && isPlain(value)) {
      const merged = { ...next[key], ...value };
      for (const country of Object.keys(merged)) if (merged[country] === null) delete merged[country];
      next[key] = merged;
    } else next[key] = value;
  }
  // The machines changed and the screens were not named in the same patch: they follow the machines.
  if (Object.hasOwn(patch, 'hardware_preset') && !Object.hasOwn(patch, 'screens') && next.screens) {
    if (next.hardware_preset) validateOverrides({ hardware_preset: next.hardware_preset }, ctx);
    next.screens = screensFor(next, ctx);
  }
  validateOverrides(next, ctx);
  return save(file, withoutDefaults(next, ctx));
}

/** Back to the defaults: some keys, or (no keys) everything, which also clears a damaged file. */
export function resetNewProfileSettings(file, keys, lock, ctx) {
  return locked(file, () => dropKeys(file, keys, ctx), lock);
}

function dropKeys(file, keys, ctx) {
  if (keys === undefined || keys === null) {
    onDisk(file, () => fs.rmSync(file, { force: true }));
    return { overrides: {}, updated_at: null };
  }
  const next = { ...readNewProfileSettings(file).overrides };
  for (const key of [keys].flat()) {
    checkKey(key);
    delete next[key];
  }
  const dropped = [keys].flat();
  if (ctx && dropped.includes('hardware_preset') && !dropped.includes('screens') && next.screens) {
    next.screens = screensFor(next, ctx);
    if (sameSet(next.screens, EDITABLE.screens.default(ctx))) delete next.screens;
  }
  return save(file, next);
}

// ---- applying ---------------------------------------------------------------------------------

/** The presets the draw may use: the unchosen ones, and those with none of the chosen screens, get weight 0. */
export function settingsPool(overrides, presets) {
  const machines = overrides?.hardware_preset;
  const screens = overrides?.screens;
  if (!machines && !screens) return presets;
  const drawable = (p) => (!machines || machines.includes(p.key))
    && (!screens || p.weight <= 0 || screensOfPreset(p).some((s) => screens.includes(s)));
  return presets.map((p) => (drawable(p) ? p : { ...p, weight: 0 }));
}

/** The chosen language lists of a country, or null (no choice: the whole table). */
export function chosenLanguageLists(overrides, country) {
  const chosen = overrides?.language_lists?.[String(country ?? '').trim().toUpperCase()];
  if (!chosen) return null;
  const table = COUNTRY_LANGUAGE_LISTS[String(country).trim().toUpperCase()];
  return table.filter((list) => chosen.includes(listValue(list))).map((list) => [...list]);
}

/** Settings that are one fingerprint_config field each. */
const FIELD = {
  webrtc: (v) => v, speech_switch: (v) => v, canvas: (v) => v, webgl_image: (v) => v, audio: (v) => v, client_rects: (v) => v,
  media_devices: (v) => v, mac_address_config: (v) => ({ model: v, address: '' }), device_name_switch: (v) => v,
  location: (v) => v, do_not_track: (v) => v,
};

function drawResolution(preset, allowed, random) {
  const pool = screenPoolFor(preset).filter((s) => allowed.includes(s.res));
  let r = random() * pool.reduce((n, s) => n + s.weight, 0);
  for (const s of pool) {
    r -= s.weight;
    if (r < 0) return s.res;
  }
  return pool[pool.length - 1].res;
}

/**
 * The chosen settings laid over one machine and the caller's fingerprint_config (which still wins).
 * @returns {{preset:object, fp:object}} inputs for planNewProfile; nothing chosen: the inputs as they came
 */
export function applySettings(overrides, { preset, fp = {}, random = Math.random }) {
  if (!overrides || !Object.keys(overrides).length) return { preset, fp };
  let machine = preset;
  const out = { ...fp };
  for (const [key, make] of Object.entries(FIELD)) {
    if (overrides[key] !== undefined && out[key] === undefined) out[key] = make(overrides[key]);
  }
  if (overrides.webgpu_switch !== undefined) {
    machine = { ...machine, webgl_config: { ...machine.webgl_config, webgpu: { webgpu_switch: overrides.webgpu_switch } } };
  }
  if (overrides.screens && out.screen_resolution === undefined) {
    // A drawn machine always has one (settingsPool); a machine the caller names may not.
    const allowed = screensOfPreset(preset).filter((s) => overrides.screens.includes(s));
    if (!allowed.length) throw bad('screens', `Cỡ màn hình đã chọn không có cỡ nào cho máy "${preset.label}".`);
    if (preset.os === 'mac') machine = { ...machine, screens: preset.screens.filter((s) => allowed.includes(`${s.width}x${s.height}`)) };
    else out.screen_resolution = drawResolution(preset, allowed, random);
  }
  return { preset: machine, fp: out };
}
