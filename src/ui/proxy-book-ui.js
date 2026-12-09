// The dashboard's one door to the proxy book of src/browser/adspower (proxy-book.js, proxy-input.js): list, add pasted
// proxies, rename (AdsPower's remark), tag (data/proxy-meta.json), create a group, move a profile to another proxy.
// Owner 2026-12-03: «tại đấy sẽ cấu hình proxy, thêm gắn tag proxy phân loại proxy, đặt tên cho nó... luôn tự động gán
// proxy chưa sử dụng cho profile lúc tạo và người dùng chỉnh sau đó nếu cần đổi».
//
// PROXY_BOOK_ON is the single switch (on since the proxy back end passed review, 2026-12-03). Off: every route below
// answers { on: false } or 503 "Chưa dùng được", nothing calls AdsPower, and the page keeps its controls disabled.
// Owner 2026-12-03: «phải hiện rõ thông tin proxy ra», «Hiện cả user proxy»: host, port and the login USER are sent to
// the page, on purpose, in this list only (GET /api/proxy-book and the add answer's list). A password never is; pasted
// text is parsed and dropped inside one request.
// Every sentence a person sees here is at most 6 words; codes, paths and machinery go to the server log only.
// A profile's proxy change is a quick dashboard job, so it shows in Lịch sử like every other change.
import { unhurried } from '../browser/adspower/limiter.js';
import { cleanGroupName, sameGroup } from './group-name.js';
import { LIST_MAX, PROXY_TYPES, languagesForCountry, parseProxyLines } from '../browser/adspower/index.js';
import { CancelledError, HttpError } from './jobs.js';
import { SERVER_ERROR_TEXT, hideLogins, logDetail, learnSecrets } from './error-reply.js';
import { proxyHistory, mailRoot } from './accounts.js';
import { cleanTag, createProxyBatch, isPrivateAddress, lineText, testProfile } from './proxy-batch.js';
import { detectPaste, previewPaste } from './proxy-paste.js';
import { createProxyRemove } from './proxy-remove.js';
import { createProxyHealth } from './proxy-health.js';
import { proxyReach } from './proxy-reach.js';
import { createSwr } from './swr-cache.js';
/** Emails of one root domain (owner 2026-12-08: they may share a proxy). */
const mailMates = (a, b) => Boolean(mailRoot(a)) && mailRoot(a) === mailRoot(b);

export const PROXY_BOOK_ON = true;

/** The one answer that skips wire.js's mask: lines with passwords for the clipboard. Never cached, never logged. */
function sendLines(res, data) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
/**
 * The second answer that skips wire.js's mask (owner 2026-12-04, «dòng 2 là user pass»): the user and the password of the
 * saved proxies, for the "Tài khoản" column of Cài đặt › Proxy ONLY. Never cached, never logged, never in a job or an event.
 */
function sendAccounts(res, data) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
export const OFF_TEXT = 'Chưa dùng được';
const MAX_TEXT = 200_000;

const LOCAL = 'Dùng proxy ngoài máy này';
const NO_COUNTRY = 'Chưa rõ nước: chọn proxy khác';
const CLOSE_FIRST = 'Đóng profile rồi thử lại';

// Every ProxyBookError code of the table in src/browser/adspower/README.md: [status, the page's own sentence]. The
// back end's text is never passed on for a listed code (long, and it may speak of the machinery); each sentence is
// at most 6 words. Line codes are here too: some are also thrown. A code not listed: 400 with the back end's text.
const BOOK_ERRORS = {
  PROXY_LINE_FORMAT: [400, 'Dòng proxy sai dạng'],
  PROXY_LINE_SCHEME: [400, 'Chỉ nhận HTTP và SOCKS5'],
  PROXY_LINE_HOST: [400, 'Sửa địa chỉ proxy'],
  PROXY_LINE_PORT: [400, 'Sửa cổng proxy'],
  PROXY_LINE_AUTH: [400, 'Sai user hoặc mật khẩu'],
  PROXY_LINE_AMBIGUOUS: [400, 'Dòng proxy đọc được hai cách'],
  PROXY_ITEM_INVALID: [400, 'Dòng proxy không hợp lệ'],
  PROXY_NOT_CHECKED: [503, 'Quá giờ kiểm: thử lại'],
  PROXY_LIST_TOO_LONG: [413, `Tối đa ${LIST_MAX} dòng mỗi lần`],
  PROXY_ADDRESS_INVALID: [400, 'Sửa địa chỉ hoặc cổng'],
  PROXY_ADDRESS_LOCAL: [400, LOCAL],
  PROXY_UNREACHABLE: [422, 'Không kết nối được proxy'],
  PROXY_TYPE_UNKNOWN: [422, 'Ghi rõ HTTP hoặc SOCKS5'],
  PROXY_CREATE_FAILED: [502, 'AdsPower chưa lưu được proxy'],
  PROXY_LIST_INVALID: [400, 'Danh sách proxy không hợp lệ'],
  PROXY_NAME_INVALID: [400, 'Tên proxy quá dài hoặc sai'],
  PROXY_NOTE_INVALID: [400, 'Chú thích quá dài hoặc sai'],
  PROXY_TAG_INVALID: [400, 'Tag quá dài hoặc quá nhiều'],
  PROXY_COUNT_INVALID: [400, 'Số lượng proxy không hợp lệ'],
  GROUP_NAME_INVALID: [400, 'Đặt lại tên nhóm'],
  PROXY_SECRET_IN_TEXT: [400, 'Có mật khẩu: đặt chữ khác'],
  PROXY_NOT_FOUND: [404, 'Không thấy proxy này'],
  PROFILE_NOT_FOUND: [404, 'Không thấy profile này'],
  PROFILE_OPEN: [409, CLOSE_FIRST],
  PROXY_IN_USE: [409, 'Proxy đang dùng: chọn cái khác'],
  PROXY_COUNTRY_UNMEASURED: [409, NO_COUNTRY],
  PROXY_FREE_SHORT: [409, 'Thiếu proxy trống: thêm proxy'],
  PROXY_UPDATE_FAILED: [502, 'AdsPower chưa ghi được proxy'],
  PROFILE_PROXY_FAILED: [502, 'AdsPower chưa đổi proxy: thử lại'],
  PROXY_READ_FAILED: [502, 'Chưa đọc được AdsPower: thử lại'],
  PROXY_META_BROKEN: [500, 'Hỏng dữ liệu tag: xem log'],
  PROXY_META_UNWRITABLE: [502, 'Chưa lưu được tag: thử lại'],
};
/** Which known kind of read failure the back end named (it copies nothing else), in the page's words. */
const READ_KINDS = [
  [/quá thời gian/i, 'AdsPower trả lời chậm: thử lại'],
  [/API key/i, 'Kiểm lại API key AdsPower'],
  [/gọi quá nhanh/i, 'AdsPower bận: chờ rồi thử'],
];

// Country and probe errors speak of the machinery: the page gets its own sentence, at most 6 words each.
const COUNTRY_ERRORS = {
  PROXY_NOT_FOUND: [404, 'Không thấy proxy này'],
  PROFILE_NOT_FOUND: [404, 'Không thấy profile này'],
  PROXY_COUNTRY_UNMEASURED: [409, NO_COUNTRY],
  PROXY_COUNTRY_CONFLICT: [409, 'Nước mâu thuẫn: đổi proxy'],
  PROFILE_NO_PROXY: [409, 'Profile này chưa có proxy'],
  PROFILE_HAS_COUNTRY: [409, 'Profile này đã có nước'],
  PROFILE_OPEN: [409, CLOSE_FIRST],
};
/** A temporary profile is left in AdsPower: its id and name are in the server log (actions.js). */
export const CHECK_PROFILES = 'Xem danh sách profile';
const KEPT = [409, CHECK_PROFILES];
const PROBE_ERRORS = {
  PROBE_NOT_OURS: KEPT, PROBE_NAME: KEPT, PROBE_NOT_EMPTY: KEPT, PROBE_WRITTEN: KEPT, PROBE_OPEN_COUNT: KEPT,
  PROBE_OPEN_OPTIONS: KEPT, PROBE_OPEN_FAILED: KEPT, PROBE_OPENED_ELSEWHERE: KEPT,
  PROBE_STILL_OPEN: [502, CHECK_PROFILES],
  PROBE_NOT_FOUND: KEPT,
  PROBE_DELETE_FAILED: [502, CHECK_PROFILES],
  PROBE_NO_SLOT: [409, 'Gói đầy: xóa bớt profile'],
  PROBE_CREATE_FAILED: [502, 'AdsPower lỗi: thử lại sau'],
  PROBE_KEPT: KEPT,
  PROXY_IN_USE: [409, 'Đóng profile đang dùng proxy'],
  PROXY_ADDRESS_LOCAL: [400, LOCAL],
};

/** A kind of proxy the automatic pick never takes: only HTTP and SOCKS5 are given out, a type not stated included. */
export const otherType = (type) => !PROXY_TYPES.includes(String(type ?? '').trim().toLowerCase());

/** The reasons unused proxies are left out of a shortage, each said apart. */
export const unsupportedText = (n) => (n > 0 ? `${n} proxy nước chưa hỗ trợ` : '');
export const otherTypeText = (n) => (n > 0 ? `${n} proxy khác HTTP và SOCKS5` : '');
export const freeShortText = (short, noLanguage = 0, other = 0) => [`Thiếu ${short} proxy trống`, unsupportedText(noLanguage), otherTypeText(other)].filter(Boolean).join('. ');

const httpError = (status, message, err) => Object.assign(new HttpError(status, message), { code: err.code, cause: err });

/**
 * A proxy back-end error (ProxyBookError, ProxyCountryError, ProbeError) as an HttpError with a login-free Vietnamese
 * text; anything else unchanged.
 */
export function bookError(err) {
  if (err?.name === 'ProxyCountryError') return httpError(...(COUNTRY_ERRORS[err.code] ?? [409, NO_COUNTRY]), err);
  if (err?.name === 'ProbeError') {
    logDetail(err, 'proxy: profile tạm'); // its id and name are in the back end's own text
    return httpError(...(PROBE_ERRORS[err.code] ?? [502, NO_COUNTRY]), err);
  }
  if (err?.name !== 'ProxyBookError') return err;
  const [status, sentence] = BOOK_ERRORS[err.code] ?? [400, err.message];
  let text = sentence;
  if (err.code === 'PROXY_FREE_SHORT' && Number.isInteger(err.short)) text = freeShortText(err.short, err.noLanguage, err.otherType);
  else if (err.code === 'PROXY_READ_FAILED') text = READ_KINDS.find(([re]) => re.test(err.message))?.[1] ?? sentence;
  return httpError(status, text, err);
}

/** A saved proxy's protocol as the page writes it: its own, in capitals. Another kind is never shown as HTTP. */
export function protocolName(type) {
  const t = String(type ?? '').trim().toLowerCase();
  return /^[a-z0-9]{1,12}$/.test(t) ? t.toUpperCase() : '';
}

const hostText = (v) => String(v ?? '').split('@').pop().trim(); // never "user:pass@host"
const userText = (v) => (typeof v === 'string' ? v.trim() : ''); // the back end gives null when there is none

/** What the page may see of a saved proxy: everything it needs to tell proxies apart, its login user included
 *  (owner 2026-12-03: «Hiện cả user proxy»); never a password. */
export const publicProxy = (p) => {
  hideLogins([userText(p.user)]); // the user goes to this list only: masked in anything logged
  const appTags = Array.isArray(p.appTags) ? p.appTags.map(String) : [];
  return {
    proxyId: String(p.proxyId), name: String(p.name ?? ''), type: protocolName(p.type), country: p.country ?? null,
    host: hostText(p.host), port: String(p.port ?? ''), user: userText(p.user), exitIp: p.exitIp ? String(p.exitIp) : null,
    otherType: otherType(p.type), // saved, but never given out automatically nor offered in "Đổi proxy"
    unsupported: Boolean(p.country) && !languagesForCountry(p.country), // known country, no language list: never handed out
    tags: Array.isArray(p.tags) ? p.tags.map(String) : [], appTags, // AdsPower's own tags: read only
    note: typeof p.note === 'string' ? p.note : '',
    profiles: (Array.isArray(p.profiles) ? p.profiles : []).map((x) => ({ id: String(x.profileId ?? ''), no: String(x.no ?? ''), name: String(x.name ?? '') })),
    usedBy: Number(p.usedBy) || 0, test: Boolean(p.test),
  };
};

const idOf = (v, what) => {
  const s = String(v ?? '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(s)) throw new HttpError(400, `${what} không hợp lệ`);
  return s;
};

/**
 * @param {object} deps
 * @param {object} deps.ads  AdsPower (or a stand-in with the same methods)
 * @param {import('./jobs.js').JobManager} deps.jobs
 * @param {{profile:(id:string)=>object|null, tick:(o:object)=>Promise<any>}} deps.monitor
 * @param {{byProfile:(id:string)=>object|null, setProxy:(email:string, proxyId:string)=>any, all?:()=>object[], removed?:()=>object[]}} [deps.store]  the vault
 * @param {(ids:string[], known:object[])=>Promise<{id:string}>} [deps.check]  start the job that finds the country of new proxies (known: their rows as just read)
 * @param {object} [deps.db]  local-db.js: the copy of the list is also kept there (public columns, no password) and read at start
 * @param {() => void} [deps.onWrite]  a write that can change the countries of the proxies happened (their copy is old)
 * @param {boolean} [deps.on]  the switch (tests turn it on with a stand-in ads)
 * @param {(text:string)=>object[]} [deps.parse]
 */
export function createProxyBookUi({ ads, jobs, monitor, store = null, check = null, measure = null, reachOf = undefined, rereadMs = undefined, on = PROXY_BOOK_ON, parse = parseProxyLines, detect = undefined, health = createProxyHealth({ reach: reachOf ?? proxyReach, gapMs: 0 }), planMs = undefined, onWrite = () => {}, db = null, now = Date.now, shelf = null }) {
  const need = () => {
    if (!on) throw new HttpError(503, OFF_TEXT);
  };
  const call = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      throw bookError(err);
    }
  };

  /** Another account that keeps this proxy (its profile may be in the bin, where AdsPower does not count it). */
  const holder = (proxyId, profileId) => (store?.all?.() ?? []).find((a) => String(a.proxyId ?? '') === proxyId && a.profileId !== profileId
    && !mailMates(a.email, emailOf(profileId))) ?? null;
  // Owner 2026-12-08: a profile may join a proxy that only profiles of its email's root domain use.
  const emailOf = (id) => store?.byProfile?.(id)?.email ?? (monitor?.profile?.(id) && monitor.emailFor ? monitor.emailFor(monitor.profile(id)) : '');
  const mayShare = (profileId, otherIds) => {
    const mine = emailOf(profileId);
    return Boolean(mailRoot(mine)) && otherIds.every((id) => mailMates(mine, emailOf(id)));
  };

  const batch = createProxyBatch({ ads, jobs, monitor, store, measure, reachOf, health, rereadMs, planMs, parse, call });
  const removeProxies = createProxyRemove({ ads, jobs, store, call });

  /** The rules the automatic pick has and the back end cannot know: test/real, and a proxy waiting to be changed. */
  async function refuseTarget(proxyId, profile) {
    if (!store?.all) return;
    const list = await ads.listProxies();
    const view = list.find((x) => String(x.proxyId) === proxyId);
    if (!view) return; // the back end says it does not exist
    if (otherType(view.type)) throw new HttpError(409, 'Chọn proxy HTTP hoặc SOCKS5');
    if (Boolean(view.test) !== testProfile(profile)) throw new HttpError(409, view.test ? 'Proxy thử: chỉ cho TEST' : 'TEST: chỉ dùng proxy thử');
    const history = proxyHistory(list.map((x) => ({ id: String(x.proxyId), host: x.host, port: x.port })), store.removed?.() ?? []);
    if (history.get(proxyId)?.needsChange) throw new HttpError(409, 'Proxy chờ đổi: chọn khác');
  }

  // The list is built from AdsPower list commands (1 request a second): a copy of the public answer (no password in it)
  // is served at once and renewed in the background; every write below makes it stale (invalidate).
  const persisted = db && on ? {
    seed: (() => {
      try {
        const at = db.source('proxies')?.fetchedAt;
        const meta = db.kvGet('proxy-tags');
        const proxies = db.readProxies();
        return at && meta ? { value: { on: true, proxies, tags: meta.value.tags, maxLines: meta.value.maxLines }, at } : null;
      } catch {
        return null;
      }
    })(),
    onBuilt: (value, at) => {
      try {
        db.transaction(() => {
          db.syncProxies(value.proxies, at);
          db.kvSet('proxy-tags', { tags: value.tags, maxLines: value.maxLines }, at);
          db.markOk('proxies', null, at);
        });
      } catch (err) {
        console.error(`[ui] bộ nhớ cục bộ (proxy): ${String(err.message).slice(0, 120)}`);
      }
    },
    onFailed: (err) => { try { db.markFail('proxies', err?.code ?? err?.name ?? 'error'); } catch { /* nothing to add */ } },
  } : {};
  const book = createSwr(() => call(async () => {
    const proxies = await ads.listProxies();
    const tags = await ads.proxyTags();
    // reach: a test of this server found it down lately ('lost' | 'auth'); the page does not count it as free.
    const view = (p) => {
      const down = health.down(p);
      const kept = health.stored?.(p); // the last test, kept (proxy-health.js): the page shows it without asking again
      return { ...publicProxy(p), ...(down ? { reach: down } : {}), ...(kept ? { health: kept.kind, checkedAt: kept.at, ...(kept.valid ? {} : { healthOld: true }) } : {}) };
    };
    return { on: true, proxies: proxies.map(view), tags: tags.map(String), maxLines: LIST_MAX };
  }), { staleMs: 15_000, now, ...persisted });

  /** The one question of proxy-shelf.js rides on every list answer until it is answered: `syncAsk`. */
  const asked = (value) => (shelf && value?.on && !shelf.state().asked ? { ...value, syncAsk: true } : value);

  // A job that ends (a country found, a proxy changed, a profile created) makes the copy old: hooked here, so no host forgets it.
  if (jobs && typeof jobs === 'object') {
    const before = jobs.onEnded;
    jobs.onEnded = (job) => { before?.(job); book.invalidate(); onWrite(); };
  }

  /**
   * The list an add answers with, without waiting for AdsPower to be read again (owner 2026-12-08: the dialog showed
   * "Đang thêm" ~45 s, 41.6 s of it re-reading the list): the copy, with every line just saved put in from what the save
   * said. The full re-read runs behind (one build at a time, same rate limit); the page asks for it again as before.
   * No copy yet (first start): the fresh list, as before.
   */
  async function afterAdd(results, list, tag) {
    book.invalidate();
    onWrite();
    const copy = book.peek();
    if (!copy) return asked(await book.fresh());
    unhurried(() => book.fresh()).catch(() => {}); // behind: a failure is the next read's to tell
    const testIds = new Set((ads.cfg?.testProxyIds ?? []).map(String));
    const proxies = [...(copy.value.proxies ?? [])];
    for (const r of results) {
      if (r.error) continue;
      const id = String(r.proxyId);
      const at = proxies.findIndex((p) => p.proxyId === id);
      const pasted = list.find((x) => x.line === r.line)?.proxy ?? {};
      if (at >= 0) {
        if (r.updated && pasted.user) proxies[at] = { ...proxies[at], user: publicProxy({ proxyId: id, user: pasted.user }).user };
        if (tag && !proxies[at].tags.includes(tag)) proxies[at] = { ...proxies[at], tags: [...proxies[at].tags, tag] };
        continue;
      }
      proxies.push(publicProxy({ proxyId: id, type: r.type, host: r.host ?? pasted.host, port: r.port ?? pasted.port, user: pasted.user ?? '', tags: tag ? [tag] : [], test: testIds.has(id) }));
    }
    const tags = tag && !(copy.value.tags ?? []).includes(tag) ? [...(copy.value.tags ?? []), tag].sort() : copy.value.tags;
    return asked({ ...copy.value, proxies, tags });
  }

  const api = {
    on,
    /** The list as it is now (after a write: waits for a build that began after it). */
    async list() {
      if (!on) return { on: false };
      book.invalidate();
      return asked(await book.fresh());
    },
    /** The list at once from the copy: `stale` says a newer one is being built (ask again soon), `age` in ms. */
    async cachedList() {
      if (!on) return { on: false };
      const { value, stale, age } = await book.serve();
      // refreshError: the last rebuild failed (AdsPower closed): the copy is old and could not be renewed.
      return stale || book.error ? { ...asked(value), ...(stale ? { stale: true, age } : {}), ...(book.error ? { refreshError: true } : {}) } : asked(value);
    },
    /** The list built after now: what the page asks for when it knows something changed (a job ended, a write). */
    async freshList() { return api.list(); },
    /** A write happened elsewhere (a profile created, a proxy changed by a job): the copy is old from now on. */
    invalidate() { book.invalidate(); onWrite(); },
    /** Build the first copy now (at start): a failure is not an error. */
    warm() { return on ? book.warm() : Promise.resolve(false); },
    get builds() { return book.builds; },

    /**
     * Pasted lines -> one result per line: { line, proxyId, type, existed, updated? } or { line, error } (no login). A new proxy
     * whose country is not known yet gets a job (`job`) that finds it; `countryError` (2-4 words) when it cannot start.
     */
    async add({ text, tag: rawTag } = {}) {
      need();
      const tag = rawTag === undefined || rawTag === '' ? '' : cleanTag(rawTag); // refused before anything is saved
      if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'Chưa dán proxy');
      if (text.length > MAX_TEXT) throw new HttpError(413, 'Dán ít dòng hơn');
      // A private-network address is refused line by line, like the other lines that cannot be saved.
      const list = parse(text).map((x) => (x.proxy && isPrivateAddress(x.proxy.host) ? { line: x.line, error: { code: 'PROXY_ADDRESS_LOCAL', message: '' } } : x));
      learnSecrets(parse(text)); // what was just pasted never comes back in any text
      if (list.length > LIST_MAX) throw new HttpError(...BOOK_ERRORS.PROXY_LIST_TOO_LONG);
      if (tag && list.some((x) => x.proxy?.pass && tag.toLowerCase().includes(x.proxy.pass.toLowerCase()))) throw new HttpError(...BOOK_ERRORS.PROXY_SECRET_IN_TEXT);
      const t0 = Date.now();
      const lap = (what) => console.log(`[ui] thêm proxy, ${what}: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      const results = await call(() => ads.addProxies(list));
      lap('lưu'); 
      const saved = [...new Set(results.filter((r) => !r.error).map((r) => String(r.proxyId)))];
      shelf?.show(saved); // pasted again: back on the dashboard's list
      let tagError = '';
      if (tag && saved.length) {
        try {
          const done = await batch.tagMany({ proxyIds: saved, add: tag });
          const missed = done.results.filter((r) => !r.ok).length;
          if (missed) tagError = `${missed} proxy chưa gắn tag`;
        } catch (err) {
          if (!(err instanceof HttpError)) logDetail(err, 'gắn tag proxy mới');
          tagError = err instanceof HttpError ? err.message : 'Chưa gắn được tag';
        }
      }
      const view = await afterAdd(results, list, tagError ? '' : tag);
      lap('trả lời');
      const known = new Set((view.proxies ?? []).filter((p) => p.country).map((p) => p.proxyId));
      const unread = [...new Set(results.filter((r) => !r.error && !known.has(String(r.proxyId))).map((r) => String(r.proxyId)))];
      const out = {
        results: results.map((r) => (r.error
          ? { line: r.line, error: lineText(r.line, r.error) }
          : { line: r.line, proxyId: String(r.proxyId), type: protocolName(r.type), existed: Boolean(r.existed), ...(r.updated ? { updated: true } : {}) })),
        ...view,
        ...(tagError ? { tagError } : {}),
      };
      if (unread.length && check) {
        try {
          out.job = (await check(unread, (view.proxies ?? []).filter((p) => unread.includes(String(p.proxyId))))).id;
        } catch (err) {
          // The proxies are saved: only their country is missing. A full plan is the one cause a person can act on.
          if (!(err instanceof HttpError)) logDetail(err, 'thêm proxy');
          out.countryError = /^Không đủ chỗ/.test(err.message) ? 'Gói đã đầy' : 'Chưa rõ nước';
        }
      }
      return out;
    },

    /** The lines of a paste read into fields (nothing saved, no password in the answer). */
    preview({ text } = {}) {
      need();
      return previewPaste(text, parse);
    },

    /** The protocol of the pasted lines that name none. */
    async detect({ text } = {}) {
      need();
      return detectPaste(ads, text, { parse, ...(detect ? { detect } : {}) });
    },

    async rename({ proxyId, name } = {}) {
      need();
      const out = await call(() => ads.renameProxy(idOf(proxyId, 'Mã proxy'), typeof name === 'string' ? name : null));
      return { proxyId: String(out.proxyId), name: String(out.name) };
    },

    async tags({ proxyId, tags } = {}) {
      need();
      const out = await call(() => ads.setProxyTags(idOf(proxyId, 'Mã proxy'), tags));
      return { proxyId: String(out.proxyId), tags: out.tags.map(String) };
    },

    /** The person's own note on a proxy (kept by this tool); '' removes it. */
    async note({ proxyId, note } = {}) {
      need();
      const out = await call(() => ads.setProxyNote(idOf(proxyId, 'Mã proxy'), typeof note === 'string' ? note : null));
      return { proxyId: String(out.proxyId), note: String(out.note) };
    },

    /** Delete the ticked proxies from AdsPower, as a job (proxy-remove.js). No route reaches it since 2026-12-06 ("hide"). */
    async remove(body = {}) {
      need();
      return removeProxies(body);
    },

    /**
     * "Xóa" of Cài đặt › Proxy (owner 2026-12-06): off the dashboard's list only, AdsPower is not called. A test proxy
     * stays (the TEST profiles take theirs from it). -> { hidden, kept }.
     */
    async hide({ proxyIds } = {}) {
      need();
      if (!shelf) throw new HttpError(503, OFF_TEXT);
      if (!Array.isArray(proxyIds) || !proxyIds.length || proxyIds.length > 1000) throw new HttpError(400, 'Danh sách proxy không hợp lệ');
      const ids = [...new Set(proxyIds.map((id) => idOf(id, 'Mã proxy')))];
      const views = await call(() => ads.listProxies());
      const test = new Set(views.filter((v) => v.test).map((v) => String(v.proxyId)));
      const go = ids.filter((id) => !test.has(id));
      shelf.hide(go);
      return { hidden: go.length, kept: ids.length - go.length };
    },

    /** The one question answered: { sync: true } keeps every AdsPower proxy on the list, false takes them all off. */
    async sync({ sync } = {}) {
      need();
      if (!shelf) throw new HttpError(503, OFF_TEXT);
      if (typeof sync !== 'boolean') throw new HttpError(400, 'Chưa chọn');
      const ids = sync ? [] : (await call(() => ads.listProxies())).map((v) => String(v.proxyId));
      if (!shelf.decide(sync, ids)) throw new HttpError(409, 'Đã chọn rồi');
      return api.list();
    },

    async changeMany(body = {}) {
      need();
      const out = await batch.changeMany(body);
      return out.job ? { job: jobs.summary(out.job) } : out;
    },

    /** One tag on or off many proxies, then the fresh list. */
    async tagMany(body = {}) {
      need();
      const out = await batch.tagMany(body);
      return { ...out, ...(await api.list()) };
    },

    reach(body = {}) {
      need();
      return batch.reachAll(body);
    },

    /**
     * The lines of saved proxies for the page's "Sao chép" button, passwords in (owner 2026-12-04, «Đủ cả mật khẩu»).
     * The ONE answer that holds a proxy password: it leaves through sendLines (no mask), is never logged, stored or
     * sent to any other channel. Only "chép N proxy" is written to the log.
     */
    async lines(body = {}) {
      need();
      if (!Array.isArray(body?.proxyIds)) throw new HttpError(400, 'Danh sách proxy không hợp lệ');
      const out = await ads.proxyLines(body.proxyIds);
      console.log(`chép ${out.filter((x) => x.line).length} proxy`);
      return { lines: out };
    },

    async group({ name } = {}) {
      need();
      const clean = cleanGroupName(name);
      const hit = clean ? sameGroup(monitor?.groups, clean) : null;
      if (hit) return { groupId: String(hit.id), created: false };
      const out = await call(() => ads.createGroup(clean));
      await Promise.resolve(monitor.tick?.({ full: true })).catch(() => {}); // the new group shows in the next list
      return { groupId: String(out.group_id), created: Boolean(out.created) };
    },

    /** Move one closed profile to an unused saved proxy, as a quick job (Lịch sử). A new country needs the latch. */
    change({ profileId, proxyId, acceptCountryChange = false } = {}) {
      need();
      const pid = idOf(profileId, 'Mã profile');
      const target = idOf(proxyId, 'Mã proxy');
      const p = monitor.profile(pid);
      if (!p) throw new HttpError(404, 'Không thấy profile này');
      const label = p.name || `Profile ${p.no ?? pid}`;
      const kept = holder(target, pid);
      if (kept) throw new HttpError(409, `Proxy đang dành cho ${kept.email}`);
      return jobs.create({
        kind: 'change-proxy',
        lane: 'quick',
        title: `Đổi proxy · ${label}`,
        items: [{ key: pid, label }],
        claims: [pid],
        run: async (ctx) => {
          try {
            ctx.update(pid, 'working');
            await call(() => refuseTarget(target, p));
            const r = await call(() => ads.changeProfileProxy(pid, target, { acceptCountryChange: acceptCountryChange === true, mayShare }));
            if (!r.changed && r.warning) {
              ctx.update(pid, 'error', `Khác nước ${r.warning.to}: chưa đổi`);
              return r;
            }
            // The email on this profile now holds the new proxy: its old one is free again for the automatic pick.
            const acc = r.changed ? store?.byProfile(pid) : null;
            if (acc) store.setProxy(acc.email, target);
            ctx.update(pid, 'done', r.changed ? `Đã đổi proxy${r.warning ? ` (nước ${r.warning.to})` : ''}` : 'Đang dùng sẵn proxy này');
            await Promise.resolve(monitor.tick?.({ full: true })).catch(() => {});
            return { changed: r.changed };
          } catch (err) {
            // The job shows its error text on the page: only one written for it.
            if (err instanceof HttpError || err instanceof CancelledError) throw err;
            logDetail(err, 'đổi proxy');
            throw new Error(SERVER_ERROR_TEXT);
          }
        },
      });
    },

    /**
     * The login of saved proxies for the account column: [{ proxyId, user, password }]. Read back from the same lines the
     * copy button makes (proxyLines), so the back end stays the one place a password leaves; a proxy with no line form
     * (not-found, unrepresentable) comes back with no password.
     */
    async accounts(body = {}) {
      need();
      if (!Array.isArray(body?.proxyIds) || body.proxyIds.length > LIST_MAX) throw new HttpError(400, 'Danh sách proxy không hợp lệ');
      const out = await call(() => ads.proxyLines(body.proxyIds));
      return {
        accounts: out.map((x) => {
          const got = x.line ? parse(x.line)[0]?.proxy : null;
          return { proxyId: String(x.proxyId), user: got?.user ?? '', password: got?.pass ?? '' };
        }),
      };
    },

    /** { binUnknown }: the profiles in the AdsPower bin whose proxy no book knows (null: could not be read). Writes nothing. */
    async binUnknown() {
      need();
      return removeProxies.binUnknown();
    },

    /** Routes under /api/proxy-book. true when handled. */
    async handle(req, res, url, { readJson, sendJson }) {
      const { pathname } = url;
      if (!pathname.startsWith('/api/proxy-book')) return false;
      const post = (name) => req.method === 'POST' && pathname === `/api/proxy-book/${name}`;
      // A write: the copy is stale before it (a build that began earlier must not count) and again after it.
      const writes = req.method === 'POST' && !['preview', 'detect', 'reach', 'lines', 'accounts'].some((n) => pathname === `/api/proxy-book/${n}`);
      if (writes) { book.invalidate(); onWrite(); }
      if (req.method === 'GET' && pathname === '/api/proxy-book/bin-unknown') sendJson(res, 200, await api.binUnknown());
      else if (req.method === 'GET' && pathname === '/api/proxy-book') sendJson(res, 200, url.searchParams.has('fresh') ? await api.freshList() : await api.cachedList());
      else if (post('add')) sendJson(res, 200, await api.add(await readJson(req)));
      else if (post('preview')) sendJson(res, 200, api.preview(await readJson(req)));
      else if (post('detect')) sendJson(res, 200, await api.detect(await readJson(req)));
      else if (post('rename')) sendJson(res, 200, await api.rename(await readJson(req)));
      else if (post('note')) sendJson(res, 200, await api.note(await readJson(req)));
      // POST delete (AdsPower) is gone since 2026-12-06: «xoá ở đây chỉ là xoá trên web này thôi»; the page sends hide.
      else if (post('hide')) sendJson(res, 200, await api.hide(await readJson(req)));
      else if (post('sync')) sendJson(res, 200, await api.sync(await readJson(req)));
      else if (post('tags')) sendJson(res, 200, await api.tags(await readJson(req)));
      else if (post('reach')) {
        sendJson(res, 200, await api.reach(await readJson(req)));
      } else if (post('tags-many')) sendJson(res, 200, await api.tagMany(await readJson(req)));
      else if (post('change-many')) {
        const out = await api.changeMany(await readJson(req));
        sendJson(res, out.job ? 202 : 200, out);
      }
      else if (post('lines')) sendLines(res, await api.lines(await readJson(req)));
      else if (post('accounts')) sendAccounts(res, await api.accounts(await readJson(req)));
      else if (post('group')) sendJson(res, 200, await api.group(await readJson(req)));
      else if (post('change')) sendJson(res, 202, { job: jobs.summary(api.change(await readJson(req))) });
      else throw new HttpError(404, 'Không có API này');
      if (writes) { book.invalidate(); onWrite(); }
      return true;
    },
  };
  return api;
}
