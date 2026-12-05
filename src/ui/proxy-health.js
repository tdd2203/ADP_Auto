// What this server's connection tests found, kept for a few minutes: a proxy that did not connect is not given out
// by the automatic pick nor counted as free until it is tried again. The same test (type, address, login) is not made
// twice within a few seconds (two asked together share one), and different logins on one host:port are started a
// little apart. A wrong login ("407") is told apart from a proxy that cannot be reached. Nothing is written to disk and
// no login is kept (only its digest). What a proxy is found to be is kept by proxy id and address: an edited proxy
// starts unknown. The memory has a size limit: the oldest answers are forgotten first.
import crypto from 'node:crypto';
import { proxyReach } from './proxy-reach.js';

export const LOST_MS = 5 * 60_000;
export const GAP_MS = 10_000;
/** Least time between the starts of two tests of one host:port. */
export const ENDPOINT_GAP_MS = 1_000;
/** Most answers remembered. */
export const SEEN_MAX = 2000;

/** 'ok' | 'auth' (the proxy refused the login) | 'lost' | 'unknown' (a kind that is not tried). */
export function reachKind(r) {
  if (r?.ok === true) return 'ok';
  if (r?.ok !== false) return 'unknown';
  return /đăng nhập/.test(r.why ?? '') ? 'auth' : 'lost';
}
export const DOWN = new Set(['lost', 'auth']);

const endpointOf = (p) => `${String(p.host ?? '').toLowerCase()}:${p.port ?? ''}`;
const keyOf = (p) => `${p.id ?? p.proxyId} ${endpointOf(p)}`;
/** Names one test: the same type, address and login. A digest, so that no login is kept. */
const testOf = (p) => crypto.createHash('sha256')
  .update(JSON.stringify([String(p.type ?? '').toLowerCase(), endpointOf(p), p.login?.user ?? p.user ?? '', p.login?.password ?? '']))
  .digest('hex');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {object} [options]
 * @param {Function} [options.reach]  proxy-reach.js
 * @param {number} [options.gapMs]  a result this fresh is given again instead of a new test
 * @param {number} [options.endpointGapMs]  least time between the starts of two tests of one host:port
 * @param {number} [options.lostMs]  how long a proxy that did not connect stays left out
 * @param {number} [options.max]  most answers remembered
 */
export function createProxyHealth({ reach = proxyReach, gapMs = GAP_MS, endpointGapMs = Math.min(gapMs, ENDPOINT_GAP_MS), lostMs = LOST_MS, max = SEEN_MAX, now = Date.now, wait = sleep } = {}) {
  const seen = new Map(); // proxy id + address -> { result | error, at }
  const made = new Map(); // test digest -> the same entry
  const nextStart = new Map(); // host:port -> when the next test of it may start
  const running = new Map(); // test digest -> promise of the entry

  /** Newest last; what is too old to matter, then whatever is over the limit, goes from the front. */
  function keep(map, key, value, stale) {
    map.delete(key);
    map.set(key, value);
    for (const [k, v] of map) {
      if (map.size <= max && !stale(v)) break;
      map.delete(k);
    }
  }
  const old = (entry) => now() - entry.at >= Math.max(gapMs, lostMs);
  const answer = (key, entry) => {
    keep(seen, key, entry, old);
    if ('error' in entry) throw entry.error;
    return entry.result;
  };

  async function turn(endpoint) {
    if (!(endpointGapMs > 0)) return;
    const t = now();
    const at = Math.max(t, nextStart.get(endpoint) ?? 0);
    keep(nextStart, endpoint, at + endpointGapMs, (next) => next <= now());
    if (at > t) await wait(at - t);
  }

  async function make(proxy, test) {
    let entry;
    try {
      await turn(endpointOf(proxy));
      entry = { result: await reach(proxy), at: now() };
    } catch (error) {
      entry = { error, at: now() }; // a test that broke still counts: no new one right away
    }
    if (gapMs > 0) keep(made, test, entry, old);
    running.delete(test);
    return entry;
  }

  const health = {
    /** Try a saved proxy (as savedProxies gives it). A test that broke is given again as the same rejection. */
    reach(proxy) {
      const key = keyOf(proxy);
      const test = testOf(proxy);
      const last = made.get(test);
      if (last && now() - last.at < gapMs) return Promise.resolve().then(() => answer(key, last));
      if (!running.has(test)) running.set(test, Promise.resolve().then(() => make(proxy, test)));
      return running.get(test).then((entry) => answer(key, entry));
    },
    /** 'lost' | 'auth' while a failed test is recent, else null. Takes a saved proxy or a view of the book. */
    down(proxy) {
      const last = seen.get(keyOf(proxy));
      if (!last || 'error' in last || now() - last.at >= lostMs) return null;
      const kind = reachKind(last.result);
      return DOWN.has(kind) ? kind : null;
    },
    /** The ids of those that did not connect lately. */
    downIds: (proxies) => proxies.filter((p) => health.down(p)).map((p) => String(p.id ?? p.proxyId)),
    /** How many answers are remembered. */
    get size() { return Math.max(seen.size, made.size, nextStart.size); },
  };
  return health;
}
