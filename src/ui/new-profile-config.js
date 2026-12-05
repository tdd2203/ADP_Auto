// The "Cấu hình" screen: what a new profile will be, which items can be changed, how each value is rated, and the
// score a profile is expected to get. Everything is decided in src/browser/adspower (parameterCatalog, forecastScore,
// set/resetNewProfileSettings, proxyCountries); this module only shapes it for the page and turns its errors into
// short Vietnamese. The country is never chosen on the page: it is the measured country of the saved proxies.
import { parameterCatalog } from '../browser/adspower/param-catalog.js';
import { forecastScore } from '../browser/adspower/score-forecast.js';
import { EDITABLE, layoutFor } from '../browser/adspower/setting-options.js';

const LAYOUT_TTL_MS = 5 * 60_000;
const COUNTRY_TTL_MS = 30_000;
import { COUNTRY_LANGUAGE_LISTS } from '../browser/adspower/index.js';
import { HttpError } from './jobs.js';
import { proxyCountryOf, countryReason } from './actions.js';

const label = (key) => EDITABLE[key]?.label ?? 'Mục này';

/** A SettingsError as an HttpError with a short Vietnamese sentence (no file path, no code name); anything else as is. */
export function settingsError(err) {
  if (err?.name !== 'SettingsError') return err;
  const text = {
    SETTING_UNKNOWN: 'Mục này không còn trong cấu hình: tải lại trang.',
    SETTING_LOCKED: 'Mục này bị khóa, không đổi được.',
    SETTING_VALUE: `${label(err.key)}: giá trị không hợp lệ.`,
    SETTING_REJECTED: `${label(err.key)}: giá trị này bị loại khi kiểm tra sau khi tạo, không lưu được.`,
    SETTINGS_BROKEN: 'File cài đặt profile mới bị hỏng: bấm "Đặt lại mặc định".',
    SETTINGS_BUSY: 'Cài đặt đang được ghi ở nơi khác: thử lại sau giây lát.',
  }[err.code] ?? 'Không lưu được cài đặt.';
  const status = { SETTINGS_BUSY: 503, SETTINGS_BROKEN: 409, SETTING_LOCKED: 409 }[err.code] ?? 400;
  return Object.assign(new HttpError(status, text), { code: err.code });
}

/**
 * Countries of the saved proxies, for the page: no host, no login. `profiles`: the RAW get-browser-list the monitor
 * holds (the match needs the proxy user); empty -> the wrapper reads the list itself.
 * @returns {Promise<{id:string, country:string|null, reason:string|null}[]>}
 */
export async function proxyCountryList(ads, profiles) {
  const map = await ads.proxyCountries({ profiles: profiles?.length ? profiles : undefined });
  return [...map.keys()].map((id) => {
    const country = proxyCountryOf(map, id);
    return { id, country, reason: country ? null : countryReason(map, id) };
  });
}

/** Usable countries and how many proxies each has, most proxies first. */
export function countryChoices(list) {
  const n = new Map();
  for (const p of list) if (p.country) n.set(p.country, (n.get(p.country) ?? 0) + 1);
  return [...n].map(([code, proxies]) => ({ code, proxies })).sort((a, b) => b.proxies - a.proxies || a.code.localeCompare(b.code));
}

const cleanCountry = (c) => {
  const code = String(c ?? '').trim().toUpperCase();
  if (!code) return null;
  if (!COUNTRY_LANGUAGE_LISTS[code]) throw new HttpError(400, `Nước "${code}" không có trong bảng ngôn ngữ`);
  return code;
};

/** The values in force of a patch, with their rating (the catalog of the country being shown). */
function ratedValues(catalog, patch) {
  const out = [];
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === null) continue;
    const item = catalog.find((i) => i.key === key);
    if (!item) continue;
    const values = EDITABLE[key]?.byCountry ? Object.values(value ?? {}).flat().filter((v) => v !== null) : [value].flat();
    for (const v of values) {
      const o = item.options.find((x) => x.value === v);
      if (o) out.push({ key, label: item.label, value: o.label, rating: o.rating, reason: o.reason });
    }
  }
  return out;
}

/**
 * @param {object} deps
 * @param {import('../browser/adspower/index.js').AdsPower} deps.ads
 * @param {() => object[]} [deps.rawProfiles] the monitor's raw profile list
 * @param {'windows'|'mac'} [deps.os] for tests; default this computer
 */
export function createNewProfileConfig({ ads, rawProfiles = () => [], os, now = Date.now } = {}) {
  const chipOs = () => ({ ...(os ? { os } : {}), ...(ads.hostChip !== undefined ? { hostChip: ads.hostChip } : {}) });
  // Reading this computer's screens is a system command (about 1 s, measured 2026-12-03), and the catalog and the
  // forecast each read them again: read once here and pass it on, so a change of a control stays instant.
  let layout = { at: -Infinity, value: undefined };
  const hostLayout = () => {
    if (now() - layout.at > LAYOUT_TTL_MS) layout = { at: now(), value: layoutFor(chipOs()) };
    return layout.value;
  };
  const host = () => ({ ...chipOs(), hostLayout: hostLayout() });
  // The countries of the proxies (two rate-limited list calls, about 1.4 s): kept 30 s, forgotten when a job changes.
  let countryCache = null;

  /** Saved choices; a damaged or no longer valid file is reported, never replaced by the defaults in silence. */
  function saved() {
    try {
      const s = ads.getNewProfileSettings();
      return { overrides: s.overrides, updatedAt: s.updated_at ?? null, problem: null };
    } catch (err) {
      return { overrides: {}, updatedAt: null, problem: settingsError(err).message };
    }
  }

  function view(country, countries) {
    const kernelSettings = ads.getKernelSettings();
    let s = saved();
    let catalog;
    try {
      catalog = parameterCatalog({ ...host(), country: country ?? undefined, settings: s.overrides, kernelSettings });
    } catch (err) {
      // Saved values this computer no longer accepts: shown as a problem, the screen still opens on the defaults.
      s = { ...s, overrides: {}, problem: `Cài đặt đã lưu không còn hợp lệ: ${settingsError(err).message} Bấm "Đặt lại mặc định".` };
      catalog = parameterCatalog({ ...host(), country: country ?? undefined, settings: {}, kernelSettings });
    }
    const forecast = country ? forecastScore({ ...host(), country, settings: s.overrides, kernelSettings }) : null;
    return { country, countries, saved: s.overrides, updatedAt: s.updatedAt, problem: s.problem, catalog, forecast };
  }

  async function countriesNow() {
    if (countryCache && now() - countryCache.at < COUNTRY_TTL_MS) return countryCache.list;
    const at = now();
    const list = countryChoices(await proxyCountryList(ads, rawProfiles()));
    countryCache = { at, list };
    return list;
  }

  /** The country to show: the one asked for if a proxy has it, else the one with most proxies, else none. */
  function pick(asked, countries) {
    const code = cleanCountry(asked);
    return countries.some((c) => c.code === code) ? code : countries[0]?.code ?? null;
  }

  return {
    async get({ country } = {}) {
      const countries = await countriesNow();
      return view(pick(country, countries), countries);
    },

    /** The expected score of choices not saved yet. Pure: nothing is written. */
    forecast({ country, settings = {} } = {}) {
      const code = cleanCountry(country);
      if (!code) return null;
      try {
        return forecastScore({ ...host(), country: code, settings, kernelSettings: ads.getKernelSettings() });
      } catch (err) {
        throw settingsError(err);
      }
    },

    /**
     * Save a patch (key -> value; null = back to the default). A value rated risky is saved only when the request
     * says so (acceptRisk), after the page asked the person: the same latch as the typed name before a delete.
     */
    async save({ patch, country, acceptRisk = false } = {}) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length) throw new HttpError(400, 'Chưa đổi mục nào');
      const code = cleanCountry(country);
      let catalog;
      try {
        catalog = parameterCatalog({ ...host(), country: code ?? undefined, settings: {}, kernelSettings: ads.getKernelSettings() });
      } catch (err) {
        throw settingsError(err);
      }
      const risky = ratedValues(catalog, patch).filter((v) => v.rating === 'rui-ro');
      if (risky.length && acceptRisk !== true) {
        throw Object.assign(new HttpError(409, `Cần xác nhận giá trị rủi ro: ${risky.map((r) => `${r.label} = ${r.value}`).join('; ')}`), { risky });
      }
      try {
        await ads.setNewProfileSettings(patch, os ? { os } : {});
      } catch (err) {
        throw settingsError(err);
      }
      const countries = await countriesNow().catch(() => []);
      return view(pick(code, countries) ?? code, countries);
    },

    /** Back to the defaults: the keys given, or everything (also a damaged file). */
    async reset({ keys, country } = {}) {
      const code = cleanCountry(country);
      const list = keys == null ? undefined : [keys].flat().map(String);
      try {
        await ads.resetNewProfileSettings(list, os ? { os } : {});
      } catch (err) {
        throw settingsError(err);
      }
      const countries = await countriesNow().catch(() => []);
      return view(pick(code, countries) ?? code, countries);
    },

    proxies: () => proxyCountryList(ads, rawProfiles()),
    /** A job started or ended (a probe measured a proxy, a create used one): read the countries again next time. */
    forget() {
      countryCache = null;
    },
    /** Read the screens once at start, so the first open of Cấu hình does not wait for it. */
    warm() {
      hostLayout();
    },
  };
}
