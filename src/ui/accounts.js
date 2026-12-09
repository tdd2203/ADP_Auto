// Account list: one email = one account = at most one AdsPower profile at a time.
// Stored in data/ui/accounts.json (git-ignored). Holds emails, the linked profile id, the proxy
// assigned to the account and mailbox metadata (expiry, tag). No passwords, no cookies.
//
// Proxy rule (owner's choice 2026-11-15): every account keeps ONE saved AdsPower proxy while its profile
// lives, so a proxy never goes over the limit. CHANGED 2026-12-06 (owner: «luôn mặc định bỏ chọn cho phép sử dụng
// proxy này nếu xoá profile»): deleting a profile from the Delete box lets its proxy go by default (releaseProxy:
// the proxy is free for any new profile, the account only remembers which one it was, `freedProxyId`, for a restore);
// the box has a tick "Cho email này dùng tiếp proxy", off, that keeps it held for the account as before.
// TEST accounts (email starting with "TEST") only get the test proxies (ADS_TEST_PROXY_IDS);
// real accounts never get them.
//
// Removing an email (owner, 2026-11-15) means the account is no longer used. It is not the same as
// deleting the browser: a deleted browser keeps its email and its saved data. A removed email
// moves to `removed` with everything needed to undo it; REMOVE_GRACE_DAYS later its saved data is
// deleted for good (retention.js) and only the history line stays. The proxy it ran on is flagged
// "needs changing" and is not handed to a new account until the owner says it was changed (or
// its host:port changes).
import { learnSecrets, logDetail } from './error-reply.js';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT, isProbeName } from '../browser/adspower/index.js';
import { HttpError } from './jobs.js';
import './public/mail-root.js'; // sets globalThis.MailRoot (the page loads the same file)

const FILE = path.join(PROJECT_ROOT, 'data', 'ui', 'accounts.json');
export const REMOVE_GRACE_DAYS = 7;
// Strict: "a@x.com:password" or "a@x.com|password" is not an email (it must never become a name or a log line).
export const EMAIL_RE = /^[^\s@:;,|<>()\\\/"=]+@(?:[^\s@:;,|<>()\\\/"'=.]+\.)+(?:\p{L}{2,24}|xn--[a-z0-9-]{2,})$/iu;
export const isTestEmail = (email) => /^TEST/i.test(email);
/** Root domain of an email, or null (public provider, no email): emails with one root may share a proxy (public/mail-root.js). */
export const mailRoot = (email) => globalThis.MailRoot.root(email);
/** Profiles on one exit IP from which a warning is shown. */
export const IP_CROWD = globalThis.MailRoot.CROWD;
/**
 * Profile name for an account: the email itself. TEST accounts get an upper-case "TEST" prefix,
 * because src/browser/adspower createProfile recognises TEST profiles with a case-sensitive startsWith('TEST')
 * and would otherwise count them as real profiles in its kernel ledger.
 */
export const profileNameFor = (email) => (isTestEmail(email) ? `TEST${email.slice(4)}` : email);
const norm = (email) => String(email ?? '').trim().toLowerCase();

function load(file = FILE) {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      settings: { proxyLimit: 1, proxyShareLimit: 5, ...(d.settings ?? {}) },
      accounts: Array.isArray(d.accounts) ? d.accounts : [],
      removed: Array.isArray(d.removed) ? d.removed : [],
    };
  } catch {
    return { settings: { proxyLimit: 1, proxyShareLimit: 5 }, accounts: [], removed: [] };
  }
}

/** @param {{file?: string}} [options] `file`: another place for the data (tests); default data/ui/accounts.json */
export function createAccountStore({ file = FILE } = {}) {
  const data = load(file);
  let timer = null;
  const writeNow = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  };
  const save = () => {
    clearTimeout(timer);
    timer = setTimeout(writeNow, 200);
  };
  save.flush = () => {
    clearTimeout(timer);
    writeNow();
  };

  return {
    data,
    save,
    get settings() {
      return data.settings;
    },
    all: () => data.accounts,
    find: (email) => data.accounts.find((a) => a.email === norm(email)) ?? null,
    byProfile: (id) => (id ? data.accounts.find((a) => a.profileId === String(id)) ?? null : null),
    /** Removed emails, newest first: waiting to be purged, or already purged (history only). */
    removed: () => [...data.removed].sort((a, b) => b.removedAt - a.removedAt),
    pendingRemoved: (email) => data.removed.find((t) => t.email === norm(email) && !t.purgedAt) ?? null,

    /** Add new emails. Returns { added: [...], existing: [...], invalid: [...] }. */
    add(emails, meta = {}) {
      const added = [];
      const existing = [];
      const invalid = [];
      for (const raw of emails) {
        const email = norm(raw);
        if (!email) continue;
        if (!EMAIL_RE.test(email)) invalid.push(raw);
        else if (data.accounts.some((a) => a.email === email)) existing.push(email);
        else if (this.pendingRemoved(email)) added.push(this.undoRemove(email)); // added again within the grace period: same account back
        else {
          const acc = { email, addedAt: Date.now(), profileId: null, proxyId: null, linkedAt: null, mailbox: meta[email] ?? null };
          data.accounts.push(acc);
          added.push(acc);
        }
      }
      save();
      return { added, existing, invalid };
    },

    link(email, profileId, proxyId) {
      const acc = this.find(email);
      if (!acc) throw new HttpError(404, `Không có ${email} trong kho`);
      const other = this.byProfile(profileId);
      if (other && other !== acc) throw new HttpError(409, `Profile ${profileId} đã gắn với ${other.email}`);
      // A recreate gives a new profile id: the old ones still own saved data of this account.
      if (acc.profileId && acc.profileId !== String(profileId)) acc.pastProfileIds = [...new Set([...(acc.pastProfileIds ?? []), acc.profileId])];
      acc.profileId = String(profileId);
      if (proxyId) { acc.proxyId = String(proxyId); delete acc.freedProxyId; delete acc.freedAt; }
      acc.linkedAt = Date.now();
      save();
      return acc;
    },

    /** The saved proxy an account holds from now on (its profile was moved to it). */
    setProxy(email, proxyId) {
      const acc = this.find(email);
      if (!acc) throw new HttpError(404, `Không có ${email} trong kho`);
      acc.proxyId = String(proxyId);
      delete acc.freedProxyId;
      delete acc.freedAt;
      save();
      return acc;
    },

    /**
     * The profile of this account was deleted and its proxy is let go (owner 2026-12-06): the account no longer holds it,
     * so every count of proxy use (vault, create dialog, automatic pick) sees it free. The id stays as `freedProxyId`
     * (a restore looks at it). -> the id let go, or null when the account held none.
     */
    releaseProxy(email) {
      const acc = this.find(email);
      if (!acc?.proxyId) return null;
      const id = acc.proxyId;
      acc.freedProxyId = id;
      acc.freedAt = Date.now();
      acc.proxyId = null;
      save();
      return id;
    },

    unlink(email) {
      const acc = this.find(email);
      if (!acc) throw new HttpError(404, `Không có ${email} trong kho`);
      acc.profileId = null;
      acc.linkedAt = null;
      save();
      return acc;
    },

    /**
     * Take an email out of the list. The account record is kept for REMOVE_GRACE_DAYS so it can be
     * put back; `info` records the profile and proxy it had ({profileNo, proxyKey, proxyLabel}).
     */
    remove(email, info = {}) {
      const acc = this.find(email);
      if (!acc) throw new HttpError(404, `Không có ${email} trong kho`);
      data.accounts.splice(data.accounts.indexOf(acc), 1);
      const now = Date.now();
      const tomb = {
        email: acc.email,
        removedAt: now,
        purgeAt: now + REMOVE_GRACE_DAYS * 86_400_000,
        purgedAt: null,
        profileIds: [...new Set([acc.profileId, ...(acc.pastProfileIds ?? [])].filter(Boolean))],
        profileNo: info.profileNo ?? null,
        proxyId: acc.proxyId ?? null,
        proxyKey: info.proxyKey ?? null,
        proxyLabel: info.proxyLabel ?? null,
        proxyChangedAt: null,
        account: acc,
      };
      data.removed.push(tomb);
      save();
      return tomb;
    },

    /**
     * Take an email out for good (owner 2026-12-08, «xoá là xoá hẳn luôn k cần lưu»): no "removed" record, no undo.
     * A pending "removed" record of it goes too. -> true when there was something to take out.
     */
    drop(email) {
      const e = norm(email);
      const before = data.accounts.length + data.removed.length;
      data.accounts = data.accounts.filter((a) => a.email !== e);
      data.removed = data.removed.filter((t) => t.email !== e || t.purgedAt);
      const changed = data.accounts.length + data.removed.length !== before;
      if (changed) save();
      return changed;
    },

    /** Put a removed email back, as long as its data has not been purged. */
    undoRemove(email) {
      const tomb = this.pendingRemoved(email);
      if (!tomb) throw new HttpError(404, `${email} không nằm trong danh sách email đã xóa, hoặc dữ liệu đã bị xóa hẳn`);
      if (this.find(email)) throw new HttpError(409, `${email} đã có lại trong kho`);
      const acc = tomb.account;
      const other = this.byProfile(acc.profileId);
      if (other) throw new HttpError(409, `Profile ${acc.profileId} giờ đã gắn với ${other.email}`);
      data.removed.splice(data.removed.indexOf(tomb), 1);
      data.accounts.push(acc);
      save();
      return acc;
    },

    /** The grace period is over and the saved data is gone: keep only the history line. */
    markPurged(tomb, result = {}) {
      tomb.purgedAt = Date.now();
      tomb.purged = result;
      delete tomb.account;
      save();
    },

    /** The owner changed this proxy: removed emails no longer flag it. */
    markProxyChanged(proxyId) {
      let n = 0;
      for (const t of data.removed) {
        if (t.proxyId === String(proxyId) && !t.proxyChangedAt) {
          t.proxyChangedAt = Date.now();
          n++;
        }
      }
      if (n) save();
      return n;
    },

    /** Start pages saved for the next "Tạo profile" (owner 2026-12-03); the caller has cleaned them. */
    setStartTabs(tabs) {
      data.settings.startTabs = [...tabs];
      save();
    },

    /** Language of the dashboard (owner 2026-12-07): kept here so every window of it, the Mac app too, agrees. */
    setLang(code) {
      if (!['vi', 'en', 'zh'].includes(code)) throw new HttpError(400, 'Ngôn ngữ không hợp lệ');
      data.settings.lang = code;
      save();
    },

    setProxyLimit(n) {
      const v = Number(n);
      if (!Number.isInteger(v) || v < 1 || v > 50) throw new HttpError(400, 'Giới hạn proxy: 1 đến 50');
      data.settings.proxyLimit = v;
      save();
    },
    /** Profiles of one email root domain on one proxy before a create warns (owner 2026-12-10; default 5). */
    setProxyShareLimit(n) {
      const v = Number(n);
      if (!Number.isInteger(v) || v < 1 || v > 50) throw new HttpError(400, 'Giới hạn cùng domain: 1 đến 50');
      data.settings.proxyShareLimit = v;
      save();
    },
  };
}

// ---- proxies ----------------------------------------------------------------------------

export const proxyKey = (host, port) => `${String(host ?? '').trim().toLowerCase()}:${String(port ?? '').trim()}`;

/** Saved AdsPower proxies, without credentials. */
export async function savedProxies(ads) {
  const out = [];
  for (let page = 1; page < 50; page++) {
    const data = await ads.call('get-proxy-list', { page, limit: 200 });
    const list = data?.list ?? (Array.isArray(data) ? data : []);
    learnSecrets(list); // saved proxy passwords: masked wherever they show up in text (error-reply.js)
    for (const x of list) {
      const id = String(x.proxy_id ?? x.id);
      const proxy = { id, type: String(x.type ?? ''), host: String(x.host ?? ''), port: String(x.port ?? ''), remark: String(x.remark ?? ''), test: ads.cfg.testProxyIds.includes(id) };
      // The login, for proxy-reach.js only: not enumerable, so no JSON, spread or log of a proxy carries it.
      Object.defineProperty(proxy, 'login', { value: { user: String(x.user ?? ''), password: String(x.password ?? '') }, enumerable: false });
      out.push(proxy);
    }
    if (list.length < 200) break;
  }
  return out.sort((a, b) => Number(a.id) - Number(b.id));
}

/**
 * Read the saved proxies once, at server start, so their passwords are known (and masked) before anything is answered.
 * @returns {() => Promise<void>} resolves when that read ended, or after `ms`: a dead AdsPower never blocks the page
 */
export function readSecretsFirst(ads, { ms = 8_000, read = savedProxies } = {}) {
  let timer;
  const done = Promise.race([
    Promise.resolve().then(() => read(ads)).catch((err) => logDetail(err, 'đọc proxy lúc khởi động')),
    new Promise((r) => { timer = setTimeout(r, ms); }),
  ]).then(() => clearTimeout(timer));
  return () => done;
}

/**
 * Who uses each saved proxy: accounts assigned to it (active or stored) plus profiles that use its
 * host:port without being one of those accounts. A probe of this tool (running or left behind) is not a user.
 * @param {object[]} proxies savedProxies()
 * @param {object[]} accounts store.all()
 * @param {object[]} profiles monitor.profiles (publicProfile)
 */
export function proxyUsage(proxies, accounts, profiles) {
  const byKey = new Map(proxies.map((p) => [proxyKey(p.host, p.port), p.id]));
  const usage = new Map(proxies.map((p) => [p.id, { accounts: [], profiles: [] }]));
  for (const a of accounts) if (a.proxyId && usage.has(a.proxyId)) usage.get(a.proxyId).accounts.push(a.email);
  for (const p of profiles) {
    if (isProbeName(p.name)) continue;
    const id = byKey.get(proxyKey(p.proxy.host, p.proxy.port));
    if (!id) continue;
    const acc = accounts.find((a) => a.profileId === p.id);
    if (acc && acc.proxyId === id) continue; // already counted as an account
    usage.get(id).profiles.push(`#${p.no} ${p.name}`);
  }
  for (const u of usage.values()) u.count = u.accounts.length + u.profiles.length;
  return usage;
}

/**
 * Removed emails per saved proxy, newest first. `needsChange`: at least one of them was removed
 * while the proxy was what it is now (same host:port) and the owner has not marked it changed.
 * @returns {Map<string, {emails:object[], needsChange:boolean}>}
 */
export function proxyHistory(proxies, removed) {
  const out = new Map();
  for (const p of proxies) {
    const emails = removed.filter((t) => t.proxyId === p.id);
    if (!emails.length) continue;
    const key = proxyKey(p.host, p.port);
    out.set(p.id, { emails, needsChange: emails.some((t) => !t.proxyChangedAt && (!t.proxyKey || t.proxyKey === key)) });
  }
  return out;
}

/** The saved proxy with the fewest users below `limit` (lowest id on a tie), or null. `skip`: proxy ids never picked. */
export function pickProxy(proxies, usage, limit, { test = false, skip = new Set() } = {}) {
  const pool = proxies.filter((p) => p.test === test && !skip.has(p.id));
  let best = null;
  for (const p of pool) {
    const n = usage.get(p.id)?.count ?? 0;
    if (n >= limit) continue;
    if (!best || n < best.n) best = { proxy: p, n };
  }
  return best?.proxy ?? null;
}

/** Saved proxy id whose host:port matches a profile's proxy, or null. */
export function proxyIdOf(proxies, profile) {
  const k = proxyKey(profile.proxy?.host, profile.proxy?.port);
  return proxies.find((p) => proxyKey(p.host, p.port) === k)?.id ?? null;
}
