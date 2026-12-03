// What each dashboard button does. Every action validates its input, then becomes a job.
//
// Delete safety (CLAUDE.md rule 1, 2026-11-15): a real profile is deleted ONLY through
// retireProfile (bundle + browser-data copy saved and checked, then delete). Nothing here calls the
// delete command on a real profile; a refused retire stops and is reported, never worked around.
// The direct delete is for TEST profiles only and goes through the wrapper's deleteTestProfiles,
// which refuses any other name. A real profile is also retired only when the request carries its
// exact current name, typed by the owner in the confirmation dialog, checked again against
// AdsPower right before the delete.
//
// Saved data belongs to email accounts (owner, 2026-11-15): linking an email to a profile is what
// starts it (first save right there, cookies refreshed afterwards: retention.js). A real profile
// with no email cannot be saved, so it cannot be deleted either: link an email first. Removing an
// email (removeEmail) is the end of the account: its profile is retired with it and its saved data
// is deleted for good REMOVE_GRACE_DAYS later.
import path from 'node:path';
import { TEST_PREFIX, languagesForCountry } from '../browser/adspower/index.js';
import {
  exportProfile, importBundle, retireProfile, restoreProfile, saveBundle, loadBundle,
  findInRecycleBin, restoreFromRecycleBin, restoreCache, gateRebuilt,
} from '../browser/session/index.js';
import { HttpError, CancelledError } from './jobs.js';
import { checkProfile } from './login-runner.js';
import { bundlePath, listBundles } from './bundles.js';
import { fidelityReport } from './fidelity.js';
import { planLimit, learnLimitFrom, PACKAGE_LIMIT_RE, PLAN_LIMIT_FILE, baselineBundles, recycleBin } from './vault.js';
import { savedProxies, proxyUsage, proxyHistory, pickProxy, proxyIdOf, proxyKey, isTestEmail, profileNameFor, REMOVE_GRACE_DAYS } from './accounts.js';
import { saveBaseline, syncCookies } from './retention.js';
import { mailboxes } from './settings.js';
import { kernelErrorText, clearKernelCache } from './kernels.js';
import { REMARK_UNCHECKED, remarkFailed, markedUnchecked } from '../browser/adspower/gate-mark.js';
import { runNewProfileGate, seenIdentities, deleteFailed, gateProblem } from './new-profile-gate.js';
import { hostNeedsMeasuredBundle, unmeasuredRefusalText } from './host-needs.js';

const FID_STEPS = {
  settings: 'cài đặt profile',
  cookies: 'cookie',
  fingerprint: 'mở ẩn để đo fingerprint',
  storage: 'dữ liệu trình duyệt',
};

/** One line for the gate's report on a rebuilt profile. */
export function gateText(g) {
  if (g.verdict === 'pass') return `cổng kiểm đạt ${g.passed}/${g.total}`;
  if (g.verdict === 'fail') return `TRƯỢT cổng kiểm (${g.passed}/${g.total} mục đạt): ${g.fails.join('; ')} (chỉ báo, profile giữ nguyên)`;
  return `chưa đo được cổng kiểm: ${g.error}`;
}

/** [item status, one-line detail] for a fidelity report. */
export function verdictLine(r) {
  const s = r.summary;
  const compared = s.total - s.skip;
  const skipped = s.skip ? `; ${s.skip} mục không so được` : '';
  if (r.verdict === 'match') return ['match', `Khớp ${s.ok}/${compared} trường${skipped}`];
  if (r.verdict === 'partial') return ['partial', `Khớp ${s.ok}/${compared} trường${skipped}`];
  if (r.verdict === 'known-diff') return ['known-diff', `Khớp ${s.ok}/${compared}; khác ${s.known} trường không chép được khi tạo lại${skipped}`];
  const diffs = r.rows.filter((x) => x.status === 'diff').map((x) => x.label);
  return ['mismatch', `LỆCH ${s.diff} trường: ${diffs.slice(0, 4).join(', ')}${diffs.length > 4 ? '…' : ''}`];
}

const SITE_RE = /^[a-z0-9.-]+\.[a-z]{2,}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * AdsPower's own refusal for a full plan, made plain. A create refusal carries the quota, which is
 * remembered (vault.js learnLimitFrom) so the dashboard knows it from then on. Returns the new
 * message, or null when the error is not a quota refusal.
 */
export function quotaRefusal(message, { file = PLAN_LIMIT_FILE } = {}) {
  const n = learnLimitFrom(message, { file });
  if (n) return `AdsPower từ chối: tài khoản AdsPower chỉ cho ${n} profile (đã ghi nhớ hạn mức ${n}). Cất bớt tài khoản rồi thử lại. AdsPower báo: ${message}`;
  if (PACKAGE_LIMIT_RE.test(String(message ?? ''))) return `AdsPower từ chối: đã đầy hạn mức profile của gói (AdsPower không nêu số). Cất bớt tài khoản rồi thử lại. AdsPower báo: ${message}`;
  return null;
}

export function createActions({ ads, jobs, monitor, state, persist, store, runGate = runNewProfileGate, runRebuiltGate = gateRebuilt, limitFile = PLAN_LIMIT_FILE, needsMeasured = hostNeedsMeasuredBundle() }) {
  state.gate ??= {};
  function pickProfiles(ids) {
    if (!Array.isArray(ids) || !ids.length) throw new HttpError(400, 'Chưa chọn profile nào');
    return [...new Set(ids.map(String))].map((id) => {
      const p = monitor.profile(id);
      if (!p) throw new HttpError(404, `Không thấy profile ${id} (bấm Làm mới?)`);
      return p;
    });
  }

  const problemOf = (id) => gateProblem(state.gate, id, monitor.profile?.(id));

  /** Give a profile made inside a running job to that job: nothing else may open, link or delete it meanwhile. */
  function claim(ctx, claims, id) {
    jobs.claims?.set(id, ctx.job?.id);
    claims.push(id);
  }

  /** A profile that did not pass the gate after its creation is never used (opened, logged in, saved from). */
  function refuseGated(profiles, what) {
    for (const p of profiles) {
      const why = problemOf(p.id);
      if (why) throw new HttpError(409, `${label(p)} không ${what} được: ${why}. Cất rồi xóa nó, tạo lại profile khác.`);
    }
  }

  /** Written at once, not debounced: a server stopped right after must still know this profile was not checked. */
  function rememberGate(id, record) {
    state.gate[id] = { ...record, at: Date.now() };
    (persist.flush ?? persist)();
  }

  const label = (p) => `#${p.no} ${p.name}`;
  const items = (profiles) => profiles.map((p) => ({ key: p.id, label: label(p) }));
  const count = (n, what) => `${n} ${what}`;

  /** The unmeasured-bundle refusal in plain words (key = the bundle file of that row), or null. */
  function refusal(err, key) {
    if (err?.code !== 'UNMEASURED_BUNDLE') return null;
    const all = listBundles().filter((b) => !b.error);
    const source = all.find((b) => b.file === key)?.source.id;
    return unmeasuredRefusalText(err, { measuredFile: all.find((b) => b.measured && b.source.id === source)?.file });
  }

  /** Run fn for each key; one failure marks that row and moves on; cancel stops the loop. */
  async function each(ctx, keys, fn) {
    let failed = 0;
    for (const key of keys) {
      ctx.checkCancel();
      try {
        await fn(key);
      } catch (err) {
        if (err instanceof CancelledError) throw err;
        failed++;
        const msg = refusal(err, key) ?? quotaRefusal(err.message, { file: limitFile }) ?? err.message;
        ctx.update(key, 'error', msg);
        ctx.log(msg, { key, level: 'error' });
      }
    }
    return { failed };
  }

  /**
   * Run the fidelity check on `profileId` against a bundle; store the report; return [status, detail].
   * hintsWritten: whether the recreate wrote the source's client hints (from restoreProfile). A later
   * re-check reuses what the first report recorded; otherwise fidelityReport's default applies.
   */
  async function runFidelity(ctx, key, profileId, file, { hintsWritten } = {}) {
    const bundle = loadBundle(bundlePath(file));
    const report = await fidelityReport(ads, profileId, bundle, {
      bundleFile: file,
      hintsWritten: hintsWritten ?? state.fidelity[profileId]?.hintsWritten ?? undefined,
      step: (s) => {
        ctx.update(key, 'checking', `Đối chiếu: ${FID_STEPS[s] ?? s}`);
        ctx.log(`Đối chiếu ${FID_STEPS[s] ?? s}`, { key });
      },
    });
    // After the comparison, which must read the stored cookies before any open. Report only (real data inside).
    if (report.recreated) report.gate = await rebuiltGate(ctx, key, profileId, bundle);
    state.fidelity[profileId] = report;
    persist();
    for (const r of report.rows.filter((x) => x.status === 'diff')) ctx.log(`Lệch: ${r.label}`, { key, level: 'warn' });
    const [status, line] = verdictLine(report);
    if (!report.gate) return [status, line];
    return [report.gate.verdict !== 'pass' && status !== 'mismatch' ? 'warn' : status, `${line} · ${gateText(report.gate)}`];
  }

  /**
   * A profile rebuilt from one that failed the gate is the same bad machine (the rebuilt gate compares it with that
   * very source): the lock goes with it. Writes the dashboard's record only, never the profile.
   */
  const lockOf = (bundle) => gateProblem(state.gate, bundle.source?.profile_id, bundle.source ?? {}); // null when the dashboard knows it passed

  function carryLock(bundle, profileId) {
    const src = bundle.source ?? {};
    const why = gateProblem(state.gate, src.profile_id, src);
    if (!why) return null;
    rememberGate(profileId, { status: 'fail', passed: 0, total: 0, fails: [`dựng lại từ profile ${src.profile_id}: ${why}`], reported: [], identity: null });
    return problemOf(profileId);
  }

  async function rebuiltGate(ctx, key, profileId, bundle) {
    ctx.update(key, 'checking', 'cổng kiểm trên profile dựng lại');
    const g = await runRebuiltGate(ads, profileId, bundle);
    for (const f of g.fails) ctx.log(`Cổng kiểm trên profile dựng lại, trượt: ${f}`, { key, level: 'warn' });
    return g;
  }

  /** A new profile that did not get the source's uaData (platformVersion follows the UA): say so. */
  function logHints(ctx, key, res) {
    const h = res.clientHints;
    if (!h || h.written) return;
    const notYet = /no writeClientHints/.test(h.error ?? '');
    ctx.log(`Chưa chép được phiên bản hệ điều hành (platformVersion) của profile gốc: profile mới lấy theo UA${notYet ? '' : ` (${h.error})`}`, { key, level: notYet ? 'info' : 'warn' });
  }

  /** Pre-check against the plan limit (vault.js); a number the live count disproves blocks nothing: AdsPower decides. */
  function requireSlots(n) {
    const used = monitor.profiles.length;
    const limit = planLimit({ used, file: limitFile });
    if (limit == null) return;
    const free = limit - used;
    if (n > free) {
      throw new HttpError(409, `Không đủ chỗ: còn ${Math.max(0, free)}/${limit} chỗ trống, cần ${n}. Cất bớt tài khoản trước, hoặc sửa hạn mức (Kho tài khoản → Sửa hạn mức) nếu tài khoản AdsPower cho nhiều hơn ${limit}.`);
    }
  }

  /** Saving data needs an email on the profile (TEST profiles are exempt so the tool can be tried). */
  function requireEmail(profiles, what) {
    for (const p of profiles) {
      if (!p.isTest && !store.byProfile(p.id)) throw new HttpError(400, `${label(p)} chưa gắn email nên ${what}. Gắn email cho nó trước (tab Kho tài khoản).`);
    }
  }

  /**
   * First save of a just-linked profile, or a cookie refresh when it already has a measured
   * baseline. Never throws: a failed save is reported and the link stays.
   * @returns {Promise<{ok:boolean, text:string}>}
   */
  async function firstSave(ctx, key, id) {
    try {
      const base = baselineBundles().get(id);
      if (base?.measured) {
        const r = await syncCookies(ads, id);
        return { ok: true, text: r.status === 'updated' ? `cập nhật cookie ${r.before} → ${r.count}` : 'dữ liệu đã lưu từ trước' };
      }
      const open = (await ads.getActive(id)).active;
      // An unmeasured bundle could never be built from here: write none. retention.js saves once it is closed.
      if (open && needsMeasured) {
        // Only a missing first save is done by itself; an unmeasured copy already saved is not measured again unasked.
        const next = base
          ? 'bản đã lưu trước đây không đo nên máy này không dựng được từ nó: đóng profile rồi bấm "Xuất"'
          : 'đóng bằng nút "Đóng" ở đây thì dashboard tự lưu (sau việc đang chạy); đóng trong app AdsPower thì lưu ở lượt kiểm sau (tối đa 30 phút)';
        if (!base) api.retention?.firstSaveDeferred?.(id); // an earlier failure must not hold back the promised save
        const text = `CHƯA lưu dữ liệu${base ? ' mới' : ''}: profile đang mở nên chưa đo được; ${next}`;
        ctx.log(text, { key, level: 'warn' });
        return { ok: false, text };
      }
      ctx.update(key, 'working', open ? 'lưu dữ liệu lần đầu (đang mở nên chưa đo fingerprint)' : 'lưu dữ liệu lần đầu: mở ẩn để đo fingerprint (khoảng 15 giây)');
      const { file, bundle } = await saveBaseline(ads, id, { measure: !open });
      ctx.log(`Lưu dữ liệu lần đầu: ${file} (${bundle.cookies.length} cookie${open ? ', chưa đo fingerprint' : ''})`, { key });
      return { ok: true, text: `đã lưu ${bundle.cookies.length} cookie${open ? ', chưa đo fingerprint' : ' và fingerprint'}` };
    } catch (err) {
      api.retention?.firstSaveFailed?.(id); // no automatic reopening in a loop
      ctx.log(`Chưa lưu được dữ liệu lần đầu: ${err.message}`, { key, level: 'warn' });
      return { ok: false, text: 'CHƯA lưu được dữ liệu (xem nhật ký)' };
    }
  }

  function rememberLogin(id, site, r) {
    state.login[id] ??= {};
    state.login[id][site] = { status: r.status, at: Date.now(), href: r.href ?? '', detail: r.detail ?? '' };
    persist();
  }

  const api = {
    open({ profileIds, show = true }) {
      const profiles = pickProfiles(profileIds);
      refuseGated(profiles, 'mở');
      return jobs.create({
        kind: 'open',
        lane: 'quick',
        title: `Mở ${profiles.length === 1 ? label(profiles[0]) : count(profiles.length, 'profile')}`,
        items: items(profiles),
        claims: profiles.map((p) => p.id),
        run: (ctx) =>
          each(ctx, profiles.map((p) => p.id), async (id) => {
            refuseGated([profiles.find((x) => x.id === id)], 'mở'); // again: the job may have waited
            if ((await ads.getActive(id)).active) {
              monitor.markOpen(id, true);
              return ctx.update(id, 'skipped', 'Đã mở sẵn');
            }
            ctx.update(id, 'opening');
            // proxy_detection '1': first tab stays AdsPower's start page (shows the proxy in use).
            await ads.openProfile(id, { proxy_detection: '1', headless: show ? '0' : '1' });
            monitor.markOpen(id, true);
            ctx.update(id, 'done', show ? 'Đã mở (hiện cửa sổ)' : 'Đã mở (ẩn)');
          }),
      });
    },

    close({ profileIds }) {
      const profiles = pickProfiles(profileIds);
      return jobs.create({
        kind: 'close',
        lane: 'quick',
        title: `Đóng ${profiles.length === 1 ? label(profiles[0]) : count(profiles.length, 'profile')}`,
        items: items(profiles),
        claims: profiles.map((p) => p.id),
        run: (ctx) =>
          each(ctx, profiles.map((p) => p.id), async (id) => {
            ctx.update(id, 'closing');
            const r = await ads.closeAndConfirm(id);
            monitor.markOpen(id, false);
            ctx.update(id, 'done', r.alreadyClosed ? 'Đã đóng từ trước' : `Đã đóng (${(r.waitedMs / 1000).toFixed(1)} s)`);
          }),
        // markOpen(false) above hides this close from the monitor's poll. Where the first save waits for the close
        // (needsMeasured), ask for it here.
        after: needsMeasured ? () => api.retention?.sync(profiles.map((p) => p.id)) : undefined,
      });
    },

    /** Check login on a site; with login=true, log logged-out profiles back in. */
    check({ profileIds, site = 'claude.ai', login = false, emails = {}, show = false }) {
      const profiles = pickProfiles(profileIds);
      refuseGated(profiles, login ? 'đăng nhập' : 'kiểm đăng nhập');
      // Login may stop on an hCaptcha that only a person can solve, in the visible window
      // (login session, 2026-11-15): never log in hidden.
      if (login) show = true;
      site = String(site).trim().toLowerCase();
      if (!SITE_RE.test(site)) throw new HttpError(400, `Trang không hợp lệ: ${site}`);
      const emailOf = {};
      for (const p of profiles) {
        const e = String(emails?.[p.id] ?? monitor.emailFor(p) ?? '').trim();
        if (e && !EMAIL_RE.test(e)) throw new HttpError(400, `Email không hợp lệ cho ${label(p)}: ${e}`);
        emailOf[p.id] = e;
        if (login && e && e !== monitor.emailFor(p)) state.emails[p.id] = e;
      }
      if (login) persist();
      const what = login ? 'Chạy login' : 'Kiểm đăng nhập';
      return jobs.create({
        kind: login ? 'login' : 'verify',
        title: `${what} ${site} · ${profiles.length === 1 ? label(profiles[0]) : count(profiles.length, 'profile')}`,
        items: items(profiles),
        claims: profiles.map((p) => p.id),
        run: async (ctx) => {
          const tally = {};
          await each(ctx, profiles.map((p) => p.id), async (id) => {
            const p = profiles.find((x) => x.id === id);
            refuseGated([p], 'kiểm đăng nhập');
            const r = await checkProfile({ ads, monitor }, ctx, p, { site, login, email: emailOf[id], show });
            ctx.update(id, r.status, r.detail);
            ctx.log(`Kết quả: ${r.detail}`, { key: id, level: ['ok', 'logged-in'].includes(r.status) ? 'info' : 'warn' });
            tally[r.status] = (tally[r.status] ?? 0) + 1;
            if (r.status !== 'skipped') rememberLogin(id, site, r);
          });
          monitor.publish();
          return { site, tally };
        },
        // A login changes the cookies: refresh the saved ones once the profiles are released.
        after: () => api.retention?.sync(profiles.map((p) => p.id)),
      });
    },

    export({ profileIds, measure: asked = false }) {
      const profiles = pickProfiles(profileIds);
      const measure = needsMeasured || Boolean(asked);
      requireEmail(profiles, 'không lưu dữ liệu');
      refuseGated(profiles, 'xuất dữ liệu');
      return jobs.create({
        kind: 'export',
        title: `Xuất dữ liệu · ${profiles.length === 1 ? label(profiles[0]) : count(profiles.length, 'profile')}`,
        items: items(profiles),
        claims: profiles.map((p) => p.id),
        run: (ctx) =>
          each(ctx, profiles.map((p) => p.id), async (id) => {
            refuseGated([profiles.find((x) => x.id === id)], 'xuất dữ liệu');
            if (measure && (await ads.getActive(id)).active) throw new Error('Profile đang mở nên không đo fingerprint được: chưa lưu gì. Đóng profile rồi bấm "Xuất" lại.');
            ctx.update(id, 'working', measure ? 'đo fingerprint (mở rồi đóng profile)' : 'đọc cookie, UA, proxy');
            const bundle = await exportProfile(ads, id, { measure });
            const file = saveBundle(bundle);
            const gaps = bundle.fingerprint?.gaps?.length ? ` · ${bundle.fingerprint.gaps.length} ghi chú fingerprint` : '';
            ctx.update(id, 'done', `${bundle.cookies.length} cookie → ${path.basename(file)}${gaps}`);
          }),
      });
    },

    import({ files, test = false, name, groupId }) {
      const list = [...new Set([].concat(files ?? []))];
      if (!list.length) throw new HttpError(400, 'Chưa chọn dữ liệu đã lưu');
      const bundles = list.map((f) => ({ file: f, path: bundlePath(f) }));
      requireSlots(bundles.length);
      const claims = bundles.map((b) => `bundle:${b.file}`);
      return jobs.create({
        kind: 'import',
        title: `Nạp ${count(bundles.length, 'bản dữ liệu')} thành profile mới${test ? ' (TEST)' : ''}`,
        items: bundles.map((b) => ({ key: b.file, label: b.file })),
        claims,
        run: async (ctx) => {
          const r = await each(ctx, bundles.map((b) => b.file), async (f) => {
            ctx.update(f, 'working', 'tạo profile');
            const b = bundles.find((x) => x.file === f);
            const bundle = loadBundle(b.path);
            const res = await importBundle(ads, bundle, { lock: lockOf(bundle), test, name: name || undefined, groupId: groupId || undefined });
            claim(ctx, claims, res.profile_id);
            const locked = carryLock(bundle, res.profile_id);
            logHints(ctx, f, res);
            const cc = res.cookieCheck;
            const g = await rebuiltGate(ctx, f, res.profile_id, bundle);
            if (locked) return ctx.update(f, 'gate-failed', `#${res.profile_no} ${res.name} · ${locked} · ${gateText(g)}`);
            ctx.update(f, cc.ok && g.verdict === 'pass' ? 'done' : 'warn', `#${res.profile_no} ${res.name} · cookie ${cc.stored}/${cc.sent}${cc.ok ? '' : ` · thiếu ${cc.missing.length}, khác ${cc.valueDiff.length}`} · ${gateText(g)}`);
          });
          monitor.tick({ full: true });
          return r;
        },
      });
    },

    /**
     * Bring stored accounts back. Default: recycle bin only (same profile, identical fingerprint).
     * A recreate from the bundle (new profile, NOT_COPYABLE fingerprint values change) needs
     * recreate or allowRecreate, which the dashboard sends only after an explicit confirmation.
     * verify (default on): run the fidelity check right after, against the same bundle.
     */
    restore({ files, recreate = false, allowRecreate = false, test = false, groupId, name, cache = true, verify = true }) {
      const list = [...new Set([].concat(files ?? []))];
      if (!list.length) throw new HttpError(400, 'Chưa chọn dữ liệu đã lưu');
      const bundles = list.map((f) => {
        const p = bundlePath(f);
        const b = loadBundle(p);
        return { file: f, path: p, sourceId: b.source.profile_id, label: `#${b.source.profile_no} ${b.source.name}` };
      });
      requireSlots(bundles.filter((b) => !monitor.profile(b.sourceId)).length);
      const claims = bundles.flatMap((b) => [`bundle:${b.file}`, b.sourceId]);
      return jobs.create({
        kind: 'restore',
        title: `Khôi phục${recreate ? ' (tạo mới)' : ''} ${bundles.length === 1 ? bundles[0].label : count(bundles.length, 'tài khoản')}`,
        items: bundles.map((b) => ({ key: b.file, label: b.label })),
        claims,
        run: async (ctx) => {
          const r = await each(ctx, bundles.map((b) => b.file), async (f) => {
            ctx.update(f, 'working', recreate ? 'tạo profile mới' : 'tìm trong thùng rác');
            const b = bundles.find((x) => x.file === f);
            let res;
            try {
              const bundle = loadBundle(b.path);
              res = await restoreProfile(ads, bundle, {
                lock: lockOf(bundle),
                recreate, allowRecreate: recreate || allowRecreate, test, cache,
                groupId: groupId || undefined, name: name || undefined,
              });
            } catch (err) {
              if (/not in the recycle bin/i.test(err.message)) {
                // An unmeasured bundle cannot be rebuilt here either: do not send the user to try.
                if (needsMeasured && !loadBundle(b.path).fingerprint?.measured) throw Object.assign(new Error(err.message), { code: 'UNMEASURED_BUNDLE', gone: true });
                throw new Error('Không còn trong thùng rác (quá 30 ngày?). Làm mới tab Kho tài khoản rồi bấm Khôi phục: sẽ tạo profile mới từ dữ liệu đã lưu (vài trường fingerprint sẽ khác, hộp xác nhận nêu rõ).');
              }
              throw err;
            }
            const how = { 'already-exists': 'Profile vẫn còn, không làm gì', 'recycle-bin': 'Lấy từ thùng rác', recreated: 'Tạo lại từ dữ liệu đã lưu' }[res.method] ?? res.method;
            ctx.log(`${how}: #${res.profile_no ?? '?'} ${res.name ?? ''}`, { key: f });
            let locked = null;
            if (res.method === 'recreated') {
              claim(ctx, claims, res.profile_id);
              locked = carryLock(loadBundle(b.path), res.profile_id);
              logHints(ctx, f, res);
            } else locked = gateProblem(state.gate, res.profile_id, loadBundle(b.path).source);
            // A recreate gives a new profile id: move the email's link to it.
            const acc = store.byProfile(b.sourceId);
            if (acc && res.profile_id && res.profile_id !== b.sourceId) {
              store.link(acc.email, res.profile_id);
              ctx.log(`${acc.email} giờ gắn với profile mới ${res.profile_id}`, { key: f });
            }
            monitor.tick({ full: true });
            // A rebuild is compared and gated like any other (a report); one that is locked is then left alone.
            const report = locked && res.method === 'recreated' ? (await runFidelity(ctx, f, res.profile_id, f, { hintsWritten: res.clientHints?.written === true }))[1] : '';
            if (locked) return ctx.update(f, 'gate-failed', `${how} · #${res.profile_no ?? '?'} ${res.name ?? ''} · ${locked}. Bị khóa, đừng dùng.${report ? ` · ${report}` : ''}`);
            if (verify && res.method !== 'already-exists') {
              const [st, detail] = await runFidelity(ctx, f, res.profile_id, f, {
                hintsWritten: res.method === 'recreated' ? res.clientHints?.written === true : undefined,
              });
              ctx.update(f, st, `${how} · ${detail}`);
            } else {
              const cc = res.cookieCheck;
              const g = res.method === 'recreated' ? await rebuiltGate(ctx, f, res.profile_id, loadBundle(b.path)) : null;
              ctx.update(f, (cc && !cc.ok) || (g && g.verdict !== 'pass') ? 'warn' : 'done', `${how} · #${res.profile_no ?? '?'} ${res.name ?? ''}${cc ? ` · cookie ${cc.stored}/${cc.sent}` : ''}${g ? ` · ${gateText(g)}` : ''}`);
            }
          });
          monitor.tick({ full: true });
          return r;
        },
      });
    },

    /** Fidelity check of existing profiles against their baseline bundle. */
    fidelity({ profileIds }) {
      const profiles = pickProfiles(profileIds);
      refuseGated(profiles, 'đối chiếu');
      const base = baselineBundles();
      const pairs = profiles.map((p) => {
        const file = base.get(p.id)?.file ?? state.fidelity[p.id]?.bundleFile;
        if (!file) throw new HttpError(400, `${label(p)} chưa có bản gốc: tài khoản này chưa được cất lần nào`);
        if (monitor.openIds.has(p.id)) throw new HttpError(400, `${label(p)} đang mở. Đóng nó trước (đối chiếu cần mở lại ở chế độ như lúc cất).`);
        return { p, file };
      });
      return jobs.create({
        kind: 'fidelity',
        title: `Đối chiếu · ${profiles.length === 1 ? label(profiles[0]) : count(profiles.length, 'profile')}`,
        items: items(profiles),
        claims: profiles.map((p) => p.id),
        run: (ctx) =>
          each(ctx, profiles.map((p) => p.id), async (id) => {
            refuseGated([profiles.find((x) => x.id === id)], 'đối chiếu');
            const { file } = pairs.find((x) => x.p.id === id);
            const [st, detail] = await runFidelity(ctx, id, id, file);
            ctx.update(id, st, detail);
          }),
      });
    },

    /**
     * Restart the recycle-bin clock of stored accounts: restore (same profile), put its newest
     * browser-data backup back, then retire it again (rule 1: a real profile is deleted only through
     * retire). Retire opens it hidden once to measure (about 15 s). Needs one free slot while it runs.
     * A failure after the restore stops the job: that profile stays in AdsPower and is reported; it is
     * never deleted another way.
     */
    // Measured 2026-11-15 (TEST #70): restore + delete kept the profile id and moved delete_time to
    // the second delete, i.e. 30 days left again. deleteAgain=false only restores (accounts deleted
    // outside this tool, which have no bundle to restore from).
    async renew({ profileIds, deleteAgain = true }) {
      const ids = [...new Set([].concat(profileIds ?? []).map(String))];
      if (!ids.length) throw new HttpError(400, 'Chưa chọn tài khoản');
      for (const id of ids) if (monitor.profile(id)) throw new HttpError(400, `${id} đang có profile, không cần ${deleteAgain ? 'gia hạn' : 'khôi phục'}`);
      requireSlots(deleteAgain ? 1 : ids.length);
      if (!deleteAgain) {
        return jobs.create({
          kind: 'restore',
          title: `Khôi phục từ thùng rác (không có dữ liệu đã lưu) · ${count(ids.length, 'tài khoản')}`,
          items: ids.map((id) => ({ key: id, label: id })),
          claims: ids,
          run: async (ctx) => {
            const r = await each(ctx, ids, async (id) => {
              const hit = await findInRecycleBin(ads, id);
              if (!hit) throw new Error('Không còn trong thùng rác');
              const groupId = monitor.groups.find((g) => g.name === hit.group_name)?.id ?? '0';
              const back = await restoreFromRecycleBin(ads, id, groupId);
              ctx.update(id, 'done', `#${back.profile_no} ${back.name} · không có bản gốc nên không đối chiếu; localStorage/IndexedDB đã mất khi xóa`);
            });
            monitor.tick({ full: true });
            return r;
          },
        });
      }
      // Renewing ends in a retire, which saves data: same email rule as "Lưu dữ liệu rồi xóa".
      const bin = new Map((await recycleBin(ads)).map((x) => [String(x.profile_id), x]));
      for (const id of ids) {
        const hit = bin.get(id);
        if (!hit) throw new HttpError(404, `${id} không còn trong thùng rác`);
        if (!store.byProfile(id) && !String(hit.name ?? '').startsWith(TEST_PREFIX)) {
          throw new HttpError(400, `#${hit.profile_no} ${hit.name} chưa gắn email nên không gia hạn được (gia hạn phải lưu dữ liệu rồi mới xóa lại). Chỉ khôi phục được.`);
        }
      }
      return jobs.create({
        kind: 'renew',
        title: `Gia hạn thùng rác · ${count(ids.length, 'tài khoản')}`,
        items: ids.map((id) => ({ key: id, label: id })),
        claims: ids,
        run: async (ctx) => {
          let failed = 0;
          for (const [i, id] of ids.entries()) {
            ctx.checkCancel();
            let back = null; // set once the profile is out of the recycle bin
            try {
              ctx.update(id, 'working', 'tìm trong thùng rác');
              const hit = await findInRecycleBin(ads, id);
              if (!hit) throw new Error('Không còn trong thùng rác');
              const groupId = monitor.groups.find((g) => g.name === hit.group_name)?.id ?? '0';
              // Newest saved copy of its browser data: the delete removed the folder, and retire
              // must not back up an empty one over it.
              const withCache = listBundles().find((b) => !b.error && b.source.id === id && b.cache);
              ctx.update(id, 'working', `khôi phục #${hit.profile_no} (còn ${hit.daysLeft} ngày)`);
              back = await restoreFromRecycleBin(ads, id, groupId);
              if (withCache) {
                ctx.update(id, 'working', 'chép lại dữ liệu trình duyệt đã lưu');
                restoreCache(loadBundle(bundlePath(withCache.file)).cache, id);
              }
              ctx.update(id, 'working', 'lưu dữ liệu (mở ẩn đo fingerprint, khoảng 15 giây), kiểm, rồi xóa lại');
              const { bundle } = await retireProfile(ads, id, { measure: true, cache: true });
              back.retired = true;
              const again = await findInRecycleBin(ads, id);
              if (!again) throw new Error(`Đã lưu và xóa nhưng không thấy lại trong thùng rác: kiểm profile #${back.profile_no}`);
              ctx.update(id, 'done', `#${back.profile_no} ${back.name} · còn ${again.daysLeft} ngày (trước: ${hit.daysLeft}) · lưu ${bundle.cookies.length} cookie${bundle.cache ? ' và dữ liệu trình duyệt' : ''}`);
            } catch (err) {
              if (err instanceof CancelledError) throw err;
              failed++;
              if (back && !back.retired) {
                // Rule 1: a refused retire is reported, never worked around. The profile stays restored.
                const msg = `Đã lấy #${back.profile_no} khỏi thùng rác nhưng không xóa lại được: ${err.message} Profile đang nằm trong AdsPower (chiếm 1 chỗ), chưa xóa gì. Dừng gia hạn.`;
                ctx.update(id, 'error', msg);
                ctx.log(msg, { key: id, level: 'error' });
                for (const rest of ids.slice(i + 1)) ctx.update(rest, 'skipped', 'Chưa chạy: dừng vì tài khoản trước không xóa lại được');
                break;
              }
              const msg = quotaRefusal(err.message, { file: limitFile }) ?? err.message;
              ctx.update(id, 'error', msg);
              ctx.log(msg, { key: id, level: 'error' });
            }
          }
          monitor.tick({ full: true });
          return { failed };
        },
      });
    },

    // ---- email accounts --------------------------------------------------------------------

    /**
     * Add emails to the account list. An email whose name matches an existing profile, a recycle-bin
     * entry or a bundle source (case-insensitive) is linked to it at once (no rename needed).
     * Reports emails that have no mailbox in the mail system (auto-login could not read their inbox).
     */
    async addEmails({ emails }) {
      const list = [...new Set([].concat(emails ?? []).map((e) => String(e).trim()).filter(Boolean))];
      if (!list.length) throw new HttpError(400, 'Chưa có email nào');
      if (list.length > 500) throw new HttpError(400, 'Tối đa 500 email mỗi lần');
      let boxes = null;
      try {
        boxes = await mailboxes();
      } catch {
        boxes = null;
      }
      const boxByEmail = new Map((boxes ?? []).map((m) => [m.email, m]));
      const meta = Object.fromEntries((boxes ?? []).map((m) => [m.email, { expiresAt: m.expiresAt, tag: m.tag, category: m.category }]));
      const { added, existing, invalid } = store.add(list, meta);

      const proxies = await savedProxies(ads);
      const bin = await recycleBin(ads);
      const bundles = baselineBundles();
      const linked = [];
      const firstSaves = [];
      for (const acc of added) {
        const p = monitor.profiles.find((x) => x.name.toLowerCase() === acc.email && !store.byProfile(x.id));
        if (p) {
          store.link(acc.email, p.id, proxyIdOf(proxies, p));
          linked.push(`${acc.email} → #${p.no}`);
          firstSaves.push(p.id);
          continue;
        }
        const x = bin.find((y) => String(y.name ?? '').toLowerCase() === acc.email && !store.byProfile(String(y.profile_id)));
        const b = [...bundles.values()].find((y) => y.source.name.toLowerCase() === acc.email && !store.byProfile(y.source.id));
        const id = x ? String(x.profile_id) : b?.source.id;
        if (id) {
          const host = b?.proxy?.host;
          const pid = host ? proxies.find((q) => proxyKey(q.host, q.port).startsWith(`${host.toLowerCase()}:`))?.id : null;
          store.link(acc.email, id, pid ?? null);
          linked.push(`${acc.email} → ${x ? 'thùng rác' : 'dữ liệu đã lưu'} #${x?.profile_no ?? b.source.no}`);
        }
      }
      monitor.publish();
      for (const id of firstSaves) api.saveFirst({ profileId: id });
      return {
        added: added.length,
        existing,
        invalid,
        linked,
        notInMail: boxes ? added.map((a) => a.email).filter((e) => !boxByEmail.has(e)) : null,
      };
    },

    /** First save for a linked profile that has none yet (emails linked by name, or found by the cookie refresh). */
    saveFirst({ profileId }) {
      const p = monitor.profile(String(profileId));
      if (!p || !store.byProfile(p.id) || jobs.claims.has(p.id) || problemOf(p.id)) return null;
      return jobs.create({
        kind: 'export',
        title: `Lưu dữ liệu lần đầu · ${label(p)}`,
        items: [{ key: p.id, label: label(p) }],
        claims: [p.id],
        run: async (ctx) => {
          const r = await firstSave(ctx, p.id, p.id);
          ctx.update(p.id, r.ok ? 'done' : 'warn', r.text);
        },
      });
    },

    /**
     * Remove an email: the account is no longer used. Its profile is deleted with it (data saved
     * first, so the removal can be undone), the email moves to the "removed" list, and
     * REMOVE_GRACE_DAYS later its saved data is deleted for good. `confirm` must be the email itself,
     * typed by the owner (rule 1: this deletes a real profile).
     */
    removeEmail({ email, confirm }) {
      const acc = store.find(email);
      if (!acc) throw new HttpError(404, `Không có ${email} trong kho`);
      if (String(confirm ?? '').trim().toLowerCase() !== acc.email) throw new HttpError(400, `Gõ lại đúng email ${acc.email} để xác nhận xóa.`);
      const id = acc.profileId;
      if (id && monitor.openIds.has(id)) throw new HttpError(400, `Profile của ${acc.email} đang mở. Đóng nó trước khi xóa email.`);
      return jobs.create({
        kind: 'remove-email',
        title: `Xóa email ${acc.email}`,
        items: [{ key: acc.email, label: acc.email }],
        claims: [`email:${acc.email}`, ...(id ? [id] : [])],
        run: async (ctx) => {
          const key = acc.email;
          const proxies = await savedProxies(ads);
          const px = proxies.find((q) => q.id === acc.proxyId);
          let how = 'không có profile để xóa';
          let profileNo = null;
          const fresh = id ? await ads.getProfile(id) : null;
          if (fresh) {
            profileNo = String(fresh.profile_no ?? '');
            if ((await ads.getActive(id)).active) throw new Error('Profile đang mở: đóng nó trước. Chưa xóa gì.');
            ctx.update(key, 'working', `lưu dữ liệu rồi xóa profile #${profileNo}`);
            // measure: the vault restores from the newest MEASURED bundle (baselineBundles), and this
            // one carries the latest cookies and the browser-data backup an undo needs.
            // Rule 1: retire is the only way; when it refuses, the removal stops (email kept, nothing deleted).
            let bundle;
            try {
              ({ bundle } = await retireProfile(ads, id, { measure: true, cache: true }));
            } catch (err) {
              throw new Error(`Không lưu được dữ liệu trước khi xóa: ${err.message} Chưa xóa gì, email vẫn ở trong kho.`);
            }
            how = `đã xóa profile #${profileNo} (lưu ${bundle.cookies.length} cookie${bundle.cache ? ' và dữ liệu trình duyệt' : ''})`;
            ctx.log(`Đã xóa profile ${id} của ${acc.email}`, { key, level: 'warn' });
          } else if (id) {
            how = 'profile đã bị xóa từ trước';
          }
          const tomb = store.remove(acc.email, {
            profileNo,
            proxyKey: px ? proxyKey(px.host, px.port) : null,
            proxyLabel: px ? `${px.type} ${px.host}${px.port ? `:${px.port}` : ''}` : null,
          });
          store.save.flush();
          ctx.update(key, 'done', `${how} · dữ liệu đã lưu sẽ bị xóa hẳn sau ${REMOVE_GRACE_DAYS} ngày (${new Date(tomb.purgeAt).toLocaleDateString('vi-VN')})${px ? ` · proxy #${px.id} cần đổi` : ''}`);
          monitor.tick({ full: true });
        },
      });
    },

    /** Put a removed email back (within the grace period). Its profile, if deleted, shows as "in the recycle bin". */
    restoreEmail({ email }) {
      const acc = store.undoRemove(email);
      monitor.publish();
      return { ok: true, email: acc.email };
    },

    /** The owner changed this proxy in AdsPower: stop flagging it. */
    proxyChanged({ proxyId }) {
      if (!store.markProxyChanged(proxyId)) throw new HttpError(404, `Proxy #${proxyId} không có email đã xóa nào đang đánh dấu`);
      return { ok: true };
    },

    unlinkEmail({ email }) {
      const acc = store.find(email);
      if (acc?.profileId && jobs.claims.has(acc.profileId)) throw new HttpError(409, 'Profile đang bận với một việc: chờ việc đó xong');
      store.unlink(email);
      monitor.publish();
      return { ok: true };
    },

    /**
     * Link an email to an existing profile and rename the profile to the email (owner's rule,
     * 2026-11-15). The proxy the profile already uses is recorded for the account.
     */
    // thenLogin (owner, 2026-11-15): right after linking, open the profile and check the login; a
    // profile that is already logged in is only marked so, login runs only when it is logged out.
    link({ email, profileId, thenLogin = false, site = 'claude.ai' }) {
      const acc = store.find(email);
      if (!acc) throw new HttpError(404, `Không có ${email} trong kho`);
      const p = monitor.profile(String(profileId));
      if (!p) throw new HttpError(404, 'Chỉ gắn được profile đang có trong AdsPower (khôi phục khỏi thùng rác trước)');
      const other = store.byProfile(p.id);
      if (other && other.email !== acc.email) throw new HttpError(409, `${label(p)} đã gắn với ${other.email}`);
      if (acc.profileId && acc.profileId !== p.id) throw new HttpError(409, `${acc.email} đang gắn profile khác (${acc.profileId}): bỏ gắn trước`);
      return jobs.create({
        kind: 'link',
        lane: 'quick',
        title: `Gắn ${acc.email} ↔ ${label(p)}`,
        items: [{ key: p.id, label: label(p) }],
        claims: [p.id],
        run: async (ctx) => {
          const proxies = await savedProxies(ads);
          const proxyId = proxyIdOf(proxies, p);
          const newName = profileNameFor(acc.email);
          if (p.name !== newName) {
            ctx.update(p.id, 'working', `đổi tên "${p.name}" → "${newName}"`);
            await ads.updateProfile(p.id, { name: newName });
            ctx.log(`Đổi tên profile #${p.no}: "${p.name}" → "${newName}"`, { key: p.id });
          }
          store.link(acc.email, p.id, proxyId ?? acc.proxyId);
          const u = proxyId ? proxyUsage(proxies, store.all(), monitor.profiles).get(proxyId) : null;
          const over = u && u.count > store.settings.proxyLimit;
          const linkedText = `Đã gắn ${acc.email}${proxyId ? ` · proxy #${proxyId} (${u.count}/${store.settings.proxyLimit}${over ? ': VƯỢT giới hạn' : ''})` : ' · proxy không nằm trong danh sách proxy đã lưu'}`;
          // Linking is what makes the profile's data worth keeping: save it now.
          const blocked = problemOf(p.id);
          if (blocked) monitor.tick({ full: true });
          if (blocked) return ctx.update(p.id, 'gate-failed', `${linkedText} · ${blocked}. Chưa lưu dữ liệu; chỉ để cất rồi xóa, đừng dùng.`);
          const saved = await firstSave(ctx, p.id, p.id);
          ctx.update(p.id, over || !saved.ok ? 'warn' : 'done', `${linkedText} · ${saved.text}`);
          if (thenLogin) ctx.log(`Tiếp theo: kiểm đăng nhập ${site}; chỉ đăng nhập nếu đang mất đăng nhập`, { key: p.id });
          monitor.tick({ full: true });
        },
        // Refresh the list first so the follow-up job shows the new name.
        after: thenLogin && !problemOf(p.id)
          ? (job) =>
              monitor
                .tick({ full: true })
                .then(() => api.check({ profileIds: [p.id], site, login: true, emails: { [p.id]: acc.email } }))
                .catch((err) => jobs.addLog(job, `Không bắt đầu được bước kiểm đăng nhập: ${err.message}`, { level: 'error' }))
          : undefined,
      });
    },

    /** Create a new profile for each email that has none: name = email, proxy picked within the limit. */
    createFor({ emails, groupId }) {
      const accs = [...new Set([].concat(emails ?? []).map(String))].map((e) => {
        const acc = store.find(e);
        if (!acc) throw new HttpError(404, `Không có ${e} trong kho`);
        if (acc.profileId) throw new HttpError(400, `${acc.email} đã gắn profile ${acc.profileId}`);
        return acc;
      });
      if (!accs.length) throw new HttpError(400, 'Chưa chọn email');
      // Chrome version (rule 7): createProfile with no version named picks it by the saved ratio,
      // counted across every process (src/browser/adspower/). Nothing to pick here.
      // A new profile needs the country of its proxy (languages); AdsPower's proxy list does not carry one.
      const country = process.env.UI_NEW_PROFILE_COUNTRY;
      if (!languagesForCountry(country)) {
        throw new HttpError(400, `Chưa biết nước của proxy${country ? ` (UI_NEW_PROFILE_COUNTRY="${country}" không có trong bảng ngôn ngữ)` : ''}: đặt UI_NEW_PROFILE_COUNTRY trong .env (ví dụ VN) rồi chạy lại dashboard.`);
      }
      requireSlots(accs.length);
      const claims = accs.map((a) => `email:${a.email}`);
      return jobs.create({
        kind: 'create',
        title: `Tạo profile · ${accs.length === 1 ? accs[0].email : count(accs.length, 'email')}`,
        items: accs.map((a) => ({ key: a.email, label: a.email })),
        claims,
        run: async (ctx) => {
          let gateFailed = 0;
          const r = await each(ctx, accs.map((a) => a.email), async (email) => {
            const acc = store.find(email);
            if (acc.profileId) throw new Error(`đã gắn profile ${acc.profileId}`);
            // Left by a run that was cut off before its gate finished: do not make a twin next to it.
            const twin = (await ads.listProfiles({ name: profileNameFor(email) })).find((p) => p.name === profileNameFor(email) && (markedUnchecked(p) || gateProblem(state.gate, p.profile_id)));
            if (twin) throw new Error(`profile ${twin.profile_id} của ${email} còn trong AdsPower: ${gateProblem(state.gate, twin.profile_id, twin)}. Gắn nó vào email rồi "Lưu dữ liệu rồi xóa", sau đó tạo lại.`);
            const proxies = await savedProxies(ads);
            const usage = proxyUsage(proxies, store.all(), monitor.profiles);
            const limit = store.settings.proxyLimit;
            const test = isTestEmail(email);
            // A proxy that ran a removed email is not given to a new account until it is changed.
            const history = proxyHistory(proxies, store.removed());
            const skip = new Set([...history].filter(([, h]) => h.needsChange).map(([pid]) => pid));
            const proxy = acc.proxyId ? proxies.find((p) => p.id === acc.proxyId) : pickProxy(proxies, usage, limit, { test, skip });
            if (!proxy) {
              const flagged = proxies.filter((p) => p.test === test && skip.has(p.id)).map((p) => `#${p.id}`);
              throw new Error(`Hết proxy: mọi proxy ${test ? 'thử ' : ''}đã dùng đủ ${limit} tài khoản${flagged.length ? ` hoặc đang chờ đổi vì từng chạy email đã xóa (${flagged.join(', ')})` : ''}. Tăng giới hạn trong Cài đặt, thêm proxy trong AdsPower${flagged.length ? ', hoặc đổi proxy rồi bấm "Đã đổi proxy"' : ''}.`);
            }
            ctx.update(email, 'working', `tạo profile, proxy #${proxy.id}`);
            const newOnProxy = acc.proxyId !== proxy.id; // read before link() sets it
            let created;
            try {
              created = await ads.createProfile({ name: profileNameFor(email), group_id: String(groupId || '0'), proxyid: proxy.id, remark: REMARK_UNCHECKED }, { country, fresh: true });
            } catch (err) {
              // The profile exists but storing its settings failed: link it, so it is not lost and a second
              // click does not make a second profile for the same email.
              if (err.profile?.profile_id) {
                store.link(email, err.profile.profile_id, proxy.id);
                rememberGate(err.profile.profile_id, { status: 'fail', email, passed: 0, total: 0, fails: ['chưa lưu đủ cài đặt nên chưa kiểm'], reported: [], identity: null });
                throw new Error(`Profile ${err.profile.profile_id} đã tạo và đã gắn với ${email}, nhưng chưa lưu đủ cài đặt (ngôn ngữ / màn hình): ${kernelErrorText(err)}. Đừng dùng profile này: bấm "Lưu dữ liệu rồi xóa", rồi "Bỏ gắn", rồi tạo lại (đừng bấm khôi phục).`);
              }
              throw new Error(kernelErrorText(err));
            }
            // The gate, before the profile is offered for use: same measurement and rules as ads:batch. The
            // profile is still empty here, so one that fails may be deleted directly (rule 1).
            const id = created.profile_id;
            claim(ctx, claims, id);
            rememberGate(id, { status: 'pending', email, passed: 0, total: 0, fails: [], reported: [], identity: null });
            ctx.update(email, 'checking', `#${created.profile_no}: cổng kiểm (mở ẩn, trang trên máy này)`);
            const gate = await runGate(ads, created, { seen: seenIdentities(state.gate, (pid) => !monitor.profile || Boolean(monitor.profile(pid)) || store.byProfile?.(pid)) });
            for (const r of gate.reported) ctx.log(`Cổng kiểm, chỉ báo: ${r}`, { key: email });
            if (!gate.ok) {
              for (const f of gate.fails) ctx.log(`Trượt cổng kiểm: ${f}`, { key: email, level: 'error' });
              const score = gate.total ? ` (${gate.passed}/${gate.total} mục đạt)` : '';
              const kept = await deleteFailed(ads, id);
              if (kept === null) {
                delete state.gate[id];
                (persist.flush ?? persist)();
                ctx.update(email, 'gate-failed', `Trượt cổng kiểm${score}: ${gate.fails.join('; ')}. Profile rỗng vừa tạo đã xóa, email chưa gắn gì: bấm "Tạo profile" để thử lại.`);
              } else {
                rememberGate(id, { status: 'fail', email, ...gate });
                store.link(email, id, proxy.id);
                await ads.updateProfile(id, { remark: remarkFailed(gate.fails) })
                  .catch((err) => ctx.log(`Không ghi được ghi chú "trượt cổng" vào profile: ${err.message}`, { key: email, level: 'warn' }));
                ctx.update(email, 'gate-failed', `Trượt cổng kiểm${score}: ${gate.fails.join('; ')}. KHÔNG xóa được (${kept}): profile #${created.profile_no} giữ lại và bị khóa, đừng dùng.`);
              }
              gateFailed++;
              return;
            }
            rememberGate(id, { status: 'pass', email, ...gate });
            store.link(email, id, proxy.id);
            // Only now: any write ends "freshly created and empty", and a failed profile must stay deletable.
            await ads.updateProfile(id, { remark: 'Tạo từ kho tài khoản (dashboard)' })
              .catch((err) => ctx.log(`Đạt cổng nhưng chưa xóa được ghi chú "chưa qua cổng kiểm" (sửa tay trong AdsPower): ${err.message}`, { key: email, level: 'warn' }));
            const n = (usage.get(proxy.id)?.count ?? 0) + (newOnProxy ? 1 : 0);
            const saved = await firstSave(ctx, email, created.profile_id);
            ctx.update(email, saved.ok ? 'done' : 'warn', `#${created.profile_no} · Chrome ${created.chrome_version} · cổng kiểm đạt ${gate.passed}/${gate.total} · proxy #${proxy.id} (${n}/${limit}) · ${saved.text}`);
          });
          r.failed += gateFailed;
          clearKernelCache();
          monitor.tick({ full: true });
          return r;
        },
      });
    },

    /**
     * mode "retire": save bundle + browser data folder, then delete (retireProfile). The only mode
     * for a real profile (rule 1); retire always measures and copies the folder.
     * mode "delete": delete only, TEST profiles only (deleteTestProfiles refuses any other name).
     */
    delete({ profileIds, mode = 'retire', confirm = {} }) {
      const profiles = pickProfiles(profileIds);
      if (!['retire', 'delete'].includes(mode)) throw new HttpError(400, `Kiểu xóa không hợp lệ: ${mode}`);
      const real = profiles.filter((p) => !p.isTest);
      if (mode === 'delete' && real.length) {
        throw new HttpError(400, `Profile thật chỉ xóa được bằng "Lưu dữ liệu rồi xóa": ${real.map(label).join(', ')}`);
      }
      requireEmail(profiles, 'không lưu được dữ liệu, mà profile thật chỉ xóa được sau khi đã lưu');
      for (const p of profiles) {
        if (monitor.openIds.has(p.id)) throw new HttpError(400, `${label(p)} đang mở. Đóng nó trước khi xóa.`);
        if (!p.isTest && confirm?.[p.id] !== p.name) {
          throw new HttpError(400, `${label(p)} là profile thật: gõ đúng tên của nó để xác nhận xóa.`);
        }
      }
      return jobs.create({
        kind: mode,
        title: `${mode === 'retire' ? 'Lưu dữ liệu rồi xóa' : 'Xóa'} · ${profiles.length === 1 ? label(profiles[0]) : count(profiles.length, 'profile')}`,
        items: items(profiles),
        claims: profiles.map((p) => p.id),
        run: async (ctx) => {
          const r = await each(ctx, profiles.map((p) => p.id), async (id) => {
            const fresh = await ads.getProfile(id);
            if (!fresh) throw new Error('Không còn trong danh sách AdsPower');
            const isTest = String(fresh.name ?? '').startsWith(TEST_PREFIX);
            if (!isTest && fresh.name !== confirm?.[id]) throw new Error('Tên profile đã đổi so với lúc xác nhận: không xóa');
            if ((await ads.getActive(id)).active) throw new Error('Profile đang mở: không xóa');
            if (mode === 'retire') {
              ctx.update(id, 'working', 'lưu dữ liệu và bản chép dữ liệu trình duyệt, kiểm, rồi xóa');
              const { file, bundle } = await retireProfile(ads, id);
              ctx.update(id, 'done', `Đã xóa · đã lưu ${path.basename(file)} (${bundle.cookies.length} cookie${bundle.cache ? `, dữ liệu trình duyệt ${Math.round(bundle.cache.bytes / 1e6)} MB` : ''})`);
            } else {
              if (!isTest) throw new Error('Không phải profile thử: không xóa thẳng');
              ctx.update(id, 'working', 'xóa');
              await ads.deleteTestProfiles([id]);
              ctx.update(id, 'done', 'Đã xóa (vào thùng rác AdsPower 30 ngày)');
            }
            ctx.log(`Đã xóa profile ${id}`, { key: id, level: 'warn' });
          });
          monitor.tick({ full: true });
          return r;
        },
      });
    },
  };
  return api;
}
