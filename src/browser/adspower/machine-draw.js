// Which machine, macOS version, monitor and build a NEW profile gets. Where the host's traits say ratioDraw (macOS),
// all follow their weights by the same rule as the Chrome versions (kernel.js shareStatus): random order, but never
// more than about 1.5 profiles off the share. The machine is drawn first, then within that machine's own history the
// OS version, the screen (where its screens have shares) and the build (where the version has shares). Elsewhere (history null) the machine stays an independent weighted draw (pickPreset).
//
// The ledger (<kernel ledger>.machines.jsonl, next to the kernel ledger) holds one line per created profile. Only lines drawn
// from the same keys and weights count: changing the table or the saved choices starts a new count. As for the
// kernel, TEST profiles are drawn but not recorded.
import fs from 'node:fs';
import path from 'node:path';
import { pickByShare } from './kernel.js';
import { onDisk } from './kernel-settings.js';
import { pickPreset } from './hardware-presets.js';

export const machineLedgerFile = (kernelLedgerFile) => `${kernelLedgerFile.replace(/\.jsonl$/, '')}.machines.jsonl`;

/** @returns {object[]} the ledger's entries, oldest first; a torn line is skipped */
export function readMachineLedger(file) {
  if (!fs.existsSync(file)) return [];
  return onDisk(file, () => fs.readFileSync(file, 'utf8'), 'đọc').split('\n').flatMap((line) => {
    try {
      return line.trim() ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });
}

export function appendMachineLedger(file, entry) {
  onDisk(file, () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  });
}

const signature = (rows) => rows.map((r) => `${r.version}=${r.weight}`).sort().join('|');

/**
 * Pure apart from `random`.
 * @param {object} args
 * @param {object[]} args.pool      the presets with their weights (hardware-presets.js)
 * @param {object} [args.forced]    a machine the caller named: used, and counted like a drawn one
 * @param {object} [args.fp]        the caller's fingerprint_config: what is named there is not drawn
 * @param {string[]} [args.screens] the saved choice of screens ("3840x2160"): the screen is drawn among them
 * @param {object[]|null} args.history the ledger's entries; null: no ratio draw on this host
 * @param {() => number} [args.random]
 * @returns {{preset:object, record:object|null}} preset: the one to plan with (ua_system_version, screens and
 *   platform_versions narrowed to what was drawn); record: what to append to the ledger once the profile exists
 */
export function chooseMachine({ pool, forced, fp = {}, screens, history, random = Math.random }) {
  if (!history) return { preset: forced ?? pickPreset(pool, random), record: null };
  const rows = pool.filter((p) => p.weight > 0).map((p) => ({ version: p.key, weight: p.weight }));
  if (!forced && !rows.length) pickPreset(pool, random); // throws: nothing to draw
  const among = signature(rows);
  const key = forced?.key ?? pickByShare(rows, history.filter((e) => e.among === among).map((e) => e.preset), random);
  let preset = forced ?? pool.find((p) => p.key === key);
  const record = { preset: preset.key, among };
  const mine = history.filter((e) => e.preset === preset.key);
  /** One of `choices` ({version, weight}) by ratio among this machine's lines of the same choices; recorded as `field`. */
  const draw = (field, choices) => {
    const mix = signature(choices);
    record[field] = pickByShare(choices, mine.filter((e) => e[`${field}sAmong`] === mix).map((e) => e[field]), random);
    record[`${field}sAmong`] = mix;
    return record[field];
  };
  const namedSystem = fp.ua || fp.random_ua?.ua_system_version || fp.client_hints?.platform_version;
  if (!namedSystem && preset.system_weights) {
    const system = draw('system', preset.ua_system_version.map((s) => ({ version: s, weight: preset.system_weights[s] })));
    preset = { ...preset, ua_system_version: [system] };
  }
  const named = (s) => `${s.width}x${s.height}`;
  // A caller who pins screen_resolution gets no --screen-info: nothing to draw then.
  const offered = (fp.screen_resolution ?? 'none') === 'none' ? (preset.screens ?? []).filter((s) => s.share && (!screens || screens.includes(named(s)))) : [];
  if (offered.length) {
    const screen = draw('screen', offered.map((s) => ({ version: named(s), weight: s.share })));
    preset = { ...preset, screens: preset.screens.filter((s) => named(s) === screen) };
  }
  const builds = record.system && preset.build_weights?.[record.system];
  if (builds) {
    const build = draw('build', Object.entries(builds).map(([version, weight]) => ({ version, weight })));
    preset = { ...preset, platform_versions: [build] };
  }
  return { preset, record };
}
