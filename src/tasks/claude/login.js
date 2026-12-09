// Site-specific login handlers using raw CDP.
// Each handler receives an interactive tab and performs multi-step login.
// Currently supports: claude.ai (email → verification link opened in the same browser).
import { connectCdp } from '../../browser/adspower/cdp.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Open a tab at `url`, attach CDP, keep open for multi-step interaction.
 * Caller MUST call .close() when done.
 */
export async function openTab(wsUrl, url, { timeoutMs = 90_000 } = {}) {
  const cdp = await connectCdp(wsUrl, { timeoutMs });
  let targetId;
  try {
    ({ targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' }));
  } catch (err) {
    cdp.close();
    throw err;
  }
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });

  const run = async (expression) => {
    const res = await cdp.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
    }
    return res.result.value;
  };

  const waitForLoad = async (deadline) => {
    while (Date.now() < deadline) {
      if ((await run('document.readyState').catch(() => null)) === 'complete') return;
      await sleep(300);
    }
  };

  const navigate = async (dest) => {
    const nav = await cdp.send('Page.navigate', { url: dest }, sessionId);
    if (nav.errorText) throw new Error(`navigate ${dest}: ${nav.errorText}`);
    await waitForLoad(Date.now() + timeoutMs);
  };

  // Human-like keyboard typing via CDP Input.dispatchKeyEvent.
  // Types one character at a time with a random delay (80-220ms) between keystrokes.
  const typeHuman = async (text, { minDelay = 80, maxDelay = 220 } = {}) => {
    for (const ch of text) {
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown', key: ch, text: ch,
      }, sessionId);
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp', key: ch,
      }, sessionId);
      await sleep(minDelay + Math.random() * (maxDelay - minDelay));
    }
  };

  // Send a raw CDP command on this tab's session (for Input.*, DOM.*, etc.).
  const send = (method, params = {}) => cdp.send(method, params, sessionId);

  // Open a URL in a fresh tab and wait for load. A new tab has none of the old
  // page's beforeunload handlers, so navigating to it can't be blocked by a
  // "Leave site?" dialog (which hangs Page.navigate on the current tab).
  // Returns a controller for the new tab; the login session is shared across
  // tabs of the same profile.
  const newTab = async (dest) => {
    const { targetId: tid } = await cdp.send('Target.createTarget', { url: dest || 'about:blank' });
    const { sessionId: sid } = await cdp.send('Target.attachToTarget', { targetId: tid, flatten: true });
    const runIn = async (expression) => {
      const res = await cdp.send(
        'Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true },
        sid,
      );
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
      }
      return res.result.value;
    };
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if ((await runIn('document.readyState').catch(() => null)) === 'complete') break;
      await sleep(300);
    }
    return {
      run: runIn,
      close: () => cdp.send('Target.closeTarget', { targetId: tid }).catch(() => {}),
    };
  };

  if (url && url !== 'about:blank') await navigate(url);

  return {
    run,
    navigate,
    newTab,
    typeHuman,
    send,
    close: () => {
      cdp.send('Target.closeTarget', { targetId }).catch(() => {});
      cdp.close();
    },
  };
}

// React-safe: set value via the native HTMLInputElement setter + dispatch input/change.
function fillScript(selector, value) {
  const sel = JSON.stringify(selector);
  const val = JSON.stringify(value);
  return `(async () => {
    const el = document.querySelector(${sel});
    if (!el) throw new Error('Element not found: ' + ${sel});
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${val});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`;
}

// ---- verification email (mail API long-poll) ------------------------------

/**
 * Wait for Anthropic's magic-link email through the mail API's long-poll
 * endpoint (/messages/latest) and return the magic-link URL copied from the
 * message. The caller navigates to it in the AdsPower browser — the link is
 * never opened on the mail server's own web page.
 *
 * Filters (measured by the email-API session 2026-11-15): sender_contains=anthropic
 * + link_host=claude.ai + link_path=/magic-link. link_host alone also matches a
 * "Standalone Claude Design" promo (claude.ai/design); link_path=/magic-link
 * excludes it. `since` (taken just before the email is triggered) makes the server
 * return only messages that arrive from here on, even if a captcha delayed us.
 *
 * Transient network / 5xx errors are retried until the deadline instead of
 * failing the whole login on the first hiccup. The URL is never logged: the part
 * after '#' is a one-time token.
 * @param {import('./email-client.js').EmailClient} mail
 * @param {string} email
 * @param {{ since?:string, timeoutMs?:number, log?:Function }} opts
 * @returns {Promise<string>} the magic-link URL
 */
async function waitForMagicLink(mail, email, { since, timeoutMs = 120_000, log = console.log } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const wait = Math.min(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)), 120);
    try {
      const res = await mail.latestMessage(email, {
        since,
        senderContains: 'anthropic',
        linkHost: 'claude.ai',
        linkPath: '/magic-link',
        wait,
      });
      const msg = res?.message;
      const link = msg && (msg.links?.[0]?.url || msg.login_url);
      if (link) {
        log(`  found login link in email from ${msg.sender}`);
        return link;
      }
      // found:false after the server held `wait`s — loop and poll again.
    } catch (err) {
      // A 4xx (bad mailbox / key / params) won't fix itself — fail fast. Only transient
      // network errors and 5xx (no status, or >= 500) are worth retrying until the deadline.
      if (err?.status >= 400 && err?.status < 500) throw err;
      const left = Math.round((deadline - Date.now()) / 1000);
      if (left > 0) log(`  verification email poll retrying (${left}s left): ${err.message}`);
      await sleep(2000);
    }
  }
  throw new Error(`No Anthropic magic-link email received within ${Math.round(timeoutMs / 1000)}s`);
}

// ---- claude.ai handler ---------------------------------------------------

// Detect a TRULY visible hCaptcha challenge (returns { visible: bool }).
// hCaptcha invisible mode preloads challenge iframes in the DOM but hides them
// (visibility:hidden, positioned at top:-9999, off-viewport). Checking only
// offsetWidth would false-positive on those, so require the iframe to be shown
// and inside the viewport — that only happens for a real challenge the user must solve.
const CAPTCHA_CHECK = `(() => {
  for (const f of document.querySelectorAll('iframe')) {
    if (!f.src.includes('frame=challenge')) continue;
    const r = f.getBoundingClientRect();
    const st = getComputedStyle(f);
    const shown = st.visibility !== 'hidden'
      && st.display !== 'none'
      && parseFloat(st.opacity || '1') > 0.1
      && r.width > 50 && r.height > 50
      && r.bottom > 0 && r.top < innerHeight
      && r.right > 0 && r.left < innerWidth;
    if (shown) return { visible: true };
  }
  return { visible: false };
})()`;

// Detect an hCaptcha visual challenge and wait for it to be solved by hand in
// the visible AdsPower window. claude.ai's hCaptcha is enterprise and refused by
// captcha-solving services, so solving is manual; it usually passes invisibly and
// only shows a visual challenge when the IP/fingerprint looks suspicious.
async function handleCaptcha(tab, { log, label = 'captcha', timeoutMs = 180_000 }) {
  await sleep(3000);
  const captcha = await tab.run(CAPTCHA_CHECK).catch(() => ({ visible: false }));
  if (!captcha.visible) return;

  log(`  ${label}: hCaptcha challenge — solve it in the AdsPower window`);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(3000);
    const still = await tab.run(CAPTCHA_CHECK).catch(() => ({ visible: false }));
    if (!still.visible) { log(`  ${label}: resolved`); return; }
    const left = Math.round((deadline - Date.now()) / 1000);
    if (left % 15 < 3) log(`  ${label}: waiting for manual solve (${left}s left)`);
  }
  log(`  ${label}: timeout — proceeding anyway`);
}

// Clear the email field (native setter so React sees the empty value).
const CLEAR_EMAIL = `(() => {
  const el = document.querySelector('input#email, input[type="email"]');
  if (!el) throw new Error('Email input not found');
  el.focus();
  el.click();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, '');
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
})()`;

const READ_EMAIL = `document.querySelector('input#email, input[type="email"]').value`;

// Type the email like a human, then verify it landed correctly. Retries if focus
// was lost (e.g. the user clicked elsewhere) so a wrong email is never submitted.
async function typeEmailReliably(tab, email, log) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    await tab.run(CLEAR_EMAIL);
    await sleep(300);
    await tab.typeHuman(email);
    await sleep(400);
    const got = await tab.run(READ_EMAIL).catch(() => null);
    if (got === email) {
      log(`  email typed correctly: ${email}`);
      return;
    }
    log(`  email mismatch (field has "${got}"), retrying (${attempt}/3)`);
  }
  throw new Error(`Could not type the email correctly after 3 attempts — the field may have lost focus`);
}

async function loginClaudeAi(tab, { email, mail, log, stopAfterLink = false }) {
  // 1. Type the email and verify it landed (retries on focus loss)
  log('  typing email (human-like, verified)');
  await typeEmailReliably(tab, email, log);

  // 2. Final check: make sure the email is still correct right before submitting.
  const beforeClick = await tab.run(READ_EMAIL).catch(() => null);
  if (beforeClick !== email) {
    log(`  email changed before submit (field has "${beforeClick}"), re-typing`);
    await typeEmailReliably(tab, email, log);
  }

  // 3. Mark the moment just before we trigger the email (5s of slack covers a
  //    captcha delay and this machine's small clock skew), then click
  //    "Continue with email" / "Tiếp tục bằng email" (page may be localized).
  const since = new Date(Date.now() - 5000).toISOString();
  log('  clicking Continue with email');
  await tab.run(`(async () => {
    const btn = [...document.querySelectorAll('button')]
      .find(b => /continue with email|tiếp tục bằng email/i.test(b.textContent));
    if (!btn) throw new Error('Button "Continue with email" not found. Buttons: '
      + [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(Boolean).join(' | '));
    btn.click();
  })()`);

  // 4. Handle captcha after submit (manual solve if a visual challenge appears)
  await handleCaptcha(tab, { log, label: 'login captcha' });

  // 5. Wait for the verification email via the mail API long-poll. If it already
  //    arrived while the captcha was being solved, latestMessage returns at once.
  log('  waiting for verification email from Anthropic');
  const link = await waitForMagicLink(mail, email, { since, timeoutMs: 120_000, log });

  // 6. Open the login link in a fresh tab of this same profile. A new tab avoids
  //    the login page's beforeunload ("Leave site?") dialog that hangs a same-tab
  //    navigation. The link is used only here, never opened on the mail server page.
  log('  opening login link in a new AdsPower tab');
  const magic = await tab.newTab(link);
  // stopAfterLink (owner 2026-12-07, «khi dán link xong k cần thao tác gì cả, tất cả các việc sau tôi sẽ làm»):
  // the link is open in the profile; no captcha wait, no check, nothing more.
  if (stopAfterLink) {
    log('  login link opened: the rest is left to the person');
    return { success: false, href: '', linkOpened: true, handedOver: true };
  }
  await sleep(5000);

  // 7. Handle captcha after magic link (second checkpoint), in the new tab
  await handleCaptcha(magic, { log, label: 'verify captcha' });

  // 8. Check if we landed on a logged-in page
  const href = await magic.run('location.href').catch(() => '');
  const success = !!href && !/\/login\b/.test(href);
  log(success ? '  login succeeded' : `  login may have failed (at ${href || 'unknown'})`);
  return { success, href, linkOpened: true };
}

// ---- registry -------------------------------------------------------------

export const SITE_LOGINS = {
  'claude.ai': { url: 'https://claude.ai/login', handler: loginClaudeAi },
};

/**
 * Attempt to log into a site in an open profile's browser.
 * @param {string} wsUrl  CDP websocket from openProfile().ws
 * @param {string} site   e.g. "claude.ai"
 * @param {{ email:string, mail:import('./email-client.js').EmailClient, log?:Function, stopAfterLink?:boolean }} opts
 *   stopAfterLink: return as soon as the login link is open (the browser is left to the person).
 */
export async function loginSite(wsUrl, site, { email, mail, log = console.log, stopAfterLink = false }) {
  const spec = SITE_LOGINS[site];
  if (!spec) throw new Error(`No login handler for ${site}. Supported: ${Object.keys(SITE_LOGINS).join(', ')}`);
  const tab = await openTab(wsUrl, spec.url);
  try {
    return await spec.handler(tab, { email, mail, log, stopAfterLink });
  } finally {
    await tab.close();
  }
}
