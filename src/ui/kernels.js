// Chrome kernel versions (CLAUDE.md rule 7): what the dashboard SHOWS about them.
// Reading/saving the version ratio and picking the version for a new profile belong to
// src/adspower/ (AdsPower API session). This module only calls those functions when they exist;
// until then the ratio is read-only (rule 7 defaults) and creating profiles from the vault is blocked,
// because without an explicit kernel the CLI fills "latest" by itself.
import * as adspower from '../adspower/index.js';
import { engineVersionOf } from '../session/export.js';

// Names proposed to the API session on 2026-11-15; switch here when they report the final ones.
export const KERNEL_API = { get: 'getKernelSettings', save: 'saveKernelSettings', pick: 'pickKernelForNewProfile' };
// Rule 7 default, shown while getKernelSettings does not exist yet.
export const RULE7_DEFAULT = [
  { version: '157', weight: 5 },
  { version: '156', weight: 3 },
  { version: '155', weight: 2 },
];

/** The API session's functions (module export or AdsPower method), or null each. */
export function kernelApi(ads) {
  const find = (name) =>
    typeof adspower[name] === 'function' ? adspower[name] : typeof ads?.[name] === 'function' ? ads[name].bind(ads) : null;
  return { get: find(KERNEL_API.get), save: find(KERNEL_API.save), pick: find(KERNEL_API.pick) };
}

const major = (v) => (String(v ?? '').match(/^(\d+)/) ?? [])[1] ?? null;

let cache = { at: 0, data: null };

/**
 * Kernel list (Chrome only), the ratio, and the actual spread over the current profiles:
 * Chrome major in the UA (get-profile-ua) and the engine that last ran the profile (cache
 * "Last Version"; unknown for a profile never opened). Rule 7 wants both equal.
 */
export async function kernelOverview(ads, monitor, { fresh = false } = {}) {
  if (!fresh && cache.data && Date.now() - cache.at < 30_000) return cache.data;
  const raw = await ads.call('get-kernel-list', {});
  const kernels = (raw?.list ?? [])
    .filter((k) => /chrome/i.test(String(k.kernel_type)))
    .map((k) => ({ version: String(k.kernel), downloaded: Boolean(k.is_downloaded) }))
    .sort((a, b) => Number(b.version) - Number(a.version));

  const api = kernelApi(ads);
  let settings;
  let settingsError = null;
  if (api.get) {
    try {
      settings = { versions: (await api.get())?.versions ?? [], source: 'saved' };
    } catch (err) {
      settingsError = err.message;
      settings = { versions: RULE7_DEFAULT, source: 'default' };
    }
  } else {
    settings = { versions: RULE7_DEFAULT, source: 'default' };
  }

  const ids = monitor.profiles.map((p) => p.id);
  const uaMajor = new Map();
  for (let i = 0; i < ids.length; i += 10) {
    const r = await ads.getUA(ids.slice(i, i + 10));
    for (const it of r?.list ?? (Array.isArray(r) ? r : [])) {
      uaMajor.set(String(it.profile_id), (String(it.ua ?? '').match(/Chrome\/(\d+)/) ?? [])[1] ?? null);
    }
  }
  const profiles = monitor.profiles.map((p) => {
    const engineFull = engineVersionOf(p.id);
    return { id: p.id, no: p.no, name: p.name, isTest: p.isTest, ua: uaMajor.get(p.id) ?? null, engine: major(engineFull), engineFull };
  });

  const spread = {};
  for (const p of profiles) {
    const key = p.ua ?? '?';
    spread[key] ??= { ua: 0, engine: 0 };
    spread[key].ua++;
    if (p.engine) {
      spread[p.engine] ??= { ua: 0, engine: 0 };
      spread[p.engine].engine++;
    }
  }

  const data = {
    kernels,
    settings,
    settingsError,
    api: { get: Boolean(api.get), save: Boolean(api.save), pick: Boolean(api.pick), names: KERNEL_API },
    profiles,
    spread,
    mismatched: profiles.filter((p) => p.ua && p.engine && p.ua !== p.engine),
    neverOpened: profiles.filter((p) => !p.engine).length,
    at: Date.now(),
  };
  cache = { at: Date.now(), data };
  return data;
}

export function clearKernelCache() {
  cache = { at: 0, data: null };
}
