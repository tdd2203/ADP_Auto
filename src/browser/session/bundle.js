// A "bundle" is everything we save from one profile so a new profile can be built from it.
// It holds login cookies and proxy credentials: keep it under data/ (git-ignored), never print it.
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../adspower/index.js';

export const BUNDLE_FORMAT = 'adspower-session-bundle';
export const BUNDLE_VERSION = 1;
export const BUNDLE_DIR = path.join(PROJECT_ROOT, 'data', 'bundles');

/**
 * @typedef {object} Bundle
 * @property {string} format
 * @property {number} version
 * @property {string} exported_at ISO time
 * @property {{profile_id:string, profile_no:string, name:string, group_id:string, group_name:string, remark:string}} source
 * @property {string[]} layers which data layers are inside: "cookie", "config", "storage"
 * @property {object[]} cookies cookies exactly as get-profile-cookies returned them
 * @property {{ua:string|null, ua_chrome_version?:string|null, engine_version?:string|null,
 *   kernel?:{version:string|null, problem:string|null}, user_proxy_config:object|null, fingerprint_config:object}} config
 *   ua_chrome_version: Chrome version in the UA; engine_version: "Last Version" of the source (null: never opened);
 *   kernel: rule-7 check at export (see kernelCheck in export.js)
 * @property {object|null} storage localStorage per origin (layer 3), null when not exported
 * @property {{measured:object, gaps:string[]}|null} [fingerprint] in-browser measurement (export --measure)
 * @property {{seeds:object, read_at:string}|null} [noise] noise seeds of the source (canvas, webgl image,
 *   audio, client rects), read during export --measure; written into a recreated profile by importBundle
 * @property {{config:object, languages:string[]|null, launch_args:string[]|null, webgpu_switch?:'0'|'1'|null, gaps:string[], read_at:string}|null} [settings]
 *   settings read from the source's launch parameters during export --measure (settings.js); absent in bundles
 *   made before 2026-12-02
 * @property {string} [deleted_at] ISO time the tool deleted the source profile (retire)
 * @property {{checked_at:string, cookies:number, cache:{files:number, bytes:number}, kernel:string}} [retire_check]
 *           what retire read back from disk before it deleted the profile (checkRetireBundle in lifecycle.js)
 * @property {{backup_dir:string, folder:string, bytes:number, files:number, backed_up_at:string}} [cache]
 *           copy of the profile's browser data folder (retire), see cache.js
 */

export function newBundle(fields) {
  return { format: BUNDLE_FORMAT, version: BUNDLE_VERSION, exported_at: new Date().toISOString(), storage: null, fingerprint: null, ...fields };
}

export function validateBundle(bundle) {
  if (!bundle || bundle.format !== BUNDLE_FORMAT) throw new Error('Not a session bundle (wrong "format")');
  if (bundle.version !== BUNDLE_VERSION) throw new Error(`Unsupported bundle version ${bundle.version}`);
  if (!Array.isArray(bundle.cookies)) throw new Error('Bundle has no cookies array');
  if (!bundle.config) throw new Error('Bundle has no config');
  return bundle;
}

/** Write the bundle to data/bundles/<profile_id>-<time>.json (or `file`). Returns the path. */
export function saveBundle(bundle, file) {
  const target = file ?? path.join(BUNDLE_DIR, `${bundle.source.profile_id}-${bundle.exported_at.replace(/[:.]/g, '-')}.json`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // mode 0o600 only matters on Linux/macOS; on Windows the protection is data/ being git-ignored.
  fs.writeFileSync(target, JSON.stringify(bundle, null, 2), { encoding: 'utf8', mode: 0o600 });
  return target;
}

export function loadBundle(file) {
  return validateBundle(JSON.parse(fs.readFileSync(file, 'utf8')));
}
