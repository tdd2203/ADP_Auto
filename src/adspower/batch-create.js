// Batch creation of NEW profiles with a verify gate — the pure parts and the per-profile steps.
// The command-line driver is scripts/adspower-batch-create.mjs.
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
import { generateHardwarePlan, presetsForOs, languagesForCountry } from './hardware-presets.js';
import { buildProxyPayload } from './template.js';
import { evaluateInNewTab } from './cdp.js';
import { FINGERPRINT_PROBE } from './fingerprint-probe.js';
import { GATE_PROBE } from './gate-probe.js';
import { verifyProfile, identityOf } from './fingerprint-verify.js';
import { screenInfoArg } from './host-screen.js';

export const NOISE_MODES = ['batch', 'clean'];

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
 * fingerprint_config overrides for a noise mode. 'batch' = the new-profile defaults (noise ON).
 * 'clean' (canvas / WebGL image / clientRects noise OFF, audio ON) shows the HOST's own canvas and
 * WebGL-image hashes on every profile, so it is allowed only on macOS, where the reference measured it
 * for small batches; on Windows the owner's rule is noise ON, and 'clean' is refused.
 */
export function noiseOverrides(noiseMode, os) {
  if (!NOISE_MODES.includes(noiseMode)) throw new Error(`unknown noise mode ${JSON.stringify(noiseMode)} (use batch or clean)`);
  if (noiseMode === 'batch') return {};
  if (os !== 'mac') {
    const err = new Error("noise mode 'clean' is refused on Windows: with canvas / WebGL-image noise off every profile shows this PC's own hashes (owner rule: noise ON)");
    err.code = 'CLEAN_REFUSED';
    throw err;
  }
  return { canvas: '0', webgl_image: '0', client_rects: '0' };
}

/**
 * Attach a proxy payload and one planned machine to every record. Throws on the first bad row, before
 * anything is created (a row without a proxy is an error, see template.js).
 * @returns {{record:object, proxy:object, preset:object, index:number}[]}
 */
export function planBatch(records, os, { random = Math.random } = {}) {
  if (!records.length) return [];
  const plan = generateHardwarePlan(records.length, { presets: presetsForOs(os), random });
  return records.map((record, index) => ({ record, proxy: buildProxyPayload(record), preset: plan[index], index }));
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
    if (it.identity?.canvas != null) seen.canvas.add(it.identity.canvas);
    if (it.identity?.audio != null) seen.audio.add(it.identity.audio);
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

/** The clean languages to pin for a row: the row's own country code, else the run's --country. */
export function languagesForRow(record, country) {
  return languagesForCountry(record.countrycode || country || '') ?? null;
}

/**
 * Open a profile hidden (or shown), probe it on the local page, read its noise seeds on Windows, close.
 * @returns {Promise<{probe:object, gate:object, seeds:object|null}>}
 */
export async function measureProfile(ads, profileId, { url, os, headless = true, index = 0, hostScreen = null }) {
  const open = { ...GATE_OPEN, headless: headless ? '1' : '0' };
  // Hidden opens get a comfortable window size (reference: otherwise the first visible open is 800x600);
  // on Windows also the host's real screen, so hidden and visible opens report the same one (host-screen.js).
  if (headless) {
    open.launch_args = [`--window-size=${hiddenWindowSize(index, hostScreen)}`];
    if (os === 'windows' && hostScreen) open.launch_args.unshift(screenInfoArg(hostScreen));
  }
  const expr = `(async () => ({ probe: await ${FINGERPRINT_PROBE}, gate: await ${GATE_PROBE} }))()`;
  return ads.withProfile(profileId, async ({ ws }) => {
    const seeds = os === 'windows' ? await ads.readNoiseSeeds(profileId) : null;
    const v = await evaluateInNewTab(ws, expr, { url });
    return { ...v, seeds };
  }, open);
}

/** Run the gate for one measured profile. Returns verifyProfile's result plus the profile's identity. */
export function judge({ os, measured, task, chromeVersion, seen, headless, noise, screenResolution, languages, hostScreen }) {
  // No measurement is a failure, never a pass on the few checks that need no gate data.
  if (!measured?.probe || typeof measured.probe !== 'object' || !measured?.gate || typeof measured.gate !== 'object') {
    return { ok: false, fails: ['noMeasurement(the probe returned no data)'], checks: [], identity: { canvas: null, audio: null } };
  }
  const result = verifyProfile({
    os, probe: measured.probe, gate: measured.gate, seeds: measured.seeds, preset: task.preset,
    chromeVersion, seen, headless, noise, screenResolution, languages, hostScreen,
  });
  return { ...result, identity: identityOf({ os, probe: measured.probe, gate: measured.gate, seeds: measured.seeds }) };
}
