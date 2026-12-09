// Proxies for many things at once (owner 2026-12-04: «proxy cũng nên cho thao tác hàng loạt chứ đừng để chọn tay, tôi
// làm cái này đê tự động hoá»). One choice for a whole batch: automatic, by tag, or a pasted list handed out in order.
//   · readList / checkList: a pasted list, refused as a whole before anything is written.
//   · saveList: that list saved into the proxy book and its countries found, inside the job that needs them.
//   · changeMany: "Đổi proxy" for the ticked profiles, up to CHANGE_MAX of them written by one changeProfileProxies.
//   · tagMany: one tag put on or taken off many saved proxies.
// A pasted line holds a password: it lives in the request and in the closure of its job, never in a job field, a log
// or an answer, and the list is emptied once used (or when its job ends without using it). Every sentence a person sees here is at most 6 words and names no proxy by "#N".
import net from 'node:net';
import { CHANGE_MAX, LIST_MAX, TAG_MAX, TAGS_MAX, isLocalAddress, languagesForCountry, parseProxyLines } from '../browser/adspower/index.js';
import { CancelledError, HttpError, RowError } from './jobs.js';
import { SERVER_ERROR_TEXT, learnSecrets, logDetail } from './error-reply.js';
import { isTestEmail, proxyHistory, savedProxies } from './accounts.js';
import { proxyReach } from './proxy-reach.js';
import crypto from 'node:crypto';
import { DOWN, FORCE_MAX, createProxyHealth, reachKind } from './proxy-health.js';

/** Profiles, proxies or pasted lines one batch takes. */
export const BATCH_MAX = LIST_MAX;
export const MAX_TEXT = 200_000;
export const WAYS = ['auto', 'tag', 'list'];
/** Proxies tried for a connection side by side. */
const REACH_AT_ONCE = 5;
/** How long the question of a batch may spend testing connections: no new test starts after it, and the job tests the
 *  rest. The page gives the request 120 s. */
export const PLAN_REACH_MS = 20_000;
/** On top of that, the longest the question waits for tests already started (or queued behind others). */
const PLAN_REACH_SLACK_MS = 10_000;
/** The whole first request, AdsPower's lists included: past it, a short refusal and no job. The page waits 120 s. */
export const REQUEST_MS = 90_000;
export const SLOW_TEXT = 'AdsPower chậm: thử lại';
/** The row of a change whose outcome nobody knows. */
export const UNKNOWN_TEXT = 'Chưa rõ';
// Why changeProfileProxies left a row as it was, at most 6 words. PROFILE_PROXY_UNVERIFIED is not here: UNKNOWN_TEXT.
export const CHANGE_TEXT = {
  PROFILE_NOT_FOUND: 'Không thấy profile này',
  PROXY_NOT_FOUND: 'Không thấy proxy này',
  PROFILE_OPEN: 'Đóng profile rồi thử lại',
  PROXY_IN_USE: 'Proxy đang dùng: chọn cái khác',
  PROXY_COUNTRY_UNMEASURED: 'Chưa rõ nước proxy',
  PROXY_READ_FAILED: 'Chưa đọc được AdsPower: thử lại',
  PROFILE_PROXY_FAILED: 'AdsPower chưa đổi proxy',
  PROFILE_STATE_UNREADABLE: 'Chưa kiểm được: thử lại',
  DUPLICATE_PROFILE: 'Profile bị trùng: chưa đổi',
  DUPLICATE_PROXY: 'Proxy bị trùng: chưa đổi',
};
/** Nothing was written and the same change may simply be asked again. */
const RETRYABLE = new Set(['PROFILE_STATE_UNREADABLE', 'PROXY_READ_FAILED']);
const TAG_ROW_TEXT = { 'not-found': 'Proxy không còn nữa', 'too-many-tags': `Tối đa ${TAGS_MAX} tag mỗi proxy` };
/** Empty a pasted list once nothing needs it: its lines hold passwords. */
export const forgetList = (list) => {
  if (Array.isArray(list)) list.splice(0);
};
/** A country question is answered with the code that came with it, once, within this time. */
const CONFIRM_MS = 10 * 60_000;

// One pasted line's refusal, 2-4 words (the line number goes in front).
export const LINE_TEXT = {
  PROXY_LINE_FORMAT: 'sai dạng',
  PROXY_LINE_SCHEME: 'chỉ HTTP, SOCKS5',
  PROXY_LINE_HOST: 'sai địa chỉ',
  PROXY_LINE_PORT: 'sai cổng',
  PROXY_LINE_AUTH: 'sai user, mật khẩu',
  PROXY_LINE_AMBIGUOUS: 'đọc được hai cách',
  PROXY_ITEM_INVALID: 'dòng không hợp lệ',
  PROXY_ADDRESS_INVALID: 'sai địa chỉ',
  PROXY_ADDRESS_LOCAL: 'địa chỉ máy này',
  PROXY_TYPE_UNKNOWN: 'không rõ giao thức',
  PROXY_UNREACHABLE: 'không kết nối được',
  PROXY_NOT_CHECKED: 'quá giờ, dán lại',
  PROXY_CREATE_FAILED: 'AdsPower chưa lưu',
  PROXY_UPDATE_FAILED: 'AdsPower chưa cập nhật',
};
export const lineText = (line, error) => `Dòng ${line}: ${LINE_TEXT[error?.code] ?? 'không thêm được'}`;

/**
 * A profile that takes test proxies only. Wider than "may be deleted directly" (isTest): every name that starts with
 * TEST, and an email that starts with it in any case, as such a profile is created on a test proxy.
 */
export const testProfile = (p) => Boolean(p.isTest) || String(p.name).startsWith('TEST') || (String(p.name).includes('@') && isTestEmail(p.name));

/** One tag as a person typed it, refused before anything is read or written. */
export function cleanTag(raw) {
  const tag = typeof raw === 'string' ? raw.trim() : '';
  if (!tag) throw new HttpError(400, 'Chưa có tag');
  if (tag.length > TAG_MAX || /[\u0000-\u001f\u007f]/.test(tag)) throw new HttpError(400, `Tag tối đa ${TAG_MAX} ký tự`);
  return tag;
}

/** A host as the network would read it: "0x7f000001" and "2130706433" are 127.0.0.1, "::ffff:10.0.0.1" is 10.0.0.1. */
export function canonicalHost(host) {
  const raw = String(host ?? '').trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
  let out = raw;
  try {
    out = new URL(`http://${raw.includes(':') ? `[${raw}]` : raw}`).hostname.replace(/^\[(.*)\]$/, '$1').replace(/\.$/, '');
  } catch {
    return raw;
  }
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(out);
  if (!mapped) return out;
  const [high, low] = [parseInt(mapped[1], 16), parseInt(mapped[2], 16)];
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}
/** localhost under any of its names (RFC 6761 gives the whole .localhost tree to this machine). */
const LOCAL_NAME = /^(.*\.)?localhost$|^localhost\.localdomain$|^(ip6-)?(localhost|loopback)6?(\.localdomain6?)?$/;
const thisMachine = (host) => {
  const c = canonicalHost(host);
  return LOCAL_NAME.test(c) || isLocalAddress(c);
};

/**
 * An address of a private network (10, 100.64/10, 172.16-31, 192.168, link-local, fc/fd, fec0/10), however it is
 * written, or this machine by name or written another way than usual: not a proxy to browse through.
 */
export function isPrivateAddress(host) {
  const c = canonicalHost(host);
  if (net.isIPv4(c) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(c)) return true;
  if (net.isIPv6(c) && /^(f[cd][0-9a-f]{2}|fe[89a-f][0-9a-f]):/.test(c)) return true;
  if (LOCAL_NAME.test(c)) return true;
  return c !== String(host ?? '').trim().toLowerCase().replace(/^\[(.*)\]$/, '$1') && thisMachine(c);
}

const lower = (v) => String(v ?? '').split('@').pop().trim().toLowerCase();
const keyOf = (host, port, user) => JSON.stringify([lower(host), String(port ?? ''), String(user ?? '')]);
/** The saved proxy a pasted line names: same host, port and login user; undefined when it is a new one. */
export const savedOf = (item, views) => views.find((v) => keyOf(v.host, v.port, v.user) === keyOf(item.proxy.host, item.proxy.port, item.proxy.user));

/**
 * A pasted list -> parseProxyLines items, or a refusal of the whole paste: empty, too long, a line that does not read,
 * the same proxy twice, an address of this machine. Nothing has been read from or written to AdsPower yet.
 */
export function readList(text, parse = parseProxyLines) {
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'Chưa dán proxy');
  if (text.length > MAX_TEXT) throw new HttpError(413, 'Dán ít dòng hơn');
  const list = parse(text);
  learnSecrets(list); // what was just pasted never comes back in any text
  if (!list.length) throw new HttpError(400, 'Chưa dán proxy');
  if (list.length > BATCH_MAX) throw new HttpError(413, `Tối đa ${BATCH_MAX} dòng mỗi lần`);
  const bad = list.find((x) => x.error);
  if (bad) throw new HttpError(400, lineText(bad.line, bad.error));
  const seen = new Map();
  for (const item of list) {
    const { host, port, user } = item.proxy;
    if (thisMachine(lower(host))) throw new HttpError(400, `Dòng ${item.line}: địa chỉ máy này`);
    if (isPrivateAddress(host)) throw new HttpError(400, `Dòng ${item.line}: địa chỉ nội bộ`);
    const key = keyOf(host, port, user);
    if (seen.has(key)) throw new HttpError(400, `Dòng ${item.line} trùng dòng ${seen.get(key)}`);
    seen.set(key, item.line);
  }
  return list;
}

/** Saved proxies waiting to be changed (they ran a removed account) and those some account holds. */
export function heldBack(views, store, health = null) {
  const history = proxyHistory(views.map((x) => ({ id: String(x.proxyId), host: x.host, port: x.port })), store?.removed?.() ?? []);
  const waiting = new Set([...history].filter(([, h]) => h.needsChange).map(([id]) => String(id)));
  const holders = new Map((store?.all?.() ?? []).filter((a) => a.proxyId).map((a) => [String(a.proxyId), a]));
  const down = new Set(health ? (health.recentDownIds ?? health.downIds)(views) : []); // did not connect lately (a failure older than RETEST_AFTER_MS is not believed: it is tested when used)
  return { waiting, holders, down };
}

const otherKind = (v) => !['http', 'socks5'].includes(String(v?.type ?? '').toLowerCase());

/** May the automatic pick give this saved proxy to a profile of this kind? */
export const freeView = (v, { test, tag = '' }, back) => v.usedBy === 0 && !otherKind(v) && Boolean(languagesForCountry(v.country)) && Boolean(v.test) === Boolean(test)
  && !back.waiting.has(String(v.proxyId)) && !back.holders.has(String(v.proxyId)) && !back.down?.has(String(v.proxyId)) && (!tag || v.tags.includes(tag));

/** One of each endpoint: two saved entries of one host, port and user are one proxy. */
export function distinct(views) {
  const seen = new Set();
  return views.filter((v) => {
    const key = keyOf(v.host, v.port, v.user);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * May line `item` go to the row it was dealt to? Throws the refusal of the whole batch. row: {test, email?, profileId?}.
 * A new line is never a test proxy (those are named in .env), so a TEST row only takes a saved test proxy.
 */
// mayShare(saved, row): may the row share a proxy in use (owner 2026-12-10: yes, always by default; the page warns over the limit).
export function checkLine(item, row, views, back, mayShare = () => true) { // owner 2026-12-10: in use is never a refusal
  const saved = savedOf(item, views);
  const no = (text) => new HttpError(409, `Dòng ${item.line}: ${text}`);
  if (!saved) {
    if (row.test) throw no('TEST cần proxy thử');
    return null;
  }
  const id = String(saved.proxyId);
  if (otherKind(saved)) throw no('loại proxy không dùng');
  if (Boolean(saved.test) !== Boolean(row.test)) throw no(row.test ? 'TEST cần proxy thử' : 'proxy chỉ cho TEST');
  if (back.waiting.has(id)) throw no('proxy đang chờ đổi');
  const own = (a) => (row.email && a.email === row.email) || (row.profileId && a.profileId === row.profileId);
  const holder = back.holders.get(id);
  if (holder && !own(holder) && !mayShare(saved, row)) throw no('proxy đã dành sẵn');
  if (saved.usedBy > 0 && !saved.profiles?.some((p) => p.profileId === row.profileId) && !mayShare(saved, row)) throw no('proxy đang dùng');
  return saved;
}

/**
 * Save a checked list into the book and find the countries still missing. Never throws for one line.
 * @returns {Promise<Map<number, {proxyId:string}|{error:string}>>} by the position in the list
 */
export async function saveList(ads, list, { ctx, measure }) {
  const results = await ads.addProxies(list);
  const out = new Map(results.map((r, i) => [i, r.error ? { error: lineText(r.line, r.error) } : { proxyId: String(r.proxyId) }]));
  const ids = [...new Set([...out.values()].map((x) => x.proxyId).filter(Boolean))];
  const known = new Set((await ads.listProxies()).filter((p) => p.country).map((p) => String(p.proxyId)));
  const unread = ids.filter((id) => !known.has(id));
  if (unread.length && measure) await measure(ctx, unread);
  return out;
}

const idList = (raw, what) => {
  if (!Array.isArray(raw) || !raw.length) throw new HttpError(400, `Chưa chọn ${what}`);
  if (raw.length > BATCH_MAX) throw new HttpError(413, `Tối đa ${BATCH_MAX} ${what} mỗi lần`);
  const ids = raw.map((x) => (typeof x === 'string' || typeof x === 'number' ? String(x) : ''));
  if (ids.some((x) => !/^[A-Za-z0-9_-]{1,64}$/.test(x))) throw new HttpError(400, 'Danh sách chọn không hợp lệ');
  if (new Set(ids).size !== ids.length) throw new HttpError(400, 'Danh sách chọn bị trùng');
  return ids;
};

/**
 * @param {object} deps
 * @param {object} deps.ads
 * @param {import('./jobs.js').JobManager} deps.jobs
 * @param {object} deps.monitor
 * @param {object} [deps.store] the vault
 * @param {(ctx:object, ids:string[])=>Promise<any>} [deps.measure] find the countries of new proxies (actions.js)
 * @param {Function} [deps.reachOf] proxy-reach.js
 * @param {(fn:()=>Promise<any>)=>Promise<any>} deps.call turns a ProxyBookError into the page's sentence
 */
export function createProxyBatch({ ads, jobs, monitor, store = null, measure = null, reachOf = proxyReach, health = createProxyHealth({ reach: reachOf, gapMs: 0 }), parse = parseProxyLines, call, planMs = PLAN_REACH_MS, planSlackMs = PLAN_REACH_SLACK_MS, requestMs = REQUEST_MS, now = Date.now }) {

  /** Every country a profile is known on: its saved proxy's, then what AdsPower recorded (changeProfileProxy compares both). */
  const countriesOf = (p, views) => [views.find((v) => v.profiles?.some((x) => String(x.profileId) === p.id))?.country,
    /^[a-z]{2}$/i.test(p.country ?? '') ? p.country.toUpperCase() : null].filter(Boolean);
  const changes = (row, to) => !row.from.length || row.from.some((c) => c !== to);

  /** Same country first, then the lowest id: what each row would get, from one list. */
  function deal(rows, pool) {
    const left = [...pool];
    const take = (row, test) => {
      const i = left.findIndex((v) => Boolean(v.test) === row.test && test(v));
      return i < 0 ? null : left.splice(i, 1)[0];
    };
    const got = new Map(rows.map((r) => [r.id, r.country ? take(r, (v) => v.country === r.country) : null]));
    for (const r of rows) if (!got.get(r.id)) got.set(r.id, take(r, () => true));
    return got;
  }

  /** What a few tests at a time found about these saved proxies, into `results`. No new test starts from `end` on. */
  async function deadAmong(saved, ids, results = {}, end = Infinity, force = false) {
    const todo = saved.filter((p) => ids.includes(p.id));
    const worker = async () => {
      while (todo.length && now() < end) {
        const p = todo.shift();
        const r = await health.reach(p, { force }).catch(() => ({ ok: null }));
        results[p.id] = reachKind(r);
      }
    };
    await Promise.all(Array.from({ length: REACH_AT_ONCE }, worker));
    return results;
  }

  /**
   * The deal made again without the proxies that do not connect, so the question is about what will really be used.
   * When not every row can get one that connects, the first deal stands and each row says what happened to it. The time
   * is checked before every test, so the question is answered in time however long the batch is; the job tests the rest.
   */
  async function connecting(rows, pool, first) {
    const saved = await call(() => savedProxies(ads));
    const state = {};
    let dealt = first;
    const end = now() + planMs;
    let timer;
    const late = new Promise((resolve) => (timer = setTimeout(resolve, planMs + planSlackMs, true)));
    try {
      // Every round leaves out at least one more proxy, so this ends with the pool; the time limit ends it sooner.
      for (;;) {
        const ids = [...dealt.values()].map((v) => String(v.proxyId));
        const over = await Promise.race([deadAmong(saved, ids.filter((id) => !state[id]), state, end).then(() => false), late]);
        if (!ids.some((id) => DOWN.has(state[id]))) return dealt;
        dealt = deal(rows, pool.filter((v) => !DOWN.has(state[String(v.proxyId)])));
        if (rows.some((r) => !dealt.get(r.id))) return first;
        if (over || now() >= end) return dealt;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Read, check, and say what would happen. Writes nothing; throws the refusal of the whole batch. probe: false for the
   * answer to a question: nothing new is tested, so the deal differs only when something changed since.
   */
  async function plan({ profileIds, way = 'auto', tag: rawTag, text } = {}, { probe = true } = {}) {
    if (!WAYS.includes(way)) throw new HttpError(400, 'Cách gán không hợp lệ');
    const ids = idList(profileIds, 'profile');
    const profiles = ids.map((id) => {
      const p = monitor.profile(id);
      if (!p) throw new HttpError(404, 'Không thấy profile: bấm Làm mới');
      return p;
    });
    const tag = way === 'tag' ? cleanTag(rawTag) : '';
    const list = way === 'list' ? readList(text, parse) : null;
    const views = await call(() => ads.listProxies());
    if (tag && !views.some((v) => v.tags.includes(tag))) throw new HttpError(400, 'Không có tag này');
    const back = heldBack(views, store, health);
    const skipped = [];
    const rows = [];
    for (const p of profiles) {
      const why = monitor.openIds?.has(p.id) ? 'Đang mở: đóng trước' : jobs.claims?.has(p.id) ? 'Đang chạy việc khác' : '';
      if (why) skipped.push({ id: p.id, label: p.name || `Profile ${p.no}`, why });
      else {
        const from = countriesOf(p, views);
        rows.push({ id: p.id, label: p.name || `Profile ${p.no}`, test: testProfile(p), from, country: from[0] ?? null, profileId: p.id });
      }
    }
    if (!rows.length) throw new HttpError(409, skipped.length === 1 ? skipped[0].why : 'Mọi profile đều đang bận');
    let kept = [];
    let work = rows;
    const targets = new Map(); // row id -> saved view, or null for a line not saved yet
    if (list) {
      // Fewer lines than profiles: the rest keep the proxy they have. More: the extra lines are only saved.
      work = rows.slice(0, list.length);
      kept = rows.slice(list.length);
      work.forEach((r, i) => {
        r.line = i;
        targets.set(r.id, checkLine(list[i], r, views, back));
      });
    } else {
      const pool = distinct(views.filter((v) => freeView(v, { test: Boolean(v.test), tag }, back)));
      const dealt = deal(rows, pool);
      const short = rows.filter((r) => !dealt.get(r.id)).length;
      if (short) throw new HttpError(409, tag ? `Thiếu ${short} proxy tag "${tag}"` : `Thiếu ${short} proxy trống`);
      const alive = probe ? await connecting(rows, pool, dealt) : dealt;
      for (const r of rows) targets.set(r.id, alive.get(r.id));
    }
    const unknown = work.filter((r) => !targets.get(r.id)?.country).length;
    const change = work.filter((r) => targets.get(r.id)?.country && changes(r, targets.get(r.id).country)).length;
    // What the question says about each row: null, its country stays (whatever proxy it ends on); a code, it may move
    // to that country and no other; '*', to the country of a line not known yet.
    for (const r of work) {
      const to = targets.get(r.id)?.country;
      r.asked = !to ? '*' : changes(r, to) ? to : null;
    }
    return { way, tag, list, views, rows: work, kept, skipped, targets, ask: { change, unknown, total: work.length } };
  }

  /** Hold a proxy for every row at once (automatic ways). -> Map(row id -> proxy id); a row left out has none. */
  async function holdFor(rows, planned, tag, held) {
    const out = new Map();
    for (const test of [false, true]) {
      const group = rows.filter((r) => r.test === test);
      if (!group.length) continue;
      const views = await call(() => ads.listProxies());
      const back = heldBack(views, store, health);
      const blocked = views.filter((v) => back.waiting.has(String(v.proxyId)) || back.holders.has(String(v.proxyId)) || back.down.has(String(v.proxyId))).map((v) => String(v.proxyId));
      /** Up to n free proxies, held; fewer when there are fewer. */
      const take = async (n, exclude) => {
        const ask = async (k) => {
          const picked = await ads.pickFreeProxies(k, { tag: tag || undefined, test, exclude: [...exclude, ...held] });
          held.push(...picked.map((v) => String(v.proxyId)));
          return picked;
        };
        try {
          return await ask(n);
        } catch (err) {
          if (err.code !== 'PROXY_FREE_SHORT') throw err;
          return err.free > 0 ? ask(Math.min(err.free, n)) : [];
        }
      };
      // Country by country, as planned: another free one of that country stands in for one taken since.
      const wanted = new Map();
      for (const r of group) {
        const c = planned.get(r.id)?.country;
        if (c) wanted.set(c, [...(wanted.get(c) ?? []), r]);
      }
      for (const [country, rowsThere] of wanted) {
        const elsewhere = views.filter((v) => v.country !== country).map((v) => String(v.proxyId));
        const picked = await take(rowsThere.length, [...blocked, ...elsewhere]);
        picked.forEach((v, i) => out.set(rowsThere[i].id, String(v.proxyId)));
      }
      const left = group.filter((r) => !out.has(r.id));
      if (left.length) for (const [rowId, v] of deal(left, await take(left.length, blocked))) if (v) out.set(rowId, String(v.proxyId));
    }
    return out;
  }

  /** One more proxy in place of one that does not connect: the same country first. Held; null when there is none. */
  async function another(row, tag, dead) {
    const views = await ads.listProxies();
    const back = heldBack(views, store, health);
    const skip = [...dead, ...back.waiting, ...back.holders.keys(), ...back.down];
    const elsewhere = views.filter((v) => v.country !== row.country).map((v) => String(v.proxyId));
    for (const exclude of row.country ? [[...skip, ...elsewhere], skip] : [skip]) {
      try {
        const [next] = await ads.pickFreeProxies(1, { tag: tag || undefined, test: row.test, exclude });
        return String(next.proxyId);
      } catch (err) {
        if (err.code !== 'PROXY_FREE_SHORT') throw err;
      }
    }
    return null;
  }

  const sameAs = (view) => (p) => {
    const c = p?.user_proxy_config ?? {};
    return lower(c.proxy_host) === lower(view.host) && String(c.proxy_port ?? '') === String(view.port) && (!view.user || String(c.proxy_user ?? '') === view.user);
  };
  const said = (view) => `Đã đổi: ${[view.country, view.name || view.host].filter(Boolean).join(' · ')}`;
  /** May this row, with the person's yes, leave its country for this proxy's? */
  const mayCross = (row, view) => row.asked !== null && (row.asked === '*' || view.country === row.asked);

  /** The email on this profile now holds the new proxy: its old one is free again for the automatic pick. */
  function moved(row, view) {
    try {
      const acc = store?.byProfile?.(row.id);
      if (acc) store.setProxy(acc.email, String(view.proxyId));
    } catch (err) {
      logDetail(err, 'đổi proxy: ghi kho email');
      return ['warn', 'Đã đổi, chưa ghi kho'];
    }
    return ['done', said(view)];
  }

  /** One result of changeProfileProxies -> [row status, words, retryable]. */
  async function settle(row, view, r) {
    if (r.ok) {
      if (r.changed) return moved(row, view);
      return r.warning ? ['warn', 'Khác nước: chưa đổi'] : ['done', 'Đang dùng sẵn proxy này'];
    }
    // Timed out: AdsPower may still be writing it. Never sent again.
    if (r.code === 'PROFILE_PROXY_UNVERIFIED' || r.maybeChanged) return ['unknown', UNKNOWN_TEXT];
    if (r.code === 'PROFILE_PROXY_FAILED') {
      // The command can fail after AdsPower applied it: one read says which. Nothing is written again.
      logDetail(new Error(r.message ?? r.code), 'đổi proxy');
      try {
        if (sameAs(view)(await ads.getProfile(row.id))) return moved(row, view);
      } catch {
        return ['unknown', UNKNOWN_TEXT];
      }
    } else if (!CHANGE_TEXT[r.code]) logDetail(new Error(r.message ?? r.code), 'đổi proxy hàng loạt');
    return ['error', CHANGE_TEXT[r.code] ?? SERVER_ERROR_TEXT, RETRYABLE.has(r.code)];
  }

  /** The tested rows of one chunk written by one changeProfileProxies call. */
  async function write(ctx, ready, accept, { give, end, out }) {
    let views;
    try {
      views = await call(() => ads.listProxies());
    } catch (err) {
      if (!(err instanceof HttpError)) logDetail(err, 'đổi proxy hàng loạt');
      for (const { row } of ready) end(row, 'error', err instanceof HttpError ? err.message : SERVER_ERROR_TEXT, true);
      return;
    }
    const todo = [];
    for (const { row, id } of ready) {
      const view = views.find((v) => String(v.proxyId) === id);
      if (view) todo.push({ row, id, view });
      else end(row, 'error', 'Proxy không còn nữa');
    }
    if (!todo.length) return;
    ctx.checkCancel();
    for (const t of todo) ctx.update(t.row.id, 'working', 'đổi proxy');
    // From here a server that dies leaves these rows unknown, not cancelled.
    for (const t of todo) out.add(t.row.id);
    ctx.sent(todo.map((t) => t.row.id));
    // Given back right before the change, which refuses a held proxy and takes its own hold at each write.
    for (const t of todo) give(t.id);
    let results;
    try {
      results = await ads.changeProfileProxies(todo.map((t) => ({ profileId: t.row.id, proxyId: t.id, acceptCountryChange: accept && mayCross(t.row, t.view) })), { mayShare: () => true }); // owner 2026-12-10: in use is never a refusal
    } catch (err) {
      // A ProxyBookError of the whole call is thrown before the first write.
      const unwritten = err.name === 'ProxyBookError';
      if (!unwritten) logDetail(err, 'đổi proxy hàng loạt');
      for (const t of todo) {
        if (unwritten) end(t.row, 'error', CHANGE_TEXT[err.code] ?? SERVER_ERROR_TEXT, RETRYABLE.has(err.code));
        else end(t.row, 'unknown', UNKNOWN_TEXT);
      }
      return;
    }
    for (const t of todo) {
      const r = results.find((x) => String(x.profileId) === t.row.id);
      let words = ['unknown', UNKNOWN_TEXT];
      try {
        if (r) words = await settle(t.row, t.view, r);
      } catch (err) {
        logDetail(err, 'đổi proxy: đọc kết quả');
      }
      end(t.row, ...words);
    }
  }

  async function run(ctx, p, accept) {
    const held = [];
    const give = (id) => {
      ads.releaseProxies([id]);
      const i = held.indexOf(id);
      if (i >= 0) held.splice(i, 1);
    };
    let failed = 0;
    let unknown = 0;
    const open = new Map(p.rows.map((r) => [r.id, r])); // rows with no end yet
    const out = new Set(); // rows whose change has gone out
    const end = (row, status, words, retry = false) => {
      open.delete(row.id);
      if (status === 'unknown') unknown++;
      else if (status !== 'done') failed++;
      if (retry) ctx.info?.(row.id, { retry: true });
      ctx.update(row.id, status, words);
    };
    /** Every row of `rows` still open gets the words of what became of it. */
    const close = (rows, words) => {
      for (const row of rows.filter((r) => open.has(r.id))) {
        if (out.has(row.id)) end(row, 'unknown', UNKNOWN_TEXT);
        else end(row, 'error', words);
      }
    };
    try {
      for (const s of p.skipped) end({ id: s.id }, 'error', s.why);
      for (const r of p.kept) ctx.update(r.id, 'skipped', 'Hết dòng: giữ nguyên');
      let saved = null;
      let picks = new Map();
      if (p.list) {
        for (const r of p.rows) ctx.update(r.id, 'working', 'lưu proxy, đo nước');
        const given = p.list.length;
        try {
          saved = await call(() => saveList(ads, p.list, { ctx, measure }));
        } finally {
          // The pasted logins are used: the job keeps none of them.
          forgetList(p.list);
          p.list = true;
        }
        const kept = [...saved.values()].filter((x) => x.proxyId).length;
        if (kept) ctx.log(`Đã lưu ${kept} proxy vào sổ`); // they stay there even when a row fails
        if (given > p.rows.length) ctx.log(`Dư ${given - p.rows.length} dòng: đã lưu`);
      } else picks = await call(() => holdFor(p.rows, p.targets, p.tag, held));
      const dead = new Set();
      const broke = (row, err) => {
        if (err instanceof CancelledError) throw err;
        if (!(err instanceof HttpError) && !(err instanceof RowError)) logDetail(err, 'đổi proxy hàng loạt');
        end(row, 'error', err instanceof HttpError || err instanceof RowError ? err.message : SERVER_ERROR_TEXT);
      };
      // CHANGE_MAX rows at a time: each is given a proxy that connects, then they are written together.
      for (let at = 0; at < p.rows.length; at += CHANGE_MAX) {
        const ready = [];
        let raw = null;
        for (const row of p.rows.slice(at, at + CHANGE_MAX)) {
          ctx.checkCancel();
          try {
            let id = saved ? saved.get(row.line)?.proxyId : picks.get(row.id);
            if (!id) {
              const planned = p.targets.get(row.id);
              end(row, 'error', saved ? saved.get(row.line)?.error ?? 'Chưa lưu được proxy' : planned && health.down(planned) ? 'Proxy không kết nối' : 'Hết proxy trống');
              continue;
            }
            ctx.update(row.id, 'working', 'thử kết nối proxy');
            raw ??= await savedProxies(ads);
            let reach;
            for (let tries = 1; ; tries++) {
              const proxy = raw.find((x) => x.id === id);
              reach = proxy ? await health.reach(proxy) : { ok: false, why: 'không còn nữa' };
              // Every free one may be tried: each failure leaves one fewer to pick.
              if (reach.ok !== false || saved || tries > raw.length) break;
              dead.add(id);
              give(id);
              const next = await call(() => another(row, p.tag, dead));
              if (!next) break;
              id = next;
              held.push(id);
              if (!raw.some((x) => x.id === id)) raw = await savedProxies(ads);
            }
            if (reach.ok === false) {
              end(row, 'error', 'Proxy không kết nối');
              continue;
            }
            ready.push({ row, id });
          } catch (err) {
            broke(row, err);
          }
        }
        if (!ready.length) continue;
        try {
          await write(ctx, ready, accept, { give, end, out });
        } catch (err) {
          if (err instanceof CancelledError) throw err;
          logDetail(err, 'đổi proxy hàng loạt');
          close(ready.map((x) => x.row), SERVER_ERROR_TEXT); // this lot only: the next ones still run
        }
      }
    } catch (err) {
      if (err instanceof CancelledError) {
        for (const row of open.values()) {
          if (out.has(row.id)) ctx.update(row.id, 'unknown', UNKNOWN_TEXT);
          else ctx.update(row.id, 'cancelled', 'Đã hủy: chưa đổi');
        }
        throw err;
      }
      if (!(err instanceof HttpError)) logDetail(err, 'đổi proxy hàng loạt');
      const words = err instanceof HttpError ? err.message : SERVER_ERROR_TEXT;
      close([...open.values()], words);
      throw err instanceof HttpError ? err : new RowError(words);
    } finally {
      if (held.length) ads.releaseProxies(held);
      await Promise.resolve(monitor.tick?.({ full: true })).catch(() => {});
    }
    return { failed, unknown };
  }

  // The yes to a country question: only with the code that question carried, for that very batch dealt that very way
  // (each profile onto the same proxy and country), once.
  const codes = new Map(); // code -> { what, deal, at }
  const digestOf = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const whatOf = ({ profileIds, way = 'auto', tag, text } = {}) => digestOf([profileIds, way, tag ?? '', text ?? '']);
  const dealOf = (p) => digestOf([
    p.rows.map((r) => [r.id, r.line ?? null, String(p.targets.get(r.id)?.proxyId ?? ''), p.targets.get(r.id)?.country ?? null, r.asked]),
    p.kept.map((r) => r.id), p.skipped.map((s) => s.id),
  ]);
  const live = (c) => Boolean(c) && now() - c.at <= CONFIRM_MS;
  function codeFor(body, p) {
    for (const [code, c] of codes) if (!live(c)) codes.delete(code);
    const code = crypto.randomUUID();
    codes.set(code, { what: whatOf(body), deal: dealOf(p), at: now() });
    return code;
  }
  /** Spends the code: true when it answers the question about exactly this deal. */
  function confirmed(body, p) {
    const c = codes.get(body.confirm);
    if (!live(c) || c.what !== whatOf(body)) return false;
    codes.delete(body.confirm);
    return c.deal === dealOf(p);
  }

  /** The plan, if it is ready while the page still waits; else a refusal, and whatever it read is dropped. */
  async function inTime(planning) {
    const started = now();
    let timer;
    const late = new Promise((resolve) => (timer = setTimeout(resolve, requestMs, null)));
    try {
      const p = await Promise.race([planning, late]);
      if (p && now() - started <= requestMs) return p;
      planning.then((x) => forgetList(x.list), () => {});
      throw new HttpError(504, SLOW_TEXT);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * "Đổi proxy" for the ticked profiles. A country that would change (or cannot be known yet: a line not saved) is
   * asked once for the whole batch: { ask } and nothing written, until acceptCountryChange. When what would be done is
   * no longer what was asked about, it is asked again.
   * @returns {Promise<{ask:object}|{job:object}>}
   */
  async function changeMany(body = {}) {
    const answers = body.acceptCountryChange === true && live(codes.get(body.confirm)) && codes.get(body.confirm).what === whatOf(body);
    const p = await inTime(plan(body, { probe: !answers }));
    const accept = answers && confirmed(body, p);
    if (!accept && (p.ask.change || p.ask.unknown)) {
      forgetList(p.list);
      return { ask: p.ask, confirm: codeFor(body, p) };
    }
    const all = [...p.rows, ...p.kept, ...p.skipped];
    const job = jobs.create({
      kind: 'change-proxy',
      lane: p.list ? 'long' : 'quick', // a pasted list may have to measure countries: one such job at a time
      title: `Đổi proxy · ${all.length} profile`,
      items: all.map((r) => ({ key: r.id, label: r.label })),
      claims: [...p.rows, ...p.kept].map((r) => r.id),
      run: (ctx) => run(ctx, p, accept),
      forget: () => forgetList(p.list), // also when it is cancelled before it starts
    });
    return { job };
  }

  /** One tag put on (add) or taken off (remove) many saved proxies. Refused as a whole before the write. */
  async function tagMany({ proxyIds, add, remove } = {}) {
    const ids = idList(proxyIds, 'proxy');
    if ((add === undefined) === (remove === undefined)) throw new HttpError(400, 'Gắn hoặc gỡ, chọn một');
    const tag = cleanTag(add ?? remove);
    const views = await call(() => ads.listProxies());
    const chosen = ids.map((id) => {
      const v = views.find((x) => String(x.proxyId) === id);
      if (!v) throw new HttpError(404, 'Không thấy proxy: bấm Làm mới');
      return v;
    });
    const own = (v) => v.tags.filter((t) => !(v.appTags ?? []).includes(t));
    if (remove !== undefined && !chosen.some((v) => own(v).includes(tag))) {
      throw new HttpError(400, chosen.some((v) => (v.appTags ?? []).includes(tag)) ? 'Tag của AdsPower: chỉ đọc' : 'Không proxy nào có tag');
    }
    if (add !== undefined && chosen.some((v) => !v.tags.includes(tag) && own(v).length >= TAGS_MAX)) throw new HttpError(400, `Tối đa ${TAGS_MAX} tag mỗi proxy`);
    // Only the proxies the tag changes anything on; all of them in one call (one read, one write).
    const send = chosen.filter((v) => (add !== undefined ? !v.tags.includes(tag) : own(v).includes(tag))).map((v) => String(v.proxyId));
    const answered = send.length ? await call(() => ads.setProxyTagsMany(send, add !== undefined ? { add: [tag] } : { remove: [tag] })) : [];
    return {
      results: ids.map((proxyId) => {
        if (!send.includes(proxyId)) return { proxyId, ok: true }; // nothing to change on it
        const r = answered.find((x) => String(x.proxyId) === proxyId);
        if (!r) return { proxyId, ok: false, error: UNKNOWN_TEXT }; // sent, and no answer for it
        return r.ok ? { proxyId, ok: true } : { proxyId, ok: false, error: TAG_ROW_TEXT[r.code] ?? SERVER_ERROR_TEXT };
      }),
    };
  }

  /**
   * Does each saved proxy (or each of proxyIds) connect now (proxy-reach.js: one tunnel, no request)? Only the answer
   * leaves: 'ok', 'lost', or 'unknown' for a kind that is not tried.
   */
  async function reachAll({ proxyIds, force: forced = false, storedOnly = false } = {}) {
    const force = forced === true;
    const asked = proxyIds === undefined ? null : idList(proxyIds, 'proxy');
    if (force && asked && asked.length > FORCE_MAX) throw new HttpError(400, `Tối đa ${FORCE_MAX} proxy`);
    const saved = await call(() => savedProxies(ads));
    const ids = asked ?? saved.map((p) => p.id);
    // A forced run with no ids means "all of them": the same cap holds, or one press would test the whole book.
    if (force && ids.length > FORCE_MAX) throw new HttpError(400, `Tối đa ${FORCE_MAX} proxy`);
    const results = {};
    const checked = {};
    const old = [];
    const todo = [];
    for (const p of saved.filter((x) => ids.includes(x.id))) {
      const s = !force && health.stored ? health.stored(p) : null;
      if (s) {
        // A kept result answers (owner 2026-12-05); past its validity it is said to be old and is NOT tested by itself.
        results[p.id] = s.kind;
        checked[p.id] = s.at;
        if (!s.valid) old.push(p.id);
      } else if (!storedOnly) todo.push(p.id);
    }
    await deadAmong(saved, todo, results, Infinity, force);
    for (const p of saved) if (todo.includes(p.id)) checked[p.id] = health.stored?.(p)?.at ?? now();
    return { results, checked, old };
  }

  return { plan, changeMany, tagMany, reachAll };
}
