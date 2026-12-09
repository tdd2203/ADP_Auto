// Batch creation of NEW profiles with a verify gate — the pure parts and the per-profile steps.
// The command-line driver is scripts/browser/adspower-batch-create.mjs.
//
// Order of operations per profile (the order is the safety property):
//   1. create EMPTY: no cookie, password, 2FA key, tabs, platform or username ({ fresh: true })
//   2. open hidden, probe http://localhost (no outside request), close
//   3. gate (fingerprint-verify.js, rules of the detected host OS)
//   4a. FAIL -> deleteFreshProfiles (allowed only because step 1 left it empty) -> re-create
//   4b. PASS -> only now write tabs / cookie / account fields
// The reference script wrote cookie and password at step 1; here a failed profile never held any.
import fs from 'node:fs';
import path from 'node:path';
import { generateHardwarePlan, presetsForOs, GPU_FAMILY_CAPS } from './hardware-presets.js';
import { learnHostGpuFamily } from './host-gpu-family.js';
import { languagesForNewProfile, numberLanguageVariants } from './languages.js';
import { buildProxyPayload } from './template.js';
import { connectCdp, evaluateInNewTab } from './cdp.js';
import { FINGERPRINT_PROBE } from './fingerprint-probe.js';
import { GATE_PROBE } from './gate-probe.js';
import { verifyProfile, identityOf, addSeen } from './fingerprint-verify.js';
import { screenInfoArg, HOST_TRAITS, GATE_RULES, detectHostOs, hostGpuChip, hostDisplays as readHostDisplays, hostMonitors as readHostMonitors } from '../../platform/index.js';

import { NOISE_MODES, noiseCreateFields, noiseFieldsOf, modeOfFields, NOISE_VARYING_FIELDS } from './noise-modes.js';
export { NOISE_MODES, NOISE_MODE_TABLE, DEFAULT_NOISE_MODE, noiseModeOf, noiseFields, noiseSeedRules, defaultNoiseMode, noiseFieldsOf, isMeasuredNoise, modeOfFields, resolveNoiseFields, noiseSeedChecks } from './noise-modes.js';

/** Window sizes for a hidden open, so the first visible open is not a tiny 800x600 window (reference). */
export const HIDDEN_WINDOW_SIZES = ['1200,880', '1240,900', '1280,900', '1320,920', '1360,920', '1400,940'];

/**
 * A window size for a hidden open that fits the host screen (a window larger than the screen is itself
 * a tell, and the gate rejects it). Falls back to 80 % of a small screen.
 */
export function hiddenWindowSize(index, hostScreen = null) {
  const fits = HIDDEN_WINDOW_SIZES.filter((s) => {
    if (!hostScreen) return true;
    const [w, h] = s.split(',').map(Number);
    return w <= hostScreen.width && h <= (hostScreen.availHeight ?? hostScreen.height);
  });
  if (fits.length) return fits[index % fits.length];
  return `${Math.floor(hostScreen.width * 0.8)},${Math.floor((hostScreen.availHeight ?? hostScreen.height) * 0.8)}`;
}

/** Open options for the gate: no IP tab, no proxy check page, no restored tabs -> no outside request. */
export const GATE_OPEN = Object.freeze({ ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0', gateOpen: true });

/**
 * fingerprint_config overrides for a noise mode: the three fields that differ between modes (noise-modes.js; audio is '1' in all), always explicit (the
 * new-profile default is 'middle', so 'batch' must say its fields too).
 * 'clean' (canvas / WebGL image / clientRects noise OFF, audio ON) shows the HOST's own canvas and
 * WebGL-image hashes on every profile, so it is allowed only on macOS, where the reference measured it
 * for small batches; on Windows the owner's rule is noise ON, and 'clean' is refused.
 * 'middle' (WebGL image and clientRects off, canvas and audio on) was measured on macOS only (rounds 20-24);
 * Windows rules for it do not exist, so it is refused there (HOST_TRAITS.middleNoise).
 */
export function noiseOverrides(noiseMode, os) {
  // Per-field form: an object { canvas, webgl_image, client_rects } of '0'/'1' (any of the 8 combinations). On Windows
  // only the named combinations have rules, so any other is refused there.
  if (noiseMode !== null && typeof noiseMode === 'object') {
    const fields = noiseFieldsOf(noiseMode, os);
    const mode = modeOfFields(fields);
    if (mode) return noiseOverrides(mode, os);
    if (!HOST_TRAITS[os]?.cleanNoise) {
      const err = new Error('this noise combination is refused on Windows: only the measured modes have Windows rules (use batch)');
      err.code = 'NOISE_REFUSED';
      throw err;
    }
    return Object.fromEntries(NOISE_VARYING_FIELDS.map((key) => [key, fields[key]]));
  }
  if (!NOISE_MODES.includes(noiseMode)) throw new Error(`unknown noise mode ${JSON.stringify(noiseMode)} (use ${NOISE_MODES.join(', ')})`);
  if (noiseMode === 'clean' && !HOST_TRAITS[os]?.cleanNoise) {
    const err = new Error("noise mode 'clean' is refused on Windows: with canvas / WebGL-image noise off every profile shows this PC's own hashes (owner rule: noise ON)");
    err.code = 'CLEAN_REFUSED';
    throw err;
  }
  if (noiseMode === 'middle' && !HOST_TRAITS[os]?.middleNoise) {
    const err = new Error("noise mode 'middle' is refused on Windows: it was measured on macOS only and the Windows gate has no rules for it (use batch)");
    err.code = 'MIDDLE_REFUSED';
    throw err;
  }
  return noiseCreateFields(noiseMode);
}

/**
 * Attach a proxy payload, the languages and one planned machine to every record. Throws on the first bad
 * row, before anything is created: a row without a proxy (template.js), or a row whose country is unknown
 * when no explicit language list was given (languages.js).
 * @param {{country?:string, languages?:string[], random?:() => number}} [opts] country: for rows without a
 *        countrycode; languages: one explicit list for every row
 * @returns {{record:object, proxy:object, languages:string[], country:string|null, preset:object, index:number}[]}
 */
export function planBatch(records, os, { country, languages, random = Math.random } = {}) {
  if (!records.length) return [];
  const plan = generateHardwarePlan(records.length, { presets: presetsForOs(os), random });
  return records.map((record, index) => ({
    record, proxy: buildProxyPayload(record), languages: languagesForRow(record, { country, languages }), country: record.countrycode || country || null, preset: plan[index], index,
  }));
}

/**
 * The rows of a template to process: every row gets its language variant BEFORE the cut, so it keeps its list
 * whichever part of the template is run.
 */
export function selectRows(all, { country, offset = 0, limit = 0 } = {}) {
  return numberLanguageVariants(all, country).slice(offset, limit > 0 ? offset + limit : all.length);
}

/** createProfile's options for a planned row. The country is what the gate compares the timezone with. */
export function createOptions(task, os, extra = {}) {
  return { preset: task.preset, os, languages: task.languages, country: task.country, ...extra };
}

/** preset key -> how many profiles of the plan use it. */
export function planDistribution(prepared) {
  const out = {};
  for (const p of prepared) out[p.preset.key] = (out[p.preset.key] || 0) + 1;
  return out;
}

/** A previous report (resume), or a new empty one. A broken file is ignored, not fatal. */
export function loadReport(reportPath, head = {}) {
  const report = { ...head, startedAt: new Date().toISOString(), items: [] };
  if (reportPath && fs.existsSync(reportPath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      if (Array.isArray(prev.items)) report.items = prev.items;
    } catch {
      // unreadable old report: start a new one
    }
  }
  return report;
}

export function saveReport(reportPath, report) {
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
}

/** The identities already taken by profiles a previous run passed (so a resumed run still dedups). */
export function seenFromReport(report) {
  const seen = { canvas: new Set(), audio: new Set() };
  for (const it of report.items ?? []) {
    if (it.status !== 'ok') continue;
    addSeen(seen, it.identity);
  }
  return seen;
}

/** Profile ids a previous run finished (gate passed AND data written, or created with --no-verify). */
export function finishedIds(report) {
  return new Set((report.items ?? []).filter((it) => (it.status === 'ok' || it.status === 'ok_unverified') && it.profile_id).map((it) => it.profile_id));
}

/** name -> ids of the profiles in the group carrying that name. */
export function idsByName(profiles) {
  const map = new Map();
  for (const p of profiles) {
    if (!p?.name) continue;
    if (!map.has(p.name)) map.set(p.name, []);
    map.get(p.name).push(p.profile_id);
  }
  return map;
}

/**
 * Split planned rows for a (re)run. Creation has two phases (create empty, then gate + fill), so a name
 * that exists in the group is DONE only when every profile carrying it is one the report finished - the
 * check is by profile id, because a name can be reused (a retired profile, a leftover twin):
 *   skipped    - the name exists and all its profiles are finished ones
 *   incomplete - the name exists and at least one of its profiles has no finished record: an interrupted
 *                run left it empty or unchecked, a gate failure could not be deleted, or it was made by
 *                hand. Never skipped silently, never deleted here.
 *   pending    - to create
 * @param {Map<string,string[]>|Set<string>} existing idsByName(...) (a Set of names is accepted: then
 *        every existing name counts as finished - the old name-only behaviour)
 */
export function splitPending(prepared, existing, { allowDuplicateNames = false, finished = null } = {}) {
  const pending = [];
  const skipped = [];
  const incomplete = [];
  for (const p of prepared) {
    const ids = existing instanceof Map ? existing.get(p.record.name) : (existing.has(p.record.name) ? [] : undefined);
    if (allowDuplicateNames || ids === undefined) pending.push({ ...p, attempt: 0 });
    else if (!finished || ids.every((id) => finished.has(id))) skipped.push(p);
    else incomplete.push(p);
  }
  return { pending, skipped, incomplete };
}

/** The create-browser body of an EMPTY profile for a row (no data fields). */
export function emptyCreateBody(task, groupId, fpOverrides = {}) {
  return {
    name: task.record.name,
    group_id: groupId,
    ...(task.record.remark ? { remark: task.record.remark } : {}),
    ...task.proxy,
    fingerprint_config: { ...fpOverrides },
  };
}

/** The data fields of a row, written only after the gate passed. Empty object when the row has none. */
export function fillFields(record) {
  const f = {};
  if (record.tabs?.length) f.tabs = record.tabs;
  if (record.cookie) f.cookie = record.cookie;
  if (record.platform) f.platform = record.platform;
  if (record.username) f.username = record.username;
  if (record.password) f.password = record.password;
  if (record.fakey) f.fakey = record.fakey;
  return f;
}

/** The languages of a row: the run's explicit list, else (by its langVariant) a list of the row's own country, else of the run's --country. */
export function languagesForRow(record, { country, languages } = {}) {
  try {
    return languagesForNewProfile({ languages, country: record.countrycode || country, variant: record.langVariant ?? 0 });
  } catch (err) {
    err.message = `row ${record.rowNumber} (${record.name}): ${err.message}`;
    throw err;
  }
}

/**
 * Open a profile hidden (or shown), probe it on the local page, read the running kernel and (where the host
 * allows it) its seeds and launch switches, close.
 * A pinned profile is opened WITHOUT passing launch args: the ones stored on it must be enough, because that
 * is how it will be opened later. A 'none' profile opened hidden gets a window size and the host's screen.
 * @param {string[]|null} [options.launchArgs] the launch args stored on the profile (createProfile's launch_args)
 * @param {string[]|null} [options.openArgs] measurements: exactly these launch args at open ([] = none)
 * @param {boolean} [options.settings] also read the launch settings (`launch`, or null and `launchProblem`)
 * @returns {Promise<{probe:object, gate:object, kernel:string, seeds:object|null, switches:object|null, launch?:object|null, launchProblem?:string}>}
 */
export async function measureProfile(ads, profileId, { url, os, headless = true, index = 0, hostScreen = null, launchArgs = null, openArgs = null, settings = false }) {
  const open = { ...GATE_OPEN, headless: headless ? '1' : '0' };
  if (openArgs) {
    if (openArgs.length) open.launch_args = openArgs;
  } else if (headless && !launchArgs?.length) {
    open.launch_args = [`--window-size=${hiddenWindowSize(index, hostScreen)}`];
    if (hostScreen) open.launch_args.unshift(screenInfoArg(hostScreen));
  }
  const expr = `(async () => ({ probe: await ${FINGERPRINT_PROBE}, gate: await ${GATE_PROBE} }))()`;
  return ads.withProfile(profileId, async ({ ws }) => {
    const proc = HOST_TRAITS[os].seeds ? await ads.readBrowserProcess(profileId) : null;
    // settings: also the launch settings, for a first save that reuses this open (exportProfile's `measured`). Read
    // apart and never fatal here: a profile is not failed for what only the save needs.
    let launch;
    if (settings) {
      launch = await ads.readBrowserProcess(profileId, { settings: true })
        .then((r) => ({ launch: r.launch ?? null }), (err) => ({ launch: null, launchProblem: String(err?.message ?? err).split('\n')[0].slice(0, 200) }));
    }
    const cdp = await connectCdp(ws);
    let kernel;
    try {
      kernel = String((await cdp.send('Browser.getVersion')).product ?? '').replace(/^.*\//, '');
    } finally {
      cdp.close();
    }
    const v = await evaluateInNewTab(ws, expr, { url });
    rememberHostGpuFamily(os, v?.gate, profileId);
    return { ...v, kernel, seeds: proc?.seeds ?? null, switches: proc?.switches ?? null, ...(launch ?? {}) };
  }, open);
}

/**
 * The real adapter's capabilities do not depend on the profile, so every Windows measurement on a Windows host tells
 * which GPU family this computer's profiles run on (host-gpu-family.js); new profiles then draw only that family.
 * Never fails a measurement.
 */
function rememberHostGpuFamily(os, gate, profileId) {
  try {
    if (os !== 'windows' || detectHostOs() !== 'windows') return;
    learnHostGpuFamily(gate, GPU_FAMILY_CAPS, { profileId });
  } catch {
    // a full disk or a read-only data/ must not fail the gate
  }
}

/** This computer's GPU chip where the OS rules compare it; null when it cannot be read (the check then fails). */
function chipOfHost(os) {
  if (!GATE_RULES[os]?.hostChipRequired) return null;
  try {
    return hostGpuChip();
  } catch {
    return null;
  }
}

/** This computer's displays where the OS rules compare a shown window with them; null when not needed or unreadable. */
function displaysOfHost(os, headless) {
  if (headless !== false || !GATE_RULES[os]?.shownScreenFromHost) return null;
  try {
    return readHostDisplays();
  } catch {
    return null;
  }
}

/** This computer's monitor layout where a new profile of this machine must declare it; null when not needed. */
function layoutOfHost(os, preset) {
  if (!GATE_RULES[os]?.hostLayoutRequired || preset?.form !== 'desktop') return null;
  try {
    return readHostMonitors();
  } catch (err) {
    return { unreadable: String(err.message).split('\n')[0].slice(0, 120) };
  }
}

/**
 * Run the gate for one measured profile.
 * @param {object} args { os, measured (measureProfile), created (createProfile's result), preset,
 *        allowedVersions, seen, headless, noise (boolean: true = batch, false = clean), noiseMode ('middle'|'batch'|'clean'; wins over noise), noiseFields ({canvas, webgl_image, client_rects[, audio]} '0'/'1', read from created.fingerprint_config by the caller; wins over both), hostScreen, hostChip (default: measured on this computer where
 *        the host's rules compare it) }
 * @returns verifyProfile's result plus the profile's identity
 */
export function judge(args) {
  const { os, measured, created, preset, allowedVersions, seen, headless, noise, noiseMode, noiseFields, hostScreen, hostChip = chipOfHost(os), hostDisplays = displaysOfHost(os, headless) } = args;
  // Default: this computer's, but none when the caller describes another computer by its chip.
  const hostLayout = args.hostLayout !== undefined ? args.hostLayout : args.hostChip === undefined ? layoutOfHost(os, preset) : null;
  const { probe, gate, kernel, seeds, switches } = measured ?? {};
  const result = verifyProfile({
    os, probe, gate, kernel, seeds, switches, preset, allowedVersions, seen, headless, noise, noiseMode, noiseFields, hostScreen, hostChip, hostDisplays, hostLayout,
    chromeVersion: created?.chrome_version, languages: created?.languages, country: created?.country,
    screenResolution: created?.screen_resolution, launchArgs: created?.launch_args,
  });
  return { ...result, identity: identityOf({ os, probe, gate, seeds }) };
}
