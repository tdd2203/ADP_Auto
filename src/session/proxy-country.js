// Detect a proxy's EXIT country (so a new/recreated profile's navigator.languages can be pinned clean,
// without the injected "fr-FR" that matches neither the IP nor the timezone), and pin it.
//
// How it stays correct and private:
// - The country comes from the OPENED profile, which AdsPower routes through the proxy. The signal we
//   read is the profile's own time zone (Intl ...timeZone), which AdsPower derives from the proxy's exit
//   IP (automatic_timezone:'1'). So we learn the PROXY's location, never this machine's, and nothing
//   about the host leaves (rule [[no-host-info-proxy-mandatory]]).
// - timezone -> country is a static offline table (timezones.js): no external service, no rate limit,
//   no data sent anywhere. An optional IP-geo HTTP fallback (ipwho.is-style) is OFF by default and, when
//   enabled via env, is fetched FROM INSIDE the profile (so it exits through the proxy too) with
//   credentials omitted and no user/project data in the request. The free services are rate-limited, so
//   this is a fallback only.
// - Results are cached per proxy (a non-secret hash key: no password, no raw credentials) under data/
//   (git-ignored), with a TTL, so a rotating proxy is re-checked but a stable one is looked up once.
//
// Scope: this is src/session zone. It CALLS the API zone (ads.writeLanguages, languagesForCountry) and
// does not reimplement them. createProfile already pins from options.country for NEW profiles; this fills
// the gap the API-fingerprint audit left: proxies AdsPower has no stored country for (the common case),
// where the country has to be detected from the exit IP at open time.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PROJECT_ROOT, languagesForCountry } from '../adspower/index.js';
import { evaluateInNewTab } from '../adspower/cdp.js';
import { timezoneToCountry } from './timezones.js';

/** Where detected countries are cached (git-ignored data/). */
export const DEFAULT_CACHE_FILE = path.join(PROJECT_ROOT, 'data', 'proxy-country-cache.json');
/** A cached country is reused for this long, then re-detected (a proxy may rotate to another country). */
export const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
/** Neutral page the probe runs on (same one the fingerprint probe uses): no account, secure https. */
export const PROBE_URL = 'https://example.com/';

// ---- pure helpers (unit-tested without AdsPower / network) ----------------------------------

/** Uppercase ISO-3166 alpha-2, or null. Rejects full names and anything that is not two letters. */
export function normalizeCountry(code) {
  const c = String(code ?? '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(c) ? c : null;
}

/**
 * ISO-2 country from an IP-geo JSON response, or null. Handles the shapes of the common free services:
 * ipwho.is / ipapi.co (`country_code`), ipinfo.io / ipapi.co (`country`, already ISO-2), ip-api.com
 * (`countryCode`). A full country NAME (ipwho.is `country`) is rejected by normalizeCountry, so only the
 * ISO-2 fields win. Pure.
 */
export function parseGeoCountry(obj) {
  if (!obj || typeof obj !== 'object') return null;
  return (
    normalizeCountry(obj.country_code) ??
    normalizeCountry(obj.countryCode) ??
    normalizeCountry(obj.country) ??
    null
  );
}

/**
 * Country from a probe result { timezone, geo }, preferring the offline time-zone mapping and falling
 * back to the (opt-in) IP-geo response. Pure.
 * @returns {{country:string|null, source:'timezone'|'ip-geo'|null, timezone:string|null}}
 */
export function countryFromProbe(probe) {
  const timezone = (probe && typeof probe === 'object' && typeof probe.timezone === 'string') ? probe.timezone : null;
  const fromTz = timezoneToCountry(timezone);
  if (fromTz) return { country: fromTz, source: 'timezone', timezone };
  const fromGeo = parseGeoCountry(probe?.geo);
  if (fromGeo) return { country: fromGeo, source: 'ip-geo', timezone };
  return { country: null, source: null, timezone };
}

/**
 * A stable, NON-SECRET cache key for a proxy. Accepts a saved-proxy id (string or {proxyid}/{id}) or an
 * inline user_proxy_config (or a wrapper {user_proxy_config}). The config key is a hash of the
 * identifying fields WITHOUT the password, so the cache file never stores credentials. null when there
 * is nothing identifying (so detection still runs but is not cached). Pure.
 */
export function proxyCacheKey(proxy) {
  if (proxy === null || proxy === undefined) return null;
  if (typeof proxy === 'string') return proxy.trim() ? `id:${proxy.trim()}` : null;
  if (proxy.proxyid ?? proxy.proxyId ?? proxy.id) return `id:${proxy.proxyid ?? proxy.proxyId ?? proxy.id}`;
  const cfg = proxy.user_proxy_config ?? proxy;
  if (!cfg || typeof cfg !== 'object') return null;
  if (!cfg.proxy_host && !cfg.proxy_url) return null;
  const parts = ['proxy_soft', 'proxy_type', 'proxy_host', 'proxy_port', 'proxy_user', 'proxy_url']
    .map((k) => `${k}=${cfg[k] ?? ''}`)
    .join('|');
  const hash = crypto.createHash('sha256').update(parts).digest('hex').slice(0, 16);
  return `cfg:${hash}`;
}

/**
 * Optional IP-geo endpoints, OFF unless configured. Read from env so no user/project data is hardcoded:
 * - ADS_GEO_ENDPOINTS: comma-separated URLs that return JSON with an ISO-2 country field.
 * - ADS_IPINFO_TOKEN: convenience for ipinfo.io (used only if ADS_GEO_ENDPOINTS is unset).
 * The URLs must contain no personal data; the token is a service credential from .env, not user PII.
 * Pure.
 */
export function geoEndpoints(env = process.env) {
  const raw = env?.ADS_GEO_ENDPOINTS;
  if (raw && String(raw).trim()) {
    return String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  }
  const token = env?.ADS_IPINFO_TOKEN;
  if (token && String(token).trim()) return [`https://ipinfo.io/json?token=${encodeURIComponent(String(token).trim())}`];
  return [];
}

/**
 * The in-page probe expression and the URL to run it on. Reads the time zone always; fetches the IP-geo
 * endpoints only when some are configured. fetch is credentials:'omit', cache:'no-store' and carries no
 * custom headers, so nothing identifying is sent. The fetch runs inside the profile, so it exits through
 * the proxy. Returns a JSON-serialisable object.
 */
export function buildExitProbe(endpoints = [], url = PROBE_URL) {
  const list = JSON.stringify(Array.isArray(endpoints) ? endpoints : []);
  const expression = `(async () => {
  const out = { timezone: null, geo: null, geoUrl: null };
  try { out.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (e) {}
  const endpoints = ${list};
  for (const u of endpoints) {
    try {
      const r = await fetch(u, { credentials: 'omit', cache: 'no-store', redirect: 'follow' });
      if (!r.ok) continue;
      out.geo = await r.json();
      out.geoUrl = u;
      break;
    } catch (e) {}
  }
  return out;
})()`;
  return { url, expression };
}

// ---- cache (data/, git-ignored) -------------------------------------------------------------

/** Read the cache file, or an empty cache. Never throws (a corrupt/missing file = empty). */
export function readCache(file = DEFAULT_CACHE_FILE) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data && typeof data === 'object' && data.proxies && typeof data.proxies === 'object') return data;
  } catch {
    // missing or unreadable: treat as empty
  }
  return { version: 1, proxies: {} };
}

/** Fresh cache entry for a key, or null (missing or older than maxAgeMs). Pure given the cache object. */
export function cacheGet(cache, key, { maxAgeMs = DEFAULT_MAX_AGE_MS, now = Date.now() } = {}) {
  if (!key) return null;
  const hit = cache?.proxies?.[key];
  if (!hit || !hit.country) return null;
  const at = Date.parse(hit.detected_at ?? '');
  if (!Number.isFinite(at) || now - at >= maxAgeMs) return null;
  return hit;
}

/** Write one entry (country/timezone/source/detected_at) under key. Creates data/ and uses mode 0o600. */
export function writeCacheEntry(file, key, entry) {
  if (!key) return;
  const cache = readCache(file);
  cache.proxies[key] = entry;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cache, null, 2), { mode: 0o600 });
}

// ---- detection (opens the profile) ----------------------------------------------------------

/**
 * Detect the exit country of the proxy a profile uses. Checks the per-proxy cache first; on a miss opens
 * the profile hidden (through its proxy), reads the time zone (and optional IP-geo), maps it to a country
 * and caches it. Never changes the profile. Resolves to { country:null } rather than throwing when it
 * cannot tell (the caller then leaves the language default alone).
 *
 * @param {import('../adspower/index.js').AdsPower} ads
 * @param {object} opts
 * @param {string} [opts.profileId]      profile to open for detection (required unless the cache hits)
 * @param {object} [opts.proxyConfig]    inline user_proxy_config, for the cache key
 * @param {string} [opts.proxyId]        saved proxy id, for the cache key (takes precedence)
 * @param {string} [opts.cacheFile]
 * @param {number} [opts.maxAgeMs]       0 disables the cache
 * @param {object} [opts.env]            for geoEndpoints
 * @param {object} [opts.openOptions]    extra open-browser options
 * @param {string} [opts.probeUrl]
 * @param {() => number} [opts.now]
 * @returns {Promise<{country:string|null, source:string|null, cached:boolean, timezone:string|null, proxyKey:string|null, reason?:string}>}
 */
export async function detectExitCountry(ads, opts = {}) {
  const {
    profileId, proxyConfig, proxyId,
    cacheFile = DEFAULT_CACHE_FILE, maxAgeMs = DEFAULT_MAX_AGE_MS,
    env = process.env, openOptions = {}, probeUrl = PROBE_URL, now = Date.now,
  } = opts;
  const key = proxyCacheKey(proxyId ?? proxyConfig ?? null);

  if (key && maxAgeMs > 0) {
    const hit = cacheGet(readCache(cacheFile), key, { maxAgeMs, now: now() });
    if (hit) return { country: hit.country, source: hit.source ?? 'cache', cached: true, timezone: hit.timezone ?? null, proxyKey: key };
  }
  if (!profileId) return { country: null, source: null, cached: false, timezone: null, proxyKey: key, reason: 'no profileId to open for detection and no fresh cache' };

  const endpoints = geoEndpoints(env);
  const open = { ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0', ...openOptions };
  const runProbe = (url, eps, timeoutMs) => {
    const { expression } = buildExitProbe(eps, url);
    return ads.withProfile(profileId, (session) => evaluateInNewTab(session.ws, expression, { url, timeoutMs }), open);
  };

  let probe;
  try {
    probe = await runProbe(probeUrl, endpoints, 60_000);
  } catch (err) {
    // The neutral page may be blocked by the proxy. The time zone does not need a page, so retry on
    // about:blank (no navigation, no geo fetch) before giving up.
    try {
      probe = await runProbe('about:blank', [], 30_000);
    } catch {
      return { country: null, source: null, cached: false, timezone: null, proxyKey: key, reason: `probe failed: ${err.message}` };
    }
  }

  const { country, source, timezone } = countryFromProbe(probe);
  if (country && key && maxAgeMs > 0) {
    try {
      writeCacheEntry(cacheFile, key, { country, timezone, source, detected_at: new Date(now()).toISOString() });
    } catch {
      // caching is best-effort; a write failure must not fail detection
    }
  }
  return {
    country, source, cached: false, timezone, proxyKey: key,
    reason: country ? undefined : `exit country unresolved (timezone ${timezone ?? 'n/a'})`,
  };
}

/**
 * Detect the exit country and, when it maps to a clean navigator.languages list, pin that list onto the
 * profile with the API zone's ads.writeLanguages (direct Local-API update; takes effect at the next
 * open). Fail-safe: never throws for a detection / write problem — it returns a report instead, so the
 * caller's profile creation is never jeopardised by language cleaning.
 *
 * Call AFTER create and BEFORE the profile is handed off for use (but for the cache-recreate path, AFTER
 * the cache is restored, so the delicate priming/copy recipe in cache.js is untouched).
 *
 * @param {import('../adspower/index.js').AdsPower} ads
 * @param {string} profileId
 * @param {object} [options] detection options (see detectExitCountry) plus:
 * @param {(c:string)=>string[]|null} [options.languagesFor] default languagesForCountry
 * @param {boolean} [options.dryRun] detect and report, but do not write
 * @returns {Promise<{country:string|null, source:string|null, cached:boolean, timezone:string|null,
 *   applied:boolean, languages:string[]|null, skipped?:string, error?:string}>}
 */
export async function cleanLanguagesForProfile(ads, profileId, options = {}) {
  const { languagesFor = languagesForCountry, dryRun = false, ...detectOpts } = options;
  let det;
  try {
    det = await detectExitCountry(ads, { profileId, ...detectOpts });
  } catch (err) {
    return { country: null, source: null, cached: false, timezone: null, applied: false, languages: null, error: `detection failed: ${err.message}` };
  }
  const report = {
    country: det.country, source: det.source ?? null, cached: Boolean(det.cached),
    timezone: det.timezone ?? null, applied: false, languages: null,
  };
  if (!det.country) {
    report.skipped = det.reason ?? 'exit country not resolved';
    return report;
  }
  const languages = languagesFor(det.country);
  if (!languages) {
    report.skipped = `no clean language list for ${det.country}; left AdsPower's default`;
    return report;
  }
  report.languages = languages;
  if (dryRun) {
    report.skipped = 'dry run (not written)';
    return report;
  }
  if (typeof ads.writeLanguages !== 'function') {
    report.skipped = 'ads.writeLanguages unavailable (API zone not integrated yet)';
    return report;
  }
  try {
    await ads.writeLanguages(profileId, { languages });
    report.applied = true;
  } catch (err) {
    report.error = err.message;
  }
  return report;
}
