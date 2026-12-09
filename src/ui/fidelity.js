// Fidelity check ("phiếu đối chiếu"): compare a profile with the baseline saved in its bundle when
// it was retired, field by field:
//   1. profile settings (API): id, name, group, remark, UA, proxy (credentials compared, never shown)
//   2. cookies stored by AdsPower: missing / extra / different value / different flags
//      (expiry is not compared: AdsPower reports every cookie as now + 365 days)
//   3. the in-browser fingerprint: the same probe as at retire, in the same window mode
//   4. the browser data folder after the first open: IndexedDB origins, Local Storage, extensions,
//      saved passwords, Chrome version that last ran it (an older kernel silently drops newer data)
// Order matters: cookies are read before the profile is opened (opening lets sites refresh them),
// the data folder after it is closed (that is when a wrong kernel would have discarded it).
// The report holds no cookie values, proxy credentials or account passwords.
import { RowError } from './jobs.js';
import { maskProxyText } from './error-reply.js';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../browser/adspower/index.js';
import {
  probeFingerprint, findCacheDir, pickProxyConfig, NOISE_FIELDS, seedsProblem, weakFieldsForSeeds,
  canWriteClientHints,
} from '../browser/session/index.js';
import { hasClientHints } from './bundles.js';

/**
 * Fingerprint values the Local API cannot copy into a NEW profile (measured, see
 * src/browser/session/fingerprint.js). A recycle-bin restore keeps them; a recreate changes them.
 * Exception: when the bundle carries the source's noise seeds, a recreate writes them, and the
 * seed-driven hashes (canvas, webglImage, audio) must match again, with or without the browser-data
 * folder copied back (cookie session, measured 2026-11-15, TEST, Chrome 156, hidden). A difference
 * there is then a real failure, not "known". That holds for a null canvas / webgl image seed too
 * (the source ran without that noise): since 2026-12-07 the rebuild sets that noise mode to off
 * (noiseModesForSeeds), so the hash matches the source (measured by the backend session on TEST
 * profiles, kernels 155 and 158; not measured by the UI session).
 * A null audio_id means the source ran without audio noise, and the recreate turns it off too, so audio must still match.
 * Seeds that are present but unusable (seedsProblem) count the same: the session layer
 * (compareFingerprints, seedsWritten = Boolean(bundle.noise?.seeds)) expects the noise fields to match,
 * so a difference is real. Only a bundle with no seeds at all makes it "known" (2026-12-07).
 * Same for uaData.platformVersion once the recreate wrote the source's client hints (noise session,
 * measured 2026-11-15, TEST, Chrome 156, hidden, one pair: the whole uaData then equals the source).
 * Without that write AdsPower derives it from the UA (Windows: 10.0.0 whatever the source had).
 */
export const NOT_COPYABLE = new Set(['canvas', 'webglImage', 'audio', 'voices', 'uaData.platformVersion']);
const SEED_OF = { canvas: 'canvas_id', webglImage: 'webgl_image_id' };
const HINTS_FIELD = 'uaData.platformVersion';

/** Field a recreate is known not to reproduce, given the bundle's noise seeds and the client-hints write. */
export function knownDiff(field, seeds, hintsWritten) {
  if (!NOT_COPYABLE.has(field)) return false;
  if (field === HINTS_FIELD) return !hintsWritten;
  if (!NOISE_FIELDS.includes(field)) return true;
  return !seeds;
}

/** Row note of a fingerprint field after a recreate (empty for a restore). Pure. */
export function fingerprintNote(f, { recreated, seeds, hintsWritten, hasHints }) {
  if (!recreated) return '';
  if (f === HINTS_FIELD) {
    if (hintsWritten) return 'Chép từ uaData đã lưu: phải khớp';
    return hasHints
      ? 'Chưa ghi được uaData đã lưu sang profile mới: lấy theo UA (đã biết)'
      : 'uaData đã lưu thiếu khóa cần để ghi sang profile mới: lấy theo UA (đã biết)';
  }
  if (knownDiff(f, seeds, hintsWritten)) return 'Không chép được sang profile mới (đã biết)';
  if (NOISE_FIELDS.includes(f) && NOT_COPYABLE.has(f) && seeds && seedsProblem(seeds)) return 'Số nhiễu đã lưu không dùng được: phải khớp';
  if (SEED_OF[f] && seeds?.[SEED_OF[f]] === null) return 'Gốc tắt nhiễu: phải khớp';
  if (NOT_COPYABLE.has(f) && NOISE_FIELDS.includes(f)) return 'Chép bằng số nhiễu đã lưu: phải khớp';
  return '';
}

/**
 * Fields whose equality proves nothing, with the reason. clientRects: the probe's hash is the same on
 * every profile (noise session, measured 2026-11-15). audio, when the source has audio noise off:
 * every such profile has the same hash (weakFieldsForSeeds). canvas / webglImage, when the source's
 * seed is null (noise off, seeds readable): same kernel, same machine, same value on every profile
 * (measured by the backend session, docs/bang-cham-thong-so.md rounds 21, 26, 28). The session layer's
 * weakFieldsForSeeds does not say this for canvas / webglImage; the UI is stricter on purpose.
 */
export function weakFields(seeds) {
  const usable = seeds && !seedsProblem(seeds);
  const off = (f) => usable && seeds[SEED_OF[f]] === null;
  return {
    clientRects: 'Khớp nhưng không chứng minh gì: giá trị đo này giống nhau trên mọi profile',
    ...(weakFieldsForSeeds(seeds).audio ? { audio: 'Khớp nhưng không chứng minh gì: gốc tắt nhiễu audio, mọi profile như vậy cùng một giá trị' } : {}),
    ...Object.fromEntries(Object.keys(SEED_OF).filter(off).map((f) => [f, 'Khớp nhưng chứng minh ít: gốc tắt nhiễu, mọi profile cùng nhân cùng giá trị'])),
  };
}

const FP_LABELS = {
  userAgent: 'User-Agent',
  'uaData.platform': 'Hệ điều hành (uaData)',
  'uaData.platformVersion': 'Phiên bản hệ điều hành (platformVersion)',
  'uaData.architecture': 'Kiến trúc CPU',
  'uaData.bitness': 'Bitness',
  'uaData.model': 'Model thiết bị',
  'uaData.mobile': 'Mobile',
  'uaData.wow64': 'WoW64',
  'uaData.brands': 'Brands',
  'uaData.fullVersionList': 'Bản Chrome đầy đủ',
  platform: 'navigator.platform',
  languages: 'Ngôn ngữ',
  secureContext: 'Secure context',
  hardwareConcurrency: 'Số nhân CPU',
  deviceMemory: 'RAM (GB)',
  maxTouchPoints: 'Điểm chạm',
  doNotTrack: 'Do Not Track',
  webdriver: 'webdriver',
  screen: 'Màn hình',
  window: 'Cửa sổ trình duyệt',
  plugins: 'Số plugin',
  timezone: 'Múi giờ',
  tzOffsetMin: 'Lệch giờ (phút)',
  canvas: 'Canvas (hash)',
  'webgl.vendor': 'WebGL vendor',
  'webgl.renderer': 'WebGL renderer',
  'webgl.params': 'WebGL tham số (hash)',
  webglImage: 'Ảnh WebGL (hash)',
  audio: 'Audio',
  fonts: 'Font',
  clientRects: 'ClientRects (hash)',
  mediaDevices: 'Thiết bị media',
  voices: 'Giọng đọc',
};

const PROXY_SHOWN = ['proxy_soft', 'proxy_type', 'proxy_host', 'proxy_port'];
const PROXY_SECRET = ['proxy_user', 'proxy_password', 'proxy_url'];

const str = (v) => (v === undefined ? '' : v === null ? 'null' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** probe result -> { field: string }; uaData and webgl are split into their parts. */
export function flattenFingerprint(fp) {
  const out = {};
  for (const [k, v] of Object.entries(fp ?? {})) {
    if (k === 'url' || k === 'mode') continue;
    if (k === 'uaData' || k === 'webgl') {
      let obj = null;
      try {
        obj = typeof v === 'string' ? JSON.parse(v) : v;
      } catch {
        // not JSON: compare as a whole
      }
      if (obj && typeof obj === 'object') {
        for (const [sk, sv] of Object.entries(obj)) out[`${k}.${sk}`] = str(sv);
        continue;
      }
    }
    out[k] = str(v);
  }
  return out;
}

// status: ok | diff | known (differs, expected after a recreate) | skip (no baseline to compare)
//         | info (a note about something that can never be compared; not counted)
export function rowsFrom(section, pairs) {
  return pairs.map(({ field, label, expected, actual, secret = false, note = '', known = false, skip = false, info = false }) => ({
    section,
    field,
    label,
    status: info ? 'info' : skip ? 'skip' : expected === actual ? 'ok' : known ? 'known' : 'diff',
    expected: secret ? null : expected,
    actual: secret ? null : actual,
    secret,
    note,
  }));
}

// ---- 1. profile settings ------------------------------------------------------------------

async function checkSettings(ads, profileId, bundle, recreated) {
  const profile = await ads.getProfile(profileId);
  if (!profile) throw new RowError(`Không thấy profile ${profileId}`);
  const ua = await ads.getUAString(profileId);
  const src = bundle.source;
  const now = pickProxyConfig(profile.user_proxy_config);
  const was = bundle.config.user_proxy_config ?? { proxy_soft: 'no_proxy' };
  const recreatedNote = recreated ? 'Tạo lại: profile mới' : '';
  return rowsFrom('settings', [
    { field: 'profile_id', label: 'Profile ID', expected: src.profile_id, actual: profileId, known: recreated, note: recreatedNote },
    { field: 'name', label: 'Tên', expected: src.name, actual: str(profile.name) },
    { field: 'group', label: 'Nhóm', expected: `${src.group_name || 'Chưa nhóm'} (${src.group_id})`, actual: `${profile.group_name || 'Chưa nhóm'} (${profile.group_id})` },
    { field: 'remark', label: 'Ghi chú', expected: maskProxyText(str(src.remark)), actual: maskProxyText(str(profile.remark)), known: recreated, note: recreated ? 'Tạo lại ghi nguồn vào ghi chú' : '' },
    { field: 'ua', label: 'User-Agent (API)', expected: str(bundle.config.ua), actual: str(ua) },
    ...PROXY_SHOWN.map((k) => ({ field: `proxy.${k}`, label: `Proxy ${k.replace('proxy_', '')}`, expected: str(was[k]), actual: str(now[k]) })),
    ...PROXY_SECRET.map((k) => ({ field: `proxy.${k}`, label: `Proxy ${k.replace('proxy_', '')} (không hiện)`, expected: str(was[k]), actual: str(now[k]), secret: true })),
  ]);
}

// ---- 2. cookies ---------------------------------------------------------------------------

const cookieKey = (c) => `${c.domain}|${c.path || '/'}|${c.name}`;
const shortKey = (k) => k.split('|').filter((_, i) => i !== 1).join(' · ');
const listNote = (keys) => (keys.length ? keys.slice(0, 12).map(shortKey).join(', ') + (keys.length > 12 ? ` … (+${keys.length - 12})` : '') : '');

async function checkCookies(ads, profileId, bundle) {
  const stored = await ads.getCookies(profileId);
  const before = new Map(bundle.cookies.map((c) => [cookieKey(c), c]));
  const after = new Map(stored.map((c) => [cookieKey(c), c]));
  const missing = [...before.keys()].filter((k) => !after.has(k));
  const extra = [...after.keys()].filter((k) => !before.has(k));
  const valueDiff = [];
  const flagDiff = [];
  for (const [k, c] of before) {
    const n = after.get(k);
    if (!n) continue;
    if (String(n.value ?? '') !== String(c.value ?? '')) valueDiff.push(k);
    if (Boolean(n.httpOnly) !== Boolean(c.httpOnly) || Boolean(n.secure) !== Boolean(c.secure) || String(n.sameSite ?? '') !== String(c.sameSite ?? '')) flagDiff.push(k);
  }
  return rowsFrom('cookies', [
    { field: 'count', label: 'Số cookie', expected: String(before.size), actual: String(after.size) },
    { field: 'missing', label: 'Cookie bị thiếu', expected: '0', actual: String(missing.length), note: listNote(missing) },
    { field: 'extra', label: 'Cookie thừa', expected: '0', actual: String(extra.length), note: listNote(extra) },
    { field: 'value', label: 'Cookie khác giá trị (không hiện giá trị)', expected: '0', actual: String(valueDiff.length), note: listNote(valueDiff) },
    { field: 'flags', label: 'Cookie khác httpOnly / secure / sameSite', expected: '0', actual: String(flagDiff.length), note: listNote(flagDiff) },
    { field: 'expires', label: 'Hạn cookie', expected: '', actual: '', info: true, note: 'Không bao giờ so được: AdsPower trả mọi cookie với hạn bây giờ + 365 ngày' },
  ]);
}

// ---- 3. fingerprint -----------------------------------------------------------------------

export async function checkFingerprint(ads, profileId, bundle, recreated, hintsWritten, probe = probeFingerprint) {
  const base = bundle.fingerprint?.measured;
  if (!base) {
    return {
      mode: null,
      rows: rowsFrom('fingerprint', [{ field: 'all', label: 'Fingerprint', expected: '', actual: '', skip: true, note: 'Dữ liệu đã lưu không có fingerprint để so' }]),
    };
  }
  if ((await ads.getActive(profileId)).active) throw new RowError('Đóng profile rồi đối chiếu lại');
  const mode = base.mode === 'visible' ? 'visible' : 'hidden';
  const now = await ads.withProfile(profileId, ({ ws }) => probe(ws), { headless: mode === 'visible' ? '0' : '1' });
  const a = flattenFingerprint(base);
  const b = flattenFingerprint(now);
  const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  const seeds = bundle.noise?.seeds ?? null;
  const weak = weakFields(seeds);
  const known = (f) => recreated && knownDiff(f, seeds, hintsWritten);
  const hasHints = hasClientHints(bundle);
  const note = (f) => fingerprintNote(f, { recreated, seeds, hintsWritten, hasHints });
  return {
    mode,
    rows: rowsFrom(
      'fingerprint',
      fields.map((f) => {
        const expected = a[f] ?? '(không có)';
        const actual = b[f] ?? '(không có)';
        // Measured now but not when the data was saved (the probe gained it later: uaData.wow64 on
        // 2026-11-15): nothing to compare against, so shown and not counted. The reverse (saved, now
        // missing) still counts as a difference.
        const unmeasured = !(f in a) && f in b;
        // Equal but meaningless: shown, not counted as a match. A difference still counts.
        const proofless = weak[f] && expected === actual;
        return {
          field: f,
          label: FP_LABELS[f] ?? f,
          expected,
          actual,
          known: known(f),
          info: Boolean(unmeasured || proofless),
          note: unmeasured ? 'Lúc lưu chưa đo trường này: không có gì để so' : proofless ? weak[f] : note(f),
        };
      }),
    ),
  };
}

// ---- 4. browser data folder ---------------------------------------------------------------

function folderSummary(dir) {
  const d = path.join(dir, 'Default');
  const list = (p) => (fs.existsSync(p) ? fs.readdirSync(p) : []);
  const origins = [...new Set(list(path.join(d, 'IndexedDB')).map((n) => n.replace(/\.indexeddb\.(leveldb|blob)$/, '')))].sort();
  const lsDir = path.join(d, 'Local Storage', 'leveldb');
  const lsFiles = list(lsDir).filter((n) => /\.(ldb|log)$/.test(n));
  const lsBytes = lsFiles.reduce((s, n) => s + fs.statSync(path.join(lsDir, n)).size, 0);
  const versionFile = path.join(dir, 'Last Version');
  return {
    indexedDb: origins.join(', ') || '(trống)',
    localStorage: lsBytes > 0 ? 'có dữ liệu' : 'trống',
    extensions: list(path.join(d, 'Extensions')).sort().join(', ') || '(không có)',
    passwords: fs.existsSync(path.join(d, 'Login Data')) ? 'có' : 'không',
    engine: fs.existsSync(versionFile) ? fs.readFileSync(versionFile, 'utf8').trim() : '(không có)',
  };
}

function checkFolder(profileId, bundle) {
  if (!bundle.cache) {
    return rowsFrom('storage', [{ field: 'all', label: 'Dữ liệu trình duyệt', expected: '', actual: '', skip: true, note: 'Dữ liệu đã lưu không có bản sao lưu trình duyệt: localStorage/IndexedDB không lấy lại được' }]);
  }
  const backup = path.resolve(PROJECT_ROOT, bundle.cache.backup_dir);
  if (!fs.existsSync(backup)) {
    return rowsFrom('storage', [{ field: 'all', label: 'Dữ liệu trình duyệt', expected: bundle.cache.backup_dir, actual: '(mất)', note: 'Mất bản sao lưu dữ liệu trình duyệt' }]);
  }
  const live = findCacheDir(profileId);
  if (!live) {
    return rowsFrom('storage', [{ field: 'all', label: 'Thư mục dữ liệu của profile', expected: 'có', actual: 'không có', note: 'AdsPower chưa tạo thư mục dữ liệu (profile chưa mở lần nào?)' }]);
  }
  const a = folderSummary(backup);
  const b = folderSummary(live);
  return rowsFrom('storage', [
    { field: 'indexedDb', label: 'IndexedDB (theo trang)', expected: a.indexedDb, actual: b.indexedDb },
    { field: 'localStorage', label: 'localStorage', expected: a.localStorage, actual: b.localStorage },
    { field: 'extensions', label: 'Extension', expected: a.extensions, actual: b.extensions },
    { field: 'passwords', label: 'Mật khẩu đã lưu (file Login Data)', expected: a.passwords, actual: b.passwords },
    { field: 'engine', label: 'Bản Chrome đã chạy profile', expected: a.engine, actual: b.engine, note: 'Chrome cũ hơn bản đã ghi dữ liệu sẽ bỏ qua localStorage/IndexedDB' },
  ]);
}

// ---- report -------------------------------------------------------------------------------

/**
 * @param {import('../browser/adspower/index.js').AdsPower} ads
 * @param {string} profileId profile to check (the restored or recreated one)
 * @param {object} bundle baseline (loadBundle)
 * @param {{bundleFile?:string, step?:(name:string)=>void, hintsWritten?:boolean}} [opts]
 *   hintsWritten: the recreate wrote the source's client hints (restoreProfile's clientHints.written).
 *   Default, as compareWithBundle: the bundle has them (all keys the API requires) and the wrapper can
 *   write them.
 */
export async function fidelityReport(ads, profileId, bundle, { bundleFile = '', step = () => {}, hintsWritten } = {}) {
  const recreated = profileId !== bundle.source.profile_id;
  hintsWritten ??= hasClientHints(bundle) && canWriteClientHints(ads);
  const started = Date.now();
  step('settings');
  const settings = await checkSettings(ads, profileId, bundle, recreated);
  step('cookies');
  const cookies = await checkCookies(ads, profileId, bundle);
  step('fingerprint');
  const fp = await checkFingerprint(ads, profileId, bundle, recreated, hintsWritten);
  step('storage');
  const storage = checkFolder(profileId, bundle);
  const rows = [...settings, ...cookies, ...fp.rows, ...storage];
  const count = (s) => rows.filter((r) => r.status === s).length;
  const summary = { total: rows.length - count('info'), ok: count('ok'), diff: count('diff'), known: count('known'), skip: count('skip') };
  const verdict = summary.diff ? 'mismatch' : summary.known ? 'known-diff' : summary.skip ? 'partial' : 'match';
  return {
    profileId,
    sourceId: bundle.source.profile_id,
    name: bundle.source.name,
    bundleFile,
    exportedAt: bundle.exported_at,
    recreated,
    hintsWritten: recreated ? hintsWritten : null,
    mode: fp.mode,
    at: Date.now(),
    seconds: Math.round((Date.now() - started) / 1000),
    verdict,
    summary,
    rows,
  };
}
