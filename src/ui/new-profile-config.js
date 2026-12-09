// The "Cấu hình" screen: what a new profile will be, which items can be changed, how each value is rated, and the
// score a profile is expected to get. Everything is decided in src/browser/adspower (parameterCatalog, forecastScore,
// set/resetNewProfileSettings, proxyCountries); this module only shapes it for the page and turns its errors into
// short Vietnamese. The country is never chosen on the page: it is the measured country of the saved proxies.
import { parameterCatalog } from '../browser/adspower/param-catalog.js';
import { forecastScore } from '../browser/adspower/score-forecast.js';
import { EDITABLE, layoutFor } from '../browser/adspower/setting-options.js';
import { detectHostOs, assertHostOs, hostGpuChip } from '../platform/index.js';
import { noiseFields, noiseFieldsOf, noiseOverrides, defaultNoiseMode } from '../browser/adspower/batch-create.js';

const LAYOUT_TTL_MS = 5 * 60_000;
const COUNTRY_TTL_MS = 30_000;
const WARM_RETRY_MS = [2_000, 5_000, 15_000, 30_000]; // AdsPower closed at start: ask again later, the last gap for ever
import { createSwr } from './swr-cache.js';
import { COUNTRY_LANGUAGE_LISTS } from '../browser/adspower/index.js';
import { HttpError } from './jobs.js';
import { proxyCountryOf, countryReason } from './actions.js';

// Noise (canvas, WebGL image, clientRects) is set freely here, item by item, in every combination the backend can rate (noiseRatingTable);
// a combination that is unmeasured is shown as such, not refused. The create dialog has no noise control: a creation uses what is saved here.
const NOISE_SET = ['canvas', 'webgl_image', 'client_rects'];
const MODE_RULE = Object.freeze({ file: 'src/browser/adspower/noise-modes.js', quote: 'No other combination of the four fields is supported.' });
const ONLY_ALL_ON = 'Windows chưa đo mức giữa';
const NOT_MEASURED = 'Tổ hợp nhiễu này chưa đo';
const SAVED_ASKEW = 'Nhiễu đã lưu bị lệch. Bấm "Đặt lại mặc định"';

/** The noise fields a new profile of this host gets when nothing is saved (noise-modes.js: the host's default mode). */
const noiseDefaults = (os) => noiseFields(defaultNoiseMode(os ?? detectHostOs()));
/** The four noise fields as saved choices would make them (a null patch value takes the saved one away). */
const noiseResult = (os, ...layers) => {
  const out = noiseDefaults(os);
  for (const layer of layers) {
    for (const key of [...NOISE_SET, 'audio']) {
      if (!(key in layer)) continue;
      if (layer[key] === null) out[key] = noiseDefaults(os)[key];
      else out[key] = String(layer[key]);
    }
  }
  return out;
};

/** The catalog as it is: kept as a pass-through (noise-levels.test.js pins that nothing is locked). */
// Nothing is locked any more (owner 2026-12-06: «nó chỉ tắt thôi chứ không phải không cho bật lại. đừng có hard code»): the backend's
// setting-options.js rates every value (Windows: only what the host allows), this file only refuses what the host cannot make.
export const lockNoise = (catalog) => catalog;
/** The three switchable noise items; a combination is their three values in this order ('010' = canvas off, WebGL image on, rects off). */
const comboKey = (fields) => NOISE_SET.map((k) => String(fields[k])).join('');
const COMBOS = Array.from({ length: 8 }, (_, i) => i.toString(2).padStart(3, '0'));

/**
 * The values of the three noise items rated for EVERY combination of the three (owner 2026-12-06: "đừng có hard code"): the
 * backend rates a value by the combination it makes with the other two (setting-options.js, ctx.noise), so the page picks
 * the row of the combination currently on screen and a click on one item re-rates the other two at once, with no request.
 * Built here with the backend's own option functions (param-catalog.js does not pass ctx.noise).
 * @returns {Record<string, Record<string, object[]>>} combo -> item key -> options
 */
export function noiseRatingTable({ os, hostChip, hostLayout, country } = {}) {
  const hostOs = assertHostOs(os ?? detectHostOs());
  const chip = hostChip !== undefined ? hostChip : (hostOs === 'mac' ? hostGpuChip() : null);
  const table = {};
  for (const combo of COMBOS) {
    const noise = Object.fromEntries(NOISE_SET.map((k, i) => [k, combo[i]]));
    table[combo] = Object.fromEntries(NOISE_SET.map((key) => [key, EDITABLE[key].options({ os: hostOs, hostChip: chip, hostLayout, country, noise })]));
  }
  return table;
}

/** Why the four noise fields these layers make cannot be made on this host, or null (any combination is fine on macOS). */
function noiseRefusal(os, ...layers) {
  try {
    noiseOverrides(noiseFieldsOf(noiseResult(os, ...layers), os), os ?? detectHostOs());
    return null;
  } catch (err) {
    return /REFUSED/.test(err.code ?? '') ? ONLY_ALL_ON : NOT_MEASURED;
  }
}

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
export function createNewProfileConfig({ ads, rawProfiles = () => [], os, now = Date.now, warmRetryMs = WARM_RETRY_MS, retryMs = 3_000, db = null } = {}) {
  const chipOs = () => ({ ...(os ? { os } : {}), ...(ads.hostChip !== undefined ? { hostChip: ads.hostChip } : {}) });
  // Reading this computer's screens is a system command (about 1 s, measured 2026-12-03), and the catalog and the
  // forecast each read them again: read once here and pass it on, so a change of a control stays instant.
  // The layout is also kept in the local database (`kv`, "host-layout"): a server that has just started answers the first
  // open with the last one at once, and renews it after the answer (owner 2026-12-05: Cấu hình took 556 ms after a restart,
  // the system command blocked the whole server for about 1.5 s). Only the very first run on a computer waits for it.
  const layoutSeed = (() => {
    try {
      const r = db?.kvGet('host-layout');
      return r && 'value' in r ? { at: r.at, value: r.value } : null;
    } catch {
      return null;
    }
  })();
  let layout = layoutSeed ?? { at: -Infinity, value: undefined };
  let layoutRenewing = false;
  const readLayout = () => {
    layout = { at: now(), value: layoutFor(chipOs()) };
    try { db?.kvSet('host-layout', layout.value ?? null, layout.at); } catch { /* the copy is in memory anyway */ }
  };
  const hostLayout = () => {
    if (layout.value === undefined) readLayout(); // nothing known yet: the one time that waits
    else if (now() - layout.at > LAYOUT_TTL_MS && !layoutRenewing) {
      layoutRenewing = true; // old: the answer goes out with the old one, the renewal runs right after it
      setImmediate(() => {
        try { readLayout(); } catch { /* the old one stays */ } finally { layoutRenewing = false; }
      });
    }
    return layout.value;
  };
  const host = () => ({ ...chipOs(), hostLayout: hostLayout() });
  // The countries of the proxies (two rate-limited list calls, 1.4 s to 5 s): a copy served at once and renewed in the
  // background, one build at a time (swr-cache.js; the 1 request a second limit is not loosened). A write that can change
  // them (forget) only makes the copy old; the view never waits for AdsPower (owner 2026-12-05: «load rất lâu»).
  const countrySeed = (() => {
    try {
      const r = db?.kvGet('proxy-countries');
      return r ? { value: r.value, at: r.at } : null;
    } catch {
      return null;
    }
  })();
  const countryList = createSwr(() => proxyCountryList(ads, rawProfiles()), {
    staleMs: COUNTRY_TTL_MS, retryMs, now, seed: countrySeed,
    onBuilt: (value, at) => { try { db?.kvSet('proxy-countries', value, at); db?.markOk('proxy-countries', null, at); } catch { /* the copy is in memory anyway */ } },
    onFailed: (err) => { try { db?.markFail('proxy-countries', err?.code ?? err?.name ?? 'error'); } catch { /* nothing to add */ } },
  });

  /** Saved choices; a damaged or no longer valid file is reported, never replaced by the defaults in silence. */
  function saved() {
    try {
      const s = ads.getNewProfileSettings();
      return { overrides: s.overrides, updatedAt: s.updated_at ?? null, problem: null };
    } catch (err) {
      return { overrides: {}, updatedAt: null, problem: settingsError(err).message };
    }
  }

  /** What the page needs to know about the list of countries: not read yet / old / could not be read. */
  function countryState(peeked) {
    return {
      countriesLoading: !peeked && !countryList.error,
      countriesStale: Boolean(peeked?.stale),
      countriesError: Boolean(countryList.error), // the last read failed (with a copy: the copy is old and could not be renewed)
      countriesAge: peeked ? peeked.age : null,
    };
  }

  function view(country, countries, state = countryState(countries ? { stale: false, age: 0 } : null)) {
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
    catalog = lockNoise(catalog, os);
    if (!s.problem && noiseRefusal(os, s.overrides)) s = { ...s, problem: SAVED_ASKEW };
    // The ratings of the three noise items follow the combination they make (see noiseRatingTable); `noiseRatings` lets the page
    // follow the combination on screen, the catalog itself follows the saved one.
    const noiseRatings = noiseRatingTable({ ...host(), country: country ?? undefined });
    const savedCombo = noiseResult(os, s.overrides);
    catalog = catalog.map((i) => (NOISE_SET.includes(i.key) && i.editable ? { ...i, options: noiseRatings[comboKey(savedCombo)][i.key] } : i));
    const forecast = country ? forecastScore({ ...host(), country, settings: s.overrides, kernelSettings }) : null;
    // The system the machines of the list belong to (the profile is made as a copy of one): the page shows its logo on the machine card.
    const hostName = { mac: 'macOS', windows: 'Windows' }[os ?? detectHostOs()] ?? null;
    return { country, countries, ...state, saved: s.overrides, updatedAt: s.updatedAt, problem: s.problem, catalog, noiseRatings, forecast, ...(hostName ? { os: hostName } : {}) };
  }

  /** The view from the copy of the countries, at once. No copy yet: the settings and `countries: null`. */
  function viewNow(asked, { fresh = false } = {}) {
    const code = cleanCountry(asked);
    if (fresh) { // "Đọc lại": build again now, even soon after a failure
      countryList.invalidate();
      countryList.retryNow();
    }
    const peeked = countryList.peek();
    if (!peeked) return view(code, null);
    const countries = countryChoices(peeked.value);
    return view(pick(code, countries), countries, countryState(peeked));
  }

  /** The country to show: the one asked for if a proxy has it, else the one with most proxies, else none. */
  function pick(asked, countries) {
    const code = cleanCountry(asked);
    return countries.some((c) => c.code === code) ? code : countries[0]?.code ?? null;
  }

  return {
    /** Never waits for AdsPower. */
    get({ country, fresh = false } = {}) {
      return viewNow(country, { fresh });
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
      // Noise: the three items are saved freely (the host refuses only a combination it cannot build, noiseRefusal); the combination is rated, a risky one asks for confirmation.
      const touchesNoise = [...NOISE_SET, 'audio'].some((k) => k in patch);
      const refused = noiseRefusal(os, saved().overrides, patch);
      if (refused) throw new HttpError(409, touchesNoise ? refused : SAVED_ASKEW);
      let catalog;
      try {
        catalog = parameterCatalog({ ...host(), country: code ?? undefined, settings: {}, kernelSettings: ads.getKernelSettings() });
      } catch (err) {
        throw settingsError(err);
      }
      // A value is rated by the combination the saved noise makes WITH this patch, not by the host defaults.
      const after = noiseResult(os, saved().overrides, patch);
      const rows = noiseRatingTable({ ...host(), country: code ?? undefined })[comboKey(after)];
      catalog = catalog.map((i) => (NOISE_SET.includes(i.key) && i.editable ? { ...i, options: rows[i.key] } : i));
      const risky = ratedValues(catalog, patch).filter((v) => v.rating === 'rui-ro');
      if (risky.length && acceptRisk !== true) {
        throw Object.assign(new HttpError(409, `Cần xác nhận giá trị rủi ro: ${risky.map((r) => `${r.label} = ${r.value}`).join('; ')}`), { risky });
      }
      try {
        await ads.setNewProfileSettings(patch, os ? { os } : {});
      } catch (err) {
        throw settingsError(err);
      }
      return viewNow(code);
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
      return viewNow(code);
    },

    /** The countries of the saved proxies from the copy (`fresh`: built after now, for "Đọc lại"). */
    async proxies({ fresh = false } = {}) {
      if (fresh) {
        countryList.invalidate();
        return { proxies: await countryList.fresh(), stale: false, age: 0 };
      }
      const { value, stale, age } = await countryList.serve();
      return { proxies: value, stale, age };
    },
    /** A write or a job that can change the countries (a probe measured a proxy, a create used one, a proxy added,
     *  renamed, changed or deleted): the copy is old from now on and is rebuilt in the background. */
    forget() {
      countryList.invalidate();
    },
    /** Read the screens and the countries once at start, so the first open does not wait. AdsPower closed: asks again
     *  later (2, 5, 15, then every 30 s) until it answers; never throws. */
    warm() {
      hostLayout();
      let tries = 0;
      const again = () => {
        countryList.warm().then((ok) => {
          if (ok) return;
          const gap = warmRetryMs[Math.min(tries++, warmRetryMs.length - 1)];
          timer = setTimeout(again, gap);
          timer.unref?.();
        });
      };
      let timer = null;
      again();
      return { stop: () => clearTimeout(timer) };
    },
    get countryBuilds() { return countryList.builds; },
  };
}
