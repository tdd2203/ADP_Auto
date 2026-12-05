// Bundles saved by export / retire (data/bundles/*.json), summarised for the dashboard.
// Summaries carry counts and cookie domains only: no cookie values, no proxy credentials.
import { learnSecrets } from './error-reply.js';
import fs from 'node:fs';
import path from 'node:path';
import { BUNDLE_DIR, loadBundle } from '../browser/session/bundle.js';
import { clientHintsForBundle, clientHintsComplete } from '../browser/session/index.js';
import { HttpError } from './jobs.js';

/**
 * The bundle holds the source's uaData with every key the API needs to write it (REQUIRED_CLIENT_HINTS:
 * platform, platform_version, architecture, model, mobile), so a recreate can copy platformVersion.
 */
export function hasClientHints(bundle) {
  return clientHintsComplete(clientHintsForBundle(bundle)); // same test as the cookie session's compareWithBundle
}

function summarize(file) {
  const bundle = loadBundle(file);
  learnSecrets(bundle);
  const domains = {};
  for (const c of bundle.cookies) {
    const d = String(c.domain ?? '').replace(/^\./, '');
    domains[d] = (domains[d] ?? 0) + 1;
  }
  const top = Object.entries(domains).sort((a, b) => b[1] - a[1]);
  const px = bundle.config?.user_proxy_config ?? {};
  return {
    file: path.basename(file),
    bytes: fs.statSync(file).size,
    exportedAt: bundle.exported_at ?? null,
    deletedAt: bundle.deleted_at ?? null,
    cookiesUpdatedAt: bundle.cookies_updated_at ?? null, // retention.js: cookies refreshed after the first save
    source: {
      id: bundle.source?.profile_id ?? '',
      no: bundle.source?.profile_no ?? '',
      name: bundle.source?.name ?? '',
      groupId: bundle.source?.group_id ?? '',
      groupName: bundle.source?.group_name ?? '',
    },
    layers: bundle.layers ?? [],
    cookieCount: bundle.cookies.length,
    domainCount: top.length,
    topDomains: top.slice(0, 6),
    ua: bundle.config?.ua ?? null,
    proxy: { soft: px.proxy_soft ?? '', host: px.proxy_host ?? '', auth: Boolean(px.proxy_user) },
    cache: bundle.cache ? { mb: Math.round(bundle.cache.bytes / 1e5) / 10, files: bundle.cache.files } : null,
    measured: Boolean(bundle.fingerprint?.measured),
    seeds: Boolean(bundle.noise?.seeds), // noise seeds saved: a recreate keeps canvas / WebGL image / audio
    hints: hasClientHints(bundle), // source's uaData saved: a recreate can keep platformVersion
    gaps: bundle.fingerprint?.gaps ?? [],
  };
}

export function listBundles() {
  if (!fs.existsSync(BUNDLE_DIR)) return [];
  return fs
    .readdirSync(BUNDLE_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      try {
        return summarize(path.join(BUNDLE_DIR, f));
      } catch (err) {
        return { file: f, error: err.message };
      }
    })
    .sort((a, b) => String(b.exportedAt ?? '').localeCompare(String(a.exportedAt ?? '')));
}

/** Path of a bundle by its file name; refuses anything outside data/bundles/. */
export function bundlePath(name) {
  const base = path.basename(String(name ?? ''));
  if (!base || base !== name || !base.endsWith('.json')) throw new HttpError(400, `Tên bundle không hợp lệ: ${name}`);
  const file = path.join(BUNDLE_DIR, base);
  if (!fs.existsSync(file)) throw new HttpError(404, `Không thấy bundle ${base}`);
  return file;
}
