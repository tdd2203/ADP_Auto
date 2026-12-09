// Country of a saved proxy's exit IP, from what AdsPower itself records. This tool asks no IP service of its own
// and never guesses: no measurement -> an error with a code.
//
// Measured 2026-12-03 (macOS, TEST profiles on the three test proxies, hidden): create-browser and an open with
// proxy_detection '0' leave get-browser-list's ip_country empty; an open with proxy_detection '1' (AdsPower's own
// check, shown on its start page) fills ip and ip_country within about 1.5 s of the open returning, and they stay
// after the close. get-proxy-list has no country field; the recycle bin list has none either.
//
// A profile this tool moved to another proxy counts for none while it still shows its old ip.
//
// Sources, in order:
//   'open'     this tool's own measurement (measureProfileCountry), remembered per proxy in data/
//   'profiles' ip_country of the profiles that use the proxy now (same host, port and user), if they all agree.
//              AdsPower does not say when it measured that, so measuredAt is null; a profile whose proxy was
//              changed and not reopened with detection since could still carry the old proxy's country.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** A remembered measurement older than this is not used (an exit IP can move). */
export const PROXY_COUNTRY_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

/** open-browser options under which AdsPower fills ip_country. */
export const COUNTRY_OPEN = Object.freeze({ headless: '1', ip_tab: '0', proxy_detection: '1', last_opened_tabs: '0' });

export class ProxyCountryError extends Error {
  /** @param {'PROXY_NOT_FOUND'|'PROXY_COUNTRY_UNMEASURED'|'PROXY_COUNTRY_CONFLICT'|'PROFILE_NOT_FOUND'|'PROFILE_NO_PROXY'|'PROFILE_HAS_COUNTRY'|'PROFILE_OPEN'} code */
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'ProxyCountryError';
    this.code = code;
    Object.assign(this, extra);
  }
}

/** A name proxy-probe.js gives a probe. */
export const isProbeName = (name) => /^PROBE-p[^-]+-[0-9a-f]{6}$/.test(String(name ?? ''));

export const countryCode = (v) => (/^[a-z]{2}$/i.test(String(v ?? '').trim()) ? String(v).trim().toUpperCase() : null);

/** Host, port and user: two users of one gateway can leave from different countries. */
const endpoint = (host, port, user) => {
  const h = String(host ?? '').trim().toLowerCase();
  return h ? JSON.stringify([h, String(port ?? '').trim(), String(user ?? '')]) : null;
};
export const ofProxy = (p) => endpoint(p.host, p.port, p.user);
export const ofProfile = (p) => endpoint(p.user_proxy_config?.proxy_host, p.user_proxy_config?.proxy_port, p.user_proxy_config?.proxy_user);
// The cache holds a digest only, so no proxy login reaches the file.
export const digest = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** { proxies: id -> measurement, moved: profile id -> digest of the ip it showed when changeProfileProxy moved it }. */
function readCache(file) {
  const part = (v) => (v && typeof v === 'object' ? v : {});
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { proxies: part(data?.proxies), moved: part(data?.moved) };
  } catch {
    return { proxies: {}, moved: {} }; // missing or damaged: nothing remembered, which only means "measure again"
  }
}

function write(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
    fs.renameSync(tmp, file);
  } catch (err) {
    // The file system's own message holds the full path.
    throw new Error(`Không ghi được data/proxy-country.json (${err.code ?? 'lỗi ghi'}).`);
  }
}

function remember(file, proxyId, entry) {
  const data = readCache(file);
  data.proxies[proxyId] = entry;
  write(file, data);
}

/** Drop the measurements of saved proxies that no longer exist. Writes only when one of them was remembered. */
export function forgetProxies(file, proxyIds) {
  const data = readCache(file);
  const known = proxyIds.map(String).filter((id) => Object.hasOwn(data.proxies, id));
  if (!known.length) return;
  for (const id of known) delete data.proxies[id];
  write(file, data);
}

// Measured 2026-12-03 (TEST, hidden): after update-browser {proxyid} a profile keeps the old proxy's ip and ip_country
// until it is opened again with the proxy check, which writes a new ip.
/** Note that a profile is being moved while its record still shows `ip`: until it shows another, its country counts for no proxy. */
export function noteMoved(file, profileId, ip) {
  const data = readCache(file);
  data.moved[profileId] = digest(String(ip ?? ''));
  write(file, data);
}

const leftOver = (moved, profile) => moved[profile.profile_id] === digest(String(profile.ip ?? ''));

/** A test of the notes as they are now: does this profile's record still show what it showed before it was moved? */
export function leftOverProfiles(file) {
  const { moved } = readCache(file);
  return (profile) => leftOver(moved, profile);
}

export async function savedProxies(ads, account) {
  const all = [];
  for (let page = 1; ; page++) {
    const data = await ads.call('get-proxy-list', { page, limit: 200 }, { account });
    const list = data?.list ?? [];
    all.push(...list);
    if (list.length < 200) return all;
  }
}

function resolve(proxy, profiles, cached, { now, maxAgeMs, moved }) {
  const here = ofProxy(proxy);
  const age = cached ? now - Date.parse(cached.measuredAt) : NaN;
  if (here && cached?.endpoint === digest(here) && countryCode(cached.country) && age <= maxAgeMs) {
    return { country: countryCode(cached.country), source: 'open', measuredAt: cached.measuredAt };
  }
  const seen = here ? profiles.filter((p) => ofProfile(p) === here && !isProbeName(p.name) && !leftOver(moved, p)).map((p) => countryCode(p.ip_country)).filter(Boolean) : [];
  const countries = [...new Set(seen)].sort();
  if (countries.length === 1) return { country: countries[0], source: 'profiles', measuredAt: null, profiles: seen.length };
  if (countries.length > 1) {
    return { error: 'PROXY_COUNTRY_CONFLICT', countries, message: `Các profile dùng proxy này ghi nước khác nhau (${countries.join(', ')}): cần đo lại.` };
  }
  return { error: 'PROXY_COUNTRY_UNMEASURED', message: 'Chưa đo được nước của proxy này: chưa profile nào mở qua nó với kiểm tra proxy của AdsPower.' };
}

/**
 * Countries of saved proxies. Read-only: one get-proxy-list and one profile list, both through the queue.
 * @param {import('./index.js').AdsPower} ads
 * @param {object} [options]
 * @param {(string|number)[]} [options.proxyIds]  default: every saved proxy
 * @param {object[]} [options.profiles]  raw get-browser-list items the caller already holds (with user_proxy_config)
 * @param {object[]} [options.saved]  raw get-proxy-list items the caller already holds
 * @returns {Promise<Map<string, {country:string, source:'open'|'profiles', measuredAt:string|null, profiles?:number}
 *                            | {error:string, message:string, countries?:string[]}>>}  one entry per proxy id asked
 */
export async function proxyCountries(ads, { proxyIds, profiles, saved, account, maxAgeMs = PROXY_COUNTRY_MAX_AGE_MS, now = Date.now() } = {}) {
  const proxies = new Map((saved ?? await savedProxies(ads, account)).map((p) => [String(p.proxy_id), p]));
  const list = profiles ?? await ads.listProfiles({}, { account });
  const cache = readCache(ads.cfg.proxyCountryFile);
  return new Map((proxyIds?.map(String) ?? [...proxies.keys()]).map((id) => {
    const proxy = proxies.get(id);
    if (!proxy) return [id, { error: 'PROXY_NOT_FOUND', message: `AdsPower không có proxy đã lưu số ${id}.` }];
    return [id, resolve(proxy, list, cache.proxies[id], { now, maxAgeMs, moved: cache.moved })];
  }));
}

/**
 * One saved proxy's country, or ProxyCountryError. Same options as proxyCountries.
 * @returns {Promise<{country:string, source:'open'|'profiles', measuredAt:string|null, profiles?:number}>}
 */
export async function proxyCountry(ads, proxyId, options = {}) {
  const found = (await proxyCountries(ads, { ...options, proxyIds: [proxyId] })).get(String(proxyId));
  if (found.error) throw new ProxyCountryError(found.error, found.message, { proxyId: String(proxyId), countries: found.countries });
  return found;
}

/**
 * Measure by opening a profile that has NO ip_country yet (hidden, AdsPower's proxy detection on), then close it.
 * The result is remembered for the saved proxy the profile uses, if it uses one (proxyId: which one, when several
 * saved proxies share the endpoint). `saved`: the get-proxy-list items the caller already holds (no second read).
 * The open loads AdsPower's start page, so the profile no longer counts as freshly created (rule 1:
 * deleteFreshProfiles refuses it). Creates and deletes nothing (probing an unused proxy: proxy-probe.js).
 * @returns {Promise<{country:string, source:'open', measuredAt:string, proxyId:string|null}>}
 */
export async function measureProfileCountry(ads, profileId, { account, proxyId: asked, saved, onRead, timeoutMs = 20_000, pollMs = 1000, now = Date.now } = {}) {
  // By id, never the first of the list: a filter that was ignored would hand over another profile.
  const read = async () => (await ads.listProfiles({ profile_id: [profileId] }, { account })).find((p) => String(p.profile_id) === String(profileId)) ?? null;
  const before = await read();
  onRead?.(before, 'before');
  if (!before) throw new ProxyCountryError('PROFILE_NOT_FOUND', `Không thấy profile ${profileId}.`);
  const here = ofProfile(before);
  if (!here) throw new ProxyCountryError('PROFILE_NO_PROXY', `Profile ${profileId} không có proxy: không đo, để khỏi lấy nước của IP máy này.`);
  // An old value cannot be told from a new one.
  if (before.ip_country) throw new ProxyCountryError('PROFILE_HAS_COUNTRY', `Profile ${profileId} đã có ip_country: chỉ đo trên profile chưa có, để không nhầm số cũ.`);
  if ((await ads.getActive(profileId)).active) throw new ProxyCountryError('PROFILE_OPEN', `Profile ${profileId} đang mở: không đóng trình duyệt của người khác để đo.`);

  let after = null;
  const readOpen = async () => {
    after = await read();
    onRead?.(after, 'open');
  };
  await ads.withProfile(profileId, async () => {
    const deadline = now() + timeoutMs;
    await readOpen(); // at once: this is where the stamp of our own open is taken
    while (!countryCode(after?.ip_country) && now() < deadline) {
      await new Promise((r) => setTimeout(r, pollMs));
      await readOpen();
    }
  }, COUNTRY_OPEN);

  const country = countryCode(after?.ip_country);
  if (!country || ofProfile(after) !== here) {
    throw new ProxyCountryError('PROXY_COUNTRY_UNMEASURED', `AdsPower không ghi nước cho profile ${profileId} sau ${Math.round(timeoutMs / 1000)} giây mở: proxy không ra mạng, hoặc kiểm tra proxy lỗi.`);
  }
  const measuredAt = new Date(now()).toISOString();
  // Two saved proxies can share one endpoint: the one the caller asked about wins.
  const same = (saved ?? await savedProxies(ads, account)).filter((p) => ofProxy(p) === here);
  const proxy = same.find((p) => String(p.proxy_id) === String(asked)) ?? same[0];
  const proxyId = proxy ? String(proxy.proxy_id) : null;
  if (proxyId) remember(ads.cfg.proxyCountryFile, proxyId, { country, measuredAt, endpoint: digest(here) });
  return { country, source: 'open', measuredAt, proxyId };
}

/**
 * Keep the country of the saved proxies these profiles are on, before the profiles are deleted (owner 2026-12-09: a
 * deleted profile's proxy could not be used again). Until then the country of such a proxy may come only from the
 * ip_country AdsPower recorded on these profiles ('profiles' above); once they are gone it is "unmeasured", and an
 * unmeasured proxy is never picked. Written as a remembered measurement of that same endpoint, only when it is what
 * proxyCountries reads now (no own measurement of this endpoint, every listed profile on it agrees, none left over
 * from a move), it is one of these profiles' own ip_country, and their last open (AdsPower fills ip_country on an
 * open) is within maxAgeMs: measuredAt is that open, so the 30-day limit counts from it. Read-only toward AdsPower.
 * @param {object[]} gone  raw get-browser-list items about to be deleted
 * @param {object} [options]
 * @param {object[]} [options.profiles]  the whole raw profile list as it is now (still holding `gone`); default: read
 * @param {object[]} [options.saved]  raw get-proxy-list items; default: read
 * @returns {Promise<string[]>} the proxy ids whose country was written
 */
export async function keepProfileCountries(ads, gone, { profiles, saved, account, maxAgeMs = PROXY_COUNTRY_MAX_AGE_MS, now = Date.now() } = {}) {
  const leaving = (gone ?? []).filter((p) => p && ofProfile(p) && countryCode(p.ip_country) && !isProbeName(p.name));
  if (!leaving.length) return [];
  const proxies = saved ?? await savedProxies(ads, account);
  const asked = proxies.filter((p) => leaving.some((g) => ofProfile(g) === ofProxy(p)));
  if (!asked.length) return [];
  const list = profiles ?? await ads.listProfiles({}, { account });
  const all = [...list, ...leaving.filter((g) => !list.some((p) => String(p.profile_id) === String(g.profile_id)))];
  const found = await proxyCountries(ads, { proxyIds: asked.map((p) => String(p.proxy_id)), profiles: all, saved: proxies, maxAgeMs, now });
  const { moved } = readCache(ads.cfg.proxyCountryFile);
  const kept = [];
  for (const proxy of asked) {
    const id = String(proxy.proxy_id);
    const r = found.get(id);
    if (r?.source !== 'profiles') continue;
    const here = ofProxy(proxy);
    const opens = leaving
      .filter((g) => ofProfile(g) === here && countryCode(g.ip_country) === r.country && !leftOver(moved, g))
      .map((g) => Number(g.last_open_time) * 1000)
      .filter((t) => Number.isFinite(t) && t > 0 && t <= now && now - t <= maxAgeMs);
    if (!opens.length) continue;
    remember(ads.cfg.proxyCountryFile, id, { country: r.country, measuredAt: new Date(Math.max(...opens)).toISOString(), endpoint: digest(here), from: 'profile' });
    kept.push(id);
  }
  return kept;
}
