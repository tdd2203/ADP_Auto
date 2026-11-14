// Site-specific login handlers using raw CDP.
// Each handler receives an interactive tab and performs multi-step login.
// Currently supports: claude.ai (email → verification link opened in the same browser).
import { connectCdp } from '../adspower/cdp.js';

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

// ---- link extraction ------------------------------------------------------

const LINK_EXTRACTORS = {
  'claude.ai': (html) => {
    // Claude.ai verification emails contain a link back to claude.ai
    const match = html.match(/https:\/\/claude\.ai\/api\/[^\s"'<>]+/);
    if (match) return match[0].replace(/&amp;/g, '&');
    const fallback = html.match(/href=["'](https:\/\/claude\.ai\/[^\s"'<>]+)["']/);
    if (fallback) return fallback[1].replace(/&amp;/g, '&');
    return null;
  },
};

/**
 * Snapshot the inbox: the set of message uids that exist right now.
 * Call this BEFORE triggering the verification email so the email that
 * arrives afterwards is correctly recognized as new (even if a captcha
 * delays us and the email lands while we are still on the captcha).
 */
export async function snapshotInbox(mail, email) {
  const res = await mail.getMessages(email);
  return new Set((res.messages ?? []).map((m) => m.uid));
}

/**
 * Extract the login link from a message object: prefer the structured
 * `login_url` field (the exact link inside the message), fall back to
 * parsing the message body HTML.
 */
async function extractLink(mail, email, msg, site) {
  if (msg.login_url && /claude\.ai/.test(msg.login_url)) {
    return msg.login_url.replace(/&amp;/g, '&');
  }
  const extractor = LINK_EXTRACTORS[site];
  if (!extractor) return null;
  const full = await mail.getMessage(email, msg.uid);
  return extractor(full.body_html ?? full.body_text ?? '');
}

/**
 * Poll the email inbox for a NEW verification message and return its login link.
 * The link string is copied from the message; the caller navigates to it in the
 * AdsPower browser (never opened on the mail server's web page).
 * @param {import('../refresh/email-client.js').EmailClient} mail
 * @param {string} email     mailbox address
 * @param {string} site      e.g. "claude.ai"
 * @param {object} opts
 * @param {Set<string>} opts.knownUids  uids that existed before the email was triggered
 * @returns {Promise<string>} the verification URL
 */
export async function waitForLoginLink(mail, email, site, { knownUids, timeoutMs = 120_000, log = console.log } = {}) {
  // If no pre-submit snapshot was given, take one now (less reliable under captcha delays).
  if (!knownUids) knownUids = await snapshotInbox(mail, email);
  log(`  waiting for new verification email (${knownUids.size} message(s) already in inbox)`);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(5000);
    const now = await mail.getMessages(email);
    const fresh = (now.messages ?? []).filter((m) => !knownUids.has(m.uid));

    for (const msg of fresh) {
      const link = await extractLink(mail, email, msg, site);
      if (link) {
        log(`  found login link in new email from ${msg.sender}`);
        return link;
      }
    }
    const left = Math.round((deadline - Date.now()) / 1000);
    if (left > 0) log(`  no new verification email yet (${left}s left)`);
  }
  throw new Error(`No new verification email with a login link received within ${Math.round(timeoutMs / 1000)}s`);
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

async function loginClaudeAi(tab, { email, mail, log }) {
  // 0. Snapshot the inbox BEFORE triggering the email, so the verification
  //    message is recognized as new even if a captcha delays us for minutes.
  const knownUids = await snapshotInbox(mail, email);
  log(`  inbox snapshot: ${knownUids.size} existing message(s)`);

  // 1. Type the email and verify it landed (retries on focus loss)
  log('  typing email (human-like, verified)');
  await typeEmailReliably(tab, email, log);

  // 2. Final check: make sure the email is still correct right before submitting.
  const beforeClick = await tab.run(READ_EMAIL).catch(() => null);
  if (beforeClick !== email) {
    log(`  email changed before submit (field has "${beforeClick}"), re-typing`);
    await typeEmailReliably(tab, email, log);
  }

  // 3. Click "Continue with email" / "Tiếp tục bằng email" (page may be localized)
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

  // 5. Wait for the NEW verification email and copy its login link
  log('  waiting for verification email from Anthropic');
  const link = await waitForLoginLink(mail, email, 'claude.ai', { knownUids, timeoutMs: 120_000, log });

  // 6. Open the login link in a fresh tab of this same profile. A new tab avoids
  //    the login page's beforeunload ("Leave site?") dialog that hangs a same-tab
  //    navigation. The link is used only here, never opened on the mail server page.
  log('  opening login link in a new AdsPower tab');
  const magic = await tab.newTab(link);
  await sleep(5000);

  // 7. Handle captcha after magic link (second checkpoint), in the new tab
  await handleCaptcha(magic, { log, label: 'verify captcha' });

  // 8. Check if we landed on a logged-in page
  const href = await magic.run('location.href').catch(() => '');
  const success = !!href && !/\/login\b/.test(href);
  log(success ? '  login succeeded' : `  login may have failed (at ${href || 'unknown'})`);
  return { success, href };
}

// ---- registry -------------------------------------------------------------

export const SITE_LOGINS = {
  'claude.ai': { url: 'https://claude.ai/login', handler: loginClaudeAi },
};

/**
 * Attempt to log into a site in an open profile's browser.
 * @param {string} wsUrl  CDP websocket from openProfile().ws
 * @param {string} site   e.g. "claude.ai"
 * @param {{ email:string, mail:import('./email-client.js').EmailClient, log?:Function }} opts
 */
export async function loginSite(wsUrl, site, { email, mail, log = console.log }) {
  const spec = SITE_LOGINS[site];
  if (!spec) throw new Error(`No login handler for ${site}. Supported: ${Object.keys(SITE_LOGINS).join(', ')}`);
  const tab = await openTab(wsUrl, spec.url);
  try {
    return await spec.handler(tab, { email, mail, log });
  } finally {
    await tab.close();
  }
}
