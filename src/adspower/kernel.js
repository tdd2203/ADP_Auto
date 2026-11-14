// Project rule 7: the Chrome version in the User-Agent must equal the kernel version, and only the
// versions in the kernel list (kernel-settings.js) may be used.
//
// How the kernel gets pinned: adspower-browser 2.1.5 (latest on npm, checked 2026-11-15) accepts
// browser_kernel_config.version only up to Chrome 144, plus "ua_auto" and "latest", so "155".."157"
// cannot be sent as numbers. "ua_auto" makes AdsPower start the kernel whose version matches the
// UA, so we pin the UA version (fixed `ua`, or random_ua.ua_version) and send "ua_auto".
// "latest" is never sent: it picks the newest kernel whatever the UA says (seen: UA Chrome 155 on
// kernel 157), and it is also what the CLI fills in when browser_kernel_config is missing.

export class KernelVersionError extends Error {
  constructor(message, { code, version } = {}) {
    super(message);
    this.name = 'KernelVersionError';
    if (code) this.code = code;
    if (version) this.version = version;
  }
}

/** "…Chrome/157.0.8103.27…" -> "157"; null when the string has no Chrome version. */
export function chromeMajorOfUA(ua) {
  return /Chrome\/(\d+)/.exec(String(ua ?? ''))?.[1] ?? null;
}

const major = (v) => String(v).trim().split('.')[0];

/**
 * Which Chrome version a fingerprint_config names. Pure.
 *   - fingerprint_config.ua                             -> "Chrome/<n>" in the string
 *   - fingerprint_config.browser_kernel_config.version  -> e.g. "156" ("ua_auto" = follow the UA)
 *   - fingerprint_config.random_ua.ua_version           -> exactly one version, e.g. ["156"]
 * All that are present must agree.
 * @returns {{version:string|null, source:string}} version null = nothing named
 * @throws {KernelVersionError} disagreement, "latest", non-Chrome kernel, UA without Chrome version,
 *         several random_ua versions
 */
export function requestedChromeVersion(fp = {}) {
  const kernel = fp.browser_kernel_config ?? {};
  const type = kernel.type ?? 'chrome';
  if (type !== 'chrome') {
    throw new KernelVersionError(`browser_kernel_config.type "${type}" is not allowed: Chrome only`, { code: 'NOT_CHROME' });
  }
  const found = []; // [field, major version]
  if (fp.ua) {
    const v = chromeMajorOfUA(fp.ua);
    if (!v) throw new KernelVersionError('fingerprint_config.ua has no "Chrome/<version>": the kernel cannot be matched to it', { code: 'UA_NO_CHROME' });
    found.push(['ua', v]);
  }
  const kv = kernel.version == null ? '' : String(kernel.version).trim();
  if (kv === 'latest') {
    throw new KernelVersionError('browser_kernel_config.version "latest" is not allowed (it ignores the UA version): name the version', { code: 'LATEST' });
  }
  if (kv && kv !== 'ua_auto') found.push(['browser_kernel_config.version', major(kv)]);
  if (fp.random_ua?.ua_version != null) {
    const list = [].concat(fp.random_ua.ua_version).map(String).filter((s) => s.trim());
    if (list.length !== 1) {
      throw new KernelVersionError(`random_ua.ua_version must hold exactly one version, got ${list.length} (${list.join(', ')})`, { code: 'MANY_UA_VERSIONS' });
    }
    found.push(['random_ua.ua_version', major(list[0])]);
  }
  const distinct = [...new Set(found.map(([, v]) => v))];
  if (distinct.length > 1) {
    throw new KernelVersionError(`UA and kernel versions differ: ${found.map(([f, v]) => `${f}=${v}`).join(', ')}`, { code: 'MISMATCH' });
  }
  return { version: distinct[0] ?? null, source: found.map(([f]) => f).join(' + ') };
}

/**
 * fingerprint_config to send so that UA and kernel are both `version`. Pure.
 * @param {object} fp caller's fingerprint_config (not modified)
 * @param {string} version
 * @param {string[]} allowed versions in the kernel list
 * @param {string} [source] where the version came from (for the error message)
 * @throws {KernelVersionError} code NOT_IN_LIST when `version` is not in `allowed`
 */
export function pinChromeVersion(fp, version, allowed, source = 'caller') {
  if (!allowed.includes(version)) {
    throw new KernelVersionError(
      `Chrome ${version} (from ${source}) is not in the kernel list (${allowed.join(', ') || 'empty'}). Not switching to another version: ask the project owner.`,
      { code: 'NOT_IN_LIST', version },
    );
  }
  const out = { ...fp, browser_kernel_config: { type: 'chrome', version: 'ua_auto' } };
  // With a fixed `ua` the API ignores random_ua (measured 2026-11-14), so random_ua is only pinned
  // when there is no `ua`. The CLI fills random_ua.ua_system_version with this computer's OS if empty.
  if (!fp.ua) out.random_ua = { ...(fp.random_ua ?? {}), ua_version: [version] };
  return out;
}

/**
 * requestedChromeVersion + pinChromeVersion, with `fallback` when nothing is named.
 * @returns {{version:string, source:string, fingerprint_config:object}}
 */
export function resolveChromeKernel(fp = {}, { allowed, fallback = null }) {
  let { version, source } = requestedChromeVersion(fp);
  if (!version) {
    if (!fallback) {
      throw new KernelVersionError('no Chrome version given: set fingerprint_config.ua, browser_kernel_config.version or random_ua.ua_version', { code: 'NO_VERSION' });
    }
    version = String(fallback);
    source = 'fallback';
  }
  return { version, source, fingerprint_config: pinChromeVersion(fp, version, allowed, source) };
}

/** true when get-kernel-list says Chrome `version` is downloaded. */
export function isChromeDownloaded(kernelList, version) {
  return kernelList.some(
    (k) => String(k.kernel_type).toLowerCase() === 'chrome' && String(k.kernel) === String(version) && (k.is_downloaded === true || k.is_downloaded === 'true' || k.is_downloaded === 1),
  );
}

/**
 * Counted quota, not a probability: in every block of W new profiles (W = sum of weights) each
 * version gets exactly its weight. Within a block the versions are interleaved (smooth weighted
 * round robin), e.g. 5:3:2 -> 157,156,157,155,157,156,157,155,156,157. Pure.
 * @param {{version:string, weight:number}[]} versions
 * @param {string[]} history versions of the new profiles created since the list was last changed, oldest first
 * @returns {{next:string, cycleSize:number, position:number, used:Record<string,number>}}
 *          position = how many of the current block are already created (0..W-1)
 */
export function pickByQuota(versions, history) {
  const cycleSize = versions.reduce((s, v) => s + v.weight, 0);
  if (!cycleSize) throw new KernelVersionError('kernel list is empty', { code: 'EMPTY' });
  const position = history.length % cycleSize;
  const block = history.slice(history.length - position);
  const used = Object.fromEntries(versions.map((v) => [v.version, 0]));
  for (const v of block) if (v in used) used[v]++;
  const open = versions.filter((v) => used[v.version] < v.weight);
  const pool = open.length ? open : versions;
  // Most behind its share after this pick; ties go to the higher version.
  const score = (v) => (v.weight * (position + 1)) / cycleSize - used[v.version];
  const next = pool.reduce((best, v) => {
    const d = score(v) - score(best);
    if (d > 1e-9) return v;
    if (Math.abs(d) <= 1e-9 && Number(v.version) > Number(best.version)) return v;
    return best;
  }).version;
  return { next, cycleSize, position, used };
}
