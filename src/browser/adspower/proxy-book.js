// The saved proxies of AdsPower as a book a person works with: add pasted ones, name and tag them, hand out unused
// ones to new profiles, move a profile to another one. Design approved 2026-12-03.
//
// Logins: AdsPower hands them back in get-proxy-list, and the CLI repeats a command's parameters in its output. So
// nothing here returns a password except proxyLines (the copy-accounts button, owner 2026-12-04); only listProxies has a
// user field (owner, 2026-12-03: «Hiện cả user proxy»), and a
// name or tag is hidden or refused for a password only; errors of the writing commands are rewritten (never the CLI's own error
// object, its stdout or its cause), nothing is logged, and the one file written holds ids, digests and tags.
//
// "Add" and "rename" go through create-proxy / update-proxy; the CLI cannot write AdsPower's own proxy tags
// (adspower-browser 2.1.6 schemas), so the person's tags live in data/proxy-meta.json.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { withFileLock } from './kernel-settings.js';
import { languagesForCountry } from './languages.js';
import { countryCode, digest, forgetProxies, leftOverProfiles, noteMoved, ofProfile, ofProxy, proxyCountries, savedProxies } from './proxy-country.js';
import { isProbeName } from './proxy-probe.js';
import { detectProxyType, localCheck, onceResolver } from './proxy-detect.js';
import { readTrash, showsProxy, trashedOn, withReadConfig } from './recycle-bin.js';
import { PROXY_TYPES, parseProxyLines, readHost, readPort } from './proxy-input.js';

export const NAME_MAX = 100;
export const TAG_MAX = 30;
export const TAGS_MAX = 10;
export const NOTE_MAX = 200;
/** Most saved proxies one deleteProxies call takes. */
export const DELETE_MAX = 50;
/** Lines one addProxies call takes, the time it gives the hosts, and how many it asks side by side. */
export const LIST_MAX = 200;
export const ADD_BUDGET_MS = 60_000;
const CHECKS_AT_ONCE = 10;
/** How long pickFreeProxies keeps a proxy for its caller when nothing releases it. */
export const HOLD_MS = 15 * 60_000;

export class ProxyBookError extends Error {
  /**
   * @param {'PROXY_LIST_INVALID'|'PROXY_ITEM_INVALID'|'PROXY_CREATE_FAILED'|'PROXY_UPDATE_FAILED'|'PROXY_NOT_FOUND'
   *   |'PROXY_NAME_INVALID'|'PROXY_TAG_INVALID'|'PROXY_SECRET_IN_TEXT'|'PROXY_META_BROKEN'|'PROXY_COUNT_INVALID'
   *   |'PROXY_FREE_SHORT'|'PROXY_IN_USE'|'PROXY_COUNTRY_UNMEASURED'|'PROFILE_NOT_FOUND'|'PROFILE_OPEN'
   *   |'PROXY_LIST_TOO_LONG'|'PROXY_META_UNWRITABLE'|'PROFILE_PROXY_FAILED'|'PROXY_READ_FAILED'|'GROUP_NAME_INVALID'
   *   |'PROXY_NOTE_INVALID'} code
   */
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'ProxyBookError';
    this.code = code;
    Object.assign(this, extra);
  }
}

// ---- logins stay inside ------------------------------------------------------

const fieldsOf = (proxies, keys) => [...new Set(proxies.flatMap((p) => keys.map((k) => String(p[k] ?? ''))).filter(Boolean))];
/** Everything of a login: what an error message may never hold. */
const secretsOf = (proxies) => fieldsOf(proxies, ['user', 'password', 'pass', 'proxy_url']);
/**
 * What is hidden or refused in a text a person chose (names, tags): passwords and refresh addresses. Not the user,
 * which listProxies shows (owner, 2026-12-03: «Hiện cả user proxy»).
 */
const passwordsOf = (proxies) => fieldsOf(proxies, ['password', 'pass', 'proxy_url']);
/** A login written into a profile itself, in the shape of a saved one. */
const inlineLogin = (profile) => ({ password: profile.user_proxy_config?.proxy_password, proxy_url: profile.user_proxy_config?.proxy_url });

/** Does a text a person will see hold a login? A one- or two-letter login only counts as a word of its own. */
function holdsSecret(text, secrets) {
  const t = String(text).toLowerCase();
  const words = t.split(/[^\p{L}\p{N}]+/u);
  return secrets.some((s) => (s.length >= 3 ? t.includes(s.toLowerCase()) : words.includes(s.toLowerCase())));
}

/**
 * What AdsPower or the CLI said, only if no login can be in it: cut before anything that looks like data, and dropped
 * whole when any four characters of a login (all of a shorter one) appear. Cutting a login out instead would leave
 * the rest of an echo that was shortened or escaped.
 */
function safeReason(err, secrets) {
  const said = String(err?.apiMessage ?? err?.message ?? '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  const text = said.replace(/\s+/g, ' ').split(/[{[]|\bparams\b|Executing command/i)[0].trim().slice(0, 160);
  const t = text.toLowerCase();
  const leaks = secrets.some((secret) => {
    const s = secret.toLowerCase();
    if (s.length <= 4) return t.includes(s) || t.includes(encodeURIComponent(s).toLowerCase());
    return Array.from({ length: s.length - 3 }, (_, i) => s.slice(i, i + 4)).some((part) => t.includes(part));
  });
  return leaks ? '' : text;
}

const told = (err, secrets) => {
  if (err?.timedOut) return 'quá thời gian chờ: AdsPower có thể đã làm xong, xem lại danh sách';
  return safeReason(err, secrets) || 'không chép câu báo của AdsPower vì có thể chứa mật khẩu';
};

/**
 * AdsPower's two lists carry every proxy login, and a read can fail before any login is known to filter by:
 * nothing AdsPower or the CLI said is copied, only which known kind of failure it was.
 */
async function reading(work) {
  try {
    return await work();
  } catch (err) {
    if (err instanceof ProxyBookError) throw err;
    const said = String(err?.apiMessage ?? '');
    const kind = err?.timedOut ? ': quá thời gian chờ' : /api[- ]?key/i.test(said) ? ': API key không khớp tài khoản'
      : /too many request|rate limit|频繁/i.test(said) ? ': gọi quá nhanh' : '';
    throw new ProxyBookError('PROXY_READ_FAILED', `Không đọc được danh sách từ AdsPower${kind}.`);
  }
}

const readSaved = (ads, account) => reading(() => savedProxies(ads, account));

// ---- tags (data/proxy-meta.json) ---------------------------------------------

const META_NAME = 'data/proxy-meta.json'; // what a message calls the file: never its full path

function readMeta(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new ProxyBookError('PROXY_META_BROKEN', `Không đọc được ${META_NAME} (${err.code}).`);
  }
  try {
    const { proxies } = JSON.parse(text);
    if (proxies && typeof proxies === 'object' && !Array.isArray(proxies)) return proxies;
  } catch {
    // damaged: said below, never overwritten
  }
  throw new ProxyBookError('PROXY_META_BROKEN', `${META_NAME} bị hỏng: sửa hoặc xóa tệp đó. Chưa ghi gì đè lên.`);
}

function writeMeta(file, proxies) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ proxies }, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

/** The person's tags of a saved proxy: only while it still is the endpoint they were given to. */
function ownTags(meta, proxy) {
  const here = ofProxy(proxy);
  const entry = meta[String(proxy.proxy_id)];
  return here && entry?.endpoint === digest(here) && Array.isArray(entry.tags) ? entry.tags.map(String) : [];
}

/** The person's note on a saved proxy, under the same condition as the tags. */
function ownNote(meta, proxy) {
  const here = ofProxy(proxy);
  const entry = meta[String(proxy.proxy_id)];
  return here && entry?.endpoint === digest(here) && typeof entry.note === 'string' ? entry.note : '';
}

const noteOf = (meta, proxy, secrets) => {
  const note = ownNote(meta, proxy);
  return holdsSecret(note, secrets) ? '' : note;
};

/** AdsPower's own tags (read only; none seen on this account, 2026-12-03: both likely shapes are read). */
const adsTags = (proxy) => (Array.isArray(proxy.proxy_tags) ? proxy.proxy_tags : [])
  .map((t) => (typeof t === 'string' ? t : t?.name ?? t?.tag_name)).filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim());

const tagsOf = (meta, proxy, secrets) => [...new Set([...ownTags(meta, proxy), ...adsTags(proxy)])].filter((t) => !holdsSecret(t, secrets));

// ---- the list ----------------------------------------------------------------

const missing = (v) => v === undefined || v === null || v === '';
/** Does AdsPower say anything of its own about the use of this proxy? */
const reportsUse = (p) => !missing(p.profile_count) || !missing(p.related_profile_no);
const warned = new WeakSet();

/** Does any proxy of this list carry AdsPower's use fields? When none does, only the profile list can tell. */
function carriesUse(ads, saved) {
  const carried = saved.some(reportsUse);
  if (!carried && saved.length && !warned.has(ads)) {
    warned.add(ads);
    console.warn('[adspower] get-proxy-list has no profile_count / related_profile_no: proxy use is judged by the profile list and the holds only');
  }
  return carried;
}

/**
 * How many profiles are on a saved proxy, by whichever record says most. In doubt it is in use.
 * A probe of this tool (running or left behind) is not a user, unless countProbes (the delete). A running one needs no
 * hold: its proxy's country is written only after its browser is closed, and no pick or change takes one without.
 */
function usedBy(proxy, profiles, carried, { countProbes = false } = {}) {
  const on = profilesOn(proxy, profiles);
  const probes = countProbes ? [] : on.filter((p) => isProbeName(p.name));
  const listed = on.length - probes.length;
  const count = proxy.profile_count;
  let counted = count === undefined || count === null || count === '' ? 0 : Number.isFinite(Number(count)) ? Number(count) : 1;
  const related = proxy.related_profile_no;
  // AdsPower reports use for other proxies and nothing for this one, and the list names nobody: not "unused".
  if (!on.length && carried && !reportsUse(proxy)) return 1;
  let named = Array.isArray(related) ? related.length
    : related && typeof related === 'object' ? Object.keys(related).length
      : String(related ?? '').split(',').filter((s) => s.trim() && s.trim() !== '0').length;
  // What AdsPower counted of the probes is taken off: only those it names by number (in doubt it is in use).
  const numbers = new Set((Array.isArray(related) ? related : related && typeof related === 'object' ? Object.values(related) : String(related ?? '').split(',')).map((n) => String(n).trim()));
  const theirs = probes.filter((p) => numbers.has(String(p.profile_no))).length;
  counted = Math.max(0, counted - theirs);
  named = Math.max(0, named - theirs);
  return Math.max(listed, counted, named);
}

/** Is this profile on a saved proxy: it names its id, or it has the same host, port and user? */
function isOn(proxy, profile) {
  const id = profile.proxyid;
  if (!missing(id) && String(id) === String(proxy.proxy_id)) return true;
  const here = ofProxy(proxy);
  return Boolean(here) && ofProfile(profile) === here;
}

/** The listed profiles that are on a saved proxy (by proxyid, or same host, port and user), by profile number. */
function profilesOn(proxy, profiles) {
  return profiles.filter((p) => isOn(proxy, p)).sort((a, b) => Number(a.profile_no) - Number(b.profile_no));
}

function namedProfile(profile, secrets) {
  const name = String(profile.name ?? '').trim();
  const own = passwordsOf([inlineLogin(profile)]); // may differ from the saved one
  return { profileId: String(profile.profile_id), no: String(profile.profile_no ?? ''), name: holdsSecret(name, [...secrets, ...own]) ? '' : name };
}

/**
 * The exit IP AdsPower records for the profiles on a proxy, when all that have one agree; else null. A profile this
 * tool moved here still shows the old proxy's IP until it is opened with the proxy check: left out.
 */
function exitIpOf(on, movedAway) {
  const seen = [...new Set(on.filter((p) => !movedAway(p)).map((p) => String(p.ip ?? '').trim()).filter(Boolean))];
  return seen.length === 1 && net.isIP(seen[0]) ? seen[0] : null;
}

function view(proxy, { profiles, countries, meta, secrets, testIds, carried, movedAway }) {
  const proxyId = String(proxy.proxy_id);
  const name = String(proxy.remark ?? '').trim();
  const on = profilesOn(proxy, profiles);
  return {
    proxyId,
    name: holdsSecret(name, secrets) ? '' : name,
    type: String(proxy.type ?? ''),
    host: String(proxy.host ?? '').split('@').pop(), // "user:pass@host" typed into the host field
    port: String(proxy.port ?? ''),
    country: countries.get(proxyId)?.country ?? null,
    tags: tagsOf(meta, proxy, secrets),
    note: noteOf(meta, proxy, secrets),
    appTags: [...new Set(adsTags(proxy))].filter((t) => !holdsSecret(t, secrets)), // AdsPower's own: read only
    usedBy: usedBy(proxy, profiles, carried),
    test: testIds.includes(proxyId),
    profiles: on.filter((p) => !isProbeName(p.name)).map((p) => namedProfile(p, secrets)),
    exitIp: exitIpOf(on, movedAway),
  };
}

const byId = (a, b) => Number(a.proxyId) - Number(b.proxyId) || a.proxyId.localeCompare(b.proxyId);

/** One read of everything a view needs. The raw items hold logins: they do not leave this module. */
async function readBook(ads, account) {
  const saved = await readSaved(ads, account);
  const profiles = await reading(() => ads.listProfiles({}, { account }));
  const countries = await proxyCountries(ads, { saved, profiles, account });
  return { saved, profiles, countries };
}

function viewsOf(ads, { saved, profiles, countries }) {
  const context = { profiles, countries, meta: readMeta(ads.cfg.proxyMetaFile), secrets: passwordsOf([...saved, ...profiles.map(inlineLogin)]), testIds: ads.cfg.testProxyIds, carried: carriesUse(ads, saved), movedAway: leftOverProfiles(ads.cfg.proxyCountryFile) };
  return saved.map((p) => view(p, context)).sort(byId);
}

/**
 * The user of a saved proxy's login, for listProxies alone. null: none, or it holds a password (one typed into the
 * wrong field, or a provider that uses the same text for both).
 */
function shownUser(proxy, passwords) {
  const user = String(proxy?.user ?? '');
  return user && !holdsSecret(user, passwords) ? user : null;
}

/**
 * Every saved proxy, with its login's user and never a password. Read-only.
 * @returns {Promise<{proxyId:string, name:string, type:string, host:string, port:string, country:string|null,
 *   tags:string[], note:string, appTags:string[], usedBy:number, test:boolean, profiles:{profileId:string, no:string, name:string}[],
 *   exitIp:string|null, user:string|null}[]>}  names: AdsPower's remark / profile name ('' when it holds a login). profiles: those
 *   listed on this host, port and user (usedBy can be higher). exitIp: as AdsPower last recorded it, not asked now.
 */
export async function listProxies(ads, { account } = {}) {
  const book = await readBook(ads, account);
  const passwords = passwordsOf([...book.saved, ...book.profiles.map(inlineLogin)]);
  const saved = new Map(book.saved.map((p) => [String(p.proxy_id), p]));
  // The user field is added here and nowhere else (errors keep treating the user as part of the login).
  return viewsOf(ads, book).map((v) => ({ ...v, user: shownUser(saved.get(v.proxyId), passwords) }));
}

// ---- copy accounts: the ONE place a proxy password leaves this layer ------------------------------------------------

/** Most ids one proxyLines call takes. */
export const LINES_MAX = LIST_MAX;

/** The line as a person pastes it, for one saved proxy; null when no accepted form reads back as the same proxy. */
function lineOf(proxy) {
  // The saved fields exactly as stored: nothing is rewritten, and the read-back below compares against these.
  const host = String(proxy.host ?? '');
  const port = String(proxy.port ?? '');
  const user = String(proxy.user ?? '');
  const pass = String(proxy.password ?? '');
  // Only http and socks5 have a line form. Any other type (socks4, https, ssh) or an EMPTY type has none: unrepresentable.
  const kind = String(proxy.type ?? '').trim().toLowerCase();
  if (kind !== 'http' && kind !== 'socks5') return null;
  const socks = kind === 'socks5';
  // A plain hostname / IPv4 (as readHost takes it) or an unbracketed IPv6; "@", spaces, "/" and the rest are refused.
  if (!(host.includes(':') ? net.isIPv6(host) : readHost(host) === host)) return null;
  if (!port || (user === '') !== (pass === '')) return null;
  const at = host.includes(':') ? `[${host}]` : host;
  const prefix = socks ? 'socks5://' : '';
  // Plain forms first; each candidate must read back (parseProxyLines) as this very proxy, or the next is tried.
  const forms = !user ? [`${prefix}${at}:${port}`]
    : socks ? [`socks5://${user}:${pass}@${at}:${port}`, `socks5://${at}:${port}:${user}:${pass}`]
      : [`${at}:${port}:${user}:${pass}`, `${user}:${pass}@${at}:${port}`];
  return forms.find((text) => {
    const read = parseProxyLines(text);
    const got = read.length === 1 ? read[0].proxy : null;
    return got && got.host === host && got.port === port && got.type === (socks ? 'socks5' : null)
      && (got.user ?? '') === user && (got.pass ?? '') === pass;
  }) ?? null;
}

/**
 * Saved proxies as copy-and-paste lines WITH their passwords. THIS IS THE ONLY FUNCTION OF THIS LAYER THAT RETURNS A
 * PROXY PASSWORD. It exists for the dashboard's "copy accounts" button, at the moment the owner clicks it (owner
 * decision 2026-12-04, asked what each copied line should hold: «Đủ cả mật khẩu»; his request: «khi chọn proxy cho
 * phép sao chép các tài khoản.»). No script, automated job or log may call it or record what it returns; the caller
 * hands the lines to the click's response and keeps nothing. Read-only: the saved list is read once per call (paged when there are more than 200 saved proxies), through the queue.
 *
 * Line forms (each one is checked to read back through parseProxyLines as the same host, port, user, password, type;
 * a password is never encoded, since parseProxyLines decodes nothing): http `host:port`, `host:port:user:pass`, and
 * `user:pass@host:port` when the first form would not read back (a password holding "@"); socks5
 * `socks5://host:port` and `socks5://user:pass@host:port`. IPv6 hosts are written in [ ]. Only saved types http and
 * socks5 (any case) have a line; socks4, https, ssh and an empty type are unrepresentable. The host is never rewritten:
 * one holding "@", a space, "/" or anything but a plain hostname, IPv4 or unbracketed IPv6 is unrepresentable.
 * @param {(string|number)[]} proxyIds  1 to 200 ids of digits; repeats count once
 * @param {object} [options]
 * @param {string} [options.account]
 * @returns {Promise<({proxyId:string, line:string}|{proxyId:string, error:'not-found'|'unrepresentable'})[]>} in the
 *   order asked. unrepresentable: no accepted form reads back as the same proxy (the proxy is never guessed).
 * @throws {ProxyBookError} nothing was read: PROXY_LIST_INVALID, PROXY_LIST_TOO_LONG, PROXY_READ_FAILED. Messages
 *   hold no host, user or password.
 */
export async function proxyLines(ads, proxyIds, { account } = {}) {
  const given = [].concat(proxyIds ?? []);
  let valid = given.length > 0;
  for (let i = 0; valid && i < given.length; i++) { // by index: a hole in a sparse array is not skipped (`every` would)
    valid = i in given && (typeof given[i] === 'string' || Number.isInteger(given[i])) && /^\d{1,20}$/.test(String(given[i]));
  }
  if (!valid) {
    throw new ProxyBookError('PROXY_LIST_INVALID', 'Chọn proxy cần chép bằng mã của chúng (chỉ chữ số): chưa đọc gì.');
  }
  const ids = [...new Set(given.map(String))];
  if (ids.length > LINES_MAX) throw new ProxyBookError('PROXY_LIST_TOO_LONG', `Mỗi lần chép tối đa ${LINES_MAX} proxy: chưa đọc gì.`);
  const saved = new Map((await readSaved(ads, account)).map((p) => [String(p.proxy_id), p]));
  return ids.map((proxyId) => {
    const proxy = saved.get(proxyId);
    if (!proxy) return { proxyId, error: 'not-found' };
    const line = lineOf(proxy);
    return line ? { proxyId, line } : { proxyId, error: 'unrepresentable' };
  });
}

function found(saved, proxyId) {
  const proxy = saved.find((p) => String(p.proxy_id) === String(proxyId));
  if (!proxy) throw new ProxyBookError('PROXY_NOT_FOUND', `AdsPower không có proxy đã lưu số ${proxyId}.`, { proxyId: String(proxyId) });
  return proxy;
}

// ---- adding ------------------------------------------------------------------

const turns = new Map();
/** Run `work` after every earlier work of the same key in this process has ended, however it ended. */
export function inTurn(key, work) {
  const run = (turns.get(key) ?? Promise.resolve()).then(work);
  turns.set(key, run.catch(() => {}));
  return run;
}

function readItem(item) {
  const p = item?.proxy;
  if (!p || typeof p !== 'object') return null;
  const host = readHost(String(p.host ?? '').includes(':') ? `[${p.host}]` : p.host);
  const port = readPort(p.port);
  const type = p.type ? String(p.type).toLowerCase() : null;
  const user = String(p.user ?? '');
  const pass = String(p.pass ?? '');
  if (!host || !port || (type && !PROXY_TYPES.includes(type)) || Boolean(user) !== Boolean(pass)) return null;
  return { type, host, port, user, pass };
}

const usableType = (type) => PROXY_TYPES.includes(String(type ?? '').toLowerCase());

/** An item that asks for a kind of proxy that is not taken. */
const otherKind = (item, line) => (item?.proxy?.type && !usableType(item.proxy.type) ? { code: 'PROXY_LINE_SCHEME', message: `Dòng ${line}: chỉ nhận HTTP và SOCKS5.` } : undefined);

/** The id create-proxy answers with, whatever the wrapping; null when it names none. */
function createdId(result) {
  let value = result?.proxy_id ?? result?.proxy_ids ?? result?.list ?? result;
  if (Array.isArray(value)) value = value.length === 1 ? value[0] : null;
  if (value && typeof value === 'object') value = value.proxy_id;
  return /^[A-Za-z0-9_-]+$/.test(String(value ?? '')) && typeof result === 'object' ? String(value) : null;
}

/**
 * Save pasted proxies (parseProxyLines output) in AdsPower, one create-proxy each, in order. A line without a protocol
 * is asked for it first (detectProxyType). A proxy is never saved twice (owner 2026-12-04: «nếu khớp proxy từng có rồi
 * thì đừng có nhân bản, nếu tài khoản thay đổi rồi thì cập nhật lại»): the same host, port and user as a saved proxy or
 * an earlier line is returned with existed: true; when the line's password differs from the saved one, the saved proxy
 * takes it (update-proxy, updated: true). The same host and port with another user: when exactly one saved proxy is on
 * that host and port and no earlier line of this paste took it, it takes the new user and password (updated: true);
 * two users of one host and port in one paste, or several saved ones, are separate proxies (a gateway's sessions). A
 * line without a login never removes a saved one. A line that fails does not stop the others.
 * @param {object[]} list  [{ line, proxy:{type|null, host, port, user?, pass?} } | { line, error }]
 * @returns {Promise<({line:number, proxyId:string, type:string, host:string, port:string, existed:boolean, updated?:true}
 *   | {line:number, error:{code:string, message:string}})[]>}
 */
export async function addProxies(ads, list, options = {}) { // options.allowLocal, .budgetMs: tests and measurements
  if (!Array.isArray(list)) throw new ProxyBookError('PROXY_LIST_INVALID', 'addProxies nhận danh sách do parseProxyLines trả về.');
  if (list.length > LIST_MAX) throw new ProxyBookError('PROXY_LIST_TOO_LONG', `Mỗi lần thêm tối đa ${LIST_MAX} dòng.`);
  const items = list.map((item, index) => {
    const line = item?.line ?? index + 1;
    const error = item?.error ?? otherKind(item, line);
    return { line, error, proxy: error ? null : readItem(item) };
  });
  // Outside the turn: looking a host up and asking it its protocol takes seconds, and must not hold up another add.
  const checked = await checkHosts(ads, items, options);
  // One at a time: two calls reading the list side by side would each create the proxy neither saw.
  return inTurn(`add ${scopeOf(ads)}`, () => saveItems(ads, items, checked, options));
}

const endpointOf = (p) => ofProxy({ host: p.host, port: p.port, user: p.user });
const hostPort = (p) => `${p.host} ${p.port}`;
/** Host (any case) and port, as the saved list and a pasted line both spell them. */
const placeOf = (p) => `${String(p.host ?? '').trim().toLowerCase()} ${String(p.port ?? '').trim()}`;

function byEndpoint(saved) {
  const known = new Map();
  for (const p of saved) if (ofProxy(p) && !known.has(ofProxy(p))) known.set(ofProxy(p), p);
  return known;
}

/** work()'s result, or null when it takes longer than ms. */
async function within(ms, work) {
  let timer;
  try {
    return await Promise.race([work(), new Promise((done) => { timer = setTimeout(done, ms, null); })]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * For every host:port not saved yet: is it local, and (when a line names no protocol) which does it speak. A few at a
 * time, all of it within budgetMs; what is not reached in time is not in the answer.
 * @returns {Promise<Map<string, {local:boolean, answer:object|null}>>}
 */
async function checkHosts(ads, items, { account, detect, allowLocal = false, budgetMs = ADD_BUDGET_MS }) {
  const known = byEndpoint(await readSaved(ads, account));
  const jobs = new Map();
  for (const { proxy } of items) {
    if (!proxy || known.has(endpointOf(proxy))) continue;
    const job = jobs.get(hostPort(proxy)) ?? { host: proxy.host, port: proxy.port, untyped: false };
    job.untyped ||= !proxy.type;
    jobs.set(hostPort(proxy), job);
  }
  const resolve = onceResolver(ads.resolveHost); // one lookup per name for the check and the detection
  const ask = detect ?? ((host, port) => detectProxyType(host, port, { apiPort: ads.cfg.port, resolve, allowLocal }));
  const deadline = Date.now() + budgetMs;
  const checked = new Map();
  const todo = [...jobs];
  const worker = async () => {
    for (let next = todo.shift(); next && Date.now() < deadline; next = todo.shift()) {
      const [key, job] = next;
      const found = await within(deadline - Date.now(), async () => {
        // Every proxy about to be saved is checked, one that names its protocol too: saved, it would be browsed through.
        const local = !allowLocal && (await localCheck(job.host, job.port, { apiPort: ads.cfg.port, resolve })).local;
        return { local, answer: !local && job.untyped ? await ask(job.host, job.port) : null };
      });
      if (found) checked.set(key, found);
    }
  };
  await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, worker));
  return checked;
}

/** The part that must not run twice side by side: read the list, create what is not on it. */
async function saveItems(ads, items, checked, { account }) {
  let saved = await readSaved(ads, account);
  const known = byEndpoint(saved);
  const secrets = () => secretsOf([...saved, ...items.map((i) => i.proxy).filter(Boolean)]);
  const taken = new Set(); // host and port that a line of this paste already matched, updated or created
  const results = [];
  for (const { line, error, proxy } of items) {
    const refuse = (code, message) => results.push({ line, error: { code, message } });
    if (error) { refuse(String(error.code), String(error.message)); continue; }
    if (!proxy) { refuse('PROXY_ITEM_INVALID', `Dòng ${line}: thiếu hoặc sai địa chỉ, cổng, giao thức, hoặc chỉ có một nửa đăng nhập.`); continue; }
    const here = endpointOf(proxy);
    const place = placeOf(proxy);
    let same = known.get(here);
    let change = null;
    if (same) {
      if (proxy.pass && String(same.password ?? '') !== proxy.pass) change = { password: proxy.pass };
    } else if (!taken.has(place)) {
      const near = [...new Map(saved.concat([...known.values()]).filter((p) => placeOf(p) === place).map((p) => [String(p.proxy_id), p])).values()];
      // A line without a login names the one saved proxy there and changes nothing.
      if (near.length === 1) [same, change] = [near[0], proxy.user ? { user: proxy.user, password: proxy.pass } : null];
    }
    if (same) {
      const proxyId = String(same.proxy_id);
      if (change) {
        try {
          await ads.call('update-proxy', { proxy_id: proxyId, ...change }, { account });
        } catch (err) {
          refuse('PROXY_UPDATE_FAILED', `Dòng ${line}: AdsPower chưa cập nhật được proxy (${told(err, secrets())}).`);
          continue;
        }
        known.delete(endpointOf(same));
        same = { ...same, ...change };
        known.set(endpointOf(same), same);
        saved = saved.map((p) => (String(p.proxy_id) === proxyId ? same : p));
      }
      taken.add(place);
      results.push({ line, proxyId, type: String(same.type ?? ''), host: proxy.host, port: proxy.port, existed: true, ...(change ? { updated: true } : {}) });
      continue;
    }
    const check = checked.get(hostPort(proxy));
    if (check?.local) { refuse('PROXY_ADDRESS_LOCAL', `Dòng ${line}: không nhận proxy ở địa chỉ nội bộ của máy.`); continue; }
    // Not reached in time, or it was saved when the hosts were checked and is gone now.
    if (!check || (!proxy.type && !check.answer)) { refuse('PROXY_NOT_CHECKED', `Dòng ${line}: chưa kiểm được trong lượt này, dán lại dòng này.`); continue; }
    let { type } = proxy;
    if (!type) {
      const { answer } = check;
      if (!answer.type) { refuse(answer.error.code, `Dòng ${line}: ${answer.error.message}`); continue; }
      type = answer.type;
    }
    let proxyId;
    try {
      const body = { type, host: proxy.host, port: proxy.port, ...(proxy.user ? { user: proxy.user, password: proxy.pass } : {}) };
      proxyId = createdId(await ads.call('create-proxy', [body], { account }));
      if (!proxyId) {
        const before = new Set(saved.map((p) => String(p.proxy_id)));
        saved = await readSaved(ads, account);
        const made = saved.find((p) => !before.has(String(p.proxy_id)) && ofProxy(p) === here);
        if (!made) throw new Error('create-proxy không trả mã proxy và danh sách không có proxy mới');
        proxyId = String(made.proxy_id);
      }
    } catch (err) {
      refuse('PROXY_CREATE_FAILED', `Dòng ${line}: AdsPower chưa lưu được proxy (${told(err, secrets())}).`);
      continue;
    }
    known.set(here, { proxy_id: proxyId, type, host: proxy.host, port: proxy.port, user: proxy.user, password: proxy.pass });
    taken.add(place);
    results.push({ line, proxyId, type, host: proxy.host, port: proxy.port, existed: false });
  }
  return results;
}

// ---- name and tags -----------------------------------------------------------

const CONTROL = /[\u0000-\u001f\u007f]/;

const refuseSecret = (what) => new ProxyBookError('PROXY_SECRET_IN_TEXT', `${what} chứa mật khẩu của một proxy: đặt chữ khác.`);

/** The name of a saved proxy is AdsPower's remark. '' clears it. Only the remark is sent. */
export async function renameProxy(ads, proxyId, name, { account } = {}) {
  const text = typeof name === 'string' ? name.trim() : null;
  if (text === null || text.length > NAME_MAX || CONTROL.test(text)) {
    throw new ProxyBookError('PROXY_NAME_INVALID', `Tên proxy là một dòng chữ, tối đa ${NAME_MAX} ký tự.`);
  }
  const saved = await readSaved(ads, account);
  const proxy = found(saved, proxyId);
  const secrets = secretsOf(saved);
  if (holdsSecret(text, passwordsOf(saved))) throw refuseSecret('Tên');
  try {
    await ads.call('update-proxy', { proxy_id: String(proxy.proxy_id), remark: text }, { account });
  } catch (err) {
    throw new ProxyBookError('PROXY_UPDATE_FAILED', `AdsPower chưa đổi được tên proxy #${proxyId} (${told(err, secrets)}).`, { proxyId: String(proxyId) });
  }
  return { proxyId: String(proxyId), name: text };
}

/** Replace the person's tags of one proxy ([] removes them). AdsPower's own tags are not touched. */
export async function setProxyTags(ads, proxyId, tags, { account } = {}) {
  const clean = Array.isArray(tags) && tags.every((t) => typeof t === 'string') ? [...new Set(tags.map((t) => t.trim()))] : null;
  if (!clean || clean.length > TAGS_MAX || clean.some((t) => !t || t.length > TAG_MAX || CONTROL.test(t))) {
    throw new ProxyBookError('PROXY_TAG_INVALID', `Tối đa ${TAGS_MAX} tag, mỗi tag 1-${TAG_MAX} ký tự trên một dòng.`);
  }
  // In turn with the other writers of the tag store (addProxies, deleteProxies, setProxyNote, setProxyTagsMany).
  return inTurn(`add ${scopeOf(ads)}`, async () => {
    const saved = await readSaved(ads, account);
    const proxy = found(saved, proxyId);
    const secrets = passwordsOf(saved);
    if (clean.some((t) => holdsSecret(t, secrets))) throw refuseSecret('Tag');
    const file = ads.cfg.proxyMetaFile;
    await changeMeta(file, (meta) => setEntry(meta, proxy, { tags: clean }));
    return { proxyId: String(proxy.proxy_id), tags: tagsOf(readMeta(file), proxy, secrets) };
  });
}

/** Tags as setProxyTags takes them: trimmed, de-duplicated; null when they break its rules. */
function cleanTags(tags) {
  const clean = Array.isArray(tags) && tags.every((t) => typeof t === 'string') ? [...new Set(tags.map((t) => t.trim()))] : null;
  return clean && clean.length <= TAGS_MAX && !clean.some((t) => !t || t.length > TAG_MAX || CONTROL.test(t)) ? clean : null;
}

/** Ids as the batch functions take them: no holes, each a positive integer (number or digits), at most `max`. Nothing is read. */
function cleanIds(given, max, what) {
  if (!Array.isArray(given) || !given.length || Object.keys(given).length !== given.length
    || !given.every((id) => (typeof id === 'string' || Number.isSafeInteger(id)) && /^[1-9][0-9]{0,15}$/.test(String(id)))) {
    throw new ProxyBookError('PROXY_LIST_INVALID', `Chọn ${what} bằng mã số của chúng (số nguyên dương): chưa làm gì.`);
  }
  const ids = [...new Set(given.map(String))];
  if (ids.length > max) throw new ProxyBookError('PROXY_LIST_TOO_LONG', `Mỗi lần tối đa ${max} ${what}: chưa làm gì.`);
  return ids;
}

/**
 * Add and remove the person's tags on many saved proxies at once. Reads the saved list ONCE for the whole call
 * (setProxyTags in a loop reads it once per proxy) and writes data/proxy-meta.json once, under its lock, in turn with
 * the other writers. A proxy keeps its other tags; AdsPower's own tags are never changed.
 * Input is checked before anything is read (PROXY_LIST_INVALID, PROXY_LIST_TOO_LONG, PROXY_TAG_INVALID: 0 calls); a tag
 * that holds a proxy password throws PROXY_SECRET_IN_TEXT after the one read, before any write.
 * @param {(string|number)[]} ids  1 to LINES_MAX positive integers; repeats count once
 * @param {object} [options]
 * @param {string[]} [options.add]  tags to put on every proxy
 * @param {string[]} [options.remove]  tags to take off (the person's own only); not the same tag as in add
 * @returns {Promise<({proxyId:string, ok:true, tags:string[]}|{proxyId:string, ok:false, code:'not-found'|'too-many-tags'})[]>}
 *   in the order asked. too-many-tags: the proxy would carry more than TAGS_MAX; it is left as it was.
 * @throws {ProxyBookError} PROXY_META_BROKEN / PROXY_META_UNWRITABLE: nothing was written
 */
export async function setProxyTagsMany(ads, ids, { add = [], remove = [], account } = {}) {
  const list = cleanIds(ids, LINES_MAX, 'proxy');
  const adding = cleanTags(add);
  const removing = cleanTags(remove);
  if (!adding || !removing || (!adding.length && !removing.length) || adding.some((t) => removing.includes(t))) {
    throw new ProxyBookError('PROXY_TAG_INVALID', `Tối đa ${TAGS_MAX} tag, mỗi tag 1-${TAG_MAX} ký tự trên một dòng; thêm hoặc bỏ ít nhất một tag, không tag nào ở cả hai.`);
  }
  return inTurn(`add ${scopeOf(ads)}`, async () => {
    const saved = await readSaved(ads, account);
    const secrets = passwordsOf(saved);
    if ([...adding, ...removing].some((t) => holdsSecret(t, secrets))) throw refuseSecret('Tag');
    const byId = new Map(saved.map((p) => [String(p.proxy_id), p]));
    const file = ads.cfg.proxyMetaFile;
    const refused = new Map();
    await changeMeta(file, (meta) => {
      let changed = false;
      for (const id of list) {
        const proxy = byId.get(id);
        if (!proxy) { refused.set(id, 'not-found'); continue; }
        const next = [...new Set([...ownTags(meta, proxy).filter((t) => !removing.includes(t)), ...adding])];
        if (next.length > TAGS_MAX) { refused.set(id, 'too-many-tags'); continue; }
        setEntry(meta, proxy, { tags: next });
        changed = true;
      }
      return changed;
    });
    const meta = readMeta(file);
    return list.map((id) => (refused.has(id) ? { proxyId: id, ok: false, code: refused.get(id) } : { proxyId: id, ok: true, tags: tagsOf(meta, byId.get(id), secrets) }));
  });
}

/** Replace the person's note on one proxy ('' removes it). Kept in data/proxy-meta.json; AdsPower is not written. */
export async function setProxyNote(ads, proxyId, note, { account } = {}) {
  const text = typeof note === 'string' ? note.trim() : null;
  if (text === null || text.length > NOTE_MAX || CONTROL.test(text)) {
    throw new ProxyBookError('PROXY_NOTE_INVALID', `Ghi chú proxy là một dòng chữ, tối đa ${NOTE_MAX} ký tự.`);
  }
  // In turn with addProxies / deleteProxies: a proxy deleted just before is read as gone (PROXY_NOT_FOUND), not noted.
  return inTurn(`add ${scopeOf(ads)}`, async () => {
    const saved = await readSaved(ads, account);
    const proxy = found(saved, proxyId);
    const secrets = passwordsOf(saved);
    if (holdsSecret(text, secrets)) throw refuseSecret('Ghi chú');
    const file = ads.cfg.proxyMetaFile;
    await changeMeta(file, (meta) => setEntry(meta, proxy, { note: text }));
    return { proxyId: String(proxy.proxy_id), note: noteOf(readMeta(file), proxy, secrets) };
  });
}

/** Change data/proxy-meta.json under its lock; `change` returns false when there is nothing to write. */
async function changeMeta(file, change) {
  try {
    await withFileLock(`${file}.lock`, async () => {
      const meta = readMeta(file);
      if (change(meta) !== false) writeMeta(file, meta);
    }, { waitMs: 10_000, staleMs: 30_000, busy: 'Proxy tag lock is busy' });
  } catch (err) {
    if (err instanceof ProxyBookError) throw err;
    throw new ProxyBookError('PROXY_META_UNWRITABLE', `Chưa ghi được ${META_NAME}: đang bận hoặc không có quyền.`);
  }
}

/** Put new tags or a new note on a proxy's entry, keeping the other one; an entry left empty is removed. */
function setEntry(meta, proxy, patch) {
  const id = String(proxy.proxy_id);
  const here = ofProxy(proxy);
  const next = { tags: ownTags(meta, proxy), note: ownNote(meta, proxy), ...patch }; // what an old endpoint had is not carried over
  if (here && (next.tags.length || next.note)) meta[id] = { endpoint: digest(here), tags: next.tags, ...(next.note ? { note: next.note } : {}) };
  else delete meta[id];
}

/** Every tag some saved proxy carries now, sorted. */
export async function proxyTags(ads, { account } = {}) {
  const saved = await readSaved(ads, account);
  const meta = readMeta(ads.cfg.proxyMetaFile);
  const secrets = passwordsOf(saved);
  return [...new Set(saved.flatMap((p) => tagsOf(meta, p, secrets)))].sort((a, b) => a.localeCompare(b, 'vi'));
}

// ---- deleting ----------------------------------------------------------------

/** Every page of an AdsPower list. Stricter than the other reads: an answer that is not a whole list throws. */
async function wholeList(ads, command, account) {
  const all = [];
  for (let page = 1; ; page++) {
    const data = await ads.call(command, { page, limit: 200 }, { account });
    if (!Array.isArray(data?.list)) throw new Error('the answer is not a list');
    all.push(...data.list);
    if (data.list.length < 200) {
      if (Number(data.total) > all.length) throw new Error('the list is not whole');
      return all;
    }
  }
}

/**
 * Delete saved proxies. One that a profile is on (by the profile list read right before, or by AdsPower's own use
 * fields), that a profile in the recycle bin is on (recycle-bin.js: one reading is kept for TRASH_CACHE_MS), or that is held for a profile being made or moved, is left alone;
 * no profile is ever changed. A deleted proxy's tags, note and measured country are forgotten. Runs in turn with addProxies.
 * @param {(string|number)[]} proxyIds  1 to 50; repeats count once
 * @param {object} [options]
 * @param {string} [options.account]
 * @param {boolean} [options.allowTest=false]  true: the proxies of ADS_TEST_PROXY_IDS may be deleted too
 * @param {boolean} [options.ignoreTrash=false]  true: a recycle-bin record that shows no proxy does not stop the call
 *   (records that do show one still count)
 * @returns {Promise<{proxyId:string, outcome:'deleted'|'in-use'|'in-use-trash'|'held'|'not-found'|'refused'|'failed'|'unknown',
 *   profiles?:{profileId:string, no:string, name:string}[], reason?:string, cleanup?:false}[]>} in the order asked.
 *   profiles (in-use, in-use-trash): the listed ones; empty when only AdsPower's count says so. reason: refused:
 *   TEST_PROXY, TRASH_UNREADABLE_PROXY; failed: STILL_LISTED, COMMAND_FAILED. unknown: sent, outcome open: no reason
 *   when the proxy list could not be read afterwards; COMMAND_TIMEOUT when it is still listed but AdsPower may yet
 *   finish the delete. cleanup: false (deleted): its tags / note / country could not be removed from data/.
 * @throws {ProxyBookError} nothing was sent: PROXY_LIST_INVALID, PROXY_LIST_TOO_LONG, PROXY_READ_FAILED (proxy list,
 *   profile list or recycle bin could not be read whole)
 */
export async function deleteProxies(ads, proxyIds, { account, allowTest = false, ignoreTrash = false } = {}) {
  const given = [].concat(proxyIds ?? []);
  if (!given.length || !given.every((id) => (typeof id === 'string' || Number.isInteger(id)) && /^[A-Za-z0-9_-]{1,64}$/.test(String(id)))) {
    throw new ProxyBookError('PROXY_LIST_INVALID', 'Chọn proxy cần xóa bằng mã của chúng: chưa xóa gì.');
  }
  const ids = [...new Set(given.map(String))];
  if (ids.length > DELETE_MAX) throw new ProxyBookError('PROXY_LIST_TOO_LONG', `Mỗi lần xóa tối đa ${DELETE_MAX} proxy: chưa xóa gì.`);
  return inTurn(`add ${scopeOf(ads)}`, () => removeSaved(ads, ids, account, { allowTest: allowTest === true, ignoreTrash: ignoreTrash === true }));
}

async function removeSaved(ads, ids, account, { allowTest, ignoreTrash }) {
  const since = ads.proxyHolds.mark();
  const saved = await reading(() => wholeList(ads, 'get-proxy-list', account));
  const profiles = await reading(() => wholeList(ads, 'get-browser-list', account));
  const trash = (await reading(() => readTrash(ads, account, profiles))).map(withReadConfig);
  // Nothing is awaited from here to the holds: no pick or change of this process can slip in between.
  const carried = carriesUse(ads, saved);
  const secrets = passwordsOf([...saved, ...[...profiles, ...trash].map(inlineLogin)]);
  const results = new Map();
  const send = [];
  // A record whose proxy cannot be known could be on any of them: none is deleted (the one real record measured, 2026-12-04, showed none).
  if (!ignoreTrash && trash.some((r) => !showsProxy(r))) {
    for (const proxyId of ids) results.set(proxyId, { proxyId, outcome: 'refused', reason: 'TRASH_UNREADABLE_PROXY' });
    return ids.map((id) => results.get(id));
  }
  const testIds = new Set((ads.cfg.testProxyIds ?? []).map(String));
  for (const proxyId of ids) {
    const proxy = saved.find((p) => String(p.proxy_id) === proxyId);
    const binned = proxy ? trash.filter((r) => trashedOn(proxy, r)) : [];
    if (testIds.has(proxyId) && !allowTest) results.set(proxyId, { proxyId, outcome: 'refused', reason: 'TEST_PROXY' });
    else if (!proxy) results.set(proxyId, { proxyId, outcome: 'not-found' });
    else if (usedBy(proxy, profiles, carried, { countProbes: true }) > 0) results.set(proxyId, { proxyId, outcome: 'in-use', profiles: profilesOn(proxy, profiles).map((p) => namedProfile(p, secrets)) });
    else if (binned.length) results.set(proxyId, { proxyId, outcome: 'in-use-trash', profiles: binned.map((r) => namedProfile(r, secrets)) });
    else if (ads.proxyHolds.blocked(holdKey(ads, proxy), since)) results.set(proxyId, { proxyId, outcome: 'held' });
    else send.push(proxy);
  }
  if (send.length) {
    const sending = send.map((p) => String(p.proxy_id));
    // Held while it is being deleted, so that nobody picks it meanwhile.
    for (const proxy of send) ads.proxyHolds.take(holdKey(ads, proxy), scopeOf(ads), proxy.proxy_id, Date.now(), { deleting: true });
    try {
      let failure = null;
      try {
        await ads.call('delete-proxy', { proxy_id: sending }, { account });
      } catch (err) {
        failure = err?.timedOut ? 'COMMAND_TIMEOUT' : 'COMMAND_FAILED'; // nothing it said is kept
      }
      // Whatever the command said, the list decides.
      let left = null;
      try {
        left = new Set((await wholeList(ads, 'get-proxy-list', account)).map((p) => String(p.proxy_id)));
      } catch {
        // unknown below
      }
      for (const proxyId of sending) {
        if (!left) results.set(proxyId, { proxyId, outcome: 'unknown' });
        else if (left.has(proxyId)) results.set(proxyId, { proxyId, outcome: failure === 'COMMAND_TIMEOUT' ? 'unknown' : 'failed', reason: failure ?? 'STILL_LISTED' });
        else results.set(proxyId, { proxyId, outcome: 'deleted' });
      }
    } finally {
      ads.proxyHolds.release(scopeOf(ads), sending);
    }
    await forget(ads, [...results.values()].filter((r) => r.outcome === 'deleted'));
  }
  return ids.map((id) => results.get(id));
}

/** Drop what data/ remembers of deleted proxies. The delete stands either way. */
async function forget(ads, gone) {
  if (!gone.length) return;
  const ids = gone.map((r) => r.proxyId);
  let clean = true;
  try {
    await changeMeta(ads.cfg.proxyMetaFile, (meta) => {
      const known = ids.filter((id) => Object.hasOwn(meta, id));
      for (const id of known) delete meta[id];
      return known.length > 0;
    });
  } catch {
    clean = false;
  }
  try {
    forgetProxies(ads.cfg.proxyCountryFile, ids);
  } catch {
    clean = false;
  }
  if (!clean) for (const r of gone) r.cleanup = false;
}

// ---- handing out and changing ------------------------------------------------

/**
 * Proxies picked in this process and not yet on a profile, by endpoint. A pick reads AdsPower's lists and then
 * chooses; a hold released while it was reading still counts for it, or it would hand out a proxy its own, older
 * list shows as unused.
 */
export class ProxyHolds {
  #entries = new Map();
  #released = 0;

  mark() { return this.#released; }

  blocked(key, since, now = Date.now()) {
    const e = this.#entries.get(key);
    if (!e || e.until <= now) return false;
    return e.releasedAt === null || e.releasedAt > since;
  }

  take(key, scope, proxyId, now = Date.now(), { deleting = false } = {}) {
    this.#entries.set(key, { scope, proxyId: String(proxyId), until: now + HOLD_MS, releasedAt: null, deleting });
  }

  /** Blocked by a delete: the proxy is going away, so not even a shared move may take it. */
  deleting(key, since, now = Date.now()) {
    return this.blocked(key, since, now) && this.#entries.get(key).deleting;
  }

  release(scope, proxyIds) {
    const ids = new Set([].concat(proxyIds ?? []).map(String));
    for (const e of this.#entries.values()) if (e.scope === scope && e.releasedAt === null && ids.has(e.proxyId)) e.releasedAt = ++this.#released;
  }
}

/** One per process: two AdsPower objects of one program see each other's picks. Another process does not. */
export const PROCESS_HOLDS = new ProxyHolds();

const scopeOf = (ads) => String(ads.cfg.port);
const holdKey = (ads, proxy) => `${scopeOf(ads)} ${ofProxy(proxy)}`;

export function releaseProxies(ads, proxyIds) {
  ads.proxyHolds.release(scopeOf(ads), proxyIds);
}

/**
 * n saved HTTP / SOCKS5 proxies for new profiles: no profile on them, country measured and known to the language table, lowest id
 * first, no two of one endpoint. They are held for this caller until releaseProxies, until createProfile with that
 * proxyid ends, or 15 minutes. Fewer than n: PROXY_FREE_SHORT and nothing is held.
 * @param {number} n
 * @param {object} [options]
 * @param {string} [options.tag]  only proxies carrying this tag
 * @param {boolean} [options.test]  true: only ADS_TEST_PROXY_IDS (TEST profiles); false: never one of them
 * @param {(string|number)[]} [options.exclude]  ids the caller has other plans for
 * @returns {Promise<object[]>} items as listProxies
 */
export async function pickFreeProxies(ads, n, { tag, test = false, exclude = [], account } = {}) {
  if (!Number.isInteger(n) || n < 1) throw new ProxyBookError('PROXY_COUNT_INVALID', 'Số proxy cần lấy phải là số nguyên từ 1.');
  const since = ads.proxyHolds.mark();
  const book = await readBook(ads, account);
  // Nothing is awaited from here to the holds: no other pick can slip in between.
  const raw = new Map(book.saved.map((p) => [String(p.proxy_id), p]));
  const skip = new Set([].concat(exclude ?? []).map(String));
  const wanted = String(tag ?? '').trim();
  const views = viewsOf(ads, book);
  // Another saved entry of the same endpoint that is in use or excluded takes this one with it.
  const taken = new Set(views.filter((v) => v.usedBy > 0 || skip.has(v.proxyId)).map((v) => ofProxy(raw.get(v.proxyId))));
  const pool = views.filter((v) => v.test === Boolean(test) && !skip.has(v.proxyId) && v.usedBy === 0 && (!wanted || v.tags.includes(wanted)));
  const free = [];
  for (const v of pool) {
    const endpoint = ofProxy(raw.get(v.proxyId));
    if (!usableType(v.type) || !endpoint || taken.has(endpoint) || !languagesForCountry(v.country) || ads.proxyHolds.blocked(holdKey(ads, raw.get(v.proxyId)), since)) continue;
    taken.add(endpoint);
    free.push(v);
  }
  if (free.length < n) {
    const usable = pool.filter((v) => usableType(v.type));
    const unmeasured = usable.filter((v) => !v.country).length;
    const noLanguage = usable.filter((v) => v.country && !languagesForCountry(v.country)).length;
    const otherType = pool.length - usable.length;
    const why = [unmeasured && `${unmeasured} proxy chưa đo nước`, noLanguage && `${noLanguage} proxy ở nước chưa có ngôn ngữ`, otherType && `${otherType} proxy không phải HTTP, SOCKS5`].filter(Boolean);
    throw new ProxyBookError('PROXY_FREE_SHORT',
      `Cần ${n} proxy chưa dùng, chỉ có ${free.length}${wanted ? ` mang tag "${wanted}"` : ''}: thêm proxy${why.length ? ` (còn ${why.join(', ')})` : ''}.`,
      { need: n, free: free.length, short: n - free.length, unmeasured, noLanguage, otherType });
  }
  const picked = free.slice(0, n);
  for (const v of picked) ads.proxyHolds.take(holdKey(ads, raw.get(v.proxyId)), scopeOf(ads), v.proxyId);
  return picked;
}

/**
 * Put a profile on another saved proxy: one that no profile uses and whose country is measured. The profile must be
 * closed. A country other than the profile's (or one that cannot be compared) is only a warning until
 * acceptCountryChange: the profile's languages were set for the old one and nothing in its fingerprint is rewritten.
 * @returns {Promise<{changed:boolean, warning?:{from:string|null, to:string}}>}
 */
// mayShare(profileId, otherProfileIds): the caller's word that this profile may share the target (the dashboard: always,
// owner 2026-12-10). true: neither use nor a hold refuses the move (except the hold of a delete). otherProfileIds holds only the listed profiles; AdsPower
// may count more users (recycle bin). Without it, a proxy in use or held is PROXY_IN_USE.
export async function changeProfileProxy(ads, profileId, proxyId, { acceptCountryChange = false, account, mayShare } = {}) {
  const since = ads.proxyHolds.mark();
  return moveProfile(ads, await readBook(ads, account), since, profileId, proxyId, { acceptCountryChange, account, mayShare });
}

/** The guards and the write of changeProfileProxy, on a book read by the caller (`since`: the holds mark taken before that read). */
async function moveProfile(ads, { saved, profiles, countries }, since, profileId, proxyId, { acceptCountryChange, account, wrapState = false, mayShare }) {
  const profile = profiles.find((p) => String(p.profile_id) === String(profileId));
  if (!profile) throw new ProxyBookError('PROFILE_NOT_FOUND', `Không thấy profile ${profileId}.`, { profileId });
  const target = found(saved, proxyId);
  const before = ofProfile(profile);
  if (before && before === ofProxy(target)) return { changed: false };
  const assertClosed = async () => {
    let state;
    try {
      state = await ads.call('get-browser-active', { profile_id: profileId }, { account });
    } catch (err) {
      if (!wrapState) throw err; // the single function has always let this through as it came
      throw new ProxyBookError('PROFILE_STATE_UNREADABLE', `Chưa kiểm được profile ${profileId} đang mở hay đóng: chưa ghi gì, thử lại được.`, { profileId, timedOut: Boolean(err?.timedOut) });
    }
    if (state?.status !== 'Inactive') throw new ProxyBookError('PROFILE_OPEN', `Profile ${profileId} đang mở (hoặc không đọc được trạng thái): đóng rồi đổi proxy.`, { profileId });
  };
  await assertClosed();
  const inUse = () => new ProxyBookError('PROXY_IN_USE', `Proxy #${proxyId} đang được dùng hoặc đang giữ chỗ cho profile khác.`, { proxyId: String(proxyId) });
  const others = profiles.filter((p) => p !== profile);
  const users = usedBy(target, others, carriesUse(ads, saved));
  const onTarget = profilesOn(target, others).filter((p) => !isProbeName(p.name));
  const shared = typeof mayShare === 'function'
    && mayShare(String(profile.profile_id), onTarget.map((p) => String(p.profile_id))) === true;
  if (users > 0 && !shared) throw inUse();
  const to = countries.get(String(target.proxy_id))?.country;
  if (!to) throw new ProxyBookError('PROXY_COUNTRY_UNMEASURED', `Chưa đo được nước của proxy #${proxyId}: đo trước rồi đổi.`, { proxyId: String(proxyId) });
  const old = before ? saved.find((p) => ofProxy(p) === before) : null;
  const from = [old ? countries.get(String(old.proxy_id))?.country : null, countryCode(profile.ip_country)].filter(Boolean);
  const warning = !from.length || from.some((c) => c !== to) ? { from: from.find((c) => c !== to) ?? null, to } : null;
  if (warning && acceptCountryChange !== true) return { changed: false, warning };
  const key = holdKey(ads, target);
  if (ads.proxyHolds.deleting(key, since) || (!shared && ads.proxyHolds.blocked(key, since))) throw inUse();
  // A shared move may find someone else's hold (a pick, another move): leave it theirs, neither taken over nor released.
  const holding = !ads.proxyHolds.blocked(key, ads.proxyHolds.mark());
  if (holding) ads.proxyHolds.take(key, scopeOf(ads), target.proxy_id);
  try {
    await assertClosed(); // again, right before the write
    // Noted before the write, so a crash cannot leave a moved profile unnoted. If the write fails, it only means measuring again.
    if (countryCode(profile.ip_country)) {
      try {
        noteMoved(ads.cfg.proxyCountryFile, profile.profile_id, profile.ip);
      } catch {
        throw new ProxyBookError('PROFILE_PROXY_FAILED', `Chưa ghi được data/proxy-country.json: chưa đổi proxy của profile ${profileId}.`, { profileId });
      }
    }
    try {
      await ads.updateProfile(profileId, { proxyid: String(target.proxy_id) }, { account });
    } catch (err) {
      const own = profile.user_proxy_config ?? {}; // a proxy written into the profile itself is in no saved list
      const secrets = secretsOf([...saved, { user: own.proxy_user, password: own.proxy_password, proxy_url: own.proxy_url }]);
      // maybeChanged: the command timed out, so AdsPower may have written it. Same code as before (callers read it as
      // "look again"); a flag tells a timeout from a refusal. Never retried here.
      throw new ProxyBookError('PROFILE_PROXY_FAILED', `AdsPower chưa đổi được proxy của profile ${profileId} (${told(err, secrets)}).`, { profileId, maybeChanged: Boolean(err?.timedOut) });
    }
  } finally {
    if (holding) ads.proxyHolds.release(scopeOf(ads), [target.proxy_id]);
  }
  return { changed: true, ...(warning ? { warning } : {}) };
}

/** Most rows one changeProfileProxies call takes. */
export const CHANGE_MAX = 50;
/** How old the one-time read of changeProfileProxies may be before the next row's write: older is read again. */
export const SNAPSHOT_MAX_AGE_MS = 10_000;

/** A saved proxy's record with its use count moved by `delta` (and the profile number taken off / put on its list). In doubt the use stays. */
function shiftUse(proxy, delta, profileNo) {
  if (!missing(proxy.profile_count) && Number.isFinite(Number(proxy.profile_count))) proxy.profile_count = String(Math.max(0, Number(proxy.profile_count) + delta));
  const no = String(profileNo ?? '');
  const related = proxy.related_profile_no;
  if (no && Array.isArray(related)) proxy.related_profile_no = delta < 0 ? related.filter((x) => String(x) !== no) : related.some((x) => String(x) === no) ? related : [...related, no];
  else if (no && typeof related === 'string' && related) {
    const list = related.split(',').map((x) => x.trim()).filter(Boolean);
    proxy.related_profile_no = (delta < 0 ? list.filter((x) => x !== no) : list.includes(no) ? list : [...list, no]).join(',');
  }
}

/**
 * Make a book show this batch's own move: `move` = { profileId, toProxyId, fromEndpoint, fromConfig, unverified }. A move
 * AdsPower's list already shows (the profile is on the new endpoint) changes nothing but, when unverified, the old place
 * stays taken. Otherwise the profile is put on the new proxy and the use counts move (old -1, new +1); an unverified
 * move keeps the old place taken too (a copy of the profile stays there), by endpoint, so no other row can have either.
 */
function applyMove(book, move) {
  const profile = book.profiles.find((p) => String(p.profile_id) === move.profileId && !p.phantom);
  const target = book.saved.find((p) => String(p.proxy_id) === move.toProxyId);
  if (!profile || !target) return;
  const toEndpoint = ofProxy(target);
  if (ofProfile(profile) !== toEndpoint) {
    const on = (endpoint) => book.saved.filter((p) => endpoint && ofProxy(p) === endpoint);
    if (!move.unverified) for (const p of on(move.fromEndpoint)) shiftUse(p, -1, profile.profile_no);
    for (const p of on(toEndpoint)) shiftUse(p, +1, profile.profile_no);
    profile.proxyid = String(target.proxy_id);
    profile.user_proxy_config = { proxy_host: target.host, proxy_port: target.port, proxy_user: target.user }; // no password: the view only matches endpoints
  }
  if (move.unverified && move.fromConfig) book.profiles.push({ phantom: true, profile_id: `old-${move.profileId}`, profile_no: profile.profile_no, user_proxy_config: { ...move.fromConfig } });
}

/**
 * changeProfileProxy for many profiles with ONE read of the saved proxies and ONE of the profiles up front (a loop of
 * changeProfileProxy reads both per row). Every guard of the single function applies to every row. The rows see each
 * other: a profile moved by an earlier row is on its new proxy in the view of the later ones (so the proxy it left is
 * free, and the one it took is in use). Rows are written one after the other; one that fails does not stop the rest;
 * nothing is ever retried.
 * Reads: 1 get-proxy-list + 1 get-browser-list (pages of 200) up front, and the same pair again before a row's work
 * whenever the last pair is older than SNAPSHOT_MAX_AGE_MS (another process may have taken or deleted a proxy since):
 * a batch that ends within 10 s reads 1 + 1; a longer one adds one pair per 10 s window it runs. Per row only
 * get-browser-active (once before the guards, once more right before the write: 2 for a row that gets written, 1 for one
 * that stops earlier, 0 for a duplicate or a row refused by the book) and one update-browser per row written.
 * Input is checked before anything is read (0 calls): PROXY_LIST_INVALID (not a whole array of
 * {profileId, proxyId, acceptCountryChange?: boolean}), PROXY_LIST_TOO_LONG (over CHANGE_MAX), PROXY_READ_FAILED (the
 * first two lists, nothing written; a later re-read that fails gives that row PROXY_READ_FAILED, nothing sent for it).
 * @param {{profileId:string, proxyId:string|number, acceptCountryChange?:boolean}[]} rows
 * @param {object} [options]
 * @param {() => number} [options.now]  milliseconds on a monotonic clock (default performance.now); an age below 0 counts as expired
 * @param {(profileId:string, otherProfileIds:string[]) => boolean} [options.mayShare]  as in changeProfileProxy, asked per row;
 *   when given, two rows with one proxy are not DUPLICATE_PROXY.
 * @returns {Promise<({profileId:string, proxyId:string, ok:true, changed:boolean, warning?:{from:string|null, to:string}}
 *   |{profileId:string, proxyId:string, ok:false, code:string, message?:string, maybeChanged?:true})[]>}  in the order asked.
 *   code: any changeProfileProxy throws (PROFILE_NOT_FOUND, PROXY_NOT_FOUND, PROFILE_OPEN, PROXY_IN_USE,
 *   PROXY_COUNTRY_UNMEASURED, PROFILE_PROXY_FAILED = definitely not changed), plus
 *   PROFILE_PROXY_UNVERIFIED (+ maybeChanged: true): update-browser timed out, the profile may be on the new proxy:
 *   look before doing anything else; PROFILE_STATE_UNREADABLE: could not check whether the profile is open, nothing was
 *   written, safe to retry; DUPLICATE_PROFILE / DUPLICATE_PROXY (an earlier row has the same profile or proxy: nothing
 *   sent); UNEXPECTED (any other failure; no text of it is kept).
 */
export async function changeProfileProxies(ads, rows, { account, now = () => performance.now(), mayShare } = {}) {
  if (!Array.isArray(rows) || !rows.length || Object.keys(rows).length !== rows.length) {
    throw new ProxyBookError('PROXY_LIST_INVALID', 'Chọn profile và proxy cần đổi: chưa làm gì.');
  }
  if (rows.length > CHANGE_MAX) throw new ProxyBookError('PROXY_LIST_TOO_LONG', `Mỗi lần đổi tối đa ${CHANGE_MAX} profile: chưa làm gì.`);
  const plain = (v) => (typeof v === 'string' || Number.isSafeInteger(v)) && /^[A-Za-z0-9_-]{1,64}$/.test(String(v));
  const flag = (r) => r.acceptCountryChange === undefined || typeof r.acceptCountryChange === 'boolean';
  const asked = rows.map((r) => (r && typeof r === 'object' && plain(r.profileId) && plain(r.proxyId) && flag(r)
    ? { profileId: String(r.profileId), proxyId: String(r.proxyId), accept: r.acceptCountryChange === true } : null));
  if (asked.includes(null)) throw new ProxyBookError('PROXY_LIST_INVALID', 'Mỗi dòng cần mã profile, mã proxy và acceptCountryChange (true / false) nếu có: chưa làm gì.');
  const snapshot = async () => {
    const since = ads.proxyHolds.mark(); // before the read: a hold released while it ran still counts
    const book = await readBook(ads, account);
    return { book, since, at: now() };
  };
  const moves = []; // this batch's own moves, put back on every book read again (the list may not show them yet)
  let view = await snapshot();
  const profilesSeen = new Set();
  const proxiesSeen = new Set();
  const results = [];
  for (const row of asked) {
    const { profileId, proxyId } = row;
    // A caller that lets proxies be shared may send two rows to one proxy: moveProfile asks mayShare for each.
    const duplicate = profilesSeen.has(profileId) ? 'DUPLICATE_PROFILE' : proxiesSeen.has(proxyId) && !mayShare ? 'DUPLICATE_PROXY' : null;
    profilesSeen.add(profileId);
    proxiesSeen.add(proxyId);
    if (duplicate) { results.push({ profileId, proxyId, ok: false, code: duplicate }); continue; }
    let move = null;
    try {
      const age = now() - view.at;
      if (age > SNAPSHOT_MAX_AGE_MS || age < 0) { // a clock that stepped back is not a young view
        view = await snapshot();
        for (const m of moves) applyMove(view.book, m);
      }
      const { book } = view;
      const profile = book.profiles.find((p) => String(p.profile_id) === profileId && !p.phantom);
      const target = book.saved.find((p) => String(p.proxy_id) === proxyId);
      move = profile && target ? { profileId, toProxyId: proxyId, fromEndpoint: ofProfile(profile), fromConfig: profile.user_proxy_config ? { ...profile.user_proxy_config } : null, unverified: false } : null;
      const done = await moveProfile(ads, book, view.since, profileId, proxyId, { acceptCountryChange: row.accept, account, wrapState: true, mayShare });
      if (done.changed && move) { moves.push(move); applyMove(book, move); }
      results.push({ profileId, proxyId, ok: true, ...done });
    } catch (err) {
      if (err instanceof ProxyBookError && err.maybeChanged) {
        if (move) { move.unverified = true; moves.push(move); applyMove(view.book, move); }
        results.push({ profileId, proxyId, ok: false, code: 'PROFILE_PROXY_UNVERIFIED', message: err.message, maybeChanged: true });
      } else {
        results.push(err instanceof ProxyBookError
          ? { profileId, proxyId, ok: false, code: err.code, message: err.message }
          : { profileId, proxyId, ok: false, code: 'UNEXPECTED' });
      }
    }
  }
  return results;
}
