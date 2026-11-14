// Account list: one email = one account = at most one AdsPower profile at a time.
// Stored in data/ui/accounts.json (git-ignored). Holds emails, the linked profile id, the proxy
// assigned to the account and mailbox metadata (expiry, tag). No passwords, no cookies.
//
// Proxy rule (owner's choice 2026-11-15): every account keeps ONE saved AdsPower proxy for good,
// and an account that is stored (profile deleted) still counts against that proxy's limit, so
// taking it out later always gets the same proxy back and a proxy never goes over the limit.
// TEST accounts (email starting with "TEST") only get the test proxies (ADS_TEST_PROXY_IDS);
// real accounts never get them.
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../adspower/index.js';
import { HttpError } from './jobs.js';

const FILE = path.join(PROJECT_ROOT, 'data', 'ui', 'accounts.json');
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isTestEmail = (email) => /^TEST/i.test(email);
/**
 * Profile name for an account: the email itself. TEST accounts get an upper-case "TEST" prefix,
 * because src/adspower createProfile recognises TEST profiles with a case-sensitive startsWith('TEST')
 * and would otherwise count them as real profiles in its kernel ledger.
 */
export const profileNameFor = (email) => (isTestEmail(email) ? `TEST${email.slice(4)}` : email);
const norm = (email) => String(email ?? '').trim().toLowerCase();

function load() {
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return {
      settings: { proxyLimit: 1, ...(d.settings ?? {}) },
      accounts: Array.isArray(d.accounts) ? d.accounts : [],
    };
  } catch {
    return { settings: { proxyLimit: 1 }, accounts: [] };
  }
}

export function createAccountStore() {
  const data = load();
  let timer = null;
  const writeNow = () => {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(`${FILE}.tmp`, FILE);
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
      acc.profileId = String(profileId);
      if (proxyId) acc.proxyId = String(proxyId);
      acc.linkedAt = Date.now();
      save();
      return acc;
    },

    unlink(email) {
      const acc = this.find(email);
      if (!acc) throw new HttpError(404, `Không có ${email} trong kho`);
      acc.profileId = null;
      acc.linkedAt = null;
      save();
      return acc;
    },

    remove(email) {
      const acc = this.find(email);
      if (!acc) throw new HttpError(404, `Không có ${email} trong kho`);
      if (acc.profileId) throw new HttpError(400, `${email} đang gắn profile: bỏ gắn trước khi xóa khỏi kho`);
      data.accounts.splice(data.accounts.indexOf(acc), 1);
      save();
    },

    setProxyLimit(n) {
      const v = Number(n);
      if (!Number.isInteger(v) || v < 1 || v > 50) throw new HttpError(400, 'Giới hạn proxy phải là số nguyên 1-50');
      data.settings.proxyLimit = v;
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
    for (const x of list) {
      const id = String(x.proxy_id ?? x.id);
      out.push({ id, type: String(x.type ?? ''), host: String(x.host ?? ''), port: String(x.port ?? ''), remark: String(x.remark ?? ''), test: ads.cfg.testProxyIds.includes(id) });
    }
    if (list.length < 200) break;
  }
  return out.sort((a, b) => Number(a.id) - Number(b.id));
}

/**
 * Who uses each saved proxy: accounts assigned to it (active or stored) plus profiles that use its
 * host:port without being one of those accounts.
 * @param {object[]} proxies savedProxies()
 * @param {object[]} accounts store.all()
 * @param {object[]} profiles monitor.profiles (publicProfile)
 */
export function proxyUsage(proxies, accounts, profiles) {
  const byKey = new Map(proxies.map((p) => [proxyKey(p.host, p.port), p.id]));
  const usage = new Map(proxies.map((p) => [p.id, { accounts: [], profiles: [] }]));
  for (const a of accounts) if (a.proxyId && usage.has(a.proxyId)) usage.get(a.proxyId).accounts.push(a.email);
  for (const p of profiles) {
    const id = byKey.get(proxyKey(p.proxy.host, p.proxy.port));
    if (!id) continue;
    const acc = accounts.find((a) => a.profileId === p.id);
    if (acc && acc.proxyId === id) continue; // already counted as an account
    usage.get(id).profiles.push(`#${p.no}`);
  }
  for (const u of usage.values()) u.count = u.accounts.length + u.profiles.length;
  return usage;
}

/** The saved proxy with the fewest users below `limit` (lowest id on a tie), or null. */
export function pickProxy(proxies, usage, limit, { test = false } = {}) {
  const pool = proxies.filter((p) => p.test === test);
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
