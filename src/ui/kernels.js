// Chrome kernel versions: what the dashboard shows about them (CLAUDE.md rule 7).
// Reading/saving the version ratio and picking the version of a new profile live in src/browser/adspower/
// (AdsPower class): getKernelSettings, saveKernelSettings, chromeKernels, and createProfile itself
// picks the version of a new profile at random while keeping to the ratio (owner 2026-11-15; a
// version is drawn only while it is behind its share, weight 0 never). The next version is not known
// in advance; kernelQuotaStatus().chances gives the odds of the next draw. This module only
// calls them, turns their errors into short Vietnamese messages, and counts the current spread.
//
// Only profiles that belong to the vault's email accounts are counted (owner, 2026-11-15):
// a profile counts when an account is linked to it and the account is not a TEST one.
import { KernelVersionError } from '../browser/adspower/index.js';
import { engineVersionOf } from '../browser/session/export.js';
import { HttpError } from './jobs.js';
import { isTestEmail } from './accounts.js';

const major = (v) => (String(v ?? '').match(/^(\d+)/) ?? [])[1] ?? null;

/** Short Vietnamese message for a KernelVersionError (codes from src/browser/adspower/kernel.js). */
export function kernelErrorText(err) {
  if (!(err instanceof KernelVersionError)) return err.message;
  const v = err.version ? `Chrome ${err.version}` : 'bản này';
  return {
    EMPTY: 'Danh sách bản đang trống',
    ZERO_TOTAL: 'Phải có ít nhất một bản tỉ lệ lớn hơn 0',
    BAD_VERSION: `${v} không phải số bản hợp lệ`,
    DUPLICATE: `${v} bị trùng`,
    BAD_WEIGHT: `Tỉ lệ của ${v} phải là số nguyên từ 0 trở lên`,
    NOT_LISTED: `AdsPower không có ${v}`,
    NOT_DOWNLOADED: `${v} chưa tải về máy: đặt tỉ lệ 0, hoặc tải trong AdsPower trước`,
    NOT_IN_LIST: `${v} không nằm trong danh sách bản`,
  }[err.code] ?? err.message;
}

let cache = { at: 0, data: null };
export function clearKernelCache() {
  cache = { at: 0, data: null };
}

/**
 * Kernel list, the saved ratio, the odds of the next draw (not a fixed next version), and the actual spread over
 * the vault's profiles: Chrome major in the UA (get-profile-ua) and the engine that last ran the
 * profile (cache "Last Version"; unknown for a profile never opened).
 */
export async function kernelOverview(ads, monitor, store, { fresh = false } = {}) {
  if (!fresh && cache.data && Date.now() - cache.at < 30_000) return cache.data;
  // get-kernel-list can list a version twice (seen: Chrome 152): one row per version.
  const byVersion = new Map();
  for (const k of await ads.chromeKernels({ refresh: fresh })) {
    const v = String(k.kernel);
    byVersion.set(v, { version: v, downloaded: Boolean(byVersion.get(v)?.downloaded || k.is_downloaded) });
  }
  const kernels = [...byVersion.values()].sort((a, b) => Number(b.version) - Number(a.version));
  const settings = ads.getKernelSettings();
  // Odds of the next draw, highest first; only versions that can come next are listed.
  let chances = null;
  try {
    const q = typeof ads.kernelQuotaStatus === 'function' ? ads.kernelQuotaStatus() : null;
    if (q?.chances) {
      chances = Object.entries(q.chances)
        .filter(([, p]) => p > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([version, p]) => ({ version: String(version), pct: Math.round(p * 100) }));
    }
  } catch {
    chances = null;
  }

  const mine = monitor.profiles.filter((p) => {
    const acc = store.byProfile(p.id);
    return acc && !isTestEmail(acc.email) && !p.isTest;
  });
  const uaMajor = new Map();
  for (let i = 0; i < mine.length; i += 10) {
    const r = await ads.getUA(mine.slice(i, i + 10).map((p) => p.id));
    for (const it of r?.list ?? (Array.isArray(r) ? r : [])) {
      uaMajor.set(String(it.profile_id), (String(it.ua ?? '').match(/Chrome\/(\d+)/) ?? [])[1] ?? null);
    }
  }
  const profiles = mine.map((p) => ({
    id: p.id,
    no: p.no,
    email: store.byProfile(p.id).email,
    ua: uaMajor.get(p.id) ?? null,
    engine: major(engineVersionOf(p.id)),
  }));
  const spread = {};
  for (const p of profiles) {
    const key = p.ua ?? '?';
    spread[key] = (spread[key] ?? 0) + 1;
  }

  const data = {
    kernels,
    settings: { versions: settings.versions.map((v) => ({ version: String(v.version), weight: v.weight })), isDefault: Boolean(settings.is_default) },
    chances,
    profiles,
    spread,
    mismatched: profiles.filter((p) => p.ua && p.engine && p.ua !== p.engine),
    at: Date.now(),
  };
  cache = { at: Date.now(), data };
  return data;
}

export async function saveKernels(ads, versions) {
  try {
    await ads.saveKernelSettings({ versions });
  } catch (err) {
    throw new HttpError(400, kernelErrorText(err));
  }
  clearKernelCache();
}
