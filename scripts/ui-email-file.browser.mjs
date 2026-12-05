#!/usr/bin/env node
// src/ui/public/sheet.js in a real headless Chrome (src/ui/email-file.test.js runs it in a Node vm with stand-in
// globals). Not part of `npm test` (it starts Chrome). The page is served by a local fake server with the dashboard's
// CSP; the .xlsx is src/ui/fixtures/emails.xlsx, written by openpyxl (python3 src/ui/fixtures/make-emails-xlsx.py):
// invented example.com data, a fake password column, and a second sheet that must not be read.
//   node scripts/ui-email-file.browser.mjs        exit 0 pass, 1 fail, 2 no Chrome (CHROME_BIN overrides the path)
// Hard limit 60 s; Chrome is always closed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui');
const FIXTURE = path.join(UI, 'fixtures', 'emails.xlsx');
const FAKE_PASSWORD = 'FAKE-Pw-7731qz';
const CHROME = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!CHROME) {
  console.log('SKIP: no Chrome on this machine');
  process.exit(2);
}

let chrome = null;
let server = null;
let ws = null;
let dir = null;
function cleanup() {
  try { ws?.close(); } catch {}
  try { chrome?.kill('SIGKILL'); } catch {}
  try { server?.close(); } catch {}
  try { if (dir) fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
const limit = setTimeout(() => {
  console.error('FAIL: over 60 s');
  cleanup();
  process.exit(1);
}, 60_000);

let code = 0;
try {
  const seen = [];
  server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const files = { '/': ['<!doctype html><meta charset="utf-8"><script src="/sheet.js"></script>', 'text/html'], '/sheet.js': [fs.readFileSync(path.join(UI, 'public', 'sheet.js'), 'utf8'), 'text/javascript'] };
    const f = files[req.url];
    res.writeHead(f ? 200 : 404, { 'Content-Type': `${f?.[1] ?? 'text/plain'}; charset=utf-8`, 'Content-Security-Policy': CSP });
    res.end(f?.[0] ?? '');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = 9300 + Math.floor(Math.random() * 600);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-cdp-'));
  chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 75 && !ws; i++) {
    try {
      const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page');
      if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
    } catch {}
    if (!ws) await sleep(200);
  }
  assert.ok(ws, 'Chrome debugging port answered');
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('websocket error')); });
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) { pending.get(d.id)?.(d); pending.delete(d.id); }
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails?.exception?.description ?? 'exception');
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'eval error');
    return r.result?.result?.value;
  };
  await send('Runtime.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  for (let i = 0; i < 100 && !(await ev('!!window.EmailFile').catch(() => false)); i++) await sleep(50);

  const r = await ev(`EmailFile.readEmailFile('emails.xlsx', new Uint8Array(${JSON.stringify([...fs.readFileSync(FIXTURE)])}).buffer)`);
  assert.deepEqual(r.emails, ['alice@example.com', 'bob@example.com', 'carol@example.com'], 'trimmed, lower-cased; zed@ of the second sheet is not read');
  assert.deepEqual([r.taken, r.duplicates, r.notEmail, r.column], [3, 1, 1, true]);
  assert.ok(!JSON.stringify(r).includes(FAKE_PASSWORD), 'the password column is in no part of the result');
  assert.ok(!JSON.stringify(r).includes('203.0.113.9'), 'the proxy column is ignored');
  assert.ok(await ev('typeof DecompressionStream === "function"'), 'the real browser stream, not a stand-in');
  assert.deepEqual(seen.filter((s) => s !== 'GET /favicon.ico'), ['GET /', 'GET /sheet.js'], 'the page sends nothing of the file anywhere');
  assert.deepEqual(errors, [], 'no page errors');
  console.log(`PASS: ${r.emails.length} emails, ${r.duplicates} repeat, ${r.notEmail} not an email; first sheet only; no password in the result`);
} catch (err) {
  console.error(`FAIL: ${err.message}`);
  code = 1;
} finally {
  clearTimeout(limit);
  cleanup();
}
process.exit(code);
