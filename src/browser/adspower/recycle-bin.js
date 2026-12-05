// AdsPower's recycle bin as deleteProxies needs it: which proxy was each trashed profile on?
//
// A whole reading is slow (get-recycle-bin-list is limited to 1 request/second and takes 100 records), so it is kept
// for a short time inside this process. It is dropped when this layer changes the bin (BIN_CHANGERS, from
// AdsPower.call), and when a profile that was listed beside it is not listed any more (somebody outside this process
// deleted it). A reading that failed, is not whole, or overlapped a change is never kept and never used.
import { readProxyConfig } from './profile-secrets.js';
import { digest, ofProxy } from './proxy-country.js';

/** How long one whole reading of the bin is used, counted from the moment it was started. */
export const TRASH_CACHE_MS = 60_000;

/** Commands after which a reading may be wrong: what is in the bin, or the proxy a record shows (update-proxy). */
export const BIN_CHANGERS = new Set(['delete-browser', 'restore-recycle-bin', 'update-proxy']);

const TRASH_PAGE = 100; // get-recycle-bin-list takes 1-100
const TRASH_PAGES_MAX = 300;
const READ_TRIES = 3;

/**
 * Every record of AdsPower's recycle bin. Its answer has no total (measured 2026-12-04: { list, page, limit }), and a
 * page may be shorter than asked without being the last: it ends on an empty page, or when a total that is given is
 * reached. A page that only repeats records already read, or more pages than there can be, is not a whole list.
 */
async function wholeTrash(ads, account) {
  const all = [];
  const seen = new Set();
  for (let page = 1; page <= TRASH_PAGES_MAX; page++) {
    const data = await ads.call('get-recycle-bin-list', { page, limit: TRASH_PAGE }, { account });
    if (!Array.isArray(data?.list)) throw new Error('the answer is not a list');
    if (!data.list.length) {
      if (Number(data.total) > all.length) throw new Error('the list is not whole');
      return all;
    }
    const fresh = data.list.filter((r) => !seen.has(String(r?.profile_id ?? '')) || !r?.profile_id);
    if (!fresh.length) throw new Error('the page repeats the one before');
    for (const r of fresh) if (r?.profile_id) seen.add(String(r.profile_id));
    all.push(...fresh);
    if (Number(data.total) && all.length >= Number(data.total)) return all;
  }
  throw new Error('the list is not whole');
}

// ---- the kept reading --------------------------------------------------------

const readings = new Map(); // key -> { port, at, since, listed:Set, done:boolean, records:Promise<object[]> }
const changes = new Map(); // port -> how many changes this process has sent

/** The bin of this Local API may have changed: nothing read or being read counts any more. */
export function binChanged(port) {
  const p = String(port);
  changes.set(p, (changes.get(p) ?? 0) + 1);
  for (const [key, entry] of readings) if (entry.port === p) readings.delete(key);
}

/** Two accounts, or two keys, see two bins. */
function keyOf(ads, account) {
  const which = account ?? ads.account;
  return JSON.stringify([String(ads.cfg.port), which, digest(String((which === 'test' ? ads.cfg.testApiKey : ads.cfg.apiKey) ?? ''))]);
}

/**
 * The whole recycle bin: kept, shared with a read already on its way, or read now through the queue.
 * @param {object[]} profiles the profile list the caller has just read. A profile that was in the list beside the kept
 *   reading and is not in this one may have gone to the bin since: the bin is read again.
 * @returns {Promise<object[]>} raw records
 * @throws when the bin cannot be read whole, or kept changing while it was read
 */
export async function readTrash(ads, account, profiles) {
  const key = keyOf(ads, account);
  const port = String(ads.cfg.port);
  const listed = new Set(profiles.map((p) => String(p.profile_id)));
  const gone = (entry) => [...entry.listed].some((id) => !listed.has(id));
  for (let attempt = 0; attempt < READ_TRIES; attempt++) {
    let entry = readings.get(key);
    if (entry?.done && ads.clock() - entry.at >= TRASH_CACHE_MS) entry = undefined;
    if (!entry) {
      entry = { port, at: ads.clock(), since: changes.get(port) ?? 0, listed: new Set(listed), done: false, records: null };
      readings.set(key, entry);
      const mine = entry;
      mine.records = wholeTrash(ads, account).then(
        (records) => {
          mine.done = true;
          return records;
        },
        (err) => {
          if (readings.get(key) === mine) readings.delete(key);
          throw err;
        },
      );
    }
    const records = await entry.records;
    if ((changes.get(port) ?? 0) === entry.since && !gone(entry)) {
      for (const id of listed) entry.listed.add(id);
      return records;
    }
    if (readings.get(key) === entry) readings.delete(key);
  }
  throw new Error('the recycle bin kept changing while it was read');
}

// ---- which proxy a record was on ----------------------------------------------

const text = (v) => (typeof v === 'string' || Number.isFinite(v) ? String(v).trim() : '');

/** A saved proxy's id: `proxyid` (create-browser / update-browser) or `proxy_id` (the proxy commands). */
function idOf(v) {
  const s = text(v);
  return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== '0' && s.toLowerCase() !== 'random' ? s : null;
}

/**
 * What a recycle-bin record says about its proxy. Fields: those of the CLI's references (browser-profile-management.md,
 * user-proxy-config.md, proxy-management.md). The one real record measured (2026-12-04, README) had NONE of them.
 * @returns {{ids:string[], place:{host:string, port:string, user:string|null}|null, none:boolean}}
 *   ids: saved proxies it names. place: an inline proxy; user null when the record does not tell (absent, empty or
 *   masked). none: it says it had no proxy.
 */
export function trashProxy(record) {
  const ids = [idOf(record?.proxyid), idOf(record?.proxy_id)].filter(Boolean);
  const c = readProxyConfig(record?.user_proxy_config);
  const host = text(c?.proxy_host).toLowerCase();
  const port = text(c?.proxy_port);
  const user = text(c?.proxy_user) ? String(c.proxy_user) : null;
  const place = host && /^[0-9]{1,5}$/.test(port) ? { host, port, user: user?.includes('*') ? null : user } : null;
  return { ids, place, none: !host && !port && c?.proxy_soft === 'no_proxy' };
}

/**
 * Can a record tell which proxy its profile was on? Only when it names a saved proxy, gives a host AND a port, or says
 * "no_proxy". Anything else (an empty config, a kind without an address, only a refresh URL, a field unknown here) is
 * unreadable: it could be on any proxy, so it is never read as "none".
 */
export function showsProxy(record) {
  const p = trashProxy(record);
  return p.ids.length > 0 || p.place !== null || p.none;
}

/** Was the trashed profile of this record on this saved proxy? In doubt about the user: yes. */
export function trashedOn(proxy, record) {
  const { ids, place } = trashProxy(record);
  if (ids.includes(String(proxy.proxy_id))) return true;
  if (!place || !ofProxy(proxy)) return false;
  if (place.host !== text(proxy.host).toLowerCase() || place.port !== text(proxy.port)) return false;
  return place.user === null || place.user === String(proxy.user ?? '');
}

/** The record with its proxy config as an object, so that the login inside it is known (and hidden from names). */
export const withReadConfig = (record) => ({ ...record, user_proxy_config: readProxyConfig(record?.user_proxy_config) ?? undefined });
