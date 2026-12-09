// What each dashboard button does. Every action validates its input, then becomes a job.
//
// Delete safety (CLAUDE.md rule 1, 2026-11-15): a real profile is deleted ONLY through
// retireProfile (bundle + browser-data copy saved and checked, then delete). Nothing here calls the
// delete command on a real profile; a refused retire stops and is reported, never worked around.
// The direct delete is for TEST profiles only and goes through the wrapper's deleteTestProfiles,
// which refuses any other name. A real profile is also retired only when the request carries its
// exact current name, typed by the owner in the confirmation dialog, checked again against
// AdsPower right before the delete.
//
// Saved data is kept up to date for email accounts (owner, 2026-11-15): linking an email to a profile
// is what starts it (first save right there, cookies refreshed afterwards: retention.js). A profile
// with no email can be exported and deleted too (owner, 2026-12-03): the delete is the same retire, the
// saved data is filed under the profile's name and id, and nothing refreshes it afterwards. Removing an
// email (removeEmail) is the end of the account: its profile is retired with it and its saved data
// is deleted for good REMOVE_GRACE_DAYS later.
import { unhurried } from '../browser/adspower/limiter.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { TEST_PREFIX, TRASH_MAX, languagesForCountry, KernelVersionError, isProbeName } from '../browser/adspower/index.js';
import {
  exportProfile, importBundle, retireProfile, restoreProfile, saveBundle, loadBundle,
  findInRecycleBin, restoreFromRecycleBin, restoreCache, gateRebuilt,
} from '../browser/session/index.js';
import { HttpError, CancelledError, RowError, ROW_FAILED, pageText } from './jobs.js';
import { checkProfile } from './login-runner.js';
import { bundlePath, listBundles } from './bundles.js';
import { fidelityReport } from './fidelity.js';
import { planLimit, learnLimitFrom, PACKAGE_LIMIT_RE, PLAN_LIMIT_FILE, baselineBundles, recycleBin, forgetRecycleBin } from './vault.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { savedProxies, proxyUsage, proxyHistory, pickProxy, proxyIdOf, proxyKey, isTestEmail, profileNameFor, EMAIL_RE, REMOVE_GRACE_DAYS, mailRoot, IP_CROWD } from './accounts.js';
import { saveBaseline, syncCookies } from './retention.js';
import { mailboxes, createMailboxes, mailDomains, mailReadLink } from './settings.js';
import { clearKernelCache } from './kernels.js';
import { REMARK_UNCHECKED, remarkFailed, markedUnchecked } from '../browser/adspower/gate-mark.js';
import { NOISE_MODES, defaultNoiseMode, noiseFieldsOf, noiseOverrides } from '../browser/adspower/batch-create.js';
import { modeOfFields } from '../browser/adspower/noise-modes.js';
import { runNewProfileGate, seenIdentities, deleteFailed, gateProblem, noiseFingerprint } from './new-profile-gate.js';
import { hostNeedsMeasuredBundle, hostNoiseModes, unmeasuredRefusalText } from './host-needs.js';
import { detectHostOs } from '../platform/index.js';
import { scoreOfVerdict, recordScore, markScoreDeleted } from './scores.js';
import { PROXY_BOOK_ON, OFF_TEXT, CHECK_PROFILES, bookError, protocolName, unsupportedText, otherType, otherTypeText } from './proxy-book-ui.js';
import { safeText, logDetail } from './error-reply.js';
import { publicProfile } from './monitor.js';
import { asToolOpen, beginToolOpen } from './tool-opens.js';
import { cleanGroupName, sameGroup } from './group-name.js';
import { proxyReach } from './proxy-reach.js';
import { checkLine, distinct, freeView, heldBack, forgetList, readList, saveList } from './proxy-batch.js';
import { createProxyHealth } from './proxy-health.js';
import { createTrashBook } from './proxy-remove.js';

/** Automatic proxy picks tried per row before it stops: a dead one is left out and the next one tried. */

const FID_STEPS = {
  settings: 'cài đặt profile',
  cookies: 'cookie',
  fingerprint: 'đo fingerprint',
  storage: 'dữ liệu trình duyệt',
};

/** One line for the gate's report on a rebuilt profile; what failed is in the fidelity report and the server log. */
export function gateText(g) {
  if (g.verdict === 'pass') return `kiểm tra đạt ${g.passed}/${g.total}`;
  if (g.verdict === 'fail') return `Không đạt kiểm tra ${g.passed}/${g.total}`;
  return 'Chưa kiểm tra được';
}

/** [item status, one-line detail] for a fidelity report. */
export function verdictLine(r) {
  const s = r.summary;
  const compared = s.total - s.skip;
  // One sentence for the row; what was not compared is in the fidelity report.
  if (r.verdict === 'match') return ['match', `Khớp ${s.ok}/${compared} trường`];
  if (r.verdict === 'partial') return ['partial', `Khớp ${s.ok}/${compared} trường`];
  if (r.verdict === 'known-diff') return ['known-diff', `Khớp ${s.ok}/${compared} · ${s.known} không chép`];
  return ['mismatch', `Lệch ${s.diff} trường`]; // which ones: the fidelity report
}

export const MAX_CREATE = 50;
/** Most profiles one restore request takes (the whole batch is checked against the bin and the free slots before the first). */
export const MAX_RESTORE = 50;
/** The two outcomes of EVERY restore (bin, saved bundle, renew): the data folder was copied back, or it was not. */
export const RESTORED = 'Đã khôi phục';
export const RESTORED_LOST = 'Đã khôi phục · mất đăng nhập';
/** A row that was never sent because the slots ran out: not an error ("skipped", a neutral pill, the job does not end "failed"). */
export const NO_ROOM = 'Hết chỗ';
const noRoom = () => Object.assign(new RowError(NO_ROOM), { skip: true });
/** The ONE line a restore job ends with, "Đã khôi phục 2 · hết chỗ 1": only the counts that are not zero after the first. */
export function restoreSummary(items) {
  const n = (...st) => items.filter((it) => st.includes(it.status)).length;
  const back = items.length - n('error', 'skipped', 'cancelled', 'unknown', 'pending');
  return [`Đã khôi phục ${back}`, n('skipped') && `hết chỗ ${n('skipped')}`, n('error') && `lỗi ${n('error')}`, n('unknown') && `chưa rõ ${n('unknown')}`].filter(Boolean).join(' · ');
}
/** "Dữ liệu lưu 02/12": the day a saved copy was made (local time), or '' when the bundle has no date. */
export function savedOn(iso) {
  const d = new Date(iso ?? NaN);
  return Number.isNaN(d.getTime()) ? '' : `Dữ liệu lưu ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}
/** Proxies tried again before "Hết proxy trống": at most this many, this many at once, this long in all. */
export const RETEST_MAX = 5;
export const RETEST_PARALLEL = 3;
export const RETEST_MS = 20_000;
const shortText = (n, tag = '') => (tag ? `Thiếu ${n} proxy tag "${tag}"` : `Thiếu ${n} proxy trống`);
/** The refusal of a whole request that has too few proxies, one sentence: why unused ones do not count, when some do not. */
export function refusedShort(n, tag = '', noLanguage = 0, other = 0) {
  if (noLanguage && other) return `Thiếu ${n} proxy: sai nước, loại`;
  if (noLanguage) return `Thiếu ${n} proxy, ${noLanguage} sai nước`;
  if (other) return `Thiếu ${n} proxy, ${other} sai loại`;
  return tag ? shortText(n, tag) : `${shortText(n)}. Chưa tạo.`;
}
// Proxy sentences a person reads are at most 6 words each (grader 2026-12-03); codes and machinery go to the log.
const MAX_TAG_LEN = 30; // the proxy book's own limit

/** The proxy tag asked for in "Tạo profile"; '' = any proxy. */
function cleanProxyTag(raw) {
  const tag = String(raw ?? '').trim();
  if (tag.length > MAX_TAG_LEN) throw new HttpError(400, `Tag tối đa ${MAX_TAG_LEN} ký tự`);
  return tag;
}

/** The usable country of a saved proxy (measured, and in the language table), or null. countries: ads.proxyCountries(). */
export function proxyCountryOf(countries, proxyId) {
  const c = countries?.get(String(proxyId));
  return c && !c.error && languagesForCountry(c.country) ? c.country : null;
}
/** Why a proxy has no usable country, in a few words. */
export function countryReason(countries, proxyId) {
  const c = countries?.get(String(proxyId));
  if (!c) return 'không còn nữa';
  if (c.error === 'PROXY_COUNTRY_CONFLICT') return 'nước ghi mâu thuẫn';
  if (c.error) return 'chưa rõ nước';
  return `${c.country} chưa hỗ trợ`;
}
/**
 * Why a proxy the owner picked for one email cannot take it, in a few words; null when it can. The same rules as the
 * automatic pick (pickProxy), never looser: test proxies for TEST emails only and real ones for the rest, not waiting
 * for a change, country measured, under the limit. count: accounts and profiles already on it, this request's earlier
 * rows included.
 */
export function pickRefusal({ proxy, test, flagged = false, countries, count, limit }) {
  if (!proxy) return 'không còn nữa';
  if (Boolean(proxy.test) !== Boolean(test)) return test ? 'cần proxy thử' : 'chỉ cho email TEST';
  if (otherType(proxy.type)) return 'loại không dùng';
  if (flagged) return 'đang chờ đổi';
  if (!proxyCountryOf(countries, proxy.id)) return 'chưa rõ nước';
  if (count >= limit) return limit === 1 ? 'đang được dùng' : `đủ ${limit} tài khoản`;
  return null;
}

/** The word a person knows a saved proxy by in a sentence: its one-word name, else its host. Never "#N". */
export function proxyWord(list, id) {
  const p = list.find((x) => String(x.id) === String(id));
  const name = p?.remark?.trim();
  return (name && !/\s|:/.test(name) && !/^#?\d+$/.test(name) ? safeText(name) : String(p?.host ?? '').split('@').pop()) || 'đã chọn';
}

const RECENT_GRACE_MS = 30_000;
/** Held by the run over every unmeasured proxy: a second one is refused while it is queued or running. */
const PROBE_CLAIM = 'probe:proxies';
// The rows of that job are read by a person who added proxies: 2-4 words, nothing about how a country is found.
const STOP_TEXT = { PROBE_NO_SLOT: 'Gói đã đầy', PROBE_KEPT: CHECK_PROFILES };
const COUNTRY_TEXT = {
  PROBE_NO_SLOT: 'Gói đã đầy',
  PROXY_IN_USE: 'Proxy đang mở',
  PROXY_ADDRESS_LOCAL: 'Địa chỉ máy này',
  PROXY_COUNTRY_CONFLICT: 'Nước ghi mâu thuẫn',
  PROXY_NOT_FOUND: 'Không còn proxy',
};
const countryText = (code) => COUNTRY_TEXT[code] ?? 'Chưa rõ nước';
/** For the server log only (never the page or the job log): what the proxy-country run found, codes and ids included. */
const proxyLog = (text) => console.warn(`[ui] proxy: ${safeText(text)}`);
const REMARK_EMAIL = 'dashboard';
const REMARK_NO_EMAIL = 'Chưa có email';

/** Name prefix of profiles created by count: the owner's text; a "test" start is a test profile (upper case). */
/** Most start pages one profile gets, and the longest URL taken. */
export const MAX_TABS = 20;

/** The site the create logs in to when its start pages open it. */
const CLAUDE_SITE = 'claude.ai';
/** True when one of the start pages is on claude.ai. */
export function opensClaude(tabs) {
  return (tabs ?? []).some((u) => {
    try {
      const h = new URL(u).hostname.toLowerCase();
      return h === CLAUDE_SITE || h.endsWith(`.${CLAUDE_SITE}`);
    } catch {
      return false;
    }
  });
}
const MAX_TAB_LEN = 2000;

/**
 * Start pages of a new profile (owner 2026-12-03): none = AdsPower's own start page. http(s) only; a line that is
 * not a URL refuses the request instead of being dropped without a word.
 */
export function cleanTabs(raw) {
  const list = [...new Set([].concat(raw ?? []).flatMap((x) => String(x).split(/[\r\n]+/)).map((u) => u.trim()).filter(Boolean))];
  const bad = list.find((u) => !/^https?:\/\/[^\s]+$/i.test(u) || u.length > MAX_TAB_LEN);
  if (bad) throw new HttpError(400, 'Trang mở không hợp lệ');
  // A page that carries a login or a key is refused, and only its host is said back (never the URL itself).
  const secret = list.find(tabSecret);
  if (secret) throw new HttpError(400, `Trang ${hostOf(secret)} chứa mật khẩu`);
  if (list.length > MAX_TABS) throw new HttpError(400, `Tối đa ${MAX_TABS} trang mỗi profile`);
  return list;
}

/** Query keys that usually hold a secret. */
const SECRET_KEY_RE = /(^|[_.-]|api|access|auth|refresh|id|client)(token|key|pass|passwd|password|pwd|secret|code|sig|signature|auth|session|sessionid|otp)$/i;
const CAMEL_SECRET_RE = /[a-z0-9](Token|Key|Pass|Passwd|Password|Pwd|Secret|Code|Sig|Signature|Auth|Session|SessionId|Otp)$/;
/** Every key of the query and of the hash ("#token=x", "#/cb?token=x&y=1"). */
const urlKeys = (url) => {
  const hash = url.hash.replace(/^#/, '');
  const part = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : hash;
  return [...url.searchParams.keys(), ...part.split('&').filter((x) => x.includes('=')).map((x) => x.slice(0, x.indexOf('=')))];
};
const secretKey = (k) => SECRET_KEY_RE.test(k) || CAMEL_SECRET_RE.test(k);
const hostOf = (u) => { try { return new URL(u).host; } catch { return '(địa chỉ hỏng)'; } };

/** True when a start page carries user:pass@ or a query key that looks like a secret (token, key, password, …). */
export function tabSecret(u) {
  let url;
  try {
    url = new URL(u);
  } catch {
    return true;
  }
  if (url.username || url.password) return true;
  return urlKeys(url).some(secretKey);
}

/** Start pages per email, read from the "tab" column of the owner's file: email -> cleaned URLs. */
export function cleanRowTabs(raw) {
  const out = new Map();
  for (const [e, urls] of Object.entries(raw ?? {})) {
    const list = cleanTabs(urls);
    if (list.length) out.set(String(e).trim().toLowerCase(), list);
  }
  return out;
}

/** A name the owner typed for one profile with no email: optional (empty = no name), no @, no control characters. */
export function cleanName(raw) {
  const name = String(raw ?? '').trim();
  if (name.length > 100) throw new HttpError(400, 'Tên tối đa 100 ký tự');
  if (/[\u0000-\u001f@]/.test(name)) throw new HttpError(400, 'Tên có @ hoặc ký lạ');
  return name;
}

/** A name prefix for "Theo số lượng"; empty = profiles with no name (owner 2026-12-03). */
export function countPrefix(raw) {
  const prefix = String(raw ?? '').trim();
  if (!prefix) return '';
  if (prefix.length > 80) throw new HttpError(400, 'Tiền tố quá 80 ký tự');
  if (/[\u0000-\u001f@]/.test(prefix)) throw new HttpError(400, 'Tiền tố không được có @');
  return profileNameFor(prefix);
}

/** The next `n` names "<prefix><counter>": counted on from the highest counter already used, never reusing a taken name. */
export function countNames(prefix, n, taken) {
  const used = new Set([...taken].map((x) => String(x).toLowerCase()));
  const low = prefix.toLowerCase();
  let at = 0;
  for (const name of used) {
    const rest = name.startsWith(low) ? name.slice(low.length) : '';
    if (/^\d{1,6}$/.test(rest)) at = Math.max(at, Number(rest));
  }
  const names = [];
  while (names.length < n) {
    const name = `${prefix}${String(++at).padStart(2, '0')}`;
    if (!used.has(name.toLowerCase())) names.push(name);
  }
  return names;
}

/** What the owner types to delete a real profile: its exact name, or its id when it has no name. */
export const confirmText = (id, name) => (String(name ?? '').trim() ? String(name) : String(id));

const SITE_RE = /^[a-z0-9.-]+\.[a-z]{2,}$/i;

/**
 * AdsPower's own refusal for a full plan, made plain. A create refusal carries the quota, which is
 * remembered (vault.js learnLimitFrom) so the dashboard knows it from then on. Returns the new
 * message, or null when the error is not a quota refusal.
 */
export function quotaRefusal(message, { file = PLAN_LIMIT_FILE } = {}) {
  const n = learnLimitFrom(message, { file });
  if (n) return `AdsPower chỉ cho ${n} profile`;
  if (PACKAGE_LIMIT_RE.test(String(message ?? ''))) return 'AdsPower: gói đã đầy';
  return null;
}

const MAX_ENTRIES = 500;

/**
 * An email that is in the vault but has no profile: true = a profile is created for it, false = it is skipped.
 * An assumption of the coordinator (2026-12-03), not asked of the owner. The page reads it from the server config.
 */
export const CREATE_VAULT_EMAILS = true;

/** What happens to one pasted entry (owner 2026-12-03: an email that exists must show it, one line each). */
export const EMAIL_KIND_TEXT = {
  new: 'sẽ tạo', vault: 'trong kho — sẽ tạo', held: 'trong kho — bỏ qua', has: 'đã có profile — bỏ qua', link: 'trùng tên profile — tự gắn',
  dup: 'trùng — bỏ', bad: 'không phải email — bỏ',
};

/**
 * Every entry with its kind, checked on the server whatever the page showed. Only the number of an existing profile
 * is said about it. An entry that is no email is named by its line only: it may be anything, a password included.
 * @param {string[]} entries  as pasted, trimmed, not de-duplicated
 * @param {object} known  find(email) the vault account; removed(email) one waiting to be purged;
 *   names: lower-case names an unclaimed profile (listed, in the bin, or saved data) can be linked by; numberOf(id);
 *   createVault: CREATE_VAULT_EMAILS ('vault' creates, 'held' skips)
 */
export function classifyEmails(entries, { find, removed = () => null, names = new Set(), numberOf = () => null, createVault = CREATE_VAULT_EMAILS }) {
  const seen = new Set();
  return entries.map((entry, line) => {
    const email = entry.toLowerCase();
    const row = (kind, extra = {}) => ({ line: line + 1, email: kind === 'bad' ? null : email, kind, text: EMAIL_KIND_TEXT[kind], ...extra });
    if (!EMAIL_RE.test(email)) return row('bad');
    if (seen.has(email)) return row('dup');
    seen.add(email);
    const acc = find(email);
    const held = (acc ?? removed(email)?.account)?.profileId;
    if (held) {
      const no = numberOf(held);
      return row('has', no ? { text: `đã có profile #${no} — bỏ qua` } : {});
    }
    if (acc) return row(createVault ? 'vault' : 'held');
    return row(names.has(email) ? 'link' : 'new');
  });
}

/** What the page is told in a few words, said in full to the server log. */
const serverNote = (text) => console.warn(`[ui] ${safeText(text)}`);

/**
 * Why a row got no profile, in at most 6 words. retry only for the reasons known to leave no profile behind: anything
 * not recognised offers no "Thử lại" (it could make a second profile).
 */
export function shortWhy(message) {
  const text = String(message ?? '');
  if (/[Cc]hưa lưu đủ cài đặt/.test(text)) return { why: 'Tạo dở, đã khóa', retry: false };
  if (/đã gắn profile/.test(text)) return { why: 'Email đã có profile', retry: false };
  if (/đã có profile tên|[Cc]òn trong AdsPower:/.test(text)) return { why: 'Trùng tên profile', retry: false };
  // A proxy that did not connect (proxy-reach.js). Named by hand: "Thử lại" takes a free one instead.
  const dead = text.match(/^Proxy ([^\s:]+) không kết nối(?: ·|$)/);
  if (dead) return { why: 'Proxy không kết nối', retry: true, ownProxy: true }; // the row shows which
  if (/^Proxy không kết nối/.test(text)) return { why: 'Proxy không kết nối', retry: true };
  // A proxy picked by hand that was the trouble: "Thử lại" takes a free one instead, however long the reason is.
  const own = text.match(/^Proxy (đã chọn|(?!dán:)[^\s:]+): [^.]*(\.[^.\s][^.]*)*/);
  if (own) return { why: own[0].split(/\s+/).length <= 6 ? own[0] : `Proxy ${own[1]} không dùng được`, retry: true, ownProxy: true };
  if (/Thiếu .*proxy/.test(text)) return { why: 'Thiếu proxy trống', retry: true };
  // A pasted line that could not be saved: "Thử lại" takes a free proxy instead.
  if (/^(Dòng \d+:|Chưa lưu được proxy|Proxy dán:)/.test(text)) return { why: text, retry: true, ownProxy: true };
  if (/^Chưa đọc được/.test(text)) return { why: 'Chưa đọc được AdsPower', retry: true };
  if (/^Chưa tạo được nhóm/.test(text)) return { why: 'Chưa tạo được nhóm', retry: true };
  return { why: 'Không tạo được', retry: false };
}

/** Runs whose targets and sent settings are kept (memory only): the latest ones. */
const KEPT_RUNS = 20;

/** When the recycle bin is read again for deletes whose answer never came. */
const SETTLE_MS = [5_000, 15_000, 60_000, 300_000];

/**
 * Owner 2026-12-07 («Có, sửa đi»: an email that already exists waited ~25 s, most of it reading the whole recycle bin,
 * 1 196 entries at 1 request/s). The bin is read whole for "add emails" only when it could change what happens: an email
 * new to the vault whose name the dashboard's kept copy of the bin holds, or a kept copy that is missing, older than
 * this, or older than the last job that may have changed the bin (server.js keptBin). A link to a trashed profile is
 * still decided on a fresh read.
 */
export const KEPT_BIN_MS = 10 * 60_000;
/**
 * Owner 2026-12-07 («khi tôi dán proxy thì lúc đó kiểm proxy rồi thì đâu cần kiểm nữa»): the create reuses a
 * "connects" result of the same proxy (type, address, login) this young (the test of the paste), instead of testing again.
 */
export const REUSE_OK_MS = 10 * 60_000;

/** Times of reads started together, said in one server-log line (no names, no logins). */
function stopwatch() {
  const took = [];
  const started = Date.now();
  return {
    timed: async (label, fn) => {
      const at = Date.now();
      try {
        return await fn();
      } finally {
        took.push(`${label} ${((Date.now() - at) / 1000).toFixed(1)}s`);
      }
    },
    say: (what) => serverNote(`${what}: ${((Date.now() - started) / 1000).toFixed(1)}s (${took.join(', ')})`),
  };
}
/** A read started ahead that may end up unused: its refusal is handled where it is awaited, never left unhandled. */
const ahead = (p) => {
  p?.catch?.(() => {});
  return p;
};

export function createActions({ ads, jobs, monitor, state, persist, store, makeMailboxes = createMailboxes, runGate = runNewProfileGate, runRebuiltGate = gateRebuilt, retire = retireProfile, limitFile = PLAN_LIMIT_FILE, needsMeasured = hostNeedsMeasuredBundle(), hostOs = detectHostOs(), proxyBook = PROXY_BOOK_ON, createVault = CREATE_VAULT_EMAILS, listMailboxes = mailboxes, listDomains = mailDomains, readLinkOf = listMailboxes === mailboxes ? mailReadLink : async () => null, reachOf = proxyReach, health = createProxyHealth({ reach: reachOf, gapMs: 0 }), trashBook = createTrashBook(), settleMs = SETTLE_MS, retest = {}, keptBin = () => null }) {
  const RT = { max: RETEST_MAX, parallel: RETEST_PARALLEL, ms: RETEST_MS, ...retest };
  state.gate ??= {};
  state.opens ??= {};
  /** The tool's own opens: a profile made here that nobody opened stays "Chưa mở" (tool-opens.js). */
  const toolDeps = { ads, state, persist };
  /**
   * Which proxy these profiles are on, written down before they are deleted: AdsPower's bin does not keep it. false:
   * nothing was written, and then none of them may be deleted (the proxy delete would lose sight of it).
   */
  function noteProxies(ctx, records) {
    try {
      trashBook.record(records);
      return true;
    } catch (err) {
      logDetail(err, 'ghi sổ proxy đã dùng');
      ctx.log('Chưa ghi sổ proxy', { level: 'warn' });
      return false;
    }
  }
  const NOT_NOTED = 'Chưa ghi sổ: giữ';
  /**
   * Before a delete: the country of each profile's saved proxy is kept while the profile itself still tells it (its
   * ip_country), else the freed proxy reads "chưa rõ nước" and is never picked again (owner 2026-12-09). Never stops a delete.
   */
  async function keepCountries(records) {
    try {
      await ads.keepProfileCountries?.(records, { profiles: monitor.raw?.length ? monitor.raw : undefined });
    } catch (err) {
      logDetail(err, 'giữ nước proxy trước khi xóa');
    }
  }
  const toolOpen = (id, fn, options) => asToolOpen(toolDeps, id, fn, options);
  /** A tag the server cannot honour (the proxy book is off) is refused, never ignored. */
  function askedTag(raw) {
    const tag = cleanProxyTag(raw);
    if (tag && !proxyBook) throw new HttpError(503, OFF_TEXT);
    return tag;
  }
  /** Profiles made here that the profile list may not show yet: they count toward their proxy and the plan. */
  const recent = new Map();

  // What a deleted profile leaves behind: the same bookkeeping as a retire (nothing is unlinked: the vault finds it in
  // the bin). A delete whose answer never came (a command that broke, a server that died after it went out) gets it
  // when a later read finds the profile in the recycle bin. Which proxy it was on was written down before the delete.
  /** Profiles whose delete asked to keep the proxy for the email (the tick "Cho email này dùng tiếp proxy"); read when the delete is booked. */
  const keepProxyOf = new Set();
  /**
   * The proxy of a deleted profile is let go by default (owner 2026-12-06: «luôn mặc định bỏ chọn cho phép sử dụng proxy này nếu
   * xoá profile»): the email of the profile stops holding it, so it counts as free everywhere (vault, create dialog, automatic
   * pick). With the tick on it stays held for the email. Only the dashboard's own bookkeeping changes: how a profile is deleted
   * (CLAUDE.md rule 1) is not touched here.
   */
  function letProxyGo(id) {
    if (keepProxyOf.delete(id)) return;
    const acc = store.byProfile?.(id);
    if (acc?.proxyId) store.releaseProxy?.(acc.email);
  }
  function bookDeleted(id) {
    letProxyGo(id);
    recent.delete(id);
    forgetRecycleBin();
    monitor.forget?.(id);
    markScoreDeleted(state, id);
    persist();
  }
  const unsettled = new Map(); // profile id -> its row in the job history
  let settleTimer = null;
  let settleTries = 0;
  async function settle() {
    try {
      const bin = new Set((await recycleBin(ads)).map((x) => String(x.profile_id)));
      for (const [id, row] of unsettled) {
        if (!bin.has(id)) continue;
        if (row) row.settled = true; // kept with the history: not done again after a restart
        unsettled.delete(id);
        bookDeleted(id);
      }
    } catch (err) {
      logDetail(err, 'đọc thùng rác sau lần xóa chưa rõ');
    }
  }
  function planSettle() {
    clearTimeout(settleTimer);
    if (!unsettled.size || settleTries >= settleMs.length) return;
    settleTimer = setTimeout(async () => {
      settleTries++;
      await settle();
      planSettle();
    }, settleMs[settleTries]);
    settleTimer.unref?.();
  }
  function awaitDelete(id, row) {
    unsettled.set(id, row ?? null);
    settleTries = 0;
    planSettle();
  }
  // Rows a stopped server left behind: sent, never answered.
  for (const job of jobs.jobs?.values?.() ?? []) {
    if (!['delete', 'retire'].includes(job.kind)) continue;
    for (const row of job.items ?? []) if (row.sent && row.status === 'unknown' && !row.settled) unsettled.set(String(row.key), row);
  }
  planSettle();
  function recentProfiles() {
    for (const [id, p] of recent) if (monitor.profile?.(id) || (monitor.profilesAt ?? 0) > p.at + RECENT_GRACE_MS) recent.delete(id);
    return [...recent.values()];
  }
  const listedProfiles = () => [...monitor.profiles, ...recentProfiles()];

  function pickProfiles(ids) {
    if (!Array.isArray(ids) || !ids.length) throw new HttpError(400, 'Chưa chọn profile nào');
    return [...new Set(ids.map(String))].map((id) => {
      const p = monitor.profile(id);
      if (!p) throw new HttpError(404, `Không thấy ${id}. Bấm Làm mới`);
      return p;
    });
  }

  const problemOf = (id) => gateProblem(state.gate, id, monitor.profile?.(id));
  /** Made groups by lower-case name: runs asking for the same new name take turns, the later one reuses the group. */
  const groupTurns = new Map();
  /** An error's own text goes to the server log; the page gets `said` (ROW_FAILED when none is given). */
  function logged(err, where, said = ROW_FAILED) {
    logDetail(err, where);
    return said;
  }
  /** What a failed row says: a sentence written for it, else one fixed sentence (the error goes to the log). */
  function rowText(err, key) {
    const refused = refusal(err, key);
    if (refused) return refused;
    const full = quotaRefusal(err.message, { file: limitFile });
    return full ? logged(err, 'hạn mức profile', full) : pageText(err) ?? logged(err, 'một dòng việc');
  }

  /** Give a profile made inside a running job to that job: nothing else may open, link or delete it meanwhile. */
  function claim(ctx, claims, id) {
    jobs.claims?.set(id, ctx.job?.id);
    claims.push(id);
  }

  /** A profile that did not pass the gate after its creation is never used (opened, logged in, saved from). */
  function refuseGated(profiles) {
    for (const p of profiles) {
      const why = problemOf(p.id);
      if (!why) continue;
      serverNote(`#${p.no} bị khóa: ${why}`); // the reasons are in the row's details on the page (state.gate)
      throw new HttpError(409, `#${p.no} bị khóa: xóa, tạo lại`);
    }
  }

  /** Written at once, not debounced: a server stopped right after must still know this profile was not checked. */
  function rememberGate(id, record) {
    state.gate[id] = { ...record, at: Date.now() };
    (persist.flush ?? persist)();
  }

  const label = (p) => `#${p.no} ${p.name}`;
  const items = (profiles) => profiles.map((p) => ({ key: p.id, label: label(p) }));
  const count = (n, what) => `${n} ${what}`;
  /** Job title wording (owner 2026-12-03): "profile #886", never the raw profile name. */
  const who = (profiles) => (profiles.length === 1 ? `profile #${profiles[0].no}` : count(profiles.length, 'profile'));

  /** The unmeasured-bundle refusal in plain words (key = the bundle file of that row), or null. */
  function refusal(err, key) {
    if (err?.code !== 'UNMEASURED_BUNDLE') return null;
    const all = listBundles().filter((b) => !b.error);
    const source = all.find((b) => b.file === key)?.source;
    return unmeasuredRefusalText(err, {
      measuredFile: all.find((b) => b.measured && b.source.id === source?.id)?.file,
      locked: source ? gateProblem(state.gate, source.id, monitor.profile?.(source.id)) : null,
    });
  }

  /** The end of a restore job: its one line (also in the log) goes into the result, which the page shows in the footer. */
  function endSummary(ctx, r) {
    if (!ctx.job?.items) return r; // a bare context (a test calling run directly) has no rows to count
    const summary = restoreSummary(ctx.job.items);
    ctx.log(summary);
    return { ...r, summary };
  }

  /** Run fn for each key; one failure marks that row and moves on; cancel stops the loop. */
  async function each(ctx, keys, fn) {
    let failed = 0;
    let skipped = 0;
    for (const key of keys) {
      ctx.checkCancel();
      try {
        await fn(key);
      } catch (err) {
        if (err instanceof CancelledError) throw err;
        if (err?.skip) {
          skipped++;
          ctx.update(key, 'skipped', err.message);
          ctx.log(err.message, { key, level: 'warn' });
          continue;
        }
        failed++;
        const msg = rowText(err, key);
        ctx.update(key, 'error', msg);
        ctx.log(msg, { key, level: 'error' });
      }
    }
    return { failed, skipped };
  }

  /**
   * Run the fidelity check on `profileId` against a bundle; store the report; return [status, detail].
   * hintsWritten: whether the recreate wrote the source's client hints (from restoreProfile). A later
   * re-check reuses what the first report recorded; otherwise fidelityReport's default applies.
   */
  async function runFidelity(ctx, key, profileId, file, { hintsWritten } = {}) {
    const bundle = loadBundle(bundlePath(file));
    const done = await beginToolOpen(toolDeps, profileId);
    try {
      return await compare(ctx, key, profileId, file, bundle, hintsWritten);
    } finally {
      await done();
    }
  }

  async function compare(ctx, key, profileId, file, bundle, hintsWritten) {
    const report = await fidelityReport(ads, profileId, bundle, {
      bundleFile: file,
      hintsWritten: hintsWritten ?? state.fidelity[profileId]?.hintsWritten ?? undefined,
      step: (s) => {
        ctx.update(key, 'checking', `Đối chiếu: ${FID_STEPS[s] ?? s}`);
        ctx.log(`Đối chiếu ${FID_STEPS[s] ?? s}`, { key });
      },
    });
    // After the comparison, which must read the stored cookies before any open. Report only (real data inside).
    if (report.recreated) report.gate = await rebuiltGate(ctx, key, profileId, bundle);
    state.fidelity[profileId] = report;
    persist();
    const diffs = report.rows.filter((x) => x.status === 'diff').map((x) => x.label);
    if (diffs.length) {
      serverNote(`đối chiếu ${profileId}, lệch: ${diffs.join(', ')}`);
      ctx.log(`Lệch ${diffs.length} trường`, { key, level: 'warn' });
    }
    const [status, line] = verdictLine(report);
    if (!report.gate) return [status, line];
    const passed = report.gate.verdict === 'pass';
    ctx.log(`${line} · ${gateText(report.gate)}`, { key });
    return [!passed && status !== 'mismatch' ? 'warn' : status, passed ? line : gateText(report.gate)];
  }

  /**
   * A profile rebuilt from one that failed the gate is the same bad machine (the rebuilt gate compares it with that
   * very source): the lock goes with it. Writes the dashboard's record only, never the profile.
   */
  const lockOf = (bundle) => gateProblem(state.gate, bundle.source?.profile_id, bundle.source ?? {}); // null when the dashboard knows it passed

  function carryLock(bundle, profileId) {
    const src = bundle.source ?? {};
    const why = gateProblem(state.gate, src.profile_id, src);
    if (!why) return null;
    rememberGate(profileId, { status: 'fail', passed: 0, total: 0, fails: [`dựng lại từ profile ${src.profile_id}: ${why}`], reported: [], identity: null });
    return problemOf(profileId);
  }

  async function rebuiltGate(ctx, key, profileId, bundle) {
    ctx.update(key, 'checking', 'kiểm tra profile dựng lại');
    const g = await runRebuiltGate(ads, profileId, bundle);
    if (g.fails.length) {
      serverNote(`kiểm profile dựng lại ${profileId}, không đạt: ${g.fails.join('; ')}`);
      ctx.log(`Không đạt ${g.fails.length} mục`, { key, level: 'warn' });
    }
    if (g.error) serverNote(`kiểm profile dựng lại ${profileId}: ${g.error}`);
    const { score, error } = scoreOfVerdict(g);
    if (error) {
      serverNote(`chấm điểm ${profileId}: ${error}`);
      ctx.log('Không chấm được điểm', { key, level: 'warn' });
    }
    const p = monitor.profile?.(profileId);
    if (recordScore(state, { profileId, no: p?.no, name: p?.name ?? bundle.source?.name, source: 'rebuilt', verdict: g.verdict }, score)) persist();
    return g;
  }

  /** A new profile that did not get the source's uaData (platformVersion follows the UA): say so. */
  function logHints(ctx, key, res) {
    const h = res.clientHints;
    if (!h || h.written) return;
    const notYet = /no writeClientHints/.test(h.error ?? '');
    serverNote(`chưa chép platformVersion của profile gốc (profile mới lấy theo UA)${notYet ? '' : `: ${h.error}`}`);
    ctx.log('Chưa chép bản hệ điều hành', { key, level: notYet ? 'info' : 'warn' });
  }

  /** The newest saved copy of a profile's browser data folder, or null: the ONE test of "will it be copied back" (the page
   *  asks the same of the bundle it holds: `bundle.cache`). */
  const cacheBundleFor = (id) => listBundles().find((b) => !b.error && b.source.id === id && b.cache) ?? null;

  /** Free slots right now, counting what this job has already brought back (the list may not show them yet). Infinity when
   *  the plan limit is unknown. Asked before EACH restore command: another job or the owner may have used a slot meanwhile. */
  function slotsLeft(brought) {
    const ids = new Set([...listedProfiles().map((p) => p.id), ...brought]);
    const limit = planLimit({ used: ids.size, file: limitFile });
    return limit == null ? Infinity : limit - ids.size;
  }

  /** Why a data folder could not be copied back, in words written for the log (the error's own text stays in the server log). */
  const copyWhy = (err) => (/not found/i.test(err?.message ?? '') ? 'Chép lỗi: bản sao mất' : /already has a cache folder/i.test(err?.message ?? '') ? 'Chép lỗi: profile đã mở' : 'Chép dữ liệu lỗi');

  /** Put the saved data folder back into a profile that has just come back. { copied, why }: a failed copy does not undo the restore. */
  function putDataBack(id) {
    const saved = cacheBundleFor(id);
    if (!saved) return { copied: false, why: 'chưa có bản sao dữ liệu' };
    try {
      restoreCache(loadBundle(bundlePath(saved.file)).cache, id);
      return { copied: true, saved: savedOn(saved.exportedAt) };
    } catch (err) {
      logDetail(err, `chép lại dữ liệu ${id}`);
      return { copied: false, why: copyWhy(err) };
    }
  }

  /** Pre-check against the plan limit (vault.js); a number the live count disproves blocks nothing: AdsPower decides. */
  function requireSlots(n) {
    const used = listedProfiles().length;
    const limit = planLimit({ used, file: limitFile });
    if (limit == null) return;
    const free = limit - used;
    if (n > free) {
      serverNote(`không đủ chỗ: còn ${Math.max(0, free)}/${limit}, cần ${n} (xóa bớt, hoặc sửa hạn mức trong Cài đặt)`);
      throw new HttpError(409, `Không đủ chỗ: còn ${Math.max(0, free)}/${limit}`);
    }
  }

  /**
   * Country of every saved proxy, from what AdsPower recorded (ads.proxyCountries: never a guess, never a default).
   * The raw profile list the monitor already holds is passed on (it carries the proxy logins the match needs; it
   * never leaves the server). Nothing is opened to measure: a proxy without a country is simply not used.
   */
  function proxyCountryMap() {
    return ads.proxyCountries({ profiles: monitor.raw?.length ? monitor.raw : undefined });
  }

  /** { email: proxyId } from the page -> Map; "auto" / empty means the automatic pick. Nothing else is read from it. */
  function cleanPicks(picks) {
    const out = new Map();
    if (!picks || typeof picks !== 'object' || Array.isArray(picks)) return out;
    for (const [e, id] of Object.entries(picks)) {
      const email = String(e).trim().toLowerCase();
      const pid = String(id ?? '').trim();
      if (!email || !pid || pid === 'auto') continue;
      if (!/^\d{1,9}$/.test(pid)) throw new HttpError(400, `Proxy không hợp lệ cho ${email}`);
      out.set(email, pid);
    }
    return out;
  }

  /** Proxies picked by position ("profile 1, 2, …", no email known yet): '' = the automatic pick. */
  function cleanSlots(raw, total) {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.length > total) throw new HttpError(400, 'Danh sách proxy không hợp lệ');
    const out = raw.map((x) => {
      const id = String(x ?? '').trim();
      if (!id || id === 'auto') return null;
      if (!/^\d{1,9}$/.test(id)) throw new HttpError(400, 'Danh sách proxy không hợp lệ');
      return id;
    });
    const named = out.filter(Boolean);
    if (new Set(named).size !== named.length) throw new HttpError(400, 'Mỗi proxy chỉ một profile');
    return out;
  }
  /** Picks by position follow the rules of any pick; one that breaks them refuses the whole request, before anything. */
  // emailAt(i): the email row i will have (a new mailbox), '' when none: its root-domain mates may share the pick.
  async function checkSlots(slots, testAt, pre = {}, emailAt = () => '') {
    const keys = slots.map((id, i) => (id ? `slot:${i}` : null)).filter(Boolean);
    if (!keys.length) return;
    const refused = await checkPicks(keys, new Map(keys.map((k) => [k, slots[Number(k.slice(5))]])), (k) => testAt(Number(k.slice(5))), pre, (k) => emailAt(Number(k.slice(5))));
    const [first] = refused;
    if (first) throw new HttpError(400, `Proxy ${proxyWord(await (pre.proxies ?? savedProxies(ads)), slots[Number(first[0].slice(5))])}: ${first[1]}`);
  }

  /** The one valid email a "Tên profile" holds, lower-cased; null when it holds none (a name with @ that is no email keeps its refusal). */
  const mailInName = (raw) => {
    const text = String(raw ?? '').trim().toLowerCase();
    return text.includes('@') && text.length <= 254 && EMAIL_RE.test(text) ? text : null;
  };
  /** Where an email typed as a name comes from: { have: true } (the mailbox exists) or { newEmail } (its domain allows creating it). Reads only. */
  async function routeNameEmail(addr) {
    let boxes;
    try {
      boxes = await listMailboxes();
    } catch {
      throw new HttpError(502, 'Chưa đọc được hộp thư');
    }
    if (boxes === null) throw new HttpError(400, 'Chưa có API key email');
    if (boxes.some((m) => String(m.email).toLowerCase() === addr)) return { have: true };
    const at = addr.lastIndexOf('@');
    const [local, domain] = [addr.slice(0, at), addr.slice(at + 1)];
    const roots = (await listDomains())?.roots ?? [];
    const root = roots.find((r) => r.name === domain);
    const parent = root ?? roots.find((r) => r.subs.includes(domain));
    if (!parent) throw new HttpError(400, 'Tên miền không dùng được');
    return { newEmail: { tag: '', domain: parent.name, sub: root ? '' : domain, names: [local] } };
  }
  /** The "Tạo email mới" choices as the email system takes them; anything odd refuses before a mailbox exists. */
  function cleanNewMail(raw, total) {
    const tag = String(raw?.tag ?? '').trim();
    if (tag.length > 40) throw new HttpError(400, 'Tag tối đa 40 ký tự');
    const names = [].concat(raw?.names ?? []).map((x) => String(x ?? '').trim().toLowerCase());
    if (names.length > total) throw new HttpError(400, 'Thừa tên email');
    if (names.some((x) => x && (x.length > 64 || !/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(x) || x.includes('..')))) throw new HttpError(400, 'Tên email không hợp lệ');
    const given = names.filter(Boolean);
    if (new Set(given).size !== given.length) throw new HttpError(400, 'Tên email bị trùng');
    const domain = String(raw?.domain ?? '').trim().toLowerCase();
    const sub = String(raw?.sub ?? '').trim().toLowerCase();
    if (sub && !domain) throw new HttpError(400, 'Chọn tên miền trước');
    return { tag, names, domain, sub };
  }
  /** Every Chrome version a new profile may draw (weight above 0) is downloaded (rule 7), as the job will require. */
  async function requireKernels() {
    if (typeof ads.assertChromeKernelDownloaded !== 'function' || typeof ads.getKernelSettings !== 'function') return;
    for (const v of ads.getKernelSettings().versions.filter((x) => x.weight > 0)) {
      try {
        await ads.assertChromeKernelDownloaded(v.version);
      } catch (err) {
        logDetail(err, 'bản nhân Chrome');
        throw new HttpError(400, err?.code === 'NOT_DOWNLOADED' ? `Chưa tải Chrome ${v.version}` : 'Chưa đọc được Chrome');
      }
    }
  }
  /** The chosen domain must be one the email system offers now. sub: '' none, '*' any of the root's, or one of them. */
  async function mailTarget({ domain, sub }) {
    if (!domain) return {};
    const root = (await listDomains())?.roots.find((r) => r.name === domain);
    if (!root) throw new HttpError(400, 'Tên miền không còn');
    if (!sub) return { domain };
    if (sub === '*') {
      if (!root.subs.length) throw new HttpError(400, 'Không có tên miền phụ');
      return { domain, subs: root.subs };
    }
    if (!root.subs.includes(sub)) throw new HttpError(400, 'Tên miền không còn');
    return { domain: sub };
  }

  /** Removed-email records that adding these emails again would not undo: they still flag their proxy. */
  const removedWithout = (emails) => {
    const back = new Set(emails.map((e) => store.pendingRemoved?.(e)).filter(Boolean));
    return store.removed().filter((t) => !back.has(t));
  };

  /**
   * Every profile there is, for a proxy decision: AdsPower's list read now (the wrapper's rate-limited queue), with
   * what the monitor and this process already know. The monitor's cache alone may be empty (just started) or miss a
   * profile made outside. No list, no pick: refused.
   */
  async function profilesNow(listed = null) {
    let raw;
    try {
      raw = await (listed ?? ads.listProfiles());
    } catch (err) {
      logDetail(err, 'đọc danh sách profile');
      throw new HttpError(502, 'Chưa đọc được profile: thử lại');
    }
    const byId = new Map(listedProfiles().map((p) => [p.id, p]));
    for (const p of raw.map(publicProfile)) byId.set(p.id, p);
    return [...byId.values()];
  }

  const endpointOf = (p) => proxyKey(p?.host, p?.port);
  /** Every saved id of the same host:port as these ids: duplicate saved entries are one proxy. */
  function sameEndpoint(proxies, ids) {
    const wanted = new Set([...ids].map(String));
    const keys = new Set(proxies.filter((p) => wanted.has(p.id)).map(endpointOf));
    return proxies.filter((p) => wanted.has(p.id) || keys.has(endpointOf(p))).map((p) => p.id);
  }

  /**
   * Saved proxies something already uses, by host:port: a profile, or any account that holds it. A new profile only
   * ever gets a proxy outside this set (owner 2026-12-03: «luôn chọn proxy chưa được sử dụng»), whatever the saved
   * per-proxy limit says. self: the account being served, whose own record does not count. profiles: profilesNow().
   * share: an email whose root-domain mates do not count either (owner 2026-12-08, «email chung gốc domain cho phép nó sử
   * dụng chung proxy»): given only where a proxy is named (a pick by hand, the account's own, a restore), never to the
   * automatic pick, which still takes only unused proxies. A profile linked to no email always counts.
   */
  function usedProxyIds(proxies, profiles, self = null, { share = null } = {}) {
    const root = mailRoot(share);
    const mate = (email) => Boolean(root) && mailRoot(email) === root;
    const others = store.all().filter((a) => a !== self && a.email !== self?.email && !mate(a.email));
    // A profile's email as the dashboard shows it (the vault's, else what the monitor learnt, else an email-shaped name).
    const emailOf = (p) => store.byProfile?.(p.id)?.email ?? (typeof monitor.emailFor === 'function' ? monitor.emailFor(p) : '');
    const usage = proxyUsage(proxies, others, profiles.filter((p) => p.proxy?.host && !(root && mate(emailOf(p)))));
    return sameEndpoint(proxies, proxies.filter((p) => usage.get(p.id)?.count).map((p) => p.id));
  }

  /**
   * A profile that comes back from the recycle bin brings its old proxy with it (AdsPower keeps it in the record). Since a
   * deleted profile lets its proxy go (letProxyGo), another profile or account may have it by now: such a row is not restored
   * ("Proxy cũ có profile khác dùng", 6 words), so one proxy is never on two profiles. The old proxy is what the dashboard
   * wrote down at the delete (the trash book), else what the email held or let go. Nothing known = nothing to compare.
   * @returns {Promise<Map<string, string>>} profile id -> the saved proxy id that is taken
   */
  async function oldProxyTaken(ids, hint = () => null) {
    const out = new Map();
    let notes = [];
    try {
      notes = trashBook.read();
    } catch (err) {
      logDetail(err, 'đọc sổ proxy đã dùng');
    }
    const proxies = await savedProxies(ads);
    const profiles = await profilesNow();
    for (const id of ids) {
      const acc = store.byProfile(id);
      const note = [...notes].reverse().find((e) => e.profileId === id);
      const byNote = note ? proxies.find((p) => p.id === note.proxyId || (note.host && proxyKey(p.host, p.port) === proxyKey(note.host, note.port))) : null;
      const held = acc ? proxies.find((p) => p.id === (acc.proxyId ?? acc.freedProxyId)) : null;
      const said = hint(id); // a saved bundle's own proxy (the restore from "Dữ liệu"): host and port only
      const bySaved = said?.host ? proxies.find((p) => proxyKey(p.host, p.port) === proxyKey(said.host, said.port)) : null;
      const mine = held ?? byNote ?? bySaved;
      if (!mine) continue;
      const taken = usedProxyIds(proxies, profiles.filter((p) => p.id !== id), acc ?? null, { share: acc?.email });
      if (taken.includes(mine.id)) out.set(id, mine.id);
    }
    return out;
  }
  const OLD_PROXY_TAKEN = 'Proxy cũ có profile khác dùng';

  /** May this account keep the proxy it holds? Only HTTP / SOCKS5, and only while no profile and no OTHER account uses it
   *  (emails of its root domain aside). */
  function ownProxyFree(proxies, profiles, acc, proxyId) {
    const mine = proxies.find((p) => p.id === proxyId);
    if (!mine || otherType(mine.type)) return false;
    return !usedProxyIds(proxies, profiles.filter((p) => p.id !== acc.profileId), acc, { share: acc.email }).includes(mine.id);
  }
  /** Is a proxy this email may take in use by others all the same (its root-domain mates)? Then no hold is taken for it:
   *  the book's hold gives out unused proxies only. */
  const sharedUse = (proxies, profiles, acc, id) => usedProxyIds(proxies, profiles.filter((p) => p.id !== acc?.profileId), acc).includes(id);

  /** Saved proxies the automatic pick never takes because of their kind (only HTTP and SOCKS5 are given out). */
  const otherTypes = (proxies) => proxies.filter((p) => otherType(p.type)).map((p) => p.id);

  /**
   * ok: false when not one of these emails could get a proxy (the rules createOne applies, looked at before any write).
   * unsupported / other: unused proxies of their kind left out only for their country (no language list) or their
   * type (proxy book).
   */
  /** pre: reads already started by the caller ({proxies, countries, profiles, book} promises), so no list is read twice. */
  async function anyProxyFor(emails, pick, tag, pre = {}) {
    const proxies = await (pre.proxies ?? savedProxies(ads));
    const flagged = new Set([...proxyHistory(proxies, removedWithout(emails))].filter(([, h]) => h.needsChange).map(([pid]) => pid));
    let countries;
    try {
      countries = await (pre.countries ?? proxyCountryMap());
    } catch (err) {
      logDetail(err, 'đọc nước proxy');
      throw new HttpError(502, 'Chưa đọc được proxy: thử lại');
    }
    const profiles = await (pre.profiles ?? profilesNow());
    const used = usedProxyIds(proxies, profiles);
    const unknown = proxies.filter((p) => !proxyCountryOf(countries, p.id)).map((p) => p.id);
    const skip = new Set([...flagged, ...unknown, ...otherTypes(proxies), ...used]);
    const taken = proxyBook ? new Set([...takenProxies(flagged), ...used, ...health.recentDownIds(proxies)]) : null;
    const book = proxyBook ? await (pre.book ?? ads.listProxies()) : [];
    const idle = book.filter((p) => p.usedBy === 0 && !taken?.has(String(p.proxyId)) && (!tag || p.tags.includes(tag))
      && emails.some((e) => Boolean(p.test) === isTestEmail(e)));
    const unsupported = idle.filter((p) => !otherType(p.type) && p.country && !languagesForCountry(p.country)).length;
    const other = idle.filter((p) => otherType(p.type)).length;
    const ok = emails.some((e) => {
      if (pick.has(e)) return true; // checked by checkPicks
      const acc = store.find(e) ?? store.pendingRemoved?.(e)?.account;
      if (acc?.proxyId && ownProxyFree(proxies, profiles, acc, acc.proxyId)) return Boolean(proxyCountryOf(countries, acc.proxyId));
      const test = isTestEmail(e);
      if (proxyBook) return book.some((p) => Boolean(p.test) === test && p.usedBy === 0 && !taken.has(String(p.proxyId)) && !otherType(p.type) && languagesForCountry(p.country) && (!tag || p.tags.includes(tag)));
      return Boolean(pickProxy(proxies, new Map(), 1, { test, skip }));
    });
    return { ok, unsupported, other };
  }

  /** Rows (emails, in order) whose picked proxy breaks a rule -> Map(email -> short reason). Earlier rows count. */
  /** pre: reads already started by the caller ({proxies, countries, profiles} promises), so no list is read twice. */
  // emailOf: the email a key stands for (a key may be "slot:<i>"), whose root-domain mates may share the picked proxy.
  async function checkPicks(emails, pick, testOf = isTestEmail, pre = {}, emailOf = (e) => e) {
    const [proxies, countries, profiles] = await Promise.all([pre.proxies ?? savedProxies(ads), pre.countries ?? proxyCountryMap(), pre.profiles ?? profilesNow()]);
    const flagged = new Set([...proxyHistory(proxies, removedWithout(emails))].filter(([, h]) => h.needsChange).map(([pid]) => pid));
    const taken = new Map(); // proxy id -> emails of this request's earlier rows on it
    const refused = new Map();
    for (const e of emails) {
      const id = pick.get(e);
      if (!id) continue;
      const email = emailOf(e);
      const acc = email ? store.find(email) : null; // a new email holds no proxy yet
      const proxy = proxies.find((p) => p.id === id) ?? null;
      const earlier = taken.get(id) ?? [];
      const busy = earlier.some((x) => !mailRoot(email) || mailRoot(x) !== mailRoot(email)) || usedProxyIds(proxies, profiles, acc, { share: email }).includes(id);
      const why = pickRefusal({ proxy, test: testOf(e), flagged: flagged.has(id), countries, count: busy ? 1 : 0, limit: 1 });
      if (why) refused.set(e, why);
      else for (const x of sameEndpoint(proxies, [id])) taken.set(x, [...(taken.get(x) ?? []), email]);
    }
    return refused;
  }

  /** The group asked for by name: an existing one (any case) at once, else made later, just before the first profile. */
  function groupWanted(groupId, groupName) {
    const name = cleanGroupName(groupName);
    if (!name) return groupLabel(groupId);
    const hit = sameGroup(monitor.groups, name);
    if (hit) return String(hit.id);
    if (!proxyBook || typeof ads.createGroup !== 'function') throw new HttpError(503, 'Chưa tạo được nhóm mới');
    return { name };
  }
  /** How long a group just made is trusted while the profile list does not show it yet. */
  const GROUP_TRUST_MS = 120_000;
  /**
   * The id of the wanted group. A new one is made once: runs wanting the same name (any case) take turns, and a later
   * one takes the group the earlier one made. A failed attempt leaves nothing behind for the next. wanted.made: this
   * run made it.
   */
  async function groupId_(wanted) {
    if (typeof wanted !== 'object' || wanted === null) return wanted;
    if (wanted.id) return wanted.id;
    const key = wanted.name.toLowerCase();
    const before = groupTurns.get(key) ?? Promise.resolve(null);
    const turn = before.then(async (made) => {
      const listed = sameGroup(monitor.groups, wanted.name);
      if (listed) return { id: String(listed.id), at: Date.now() };
      if (made && (!monitor.groups || Date.now() - made.at < GROUP_TRUST_MS)) return made;
      const answer = await ads.createGroup(wanted.name);
      const id = String(answer.group_id);
      wanted.made = answer.created !== false;
      if (monitor.groups && !monitor.groups.some((g) => g.id === id)) monitor.groups.push({ id, name: wanted.name });
      return { id, at: Date.now() };
    });
    groupTurns.set(key, turn.catch(() => before));
    try {
      wanted.id = (await turn).id;
    } catch (err) {
      logDetail(err, 'tạo nhóm');
      throw new RowError('Chưa tạo được nhóm mới');
    }
    return wanted.id;
  }

  function groupLabel(groupId) {
    const id = String(groupId || '0');
    if (id !== '0' && monitor.groups && !monitor.groups.some((g) => g.id === id)) throw new HttpError(400, `Không có nhóm ${id}`);
    return id;
  }

  /**
   * First save of a just-linked profile, or a cookie refresh when it already has a measured
   * baseline. Never throws: a failed save is reported and the link stays.
   * @returns {Promise<{ok:boolean, text:string}>}
   */
  async function firstSave(ctx, key, id, measured = null) {
    try {
      const base = baselineBundles().get(id);
      if (base?.measured) {
        const r = await syncCookies(ads, id);
        return { ok: true, text: r.status === 'updated' ? `cookie ${r.before} → ${r.count}` : 'đã lưu từ trước' };
      }
      const open = (await ads.getActive(id)).active;
      // An unmeasured bundle could never be built from here: write none. retention.js saves once it is closed.
      if (open && needsMeasured) {
        // Only a missing first save is done by itself; an unmeasured copy already saved is not measured again unasked.
        if (!base) api.retention?.firstSaveDeferred?.(id); // an earlier failure must not hold back the promised save
        const text = base ? 'CHƯA lưu bản mới: bấm "Xuất"' : 'CHƯA lưu, đang mở: tự lưu';
        ctx.log(base ? 'Profile đang mở. Đóng rồi "Xuất"' : 'Đang mở: bấm "Đóng" để lưu', { key, level: 'warn' });
        return { ok: false, text };
      }
      // Closed and measured by the check after its create: saved from that measurement, not opened again.
      const reuse = !open && measured;
      ctx.update(key, 'working', open || reuse ? 'lưu dữ liệu lần đầu' : 'đo fingerprint, chờ 15 giây');
      const save = () => saveBaseline(ads, id, reuse ? { measured } : { measure: !open });
      const { file, bundle } = await (open || reuse ? save() : toolOpen(id, save));
      serverNote(`lưu dữ liệu lần đầu ${id}: ${file}`);
      ctx.log(`Đã lưu ${bundle.cookies.length} cookie`, { key });
      return { ok: true, text: `đã lưu ${bundle.cookies.length} cookie${open ? ', chưa đo' : ' và fingerprint'}` };
    } catch (err) {
      api.retention?.firstSaveFailed?.(id); // no automatic reopening in a loop
      logDetail(err, `lưu dữ liệu lần đầu ${id}`);
      ctx.log('CHƯA lưu được dữ liệu', { key, level: 'warn' });
      return { ok: false, text: 'CHƯA lưu được dữ liệu' };
    }
  }

  /**
   * One job that creates a profile per target, each through the verify gate before it is offered for use. Nothing here
   * refuses the request: group (groupLabel) and room (requireSlots) are checked by the caller BEFORE it writes
   * anything, so a vault is never left changed by a refusal.
   */
  // What a create run sent (`applied`, README of src/browser/adspower) and what it was asked: in memory only, never on
  // disk or on the job (owner: "Thông số" is of the run just made). Gone after a restart.
  const runs = new Map();
  function keptRun(id, targets, group) {
    const run = runs.get(id) ?? { targets: new Map(targets.map((t) => [t.key, t])), group, applied: new Map(), retried: new Set() };
    runs.delete(id);
    runs.set(id, run);
    while (runs.size > KEPT_RUNS) runs.delete(runs.keys().next().value);
    return run;
  }

  // "Early" requests (UI v27): the job exists at once and the slow reads and the mailbox run INSIDE it. The same code path
  // runs; where it would create its job it hands the job's spec to the early job instead (AsyncLocalStorage), and the
  // early job adopts it: same rows, same run. Every refusal still comes before a mailbox exists and ends the job with its reason.
  const earlyRun = new AsyncLocalStorage();
  const makeJob = (spec) => {
    const cap = earlyRun.getStore();
    if (!cap) return jobs.create(spec);
    cap.spec = spec;
    return { captured: true };
  };
  /** The step of the early job before its rows exist ('prepare' | 'mail'); nothing when the request is not early. */
  const earlyPhase = (name) => earlyRun.getStore()?.ctx.phase?.(name);

  function createJob(targets, { group, title, skipped = [], notes = [], list = null }) {
    dealLines(targets, list);
    let lines = list; // the pasted logins go with this run: dropped once saved
    // Chrome version (rule 7): createProfile with no version named picks it by the saved ratio,
    // counted across every process (src/browser/adspower/). Nothing to pick here.
    // Country (languages, owner 2026-12-03): each profile takes the measured country of the proxy it gets.
    const claims = targets.map((t) => t.claim);
    const loginAfter = []; // {id, email}: made with an email and a Claude start page (createOnProxy)
    return makeJob({
      kind: 'create',
      title,
      items: [...targets, ...skipped].map((t) => ({ key: t.key, label: t.label })),
      claims,
      forget: () => forgetList(lines), // also when it is cancelled before it starts
      // Once the new profiles are released: one login job for them (check only logs in a profile that is logged out).
      after: (job) => {
        // One profile deleted or locked meanwhile must not stop the others (check refuses its whole list).
        const ready = loginAfter.filter((x) => monitor.profile(x.id) && !problemOf(x.id));
        if (!ready.length) return;
        const emails = Object.fromEntries(ready.map((x) => [x.id, x.email]));
        Promise.resolve()
          .then(() => api.check({ profileIds: ready.map((x) => x.id), site: CLAUDE_SITE, login: true, emails, handOver: true }))
          .catch((err) => jobs.addLog(job, logged(err, 'đăng nhập Claude sau khi tạo', 'Chưa đăng nhập được Claude'), { level: 'error' }));
      },
      run: async (ctx) => {
        const kept = keptRun(ctx.job?.id, targets, group);
        for (const x of skipped) ctx.update(x.key, 'skipped', x.detail);
        for (const m of notes) ctx.log(m, { level: 'warn' });
        if (lines) await useList(ctx, targets, lines);
        forgetList(lines);
        lines = null;
        let countries;
        try {
          countries = await proxyCountryMap();
        } catch (err) {
          logDetail(err, 'đọc nước proxy');
          const msg = 'Chưa đọc được proxy: thử lại';
          for (const t of targets) ctx.update(t.key, 'error', msg);
          ctx.log(msg, { level: 'error' });
          return { failed: targets.length };
        }
        let gateFailed = 0;
        // Rows with a proxy picked by the owner hold their place on it: an automatic row before them does not take it.
        const reserved = new Map();
        for (const t of targets) if (t.proxyId) reserved.set(t.proxyId, (reserved.get(t.proxyId) ?? 0) + 1);
        const hadGroup = Boolean(group?.made);
        const r = await each(ctx, targets.map((t) => t.key), async (key) => {
          const t = targets.find((x) => x.key === key);
          if (t.proxyId) reserved.set(t.proxyId, reserved.get(t.proxyId) - 1);
          const sent = new Set();
          try {
            if (!(await createOne(ctx, claims, t, { countries, group, reserved, applied: kept.applied, sent, loginAfter }))) gateFailed++;
          } catch (err) {
            if (!(err instanceof CancelledError)) {
              const facts = shortWhy(err.message);
              const none = { ...facts, retry: false, ownProxy: false };
              // A full plan that refused the create itself (marked at that call) left nothing. Otherwise, once the
              // create call has gone out, a profile may exist: never another try.
              ctx.info?.(key, err.planFull ? { why: 'Gói đã đầy', retry: true } : sent.has(key) ? none : facts);
            }
            throw err;
          }
        });
        r.failed += gateFailed;
        // No function deletes a group: one made for a run in which every row failed stays, and each row says so.
        if (!hadGroup && group?.made && r.failed === targets.length) for (const t of targets) ctx.info?.(t.key, { note: 'Nhóm đã tạo' });
        clearKernelCache();
        await monitor.tick({ full: true });
        return r;
      },
    });
  }

  /** The job of an early request: it exists at once; its first phase is the reads, the mailbox is a phase of its own, then its rows. */
  function startEarly(request) {
    const total = request.mode === 'count' ? Number(request.count) : [].concat(request.emails ?? []).filter((e) => String(e).trim()).length || 1;
    const rows = Number.isInteger(total) && total >= 1 && total <= MAX_ENTRIES ? total : 1;
    const cap = { ctx: null, spec: null };
    return jobs.create({
      kind: 'create',
      title: 'Đang chuẩn bị',
      items: Array.from({ length: rows }, (_, i) => ({ key: `prep:${i}`, label: '' })),
      claims: [],
      phase: 'prepare',
      mail: Boolean(request.newEmail) || (request.mode === 'email' && !String(request.emails ?? '').length && /@/.test(String(request.name ?? ''))),
      forget: () => cap.spec?.forget?.(),
      after: (job) => cap.spec?.after?.(job), // the captured job's follow-up (the Claude login) is this job's
      run: async (ctx) => {
        cap.ctx = ctx;
        await earlyRun.run(cap, () => api.quickCreate({ ...request, early: false }));
        if (!cap.spec) throw new HttpError(500, 'Không tạo được việc');
        ctx.adopt({ title: cap.spec.title, items: cap.spec.items, claims: cap.spec.claims });
        ctx.phase('rows');
        return cap.spec.run(ctx);
      },
    });
  }

  /** The noise mode of a target: its own, else this host's default (a target made by a path that names none). Never implicit at the create. */
  const noiseModeFor = (mode) => mode ?? defaultNoiseMode(hostOs);
  /** The noise mode a request asks for; absent = this host's default. A mode this host cannot make is refused (400) before anything is written. */
  /**
   * The noise of a creation that names none (owner 2026-12-06: the create dialog has no noise control; Cài đặt › Cấu hình profile is the
   * only place): the SAVED canvas / WebGL image / clientRects, else the host default. A named level when the fields make one, else the
   * three fields. A damaged settings file or a combination this host cannot make falls back to the host default.
   */
  const savedNoise = () => {
    try {
      const o = ads.getNewProfileSettings?.()?.overrides ?? {};
      const fields = noiseFieldsOf({ canvas: o.canvas, webgl_image: o.webgl_image, client_rects: o.client_rects }, hostOs);
      noiseOverrides(fields, hostOs);
      const named = modeOfFields(fields);
      if (named) return hostNoiseModes(hostOs).includes(named) ? named : defaultNoiseMode(hostOs);
      return { canvas: fields.canvas, webgl_image: fields.webgl_image, client_rects: fields.client_rects };
    } catch {
      return defaultNoiseMode(hostOs);
    }
  };
  const askedNoiseMode = (raw) => {
    if (raw === undefined || raw === null) return savedNoise();
    // The three fields as the create box takes them from the saved settings (a combination that is none of the named levels).
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
      let fields;
      try {
        if (!['canvas', 'webgl_image', 'client_rects'].every((k) => raw[k] === '0' || raw[k] === '1')) throw new Error('fields');
        fields = noiseFieldsOf(raw, hostOs);
        noiseOverrides(fields, hostOs);
      } catch {
        throw new HttpError(400, 'Mức nhiễu không hợp lệ');
      }
      const named = modeOfFields(fields);
      if (named) {
        if (!hostNoiseModes(hostOs).includes(named)) throw new HttpError(400, 'Máy này không có mức đó');
        return named;
      }
      return { canvas: fields.canvas, webgl_image: fields.webgl_image, client_rects: fields.client_rects };
    }
    const mode = raw === undefined || raw === null ? defaultNoiseMode(hostOs) : raw;
    if (typeof mode !== 'string' || !NOISE_MODES.includes(mode)) throw new HttpError(400, 'Mức nhiễu không hợp lệ');
    if (!hostNoiseModes(hostOs).includes(mode)) throw new HttpError(400, 'Máy này không có mức đó');
    return mode;
  };

  /** One target per account for createJob; tabs shared by all, then the account's own. */
  function emailTargets(accs, { pick, shared, own, proxyTag, noiseMode }) {
    const tabsOf = (e) => [...new Set([...shared, ...(own.get(e) ?? [])])].slice(0, MAX_TABS);
    return accs.map((a) => ({ key: a.email, label: a.email, email: a.email, name: profileNameFor(a.email), test: isTestEmail(a.email), claim: `email:${a.email}`, proxyId: pick.get(a.email) ?? null, tabs: tabsOf(a.email), proxyTag, noiseMode }));
  }
  const emailTitle = (accs) => `Tạo profile · ${accs.length === 1 ? accs[0].email : count(accs.length, 'email')}`;

  /**
   * The recycle bin as "add emails" needs it (KEPT_BIN_MS): read whole only when an email new to the vault could be
   * linked to a trashed profile of its name. emails: the entries asked for; null = always read (callers that need all of it).
   */
  async function binFor(emails) {
    if (!emails) return recycleBin(ads);
    const newcomers = emails.map((e) => String(e ?? '').trim().toLowerCase()).filter((e) => EMAIL_RE.test(e) && !store.find(e));
    if (!newcomers.length) return []; // one already in the vault is never linked by name
    let kept = null;
    try {
      kept = keptBin();
    } catch {
      kept = null;
    }
    const young = kept?.names instanceof Set && Number.isFinite(kept.at) && Date.now() - kept.at < KEPT_BIN_MS;
    if (young && !newcomers.some((e) => kept.names.has(e))) return [];
    return recycleBin(ads);
  }

  /**
   * Everything adding emails reads. Nothing is written: a read that fails refuses while the vault is untouched.
   * emails: the entries asked for (the bin is then read only when it matters: binFor). pre: reads already started
   * ({proxies} promise), timed: a stopwatch's timer.
   */
  async function readsForAdd({ emails = null, pre = {}, timed = (label, fn) => fn() } = {}) {
    const [boxes, proxies, bin] = await Promise.all([
      timed('hộp thư', () => listMailboxes()).catch(() => null),
      pre.proxies ?? savedProxies(ads),
      timed('thùng rác', () => binFor(emails)),
    ]);
    const meta = Object.fromEntries((boxes ?? []).map((m) => [m.email, { expiresAt: m.expiresAt, tag: m.tag, category: m.category }]));
    return { boxes, meta, proxies, bin, bundles: baselineBundles() };
  }

  /** The write of "add emails": into the vault, each linked by name where it can be. Synchronous, from readsForAdd. */
  function commitEmails(list, { meta, proxies, bin, bundles }) {
    const { added, existing, invalid } = store.add(list, meta);
    const linked = [];
    const firstSaves = [];
    for (const acc of added) {
      const p = monitor.profiles.find((x) => x.name.toLowerCase() === acc.email && !store.byProfile(x.id));
      if (p) {
        store.link(acc.email, p.id, proxyIdOf(proxies, p));
        linked.push(`${acc.email} → #${p.no}`);
        firstSaves.push(p.id);
        continue;
      }
      const x = bin.find((y) => String(y.name ?? '').toLowerCase() === acc.email && !store.byProfile(String(y.profile_id)));
      const b = [...bundles.values()].find((y) => y.source.name.toLowerCase() === acc.email && !store.byProfile(y.source.id));
      const id = x ? String(x.profile_id) : b?.source.id;
      if (id) {
        const host = b?.proxy?.host;
        const pid = host ? proxies.find((q) => proxyKey(q.host, q.port).startsWith(`${host.toLowerCase()}:`))?.id : null;
        store.link(acc.email, id, pid ?? null);
        linked.push(`${acc.email} → ${x ? 'thùng rác' : 'bản lưu'} #${x?.profile_no ?? b.source.no}`);
      }
    }
    monitor.publish();
    for (const id of firstSaves) api.saveFirst({ profileId: id });
    return { added, existing, invalid, linked };
  }

  /** Link a profile just made to its email. Never throws: the profile exists, its row must say what became of it. */
  function linkMade(ctx, key, email, id, proxyId) {
    try {
      store.link(email, id, proxyId);
      return true;
    } catch (err) {
      logDetail(err, `gắn profile ${id}`);
      ctx.log('Chưa gắn được email', { key, level: 'error' });
      return false;
    }
  }

  const scoreText = (score) => (score ? ` · điểm ${score.score}/100` : '');

  /** Saved proxies no new account may take: any account already holds it, or it waits for a change. */
  function takenProxies(flagged) {
    return [...new Set([...flagged, ...store.all().map((a) => a.proxyId).filter(Boolean)].map(String))];
  }

  /**
   * Hold one named proxy (the owner's pick, or an account's own) the way the automatic pick holds its own: the back
   * end's hold, by asking it for a free proxy with every other host:port left out. false: another run or change has it
   * (or AdsPower now reports it in use). held: given back by createOne.
   */
  async function holdNamed(proxies, id, test, held) {
    const same = new Set(sameEndpoint(proxies, [id]));
    let picked;
    try {
      [picked] = await ads.pickFreeProxies(1, { test, exclude: proxies.filter((p) => !same.has(p.id)).map((p) => p.id) });
    } catch (err) {
      if (err.code === 'PROXY_FREE_SHORT') return false;
      throw bookError(err);
    }
    if (!picked) return false;
    held.push(String(picked.proxyId));
    return same.has(String(picked.proxyId));
  }

  /** @returns {Promise<boolean>} false when the profile did not pass the gate (its row says what happened) */
  /** A row starts a named step (info.phase, which the page lights as it starts); a ctx with no `step` just updates the row. */
  // How long each step of a create took, to the server log only (owner 2026-12-07: «thời gian kiểm tra rất lâu
  // nguyên nhân do đâu?»). No email or id in the line: the step names and seconds only.
  const laps = new Map(); // job id + row key -> { phase, at }
  const lapOf = (ctx, key, phase) => {
    const id = `${ctx.job?.id ?? ''} ${key}`;
    const last = laps.get(id);
    if (last?.phase === phase) return;
    if (last) console.log(`[ui] bước tạo ${last.phase}: ${((Date.now() - last.at) / 1000).toFixed(1)}s`);
    if (phase) laps.set(id, { phase, at: Date.now() });
    else laps.delete(id);
  };
  const stepTo = (ctx, key, phase, detail, status = 'working') => {
    lapOf(ctx, key, phase);
    return ctx.step ? ctx.step(key, phase, detail, status) : ctx.update(key, status, detail);
  };

  async function createOne(ctx, claims, t, run) {
    const held = [];
    try {
      return await createOnProxy(ctx, claims, t, run, held);
    } finally {
      lapOf(ctx, t.key, null); // the last step's time
      if (held.length) ads.releaseProxies(held); // a pick that never reached a profile goes back
    }
  }

  /** createOne's work. held: ids taken with ads.pickFreeProxies, given back by createOne. */
  async function createOnProxy(ctx, claims, t, { countries, group, reserved = new Map(), applied, sent, loginAfter }, held) {
    const { key, email, name, test } = t;
    stepTo(ctx, key, 'proxy', 'chọn proxy'); // the reads that follow take seconds: the row is alive from here
    const acc = email ? store.find(email) : null;
    if (acc?.profileId) throw new RowError(`đã gắn profile ${acc.profileId}`);
    // One read of AdsPower's list serves the twin check and the proxy pick below (it was two reads, a second each in
    // the 1 request/s queue: owner 2026-12-07, «cần phải cải thiện tốc độ tạo»).
    const listed = ads.listProfiles();
    listed.catch(() => {}); // read (and refused) by profilesNow below
    const profilesRead = profilesNow(listed);
    profilesRead.catch(() => {});
    // A profile with no name (owner 2026-12-03) has no twin to look for: names are what tell runs apart.
    const named = name ? (await listed).filter((p) => p.name === name) : [];
    // Left by a run that was cut off before its gate finished: do not make a twin next to it.
    const twin = named.find((p) => markedUnchecked(p) || gateProblem(state.gate, p.profile_id));
    if (twin) {
      serverNote(`${name}: profile ${twin.profile_id} còn trong AdsPower: ${gateProblem(state.gate, twin.profile_id, twin)}`);
      ctx.log(`#${twin.profile_no ?? twin.profile_id}: ${email ? 'gắn email, xóa, tạo lại' : 'xóa rồi tạo lại'}`, { key, level: 'warn' });
      throw new RowError('Còn trong AdsPower: đã khóa');
    }
    if (!email && named.length) throw new RowError(`đã có profile tên ${name}`);
    const proxies = await savedProxies(ads);
    const profiles = await profilesRead;
    // A proxy that ran a removed email is not given to a new account until it is changed.
    const history = proxyHistory(proxies, store.removed());
    const flagged = new Set([...history].filter(([, h]) => h.needsChange).map(([pid]) => pid));
    // Only a proxy whose country is measured (and has a language table) is given out: no fallback country.
    const unknown = new Set(proxies.filter((p) => !proxyCountryOf(countries, p.id)).map((p) => p.id));
    // Owner 2026-12-04 («khi chọn proxy tức là proxy đó phải kết nối được», choice A: test before creating): each
    // pick is tried through proxy-reach.js. One the owner or the account named that does not connect stops the row;
    // an automatic pick that does not connect is left out and another is picked, until no free one is left. What did
    // not connect in the last minutes (proxy-health.js) is left out from the start.
    const dead = new Set();
    let down = health.downIds(proxies);
    const downFree = () => down.filter((id) => !usedProxyIds(proxies, profiles).includes(id));
    // Before "Hết proxy trống": the proxies left out only for an OLD failure (proxy-health.js RETEST_AFTER_MS) are tried once more.
    let retested = false;
    const retestOld = async () => {
      if (retested) return false;
      retested = true;
      const old = new Set(health.oldDownIds(proxies));
      let back = false;
      // Bounded: a few at a time, no more than RT.max, and the whole round gives up after RT.ms.
      const todo = proxies.filter((p) => old.has(String(p.id)) && !dead.has(String(p.id)) && downFree().includes(p.id)).slice(0, RT.max);
      const next = todo[Symbol.iterator]();
      const until = Date.now() + RT.ms;
      const worker = async () => {
        for (const p of next) {
          if (Date.now() >= until) return;
          const r = await health.reach(p, { force: true }).catch(() => null);
          if (r?.ok === true) back = true;
        }
      };
      let timer;
      await Promise.race([
        Promise.all(Array.from({ length: Math.min(RT.parallel, todo.length) }, worker)),
        new Promise((resolve) => { timer = setTimeout(resolve, RT.ms); }),
      ]);
      clearTimeout(timer);
      down = health.downIds(proxies);
      if (back) ctx.log('Proxy lỗi cũ: nay dùng được', { key });
      return back;
    };
    const NONE_ALIVE = 'Hết proxy trống kết nối được';
    if (t.lineError) throw new RowError(t.lineError);
    // "Theo tag": an account keeps its own proxy only when that proxy carries the tag too.
    const tagged = !(acc?.proxyId && t.proxyTag && proxyBook) || (await ads.listProxies()).some((v) => String(v.proxyId) === String(acc.proxyId) && v.tags.includes(t.proxyTag));
    let proxy;
    let country;
    let reach;
    for (let tries = 1; ; tries++) {
      let pickedCountry = null;
      let chosen = false;
      proxy = null;
      if (t.proxyId) {
        chosen = true;
        // Picked by the owner for this email: checked again now (the list may have changed since the request).
        proxy = proxies.find((p) => p.id === t.proxyId) ?? null;
        const busy = usedProxyIds(proxies, profiles, acc, { share: email }).includes(t.proxyId);
        let why = pickRefusal({ proxy, test, flagged: flagged.has(t.proxyId), countries, count: busy ? 1 : 0, limit: 1 });
        if (!why && proxyBook && !sharedUse(proxies, profiles, acc, proxy.id) && !(await holdNamed(proxies, proxy.id, test, held))) why = 'đang được dùng';
        if (why) throw new RowError(t.pasted ? `Proxy dán: ${why}` : `Proxy ${proxyWord(proxies, t.proxyId)}: ${why}`);
      } else if (acc?.proxyId && tagged && ownProxyFree(proxies, profiles, acc, acc.proxyId)) {
        chosen = true;
        proxy = proxies.find((p) => p.id === acc.proxyId);
        // Its country first: the hold takes only a proxy whose country is known.
        if (proxyBook && proxyCountryOf(countries, proxy.id) && !sharedUse(proxies, profiles, acc, proxy.id) && !(await holdNamed(proxies, proxy.id, Boolean(proxy.test), held))) {
          throw new RowError(`Proxy ${proxyWord(proxies, proxy.id)}: đang được dùng`);
        }
      } else if (proxyBook) {
        // Owner 2026-12-03: only a proxy no profile uses, held for this row by the back end until the profile has it.
        const exclude = sameEndpoint(proxies, [...takenProxies(flagged), ...usedProxyIds(proxies, profiles, acc), ...[...reserved].filter(([, n]) => n > 0).map(([id]) => id), ...down, ...dead]);
        let picked;
        try {
          [picked] = await ads.pickFreeProxies(1, { tag: t.proxyTag || undefined, test, exclude });
        } catch (err) {
          if (err.code !== 'PROXY_FREE_SHORT') throw bookError(err);
          if (await retestOld()) continue;
          if (dead.size || downFree().length) throw new RowError(NONE_ALIVE);
          // The row says one thing; why the others do not count goes to the job log, a line each.
          for (const text of [unsupportedText(err.noLanguage), otherTypeText(err.otherType), 'Thêm proxy rồi tạo lại']) if (text) ctx.log(text, { key, level: 'warn' });
          throw new RowError(shortText(err.short ?? 1, t.proxyTag));
        }
        held.push(String(picked.proxyId));
        // The list read above has it unless it was saved since: read again only then.
        proxy = proxies.find((p) => p.id === String(picked.proxyId)) ?? (await savedProxies(ads)).find((p) => p.id === String(picked.proxyId));
        pickedCountry = picked.country;
        if (!proxy) throw new RowError('Proxy vừa chọn không còn');
      } else {
        const picked = sameEndpoint(proxies, [...reserved].filter(([, k]) => k > 0).map(([id]) => id));
        proxy = pickProxy(proxies, new Map(), 1, { test, skip: new Set([...flagged, ...unknown, ...otherTypes(proxies), ...usedProxyIds(proxies, profiles, acc), ...picked, ...sameEndpoint(proxies, [...down, ...dead])]) });
      }
      if (!proxy) {
        const ids = (set) => proxies.filter((p) => p.test === test && set.has(p.id));
        const [waiting, unmeasured] = [ids(flagged), ids(unknown)];
        if (await retestOld()) continue;
        if (dead.size || downFree().length) throw new RowError(NONE_ALIVE);
        for (const text of [waiting.length && `Chờ đổi: ${waiting.length} proxy`, unmeasured.length && `Chưa rõ nước: ${unmeasured.length} proxy`, 'Thêm proxy trong AdsPower', waiting.length && 'Đổi xong bấm "Đã đổi proxy"']) if (text) ctx.log(text, { key, level: 'warn' });
        throw new RowError(test ? 'Thiếu 1 proxy thử trống' : shortText(1));
      }
      country = pickedCountry ?? proxyCountryOf(countries, proxy.id);
      if (!country) throw new RowError(`Proxy ${proxyWord(proxies, proxy.id)}: ${countryReason(countries, proxy.id)}`);
      ctx.info?.(key, { name, proxy: { id: String(proxy.id), country, testing: true } });
      stepTo(ctx, key, 'proxy', 'thử kết nối proxy');
      reach = await health.reach(proxy, { okWithinMs: REUSE_OK_MS }); // the test of a paste just before counts
      if (reach.ok !== false) break;
      ctx.log(`Proxy ${proxyWord(proxies, proxy.id)} không kết nối · ${reach.why}`, { key, level: 'warn' });
      if (chosen) throw new RowError(`Proxy ${proxyWord(proxies, proxy.id)} không kết nối`); // why: in the line logged above
      dead.add(String(proxy.id));
      if (tries > proxies.length) throw new RowError(NONE_ALIVE); // never more tries than saved proxies
    }
    if (proxyBook && sharedUse(proxies, profiles, acc, proxy.id)) {
      // Shared with emails of the same root domain (owner 2026-12-08): said in the job, and loudly from IP_CROWD on one IP.
      // On this proxy, or on any proxy that showed the same exit IP (as the page counts it).
      const at = proxyKey(proxy.host, proxy.port);
      const ips = new Set(profiles.filter((p) => proxyKey(p.proxy?.host, p.proxy?.port) === at && p.ip).map((p) => p.ip));
      const n = profiles.filter((p) => p.id !== acc?.profileId && !isProbeName(p.name) && (proxyKey(p.proxy?.host, p.proxy?.port) === at || ips.has(p.ip))).length + 1;
      ctx.log(`Chung proxy cùng domain: ${n} profile`, { key, level: n >= IP_CROWD ? 'warn' : 'info' });
      if (n >= IP_CROWD) ctx.log(`${n} profile chung một IP`, { key, level: 'warn' });
    }
    ctx.info?.(key, { name, proxy: { id: String(proxy.id), country, ...(reach.ok ? { ms: reach.ms } : { untested: reach.why }) } });
    stepTo(ctx, key, 'create', `tạo profile, nước ${country}`);
    const keep = (id, no) => recent.set(id, { id, no: String(no ?? ''), name, proxy: { host: proxy.host, port: proxy.port }, at: Date.now() });
    let created;
    try {
      const groupIdNow = await groupId_(group); // a new group is made here: a profile is really about to exist
      sent?.add(key);
      created = await ads.createProfile({ ...(name ? { name } : {}), group_id: groupIdNow, proxyid: proxy.id, remark: REMARK_UNCHECKED, fingerprint_config: noiseFingerprint(noiseModeFor(t.noiseMode), hostOs) }, { country, fresh: true }).catch((err) => {
        // Marked here only: a full plan refusing the create itself is the one failure after which no profile exists.
        // The same words from any later write may not offer another try, or a second profile is made.
        if (!err.profile && quotaRefusal(err.message, { file: limitFile })) err.planFull = true;
        throw err;
      });
    } catch (err) {
      // The profile exists but storing its settings failed: link it, so it is not lost and a second
      // click does not make a second profile for the same email.
      if (err.profile?.profile_id) {
        const id = err.profile.profile_id;
        keep(id, err.profile.profile_no);
        ctx.info?.(key, { no: String(err.profile.profile_no ?? '') });
        // The lock first: whatever else fails, this profile is known as not to be used.
        rememberGate(id, { status: 'fail', email, passed: 0, total: 0, fails: ['chưa lưu đủ cài đặt'], reported: [], identity: null });
        const bound = email ? linkMade(ctx, key, email, id, proxy.id) : false;
        logDetail(err, `profile ${id} tạo dở`);
        quotaRefusal(err.message, { file: limitFile }); // a stated plan limit is still remembered
        if (email) ctx.log(bound ? 'Đã gắn email' : 'Chưa gắn được email', { key, level: 'warn' });
        ctx.log(`Xóa profile #${err.profile.profile_no ?? id} rồi tạo lại`, { key, level: 'warn' });
        throw Object.assign(new RowError('Chưa lưu đủ cài đặt'), { halfMade: true });
      }
      if (err instanceof KernelVersionError) {
        logDetail(err, 'bản nhân Chrome');
        throw new RowError(err.code === 'NOT_DOWNLOADED' ? `Chưa tải Chrome ${err.version}` : 'Bản Chrome không dùng được');
      }
      throw err;
    }
    // The gate, before the profile is offered for use: same measurement and rules as ads:batch. The
    // profile is still empty here, so one that fails may be deleted directly (rule 1).
    const id = created.profile_id;
    claim(ctx, claims, id);
    keep(id, created.profile_no);
    applied?.set(key, created.applied ?? null);
    ctx.info?.(key, { no: String(created.profile_no ?? '') });
    rememberGate(id, { status: 'pending', email, passed: 0, total: 0, fails: [], reported: [], identity: null });
    stepTo(ctx, key, 'gate', `#${created.profile_no}: đang kiểm tra`, 'checking');
    let result;
    try {
      result = await runGate(ads, created, { seen: seenIdentities(state.gate, (pid) => !monitor.profile || Boolean(monitor.profile(pid)) || recent.has(pid) || store.byProfile?.(pid)) });
    } catch (err) {
      // The check itself broke: nothing says the profile was checked, and nothing allows deleting it here. Kept, locked.
      logDetail(err, `kiểm profile ${id}`);
      const fails = ['chưa kiểm được'];
      rememberGate(id, { status: 'fail', email, passed: 0, total: 0, fails, reported: [], identity: null });
      const bound = email ? linkMade(ctx, key, email, id, proxy.id) : false;
      await ads.updateProfile(id, { remark: remarkFailed(fails) })
        .catch((e) => ctx.log(logged(e, `ghi chú ${id}`, 'Chưa ghi được ghi chú'), { key, level: 'warn' }));
      ctx.log('Không chạy được kiểm tra', { key, level: 'error' });
      ctx.info?.(key, { why: 'Chưa kiểm được, đã khóa', retry: false });
      ctx.update(key, 'gate-failed', `#${created.profile_no}: chưa kiểm được, đã khóa`);
      return false;
    }
    const { score, scoreError, ...gate } = result;
    if (scoreError) {
      serverNote(`chấm điểm ${id}: ${scoreError}`);
      ctx.log('Không chấm được điểm', { key, level: 'warn' });
    }
    const scored = (verdict, deleted = false) => {
      // A score is a note about the profile: failing to keep it must not leave the profile half set up.
      try {
        if (recordScore(state, { profileId: id, no: created.profile_no, name, source: 'new', verdict, deleted }, score)) persist();
      } catch (err) {
        ctx.log(logged(err, `ghi điểm ${id}`, 'Không ghi được điểm'), { key, level: 'warn' });
      }
    };
    if (gate.reported.length) {
      serverNote(`kiểm ${id}, chỉ báo: ${gate.reported.join('; ')}`);
      ctx.log(`Có ${gate.reported.length} mục chỉ báo`, { key });
    }
    if (!gate.ok) {
      serverNote(`kiểm ${id}, không đạt: ${gate.fails.join('; ')}`);
      const passed = gate.total ? ` ${gate.passed}/${gate.total}` : '';
      ctx.log(`Không đạt kiểm tra${passed}`, { key, level: 'error' });
      const kept = await deleteFailed(ads, id);
      if (kept !== null) serverNote(`chưa xóa được ${id}: ${kept}`);
      scored('fail', kept === null);
      if (kept === null) applied?.delete(key); // gone: nothing of it is listed under Thông số
      ctx.info?.(key, { score: score?.score ?? null, ...(kept === null ? { no: '', why: 'Đã xóa, thử lại', retry: true } : { why: 'Không đạt, đã khóa', retry: false }) });
      if (kept === null) {
        recent.delete(id);
        delete state.gate[id];
        (persist.flush ?? persist)();
        if (score) ctx.log(`Điểm ${score.score}/100`, { key });
        ctx.log('Bấm "Tạo profile" lại', { key });
        ctx.update(key, 'gate-failed', `Không đạt${passed}: đã xóa profile`);
      } else {
        rememberGate(id, { status: 'fail', email, ...gate });
        if (email) linkMade(ctx, key, email, id, proxy.id);
        await ads.updateProfile(id, { remark: remarkFailed(gate.fails) })
          .catch((err) => ctx.log(logged(err, `ghi chú ${id}`, 'Chưa ghi được ghi chú'), { key, level: 'warn' }));
        if (score) ctx.log(`Điểm ${score.score}/100`, { key });
        ctx.log(`#${created.profile_no}: bấm "Xóa profile"`, { key });
        ctx.update(key, 'gate-failed', `Không đạt${passed}, bị khóa`);
      }
      return false;
    }
    rememberGate(id, { status: 'pass', email, ...gate });
    scored('pass');
    const bound = email ? linkMade(ctx, key, email, id, proxy.id) : false;
    // Only now: any write ends "freshly created and empty", and a failed profile must stay deletable.
    // Start pages too (owner 2026-12-03): written only after the gate, like any data. None = AdsPower's start page.
    let tabs = t.tabs ?? [];
    // Every profile made with an email, whichever way (owner 2026-12-07): one more start page, the page that reads that
    // email. The link opens the mail to anyone holding it: it goes into the AdsPower tabs only, never the log or the job.
    if (email) {
      try {
        const link = await readLinkOf(email);
        if (link) tabs = [...tabs.filter((u) => u !== link).slice(0, MAX_TABS - 1), link];
        else ctx.log('Email không có trang đọc thư', { key, level: 'warn' });
      } catch (err) {
        logDetail(err, `trang đọc thư ${id}`);
        ctx.log('Chưa lấy được trang đọc thư', { key, level: 'warn' });
      }
    }
    // A new profile is light (owner 2026-12-04); written first, while the profile still counts as new.
    let notLight = false;
    stepTo(ctx, key, 'after', 'giao diện, ghi chú');
    try {
      await ads.setNewProfileAppearance(id);
    } catch (err) {
      notLight = true;
      logDetail(err, `giao diện sáng ${id}`);
      ctx.log('Chưa đặt giao diện sáng. Đặt trong Chrome', { key, level: 'warn' });
    }
    let unwritten = false;
    await ads.updateProfile(id, { remark: bound ? REMARK_EMAIL : REMARK_NO_EMAIL, ...(tabs.length ? { tabs } : {}) })
      .catch((err) => {
        unwritten = true;
        logDetail(err, `ghi chú và trang mở ${id}`);
        ctx.log(`Chưa ghi ghi chú${tabs.length ? ', trang mở' : ''}. Sửa trong AdsPower`, { key, level: 'warn' });
      });
    if (bound) stepTo(ctx, key, 'save', 'lưu dữ liệu');
    const saved = bound ? await firstSave(ctx, key, id, result.measurement ?? null)
      : email ? { ok: false, text: `CHƯA gắn được ${email}` } : { ok: true, text: 'chưa gắn email' };
    ctx.info?.(key, { score: score?.score ?? null, why: email && !bound ? 'Chưa gắn được email' : !saved.ok || unwritten || notLight ? 'Chưa lưu đủ' : '', retry: false });
    // The row says one sentence (what is missing, else that it passed); the facts go to the job log, a line each.
    for (const text of [`Chrome ${created.chrome_version}`, `Kiểm tra đạt ${gate.passed}/${gate.total}`, score && `Điểm ${score.score}/100`, `Proxy ${proxyWord(proxies, proxy.id)} ${country}`, tabs.length && !unwritten && `${tabs.length} trang mở`, saved.ok && saved.text]) if (text) ctx.log(text, { key });
    const unsaved = unwritten ? `CHƯA ghi ghi chú${tabs.length ? ', trang mở' : ''}` : saved.ok ? '' : saved.text;
    const missing = [unsaved, notLight ? 'CHƯA đặt giao diện sáng' : ''].filter(Boolean).join(' · ');
    ctx.update(key, missing ? 'warn' : 'done', missing || `Đã tạo · kiểm tra đạt ${gate.passed}/${gate.total}`);
    // Owner 2026-12-07: a profile made with an email whose start pages open Claude logs in right after the create
    // (type the email, read the link from the mail, open it in the profile), as before. Once the link is open the run
    // stops and leaves the profile open: «khi dán link xong k cần thao tác gì cả, tất cả các việc sau tôi sẽ làm».
    if (bound && !unwritten && opensClaude(tabs)) { // tabs as written: a full list may have lost its last page
      loginAfter?.push({ id, email });
      ctx.log('Tiếp theo: đăng nhập Claude', { key });
    }
    return true;
  }

  /** Linking was all there was to do: that is a result, shown like one (and its end refreshes the page). */
  function skipJob(skipped, linked) {
    return makeJob({
      kind: 'create',
      title: `Tự gắn ${linked.length} email`,
      items: skipped.map((s) => ({ key: s.key, label: s.label })),
      claims: [],
      run: async (ctx) => {
        for (const s of skipped) ctx.update(s.key, 'skipped', s.detail);
        for (const l of linked) ctx.log(`Đã gắn ${l}`);
        await monitor.tick({ full: true });
      },
    });
  }

  /**
   * "Theo tag" and "Dán danh sách": one choice for the whole create, refused as a whole before anything is written.
   * rows: one per profile to be made, in order: {test, email?, picked?}. -> the checked list, or null.
   */
  async function checkWay(rows, { proxyTag, proxyLines }) {
    if (!proxyTag && !proxyLines) return null;
    const list = proxyLines ? readList(proxyLines) : null;
    if (!rows.length) return list;
    let views;
    try {
      views = await ads.listProxies();
    } catch (err) {
      throw bookError(err);
    }
    if (proxyTag && !views.some((v) => v.tags.includes(proxyTag))) throw new HttpError(400, 'Không có tag này');
    const back = heldBack(views, store, health);
    // A pasted proxy that only emails of the row's root domain use may be shared (owner 2026-12-08).
    const [proxies, profiles] = rows.some((r) => mailRoot(r.email)) ? await Promise.all([savedProxies(ads), profilesNow()]) : [null, null];
    const mayShare = (saved, row) => Boolean(proxies) && Boolean(mailRoot(row.email))
      && !usedProxyIds(proxies, profiles, store.find(row.email), { share: row.email }).includes(String(saved.proxyId));
    const picked = new Set(rows.map((r) => r.picked).filter(Boolean));
    const used = new Set();
    const auto = [];
    let at = 0;
    for (const row of rows) {
      if (row.picked) continue;
      if (list && at < list.length) {
        const saved = checkLine(list[at], row, views, back, mayShare);
        if (saved && picked.has(String(saved.proxyId))) throw new HttpError(409, `Dòng ${list[at].line}: trùng proxy chọn tay`);
        if (saved) used.add(String(saved.proxyId));
        at++;
        continue;
      }
      const own = row.email ? store.find(row.email)?.proxyId : null;
      // Its own proxy is kept while unused, or used only by its root-domain mates (createOnProxy: ownProxyFree).
      const mine = (v) => v.usedBy === 0 || (proxies && ownProxyFree(proxies, profiles, store.find(row.email), String(own)));
      const kept = own && views.find((v) => String(v.proxyId) === String(own) && mine(v) && !otherType(v.type) && languagesForCountry(v.country) && (!proxyTag || v.tags.includes(proxyTag)));
      if (!kept) auto.push(row);
    }
    for (const test of [false, true]) {
      const need = auto.filter((r) => Boolean(r.test) === test).length;
      if (!need) continue;
      const free = distinct(views.filter((v) => freeView(v, { test, tag: proxyTag }, back) && !picked.has(String(v.proxyId)) && !used.has(String(v.proxyId)))).length;
      if (free < need) throw new HttpError(400, refusedShort(need - free, proxyTag));
    }
    return list;
  }
  /** The lines go to the rows with no proxy picked by hand, in order. */
  function dealLines(targets, list) {
    let at = 0;
    for (const t of targets) if (list && !t.proxyId && at < list.length) t.line = at++;
  }
  function askedLines(raw, tag) {
    if (raw === undefined || raw === null || raw === '') return '';
    if (typeof raw !== 'string') throw new HttpError(400, 'Danh sách proxy không hợp lệ');
    if (!proxyBook) throw new HttpError(503, OFF_TEXT);
    if (tag) throw new HttpError(400, 'Chỉ chọn một cách gán');
    readList(raw); // what the text alone can refuse, before any read
    return raw;
  }
  /** The pasted list saved into the book at the start of the create job; each row takes the proxy its line became. */
  async function useList(ctx, targets, list) {
    for (const t of targets) if (t.line !== undefined) ctx.update(t.key, 'working', 'lưu proxy, đo nước');
    let saved;
    try {
      saved = await saveList(ads, list, { ctx, measure: probeIds });
      const kept = [...saved.values()].filter((x) => x.proxyId).length;
      if (kept) ctx.log(`Đã lưu ${kept} proxy vào sổ`); // they stay there even when a row fails
    } catch (err) {
      logDetail(err, 'lưu danh sách proxy');
      saved = new Map();
    }
    const dealt = targets.filter((t) => t.line !== undefined).length;
    for (const t of targets) {
      if (t.line === undefined) continue;
      const got = saved.get(t.line);
      if (got?.proxyId) Object.assign(t, { proxyId: got.proxyId, pasted: true });
      else t.lineError = got?.error ?? 'Chưa lưu được proxy';
      delete t.line;
      if (t.lineError) ctx.log(t.lineError, { key: t.key, level: 'warn' });
    }
    if (list.length > dealt) ctx.log(`Dư ${list.length - dealt} dòng: đã lưu`);
  }

  /** id -> the words a person knows a saved proxy by: its name, else its host. Never "#N". */
  async function proxyNames() {
    return namesFrom(await savedProxies(ads).catch(() => []));
  }
  /** The same words from a list the caller holds: { id, remark, host } each. */
  function namesFrom(list) {
    return (id) => {
      const p = list.find((x) => x.id === String(id));
      const name = p?.remark?.trim();
      return (name && !/^#?\d+$/.test(name) ? safeText(name) : String(p?.host ?? '').split('@').pop()) || 'Proxy';
    };
  }
  let probing = 0; // proxies being probed right now, by any job (a create measures its pasted list too)
  let probesClosed = false; // the server is stopping: no further probe starts
  /**
   * One PROBE profile per proxy (rule 1, second exception), inside the job of ctx. -> {failed, leftOver}.
   * A row carries its country once its probe is deleted: the page does not wait for the tidying that follows.
   */
  async function probeIds(ctx, ids, { names } = {}) {
    const named = names ?? await proxyNames();
    let stopped = null;
    let failed = 0;
    for (const id of ids) {
      const key = `proxy:${id}`;
      if (probesClosed) stopped ??= 'STOPPING';
      if (stopped) {
        ctx.update(key, 'skipped', STOP_TEXT[stopped] ?? 'Đã dừng');
        continue;
      }
      ctx.checkCancel();
      ctx.update(key, 'working');
      let res;
      let kept = [];
      try {
        probing++;
        const out = await ads.probeUnmeasuredProxies({
          proxyIds: [id],
          onCountry: ({ country, profileId }) => {
            monitor.forget?.(profileId); // deleted: it takes no slot of the plan any more
            api.onCountry?.(); // the kept copies of the proxy list are old from now on
            ctx.update(key, 'working', country);
          },
        });
        res = out.results[0] ?? { status: 'skipped' };
        kept = out.kept ?? [];
        stopped = out.stopped ?? null; // PROBE_NO_SLOT (a full plan stays full) or PROBE_KEPT (a probe left behind)
      } catch (err) {
        // The function itself failed (AdsPower down, wrong account): nothing says the next proxy would do better.
        logDetail(err, `proxy #${id}`);
        res = { status: 'failed', code: err.code ?? 'ERROR', message: err.message, profileId: err.profileId, probeDeleted: err.probeDeleted };
        stopped = err.code ?? 'ERROR';
      } finally {
        probing--;
      }
      // A probe left behind (refused direct delete, opened from outside: PROBE_OPENED_ELSEWHERE) is the owner's to retire.
      const leftIds = [...new Set([...kept.map((k) => k.profileId), ...(res.profileId && res.probeDeleted === false ? [res.profileId] : [])].filter(Boolean))];
      for (const x of leftIds) proxyLog(`profile tạm còn lại: id ${x}, ${kept.find((k) => k.profileId === x)?.code ?? res.code ?? ''}, proxy #${id} (cần retire)`);
      if (leftIds.length) {
        failed++;
        ctx.update(key, 'error', `${res.country ? `${res.country} · ` : ''}${CHECK_PROFILES}`);
        ctx.log(CHECK_PROFILES, { key, level: 'warn' });
      } else if (res.status === 'measured' || res.status === 'known') ctx.update(key, 'done', res.country);
      else if (res.status === 'skipped') ctx.update(key, 'skipped', countryText(res.code));
      else {
        failed++;
        ctx.update(key, 'error', countryText(res.code));
      }
      if (!res.country && (res.code || res.message)) proxyLog(`proxy #${id}: ${res.status} ${res.code ?? ''} ${res.message ?? ''}`);
      ctx.log(`${named(id)}: ${res.country ?? 'chưa rõ nước'}`, { key, level: res.status === 'failed' ? 'error' : 'info' });
    }
    let orphans = [];
    try {
      orphans = await ads.listProbeOrphans();
    } catch (err) {
      logDetail(err, 'profile tạm');
      ctx.log('Xem danh sách profile AdsPower', { level: 'warn' });
    }
    if (orphans.length) {
      for (const o of orphans) proxyLog(`profile tạm còn trong AdsPower: ${o.name} id ${o.profileId} (cần retire)`);
      ctx.log('Xem danh sách profile AdsPower', { level: 'warn' });
    }
    if (stopped) proxyLog(`dừng: ${stopped}`);
    return { failed, leftOver: orphans.length };
  }

  /** Refuses when `total` new real accounts could not all get a proxy, by the rules createOne applies. */
  // pre: reads already started by the caller (promises); what is missing is read here, all at once. The book
  // (proxyBook) needs no country map: its list carries each proxy's country.
  // picked: proxy ids picked by hand for some of these rows; those rows need no unused proxy (a pick may be shared by
  // emails of one root domain), and the picked proxies are not counted as free for the others.
  async function requireProxyRoom(total, proxyTag, pre = {}, picked = []) {
    const mine = new Set(picked.map(String));
    total -= picked.length;
    if (total <= 0) return;
    const [proxies, profiles, views, countries] = await Promise.all([
      pre.proxies ?? savedProxies(ads),
      pre.profiles ?? profilesNow(),
      proxyBook ? pre.views ?? ads.listProxies() : null,
      proxyBook ? null : pre.countries ?? proxyCountryMap(),
    ]);
    const flagged = new Set([...proxyHistory(proxies, store.removed())].filter(([, h]) => h.needsChange).map(([pid]) => pid));
    const used = usedProxyIds(proxies, profiles);
    if (proxyBook) {
      const skip = new Set([...takenProxies(flagged), ...used, ...health.recentDownIds(proxies), ...mine]);
      const unused = views.filter((p) => !p.test && p.usedBy === 0 && !skip.has(String(p.proxyId))
        && (!proxyTag || p.tags.includes(proxyTag)));
      const usable = unused.filter((p) => !otherType(p.type));
      const free = usable.filter((p) => languagesForCountry(p.country)).length;
      const noLanguage = usable.filter((p) => p.country && !languagesForCountry(p.country)).length;
      if (free < total) throw new HttpError(400, refusedShort(total - free, proxyTag, noLanguage, unused.length - usable.length));
      return;
    }
    const skip = new Set([...flagged, ...otherTypes(proxies), ...used, ...sameEndpoint(proxies, [...mine])]);
    const free = new Set(proxies.filter((p) => !p.test && !skip.has(p.id) && proxyCountryOf(countries, p.id)).map((p) => proxyKey(p.host, p.port))).size;
    if (free < total) throw new HttpError(400, refusedShort(total - free));
  }

  /**
   * "Tạo email mới": new mailboxes from the email system, one per profile. A mailbox is made outside and cannot be
   * taken back, so every check and every read that can refuse comes first: making them is the last step before the
   * vault is written and the job exists, and nothing after it refuses.
   */
  async function createWithNewMail({ total, newEmail, groupId, groupName, shared, own, proxyTag, proxyLines, slots: rawSlots, noiseMode }) {
    if (!Number.isInteger(total) || total < 1 || total > MAX_CREATE) throw new HttpError(400, `Số lượng từ 1 đến ${MAX_CREATE}`);
    // Order: what was typed, then room, proxies and domain; mailboxes are made only when nothing can refuse any more.
    const asked = cleanNewMail(newEmail, total);
    const mailAt = (i) => (asked.names[i] && asked.domain ? `${asked.names[i]}@${asked.domain}` : ''); // its root is all that is read
    const slots = cleanSlots(rawSlots, total);
    requireSlots(total);
    // Owner 2026-12-07: a mailbox about to be made has no profile, bundle or bin entry to link to, so the recycle bin and
    // the saved bundles are not read (readsForAdd). What can refuse is read once each, all at the same time; the
    // refusal shown is the first in the order below, as when they ran one after another. Times go to the server log.
    const took = [];
    const started = Date.now();
    const timed = async (label, fn) => {
      const at = Date.now();
      try {
        return await fn();
      } finally {
        took.push(`${label} ${((Date.now() - at) / 1000).toFixed(1)}s`);
      }
    };
    const room = !proxyLines && !proxyTag; // a tag or a pasted list is checked by checkWay
    const named = slots.some(Boolean);
    const pre = {
      proxies: timed('proxy đã lưu', () => savedProxies(ads)),
      profiles: room || named ? timed('danh sách profile', () => profilesNow()) : null,
      views: room && proxyBook ? timed('sổ proxy', () => ads.listProxies()) : null,
      countries: (room && !proxyBook) || named ? timed('nước proxy', () => proxyCountryMap()) : null,
    };
    const pending = [
      // Proxy room (grader 2026-12-03): no mailbox is made for a profile that could get no proxy.
      room ? requireProxyRoom(total, proxyTag, pre, slots.filter(Boolean)) : null,
      checkSlots(slots, (i) => isTestEmail(asked.names[i] ?? ''), pre, mailAt),
      timed('cách gán proxy', () => checkWay(Array.from({ length: total }, (_, i) => ({ email: mailAt(i), test: isTestEmail(asked.names[i] ?? ''), picked: slots[i] })), { proxyTag, proxyLines })),
      timed('tên miền', () => mailTarget(asked)),
      timed('nhân Chrome', () => requireKernels()), // refused now, not in the job after the mailboxes exist
      timed('hộp thư', () => listMailboxes().catch(() => null)),
      ...Object.values(pre),
    ];
    const settled = await Promise.allSettled(pending);
    serverNote(`chuẩn bị email mới: ${((Date.now() - started) / 1000).toFixed(1)}s (${took.join(', ')})`);
    const failed = settled.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
    const [, , { value: list }, { value: target }, , { value: boxes }] = settled;
    // The email must not exist in the email system yet (owner 2026-12-07): a name typed with one domain is checked here.
    const have = new Set((boxes ?? []).map((m) => String(m.email).toLowerCase()));
    const dup = target.domain && !target.subs ? asked.names.filter(Boolean).map((n) => `${n}@${target.domain}`).find((e) => have.has(e)) : null;
    if (dup) throw new HttpError(409, `Email đã có: ${dup}`);
    const meta = Object.fromEntries((boxes ?? []).map((m) => [m.email, { expiresAt: m.expiresAt, tag: m.tag, category: m.category }]));
    const reads = { boxes, meta, proxies: await pre.proxies, bin: [], bundles: new Map() };
    const group = groupWanted(groupId, groupName);
    requireSlots(total);
    const { tag } = asked;
    earlyPhase('mail'); // the mailbox is made only here, after every check above (owner 2026-12-06: only on the click)
    const made = await makeMailboxes(total, { tag, ...target, ...(asked.names.some(Boolean) ? { localParts: asked.names } : {}) });
    if (!made.emails.length) throw new HttpError(502, 'Không tạo được hộp thư nào');
    const notes = [];
    if (made.emails.length < total) notes.push(`Chỉ tạo được ${made.emails.length}/${total} hộp thư`);
    if (tag && made.tagIgnored) notes.push(`Email mới không nhận tag "${tag}"`);
    const added = commitEmails(made.emails, { ...reads, meta: { ...reads.meta, ...(made.meta ?? {}) } });
    const accs = [...new Set(made.emails)].map((e) => store.find(e)).filter(Boolean);
    const todo = accs.filter((a) => !a.profileId);
    const skipped = accs.filter((a) => a.profileId).map((a) => ({ key: a.email, label: a.email, detail: EMAIL_KIND_TEXT.has }));
    if (!todo.length) return skipJob(skipped, added.linked);
    const pick = new Map(made.emails.map((e, i) => [e, slots[made.made?.[i] ?? i]]).filter(([, id]) => id));
    return createJob(emailTargets(todo, { pick, shared, own, proxyTag, noiseMode }), { group, skipped, notes, list, title: emailTitle(todo) });
  }

  function rememberLogin(id, site, r) {
    state.login[id] ??= {};
    state.login[id][site] = { status: r.status, at: Date.now(), href: r.href ?? '', detail: r.detail ?? '' };
    persist();
  }

  const api = {
    /** The create dialog's rules for a group, for a profile moved on the list (profile-edit.js). */
    groups: { wanted: groupWanted, id: groupId_ },
    open({ profileIds, show = true }) {
      const profiles = pickProfiles(profileIds);
      refuseGated(profiles);
      return jobs.create({
        kind: 'open',
        lane: 'quick',
        title: `Mở ${who(profiles)}${show ? '' : ' chạy ngầm'}`,
        items: items(profiles),
        claims: profiles.map((p) => p.id),
        run: (ctx) =>
          each(ctx, profiles.map((p) => p.id), async (id) => {
            refuseGated([profiles.find((x) => x.id === id)]); // again: the job may have waited
            if ((await ads.getActive(id)).active) {
              monitor.markOpen(id, true);
              return ctx.update(id, 'skipped', 'Đã mở sẵn');
            }
            ctx.update(id, 'opening');
            // proxy_detection '1': first tab stays AdsPower's start page (shows the proxy in use).
            await ads.openProfile(id, { proxy_detection: '1', headless: show ? '0' : '1' });
            monitor.markOpen(id, true);
            ctx.update(id, 'done', show ? 'Đã mở (hiện cửa sổ)' : 'Đã mở (ẩn)');
          }),
      });
    },

    close({ profileIds }) {
      const profiles = pickProfiles(profileIds);
      return jobs.create({
        kind: 'close',
        lane: 'quick',
        title: `Đóng ${who(profiles)}`,
        items: items(profiles),
        claims: profiles.map((p) => p.id),
        run: (ctx) =>
          each(ctx, profiles.map((p) => p.id), async (id) => {
            ctx.update(id, 'closing');
            const r = await ads.closeAndConfirm(id);
            monitor.markOpen(id, false);
            ctx.update(id, 'done', r.alreadyClosed ? 'Đã đóng từ trước' : `Đã đóng (${(r.waitedMs / 1000).toFixed(1)} s)`);
          }),
        // markOpen(false) above hides this close from the monitor's poll. Where the first save waits for the close
        // (needsMeasured), ask for it here.
        after: needsMeasured ? () => api.retention?.sync(profiles.map((p) => p.id)) : undefined,
      });
    },

    /** Check login on a site; with login=true, log logged-out profiles back in. */
    check({ profileIds, site = 'claude.ai', login = false, emails = {}, show = false, handOver = false }) {
      const profiles = pickProfiles(profileIds);
      refuseGated(profiles);
      // Login may stop on an hCaptcha that only a person can solve, in the visible window
      // (login session, 2026-11-15): never log in hidden.
      if (login) show = true;
      site = String(site).trim().toLowerCase();
      if (!SITE_RE.test(site)) throw new HttpError(400, `Trang không hợp lệ: ${site}`);
      const emailOf = {};
      for (const p of profiles) {
        const e = String(emails?.[p.id] ?? monitor.emailFor(p) ?? '').trim();
        if (e && !EMAIL_RE.test(e)) throw new HttpError(400, `Email không hợp lệ cho ${label(p)}`); // never echoed: it may carry a password
        emailOf[p.id] = e;
        if (login && e && e !== monitor.emailFor(p)) state.emails[p.id] = e;
      }
      if (login) persist();
      const what = login ? 'Đăng nhập lại' : 'Kiểm tra đăng nhập';
      return jobs.create({
        kind: login ? 'login' : 'verify',
        title: `${what} ${who(profiles)} · ${site}`,
        items: items(profiles),
        claims: profiles.map((p) => p.id),
        run: async (ctx) => {
          const tally = {};
          await each(ctx, profiles.map((p) => p.id), async (id) => {
            const p = profiles.find((x) => x.id === id);
            refuseGated([p]);
            const r = await checkProfile({ ads, monitor }, ctx, p, { site, login, email: emailOf[id], show, handOver: login && handOver });
            ctx.update(id, r.status, r.detail);
            ctx.log(`Kết quả: ${r.detail}`, { key: id, level: ['ok', 'logged-in', 'done'].includes(r.status) ? 'info' : 'warn' });
            tally[r.status] = (tally[r.status] ?? 0) + 1;
            if (r.status !== 'skipped') rememberLogin(id, site, r);
          });
          monitor.publish();
          return { site, tally };
        },
        // A login changes the cookies: refresh the saved ones once the profiles are released.
        after: () => api.retention?.sync(profiles.map((p) => p.id)),
      });
    },

    export({ profileIds, measure: asked = false }) {
      const profiles = pickProfiles(profileIds);
      const measure = needsMeasured || Boolean(asked);
      refuseGated(profiles);
      return jobs.create({
        kind: 'export',
        title: `Xuất dữ liệu ${who(profiles)}`,
        items: items(profiles),
        claims: profiles.map((p) => p.id),
        run: (ctx) =>
          each(ctx, profiles.map((p) => p.id), async (id) => {
            refuseGated([profiles.find((x) => x.id === id)]);
            if (measure && (await ads.getActive(id)).active) throw new RowError('Profile đang mở. Đóng rồi "Xuất"');
            ctx.update(id, 'working', measure ? 'đo fingerprint' : 'đọc cookie và proxy');
            const read = () => exportProfile(ads, id, { measure });
            const bundle = await (measure ? toolOpen(id, read) : read());
            const file = saveBundle(bundle);
            const gaps = bundle.fingerprint?.gaps?.length ? ` · ${bundle.fingerprint.gaps.length} ghi chú fingerprint` : '';
            ctx.update(id, 'done', `${bundle.cookies.length} cookie → ${path.basename(file)}${gaps}`);
          }),
      });
    },

    import({ files, test = false, name, groupId }) {
      const list = [...new Set([].concat(files ?? []))];
      if (!list.length) throw new HttpError(400, 'Chưa chọn dữ liệu đã lưu');
      const bundles = list.map((f) => ({ file: f, path: bundlePath(f) }));
      requireSlots(bundles.length);
      const claims = bundles.map((b) => `bundle:${b.file}`);
      return jobs.create({
        kind: 'import',
        title: `Nạp ${bundles.length} bản lưu${test ? ' (TEST)' : ''}`,
        items: bundles.map((b) => ({ key: b.file, label: b.file })),
        claims,
        run: async (ctx) => {
          const r = await each(ctx, bundles.map((b) => b.file), async (f) => {
            ctx.update(f, 'working', 'tạo profile');
            const b = bundles.find((x) => x.file === f);
            const bundle = loadBundle(b.path);
            const res = await importBundle(ads, bundle, { lock: lockOf(bundle), test, name: name || undefined, groupId: groupId || undefined });
            claim(ctx, claims, res.profile_id);
            const done = await beginToolOpen(toolDeps, res.profile_id, { made: true });
            const locked = carryLock(bundle, res.profile_id);
            logHints(ctx, f, res);
            const cc = res.cookieCheck;
            const g = await rebuiltGate(ctx, f, res.profile_id, bundle).finally(done);
            ctx.log(`#${res.profile_no} ${res.name} · cookie ${cc.stored}/${cc.sent}${cc.ok ? '' : ` · thiếu ${cc.missing.length}, khác ${cc.valueDiff.length}`} · ${gateText(g)}`, { key: f });
            if (locked) return ctx.update(f, 'gate-failed', g.verdict === 'pass' ? `Bị khóa · ${gateText(g)}` : 'Bị khóa: xóa rồi tạo lại');
            const wrong = !cc.ok ? `Thiếu cookie: ${cc.stored}/${cc.sent}` : g.verdict !== 'pass' ? gateText(g) : '';
            ctx.update(f, wrong ? 'warn' : 'done', wrong || `Đã nạp · ${gateText(g)}`);
          });
          monitor.tick({ full: true });
          return r;
        },
      });
    },

    /**
     * Bring stored accounts back. Default: recycle bin only (same profile, identical fingerprint).
     * A recreate from the bundle (new profile, NOT_COPYABLE fingerprint values change) needs
     * recreate or allowRecreate, which the dashboard sends only after an explicit confirmation.
     * verify (default on): run the fidelity check right after, against the same bundle.
     */
    restore({ files, recreate = false, allowRecreate = false, test = false, groupId, name, cache = true, verify = true }) {
      const list = [...new Set([].concat(files ?? []))];
      if (!list.length) throw new HttpError(400, 'Chưa chọn dữ liệu đã lưu');
      if (list.length > MAX_RESTORE) throw new HttpError(400, `Tối đa ${MAX_RESTORE} profile mỗi lần`);
      const bundles = list.map((f) => {
        const p = bundlePath(f);
        const b = loadBundle(p);
        return { file: f, path: p, sourceId: b.source.profile_id, no: b.source.profile_no, label: `#${b.source.profile_no} ${b.source.name}` };
      });
      requireSlots(bundles.filter((b) => !monitor.profile(b.sourceId)).length);
      const claims = bundles.flatMap((b) => [`bundle:${b.file}`, b.sourceId]);
      return jobs.create({
        kind: 'restore',
        title: `Khôi phục${recreate ? ' mới' : ''} ${bundles.length === 1 ? `profile #${bundles[0].no}` : count(bundles.length, 'profile')}`,
        items: bundles.map((b) => ({ key: b.file, label: b.label })),
        claims,
        run: async (ctx) => {
          const brought = new Set(); // profiles this job has brought back: they take a slot before the list shows them
          // The proxy a profile comes back with must not be on another profile (see oldProxyTaken); one that is not known is not compared.
          let taken;
          try {
            const gone = bundles.filter((x) => !monitor.profile(x.sourceId)).map((x) => x.sourceId);
            const proxyOf = (id) => { try { const c = loadBundle(bundles.find((x) => x.sourceId === id).path).config?.user_proxy_config; return { host: c?.proxy_host, port: c?.proxy_port }; } catch { return null; } };
            taken = gone.length ? await oldProxyTaken(gone, proxyOf) : new Map();
          } catch (err) {
            logDetail(err, 'đọc proxy cũ trước khi khôi phục');
            taken = null;
          }
          const r = await each(ctx, bundles.map((b) => b.file), async (f) => {
            const b = bundles.find((x) => x.file === f);
            const wasHere = Boolean(monitor.profile(b.sourceId));
            if (!wasHere) {
              if (!taken) throw new RowError('Chưa đọc được proxy: thử lại');
              if (taken.has(b.sourceId)) {
                ctx.log(OLD_PROXY_TAKEN, { key: f, level: 'warn' });
                throw new RowError(OLD_PROXY_TAKEN);
              }
            }
            // Asked again before EACH row: when the slots are gone the rest end "Hết chỗ" and nothing is sent.
            if (!wasHere && slotsLeft(brought) < 1) throw noRoom();
            ctx.update(f, 'working', recreate ? 'tạo profile mới' : 'tìm trong thùng rác');
            let res;
            try {
              const bundle = loadBundle(b.path);
              ctx.sent?.([f]); // from here a dead server leaves this row unknown ("Chưa rõ"), never restored again by itself
              res = await restoreProfile(ads, bundle, {
                lock: lockOf(bundle),
                recreate, allowRecreate: recreate || allowRecreate, test, cache,
                groupId: groupId || undefined, name: name || undefined,
              });
            } catch (err) {
              if (/not in the recycle bin/i.test(err.message)) {
                // An unmeasured bundle cannot be rebuilt here either: do not send the user to try.
                if (needsMeasured && !loadBundle(b.path).fingerprint?.measured) throw Object.assign(new Error(err.message), { code: 'UNMEASURED_BUNDLE', gone: true });
                logDetail(err, 'khôi phục');
                throw new RowError('Không còn trong thùng rác');
              }
              // The profile came back but its data folder could not be copied: it is restored, without its login.
              if (!recreate && !wasHere && cache && loadBundle(b.path).cache && (await ads.getProfile(b.sourceId))) {
                logDetail(err, `chép lại dữ liệu ${b.sourceId}`);
                brought.add(b.sourceId);
                ctx.log(copyWhy(err), { key: f, level: 'warn' });
                monitor.tick({ full: true });
                return ctx.update(f, 'done', RESTORED_LOST);
              }
              throw err;
            }
            if (res.method !== 'already-exists' && res.profile_id) brought.add(res.profile_id);
            const how = { 'already-exists': 'Profile vẫn còn', 'recycle-bin': res.cacheRestored ? RESTORED : RESTORED_LOST, recreated: 'Tạo lại từ bản lưu' }[res.method] ?? res.method;
            if (res.method === 'recycle-bin' && !res.cacheRestored) ctx.log('Bản lưu không có dữ liệu', { key: f, level: 'warn' });
            if (res.cacheRestored) {
              const saved = savedOn(loadBundle(b.path).exported_at);
              if (saved) {
                ctx.log(saved, { key: f });
                ctx.info?.(f, { saved });
              }
            }
            ctx.log(`${how} · #${res.profile_no ?? '?'} ${res.name ?? ''}`, { key: f });
            let locked = null;
            let done = async () => {};
            if (res.method === 'recreated') {
              claim(ctx, claims, res.profile_id);
              done = await beginToolOpen(toolDeps, res.profile_id, { made: true });
              locked = carryLock(loadBundle(b.path), res.profile_id);
              logHints(ctx, f, res);
            } else locked = gateProblem(state.gate, res.profile_id, loadBundle(b.path).source);
            try {
              // A recreate gives a new profile id: move the email's link to it.
              const acc = store.byProfile(b.sourceId);
              if (acc && res.profile_id && res.profile_id !== b.sourceId) {
                store.link(acc.email, res.profile_id);
                ctx.log(`${acc.email} gắn profile mới ${res.profile_id}`, { key: f });
              }
              monitor.tick({ full: true });
              // A rebuild is compared and gated like any other (a report); one that is locked is then left alone.
              const report = locked && res.method === 'recreated' ? (await runFidelity(ctx, f, res.profile_id, f, { hintsWritten: res.clientHints?.written === true }))[1] : '';
              if (locked) {
                if (report) ctx.log(report, { key: f });
                return ctx.update(f, 'gate-failed', 'Bị khóa: xóa rồi tạo lại');
              }
              if (verify && res.method !== 'already-exists') {
                const [st, detail] = await runFidelity(ctx, f, res.profile_id, f, {
                  hintsWritten: res.method === 'recreated' ? res.clientHints?.written === true : undefined,
                });
                if (res.method === 'recycle-bin') {
                  // The same two outcomes as every restore; the comparison's verdict goes to the log, and a bad one still shows.
                  ctx.log(detail, { key: f });
                  if (['match', 'known-diff', 'partial'].includes(st)) ctx.update(f, 'done', how);
                  else ctx.update(f, st, res.cacheRestored ? detail : `${detail} · mất đăng nhập`);
                } else ctx.update(f, st, detail);
              } else {
                const cc = res.cookieCheck;
                const g = res.method === 'recreated' ? await rebuiltGate(ctx, f, res.profile_id, loadBundle(b.path)) : null;
                if (cc) ctx.log(`cookie ${cc.stored}/${cc.sent}`, { key: f });
                if (g) ctx.log(gateText(g), { key: f });
                const wrong = cc && !cc.ok ? `Thiếu cookie: ${cc.stored}/${cc.sent}` : g && g.verdict !== 'pass' ? gateText(g) : '';
                ctx.update(f, wrong ? 'warn' : 'done', wrong || how);
              }
            } finally {
              await done();
            }
          });
          monitor.tick({ full: true });
          return endSummary(ctx, r);
        },
      });
    },

    /** Fidelity check of existing profiles against their baseline bundle. */
    fidelity({ profileIds }) {
      const profiles = pickProfiles(profileIds);
      refuseGated(profiles);
      const base = baselineBundles();
      const pairs = profiles.map((p) => {
        const file = base.get(p.id)?.file ?? state.fidelity[p.id]?.bundleFile;
        if (!file) throw new HttpError(400, `${label(p)} chưa có bản gốc`);
        if (monitor.openIds.has(p.id)) throw new HttpError(400, `${label(p)} đang mở. Đóng nó trước`);
        return { p, file };
      });
      return jobs.create({
        kind: 'fidelity',
        title: `So với bản gốc ${who(profiles)}`,
        items: items(profiles),
        claims: profiles.map((p) => p.id),
        run: (ctx) =>
          each(ctx, profiles.map((p) => p.id), async (id) => {
            refuseGated([profiles.find((x) => x.id === id)]);
            const { file } = pairs.find((x) => x.p.id === id);
            const [st, detail] = await runFidelity(ctx, id, id, file);
            ctx.update(id, st, detail);
          }),
      });
    },

    /**
     * Restart the recycle-bin clock of stored accounts: restore (same profile), put its newest
     * browser-data backup back, then retire it again (rule 1: a real profile is deleted only through
     * retire). Retire opens it hidden once to measure (about 15 s). Needs one free slot while it runs.
     * A failure after the restore stops the job: that profile stays in AdsPower and is reported; it is
     * never deleted another way.
     */
    // Measured 2026-11-15 (TEST #70): restore + delete kept the profile id and moved delete_time to
    // the second delete, i.e. 30 days left again. deleteAgain=false only restores (accounts deleted
    // outside this tool, which have no bundle to restore from).
    async renew({ profileIds, deleteAgain = true }) {
      const ids = [...new Set([].concat(profileIds ?? []).filter((x) => x !== null && x !== undefined && String(x).trim()).map(String))];
      if (!ids.length) throw new HttpError(400, 'Chưa chọn profile nào');
      if (ids.length > MAX_RESTORE) throw new HttpError(400, `Tối đa ${MAX_RESTORE} profile mỗi lần`);
      for (const id of ids) if (monitor.profile(id)) throw new HttpError(400, `${id} đang có profile rồi`);
      if (!deleteAgain) {
        // The whole batch is checked BEFORE the first command: every id is in the bin now, and the slots are enough.
        forgetRecycleBin();
        const inBin = new Map((await recycleBin(ads)).map((x) => [String(x.profile_id), x]));
        const missing = ids.filter((id) => !inBin.has(id));
        if (missing.length) throw new HttpError(404, missing.length === 1 ? `${missing[0]} không còn trong thùng rác` : `Thiếu ${missing.length} profile trong thùng rác`);
        requireSlots(ids.length);
        return jobs.create({
          kind: 'restore',
          title: `Khôi phục từ thùng rác · ${count(ids.length, 'profile')}`,
          items: ids.map((id) => ({ key: id, label: `#${inBin.get(id).profile_no} ${inBin.get(id).name ?? ''}`.trim() })),
          claims: ids,
          run: async (ctx) => {
            const brought = new Set();
            let taken;
            try {
              taken = await oldProxyTaken(ids);
            } catch (err) {
              logDetail(err, 'đọc proxy cũ trước khi khôi phục');
              taken = null;
            }
            const r = await each(ctx, ids, async (id) => {
              // Before any command for this row: the proxy it comes back with must not be on another profile.
              if (!taken) throw new RowError('Chưa đọc được proxy: thử lại');
              if (taken.has(id)) {
                ctx.log(OLD_PROXY_TAKEN, { key: id, level: 'warn' });
                throw new RowError(OLD_PROXY_TAKEN);
              }
              // Asked again before EACH command: when the slots are gone the rest end "Hết chỗ" and nothing is sent.
              if (slotsLeft(brought) < 1) throw noRoom();
              const hit = await findInRecycleBin(ads, id);
              if (!hit) throw new RowError('Không còn trong thùng rác');
              const groupId = monitor.groups.find((g) => g.name === hit.group_name)?.id ?? '0';
              ctx.sent?.([id]); // from here a dead server leaves this row unknown; never restored again by itself
              const back = await restoreFromRecycleBin(ads, id, groupId);
              brought.add(id);
              const owner = store.byProfile(id); // its email holds the proxy again (it was let go at the delete)
              if (owner && !owner.proxyId && owner.freedProxyId) store.setProxy(owner.email, owner.freedProxyId);
              // One rule for every restore: the data folder is copied back when a saved copy exists, and the outcome says which.
              const put = putDataBack(id);
              ctx.log(`#${back.profile_no} ${back.name}: không đối chiếu${put.copied ? ' · dữ liệu trình duyệt chép lại' : ` · ${put.why}`}`, { key: id, level: put.copied ? 'info' : 'warn' });
              if (put.saved) {
                ctx.log(put.saved, { key: id });
                ctx.info?.(id, { saved: put.saved });
              }
              ctx.update(id, 'done', put.copied ? RESTORED : RESTORED_LOST);
            });
            monitor.tick({ full: true });
            return endSummary(ctx, r);
          },
        });
      }
      requireSlots(1);
      // Renewing is an account's upkeep: profiles with no email can only be restored (TEST exempt).
      const bin = new Map((await recycleBin(ads)).map((x) => [String(x.profile_id), x]));
      for (const id of ids) {
        const hit = bin.get(id);
        if (!hit) throw new HttpError(404, `${id} không còn trong thùng rác`);
        if (!store.byProfile(id) && !String(hit.name ?? '').startsWith(TEST_PREFIX)) {
          throw new HttpError(400, `#${hit.profile_no} chưa gắn: bấm "Khôi phục"`);
        }
      }
      return jobs.create({
        kind: 'renew',
        title: `Gia hạn thùng rác · ${count(ids.length, 'profile')}`,
        items: ids.map((id) => ({ key: id, label: id })),
        claims: ids,
        run: async (ctx) => {
          let failed = 0;
          let taken = null;
          try {
            taken = await oldProxyTaken(ids);
          } catch (err) {
            logDetail(err, 'đọc proxy cũ trước khi gia hạn');
          }
          for (const [i, id] of ids.entries()) {
            ctx.checkCancel();
            let back = null; // set once the profile is out of the recycle bin
            try {
              if (!taken) throw new RowError('Chưa đọc được proxy: thử lại');
              if (taken.has(id)) throw new RowError(OLD_PROXY_TAKEN);
              ctx.update(id, 'working', 'tìm trong thùng rác');
              const hit = await findInRecycleBin(ads, id);
              if (!hit) throw new RowError('Không còn trong thùng rác');
              const groupId = monitor.groups.find((g) => g.name === hit.group_name)?.id ?? '0';
              // Newest saved copy of its browser data: the delete removed the folder, and retire
              // must not back up an empty one over it.
              const withCache = cacheBundleFor(id);
              ctx.update(id, 'working', `khôi phục #${hit.profile_no} (còn ${hit.daysLeft} ngày)`);
              back = await restoreFromRecycleBin(ads, id, groupId);
              if (withCache) {
                ctx.update(id, 'working', 'chép lại dữ liệu trình duyệt');
                const put = putDataBack(id);
                if (!put.copied) {
                  // Retiring now would save an empty folder over the saved copy: stop, the profile stays restored (rule 1).
                  ctx.log(`#${back.profile_no} ${back.name}: ${put.why}`, { key: id, level: 'error' });
                  throw new RowError('Mất đăng nhập: chưa xóa lại');
                }
              }
              ctx.update(id, 'working', 'lưu dữ liệu rồi xóa lại');
              const { bundle } = await toolOpen(id, () => retireProfile(ads, id, { measure: true, cache: true }));
              back.retired = true;
              const again = await findInRecycleBin(ads, id);
              if (!again) throw new RowError(`Không thấy #${back.profile_no} trong thùng rác`);
              ctx.log(`#${back.profile_no} ${back.name} · trước còn ${hit.daysLeft} ngày · lưu ${bundle.cookies.length} cookie${bundle.cache ? ' · dữ liệu trình duyệt' : ''}`, { key: id });
              ctx.update(id, 'done', `Đã gia hạn: còn ${again.daysLeft} ngày`);
            } catch (err) {
              if (err instanceof CancelledError) throw err;
              failed++;
              if (back && !back.retired) {
                // Rule 1: a refused retire is reported, never worked around. The profile stays restored.
                logDetail(err, `gia hạn ${id}: không xóa lại được`);
                const msg = err instanceof RowError ? err.message : 'Chưa xóa lại được: đã dừng';
                ctx.update(id, 'error', msg);
                ctx.log(`#${back.profile_no} còn trong AdsPower`, { key: id, level: 'error' });
                for (const rest of ids.slice(i + 1)) ctx.update(rest, 'skipped', 'Chưa chạy: đã dừng');
                break;
              }
              const msg = rowText(err, id);
              ctx.update(id, 'error', msg);
              ctx.log(msg, { key: id, level: 'error' });
            }
          }
          monitor.tick({ full: true });
          return { failed };
        },
      });
    },

    // ---- email accounts --------------------------------------------------------------------

    /**
     * Add emails to the account list. An email whose name matches an existing profile, a recycle-bin
     * entry or a bundle source (case-insensitive) is linked to it at once (no rename needed).
     * Reports emails that have no mailbox in the mail system (auto-login could not read their inbox).
     */
    async addEmails({ emails }) {
      const list = [...new Set([].concat(emails ?? []).map((e) => String(e).trim()).filter(Boolean))];
      if (!list.length) throw new HttpError(400, 'Chưa có email nào');
      if (list.length > 500) throw new HttpError(400, 'Tối đa 500 email mỗi lần');
      // Every read that can fail comes before the vault is written: a refused request leaves it as it was.
      const reads = await readsForAdd();
      const { added, existing, invalid, linked } = commitEmails(list, reads);
      return {
        added: added.length,
        existing,
        invalid,
        linked,
        notInMail: reads.boxes ? added.map((a) => a.email).filter((e) => !reads.boxes.some((m) => m.email === e)) : null,
      };
    },

    /** First save for a linked profile that has none yet (emails linked by name, or found by the cookie refresh). */
    saveFirst({ profileId }) {
      const p = monitor.profile(String(profileId));
      if (!p || !store.byProfile(p.id) || jobs.claims.has(p.id) || problemOf(p.id)) return null;
      return jobs.create({
        kind: 'export',
        title: `Lưu dữ liệu lần đầu ${who([p])}`,
        items: [{ key: p.id, label: label(p) }],
        claims: [p.id],
        run: async (ctx) => {
          const r = await firstSave(ctx, p.id, p.id);
          ctx.update(p.id, r.ok ? 'done' : 'warn', r.text);
        },
      });
    },

    /**
     * Remove an email: the account is no longer used. Its profile is deleted with it (data saved
     * first, so the removal can be undone), the email moves to the "removed" list, and
     * REMOVE_GRACE_DAYS later its saved data is deleted for good. `confirm` must be the email itself,
     * typed by the owner (rule 1: this deletes a real profile).
     */
    removeEmail({ email, confirm }) {
      const acc = store.find(email);
      if (!acc) throw new HttpError(404, `Không có ${email} trong kho`);
      if (String(confirm ?? '').trim().toLowerCase() !== acc.email) throw new HttpError(400, `Gõ đúng ${acc.email} để xóa`);
      const id = acc.profileId;
      if (id && monitor.openIds.has(id)) throw new HttpError(400, 'Profile đang mở: đóng trước');
      return jobs.create({
        kind: 'remove-email',
        title: `Xóa email ${acc.email}`,
        items: [{ key: acc.email, label: acc.email }],
        claims: [`email:${acc.email}`, ...(id ? [id] : [])],
        run: (ctx) => each(ctx, [acc.email], async (key) => {
          const proxies = await savedProxies(ads);
          const px = proxies.find((q) => q.id === acc.proxyId);
          let how = 'không có profile để xóa';
          let profileNo = null;
          const fresh = id ? await ads.getProfile(id) : null;
          if (fresh) {
            profileNo = String(fresh.profile_no ?? '');
            if ((await ads.getActive(id)).active) throw new RowError('Profile đang mở: đóng trước');
            await keepCountries([fresh]);
            if (!noteProxies(ctx, [fresh])) {
              ctx.info?.(key, { retry: true });
              throw new RowError(NOT_NOTED);
            }
            ctx.update(key, 'working', `lưu rồi xóa profile #${profileNo}`);
            // measure: the vault restores from the newest MEASURED bundle (baselineBundles), and this
            // one carries the latest cookies and the browser-data backup an undo needs.
            // Rule 1: retire is the only way; when it refuses, the removal stops (email kept, nothing deleted).
            let bundle;
            try {
              ({ bundle } = await toolOpen(id, () => retireProfile(ads, id, { measure: true, cache: true })));
            } catch (err) {
              logDetail(err, `xóa email: không lưu được ${id}`);
              throw new RowError('Chưa lưu được: chưa xóa');
            }
            how = `lưu ${bundle.cookies.length} cookie${bundle.cache ? ', dữ liệu' : ''}`;
            ctx.log(`Đã xóa profile ${id} của ${acc.email}`, { key, level: 'warn' });
          } else if (id) {
            how = 'profile đã xóa từ trước';
          }
          const tomb = store.remove(acc.email, {
            profileNo,
            proxyKey: px ? proxyKey(px.host, px.port) : null,
            proxyLabel: px ? [otherType(px.type) ? 'Loại không dùng' : protocolName(px.type), `${px.host}${px.port ? `:${px.port}` : ''}`].filter(Boolean).join(' · ') : null,
          });
          store.save.flush();
          ctx.log(how, { key });
          if (px) ctx.log(`Proxy ${proxyWord(proxies, px.id)} cần đổi`, { key, level: 'warn' });
          ctx.update(key, 'done', `Đã xóa · hẳn ngày ${new Date(tomb.purgeAt).toLocaleDateString({ en: 'en-GB', zh: 'zh-CN' }[store.settings.lang] ?? 'vi-VN')}`);
          monitor.tick({ full: true });
        }),
      });
    },

    /** Put a removed email back (within the grace period). Its profile, if deleted, shows as "in the recycle bin". */
    restoreEmail({ email }) {
      const acc = store.undoRemove(email);
      monitor.publish();
      return { ok: true, email: acc.email };
    },

    /** The owner changed this proxy in AdsPower: stop flagging it. */
    proxyChanged({ proxyId }) {
      if (!store.markProxyChanged(proxyId)) throw new HttpError(404, 'Proxy này không bị đánh dấu');
      return { ok: true };
    },

    unlinkEmail({ email }) {
      const acc = store.find(email);
      if (acc?.profileId && jobs.claims.has(acc.profileId)) throw new HttpError(409, 'Profile đang bận. Chờ việc xong');
      store.unlink(email);
      monitor.publish();
      return { ok: true };
    },

    /**
     * Link an email to an existing profile and rename the profile to the email (owner's rule,
     * 2026-11-15). The proxy the profile already uses is recorded for the account.
     */
    // thenLogin (owner, 2026-11-15): right after linking, open the profile and check the login; a
    // profile that is already logged in is only marked so, login runs only when it is logged out.
    link({ email, profileId, thenLogin = false, site = 'claude.ai' }) {
      const acc = store.find(email);
      if (!acc) throw new HttpError(404, `Không có ${email} trong kho`);
      if (jobs.claims?.has(`email:${acc.email}`)) throw new HttpError(409, `Đang bận: ${acc.email}`);
      const p = monitor.profile(String(profileId));
      if (!p) throw new HttpError(404, 'Khôi phục profile trước rồi gắn');
      const other = store.byProfile(p.id);
      if (other && other.email !== acc.email) throw new HttpError(409, `${label(p)} đã gắn với ${other.email}`);
      if (acc.profileId && acc.profileId !== p.id) throw new HttpError(409, `${acc.email} đã gắn profile khác`);
      return jobs.create({
        kind: 'link',
        lane: 'quick',
        title: `Gắn ${acc.email} với ${who([p])}`,
        items: [{ key: p.id, label: label(p) }],
        claims: [p.id],
        run: (ctx) => each(ctx, [p.id], async () => {
          const proxies = await savedProxies(ads);
          const proxyId = proxyIdOf(proxies, p);
          const newName = profileNameFor(acc.email);
          if (p.name !== newName) {
            ctx.update(p.id, 'working', `đổi tên "${p.name}" → "${newName}"`);
            await ads.updateProfile(p.id, { name: newName });
            ctx.log(`Đổi tên profile #${p.no}: "${p.name}" → "${newName}"`, { key: p.id });
          }
          store.link(acc.email, p.id, proxyId ?? acc.proxyId);
          const u = proxyId ? proxyUsage(proxies, store.all(), monitor.profiles).get(proxyId) : null;
          const over = u && u.count > store.settings.proxyLimit;
          const proxyText = proxyId ? `Proxy ${proxyWord(proxies, proxyId)}: ${u.count}/${store.settings.proxyLimit}${over ? ', vượt' : ''}` : 'Proxy chưa lưu';
          // Linking is what makes the profile's data worth keeping: save it now.
          const blocked = problemOf(p.id);
          if (blocked) monitor.tick({ full: true });
          for (const text of [`Đã gắn ${acc.email}`, proxyText]) ctx.log(text, { key: p.id });
          if (blocked) return ctx.update(p.id, 'gate-failed', 'Đã gắn · bị khóa, chưa lưu');
          const saved = await firstSave(ctx, p.id, p.id);
          if (saved.ok) ctx.log(saved.text, { key: p.id });
          const wrong = !saved.ok ? saved.text : over ? 'Đã gắn · proxy vượt giới hạn' : '';
          ctx.update(p.id, wrong ? 'warn' : 'done', wrong || 'Đã gắn, đã lưu dữ liệu');
          if (thenLogin) ctx.log(`Tiếp theo: kiểm đăng nhập ${site}`, { key: p.id });
          monitor.tick({ full: true });
        }),
        // Refresh the list first so the follow-up job shows the new name.
        after: thenLogin && !problemOf(p.id)
          ? (job) =>
              monitor
                .tick({ full: true })
                .then(() => api.check({ profileIds: [p.id], site, login: true, emails: { [p.id]: acc.email } }))
                .catch((err) => jobs.addLog(job, logged(err, 'kiểm đăng nhập sau khi gắn', 'Chưa kiểm được đăng nhập'), { level: 'error' }))
          : undefined,
      });
    },

    /**
     * A profile renamed to an email (profile-edit.js, owner 2026-12-08): that email becomes the profile's own. Added to
     * the vault when it is not there, then linked and saved for the first time, as "add emails" links by name. Nothing
     * is linked when the email already has another profile or the profile already has another email.
     */
    async linkByName({ profileId, email }) {
      const id = String(profileId);
      const addr = String(email ?? '').trim().toLowerCase();
      if (!EMAIL_RE.test(addr)) return { ok: false, text: 'Không phải email' };
      const mine = store.byProfile(id);
      if (mine) return mine.email === addr ? { ok: true, text: `Đã gắn ${addr}` } : { ok: false, text: `Profile đã gắn ${mine.email}` };
      if (jobs.claims?.has(`email:${addr}`)) return { ok: false, text: `Đang bận: ${addr}` };
      const had = store.find(addr);
      if (had?.profileId) return { ok: false, text: `${addr} đã gắn profile khác` };
      const p = monitor.profile(id);
      if (!p) return { ok: false, text: 'Không thấy profile' };
      const proxies = await savedProxies(ads); // read before the vault is written
      // Looked at again after the read: nothing above may have linked either side meanwhile (no email left unlinked).
      if (store.byProfile(id) || store.find(addr)?.profileId || jobs.claims?.has(`email:${addr}`)) return { ok: false, text: 'Chưa gắn được email' };
      if (!store.find(addr)) store.add([addr]);
      store.link(addr, id, proxyIdOf(proxies, p));
      monitor.publish();
      const saving = api.saveFirst({ profileId: id });
      return { ok: true, text: saving ? `Đã gắn ${addr}` : `Đã gắn ${addr} · chưa lưu` };
    },

    /** What each row of a create run was sent: { key: applied | null }. null: the run is no longer held in memory. */
    appliedOf(jobId) {
      const run = runs.get(String(jobId));
      return { applied: run ? Object.fromEntries(run.applied) : null };
    },

    /** "Thử lại" on a row that left nothing behind: the same target in a job of its own. */
    retryCreate({ jobId, key }) {
      const run = runs.get(String(jobId));
      const target = run?.targets.get(String(key));
      const row = jobs.get?.(String(jobId))?.items.find((it) => it.key === String(key));
      if (!target || !row?.info?.retry) throw new HttpError(409, 'Không thử lại được');
      if (run.retried.has(target.key)) throw new HttpError(409, 'Đã thử lại rồi');
      requireSlots(1);
      // A proxy picked by hand that was itself the trouble gives way to the automatic pick.
      const next = row.info.ownProxy ? { ...target, proxyId: null, lineError: undefined } : target;
      const job = createJob([next], { group: run.group, title: 'Tạo lại 1 profile' });
      run.retried.add(target.key);
      return job;
    },

    /** Create a new profile for each email that has none: name = email, proxy picked within the limit. */
    createFor({ emails, groupId, groupName, skipped = [], proxies: picks = {}, tabs = [], rowTabs = {}, notes = [], proxyTag = '' }) {
      const accs = [...new Set([].concat(emails ?? []).map(String))].map((e) => {
        const acc = store.find(e);
        if (!acc) throw new HttpError(404, `Không có ${e} trong kho`);
        if (acc.profileId) throw new HttpError(400, `${acc.email} đã gắn profile ${acc.profileId}`);
        return acc;
      });
      if (!accs.length) throw new HttpError(400, 'Chưa chọn email');
      const pick = cleanPicks(picks);
      // A picked proxy is checked again by createOne when the row's turn comes.
      const shared = cleanTabs(tabs);
      const own = cleanRowTabs(rowTabs);
      const tag = askedTag(proxyTag);
      const group = groupWanted(groupId, groupName);
      requireSlots(accs.length);
      return createJob(emailTargets(accs, { pick, shared, own, proxyTag: tag }), { group, skipped, notes, title: emailTitle(accs) });
    },

    /** Create `count` profiles that have no email yet: name = prefix + counter, proxy picked within the limit. */
    createByCount({ prefix: rawPrefix, count: n, groupId, groupName, tabs = [], name: exact, proxyTag = '', slots = [], list = null, noiseMode }) {
      const prefix = countPrefix(rawPrefix);
      const total = Number(n);
      if (!Number.isInteger(total) || total < 1 || total > MAX_CREATE) throw new HttpError(400, `Số lượng từ 1 đến ${MAX_CREATE}`);
      const startTabs = cleanTabs(tabs);
      const tag = askedTag(proxyTag);
      // One profile with exactly the name typed (or none), or prefix + counter; no prefix = no names (owner 2026-12-03).
      const one = exact !== undefined ? cleanName(exact) : null;
      if (one !== null && total !== 1) throw new HttpError(400, 'Tên riêng chỉ cho một profile');
      const queued = [...(jobs.claims?.keys() ?? [])].filter((k) => k.startsWith('name:')).map((k) => k.slice(5));
      const names = one !== null ? [one] : prefix ? countNames(prefix, total, [...listedProfiles().map((p) => p.name), ...queued]) : Array(total).fill('');
      if (one && queued.includes(one.toLowerCase())) throw new HttpError(409, `Đang tạo ${one}. Chờ lượt đó`);
      const group = groupWanted(groupId, groupName);
      requireSlots(total);
      const run = crypto.randomUUID().slice(0, 8);
      const targets = names.map((name, i) => {
        const key = name || `blank:${run}:${i + 1}`;
        return { key, label: name || `Profile ${i + 1}`, email: null, name, test: name.startsWith('TEST'), claim: name ? `name:${name.toLowerCase()}` : key, tabs: startTabs, proxyTag: tag, proxyId: slots[i] ?? null, noiseMode: noiseModeFor(noiseMode) };
      });
      const what = names[0] ? ` · ${names[0]}${total > 1 ? ` … ${names.at(-1)}` : ''}` : '';
      return createJob(targets, { group, list, title: `Tạo ${total} profile chưa gắn email${what}` });
    },

    /**
     * The "Tạo profile" dialog. mode "count": createByCount. mode "email": put the emails in the vault (an
     * email whose name matches an existing profile is linked to it, as in addEmails) and create a profile for
     * each one that has none. What gets no profile is shown as a skipped row of the job.
     */
    async quickCreate(request) {
      let { mode, emails, prefix, count: n, groupId, groupName: rawGroup, proxies: picks, proxyIds, name, tabs: rawTabs, rowTabs = {}, newEmail = null, saveTabs = false, proxyTag: rawTag = '', proxyLines: rawLines = '', noiseMode: rawMode } = request;
      if (mode !== 'count' && mode !== 'email') throw new HttpError(400, `Kiểu tạo không hợp lệ: ${mode}`);
      if (request.early === true && !earlyRun.getStore()) return startEarly(request);
      // The noise mode (owner 2026-12-06: middle / batch / clean): always explicit from here on, refused before anything is
      // written where the host does not allow it. Not sent (an older page) = this host's default, not an implicit one.
      const noiseMode = askedNoiseMode(rawMode);
      // Owner 2026-12-03: an email is optional, a proxy never is (createOne refuses a row it cannot give one).
      const tabs = cleanTabs(rawTabs);
      const proxyTag = askedTag(rawTag);
      const proxyLines = askedLines(rawLines, proxyTag);
      const pick = cleanPicks(picks);
      const own = cleanRowTabs(rowTabs);
      const groupName = cleanGroupName(rawGroup);
      groupWanted(groupId, groupName);
      // The start pages to remember are written only once nothing can refuse the request any more.
      const done = (job) => {
        if (saveTabs) store.setStartTabs?.(tabs);
        return job;
      };
      let list = mode === 'email' ? [].concat(emails ?? []).map((e) => String(e).trim()).filter(Boolean) : [];
      if (list.length > MAX_ENTRIES) throw new HttpError(400, `Tối đa ${MAX_ENTRIES} dòng email`);
      // "Tạo nhanh" with exactly one valid email in the name (owner 2026-12-06): a mailbox that exists is bound as "Dán email" does;
      // else its domain must be one the email system lets us create on ("Email mới" then makes it, after every check); else refused.
      // Reads only until the create call: the mailbox and its tag are made on the click, never earlier.
      if (!list.length && !newEmail) {
        const addr = mailInName(mode === 'count' ? prefix : name);
        if (addr) {
          if (mode === 'count' && Number(n) !== 1) throw new HttpError(400, 'Một email chỉ tạo một profile');
          const route = await routeNameEmail(addr);
          if (route.have) {
            list = [addr];
            mode = 'email';
          } else {
            newEmail = route.newEmail;
            mode = 'email';
          }
        }
      }
      if (newEmail && !list.length) return done(await createWithNewMail({ total: mode === 'count' ? Number(n) : 1, newEmail, groupId, groupName, shared: tabs, own, proxyTag, proxyLines, slots: proxyIds, noiseMode }));
      if (!list.length) {
        const total = mode === 'count' ? Number(n) : 1;
        const slots = cleanSlots(proxyIds, Number.isInteger(total) ? total : 0);
        const text = String((mode === 'count' ? prefix : name) ?? '').trim();
        const asTest = (mode === 'count' ? countPrefix(prefix) : text).startsWith('TEST'); // as createByCount judges it
        await checkSlots(slots, () => asTest);
        const rows = Number.isInteger(total) && total >= 1 && total <= MAX_CREATE ? Array.from({ length: total }, (_, i) => ({ test: asTest, picked: slots[i] })) : [];
        const proxyList = await checkWay(rows, { proxyTag, proxyLines });
        if (mode === 'count') return done(api.createByCount({ prefix, count: n, groupId, groupName, tabs, proxyTag, slots, list: proxyList, noiseMode }));
        return done(api.createByCount({ count: 1, groupId, groupName, tabs, name: name ?? '', proxyTag, slots, list: proxyList, noiseMode }));
      }
      // Order of this path: read, look, refuse; only then write. A refused request leaves the vault as it was.
      // Owner 2026-12-07 («Có, sửa đi»): each list is read once, all started together (AdsPower's queue still takes them
      // one a second); the refusal shown is the first in the order below, as before. Times go to the server log.
      const clock = stopwatch();
      const byWay = Boolean(proxyTag || proxyLines); // checked as a whole: every row gets a proxy, or nothing is written
      const pre = {
        proxies: ahead(clock.timed('proxy đã lưu', () => savedProxies(ads))),
        countries: byWay ? null : ahead(clock.timed('nước proxy', () => proxyCountryMap())),
        profiles: byWay ? null : ahead(clock.timed('danh sách profile', () => profilesNow())),
        book: byWay || !proxyBook ? null : ahead(clock.timed('sổ proxy', () => ads.listProxies())),
      };
      const reads = await readsForAdd({ emails: list, pre, timed: clock.timed });
      // A NEW email that will only be linked (a listed profile, a recycle-bin entry or saved data of that name)
      // needs no slot. One already in the vault is never linked by name: it gets a new profile.
      const claimable = [
        ...monitor.profiles.map((p) => [p.id, p.name]),
        ...reads.bin.map((x) => [String(x.profile_id), x.name]),
        ...[...reads.bundles.values()].map((x) => [x.source.id, x.source.name]),
      ];
      const rows = classifyEmails(list, {
        find: (e) => store.find(e),
        removed: (e) => store.pendingRemoved?.(e) ?? null,
        names: new Set(claimable.filter(([id]) => !store.byProfile(id)).map(([, x]) => String(x ?? '').toLowerCase())),
        numberOf: (id) => monitor.profiles.find((p) => p.id === id)?.no ?? null,
        createVault,
      });
      const wanted = rows.filter((r) => r.kind === 'new' || r.kind === 'vault');
      if (wanted.length > MAX_CREATE) throw new HttpError(400, `Tối đa ${MAX_CREATE} email mỗi lần`);
      const planned = wanted.map((r) => r.email);
      // A proxy picked for one email (owner 2026-12-03): a row whose pick breaks a rule is refused alone, the others go on.
      const refused = planned.some((e) => pick.has(e)) ? await checkPicks(planned, pick, isTestEmail, { proxies: pre.proxies, countries: pre.countries ?? undefined, profiles: pre.profiles ?? undefined }) : new Map();
      const named = refused.size ? reads.proxies : [];
      const why = (e) => `Proxy ${proxyWord(named, pick.get(e))}: ${refused.get(e)}`;
      const possible = planned.filter((e) => !refused.has(e));
      const room = possible.length && !byWay ? await anyProxyFor(possible, pick, proxyTag, pre) : null;
      const proxyList = byWay ? await clock.timed('cách gán proxy', () => checkWay(possible.filter((e) => !store.find(e)?.profileId).map((e) => ({ email: e, test: isTestEmail(e), picked: pick.get(e) })), { proxyTag, proxyLines })) : null;
      clock.say('chuẩn bị email có sẵn');
      // ---- nothing awaits from here to the job: what is checked here still holds when it is written ----
      const links = rows.filter((r) => r.kind === 'link').map((r) => r.email);
      let create = possible.filter((e) => !store.find(e)?.profileId);
      const roomText = () => [shortText(possible.length, proxyTag), unsupportedText(room.unsupported), otherTypeText(room.other)].filter(Boolean).join('. ');
      const noProxy = new Set();
      if (room && !room.ok) {
        if (!links.length) {
          serverNote(`${roomText()}: chưa thêm email, chưa tạo (thêm proxy trong ${proxyBook ? 'Cài đặt' : 'AdsPower'})`);
          throw new HttpError(400, refusedShort(possible.length, proxyTag, room.unsupported, room.other));
        }
        for (const e of create) noProxy.add(e); // the links go on; these are neither written nor made
        create = [];
      }
      if (!create.length && !links.length) {
        const said = rows.map((r) => (r.kind === 'bad' ? `Dòng ${r.line} · ${r.text}` : `${r.email} · ${refused.has(r.email) && r.kind !== 'dup' ? why(r.email) : r.text}`));
        serverNote(`không tạo profile nào: ${said.join('; ')}`);
        // One sentence: the proxy that was refused, when that is why; every line is in the server log.
        const proxyWhy = rows.find((r) => refused.has(r.email) && r.kind !== 'dup');
        throw new HttpError(400, proxyWhy ? why(proxyWhy.email) : 'Không tạo profile nào');
      }
      const busy = create.find((e) => jobs.claims?.has(`email:${e}`));
      if (busy) throw new HttpError(409, `Đang bận: ${busy}`);
      const group = groupWanted(groupId, groupName);
      if (create.length) requireSlots(create.length);
      // Only the rows that will be created or linked are written: a refused or skipped one is not.
      const added = commitEmails([...create, ...links], reads);
      const skipped = [];
      const todo = [];
      for (const r of rows) {
        const skip = (key, label, detail = r.text) => skipped.push({ key, label, detail });
        if (r.kind === 'bad') skip(`line:${r.line}`, `Dòng ${r.line}`);
        else if (r.kind === 'dup') skip(`dup:${r.line}`, r.email);
        else if (r.kind === 'has' || r.kind === 'held') skip(r.email, r.email);
        else if (refused.has(r.email)) skip(r.email, r.email, why(r.email));
        else if (noProxy.has(r.email)) skip(r.email, r.email, refusedShort(possible.length, proxyTag, room.unsupported, room.other));
        else {
          const acc = store.find(r.email);
          if (!acc) skip(r.email, r.email, 'không thêm được — bỏ');
          else if (acc.profileId) skip(acc.email, acc.email, EMAIL_KIND_TEXT.link);
          else todo.push(acc);
        }
      }
      if (!todo.length) return done(skipJob(skipped, added.linked));
      return done(createJob(emailTargets(todo, { pick, shared: tabs, own, proxyTag, noiseMode }), { group, skipped, list: proxyList, title: emailTitle(todo) }));
    },

    /**
     * Countries of saved proxies with none yet (rule 1, second exception): each gets a PROBE profile, opened once
     * hidden to read its country and deleted right after, by src/browser/adspower (probeUnmeasuredProxies). Nothing
     * here deletes anything; cancel stops before the next proxy. PROBE profiles still listed at the end (a refusal, a
     * crash earlier) are reported, never deleted: the owner retires them.
     * proxyIds: the proxies just added (Cài đặt › Proxy); left out: every unmeasured one, one such run at a time.
     * known: what the add already read of those proxies ({ proxyId, name, host }), all of them without a country: nothing
     * is read again before the job starts.
     */
    async probeProxies({ proxyIds, known } = {}) {
      const asked = Array.isArray(proxyIds) ? new Set(proxyIds.map(String)) : null;
      if (!asked && jobs.claims?.get(PROBE_CLAIM)) throw new HttpError(409, 'Chờ cập nhật nước xong');
      requireSlots(1);
      const ids = (asked && known ? [...asked]
        : [...await proxyCountryMap()].filter(([id, c]) => c.error === 'PROXY_COUNTRY_UNMEASURED' && (!asked || asked.has(String(id)))).map(([id]) => id)).sort((a, b) => Number(a) - Number(b));
      if (!ids.length) throw new HttpError(400, 'Mọi proxy đã rõ nước');
      const names = known ? namesFrom(known.map((p) => ({ id: String(p.proxyId), remark: p.name, host: p.host }))) : await proxyNames();
      return jobs.create({
        kind: 'probe',
        title: `${asked ? 'Thêm' : 'Cập nhật nước'} ${count(ids.length, 'proxy')}`,
        items: ids.map((id) => ({ key: `proxy:${id}`, label: names(id) })),
        claims: asked ? ids.map((id) => `${PROBE_CLAIM}:${id}`) : [PROBE_CLAIM],
        run: async (ctx) => {
          const r = await probeIds(ctx, ids, { names });
          unhurried(() => monitor.tick?.({ full: true }))?.catch?.(() => {}); // the table is read again behind: the job does not wait
          // The result goes to the page with the job: counts only, no code, id or name.
          return r;
        },
      });
    },

    /** How many probes are running: the shutdown waits for them (server-wiring.js). */
    probing: () => probing,
    stopProbing: () => { probesClosed = true; },

    /** The countries of these proxies, found inside the job that needs them (a pasted list). */
    measureProxies(ctx, ids) {
      return probeIds(ctx, ids.map(String));
    },

    /**
     * mode "retire": save bundle + browser data folder, then delete (retireProfile). The only mode
     * for a real profile (rule 1); retire always measures and copies the folder.
     * mode "delete": delete only, TEST profiles only (deleteTestProfiles refuses any other name).
     */
    delete({ profileIds, mode = 'retire', confirm = {} }) {
      const profiles = pickProfiles(profileIds);
      if (!['retire', 'delete'].includes(mode)) throw new HttpError(400, `Kiểu xóa không hợp lệ: ${mode}`);
      const real = profiles.filter((p) => !p.isTest);
      if (mode === 'delete' && real.length) {
        throw new HttpError(400, 'Chỉ "Lưu dữ liệu rồi xóa"');
      }
      for (const p of profiles) {
        if (monitor.openIds.has(p.id)) throw new HttpError(400, `${label(p)} đang mở: đóng trước`);
        if (!p.isTest && confirm?.[p.id] !== confirmText(p.id, p.name)) {
          throw new HttpError(400, `Profile thật. Gõ đúng ${String(p.name).trim() ? 'tên' : 'mã'}`);
        }
      }
      return jobs.create({
        kind: mode,
        title: `Xóa ${who(profiles)}${mode === 'retire' ? ' (lưu dữ liệu trước)' : ''}`,
        items: items(profiles),
        claims: profiles.map((p) => p.id),
        run: async (ctx) => {
          const r = await each(ctx, profiles.map((p) => p.id), async (id) => {
            const fresh = await ads.getProfile(id);
            if (!fresh) throw new RowError('Không còn trong danh sách AdsPower');
            const isTest = String(fresh.name ?? '').startsWith(TEST_PREFIX);
            if (!isTest && confirmText(id, fresh.name) !== confirm?.[id]) throw new RowError('Tên đã đổi, không xóa');
            if ((await ads.getActive(id)).active) throw new RowError('Profile đang mở: không xóa');
            await keepCountries([fresh]);
            if (mode === 'retire') {
              ctx.update(id, 'working', 'lưu dữ liệu rồi xóa');
              let saved;
              try {
                saved = await toolOpen(id, () => retire(ads, id));
              } catch (err) {
                // Rule 1: a refused retire stops here and is reported; there is no other way to delete.
                if (err.name !== 'RetireRefused') throw err;
                logDetail(err, `xóa ${id} bị từ chối`);
                throw new RowError('Chưa xóa gì. Profile giữ nguyên');
              }
              const { file, bundle } = saved;
              ctx.log(`${path.basename(file)} · ${bundle.cookies.length} cookie${bundle.cache ? ` · dữ liệu ${Math.round(bundle.cache.bytes / 1e6)} MB` : ''}`, { key: id });
              ctx.update(id, 'done', 'Đã xóa · đã lưu dữ liệu');
            } else {
              if (!isTest) throw new RowError('Không phải profile thử');
              ctx.update(id, 'working', 'xóa');
              await ads.deleteTestProfiles([id]);
              ctx.update(id, 'done', 'Đã xóa · thùng rác 30 ngày');
            }
            bookDeleted(id); // the vault, read again for the shorter list, finds it in the bin; the proxy of the profile is let go
            ctx.log(`Đã xóa profile ${id}`, { key: id, level: 'warn' });
          });
          monitor.tick({ full: true });
          return r;
        },
      });
    },

    /**
     * The Delete box (owner 2026-12-04): ONE click is the confirmation, no typed names. `save` must be a real boolean.
     *   save true  -> retire exactly as `delete` mode "retire" does (bundle + data folder saved and checked, then delete).
     *   save false -> no bundle, no folder copy: a TEST profile through deleteTestProfiles as before, a real profile
     *                 through ads.trashProfiles (CLAUDE.md rule 1, third exception). This is the ONLY place that calls
     *                 trashProfiles (src/ui/delete-direct.test.js scans for it).
     * Held here, because the back end cannot see them: every id is known to the monitor, at most TRASH_MAX of them,
     * none open, none claimed by a running job (such a row is refused with its reason, the rest go on).
     * Per-row answer: 'done' (deleted), 'error' (refused or failed, with the reason), 'unknown' (sent, outcome not seen).
     */
    deleteProfiles({ profileIds, save, keepProxy = false } = {}) {
      if (typeof save !== 'boolean') throw new HttpError(400, 'Chưa rõ có lưu không');
      if (typeof keepProxy !== 'boolean') throw new HttpError(400, 'Chưa rõ có giữ proxy không');
      if (!Array.isArray(profileIds) || !profileIds.length) throw new HttpError(400, 'Chưa chọn profile nào');
      if (!profileIds.every((x) => typeof x === 'string')) throw new HttpError(400, 'Mã profile không hợp lệ');
      if (profileIds.length > TRASH_MAX) throw new HttpError(400, `Tối đa ${TRASH_MAX} profile một lần`);
      const profiles = pickProfiles(profileIds);
      const refusedWhy = new Map();
      for (const p of profiles) {
        if (monitor.openIds.has(p.id)) refusedWhy.set(p.id, 'Đang mở. Đóng trước.');
        else if (jobs.claims?.has(p.id)) refusedWhy.set(p.id, 'Đang có việc chạy.');
      }
      const go = profiles.filter((p) => !refusedWhy.has(p.id));
      for (const p of profiles) keepProxyOf.delete(p.id); // an earlier request that never reached its delete leaves nothing behind
      if (keepProxy) for (const p of go) keepProxyOf.add(p.id); // read by bookDeleted when the delete is booked (also a late settle)
      return jobs.create({
        kind: save ? 'retire' : 'delete',
        title: `Xóa ${who(profiles)}${save ? ' (lưu dữ liệu trước)' : ''}`,
        items: items(profiles),
        claims: go.map((p) => p.id),
        run: async (ctx) => {
          for (const p of profiles) {
            const why = refusedWhy.get(p.id);
            if (!why) continue;
            ctx.update(p.id, 'error', why);
            ctx.log(why, { key: p.id, level: 'error' });
          }
          const gone = (ctx2, id) => {
            bookDeleted(id);
            ctx2.log(`Đã xóa profile ${id}`, { key: id, level: 'warn' });
          };
          /** The delete went out and nobody knows what came of it: never said as "not deleted". The list is read again. */
          const unsure = (id, err = null) => {
            if (err) logDetail(err, `xóa ${id}: chưa rõ`);
            ctx.update(id, 'unknown', 'Chưa rõ: Làm mới');
            ctx.log('Chưa rõ kết quả xóa', { key: id, level: 'warn' });
            forgetRecycleBin();
            awaitDelete(id, ctx.job?.items?.find((it) => it.key === id));
          };
          // No delete without its note: a profile AdsPower's record is not at hand for, or a note that cannot be
          // written, keeps the profile; the same delete may simply be asked again.
          const records = new Map(go.map((p) => [p.id, monitor.raw?.find((x) => String(x.profile_id) === p.id)]));
          const known = [...records].filter(([, record]) => record);
          if (known.length) await keepCountries(known.map(([, record]) => record));
          const ids = known.length && noteProxies(ctx, known.map(([, record]) => record)) ? known.map(([id]) => id) : [];
          const unnoted = go.filter((p) => !ids.includes(p.id));
          for (const p of unnoted) {
            ctx.info?.(p.id, { retry: true });
            ctx.update(p.id, 'error', NOT_NOTED);
            ctx.log(NOT_NOTED, { key: p.id, level: 'error' });
          }
          if (save) {
            const r = await each(ctx, ids, async (id) => {
              const fresh = await ads.getProfile(id);
              if (!fresh) throw new RowError('Không còn trong danh sách AdsPower');
              if ((await ads.getActive(id)).active) throw new RowError('Profile đang mở: không xóa');
              ctx.update(id, 'working', 'lưu dữ liệu rồi xóa');
              let saved;
              let sent = false;
              try {
                saved = await toolOpen(id, () => {
                  sent = true;
                  ctx.sent?.([id]); // retire ends in the delete: from here a dead server leaves the row unknown
                  return retire(ads, id);
                });
              } catch (err) {
                // Rule 1: a refused retire stops here and is reported; there is no other way to delete.
                if (err.name === 'RetireRefused') {
                  logDetail(err, `xóa ${id} bị từ chối`);
                  throw new RowError('Chưa xóa gì. Profile giữ nguyên');
                }
                if (!sent) throw err;
                return unsure(id, err);
              }
              const { file, bundle } = saved;
              ctx.log(`${path.basename(file)} · ${bundle.cookies.length} cookie${bundle.cache ? ` · dữ liệu ${Math.round(bundle.cache.bytes / 1e6)} MB` : ''}`, { key: id });
              ctx.update(id, 'done', 'Đã xóa · đã lưu dữ liệu');
              gone(ctx, id);
            });
            monitor.tick({ full: true });
            return { failed: r.failed + unnoted.length };
          }
          let failed = unnoted.length;
          const testIds = go.filter((p) => p.isTest && ids.includes(p.id)).map((p) => p.id);
          const realIds = go.filter((p) => !p.isTest && ids.includes(p.id)).map((p) => p.id);
          const t = await each(ctx, testIds, async (id) => {
            const fresh = await ads.getProfile(id);
            if (!fresh) throw new RowError('Không còn trong danh sách AdsPower');
            if (!String(fresh.name ?? '').startsWith(TEST_PREFIX)) throw new RowError('Không phải profile thử');
            if ((await ads.getActive(id)).active) throw new RowError('Profile đang mở: không xóa');
            ctx.update(id, 'working', 'xóa');
            ctx.sent?.([id]);
            try {
              await ads.deleteTestProfiles([id]);
            } catch (err) {
              return unsure(id, err);
            }
            ctx.update(id, 'done', 'Đã xóa');
            gone(ctx, id);
          });
          failed += t.failed;
          if (realIds.length) {
            ctx.checkCancel();
            for (const id of realIds) ctx.update(id, 'working', 'xóa');
            ctx.sent?.(realIds);
            let results = [];
            try {
              results = await ads.trashProfiles(realIds, { account: 'real' });
              for (const id of realIds.filter((x) => !results.some((r) => r.profileId === x))) unsure(id); // no answer for it
            } catch (err) {
              // A ProfileTrashError is thrown before any delete is sent; anything else may have come after one.
              if (err?.name === 'ProfileTrashError') {
                logDetail(err, 'xóa thẳng');
                for (const id of realIds) ctx.update(id, 'error', 'Chưa xóa gì. Thử lại');
                failed += realIds.length;
              } else for (const id of realIds) unsure(id, err);
            }
            for (const res of results) {
              const id = res.profileId;
              if (res.outcome === 'trashed') {
                ctx.update(id, 'done', 'Đã xóa');
                gone(ctx, id);
              } else if (res.outcome === 'unknown') {
                unsure(id);
              } else {
                const text = res.reason === 'PROFILE_OPEN' ? 'Đang mở. Đóng trước.' : res.reason === 'OPEN_STATE_UNKNOWN' ? 'Chưa rõ mở hay chưa' : res.reason === 'NOT_FOUND' ? 'Không còn trong AdsPower' : 'Chưa xóa được';
                ctx.update(id, 'error', text);
                ctx.log(text, { key: id, level: 'error' });
                failed++;
              }
            }
          }
          monitor.tick({ full: true });
          return { failed };
        },
      });
    },
  };
  return api;
}
