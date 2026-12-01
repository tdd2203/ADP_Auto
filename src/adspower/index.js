// Thin wrapper around the `ads` CLI (adspower-browser). Node 24, ESM, no dependencies.
// Usage:
//   import { AdsPower } from './src/adspower/index.js';
//   const ads = new AdsPower();            // reads ADS_PORT / ADS_API_KEY from .env
//   const { ws } = await ads.openProfile(id);
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, PROJECT_ROOT } from './config.js';
import { runCli, AdsCliError } from './runner.js';
import { createLimiter } from './limiter.js';
import { requestedChromeVersion, pinChromeVersion, pickByShare, shareStatus, isChromeDownloaded, KernelVersionError } from './kernel.js';
import {
  readKernelSettings, writeKernelSettings, validateKernelVersions, readLedgerVersions, appendLedger, withFileLock,
} from './kernel-settings.js';
import { readSeedsFromProcess, seedsForWrite } from './noise.js';
import { pickPreset, presetsForOs, languagesForCountry, languageFields } from './hardware-presets.js';
import { detectHostOs, assertHostOs } from './host-os.js';
import { newProfileFingerprint } from './new-profile-defaults.js';

export { AdsCliError, KernelVersionError };
export { PROJECT_ROOT } from './config.js';
export { chromeMajorOfUA, requestedChromeVersion } from './kernel.js';
export { DEFAULT_KERNEL_VERSIONS } from './kernel-settings.js';
export { WINDOWS_PRESETS, MAC_PRESETS, presetsForOs, pickPreset, generateHardwarePlan, applyHardwarePreset, languagesForCountry } from './hardware-presets.js';
export { detectHostOs, HOST_OS_LABEL } from './host-os.js';
export { newProfileFingerprint } from './new-profile-defaults.js';

/** Every profile created by our own tests starts with this name. Scripts refuse to delete anything else. */
export const TEST_PREFIX = 'TEST-auto-xoa-duoc';

// Endpoints AdsPower limits to 1 request/second regardless of plan.
const SLOW_COMMANDS = new Set(['get-browser-list', 'get-group-list', 'get-profile-cookies', 'download-kernel']);
const RATE_LIMIT_MSG = /too many request|rate limit|频繁/i;
const KERNEL_LIST_TTL_MS = 10 * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fields that put data into a profile; a { fresh: true } create must not carry any of them. */
const FRESH_FORBIDDEN = ['cookie', 'tabs', 'username', 'password', 'fakey', 'platform', 'platform_account'];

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
  if (!abs.toLowerCase().startsWith(bundleDir.toLowerCase())) throw refuseDelete(`retire bundle is not under data/bundles/: ${file}`);
  if (!fs.existsSync(abs)) throw refuseDelete(`retire bundle not found: ${file}`);
  let bundle;
  try {
    bundle = JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch {
    throw refuseDelete(`retire bundle is not valid JSON: ${file}`);
  }
  if (bundle?.source?.profile_id !== id) throw refuseDelete(`retire bundle ${file} is for ${bundle?.source?.profile_id ?? '(none)'}, not ${id}`);
  if (bundle.deleted_at) throw refuseDelete(`retire bundle ${file} was already used for a delete (deleted_at ${bundle.deleted_at}): retire saves a new bundle each time`);
  const backup = bundle?.cache?.backup_dir && path.resolve(PROJECT_ROOT, bundle.cache.backup_dir);
  if (!backup || !fs.existsSync(backup)) throw refuseDelete(`retire bundle ${file} has no browser-data backup on disk`);
}

export class AdsPower {
  /** @param {Partial<ReturnType<typeof loadConfig>>} [options] */
  /** profile_id -> name, for profiles created EMPTY by this process and not yet written to (rule 1). */
  #fresh = new Map();

  constructor(options = {}) {
    this.cfg = loadConfig(options);
    this.schedule = createLimiter(this.cfg);
  }

  /** Run any `ads` command through the rate-limited queue. Returns parsed JSON (or text). */
  async call(command, params) {
    if (!this.cfg.apiKey && command !== 'check-status') {
      throw new Error('ADS_API_KEY is empty. Copy .env.example to .env and fill in the AdsPower API key.');
    }
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.schedule(SLOW_COMMANDS.has(command), () => runCli(this.cfg, command, params));
      } catch (err) {
        if (attempt < 2 && err instanceof AdsCliError && RATE_LIMIT_MSG.test(err.apiMessage)) {
          await sleep(1500 * (attempt + 1));
          continue;
        }
        throw err;
      }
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
  async listProfiles(filters = {}) {
    const limit = 200;
    const all = [];
    for (let page = 1; ; page++) {
      const data = await this.call('get-browser-list', { ...filters, page, limit });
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

  /** One profile by id, or null. */
  async getProfile(profileId) {
    const list = await this.listProfiles({ profile_id: [profileId] });
    return list.find((p) => p.profile_id === profileId) ?? null;
  }

  /**
   * The ISO-3166 alpha-2 country AdsPower has stored for a saved proxy (get-proxy-list), upper-cased,
   * or null when the proxy is not found or carries no country. Read-only; no credentials are read or
   * printed. Used to auto-pin clean languages on new profiles (createProfile). Many saved proxies have
   * no country field, so a null result is normal and simply means "cannot auto-derive".
   * @param {string|number} proxyId
   * @returns {Promise<string|null>}
   */
  async proxyCountry(proxyId) {
    const id = String(proxyId);
    for (let page = 1; ; page++) {
      const data = await this.call('get-proxy-list', { page, limit: 200 });
      const list = data?.list ?? (Array.isArray(data) ? data : []);
      const hit = list.find((x) => String(x.proxy_id ?? x.id) === id);
      if (hit) {
        const c = String(hit.country ?? hit.ip_country ?? hit.country_code ?? '').trim().toUpperCase();
        return /^[A-Z]{2}$/.test(c) ? c : null;
      }
      if (list.length < 200) return null;
    }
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
   *   kernel list (default 157:156:155 = 5:3:2 = 50/30/20 %), never more than about 1.5 profiles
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
   * Hardware preset (NEW profiles only, i.e. no version named): one coherent Windows machine is drawn
   * (hardware-presets.js) and its GPU (webgl/webgl_config) + CPU cores (hardware_concurrency) +
   * device_memory are merged into fingerprint_config, so GPU and core count match one real PC instead
   * of being drawn independently by AdsPower. Anything the caller already set in fingerprint_config
   * wins. The recreate-from-bundle path (a version is named) keeps the source's exact hardware and is
   * NOT touched. The chosen preset's key is returned as `hardware_preset` (null on the recreate path).
   * Also set for NEW profiles (caller value wins; forwarded by the `ads` CLI, measured):
   *   - screen_resolution: a realistic resolution drawn from the preset's form-factor pool
   *     (pickScreenResolution), so a hidden-opened profile does not report the 800x600 headless default.
   *   - webrtc: 'proxy', so WebRTC exposes the proxy's exit IP like a real user (never the host IP),
   *     instead of the 'disabled' default (no ICE candidates at all).
   * Language pin (NEW profiles only): a clean navigator.languages is resolved, in order, from
   * options.languages, then options.country (ISO-3166 alpha-2), then — unless options.autoLanguageFromProxy
   * is false — the saved proxy's country (proxyCountry via get-proxy-list) when a proxyid is used and
   * AdsPower knows it. It is written with writeLanguages (direct Local-API update) AFTER create and
   * before the first open, because the `ads` CLI drops the language fields on create (measured). When
   * none of these yields a known country the languages are left as AdsPower's default (PENDING: full
   * by-exit-IP detection for country-less proxies needs an IP->country lookup at open time, which belongs
   * to the open flow / src/session). If the pin write fails the profile still exists and is attached as
   * err.profile for cleanup.
   * NEW profiles also get noise ON (owner "config E", 2026-12-01): fingerprint_config.canvas,
   * webgl_image, client_rects and audio each default to '1' (caller value wins), so canvas / WebGL-image /
   * clientRects / audio carry a per-profile seed and do not expose the real machine's hashes. The
   * recreate-from-bundle path is untouched (it keeps the source's own noise config and seeds).
   * @param {object} [options] { preset?:HardwarePreset, country?:string, languages?:string[], autoLanguageFromProxy?:boolean }
   *        preset: force one specific coherent machine (from generateHardwarePlan) instead of a random
   *        pickPreset draw — NEW profiles only. country/languages/autoLanguageFromProxy drive the
   *        clean-language pin (autoLanguageFromProxy defaults to true).
   * @returns {Promise<{profile_id:string, profile_no:string, chrome_version:string, kernel_pick:'named'|'quota'|'quota-test', hardware_preset:string|null}>}
   */
  async createProfile(params = {}, options = {}) {
    const body = { group_id: '0', ...params };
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
    // options.fresh: the caller promises this profile is created EMPTY (verify-gate flow) so that a gate
    // failure may delete it directly (deleteFreshProfiles). Anything that would put data in it is refused.
    if (options.fresh) {
      const filled = FRESH_FORBIDDEN.filter((k) => body[k] !== undefined && body[k] !== '' && !(Array.isArray(body[k]) && !body[k].length));
      if (filled.length) throw new Error(`createProfile: { fresh: true } profiles must be created empty; remove ${filled.join(', ')} and write them after the gate passes`);
      if (requested.version) throw new Error('createProfile: { fresh: true } is for NEW profiles only, not for a recreate with a named Chrome version');
    }

    // New profiles (no kernel version named) get one coherent Windows hardware preset so the GPU and
    // CPU core count match a single real machine, instead of AdsPower drawing them independently.
    // Caller-supplied fingerprint_config values always win. The recreate-from-bundle path (a version
    // is named) keeps the source's exact hardware and is never touched here. Rule 7 is unaffected:
    // the preset never sets the kernel or UA.
    let hardwarePreset = null;
    let hostOs = null;
    if (!requested.version) {
      // The host decides what the profile imitates (host-os.js): Windows PCs on a Windows host, Apple
      // Silicon Macs on a Mac host. options.os overrides only for tests.
      hostOs = assertHostOs(options.os ?? detectHostOs());
      // options.preset lets a batch planner (generateHardwarePlan) force one specific coherent machine
      // for this profile; without it one is drawn at random from this host's table.
      hardwarePreset = options.preset ?? pickPreset(presetsForOs(hostOs));
      if (hardwarePreset.os && hardwarePreset.os !== hostOs) {
        throw new Error(`createProfile: preset ${hardwarePreset.key} is a ${hardwarePreset.os} machine but this host is ${hostOs}`);
      }
      // Everything a new profile needs to be ONE coherent machine on this host, in one place
      // (new-profile-defaults.js). Caller-supplied fingerprint_config values always win.
      fp = newProfileFingerprint(fp, hardwarePreset, hostOs);
    }
    // Clean navigator.languages (owner approved the direct-API route 2026-12-01). Resolved, in order,
    // from: an explicit options.languages; options.country; or — when a saved proxyid is used and
    // AdsPower knows that proxy's country — the proxy's country (so a new profile does not keep
    // AdsPower's IP-injected list, e.g. the stray fr-FR on a VN proxy). Written AFTER create and BEFORE
    // the first open (the CLI drops these fields on create), via pinAfter() below. PENDING: full
    // by-exit-IP detection for proxies AdsPower has no country for (needs an IP->country lookup at open
    // time, which belongs to the open flow / src/session); until then those stay on AdsPower's default.
    let pinLanguages = requested.version ? null : (options.languages ?? languagesForCountry(options.country));
    if (!requested.version && !pinLanguages && options.autoLanguageFromProxy !== false && body.proxyid) {
      const country = await this.proxyCountry(body.proxyid).catch(() => null);
      if (country) pinLanguages = languagesForCountry(country);
    }

    const create = async (version, source) => {
      const settings = readKernelSettings(this.cfg.kernelSettingsFile);
      body.fingerprint_config = pinChromeVersion(fp, version, settings.versions.map((v) => v.version), source);
      // Audio noise on unless the caller says otherwise (owner, 2026-11-15). Without audio: '1'
      // AdsPower passes no audio seed and every profile has the same audio hash (measured).
      if (body.fingerprint_config.audio === undefined) body.fingerprint_config.audio = '1';
      await this.assertChromeKernelDownloaded(version);
      return this.call('create-browser', body);
    };

    // Pin the clean languages after the profile exists but before it is ever opened. If the pin write
    // fails the profile is already created, so attach it to the error for the caller to clean up.
    const pinAfter = async (result) => {
      if (options.fresh && result?.profile_id) this.#fresh.set(result.profile_id, String(body.name ?? ''));
      if (!pinLanguages) return result;
      try {
        await this.writeLanguages(result.profile_id, { languages: pinLanguages });
      } catch (err) {
        err.profile = result;
        throw err;
      }
      return result;
    };

    if (requested.version) {
      const created = await create(requested.version, requested.source);
      return { ...created, chrome_version: requested.version, kernel_pick: 'named', hardware_preset: null };
    }
    const draw = () => {
      const settings = readKernelSettings(this.cfg.kernelSettingsFile);
      return pickByShare(settings.versions, readLedgerVersions(this.cfg.kernelLedgerFile, settings.updated_at));
    };
    if (isTest) {
      const version = draw();
      const created = await create(version, 'share draw (TEST, not counted)');
      return pinAfter({ ...created, chrome_version: version, kernel_pick: 'quota-test', hardware_preset: hardwarePreset?.key ?? null, host_os: hostOs, fingerprint_config: fp });
    }
    const result = await withFileLock(`${this.cfg.kernelLedgerFile}.lock`, async () => {
      const version = draw(); // inside the lock: another process may just have created one
      const created = await create(version, 'share draw');
      appendLedger(this.cfg.kernelLedgerFile, { profile_id: created?.profile_id, version });
      return { ...created, chrome_version: version, kernel_pick: 'quota', hardware_preset: hardwarePreset?.key ?? null, host_os: hostOs, fingerprint_config: fp };
    });
    return pinAfter(result);
  }

  // ---- kernel list (rule 7) -------------------------------------------------

  /**
   * The kernel list with weights. Defaults (157:5, 156:3, 155:2) until saved once.
   * @returns {{versions:{version:string, weight:number}[], updated_at:string|null, is_default:boolean}}
   */
  getKernelSettings() {
    return readKernelSettings(this.cfg.kernelSettingsFile);
  }

  /**
   * Save the kernel list. Every version must be offered by get-kernel-list AND downloaded, with a
   * whole-number weight above 0; a version without a weight is not allowed, leave it out instead.
   * Saving a different list restarts the quota count.
   * @param {{versions:{version:string, weight:number}[]}} settings
   * @throws {KernelVersionError} .code EMPTY | BAD_VERSION | DUPLICATE | BAD_WEIGHT | NOT_LISTED | NOT_DOWNLOADED, .version
   */
  async saveKernelSettings({ versions } = {}) {
    const clean = validateKernelVersions(versions, await this.chromeKernels({ refresh: true }));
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
  async chromeKernels({ refresh = false } = {}) {
    if (refresh || !this.kernelCache || Date.now() - this.kernelCache.at > KERNEL_LIST_TTL_MS) {
      const data = await this.call('get-kernel-list', { kernel_type: 'Chrome' });
      this.kernelCache = { at: Date.now(), list: data?.list ?? [] };
    }
    return this.kernelCache.list;
  }

  /** Throws when AdsPower has not downloaded Chrome `version`. Never downloads it. */
  async assertChromeKernelDownloaded(version) {
    if (isChromeDownloaded(await this.chromeKernels(), version)) return;
    if (isChromeDownloaded(await this.chromeKernels({ refresh: true }), version)) return;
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
      throw new Error('ADS_TEST_PROXY_IDS is empty: set 1-2 free saved proxy ids in .env (see scripts/adspower-free-proxies.mjs). Browser tests do not run without a proxy.');
    }
    return { proxyid: ids[index % ids.length] };
  }

  /**
   * Update fields of a profile (profile_id required): name, remark, group, proxy, cookie, ...
   * fingerprint_config is REFUSED. Measured 2026-11-15 (TEST profiles): through the CLI there is no
   * way to update it and keep rule 7 for Chrome 155-157:
   *   - without browser_kernel_config the CLI fills version "latest";
   *   - the CLI schema rejects "155".."157" (accepts up to 144);
   *   - "ua_auto" is rejected by the update endpoint ("browser_kernel_config->version value error"),
   *     although create accepts it.
   * Noise seeds: use writeNoiseSeeds. Anything else in fingerprint_config: recreate the profile.
   */
  async updateProfile(profileId, fields = {}) {
    if (fields.fingerprint_config) {
      throw new KernelVersionError(
        'updateProfile: fingerprint_config cannot be updated safely through the ads CLI (kernel would become "latest" or the API refuses ua_auto). Use writeNoiseSeeds for noise seeds; recreate the profile for other fingerprint fields.',
        { code: 'UPDATE_FINGERPRINT_UNSUPPORTED' },
      );
    }
    // Any write means the profile is no longer provably empty: it leaves the fresh registry first.
    this.#fresh.delete(profileId);
    return this.call('update-browser', { ...fields, profile_id: profileId });
  }

  /** True while `profileId` was created empty by this process and nothing has been written to it. */
  isFresh(profileId) {
    return this.#fresh.has(profileId);
  }

  /**
   * Delete profiles that were created EMPTY by this process and failed the verify gate. Rule 1
   * (owner decision 2026-12-01, "xoa luon"): a just-created profile that failed the gate holds nothing
   * worth a retire bundle, so it is deleted directly. Guards, all checked before anything is deleted:
   *   - every id is in this process's fresh registry (createProfile(..., { fresh: true })): created
   *     without cookie, password, 2FA key, tabs, platform or username, never updated since, and never
   *     opened except by the gate itself (openProfile with gateOpen: true);
   *   - the profile still exists under the name it was created with.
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
    const found = await this.listProfiles({ profile_id: ids });
    const bad = ids.filter((id) => !found.some((p) => p.profile_id === id && String(p.name ?? '') === this.#fresh.get(id)));
    if (bad.length) throw refuseDelete(`fresh profiles not found or renamed since creation: ${bad.join(', ')}`);
    const res = await this.call('delete-browser', { profile_id: ids });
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
   *   flow (src/session/lifecycle.js) after it saved and checked the bundle. Exactly one id. The
   *   wrapper checks on its own that the bundle file is under data/, belongs to this profile, and
   *   that its browser-data backup folder exists; otherwise it refuses.
   * @throws {Error} err.code = 'DELETE_REFUSED'
   */
  async deleteProfiles(profileIds, { retire } = {}) {
    const ids = [].concat(profileIds);
    if (!ids.length) throw refuseDelete('no profile id given');
    if (retire) {
      checkRetireBundle(ids, retire);
      return this.call('delete-browser', { profile_id: ids });
    }
    const found = await this.listProfiles({ profile_id: ids });
    const bad = ids.filter((id) => !found.some((p) => p.profile_id === id && String(p.name).startsWith('TEST-')));
    if (bad.length) {
      throw refuseDelete(`not TEST- profiles (or not found): ${bad.join(', ')}. Real profiles are deleted only through retire (rule 1).`);
    }
    return this.call('delete-browser', { profile_id: ids });
  }

  /** Delete only profiles whose current name starts with TEST_PREFIX. Throws before deleting anything otherwise. */
  async deleteTestProfiles(profileIds) {
    const ids = [].concat(profileIds);
    const found = await this.listProfiles({ profile_id: ids });
    const bad = ids.filter((id) => !found.some((p) => p.profile_id === id && String(p.name).startsWith(TEST_PREFIX)));
    if (bad.length) throw refuseDelete(`not test profiles (or not found): ${bad.join(', ')}`);
    return this.call('delete-browser', { profile_id: ids });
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
    // An open can put data in a profile (a person logs in), so it ends "freshly created and empty" -
    // except the verify gate's own open (gateOpen: true), which only loads the local probe page.
    const { gateOpen, ...openOptions } = options;
    if (!gateOpen) this.#fresh.delete(profileId);
    // headless defaults to this.cfg.headless ("1" = hidden, from ADS_HEADLESS); options.headless wins.
    const data = await this.call('open-browser', { headless: this.cfg.headless, ...openOptions, profile_id: profileId });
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
   * The four noise seeds of a profile, read from its running browser (see noise.js). Windows only.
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

  /**
   * Write the four noise seeds of a profile (e.g. the source's, onto the profile recreated from it).
   * The ONLY call that bypasses the `ads` CLI (owner-approved exception, CLAUDE.md): the CLI drops
   * these fields, and create-browser ignores them, so create first, then call this.
   * Sends POST /api/v2/browser-profile/update with { profile_id, fingerprint_config: { <seeds> } }
   * and nothing else (no browser_kernel_config: kernel and UA stay as they are). Goes through the
   * same rate-limit queue. Takes effect at the next open.
   * @param {string} profileId
   * @param {{canvas_id?:number|string, webgl_image_id?:number|string, audio_id?:number|string, client_rects_id?:number|string}} seeds
   *        null/undefined fields are left out
   * @returns {Promise<object>} API data
   */
  async writeNoiseSeeds(profileId, seeds) {
    return this.#directFingerprintUpdate(profileId, seedsForWrite(seeds), 'noise seeds');
  }

  /**
   * Pin a clean navigator.languages onto a profile via the owner-approved direct Local-API update
   * (owner approved 2026-12-01, "Fix fr-FR qua API"). Measured 2026-12-01: a pin through the `ads` CLI
   * create did not take effect, so a direct update after create is the working route (same path as the
   * noise seeds). Call AFTER create and BEFORE the first open, like writeNoiseSeeds. Sends
   * { fingerprint_config: { language, language_switch, page_language_switch } } (AdsPower's field is
   * `language`, singular) and nothing else — no browser_kernel_config, so kernel and UA stay. Goes
   * through the rate-limit queue.
   * Validates its input (languageFields): throws before any call on a bad array or switch value.
   * @param {string} profileId
   * @param {{languages:string[], language_switch?:'0'|'1', page_language_switch?:'0'|'1'}} fields
   *        languages: a non-empty array of BCP-47-ish tags; switches default to '0' / '1'
   * @returns {Promise<object>} API data
   */
  async writeLanguages(profileId, fields = {}) {
    return this.#directFingerprintUpdate(profileId, languageFields(fields), 'languages');
  }

  /**
   * The owner-approved direct Local-API write (CLAUDE.md exception): POST /api/v2/browser-profile/update
   * with only { profile_id, fingerprint_config: <fields> } — no browser_kernel_config, so kernel and UA
   * stay. The narrow route for the few fingerprint_config fields the `ads` CLI drops (noise seeds and,
   * since 2026-12-01, the language fields). Key goes in the Authorization header, only to 127.0.0.1;
   * goes through the same rate-limit queue and retries on "too many request". Takes effect next open.
   * @param {string} profileId
   * @param {object} fingerprintConfig the fingerprint_config fields to write (and nothing else)
   * @param {string} label short name for the command / error message, e.g. 'noise seeds' | 'languages'
   */
  async #directFingerprintUpdate(profileId, fingerprintConfig, label) {
    if (!this.cfg.apiKey) throw new Error('ADS_API_KEY is empty. Copy .env.example to .env and fill in the AdsPower API key.');
    const body = { profile_id: profileId, fingerprint_config: fingerprintConfig };
    const command = `POST /api/v2/browser-profile/update (${label})`;
    for (let attempt = 0; ; attempt++) {
      const res = await this.schedule(false, async () => {
        const r = await fetch(`http://127.0.0.1:${this.cfg.port}/api/v2/browser-profile/update`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.cfg.apiKey}` },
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
    const hit = items.find((x) => x.profile_id === profileId) ?? items[0];
    return hit?.ua ?? null;
  }

  /**
   * What AdsPower reports about a profile's setup.
   * fingerprint_config / user_proxy_config are null when the list endpoint does not return them.
   */
  async getProfileConfig(profileId) {
    const profile = await this.getProfile(profileId);
    if (!profile) throw new Error(`Profile not found: ${profileId}`);
    const ua = await this.getUAString(profileId);
    return {
      profile,
      fingerprint_config: profile.fingerprint_config ?? null,
      user_proxy_config: profile.user_proxy_config ?? null,
      ua,
    };
  }
}
