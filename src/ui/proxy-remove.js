// "Xóa" of the ticked proxies in Cài đặt › Proxy (owner 2026-12-04: «có thể chọn prõy và xoá khỏi danh sách»), as a
// quick job: the back end reads every list and the recycle bin first, so it takes a while and shows in Lịch sử.
// A proxy some email of the vault keeps is never sent. Test proxies are never deleted from the page. Every outcome
// the back end can give becomes one row of at most 6 words. A proxy kept because something uses or holds it (or it is
// a test proxy) is not a failure; one whose outcome nobody knows is counted on its own. The job's result is
// { removed, kept, unknown, failed, summary, binUnknown }.
// The recycle bin of AdsPower does not say which proxy a deleted profile used (measured 2026-12-04: profile_id,
// profile_no, name, group_name, remark, delete_time), so the back end would refuse every delete. This file asks the
// dashboard's own books instead, for the profiles that are in the bin now: removed and linked emails, saved bundles,
// and the note taken before every delete from the dashboard (createTrashBook). A proxy one of them used is kept; the
// others are deleted with ignoreTrash; when a book or the bin cannot be read, all are kept.
// LIMIT: a profile deleted in the AdsPower app, or before this note existed (no note file yet reads as an empty note)
// with nothing saved, is in no book: its proxy is deleted, and that profile, if restored, has lost its proxy. How many
// profiles of the bin are in no book is told as `binUnknown` (null: the bin or a book could not be read).
import fs from 'node:fs';
import path from 'node:path';
import { DELETE_MAX } from '../browser/adspower/index.js';
import { BUNDLE_DIR, loadBundle } from '../browser/session/bundle.js';
import { listBundles } from './bundles.js';
import { UI_DATA_DIR } from './state.js';
import { recycleBin, recycleBinCached } from './vault.js';
import { CancelledError, HttpError, RowError } from './jobs.js';
import { SERVER_ERROR_TEXT, logDetail, safeText } from './error-reply.js';

export const KEPT_FOR_EMAIL = 'Dành cho email: không xóa';
export const UNKNOWN_TEXT = 'Chưa rõ';

/** One result of deleteProxies -> [row status, words, kept]. kept: left in the list on purpose, not a failure. */
export function deleteRow(r) {
  const n = r.profiles?.length ?? 0;
  const kept = (words) => ['warn', words, true];
  if (r.outcome === 'deleted') return ['done', 'Đã xóa'];
  if (r.outcome === 'not-found') return ['skipped', 'Đã không còn'];
  if (r.outcome === 'in-use') return kept(n ? `Đang dùng ${n} profile` : 'Đang có profile dùng');
  if (r.outcome === 'in-use-trash') return kept('Profile đã xóa còn dùng');
  if (r.outcome === 'held') return kept('Đang giữ cho profile khác');
  if (r.outcome === 'refused') return r.reason === 'TEST_PROXY' ? kept('Proxy thử: không xóa') : ['error', 'Chưa rõ thùng rác: giữ'];
  if (r.outcome === 'unknown') return ['unknown', UNKNOWN_TEXT];
  return ['error', 'AdsPower chưa xóa'];
}
export const wasRemoved = (r) => r.outcome === 'deleted' || r.outcome === 'not-found';

/** The one message of a delete, "Đã xóa 2 · giữ 2": only the counts that are not zero, after the removed one. */
export const deleteSummary = ({ removed, kept, unknown, failed }) => [`Đã xóa ${removed}`, kept && `giữ ${kept}`, unknown && `chưa rõ ${unknown}`, failed && `lỗi ${failed}`].filter(Boolean).join(' · ');

// ---- which proxy the profiles of the recycle bin used ------------------------------------------------------------

export const TRASH_BOOK_FILE = path.join(UI_DATA_DIR, 'deleted-proxies.json');
const BOOK_MAX = 5000;

/** The proxy a profile record (AdsPower's, or a bundle's config) is on; no password is ever taken. */
const usedBy = (profileId, no, name, config, proxyId) => ({
  profileId: String(profileId ?? ''), no: String(no ?? ''), name: String(name ?? ''), proxyId: String(proxyId ?? ''),
  host: String(config?.proxy_host ?? ''), port: String(config?.proxy_port ?? ''), user: String(config?.proxy_user ?? ''),
});

/**
 * The note of which proxy each profile had when the dashboard deleted it (data/ui/deleted-proxies.json, git-ignored).
 * A test run keeps it in memory unless it names a file. A file that cannot be read throws, and is never overwritten.
 */
export function createTrashBook(file = process.env.NODE_TEST_CONTEXT ? null : TRASH_BOOK_FILE) {
  let memory = [];
  const read = () => {
    if (!file) return memory;
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    const list = JSON.parse(text);
    if (!Array.isArray(list)) throw new Error('deleted-proxies.json: không phải danh sách');
    return list;
  };
  return {
    read,
    /** AdsPower profile records about to be deleted. Written at once, before the delete goes out. */
    record(profiles) {
      const add = profiles.filter(Boolean).map((p) => usedBy(p.profile_id, p.profile_no, p.name, p.user_proxy_config, p.proxyid))
        .filter((e) => e.profileId && (e.host || e.proxyId));
      if (!add.length) return;
      const ids = new Set(add.map((e) => e.profileId));
      const list = [...read().filter((e) => !ids.has(e.profileId)), ...add].slice(-BOOK_MAX);
      if (!file) {
        memory = list;
        return;
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(list, null, 1), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
    },
  };
}

/** What the saved bundles of these profiles say. A bundle of one of them that cannot be read throws. */
export function bundleProxies(ids) {
  const out = [];
  for (const b of listBundles()) {
    if (b.error) {
      if (ids.some((id) => b.file.startsWith(`${id}-`))) throw new Error(`không đọc được gói ${b.file}`);
      continue;
    }
    if (!ids.includes(b.source.id)) continue;
    const config = loadBundle(path.join(BUNDLE_DIR, b.file)).config?.user_proxy_config;
    out.push(usedBy(b.source.id, b.source.no, b.source.name, config));
  }
  return out;
}

const sameProxy = (view, e) => (e.proxyId && e.proxyId === String(view.proxyId))
  || (Boolean(e.host) && e.host.toLowerCase() === String(view.host ?? '').split('@').pop().toLowerCase() && e.port === String(view.port ?? '') && e.user === String(view.user ?? ''));

/**
 * What the dashboard wrote down about the profiles of a bin listing: `said`, one entry per profile and source that names
 * a proxy ({ profileId, proxyId, host?, port?, user?, no?, name? }), and `binUnknown`, the profiles no source names.
 * Throws when one of the books cannot be read.
 */
function readBooks({ bin, store, book, bundles }) {
  const ids = new Set(bin.map((x) => String(x.profile_id)));
  if (!ids.size) return { said: [], binUnknown: 0 };
  // "Proxy đã dùng" of the removed emails, and the emails still linked to a profile that is in the bin.
  const emails = [
    ...store.removed().flatMap((t) => (t.profileIds ?? []).map((id) => ({ profileId: String(id), proxyId: String(t.proxyId ?? ''), no: t.profileNo, name: t.email }))),
    ...store.all().map((a) => ({ profileId: String(a.profileId), proxyId: String(a.proxyId ?? ''), name: a.email })),
  ];
  const said = [...emails, ...book.read(), ...bundles([...ids])].filter((e) => ids.has(e.profileId) && (e.proxyId || e.host));
  return { said, binUnknown: ids.size - new Set(said.map((e) => e.profileId)).size };
}

/**
 * users: proxy id -> the profiles of the recycle bin that used it, by what the dashboard wrote down. Throws when the bin
 * or one of the books cannot be read: then nothing is known about any proxy.
 */
export async function binnedUsers({ views, store, book, bundles, readBin }) {
  const list = await readBin();
  const bin = new Map(list.map((x) => [String(x.profile_id), x]));
  const { said, binUnknown } = readBooks({ bin: list, store, book, bundles });
  const users = new Map();
  const add = (proxyId, e) => {
    const x = bin.get(e.profileId);
    const on = users.get(proxyId) ?? [];
    if (!on.some((u) => u.profileId === e.profileId)) on.push({ profileId: e.profileId, no: String(x.profile_no || e.no || ''), name: String(x.name || e.name || '') });
    users.set(proxyId, on);
  };
  for (const e of said) {
    if (e.host === undefined) add(e.proxyId, e); // an email's record names the saved proxy only
    else for (const v of views) if (sameProxy(v, e)) add(String(v.proxyId), e);
  }
  return { users, binUnknown };
}

/**
 * @param {object} deps
 * @param {object} deps.ads  listProxies, deleteProxies
 * @param {import('./jobs.js').JobManager} deps.jobs
 * @param {object} [deps.store]  the vault
 * @param {(fn:()=>Promise<any>)=>Promise<any>} deps.call  turns a ProxyBookError into the page's sentence
 * @param {{read:()=>object[]}} [deps.book]  createTrashBook
 * @param {(ids:string[])=>object[]} [deps.bundles]
 * @param {()=>Promise<object[]>} [deps.readBin]  the whole AdsPower recycle bin, read now (what a delete decides on)
 * @param {()=>Promise<object[]>} [deps.recentBin]  the same, up to 60 s old (the count shown before a delete)
 */
export function createProxyRemove({ ads, jobs, store = null, call, book = createTrashBook(), bundles = bundleProxies, readBin = () => recycleBin(ads), recentBin = () => recycleBinCached(ads) }) {
  /** { binUnknown }: for a warning before a delete. Writes nothing, never throws. */
  async function binUnknown() {
    try {
      if (!store) throw new Error('không có kho email');
      return { binUnknown: readBooks({ bin: await recentBin(), store, book, bundles }).binUnknown };
    } catch (err) {
      logDetail(err, 'đếm profile đã xóa không rõ proxy');
      return { binUnknown: null };
    }
  }

  /** { proxyIds } -> the job. Refused as a whole before anything: nothing chosen, too many, a bad id. */
  async function remove({ proxyIds } = {}) {
    if (!Array.isArray(proxyIds) || !proxyIds.length) throw new HttpError(400, 'Chưa chọn proxy');
    if (!proxyIds.every((x) => (typeof x === 'string' || Number.isInteger(x)) && /^[A-Za-z0-9_-]{1,64}$/.test(String(x)))) throw new HttpError(400, 'Danh sách chọn không hợp lệ');
    const ids = [...new Set(proxyIds.map(String))];
    if (ids.length > DELETE_MAX) throw new HttpError(413, `Tối đa ${DELETE_MAX} proxy mỗi lần`);
    const views = await call(() => ads.listProxies());
    const label = (id) => {
      const v = views.find((x) => String(x.proxyId) === id);
      const name = v?.name?.trim();
      return (name && !/^#?\d+$/.test(name) ? safeText(name) : String(v?.host ?? '').split('@').pop()) || 'Proxy';
    };
    return jobs.create({
      kind: 'delete-proxy',
      lane: 'quick',
      title: `Xóa ${ids.length} proxy`,
      items: ids.map((id) => ({ key: id, label: label(id) })),
      claims: ids.map((id) => `proxy-delete:${id}`),
      run: async (ctx) => {
        const count = { removed: 0, kept: 0, unknown: 0, failed: 0 };
        const open = new Set(ids); // rows with no answer yet
        let unknownInBin = null; // profiles of the bin in no book; null: not read
        const end = (id, status, words, group) => {
          count[group]++;
          open.delete(id);
          ctx.update(id, status, words);
        };
        const done = () => {
          const summary = deleteSummary(count);
          ctx.log(summary);
          if (count.failed) ctx.job.error = summary;
          return { ...count, summary, binUnknown: unknownInBin };
        };
        try {
          const emails = new Set((store?.all?.() ?? []).map((a) => String(a.proxyId ?? '')).filter(Boolean));
          for (const id of ids.filter((x) => emails.has(x))) {
            ctx.info(id, { kept: true });
            end(id, 'warn', KEPT_FOR_EMAIL, 'kept');
          }
          const send = ids.filter((x) => !emails.has(x));
          if (!send.length) return done();
          for (const id of send) ctx.update(id, 'working', 'đang xóa');
          /** One answer of the back end's shape onto its row. */
          const answer = (r) => {
            const id = String(r.proxyId);
            const [status, words, kept] = deleteRow(r);
            if (kept) ctx.info(id, { kept: true });
            // Which profiles in the recycle bin still point at it: their number and name, for the detail panel.
            if (r.outcome === 'in-use-trash') ctx.info(id, { trash: (r.profiles ?? []).map((x) => ({ no: String(x.no ?? ''), name: safeText(String(x.name ?? '')) })) });
            if (r.cleanup === false) ctx.log('Chưa dọn được ghi chú, tag', { key: id, level: 'warn' });
            end(id, status, words, wasRemoved(r) ? 'removed' : kept ? 'kept' : status === 'unknown' ? 'unknown' : 'failed');
          };
          let users;
          try {
            if (!store) throw new Error('không có kho email');
            ({ users, binUnknown: unknownInBin } = await binnedUsers({ views, store, book, bundles, readBin }));
          } catch (err) {
            logDetail(err, 'xóa proxy: đọc sổ thùng rác');
            for (const proxyId of send) answer({ proxyId, outcome: 'refused', reason: 'TRASH_UNREADABLE_PROXY' });
            return done();
          }
          for (const proxyId of send.filter((x) => users.has(x))) answer({ proxyId, outcome: 'in-use-trash', profiles: users.get(proxyId) });
          const clear = send.filter((x) => !users.has(x));
          if (!clear.length) return done();
          ctx.checkCancel();
          // From here a server that dies leaves these rows unknown, not cancelled.
          ctx.sent(clear);
          // ignoreTrash: only ever for ids the books above do not name, never from anything the page sends. The back
          // end still keeps one a live profile uses, or a bin record that does show a proxy.
          for (const r of await call(() => ads.deleteProxies(clear, { ignoreTrash: true }))) answer(r);
          for (const id of [...open]) end(id, 'unknown', UNKNOWN_TEXT, 'unknown');
          return done();
        } catch (err) {
          if (err instanceof CancelledError) throw err;
          // A refusal written for the page comes before the first delete; anything else may have happened after it.
          if (err instanceof HttpError) {
            for (const id of open) ctx.update(id, 'error', err.message);
            throw new RowError(err.message);
          }
          logDetail(err, 'xóa proxy');
          for (const id of open) ctx.update(id, 'unknown', UNKNOWN_TEXT);
          throw new RowError(SERVER_ERROR_TEXT);
        }
      },
    });
  }

  remove.binUnknown = binUnknown;
  return remove;
}
