// Check a profile's login on a site and, when asked, log it back in.
// Same steps as scripts/tasks/claude/cookie-refresh.mjs, reported per profile to the dashboard:
// open → visit the site → logged in? → (logged out and login asked) loginSite → close.
// loginSite (src/tasks/claude/login.js) types the email, then reads the verification email through the
// temp-mail API (EmailClient, EMAIL_API_KEY) and opens the link inside the profile.
// A profile that is already open is skipped: someone may be using that browser, and this
// runner always closes the browser it opened.
import { SITES } from '../browser/session/verify.js';
import { SITE_LOGINS, loginSite } from '../tasks/claude/login.js';
import { evaluateInNewTab } from '../browser/adspower/cdp.js';
import { EmailClient } from '../tasks/claude/email-client.js';
import { CancelledError, ROW_FAILED, pageText } from './jobs.js';
import { logDetail } from './error-reply.js';

// proxy_detection '1' keeps AdsPower's start page (start.adspower.net, shows the exit IP / proxy) as
// the first tab, so the owner can see the proxy is in use. Measured 2026-12-01 on a TEST- profile,
// hidden: proxy_detection '0' is what turns the first tab into about:blank; ip_tab and
// last_opened_tabs do not. The site check runs in its own new tab and leaves the first tab alone.
const OPEN = { proxy_detection: '1', last_opened_tabs: '0' };

let mailClient;
let mailError = null;
/** Shared temp-mail client, or null when EMAIL_API_KEY is missing. */
export function getMailClient() {
  if (mailClient === undefined) {
    try {
      mailClient = new EmailClient();
    } catch (err) {
      mailClient = null;
      mailError = err.message;
    }
  }
  return mailClient;
}
export function mailStatus() {
  return getMailClient() ? { ok: true, error: null } : { ok: false, error: mailError };
}
/** Forget the cached client (after the key in .env changed). */
export function resetMailClient() {
  mailClient = undefined;
  mailError = null;
}

export function siteSpec(site) {
  if (SITES[site]) return SITES[site];
  return {
    url: `https://${site}/`,
    probe: `(async () => { await new Promise(r => setTimeout(r, 6000)); return { href: location.href, title: document.title }; })()`,
    loggedIn: () => null,
  };
}

export function knownSites() {
  const names = [...new Set([...Object.keys(SITES), ...Object.keys(SITE_LOGINS)])];
  return names.map((site) => ({ site, canCheck: Boolean(SITES[site]), canLogin: Boolean(SITE_LOGINS[site]) }));
}

/** Origin + path only: query strings and fragments can carry one-time tokens. */
export function cleanHref(href) {
  try {
    const u = new URL(href);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '';
  }
}

/**
 * @param {object} deps  { ads, monitor }
 * @param {object} ctx   job context (log, update, checkCancel)
 * @param {{id:string,name:string}} profile
 * @param {{site:string, login:boolean, email:string, show:boolean, handOver?:boolean}} opts
 *   handOver: once the login link is open, stop and leave the profile open for the person (nothing after it).
 * @returns {Promise<{status:string, detail:string, href:string}>}
 */
export async function checkProfile({ ads, monitor }, ctx, profile, opts) {
  const key = profile.id;
  const log = (msg, level = 'info') => ctx.log(msg, { key, level });
  const spec = siteSpec(opts.site);

  if ((await ads.getActive(key)).active) {
    return { status: 'skipped', detail: 'Profile đang mở sẵn: không đụng vào trình duyệt đang dùng. Đóng nó rồi chạy lại.', href: '' };
  }

  ctx.update(key, 'opening', opts.show ? 'hiện cửa sổ' : 'chạy ẩn');
  log(`Mở profile (${opts.show ? 'hiện cửa sổ' : 'ẩn'})`);
  const session = await ads.openProfile(key, { ...OPEN, headless: opts.show ? '0' : '1' });
  monitor.markOpen(key, true);

  let result;
  let failure = null;
  let leaveOpen = false;
  try {
    if (!session.ws) throw new Error('open-browser không trả về CDP websocket');
    ctx.update(key, 'checking', opts.site);
    log(`Vào ${spec.url} để kiểm đăng nhập`);
    const page = await evaluateInNewTab(session.ws, spec.probe, { url: spec.url, timeoutMs: 60_000 });
    const loggedIn = spec.loggedIn(page);
    const href = cleanHref(page.href);
    log(`Trang: ${href}${page.api !== undefined ? ` · API ${page.api}` : ''}`);

    if (loggedIn) result = { status: 'ok', detail: 'Còn đăng nhập', href };
    else if (loggedIn === null) result = { status: 'unknown', detail: `Chưa có cách kiểm cho ${opts.site}. Trang mở ra: ${page.title || href}`, href };
    else if (!opts.login) result = { status: 'logged-out', detail: 'Mất đăng nhập', href };
    else if (!SITE_LOGINS[opts.site]) result = { status: 'no-handler', detail: `Mất đăng nhập; chưa có bước tự đăng nhập cho ${opts.site}`, href };
    else if (!opts.email) result = { status: 'logged-out', detail: 'Mất đăng nhập; chưa nhập email để đăng nhập lại', href };
    else {
      ctx.checkCancel();
      const mail = getMailClient();
      if (!mail) {
        result = { status: 'logged-out', detail: 'Mất đăng nhập; chưa có API key hệ thống email nên không đăng nhập lại được', href };
      } else {
        ctx.update(key, 'logging-in', opts.email);
        log(`Mất đăng nhập → tự đăng nhập bằng ${opts.email}`);
        // loginSite's log lines (src/tasks/claude/login.js) drive the row status: a visual hCaptcha must
        // be solved by hand in the visible window within 180 s, so the page has to say so loudly.
        const onLog = (m) => {
          const s = String(m).trim();
          log(s);
          if (/hCaptcha challenge/i.test(s)) ctx.update(key, 'waiting-captcha', 'Giải captcha trong cửa sổ AdsPower của profile này (tối đa 180 giây)');
          else if (/captcha: (resolved|timeout)/i.test(s)) ctx.update(key, 'logging-in', opts.email);
          else if (/waiting for (new )?verification email/i.test(s)) ctx.update(key, 'waiting-email', opts.email);
          else if (/found login link|opening login link/i.test(s)) ctx.update(key, 'logging-in', opts.email);
        };
        const lr = await loginSite(session.ws, opts.site, { email: opts.email, mail, log: onLog, stopAfterLink: Boolean(opts.handOver) });
        if (lr.handedOver) leaveOpen = true;
        result = lr.handedOver
          ? { status: 'done', detail: 'Đã mở link đăng nhập. Phần còn lại bạn làm; profile để mở', href: '' }
          : lr.success
          ? { status: 'logged-in', detail: 'Đã đăng nhập lại', href: cleanHref(lr.href) }
          : { status: 'login-failed', detail: 'Đăng nhập chưa xong (vẫn ở trang login)', href: cleanHref(lr.href) };
      }
    }
  } catch (err) {
    failure = err;
  } finally {
    if (!leaveOpen) await close();
  }
  async function close() {
    ctx.update(key, 'closing');
    try {
      await ads.closeAndConfirm(key);
      monitor.markOpen(key, false);
    } catch (err) {
      logDetail(err, `đóng profile ${key}`);
      log('Chưa đóng được profile', 'warn');
    }
  }
  if (failure) {
    if (failure instanceof CancelledError) throw failure;
    if (!pageText(failure)) logDetail(failure, `kiểm đăng nhập ${key}`);
    return { status: 'error', detail: pageText(failure) ?? ROW_FAILED, href: '' };
  }
  return result;
}
