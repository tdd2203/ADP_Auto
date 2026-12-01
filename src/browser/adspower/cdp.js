// Minimal Chrome DevTools Protocol client on Node 24's built-in WebSocket.
// Enough to run JavaScript in a profile's browser without Puppeteer/Playwright.
// For real automation (clicks, forms) use Puppeteer `connect({ browserWSEndpoint: ws })`
// or Playwright `chromium.connectOverCDP(ws)` with the ws from AdsPower.openProfile().

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @param {string} wsUrl browser websocket from openProfile().ws */
export async function connectCdp(wsUrl, { timeoutMs = 30_000 } = {}) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error(`CDP websocket failed: ${wsUrl}`)), { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
    const p = msg.id !== undefined && pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
    else p.resolve(msg.result);
  });
  ws.addEventListener('close', () => {
    for (const p of pending.values()) p.reject(new Error('CDP websocket closed'));
    pending.clear();
  });

  function send(method, params = {}, sessionId) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method}: timed out`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer, method });
      ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }

  return { send, close: () => ws.close() };
}

/**
 * Open a new tab at `url`, wait for it to finish loading, evaluate `expression`, close the tab.
 * @returns the expression's value (must be JSON-serialisable)
 */
export async function evaluateInNewTab(wsUrl, expression, { url = 'about:blank', timeoutMs = 45_000 } = {}) {
  const cdp = await connectCdp(wsUrl, { timeoutMs });
  let targetId;
  try {
    ({ targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' }));
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const evalIn = (expr) =>
      cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);

    if (url !== 'about:blank') {
      // Page.navigate returns once the new document is committed; then wait for it to finish loading.
      const nav = await cdp.send('Page.navigate', { url }, sessionId);
      if (nav.errorText) throw new Error(`navigate ${url}: ${nav.errorText}`);
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const r = await evalIn('document.readyState').catch(() => null);
        if (r?.result?.value === 'complete') break;
        await sleep(250);
      }
    }

    const res = await evalIn(expression);
    if (res.exceptionDetails) {
      throw new Error(`Page exception: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
    }
    return res.result.value;
  } finally {
    if (targetId) await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    cdp.close();
  }
}
