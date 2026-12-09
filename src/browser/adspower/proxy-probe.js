// The country of a saved proxy nothing has measured yet, through a PROBE profile: an empty profile created on that
// proxy, opened once (hidden, AdsPower's own proxy check on its start page), read, and deleted at once.
// Rule 1, second exception (CLAUDE.md, owner 2026-12-03, "Chọn A"). The direct delete below is only for such a
// profile, and only while every condition of the exception holds; otherwise the profile stays and is reported
// (it then goes through retire). It is not exported: nothing else can delete through it.
//
// The probe is created with a named Chrome version (rule 7: kernel and User-Agent equal). That create path writes
// nothing after the create (no launch args, languages or client hints) and is not counted in the kernel ledger.
import crypto from 'node:crypto';
import { pickByShare } from './kernel.js';
import { readLedgerVersions } from './kernel-settings.js';
import { localCheck } from './proxy-detect.js';
import { FRESH_FORBIDDEN } from './new-profile-plan.js';
import { COUNTRY_OPEN, ProxyCountryError, measureProfileCountry, proxyCountries, savedProxies, ofProxy, ofProfile, isProbeName } from './proxy-country.js';

export const PROBE_PREFIX = 'PROBE-';
/** A probe left behind is nobody's use of its proxy (proxy-book.js). */
export { isProbeName };

export class ProbeError extends Error {
  /**
   * @param {'PROBE_NOT_OURS'|'PROBE_NAME'|'PROBE_NOT_EMPTY'|'PROBE_WRITTEN'|'PROBE_OPEN_COUNT'|'PROBE_OPEN_OPTIONS'
   *   |'PROBE_OPEN_FAILED'|'PROBE_OPENED_ELSEWHERE'|'PROBE_STILL_OPEN'|'PROBE_NOT_FOUND'|'PROBE_DELETE_FAILED'|'PROBE_NO_SLOT'|'PROBE_CREATE_FAILED'|'PROXY_IN_USE'|'PROXY_ADDRESS_LOCAL'} code
   */
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'ProbeError';
    this.code = code;
    Object.assign(this, extra);
  }
}

/** Commands that leave a probe as it was created. Any other command naming it counts as a write. */
const HARMLESS = new Set(['get-browser-list', 'get-browser-active', 'close-browser', 'delete-browser']);
/** What a command was given as an object: a JSON string is read, any other string stays a bare token. */
export function paramsOf(params) {
  if (typeof params !== 'string') return params;
  try {
    const read = JSON.parse(params);
    if (read && typeof read === 'object') return read;
  } catch {
    // not JSON
  }
  return params.trim();
}
/** profile_no, profileNo, serial_number, SerialNumber, ... Matching too much only keeps a probe. */
const isNumberKey = (key) => /profileno|serialnumber/.test(String(key).toLowerCase().replace(/_/g, ''));

const SLOT_REFUSAL = /exceeds the (limit of \d+|package limit)/i;
const KEEP = 'Profile được giữ lại; xóa qua retire.';
/** Why a command failed, in our words: a raw message may hold a full path or what a command was sent. It stays in cause. */
const why = (err) => (err?.name === 'KernelVersionError' ? err.message : err?.timedOut ? 'quá thời gian chờ' : 'AdsPower báo lỗi');

/**
 * Checked on the body of every create of a PROBE profile, right before it is sent: nothing that puts data in it.
 * @throws {ProbeError} PROBE_NOT_EMPTY
 */
export function assertEmptyProbeBody(body) {
  const filled = FRESH_FORBIDDEN.filter((k) => body[k] !== undefined && body[k] !== '' && !(Array.isArray(body[k]) && !body[k].length));
  if (filled.length) throw new ProbeError('PROBE_NOT_EMPTY', `Không tạo profile dò "${body.name}": thân lệnh tạo có dữ liệu (${filled.join(', ')}).`);
}

// get-browser-list's last_open_time. Measured 2026-12-03 (TEST, hidden): "0" after create; each open sets it to the
// second of that open; a close leaves it. So an open this process did not send shows as another value.
const neverOpened = (v) => ['', '0'].includes(String(v ?? '').trim());

/** Exactly the one open the exception allows: hidden, AdsPower's proxy check, nothing else asked for. */
const isProbeOpen = (params) => {
  const { profile_id: _id, ...rest } = params;
  const keys = Object.keys(COUNTRY_OPEN);
  return Object.keys(rest).length === keys.length && keys.every((k) => rest[k] === COUNTRY_OPEN[k]) && rest.headless === '1' && rest.proxy_detection === '1';
};

/**
 * Which tracked profiles a command's parameters name: by id anywhere, by number under a profile-number key or as a bare
 * token. Also used for the fresh profiles of index.js.
 * @param {(id:string) => object|undefined} get the entry of an id  @param {() => Iterable<{profileNo?:string}>} all
 */
export function namedEntries(params, get, all) {
  const hit = new Set();
  const look = (value, key) => {
    if (Array.isArray(value)) for (const v of value) look(v, key);
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) look(v, k);
    else if (typeof value === 'string' || typeof value === 'number') {
      for (const part of String(value).split(',').map((p) => p.trim())) {
        if (get(part)) hit.add(get(part));
        if (!isNumberKey(key)) continue;
        for (const entry of all()) if (entry.profileNo && entry.profileNo === part) hit.add(entry);
      }
    }
  };
  const given = paramsOf(params);
  // A bare token is the CLI's shorthand: a profile id, or for some commands a profile number.
  look(given, typeof given === 'object' ? '' : 'profile_no');
  return [...hit];
}

/** The probes this process created and what has happened to them since. Lives and dies with the AdsPower object. */
export class ProbeRegistry {
  #entries = new Map();

  add(profileId, entry) {
    this.#entries.set(String(profileId), { ...entry, opens: 0, badOpen: false, written: false, openedBefore: false, ourStamp: null, openFailed: false });
  }

  get(profileId) { return this.#entries.get(String(profileId)) ?? null; }

  has(profileId) { return this.#entries.has(String(profileId)); }

  drop(profileId) { this.#entries.delete(String(profileId)); }

  /**
   * The probes a command's parameters name, whatever the key: the CLI points at profiles with profile_id, user_ids,
   * profile_no, ... (a string, an array or a comma list). An id counts under any key, a profile number under its own.
   */
  #named(params) {
    return namedEntries(params, (id) => this.get(id), () => this.#entries.values());
  }

  /**
   * Called for every command the wrapper sends, before it is sent.
   * @returns {((failed:boolean) => void)|undefined} for an open of a probe: to be called when the command has ended
   */
  note(command, params) {
    if (!this.#entries.size || !params) return undefined;
    const opened = [];
    for (const entry of this.#named(params)) {
      if (command === 'open-browser') {
        entry.opens += 1;
        if (!isProbeOpen(params)) entry.badOpen = true;
        opened.push(entry);
      } else if (!HARMLESS.has(command)) entry.written = true;
    }
    return opened.length ? (failed) => { for (const entry of opened) entry.openFailed = failed; } : undefined;
  }

  /** What the measurement read of the profile: before our open ('before') and while it was open ('open'). */
  saw(profileId, profile, phase) {
    const entry = this.get(profileId);
    const stamp = profile?.last_open_time;
    if (!entry || stamp === undefined || neverOpened(stamp)) return;
    if (phase === 'before') entry.openedBefore = true;
    else entry.ourStamp ??= String(stamp);
  }

  /** A write that does not go through the CLI (the direct fingerprint update). */
  noteWrite(profileId) {
    const entry = this.get(profileId);
    if (entry) entry.written = true;
  }
}

// get-browser-list's last_open_time of a profile nobody has opened.
export const showsAnOpen = (profile) => profile.last_open_time !== undefined && !neverOpened(profile.last_open_time);

/** Login data AdsPower's record shows on a profile. */
export const filledDataFields = (profile) => ['username', 'domain_name', 'platform'].filter((k) => String(profile[k] ?? '').trim() !== '');

/** What AdsPower's own record must still show for a profile that was created empty and left alone. */
function filledFields(profile) {
  return [...filledDataFields(profile), ...(String(profile.remark ?? '').trim() ? ['remark'] : [])];
}

const refuse = (profileId, code, why) => {
  throw new ProbeError(code, `Không xóa thẳng profile dò ${profileId}: ${why}. ${KEEP}`, { profileId });
};

/** The conditions the registry knows. Synchronous: it can stand right before the delete. */
function ownProbe(registry, profileId) {
  const entry = registry.get(profileId);
  if (!entry) refuse(profileId, 'PROBE_NOT_OURS', 'không phải profile dò do tiến trình đang chạy tạo');
  if (!entry.name.startsWith(PROBE_PREFIX)) refuse(profileId, 'PROBE_NAME', `tên không bắt đầu bằng ${PROBE_PREFIX}`);
  if (entry.written) refuse(profileId, 'PROBE_WRITTEN', 'đã có lệnh ghi vào từ lúc tạo');
  if (entry.opens !== 1) refuse(profileId, 'PROBE_OPEN_COUNT', `đã mở ${entry.opens} lần, phải đúng một lần`);
  if (entry.badOpen) refuse(profileId, 'PROBE_OPEN_OPTIONS', 'lần mở không đúng kiểu đo (ẩn, chỉ kiểm tra proxy)');
  // Rule 1 asks for exactly one open. AdsPower may report an error after it has started the browser (not measured).
  if (entry.openFailed) refuse(profileId, 'PROBE_OPEN_FAILED', 'lệnh mở bị lỗi, không chắc đã mở đúng một lần');
  return entry;
}

/**
 * An open from outside this process (AdsPower's window, another program) leaves another last_open_time. In doubt: no,
 * also when the stamp of our own open was never read.
 */
function openedOnlyByUs(entry, stamp) {
  return stamp !== undefined && !entry.openedBefore && entry.ourStamp !== null && String(stamp) === entry.ourStamp;
}

/** The registry's conditions, then those AdsPower's own record shows. Throws ProbeError. Deletes nothing. */
export async function assertDeletable(ads, registry, profileId) {
  const entry = ownProbe(registry, profileId);
  const found = (await ads.listProfiles({ profile_id: [profileId] }, { account: entry.account })).find((p) => p.profile_id === profileId);
  if (!found) refuse(profileId, 'PROBE_NOT_FOUND', 'AdsPower không còn liệt kê profile này');
  if (String(found.name ?? '') !== entry.name) refuse(profileId, 'PROBE_NAME', 'tên đã bị đổi');
  const filled = filledFields(found);
  if (filled.length) refuse(profileId, 'PROBE_NOT_EMPTY', `profile không còn rỗng (${filled.join(', ')})`);
  if (ofProfile(found) !== entry.endpoint) refuse(profileId, 'PROBE_NOT_EMPTY', 'proxy của profile không còn là proxy lúc tạo');
  if (!openedOnlyByUs(entry, found.last_open_time)) refuse(profileId, 'PROBE_OPENED_ELSEWHERE', 'AdsPower ghi một lần mở không phải lần đo');
}

/**
 * The direct delete of the exception. Closes first (`closed`: the measurement already closed it and saw it Inactive),
 * checks every condition, deletes this one profile.
 */
async function deleteProbe(ads, registry, profileId, { closed = false } = {}) {
  if (!registry.has(profileId)) ownProbe(registry, profileId); // throws before anything touches the profile
  if (!closed) {
    try {
      await ads.closeAndConfirm(profileId);
    } catch (err) {
      throw new ProbeError('PROBE_STILL_OPEN', `Không xóa thẳng profile dò ${profileId}: trình duyệt chưa đóng được. ${KEEP}`, { profileId, cause: err });
    }
  }
  await assertDeletable(ads, registry, profileId);
  // Something may have been sent to the profile while the list call ran: look once more, nothing awaited between.
  const { account } = ownProbe(registry, profileId);
  try {
    await ads.call('delete-browser', { profile_id: [profileId] }, { account });
  } catch (err) {
    throw new ProbeError('PROBE_DELETE_FAILED', `AdsPower không xóa profile dò ${profileId} (${why(err)}). ${KEEP}`, { profileId, cause: err });
  }
  registry.drop(profileId);
}

/** Is a profile on this proxy open right now? The probe must not run beside it. */
async function openOnProxy(ads, endpoint, account, profiles) {
  const sharing = profiles.filter((p) => ofProfile(p) === endpoint);
  if (!sharing.length) return [];
  const opened = new Set(((await ads.call('get-opened-browser', undefined, { account }))?.list ?? []).map((b) => b.user_id ?? b.profile_id));
  const open = [];
  for (const p of sharing) if (opened.has(p.profile_id) || (await ads.getActive(p.profile_id)).active) open.push(p.profile_id);
  return open;
}

/**
 * The country of one saved proxy: what is already known, else measured through a probe profile.
 * Needs one free slot of the AdsPower plan; nothing is ever deleted to make one.
 * The saved proxies and the profiles are read once (`pre`: a read the caller has just made).
 * onCountry({proxyId, country, profileId}) runs once the probe is closed and deleted, before the caller's own tidying.
 * @returns {Promise<{proxyId:string, country:string, source:'open'|'profiles', measuredAt:string|null, probed:boolean, profileId?:string}>}
 * @throws {ProbeError|ProxyCountryError} .proxyId; .profileId and .probeDeleted when a probe was created
 */
export async function probeProxyCountry(ads, registry, proxyId, { timeoutMs, pollMs, now, onCountry, pre } = {}) {
  const id = String(proxyId);
  const account = 'real'; // createProfile puts every profile not named TEST on the real account
  const fail = (err) => { err.proxyId ??= id; return err; };
  const saved = pre?.saved ?? await savedProxies(ads, account);
  const profiles = pre?.profiles ?? await ads.listProfiles({}, { account });
  const known = (await proxyCountries(ads, { proxyIds: [id], saved, profiles, account })).get(id);
  if (!known.error) return { proxyId: id, country: known.country, source: known.source, measuredAt: known.measuredAt, probed: false };
  // Disagreeing records are measurements too: the exception is for a proxy with none.
  if (known.error !== 'PROXY_COUNTRY_UNMEASURED') throw fail(new ProxyCountryError(known.error, known.message, { countries: known.countries }));
  const proxy = saved.find((p) => String(p.proxy_id) === id); // there: proxyCountries found it in this list
  const endpoint = ofProxy(proxy);
  // A probe browses through the proxy: never through an address of this machine.
  if ((await localCheck(String(proxy.host ?? '').split('@').pop(), proxy.port, { apiPort: ads.cfg.port, resolve: ads.resolveHost })).local) {
    throw fail(new ProbeError('PROXY_ADDRESS_LOCAL', `Proxy ${id} ở địa chỉ nội bộ của máy: không dò.`));
  }
  const busy = await openOnProxy(ads, endpoint, account, profiles);
  if (busy.length) throw fail(new ProbeError('PROXY_IN_USE', `Proxy ${id} đang được ${busy.length} profile mở: đo sau khi đóng.`, { profiles: busy }));

  const settings = ads.getKernelSettings();
  const version = pickByShare(settings.versions, readLedgerVersions(ads.cfg.kernelLedgerFile, settings.updated_at));
  const name = `${PROBE_PREFIX}p${id}-${crypto.randomBytes(3).toString('hex')}`;
  let created;
  try {
    created = await ads.createProfile({ name, proxyid: id, fingerprint_config: { browser_kernel_config: { version } } });
    if (!created?.profile_id) throw new Error('create-browser trả về không có profile_id');
  } catch (err) {
    const left = err?.profile?.profile_id;
    if (left) {
      // The profile exists although the create failed. It was never opened, so it cannot be deleted from here.
      registry.add(left, { name, account, proxyId: id, endpoint, profileNo: err.profile.profile_no ? String(err.profile.profile_no) : null });
      throw fail(new ProbeError('PROBE_CREATE_FAILED', `Profile dò ${left} đã tạo nhưng lệnh tạo báo lỗi (${why(err)}). ${KEEP}`, { probeName: name, profileId: left, probeDeleted: false, cause: err }));
    }
    const full = SLOT_REFUSAL.exec(String(err?.message));
    if (full) {
      throw fail(new ProbeError('PROBE_NO_SLOT', `Hết chỗ trong hạn mức AdsPower, chưa tạo profile dò (không xóa gì để lấy chỗ). AdsPower báo: ${full[0]}.`, { cause: err }));
    }
    throw fail(new ProbeError('PROBE_CREATE_FAILED', `Không tạo được profile dò "${name}" (${why(err)}). Kiểm danh sách profile dò còn sót.`, { probeName: name, cause: err })); // not `name`: that is the error's own
  }

  const profileId = created.profile_id;
  registry.add(profileId, { name, account, proxyId: id, endpoint, profileNo: created.profile_no ? String(created.profile_no) : null });
  let measured = null;
  let measureError = null;
  try {
    measured = await measureProfileCountry(ads, profileId, { account, proxyId: id, saved, onRead: (p, phase) => registry.saw(profileId, p, phase), ...(timeoutMs ? { timeoutMs } : {}), ...(pollMs ? { pollMs } : {}), ...(now ? { now } : {}) });
  } catch (err) {
    measureError = err;
  } finally {
    // Runs whatever happened above. A refusal here wins over the measurement's own error, which rides along.
    try {
      await deleteProbe(ads, registry, profileId, { closed: measured !== null });
    } catch (err) {
      const refused = err instanceof ProbeError ? err
        : new ProbeError('PROBE_DELETE_FAILED', `Chưa xóa được profile dò ${profileId} (${why(err)}).`, { profileId, cause: err });
      Object.assign(refused, { proxyId: id, profileId, probeDeleted: false, country: measured?.country, measureError });
      throw refused;
    }
  }
  if (measureError) throw Object.assign(fail(measureError), { profileId, probeDeleted: true });
  try {
    onCountry?.({ proxyId: id, country: measured.country, profileId });
  } catch {
    // telling is not measuring
  }
  return { proxyId: id, country: measured.country, source: 'open', measuredAt: measured.measuredAt, probed: true, profileId };
}

/**
 * Probe the saved proxies nothing has measured, one after another. A proxy that fails and leaves nothing behind is
 * passed over. The run ends at the first probe that has to be kept (PROBE_KEPT, listed in `kept`), so they cannot
 * pile up, and when the plan is full (PROBE_NO_SLOT).
 * @param {object} [options]
 * @param {(string|number)[]} [options.proxyIds]  default: every saved proxy; known countries are skipped
 * @param {(p:{index:number, total:number, result:object}) => void} [options.onProgress]
 * @returns {Promise<{results:{proxyId:string, status:'measured'|'known'|'skipped'|'failed', country?:string, code?:string,
 *   message?:string, profileId?:string, probeDeleted?:boolean, ms:number}[], stopped:'PROBE_NO_SLOT'|'PROBE_KEPT'|null, notRun:string[],
 *   kept:{proxyId:string, profileId:string, code:string, message:string}[]}>}  kept: probes left behind, to retire
 */
export async function probeUnmeasuredProxies(ads, registry, { proxyIds, onProgress, ...measure } = {}) {
  const saved = await savedProxies(ads, 'real');
  const profiles = await ads.listProfiles({}, { account: 'real' });
  const all = await proxyCountries(ads, { proxyIds, saved, profiles, account: 'real' });
  const todo = [...all].filter(([, v]) => proxyIds || v.error === 'PROXY_COUNTRY_UNMEASURED').map(([id]) => id);
  const results = [];
  let stopped = null;
  for (const [index, id] of todo.entries()) {
    const started = Date.now();
    let result;
    try {
      // Only the first proxy may use the lists above: by the next one a probe has taken minutes of them.
      const r = await probeProxyCountry(ads, registry, id, { ...measure, ...(index === 0 ? { pre: { saved, profiles } } : {}) });
      result = { proxyId: id, status: r.probed ? 'measured' : 'known', country: r.country, ...(r.probed ? { profileId: r.profileId, probeDeleted: true } : {}) };
    } catch (err) {
      const skipped = ['PROXY_IN_USE', 'PROXY_NOT_FOUND', 'PROXY_COUNTRY_CONFLICT', 'PROXY_ADDRESS_LOCAL'].includes(err.code);
      const ours = ['ProbeError', 'ProxyCountryError'].includes(err.name);
      result = {
        proxyId: id, status: skipped ? 'skipped' : 'failed', code: err.code ?? 'ERROR', message: ours ? err.message : `Đo hỏng: ${why(err)}.`,
        ...(err.country ? { country: err.country } : {}), ...(err.profileId ? { profileId: err.profileId, probeDeleted: err.probeDeleted === true } : {}),
      };
      if (result.code === 'PROBE_NO_SLOT') stopped = result.code;
      else if (result.probeDeleted === false) stopped = 'PROBE_KEPT';
    }
    result.ms = Date.now() - started;
    results.push(result);
    onProgress?.({ index: index + 1, total: todo.length, result });
    if (stopped) break;
  }
  const kept = results.filter((r) => r.probeDeleted === false).map(({ proxyId, profileId, code, message }) => ({ proxyId, profileId, code, message }));
  return { results, stopped, notRun: todo.slice(results.length), kept };
}

/**
 * PROBE profiles AdsPower still lists that no probe of this process is working on: left by a process that died, or
 * kept after a refusal. Read-only: they are reported, never deleted from here (rule 1: retire).
 * @returns {Promise<{profileId:string, name:string, createdHere:boolean}[]>}
 */
export async function listProbeOrphans(ads, registry) {
  const profiles = await ads.listProfiles({}, { account: 'real' });
  return profiles.filter((p) => String(p.name ?? '').startsWith(PROBE_PREFIX))
    .map((p) => ({ profileId: p.profile_id, name: p.name, createdHere: registry.has(p.profile_id) }));
}
