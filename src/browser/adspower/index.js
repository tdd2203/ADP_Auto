// Thin wrapper around the `ads` CLI (adspower-browser). Node 24, ESM, no dependencies.
// Usage:
//   import { AdsPower } from './src/browser/adspower/index.js';
//   const ads = new AdsPower();            // reads ADS_PORT / ADS_API_KEY from .env
//   const { ws } = await ads.openProfile(id);
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, PROJECT_ROOT } from './config.js';
import { runCli, AdsCliError } from './runner.js';
import { createLimiter } from './limiter.js';
import { requestedChromeVersion, pickByShare, shareStatus, isChromeDownloaded, KernelVersionError } from './kernel.js';
import {
  readKernelSettings, writeKernelSettings, validateKernelVersions, readLedgerVersions, appendLedger, withFileLock,
} from './kernel-settings.js';
import { readBrowserProcess, readSeedsFromProcess, seedsForWrite } from './noise.js';
import { clientHintsForWrite } from './client-hints.js';
import { languagesForWrite, languagesForNewProfile, variantForName } from './languages.js';
import { presetsForOs } from './hardware-presets.js';
import { chooseMachine, machineLedgerFile, readMachineLedger, appendMachineLedger } from './machine-draw.js';
import { DEFAULT_GROUP_ID, FRESH_FORBIDDEN, planNewProfile, createFingerprint, pinUserAgentBuild, newProfileLanguageFields } from './new-profile-plan.js';
import { newProfileVersions } from './fingerprint-verify.js';
import { appliedItems } from './create-preview.js';
import { detectHostOs, assertHostOs, HOST_TRAITS, kernelBuild, hostGpuChip, hostMonitors, macHostScreenPreset, macUiLanguageArgs, browserProcessCommandLine } from '../../platform/index.js';

import { proxyCountry, proxyCountries, measureProfileCountry, keepProfileCountries } from './proxy-country.js';
import { PROBE_PREFIX, ProbeRegistry, assertEmptyProbeBody, paramsOf, namedEntries, filledDataFields, showsAnOpen, probeProxyCountry, probeUnmeasuredProxies, listProbeOrphans } from './proxy-probe.js';
import { BIN_CHANGERS, binChanged } from './recycle-bin.js';
import { isGateOpen, sameRemark } from './fresh-profile.js';
import { markedUnchecked } from './gate-mark.js';
import { thisHostOnlyLine, withHostOnlyLine } from './host-only-remark.js';
import { writeLightAppearance, AppearanceError } from './appearance.js';
import { assertProxyComplete, readProxyConfig, withholdProxySecrets } from './profile-secrets.js';
import { PROCESS_HOLDS, ProxyBookError, inTurn, addProxies, listProxies, renameProxy, setProxyTags, setProxyNote, deleteProxies, proxyLines, proxyTags, pickFreeProxies, releaseProxies, changeProfileProxy, setProxyTagsMany, changeProfileProxies } from './proxy-book.js';
import { readNewProfileSettings, writeNewProfileSettings, resetNewProfileSettings, validateOverrides, applySettings, settingsPool, chosenLanguageLists } from './new-profile-settings.js';
export { AdsCliError, KernelVersionError };
export { clientHintsFromUaData, CLIENT_HINT_FIELDS, REQUIRED_CLIENT_HINTS } from './client-hints.js';
export { LANGUAGE_FIELDS, COUNTRY_LANGUAGES, COUNTRY_LANGUAGE_LISTS, languagesForCountry, languagesForNewProfile } from './languages.js';
export { WINDOWS_PRESETS, MAC_PRESETS, presetsForOs, windowsPresetsForVendor, hostWindowsGpuFamily, pickPreset, generateHardwarePlan, applyHardwarePreset, pickScreenResolution, screenLaunchArgs } from './hardware-presets.js';
export { newProfileFingerprint } from './new-profile-defaults.js';
export { detectHostOs, HOST_OS_LABEL } from '../../platform/index.js';
export { PROJECT_ROOT } from './config.js';
export { chromeMajorOfUA, requestedChromeVersion } from './kernel.js';
export { hostOnlyLine, thisHostOnlyLine, withHostOnlyLine } from './host-only-remark.js';
export { DEFAULT_KERNEL_VERSIONS } from './kernel-settings.js';
export { ProxyCountryError, PROXY_COUNTRY_MAX_AGE_MS } from './proxy-country.js';
export { SettingsError } from './new-profile-settings.js';
export { AppearanceError };
export { ProbeError, PROBE_PREFIX, isProbeName } from './proxy-probe.js';
export { ProxyBookError };
export { TRASH_CACHE_MS, showsProxy } from './recycle-bin.js';
export { assertProxyComplete, PROXY_WITHHELD_MARK } from './profile-secrets.js';
export { ProxyHolds, HOLD_MS, NAME_MAX, TAG_MAX, TAGS_MAX, NOTE_MAX, DELETE_MAX, LIST_MAX, LINES_MAX, CHANGE_MAX, SNAPSHOT_MAX_AGE_MS, ADD_BUDGET_MS } from './proxy-book.js';
export { parseProxyLines, PROXY_TYPES } from './proxy-input.js';
export { detectProxyType, isLocalAddress, localCheck, DETECT_TIMEOUT_MS } from './proxy-detect.js';

/** Every profile created by our own tests starts with this name. Scripts refuse to delete anything else. */
export const TEST_PREFIX = 'TEST-auto-xoa-duoc';

// Endpoints AdsPower limits to 1 request/second regardless of plan.
const SLOW_COMMANDS = new Set(['get-browser-list', 'get-group-list', 'get-proxy-list', 'get-recycle-bin-list', 'get-profile-cookies', 'download-kernel']);
const RATE_LIMIT_MSG = /too many request|rate limit|频繁/i;
const KERNEL_LIST_TTL_MS = 10 * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Only createProfile's own settings writes and the gate's own open carry this: any other write ends "fresh". */
const KEEPS_FRESH = Symbol('keeps a fresh profile fresh');
// Commands that leave a fresh profile as it was. create-browser makes another profile.
const leavesFresh = (command) => command.startsWith('get-') || ['check-status', 'close-browser', 'delete-browser', 'create-browser'].includes(command);

function refuseDelete(why) {
  const err = new Error(`Refusing to delete: ${why}`);
  err.code = 'DELETE_REFUSED';
  return err;
}

/**
 * Retire delete: the bundle must be on disk under data/bundles/, be this profile's, not already used
 * for a delete (no deleted_at), and have its browser-data backup folder.
 */
function checkRetireBundle(ids, retire) {
  if (ids.length !== 1) throw refuseDelete(`retire deletes exactly one profile, got ${ids.length}`);
  const [id] = ids;
  const file = retire?.bundleFile;
  if (typeof file !== 'string' || !file) throw refuseDelete('retire needs { bundleFile }');
  const bundleDir = path.join(PROJECT_ROOT, 'data', 'bundles') + path.sep;
  const abs = path.resolve(PROJECT_ROOT, file);
  // Messages name the file, never its full path.
  const shown = `data/bundles/${path.basename(abs)}`;
  if (!abs.toLowerCase().startsWith(bundleDir.toLowerCase())) throw refuseDelete(`retire bundle is not under data/bundles/: ${path.basename(abs)}`);
  if (!fs.existsSync(abs)) throw refuseDelete(`retire bundle not found: ${shown}`);
  let bundle;
  try {
    bundle = JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch {
    throw refuseDelete(`retire bundle is not valid JSON: ${shown}`);
  }
  if (bundle?.source?.profile_id !== id) throw refuseDelete(`retire bundle ${shown} is for ${bundle?.source?.profile_id ?? '(none)'}, not ${id}`);
  if (bundle.deleted_at) throw refuseDelete(`retire bundle ${shown} was already used for a delete (deleted_at ${bundle.deleted_at}): retire saves a new bundle each time`);
  const backup = bundle?.cache?.backup_dir && path.resolve(PROJECT_ROOT, bundle.cache.backup_dir);
  if (!backup || !fs.existsSync(backup)) throw refuseDelete(`retire bundle ${shown} has no browser-data backup on disk`);
}

/** Why moveProfile did not move: .code is one of the PROFILE_* / INVALID_* codes listed at the method. */
export class ProfileMoveError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ProfileMoveError';
    this.code = code;
    Object.assign(this, details);
  }
}

// Nothing the CLI printed is copied into a move error (it can echo parameters): only which known kind of failure it was.
function moveFailureKind(err) {
  const said = String(err?.apiMessage ?? '');
  if (err?.timedOut) return ': quá thời gian chờ, AdsPower có thể đã làm xong';
  if (/api[- ]?key/i.test(said)) return ': API key không khớp tài khoản';
  return RATE_LIMIT_MSG.test(said) ? ': gọi quá nhanh' : '';
}

/** Why trashProfiles sent no delete at all: .code is listed at the method. */
export class ProfileTrashError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ProfileTrashError';
    this.code = code;
  }
}

/** Most profiles one trashProfiles call takes. */
export const TRASH_MAX = 50;

// The same, for a call that wrote nothing: a timeout cannot have "done it anyway".
const readFailureKind = (err) => (err?.timedOut ? ': quá thời gian chờ' : moveFailureKind(err));

export class AdsPower {
  /** profile_id -> { name, remark, account, profileNo, gateOpens }: created EMPTY by this process, not written to (rule 1). */
  #fresh = new Map();

  /** profile_id -> warning line, for a profile this process created that still waits for its first remark write. */
  #hostOnly = new Map();

  /** Probe profiles (proxy-probe.js) this process created to measure a proxy's country (rule 1, second exception). */
  #probes = new ProbeRegistry();

  /** @param {Partial<ReturnType<typeof loadConfig>> & {account?:'real'|'test', kernelBuild?:(version:string)=>string|null}} [options]
   *  kernelBuild: full build of a downloaded kernel (default: read from AdsPower's folder; unit tests replace it)
   *  hostChip: this computer's GPU chip for the new-profile settings (default: measured; unit tests replace it)
   *  hostForm: its form factor, 'desktop' | 'laptop' | null, for the draw of a new profile (same)
   *  hostMonitors: reads its monitor layout (macos.js hostMonitors) for a new desktop Mac profile; null = none.
   *  Default: this computer's, but none when hostChip, hostForm or createProfile's os describe another computer
   *  clock: milliseconds for the age of the kept recycle-bin reading; unit tests replace it */
  constructor(options = {}) {
    this.cfg = loadConfig(options);
    // Which account un-classified calls use: 'real' (ADS_API_KEY) by default, 'test' (ADS_TEST_API_KEY)
    // when asked for (option `account`, or ADS_DEFAULT_ACCOUNT=test). createProfile/delete pick their
    // own account from the operation and override this.
    this.account = this.cfg.defaultAccount;
    this.kernelBuild = options.kernelBuild ?? kernelBuild;
    this.hostChip = options.hostChip;
    this.hostForm = options.hostForm;
    this.hostMonitors = options.hostMonitors;
    this.schedule = createLimiter(this.cfg);
    this.proxyHolds = options.proxyHolds ?? PROCESS_HOLDS; // proxy-book.js
    this.clock = options.clock ?? (() => performance.now()); // age of the kept recycle-bin reading (unit tests)
    this.resolveHost = options.resolveHost; // name lookup of a proxy host (unit tests); default: the system's
  }

  /**
   * The API key for an account, or a clear error naming the env var when it is empty.
   * @param {'real'|'test'} account
   */
  #keyFor(account) {
    const key = account === 'test' ? this.cfg.testApiKey : this.cfg.apiKey;
    if (!key) {
      const env = account === 'test' ? 'ADS_TEST_API_KEY' : 'ADS_API_KEY';
      throw new Error(`${env} is empty: this operation needs the ${account === 'test' ? 'TEST' : 'real'} AdsPower account key. Set ${env} in .env.`);
    }
    return key;
  }

  /**
   * Run any `ads` command through the rate-limited queue, keyed for `account`. Returns parsed JSON (or text).
   * @param {'real'|'test'} [options.account] defaults to this.account (the instance default)
   */
  async call(command, params, { account = this.account, [KEEPS_FRESH]: keepsFresh = false } = {}) {
    // check-status needs no key (it only pings the Local API); everything else is keyed per account.
    const key = command === 'check-status' ? (this.cfg.apiKey || this.cfg.testApiKey || '') : this.#keyFor(account);
    const cfg = key === this.cfg.apiKey ? this.cfg : { ...this.cfg, apiKey: key };
    const body = command === 'create-browser' ? paramsOf(params) : null;
    if (String(body?.name ?? '').startsWith(PROBE_PREFIX)) assertEmptyProbeBody(body);
    // A copy of a withheld proxy config would write the proxy without its password.
    if (command === 'create-browser' || command === 'update-browser') assertProxyComplete(paramsOf(params)?.user_proxy_config);
    const done = this.#probes.note(command, params); // an open or a write of a probe, counted once whatever the retries
    // A write or an open of a fresh profile through any road ends its freshness, before it is sent.
    if (!keepsFresh && this.#fresh.size && params && !leavesFresh(command)) {
      for (const entry of namedEntries(params, (id) => this.#fresh.get(id), () => this.#fresh.values())) this.#fresh.delete(entry.profileId);
    }
    const changesBin = BIN_CHANGERS.has(command);
    if (changesBin) binChanged(cfg.port);
    let failed = true;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const out = await this.schedule(SLOW_COMMANDS.has(command), () => runCli(cfg, command, params));
          failed = false;
          return out;
        } catch (err) {
          if (attempt < 2 && err instanceof AdsCliError && RATE_LIMIT_MSG.test(err.apiMessage)) {
            await sleep(1500 * (attempt + 1));
            continue;
          }
          throw err;
        }
      }
    } finally {
      done?.(failed);
      if (changesBin) binChanged(cfg.port); // also after a failure: AdsPower may have done it
    }
  }

  // ---- account (two keys, one port) -----------------------------------------

  /**
   * Which AdsPower account is logged in right now, by trying a keyed call with each key in turn.
   * Two accounts share the Local API port; only one is logged in at a time, and the other account's
   * key returns "API Key mismatch" (memory two-api-keys-same-port).
   * @returns {Promise<'real'|'test'|null>} null when neither key answers (API down, both empty, ...)
   */
  async activeAccount() {
    for (const account of ['real', 'test']) {
      const key = account === 'test' ? this.cfg.testApiKey : this.cfg.apiKey;
      if (!key) continue;
      if (await this.#accountKeyWorks(account)) return account;
    }
    return null;
  }

  /**
   * Throw unless `account` is the one logged into AdsPower. A keyed probe is expected to return code 0;
   * "API Key mismatch" means the other account is active (or the key is wrong). Called before any mutate.
   * @param {'real'|'test'} account
   */
  async assertAccount(account) {
    this.#keyFor(account); // empty key -> clear error naming the env var
    if (await this.#accountKeyWorks(account)) return account;
    const env = account === 'test' ? 'ADS_TEST_API_KEY' : 'ADS_API_KEY';
    throw new Error(
      `AdsPower account mismatch: this operation needs the ${account === 'test' ? 'TEST' : 'real'} account ` +
      `(${env}), but that key is not the one logged into AdsPower right now (API Key mismatch). ` +
      `Switch to the ${account === 'test' ? 'TEST' : 'real'} account in AdsPower, then retry.`,
    );
  }

  /** One lightweight keyed call (get-opened-browser); true on code 0, false on "API Key mismatch". */
  async #accountKeyWorks(account) {
    try {
      await this.call('get-opened-browser', undefined, { account });
      return true;
    } catch (err) {
      if (err instanceof AdsCliError && /api[- ]?key mismatch|不匹配/i.test(err.apiMessage)) return false;
      throw err; // a different failure (API down, bad request) is not an account answer
    }
  }

  // ---- status ---------------------------------------------------------------

  /** @returns {Promise<boolean>} true when the Local API answers code 0; false when unreachable */
  async status() {
    try {
      const res = await this.call('check-status');
      return res?.code === 0;
    } catch (err) {
      if (err instanceof AdsCliError) return false;
      throw err;
    }
  }

  // ---- listing --------------------------------------------------------------

  /**
   * All profiles matching the filters, across every page (200 per page).
   * @param {object} [filters] group_id, name, name_filter, tag_ids, profile_id[], profile_no[], sort_type, sort_order
   */
  async listProfiles(filters = {}, { account } = {}) {
    const limit = 200;
    const all = [];
    for (let page = 1; ; page++) {
      const data = await this.call('get-browser-list', { ...filters, page, limit }, { account });
      const list = data?.list ?? [];
      all.push(...list);
      const totalPages = Number(data?.total_pages ?? 0);
      if (list.length < limit || (totalPages && page >= totalPages)) break;
    }
    return all;
  }

  /** All groups, across every page (100 per page). */
  async listGroups(filters = {}) {
    const pageSize = 100;
    const all = [];
    for (let page = 1; ; page++) {
      const data = await this.call('get-group-list', { ...filters, page, page_size: pageSize });
      const list = data?.list ?? [];
      all.push(...list);
      if (list.length < pageSize) break;
    }
    return all;
  }

  // ---- new-profile settings (new-profile-settings.js) -----------------------

  #settingsContext(os, described = os !== undefined) {
    const hostOs = assertHostOs(os ?? detectHostOs());
    // The monitors a new desktop Mac profile would declare: the same rule as planMachine below.
    const monitors = this.hostMonitors !== undefined ? this.hostMonitors
      : described || this.hostChip !== undefined || this.hostForm !== undefined || hostOs !== 'mac' ? null : hostMonitors;
    // hostGpuChip runs a system command once per process and remembers the answer (src/platform/macos.js).
    return { os: hostOs, hostChip: this.hostChip !== undefined ? this.hostChip : (hostOs === 'mac' ? hostGpuChip() : null), hostForm: this.hostForm, hostLayout: monitors?.() ?? null };
  }

  /** @returns {{overrides:object, updated_at:string|null, file:string}} throws SETTINGS_BROKEN on a damaged file */
  getNewProfileSettings() {
    return { ...readNewProfileSettings(this.cfg.newProfileSettingsFile), file: this.cfg.newProfileSettingsFile };
  }

  /** Change settings (null: back to the default). Throws SettingsError and writes nothing when anything is refused. */
  async setNewProfileSettings(patch, { os } = {}) {
    const saved = await writeNewProfileSettings(this.cfg.newProfileSettingsFile, patch, this.#settingsContext(os));
    return { ...saved, file: this.cfg.newProfileSettingsFile };
  }

  /** Back to the defaults: the keys given, or everything (also a damaged file). Dropping the machine choice makes the screens follow. */
  async resetNewProfileSettings(keys, { os } = {}) {
    const ctx = keys == null ? undefined : this.#settingsContext(os);
    return { ...await resetNewProfileSettings(this.cfg.newProfileSettingsFile, keys, undefined, ctx), file: this.cfg.newProfileSettingsFile };
  }

  // ---- proxy country (proxy-country.js) -------------------------------------

  /** Country of a saved proxy's exit IP from what AdsPower records, or ProxyCountryError. Read-only. */
  proxyCountry(proxyId, options) { return proxyCountry(this, proxyId, options); }

  /** The same for many saved proxies at once: Map id -> result or { error, message }. */
  proxyCountries(options) { return proxyCountries(this, options); }

  /** Open a profile without ip_country, with AdsPower's proxy detection, read the country, close. */
  measureProfileCountry(profileId, options) { return measureProfileCountry(this, profileId, options); }

  /** Before profiles are deleted: keep the country AdsPower recorded on them for their saved proxy (proxy-country.js). */
  keepProfileCountries(profiles, options) { return keepProfileCountries(this, profiles, options); }

  /**
   * A saved proxy's country, measured through an empty PROBE profile when nothing is known: created, opened once,
   * read, deleted (rule 1, second exception). Needs one free slot. Throws ProbeError / ProxyCountryError.
   */
  probeProxyCountry(proxyId, options) { return probeProxyCountry(this, this.#probes, proxyId, options); }

  /** The same for every unmeasured saved proxy (or options.proxyIds), one at a time; options.onProgress per proxy. */
  probeUnmeasuredProxies(options) { return probeUnmeasuredProxies(this, this.#probes, options); }

  /** PROBE profiles still listed. Read-only: never deleted from here. */
  listProbeOrphans() { return listProbeOrphans(this, this.#probes); }

  // ---- saved proxies (proxy-book.js): no method returns a proxy password except proxyLines; only listProxies returns the user

  /** Save pasted proxies (parseProxyLines output); a line without a protocol is detected. Per line: result or error. */
  addProxies(list, options) { return addProxies(this, list, options); }

  /** Every saved proxy: { proxyId, name, type, host, port, country, tags, usedBy, test, user, … }. Read-only. */
  listProxies(options) { return listProxies(this, options); }

  /** Set a saved proxy's name (AdsPower's remark). */
  renameProxy(proxyId, name, options) { return renameProxy(this, proxyId, name, options); }

  /** Replace the person's tags of a saved proxy (data/proxy-meta.json). */
  setProxyTags(proxyId, tags, options) { return setProxyTags(this, proxyId, tags, options); }

  /** Add / remove tags on many saved proxies with one list read and one write; per id `{ok, tags}` or `{ok:false, code}`. */
  setProxyTagsMany(ids, options) { return setProxyTagsMany(this, ids, options); }

  /** Replace the person's note on a saved proxy (data/proxy-meta.json); '' removes it. */
  setProxyNote(proxyId, note, options) { return setProxyNote(this, proxyId, note, options); }

  /** Delete saved proxies that no profile is on and nobody holds; per id what happened. */
  deleteProxies(proxyIds, options) { return deleteProxies(this, proxyIds, options); }

  /**
   * Saved proxies as pasteable lines WITH passwords, for the dashboard's "copy accounts" click only (owner 2026-12-04).
   * No script, job or log may call it or record its output.
   */
  proxyLines(proxyIds, options) { return proxyLines(this, proxyIds, options); }

  /** Every tag some saved proxy carries. */
  proxyTags(options) { return proxyTags(this, options); }

  /** n unused, measured proxies for new profiles, held until createProfile ends, releaseProxies or 15 minutes. */
  pickFreeProxies(n, options) { return pickFreeProxies(this, n, options); }

  /** Give back proxies pickFreeProxies is holding. */
  releaseProxies(proxyIds) { releaseProxies(this, proxyIds); }

  /** Move a closed profile to an unused, measured saved proxy; another country needs acceptCountryChange. */
  changeProfileProxy(profileId, proxyId, options) { return changeProfileProxy(this, profileId, proxyId, options); }

  /** changeProfileProxy for rows [{profileId, proxyId, acceptCountryChange}] with one read of each list; per row `{ok, …}` or `{ok:false, code}`. */
  changeProfileProxies(rows, options) { return changeProfileProxies(this, rows, options); }

  /**
   * ensureGroup under the name the dashboard uses: the group of that name, created when missing.
   * @returns {Promise<{group_id:string, created:boolean}>}  throws ProxyBookError GROUP_NAME_INVALID on an empty name
   */
  createGroup(name) {
    if (typeof name !== 'string' || !name.trim()) return Promise.reject(new ProxyBookError('GROUP_NAME_INVALID', 'Tên nhóm đang trống.'));
    // In turn for the whole process, so two calls of one name cannot make two groups.
    return inTurn(`group ${this.cfg.port}`, () => this.ensureGroup(name));
  }

  /** One profile by id, or null. */
  async getProfile(profileId) {
    const list = await this.listProfiles({ profile_id: [profileId] });
    return list.find((p) => p.profile_id === profileId) ?? null;
  }

  // ---- create / delete ------------------------------------------------------

  /**
   * Create a profile. Default group_id "0" (Ungrouped). There is NO proxy default: pass `proxyid`
   * or `user_proxy_config`. A profile without a proxy browses from this machine's real IP, so
   * `{ proxy_soft: 'no_proxy' }` must be asked for explicitly, and is refused for TEST profiles
   * (use `...ads.testProxy()`).
   *
   * Chrome version (rule 7): UA version and kernel version are made equal, see kernel.js.
   * - Version named (recreate from a bundle, tests): by ONE of these, several only if they agree:
   *     fingerprint_config.browser_kernel_config.version: '156'
   *     fingerprint_config.ua: full UA string ("Chrome/<n>" decides the version)
   *     fingerprint_config.random_ua.ua_version: ['156']
   *   It must be in the kernel list and downloaded; otherwise this throws (rule 7: stop and ask).
   *   Not counted in the quota.
   * - Nothing named (new profile): the version is drawn at random following the shares of the
   *   kernel list (default: 158 only, 155-157 at weight 0), never more than about 1.5 profiles
   *   off its share (see shareStatus in kernel.js). The created profile is recorded in the ledger,
   *   under a lock shared by every process, so the shares hold across callers. TEST* profiles get
   *   a draw too but are not counted.
   * Disagreement, "latest", a version not in the list, or a kernel not downloaded -> throws
   * (KernelVersionError, with .code) before anything is created.
   * Audio noise: fingerprint_config.audio defaults to '1' (on). Pass audio: '0' to turn it off,
   * e.g. when recreating a source whose audio_id was null.
   * Note: when fingerprint_config.random_ua.ua_system_version is missing, the CLI fills it
   * with this computer's OS (e.g. "Windows 11") before calling the API.
   *
   * NEW profiles only (no version named; the recreate path keeps the source's own settings untouched):
   * - one coherent machine of THIS host's OS (hardware-presets.js): GPU, cores, memory together.
   * - every default in new-profile-defaults.js (noise on, webrtc forward, speech_switch 0, pinned screen on
   *   Windows ...). A value the caller set in fingerprint_config always wins.
   * - languages: from options.languages, else one of the lists of options.country (languages.js). Neither known -> throws
   *   (COUNTRY_UNKNOWN) before anything is created: AdsPower's own by-IP list injects fr-FR. Written with the
   *   direct update after create and before the first open, because the CLI drops the fields at create.
   * - screen: launch args are stored on the profile, so any later open uses them, the AdsPower window included
   *   (create-browser does not take them). Windows: pinned screen_resolution + args that keep a SHOWN window
   *   coherent (screenLaunchArgs). Mac: screen_resolution 'none' + a --screen-info of a screen of the preset,
   *   which gives a HIDDEN browser that screen (macScreenLaunchArgs).
   * - Mac only: the UA is pinned to the kernel's full build (so userAgentData reports the build that runs) and
   *   all 7 client hints are written after create (architecture 'arm', a macOS version of the preset).
   * When a step after the create fails, the profile exists: it is attached as err.profile for cleanup.
   * @param {object} [options]
   *   country:   ISO-3166 alpha-2 of the proxy's exit IP, e.g. 'VN'
   *   languages: explicit navigator.languages list (wins over country)
   *   languageVariant: which of the country's lists (a whole number; default: from the name, so a retry gets the same)
   *   kernel:    Chrome version for this NEW profile instead of a draw; only one with a weight above 0 (rule 7). Counted
   *              in the ledger like a drawn one, so later draws make up for it. Not with a named version.
   *   preset:    force one machine (from generateHardwarePlan) instead of a random one
   *   fresh:     the caller promises to create it EMPTY (verify-gate flow), so that a gate failure may delete
   *              it directly (deleteFreshProfiles). Anything that would put data in it is refused.
   *   settings:  null: ignore the saved new-profile settings (a control profile, a measurement). Default: apply them
   *              (new-profile-settings.js). What the caller names (fingerprint_config, preset, languages) still wins.
   *   os:        host OS override, tests only
   * @returns {Promise<{profile_id:string, profile_no:string, chrome_version:string, kernel_pick:'named'|'quota'|'quota-test',
   *   hardware_preset:string|null, host_os:string|null, screen_resolution:string|null, launch_args:string[]|null,
   *   languages:string[]|null, country:string|null, fingerprint_config:object|null, client_hints:object|null,
   *   kernel_build:string|null}>} everything from hardware_preset on is null on the recreate path
   */
  async createProfile(params = {}, options = {}) {
    try {
      return await this.#create(params, options);
    } finally {
      // A pick held for this create is over either way: the lists show from now on whether a profile is on the proxy.
      if (params?.proxyid) this.releaseProxies([params.proxyid]);
    }
  }

  async #create(params, options) {
    const body = { group_id: DEFAULT_GROUP_ID, ...params };
    if (!body.proxyid && !body.user_proxy_config) {
      throw new Error('createProfile: pass proxyid or user_proxy_config (no default: without a proxy the profile uses the real IP)');
    }
    const noProxy = !body.proxyid && (!body.user_proxy_config.proxy_soft || body.user_proxy_config.proxy_soft === 'no_proxy');
    const isTest = String(body.name ?? '').startsWith('TEST');
    if (noProxy && isTest) {
      throw new Error(`createProfile: TEST profile "${body.name}" without a proxy refused. Use a test proxy: { ...ads.testProxy() }`);
    }
    let fp = body.fingerprint_config ?? {};
    const requested = requestedChromeVersion(fp);
    if (options.fresh) {
      const filled = FRESH_FORBIDDEN.filter((k) => body[k] !== undefined && body[k] !== '' && !(Array.isArray(body[k]) && !body[k].length));
      if (filled.length) throw new Error(`createProfile: { fresh: true } profiles must be created empty; remove ${filled.join(', ')} and write them after the gate passes`);
      if (requested.version) throw new Error('createProfile: { fresh: true } is for NEW profiles only, not for a recreate with a named Chrome version');
    }

    if (options.kernel && requested.version) throw new Error('createProfile: options.kernel is for NEW profiles only; this one names its Chrome version already');

    let machine = { hardware_preset: null, host_os: null, screen_resolution: null, launch_args: null, languages: null, country: null, fingerprint_config: null, client_hints: null, kernel_build: null };
    let traits = null; // the host's traits, NEW profiles only
    let planMachine = null; // NEW profiles only: draws the machine and fills fp and machine
    let drawnPreset = null;
    if (!requested.version) {
      const hostOs = assertHostOs(options.os ?? detectHostOs());
      // The person's saved choices (new-profile-settings.js). A damaged file or a choice this host cannot take
      // throws here, before anything is created.
      const chosen = options.settings === null ? {} : readNewProfileSettings(this.cfg.newProfileSettingsFile).overrides;
      const set = Object.keys(chosen).length > 0;
      const ctx = set ? this.#settingsContext(hostOs, Boolean(options.os)) : null;
      if (set) validateOverrides(chosen, ctx);
      const table = presetsForOs(hostOs, set ? ctx : { hostChip: this.hostChip, hostForm: this.hostForm });
      if (options.preset && options.preset.os !== hostOs) throw new Error(`createProfile: preset ${options.preset.key} is a ${options.preset.os} machine but this host is ${hostOs}`);
      const variant = options.languageVariant ?? (body.name ? variantForName(body.name) : crypto.randomInt(1000));
      let languages = languagesForNewProfile({ ...options, variant }); // throws COUNTRY_UNKNOWN
      const lists = options.languages ? null : chosenLanguageLists(chosen, options.country);
      if (lists) languages = lists[variant % lists.length];
      const own = fp;
      traits = HOST_TRAITS[hostOs];
      // Called where the profile is about to be created: under the lock, so the draw sees every earlier one.
      planMachine = () => {
        const history = traits.ratioDraw ? readMachineLedger(machineLedgerFile(this.cfg.kernelLedgerFile)) : null;
        // A desktop Mac declares the monitors it has (read now: they can be plugged in or out).
        const described = options.os || this.hostChip !== undefined || this.hostForm !== undefined;
        const monitors = this.hostMonitors !== undefined ? this.hostMonitors : described ? null : hostMonitors;
        const layout = traits.screen === 'screen-info' && (own.screen_resolution ?? 'none') === 'none' ? monitors?.() ?? null : null;
        const here = (preset) => (preset ? macHostScreenPreset(preset, layout) : preset);
        // The saved choice is applied to the machines as this computer shows them (their screens may be its monitors).
        const drawn = chooseMachine({ pool: settingsPool(chosen, table.map(here)), forced: here(options.preset), fp: own, history, screens: chosen.screens });
        const applied = applySettings(chosen, { preset: drawn.preset, fp: own });
        const plan = planNewProfile({ fp: applied.fp, preset: applied.preset, hostOs, country: options.country });
        drawnPreset = drawn.preset;
        fp = plan.fp;
        const { clientHints } = plan;
        // A Mac profile's stored screen args also carry the UI language a shown window gets (hidden = shown).
        const launchArgs = traits.screen === 'screen-info' && plan.launchArgs ? [...plan.launchArgs, ...macUiLanguageArgs(languages[0])] : plan.launchArgs;
        machine = {
          hardware_preset: drawn.preset.key, host_os: hostOs, languages, country: String(options.country ?? '').trim().toUpperCase() || null, fingerprint_config: fp,
          screen_resolution: fp.screen_resolution, launch_args: launchArgs, client_hints: clientHints, kernel_build: null,
        };
        return drawn.record;
      };
    }

    // TEST profiles go to the TEST account, real profiles to the real account. Confirm that account is
    // the one logged into AdsPower before creating anything (two keys share the port, one active).
    const account = isTest ? 'test' : 'real';
    await this.assertAccount(account);

    // Every new profile says where it may be opened. Not a probe: it is created empty and gone in a minute (rule 1).
    const hostOnly = String(body.name ?? '').startsWith(PROBE_PREFIX) ? null : thisHostOnlyLine(this.hostChip);
    if (hostOnly) body.remark = withHostOnlyLine(body.remark, hostOnly);

    const create = async (version, source) => {
      const settings = readKernelSettings(this.cfg.kernelSettingsFile);
      body.fingerprint_config = createFingerprint(fp, version, settings.versions.map((v) => v.version), source);
      await this.assertChromeKernelDownloaded(version, { account });
      if (traits?.pinBuild) {
        const build = this.kernelBuild(version);
        if (!String(build ?? '').startsWith(`${version}.`)) {
          throw new KernelVersionError(`createProfile: cannot read the full build of the Chrome ${version} kernel (got ${JSON.stringify(build)}): the User-Agent cannot be matched to it.`, { code: 'NO_BUILD', version });
        }
        const pinned = pinUserAgentBuild(body.fingerprint_config, fp, build);
        body.fingerprint_config = pinned.sent;
        machine = { ...machine, kernel_build: build, fingerprint_config: pinned.recorded };
      }
      const result = await this.call('create-browser', body, { account });
      // The gate's verdict is written over the remark: updateProfile puts the warning back under it.
      if (hostOnly && result?.profile_id && (options.fresh || markedUnchecked(body))) this.#hostOnly.set(result.profile_id, hostOnly);
      // Registered here and nowhere later: a write that comes in between must find it, and end it for good.
      if (options.fresh && result?.profile_id) {
        const id = result.profile_id;
        this.#fresh.set(id, { profileId: id, profileNo: String(result.profile_no ?? ''), name: String(body.name ?? ''), remark: String(body.remark ?? ''), account, gateOpens: 0 });
      }
      return result;
    };

    if (requested.version) {
      const created = await create(requested.version, requested.source);
      return { ...created, chrome_version: requested.version, kernel_pick: 'named', ...machine, applied: null };
    }
    // Steps that need the profile to exist. They write settings, not data, so they do not go through the
    // public updateProfile / writeLanguages: those end freshness, and a profile that then failed the gate
    // could never be deleted directly.
    const finish = async (result) => {
      try {
        if (machine.launch_args) {
          await this.call('update-browser', { profile_id: result.profile_id, launch_args: machine.launch_args }, { account, [KEEPS_FRESH]: true });
        }
        const fields = newProfileLanguageFields(machine.languages);
        await this.#directFingerprintUpdate(result.profile_id, fields, 'languages', { account });
        if (machine.client_hints) await this.#directFingerprintUpdate(result.profile_id, { client_hints: machine.client_hints }, 'client hints', { account });
      } catch (err) {
        err.profile = { ...result, applied: null }; // not everything was written
        err.message += ` (profile ${result.profile_id} was created and still exists)`;
        throw err;
      }
      // Everything is written: say what this profile was given (create-preview.js). A fault in the saying must not
      // turn a made profile into a failed create.
      let applied = null;
      try {
        applied = appliedItems({
          os: machine.host_os, preset: drawnPreset, version: result.chrome_version, body, languageFields: newProfileLanguageFields(machine.languages),
          clientHints: machine.client_hints, launchArgs: machine.launch_args, country: machine.country,
        });
      } catch (err) {
        console.warn(`[adspower] createProfile: the list of applied values could not be made: ${err.message}`);
      }
      return { ...result, applied };
    };
    const draw = () => {
      const settings = readKernelSettings(this.cfg.kernelSettingsFile);
      if (options.kernel) {
        const version = String(options.kernel);
        const allowed = newProfileVersions(settings);
        if (!allowed.includes(version)) {
          throw new KernelVersionError(`createProfile: Chrome ${version} has no weight above 0 in the kernel settings (rule 7; allowed for new profiles: ${allowed.join(', ') || 'none'}).`, { code: 'NOT_IN_LIST', version });
        }
        return version;
      }
      return pickByShare(settings.versions, readLedgerVersions(this.cfg.kernelLedgerFile, settings.updated_at));
    };
    if (isTest) {
      planMachine();
      const version = draw();
      const created = await create(version, 'share draw (TEST, not counted)');
      return finish({ ...created, chrome_version: version, kernel_pick: 'quota-test', ...machine });
    }
    let made = null; // set once the profile exists: from then on every failure must name it
    const result = await withFileLock(`${this.cfg.kernelLedgerFile}.lock`, async () => {
      const record = planMachine();
      const version = draw(); // inside the lock: another process may just have created one
      const created = await create(version, 'share draw');
      made = { ...created, chrome_version: version, kernel_pick: 'quota', ...machine, applied: null };
      appendLedger(this.cfg.kernelLedgerFile, { profile_id: created?.profile_id, version });
      if (record) appendMachineLedger(machineLedgerFile(this.cfg.kernelLedgerFile), { profile_id: created?.profile_id, ...record });
      return made;
    }).catch((err) => {
      if (made) {
        err.profile = made;
        err.message += ` (profile ${made.profile_id} was created and still exists)`;
      }
      throw err;
    });
    return finish(result);
  }

  /** Chrome versions rule 7 allows for NEW profiles: the kernel list entries with a weight above 0. */
  newProfileVersions() {
    return newProfileVersions(this.getKernelSettings());
  }

  // ---- kernel list (rule 7) -------------------------------------------------

  /**
   * The kernel list with weights. Defaults (158:1, 155-157:0) until saved once.
   * @returns {{versions:{version:string, weight:number}[], updated_at:string|null, is_default:boolean}}
   */
  getKernelSettings() {
    return readKernelSettings(this.cfg.kernelSettingsFile);
  }

  /**
   * Save the kernel list. Every version must be offered by get-kernel-list and have a whole-number
   * weight, 0 or more (0 = never given to a new profile). A weight above 0 needs a downloaded kernel.
   * At least one weight must be above 0.
   * Saving a different list restarts the quota count.
   * Checked against the list read last, so a save does not wait for the CLI: older than 10 minutes,
   * it is read again in the background. NOT_LISTED / NOT_DOWNLOADED reads it once more before throwing
   * (a kernel may have just been downloaded). Only the first save of a process with no list yet waits.
   * createProfile still checks the download itself.
   * @param {{versions:{version:string, weight:number}[]}} settings
   * @throws {KernelVersionError} .code EMPTY | BAD_VERSION | DUPLICATE | BAD_WEIGHT | ZERO_TOTAL | NOT_LISTED | NOT_DOWNLOADED, .version
   */
  async saveKernelSettings({ versions } = {}) {
    const known = this.kernelCache?.list ?? await this.chromeKernels();
    let clean;
    try {
      clean = validateKernelVersions(versions, known);
      this.chromeKernels().catch(() => {}); // reads only when the list is older than the TTL; not awaited
    } catch (err) {
      if (err.code !== 'NOT_LISTED' && err.code !== 'NOT_DOWNLOADED') throw err;
      clean = validateKernelVersions(versions, await this.chromeKernels({ refresh: true }));
    }
    return writeKernelSettings(this.cfg.kernelSettingsFile, clean);
  }

  /**
   * Where the shares stand (read-only, no API call). The next version is a random draw, so there
   * is no "next"; `chances` says what the next draw can give.
   * @returns {{versions:{version:string, weight:number}[], counted:number, used:Record<string,number>,
   *            share:Record<string,number>, chances:Record<string,number>}}
   *   counted = new profiles recorded since the list was last saved; used = per version among them;
   *   share = weight / total (0..1); chances = probability per version for the next draw (0..1)
   */
  kernelQuotaStatus() {
    const settings = readKernelSettings(this.cfg.kernelSettingsFile);
    const history = readLedgerVersions(this.cfg.kernelLedgerFile, settings.updated_at);
    return { versions: settings.versions, ...shareStatus(settings.versions, history) };
  }

  /**
   * get-kernel-list for Chrome, cached for 10 minutes.
   * @returns {Promise<{kernel_type:string, kernel:string, is_downloaded:boolean}[]>}
   */
  async chromeKernels({ refresh = false, account } = {}) {
    if (refresh || !this.kernelCache || Date.now() - this.kernelCache.at > KERNEL_LIST_TTL_MS) {
      // The kernel list is per-machine (same for either account), so the cache is shared.
      const data = await this.call('get-kernel-list', { kernel_type: 'Chrome' }, { account });
      this.kernelCache = { at: Date.now(), list: data?.list ?? [] };
    }
    return this.kernelCache.list;
  }

  /** Throws when AdsPower has not downloaded Chrome `version`. Never downloads it. */
  async assertChromeKernelDownloaded(version, { account } = {}) {
    if (isChromeDownloaded(await this.chromeKernels({ account }), version)) return;
    if (isChromeDownloaded(await this.chromeKernels({ refresh: true, account }), version)) return;
    throw new KernelVersionError(
      `Chrome kernel ${version} is not downloaded in AdsPower (get-kernel-list). Download it in AdsPower first; this tool does not download kernels.`,
      { code: 'NOT_DOWNLOADED', version },
    );
  }

  /**
   * Proxy params for a TEST profile: `{ proxyid }` from ADS_TEST_PROXY_IDS (saved proxies not used
   * by any profile). Throws when none is configured, so tests never fall back to the real IP.
   * @param {number} [index] which configured id (default 0)
   */
  testProxy(index = 0) {
    const ids = this.cfg.testProxyIds;
    if (!ids.length) {
      throw new Error('ADS_TEST_PROXY_IDS is empty: set 1-2 free saved proxy ids in .env (see scripts/browser/adspower-free-proxies.mjs). Browser tests do not run without a proxy.');
    }
    return { proxyid: ids[index % ids.length] };
  }

  /**
   * Update fields of a profile (profile_id required): name, remark, proxy, cookie, ...
   * The first remark written to a profile this process just created keeps its "do not share" line.
   * AdsPower bỏ qua group_id ở update-browser (đo 2026-12-04): dùng moveProfile.
   * fingerprint_config is REFUSED. Measured 2026-11-15 (TEST profiles): through the CLI there is no
   * way to update it and keep rule 7 for Chrome 155-157:
   *   - without browser_kernel_config the CLI fills version "latest";
   *   - the CLI schema rejects "155".."157" (accepts up to 144);
   *   - "ua_auto" is rejected by the update endpoint ("browser_kernel_config->version value error"),
   *     although create accepts it.
   * Noise seeds: use writeNoiseSeeds. Client hints: writeClientHints. Anything else in
   * fingerprint_config: recreate the profile.
   */
  async updateProfile(profileId, fields = {}, { account } = {}) {
    if (fields.fingerprint_config) {
      throw new KernelVersionError(
        'updateProfile: fingerprint_config cannot be updated safely through the ads CLI (kernel would become "latest" or the API refuses ua_auto). Use writeNoiseSeeds for noise seeds, writeClientHints for client hints; recreate the profile for other fingerprint fields.',
        { code: 'UPDATE_FINGERPRINT_UNSUPPORTED' },
      );
    }
    // Any write means the profile is no longer provably empty: it leaves the fresh registry first.
    this.#fresh.delete(profileId);
    // The first remark written after the create keeps the warning line; later edits are the person's own.
    const line = typeof fields.remark === 'string' ? this.#hostOnly.get(profileId) : undefined;
    const sent = line ? { ...fields, remark: withHostOnlyLine(fields.remark, line) } : fields;
    const res = await this.call('update-browser', { ...sent, profile_id: profileId }, { account });
    if (line) this.#hostOnly.delete(profileId);
    return res;
  }

  /**
   * Make a NEW profile light (appearance.js), once: after its verify gate passed, before anything else is written.
   * Only a profile this process created empty ({ fresh: true }) and has not written to is taken, so a rebuilt or
   * restored profile keeps whatever it had. It must be closed and its browser process gone (Chrome writes
   * Preferences when it quits). Like any write, it ends "freshly created and empty" (rule 1): call it only on a
   * profile that is being kept.
   * @param {string} profileId
   * @param {{root?:string, waitMs?:number, processLine?:(id:string)=>Promise<string|null>}} [options] unit tests
   * @returns {Promise<{file:string, color_scheme:number, color_scheme2:number}>}
   * @throws {AppearanceError} PROFILE_NOT_NEW, PROFILE_OPEN, DATA_DIR_MISSING, PREFERENCES_*
   */
  async setNewProfileAppearance(profileId, { root, waitMs = 15_000, processLine = browserProcessCommandLine } = {}) {
    if (!this.#fresh.has(profileId)) {
      throw new AppearanceError('PROFILE_NOT_NEW', `${profileId} is not a profile this run created empty and left unwritten: its appearance is not touched`);
    }
    const { active } = await this.getActive(profileId);
    if (active) throw new AppearanceError('PROFILE_OPEN', `${profileId} is still open: its preferences are not written`);
    const deadline = Date.now() + waitMs;
    while (await processLine(profileId)) {
      if (Date.now() >= deadline) throw new AppearanceError('PROFILE_OPEN', `the browser process of ${profileId} is still running: its preferences are not written`);
      await sleep(500);
    }
    // Imported here: cache.js imports this file (PROJECT_ROOT).
    const { findCacheDir, CACHE_ROOT } = await import('../session/cache.js');
    const where = root ?? CACHE_ROOT;
    const dir = findCacheDir(profileId, where);
    if (!dir) throw new AppearanceError('DATA_DIR_MISSING', `no data folder of ${profileId} under ${where || '(no cache root: set ADS_CACHE_DIR)'}`);
    // Opened or written while these calls ran: no longer ours to write.
    if (!this.#fresh.delete(profileId)) throw new AppearanceError('PROFILE_NOT_NEW', `${profileId} was opened or written meanwhile: its appearance is not touched`);
    return writeLightAppearance(dir);
  }

  /**
   * Put a profile in another group ("0" = Ungrouped) with `move-browser`, then read the profile back: success is
   * only what AdsPower shows afterwards. Like any write, it ends "freshly created and empty".
   * @param {string} profileId letters and digits, at most 64
   * @param {string} groupId digits, no leading zero
   * @returns {Promise<{profileId:string, groupId:string, groupName:string}>} as read back
   * @throws {ProfileMoveError} .code:
   *   INVALID_PROFILE_ID, INVALID_GROUP_ID  nothing was sent
   *   PROFILE_MOVE_FAILED      the command failed (.timedOut: AdsPower may still have done it)
   *   PROFILE_MOVE_UNVERIFIED  the command succeeded but the profile could not be read back (.maybeMoved: true)
   *   PROFILE_NOT_FOUND        the command succeeded but AdsPower lists no such profile
   *   PROFILE_MOVE_IGNORED     the command succeeded but the group read back (.groupId) is not the one asked for
   */
  async moveProfile(profileId, groupId, { account } = {}) {
    if (typeof profileId !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(profileId)) {
      throw new ProfileMoveError('INVALID_PROFILE_ID', 'moveProfile: mã profile phải gồm chữ và số, tối đa 64.');
    }
    if (typeof groupId !== 'string' || !/^(0|[1-9][0-9]*)$/.test(groupId)) {
      throw new ProfileMoveError('INVALID_GROUP_ID', 'moveProfile: mã nhóm phải là chuỗi số ("0" = không nhóm).', { profileId });
    }
    // Left the fresh registry before the write, as in updateProfile: a failed command may still have written.
    this.#fresh.delete(profileId);
    try {
      await this.call('move-browser', { user_ids: [profileId], group_id: groupId }, { account });
    } catch (err) {
      throw new ProfileMoveError('PROFILE_MOVE_FAILED', `AdsPower chưa chuyển được nhóm của profile ${profileId}${moveFailureKind(err)}.`, { profileId, timedOut: Boolean(err?.timedOut) });
    }
    let list;
    try {
      list = await this.listProfiles({ profile_id: [profileId] }, { account });
    } catch (err) {
      throw new ProfileMoveError('PROFILE_MOVE_UNVERIFIED', `Đã gửi lệnh chuyển nhóm cho profile ${profileId} nhưng chưa đọc lại được${moveFailureKind(err)}.`, { profileId, maybeMoved: true });
    }
    const found = list.find((p) => p.profile_id === profileId);
    if (!found) throw new ProfileMoveError('PROFILE_NOT_FOUND', `Không thấy profile ${profileId} sau lệnh chuyển nhóm.`, { profileId });
    const now = String(found.group_id ?? '');
    if (now !== groupId) {
      throw new ProfileMoveError('PROFILE_MOVE_IGNORED', `AdsPower báo thành công nhưng nhóm của profile ${profileId} không đổi sang ${groupId}.`, { profileId, groupId: now, wantedGroupId: groupId });
    }
    return { profileId, groupId: now, groupName: String(found.group_name ?? '') };
  }

  /** True while `profileId` was created empty by this process and nothing has been written to it. */
  isFresh(profileId) {
    return this.#fresh.has(profileId);
  }

  /**
   * Delete profiles that were created EMPTY by this process and failed the verify gate. Owner decision
   * 2026-12-01 ("xoa luon"): such a profile holds nothing worth a retire bundle. All checked before
   * anything is deleted:
   *   - every id is in this process's fresh registry (createProfile(..., { fresh: true })): created
   *     without cookie, password, 2FA key, tabs, platform or username; since then no command of this layer has written
   *     to it (the launch args and languages createProfile itself stores are settings, not data), and it was opened
   *     at most once, by the gate (openProfile with gateOpen: true and nothing that loads an outside page);
   *   - AdsPower still lists it under the name and remark it was created with, with no username or platform, and with
   *     no open recorded when the gate never opened it;
   *   - it is closed (get-browser-active says Inactive).
   * What the page the gate loads is, and opens from outside this process after the gate's own, are not seen here.
   * A profile that fails any guard refuses the whole batch (DELETE_REFUSED); real profiles with data go
   * through retire. After a process restart the registry is empty, so leftovers are never deleted here.
   * @param {string|string[]} profileIds
   * @throws {Error} err.code = 'DELETE_REFUSED'
   */
  async deleteFreshProfiles(profileIds) {
    const ids = [...new Set([].concat(profileIds))];
    if (!ids.length) throw refuseDelete('no profile id given');
    const unknown = ids.filter((id) => !this.#fresh.has(id));
    if (unknown.length) {
      throw refuseDelete(`not freshly-created empty profiles of this run: ${unknown.join(', ')}. Profiles with data are deleted only through retire (rule 1).`);
    }
    const entries = new Map(ids.map((id) => [id, this.#fresh.get(id)]));
    const accounts = [...new Set([...entries.values()].map((e) => e.account))];
    if (accounts.length !== 1) throw refuseDelete('the profiles belong to different AdsPower accounts: delete them separately');
    const account = await this.assertAccount(accounts[0]);
    const found = await this.#listedByIds(ids, account);
    const bad = ids.filter((id) => !found.has(id) || String(found.get(id).name ?? '') !== entries.get(id).name);
    if (bad.length) throw refuseDelete(`fresh profiles not found or renamed since creation: ${bad.join(', ')}`);
    const filled = ids.filter((id) => filledDataFields(found.get(id)).length || !sameRemark(found.get(id).remark, entries.get(id).remark));
    if (filled.length) throw refuseDelete(`written to since creation (AdsPower shows a username, platform or another remark): ${filled.join(', ')}`);
    const opened = ids.filter((id) => !entries.get(id).gateOpens && showsAnOpen(found.get(id)));
    if (opened.length) throw refuseDelete(`opened outside the gate (AdsPower records an open): ${opened.join(', ')}`);
    for (const id of ids) {
      let state = null;
      try {
        state = (await this.call('get-browser-active', { profile_id: id }, { account }))?.status;
      } catch {
        // not readable: refused below
      }
      if (state !== 'Inactive') throw refuseDelete(`${state === 'Active' ? 'still open' : 'cannot tell whether it is open'}: ${id}`);
    }
    // Something may have been written or opened while these calls ran: look at the registry once more.
    const changed = ids.filter((id) => this.#fresh.get(id) !== entries.get(id));
    if (changed.length) throw refuseDelete(`written to or opened meanwhile: ${changed.join(', ')}`);
    const res = await this.call('delete-browser', { profile_id: ids }, { account });
    for (const id of ids) this.#fresh.delete(id);
    return res;
  }

  /**
   * The id of the group called `name`, creating the group when it does not exist.
   * @returns {Promise<{group_id:string, created:boolean}>}
   */
  async ensureGroup(name, remark = '') {
    const groupName = String(name ?? '').trim();
    if (!groupName) throw new Error('ensureGroup: group name is empty');
    const hit = (await this.listGroups()).find((g) => g.group_name === groupName);
    if (hit) return { group_id: String(hit.group_id), created: false };
    const made = await this.call('create-group', { group_name: groupName, ...(remark ? { remark } : {}) });
    const id = made?.group_id ?? (await this.listGroups()).find((g) => g.group_name === groupName)?.group_id;
    if (id === undefined || id === null) throw new Error(`ensureGroup: created "${groupName}" but could not read its id`);
    return { group_id: String(id), created: true };
  }

  /**
   * Delete profiles (they go to the recycle bin for 30 days). Rule 1 (CLAUDE.md, 2026-11-15):
   * - without `retire`: only profiles whose current name starts with "TEST-"; anything else, or an
   *   id not found, refuses the whole batch before deleting.
   * - with `retire: { bundleFile }`: the ONE way a real profile is deleted, used only by the retire
   *   flow (src/browser/session/lifecycle.js) after it saved and checked the bundle. Exactly one id. The
   *   wrapper checks on its own that the bundle file is under data/, belongs to this profile, and
   *   that its browser-data backup folder exists; otherwise it refuses.
   * @throws {Error} err.code = 'DELETE_REFUSED'
   */
  async deleteProfiles(profileIds, { retire } = {}) {
    const ids = [].concat(profileIds);
    if (!ids.length) throw refuseDelete('no profile id given');
    // retire deletes a real profile -> real account; a plain TEST- delete -> TEST account.
    const account = retire ? 'real' : 'test';
    await this.assertAccount(account);
    if (retire) {
      checkRetireBundle(ids, retire);
      return this.call('delete-browser', { profile_id: ids }, { account });
    }
    const found = await this.listProfiles({ profile_id: ids }, { account });
    const bad = ids.filter((id) => !found.some((p) => p.profile_id === id && String(p.name).startsWith('TEST-')));
    if (bad.length) {
      throw refuseDelete(`not TEST- profiles (or not found): ${bad.join(', ')}. Real profiles are deleted only through retire (rule 1).`);
    }
    return this.call('delete-browser', { profile_id: ids }, { account });
  }

  /** Delete only profiles whose current name starts with TEST_PREFIX. Throws before deleting anything otherwise. */
  async deleteTestProfiles(profileIds) {
    const ids = [].concat(profileIds);
    await this.assertAccount('test');
    const found = await this.listProfiles({ profile_id: ids }, { account: 'test' });
    const bad = ids.filter((id) => !found.some((p) => p.profile_id === id && String(p.name).startsWith(TEST_PREFIX)));
    if (bad.length) throw refuseDelete(`not test profiles (or not found): ${bad.join(', ')}`);
    return this.call('delete-browser', { profile_id: ids }, { account: 'test' });
  }

  // ---- trash without retire (rule 1, third exception) -------------------------

  /**
   * Put profiles in AdsPower's recycle bin WITHOUT a retire bundle: their browser-data folders are lost for good,
   * even after a restore. Rule 1, third exception (CLAUDE.md, 2026-12-04).
   *
   * ONLY the dashboard's Delete box may call this on a real profile: the owner pressed delete there for exactly
   * these profiles, "Lưu dữ liệu trước khi xóa" is unticked, no job runs on them, and the box said the login data
   * will be lost. Those conditions are the UI server's to hold; this method cannot see them. Scripts, automatic
   * jobs and Claude sessions never call it on a real profile (tests: TEST- profiles only).
   *
   * It never deletes permanently and never empties the recycle bin. Each profile must be listed by AdsPower and
   * be 'Inactive' (on this computer) to be sent; success is only what the list shows afterwards.
   * @param {string|string[]} profileIds 1 to 50 ids (letters and digits, at most 64 each); repeats count once
   * @returns {Promise<{profileId:string, name:string|null, outcome:'trashed'|'refused'|'failed'|'unknown', reason:string|null}[]>}
   *   in the order asked. reason:
   *     trashed  null
   *     refused  NOT_FOUND, PROFILE_OPEN, OPEN_STATE_UNKNOWN: not sent
   *     failed   still listed after the command: STILL_LISTED (the command reported success), COMMAND_FAILED
   *     unknown  sent, outcome open: READBACK_FAILED (the list could not be read afterwards), COMMAND_TIMEOUT
   *              (still listed, but AdsPower may yet finish the delete)
   * @throws {ProfileTrashError} nothing was sent. .code: NO_PROFILE_ID, INVALID_PROFILE_ID, TOO_MANY_PROFILES,
   *   ACCOUNT_UNCONFIRMED, READ_FAILED
   */
  async trashProfiles(profileIds, { account = this.account } = {}) {
    const ids = [...new Set([].concat(profileIds ?? []))];
    if (!ids.length) throw new ProfileTrashError('NO_PROFILE_ID', 'Chưa chọn profile nào để xóa.');
    if (!ids.every((id) => typeof id === 'string' && /^[A-Za-z0-9]{1,64}$/.test(id))) {
      throw new ProfileTrashError('INVALID_PROFILE_ID', 'Mã profile phải gồm chữ và số, tối đa 64: chưa xóa gì.');
    }
    if (ids.length > TRASH_MAX) throw new ProfileTrashError('TOO_MANY_PROFILES', `Mỗi lần xóa tối đa ${TRASH_MAX} profile: chưa xóa gì.`);
    try {
      await this.assertAccount(account);
    } catch (err) {
      throw new ProfileTrashError('ACCOUNT_UNCONFIRMED', `Chưa xác nhận được tài khoản AdsPower${readFailureKind(err)}: chưa xóa gì.`);
    }
    let before;
    try {
      before = await this.#listedByIds(ids, account);
    } catch (err) {
      throw new ProfileTrashError('READ_FAILED', `Chưa đọc được danh sách profile${readFailureKind(err)}: chưa xóa gì.`);
    }

    const results = new Map();
    const settle = (id, outcome, reason) => results.set(id, { profileId: id, name: before.has(id) ? String(before.get(id).name ?? '') : null, outcome, reason });
    let send = [];
    for (const id of ids) {
      if (!before.has(id)) {
        settle(id, 'refused', 'NOT_FOUND');
        continue;
      }
      let state = null;
      try {
        state = (await this.call('get-browser-active', { profile_id: id }, { account }))?.status;
      } catch {
        // not readable: refused below
      }
      if (state === 'Inactive') send.push(id);
      else settle(id, 'refused', state === 'Active' ? 'PROFILE_OPEN' : 'OPEN_STATE_UNKNOWN');
    }

    // The checks above take about a call per profile: one more look at what is open, right before the delete.
    if (send.length) {
      let opened = null;
      try {
        const list = (await this.call('get-opened-browser', undefined, { account }))?.list;
        // An entry that names no profile makes the whole answer unreadable: it could be any of these.
        const named = Array.isArray(list) ? list.map((b) => b?.user_id ?? b?.profile_id) : null;
        if (named?.every(Boolean)) opened = new Set(named.map(String));
      } catch {
        // not readable: nothing is sent
      }
      send = send.filter((id) => {
        if (opened && !opened.has(id)) return true;
        settle(id, 'refused', opened ? 'PROFILE_OPEN' : 'OPEN_STATE_UNKNOWN');
        return false;
      });
    }

    if (send.length) {
      // A write like any other: none of these is "freshly created and empty" any more.
      for (const id of send) this.#fresh.delete(id);
      let failure = null;
      try {
        await this.call('delete-browser', { profile_id: send }, { account });
      } catch (err) {
        failure = err?.timedOut ? 'COMMAND_TIMEOUT' : 'COMMAND_FAILED';
      }
      // Whatever the command said, the list decides.
      let after = null;
      try {
        after = await this.#listedByIds(send, account);
      } catch {
        // unknown below
      }
      for (const id of send) {
        if (!after) settle(id, 'unknown', 'READBACK_FAILED');
        else if (after.has(id)) settle(id, failure === 'COMMAND_TIMEOUT' ? 'unknown' : 'failed', failure ?? 'STILL_LISTED');
        else settle(id, 'trashed', null);
      }
    }
    return ids.map((id) => results.get(id));
  }

  /**
   * Which of `ids` AdsPower lists, as a Map id -> profile. Stricter than listProfiles: an answer that is not a
   * list throws, so a garbled reply is never read as "these profiles are gone".
   */
  async #listedByIds(ids, account) {
    const data = await this.call('get-browser-list', { profile_id: ids, page: 1, limit: 200 }, { account });
    if (!Array.isArray(data?.list)) throw new Error('get-browser-list: the answer is not a list');
    return new Map(data.list.map((p) => [p.profile_id, p])); // looked up by id only: other rows are never read
  }

  // ---- open / close ---------------------------------------------------------

  /**
   * Open a profile's browser.
   * @param {string} profileId
   * @param {object} [options] headless, launch_args, ip_tab, proxy_detection, last_opened_tabs, cdp_mask, delete_cache, ...
   * @returns {Promise<{ws:string, selenium:string, debugPort:string, webdriver:string, raw:object}>}
   *          ws = CDP websocket for Puppeteer (connect) / Playwright (connectOverCDP)
   */
  async openProfile(profileId, options = {}) {
    // An open can put data in a profile (a person logs in), so it ends "freshly created and empty", except the
    // verify gate's own open: gateOpen: true, once, with nothing that loads an outside page (isGateOpen).
    const { gateOpen, ...openOptions } = options;
    const entry = this.#fresh.get(profileId);
    let keeps = false;
    if (entry) {
      keeps = gateOpen === true && isGateOpen(openOptions) && (entry.gateOpens += 1) === 1; // counted before the command: a failed open may have opened
      if (!keeps) this.#fresh.delete(profileId);
    }
    // headless defaults to this.cfg.headless ("1" = hidden, from ADS_HEADLESS); options.headless wins.
    const data = await this.call('open-browser', { headless: this.cfg.headless, ...openOptions, profile_id: profileId }, { [KEEPS_FRESH]: keeps });
    return {
      ws: data?.ws?.puppeteer,
      selenium: data?.ws?.selenium,
      debugPort: data?.debug_port,
      webdriver: data?.webdriver,
      raw: data,
    };
  }

  async closeProfile(profileId) {
    return this.call('close-browser', { profile_id: profileId });
  }

  /** @returns {Promise<{active:boolean, raw:object}>} */
  async getActive(profileId) {
    const data = await this.call('get-browser-active', { profile_id: profileId });
    return { active: data?.status === 'Active', raw: data };
  }

  /**
   * Close a profile and check with get-browser-active that it really is Inactive
   * (polls every 1 s up to `timeoutMs`). A close error is ignored only when the profile
   * turns out to be Inactive anyway (e.g. "Profile is not open").
   * Measured 2026-11-14: close-browser often returns while the profile is still Active for
   * several more seconds (up to ~6 s), so do not read cookies or reopen right after closeProfile().
   * @returns {Promise<{alreadyClosed:boolean, waitedMs:number}>} waitedMs = time from close-browser returning to Inactive
   * @throws when the profile is still Active
   */
  async closeAndConfirm(profileId, { timeoutMs = 15_000 } = {}) {
    let closeError = null;
    try {
      await this.closeProfile(profileId);
    } catch (err) {
      closeError = err;
    }
    const closedAt = Date.now();
    const deadline = closedAt + timeoutMs;
    for (;;) {
      const { active } = await this.getActive(profileId);
      if (!active) return { alreadyClosed: Boolean(closeError), waitedMs: Date.now() - closedAt };
      if (Date.now() >= deadline) {
        const why = closeError ? `close-browser failed (${closeError.message})` : `still Active ${timeoutMs} ms after close-browser`;
        const err = new Error(`Profile ${profileId} is still open: ${why}`);
        err.profileId = profileId;
        err.cause = closeError ?? undefined;
        throw err;
      }
      await sleep(1000);
    }
  }

  /**
   * Open, run fn(session), always close and confirm it closed.
   * - fn throws: that error is rethrown unchanged; a close failure is logged (console.warn,
   *   with the profile id) and attached as err.closeError.
   * - fn succeeds but the profile cannot be closed: the close error is thrown.
   */
  async withProfile(profileId, fn, options = {}) {
    const session = await this.openProfile(profileId, options);
    let result;
    let fnError = null;
    try {
      result = await fn(session);
    } catch (err) {
      fnError = err;
    }
    let closeError = null;
    try {
      await this.closeAndConfirm(profileId);
    } catch (err) {
      closeError = err;
    }
    if (fnError) {
      if (closeError) {
        console.warn(`[adspower] withProfile: ${closeError.message}`);
        if (fnError && typeof fnError === 'object') fnError.closeError = closeError;
      }
      throw fnError;
    }
    if (closeError) throw closeError;
    return result;
  }

  // ---- noise seeds (canvas / WebGL image / audio / ClientRects) -----------------

  /**
   * The four noise seeds of a profile, read from its running browser (see noise.js). Measured on Windows and macOS.
   * The profile must be open on this computer; then nothing is opened or closed. If it is not open,
   * the call throws, unless `open: true`: then it is opened (hidden by default), read and closed.
   * @param {string} profileId
   * @param {{open?:boolean, openOptions?:object}} [options]
   * @returns {Promise<{canvas_id:number|null, webgl_image_id:number|null, audio_id:number|null, client_rects_id:number|null}>}
   */
  async readNoiseSeeds(profileId, { open = false, openOptions = {} } = {}) {
    const { active } = await this.getActive(profileId);
    if (active) return readSeedsFromProcess(profileId);
    if (!open) {
      throw new Error(`readNoiseSeeds: profile ${profileId} is not open. Open it first, or pass { open: true } to open it, read and close it.`);
    }
    return this.withProfile(profileId, () => readSeedsFromProcess(profileId), {
      ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0', ...openOptions,
    });
  }

  /** Seeds and screen launch switches of an OPEN profile's browser process (noise.js), for the verify gate. settings: true adds `launch` (launchSettings). */
  async readBrowserProcess(profileId, { settings = false } = {}) {
    return readBrowserProcess(profileId, settings ? { settings: true } : undefined);
  }

  /**
   * Write the four noise seeds of a profile (e.g. the source's, onto the profile recreated from it).
   * One of the two calls that bypass the `ads` CLI (owner-approved exception, CLAUDE.md): the CLI
   * drops these fields, and create-browser ignores them, so create first, then call this.
   * Sends POST /api/v2/browser-profile/update with { profile_id, fingerprint_config: { <seeds> } }
   * and nothing else (no browser_kernel_config: kernel and UA stay as they are). Goes through the
   * same rate-limit queue. Takes effect at the next open.
   * @param {string} profileId
   * @param {{canvas_id?:number|string, webgl_image_id?:number|string, audio_id?:number|string, client_rects_id?:number|string}} seeds
   *        null/undefined fields are left out
   * @returns {Promise<object>} API data
   */
  async writeNoiseSeeds(profileId, seeds) {
    this.#fresh.delete(profileId);
    return this.#directFingerprintUpdate(profileId, seedsForWrite(seeds), 'noise seeds');
  }

  /**
   * Write the client hints (navigator.userAgentData high-entropy values) of a profile, e.g. the
   * source's onto the profile recreated from it, so uaData.platformVersion matches.
   * The other call that bypasses the `ads` CLI (owner-approved exception, CLAUDE.md): the CLI drops
   * fingerprint_config.client_hints. Sends POST /api/v2/browser-profile/update with
   * { profile_id, fingerprint_config: { client_hints: { <given fields> } } } and nothing else.
   * Same rate-limit queue. Takes effect at the next open.
   * Turn a probe's uaData into this input with clientHintsFromUaData.
   * @param {string} profileId
   * @param {{platform?:string, platform_version?:string, architecture?:string, model?:string,
   *          mobile?:'0'|'1', wow64?:'0'|'1', bitness?:string}} hints
   *        strings; undefined/null fields are left out; unknown fields and an empty set are refused
   * @returns {Promise<object>} API data
   */
  async writeClientHints(profileId, hints) {
    this.#fresh.delete(profileId);
    return this.#directFingerprintUpdate(profileId, { client_hints: clientHintsForWrite(hints) }, 'client hints');
  }

  /**
   * Write the language settings of a profile: fingerprint_config.language (the navigator.languages
   * list), language_switch and page_language_switch. Third owner-approved call that bypasses the `ads`
   * CLI (CLAUDE.md, 2026-12-01): the CLI drops these fields at create, so a fresh Windows profile over a
   * VN proxy with language_switch:'1' leaks fr-FR ("vi-VN,vi,fr-FR,fr,en-US,en"). Write an explicit list
   * with language_switch:'0' to replace it, e.g.
   *   writeLanguages(id, { language: ['vi-VN','vi','en-US','en'], language_switch: '0', page_language_switch: '1' })
   * Sends POST /api/v2/browser-profile/update with { profile_id, fingerprint_config: { <given fields> } }
   * and nothing else (no browser_kernel_config: kernel and UA stay). Same rate-limit queue. Takes effect
   * at the next open. The field key is `language` (singular) holding an array; `languages` is ignored.
   * @param {string} profileId
   * @param {{language?:string[], language_switch?:'0'|'1', page_language_switch?:'0'|'1'}} fields
   *        null/undefined fields are left out; unknown fields and an empty set are refused
   * @returns {Promise<object>} API data
   */
  async writeLanguages(profileId, fields) {
    this.#fresh.delete(profileId);
    return this.#directFingerprintUpdate(profileId, languagesForWrite(fields), 'languages');
  }

  /**
   * The direct Local API update behind writeNoiseSeeds / writeClientHints / writeLanguages. Never logs
   * the key. Keyed for `account` (defaults to this.account), so TEST-account writes use ADS_TEST_API_KEY.
   */
  async #directFingerprintUpdate(profileId, fingerprintConfig, what, { account = this.account } = {}) {
    this.#probes.noteWrite(profileId);
    const key = this.#keyFor(account);
    if (typeof profileId !== 'string' || !/^[A-Za-z0-9]+$/.test(profileId)) {
      throw new Error(`${what}: profile id must be letters and digits, got ${JSON.stringify(profileId)}`);
    }
    const body = { profile_id: profileId, fingerprint_config: fingerprintConfig };
    const command = `POST /api/v2/browser-profile/update (${what})`;
    for (let attempt = 0; ; attempt++) {
      const res = await this.schedule(false, async () => {
        const r = await fetch(`http://127.0.0.1:${this.cfg.port}/api/v2/browser-profile/update`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.cfg.timeoutMs),
        });
        const text = await r.text();
        try {
          return JSON.parse(text);
        } catch {
          return { code: -1, msg: `HTTP ${r.status}, not JSON` };
        }
      });
      if (res?.code === 0) return res.data ?? {};
      const msg = String(res?.msg ?? 'unknown error');
      if (attempt < 2 && RATE_LIMIT_MSG.test(msg)) {
        await sleep(1500 * (attempt + 1));
        continue;
      }
      throw new AdsCliError(command, msg);
    }
  }

  // ---- cookies / UA / config ------------------------------------------------

  /**
   * Cookies stored for a profile (read from AdsPower, the browser does not need to be open).
   * Measured 2026-11-14: the API returns { cookies: "<JSON string>" }; items have
   * domain, expires, httpOnly, name, path, sameSite, secure, session, value.
   * @returns {Promise<object[]>}
   */
  async getCookies(profileId) {
    const data = await this.call('get-profile-cookies', { profile_id: profileId });
    let cookies = data?.cookies ?? data?.list ?? data;
    if (typeof cookies === 'string') cookies = cookies.trim() ? JSON.parse(cookies) : [];
    if (!Array.isArray(cookies)) throw new Error(`Unexpected get-profile-cookies shape: ${typeof cookies}`);
    return cookies;
  }

  /** Raw get-profile-ua response for up to 10 profiles. */
  async getUA(profileIds) {
    return this.call('get-profile-ua', { profile_id: [].concat(profileIds) });
  }

  /** User-Agent string for one profile, or null. */
  async getUAString(profileId) {
    const data = await this.getUA(profileId);
    const items = Array.isArray(data) ? data : (data?.list ?? []);
    // A list that names profiles is read by id; only a lone entry without one is taken as the answer.
    const hit = items.find((x) => x.profile_id === profileId) ?? (items.length === 1 && !items[0]?.profile_id ? items[0] : null);
    return hit?.ua ?? null;
  }

  /**
   * What AdsPower reports about a profile's setup.
   * fingerprint_config / user_proxy_config are null when the list endpoint does not return them.
   * A config sent as a JSON string is returned as an object. The proxy's password and proxy_url are WITHHELD, in
   * `user_proxy_config` and in `profile.user_proxy_config`: reading one throws PROXY_SECRET_WITHHELD, and a config that
   * had one carries proxy_secrets_withheld: true, which every copy keeps (assertProxyComplete; create-browser and
   * update-browser refuse such a config).
   * @param {object} [options]
   * @param {boolean} [options.includeProxyPassword=false] exactly true: both come back as AdsPower sent them. Only for
   *   a caller that must write the proxy again (the export of a bundle).
   */
  async getProfileConfig(profileId, { includeProxyPassword = false } = {}) {
    const profile = await this.getProfile(profileId);
    if (!profile) throw new Error(`Profile not found: ${profileId}`);
    const ua = await this.getUAString(profileId);
    const raw = profile.user_proxy_config ?? null;
    const proxy = includeProxyPassword === true ? (readProxyConfig(raw) ?? raw) : withholdProxySecrets(raw);
    return {
      profile: raw === null ? profile : { ...profile, user_proxy_config: proxy },
      fingerprint_config: profile.fingerprint_config ?? null,
      user_proxy_config: proxy,
      ua,
    };
  }
}
