// The job popup and its bubble: when it folds, when the bubble may go, how much room the page keeps, what stands above it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = { TextDecoder, TextEncoder };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('./public/sheet.js', import.meta.url), 'utf8'), ctx);
const { TrayRules: R } = ctx;
const css = fs.readFileSync(new URL('./public/style.css', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');

test('the bubble goes only for a job that ended well and needs nobody', () => {
  assert.equal(R.mayVanish({ status: 'done', needsOwner: false, foldedAt: 10, openedAt: 0 }), true);
  for (const status of ['running', 'queued', 'failed', 'interrupted']) assert.equal(R.mayVanish({ status, needsOwner: false, foldedAt: 10 }), false, status);
  assert.equal(R.mayVanish({ status: 'done', needsOwner: true, foldedAt: 10 }), false, 'a done job with a row that needs the owner stays');
});

test('opening the popup again cancels the fold and the vanishing', () => {
  assert.equal(R.mayFold({ armedAt: 100, openedAt: 50 }), true);
  assert.equal(R.mayFold({ armedAt: 100, openedAt: 150 }), false, 'opened after the timer was armed');
  assert.equal(R.mayFold({ armedAt: 100, openedAt: 0, captcha: 1 }), false);
  assert.equal(R.mayFold({ armedAt: 100, openedAt: 0, viewed: false }), false);
  assert.equal(R.mayVanish({ status: 'done', needsOwner: false, foldedAt: 100, openedAt: 120 }), false);
  assert.match(app, /function openedByOwner\(\) \{[^}]*clearTimeout\(S\.trayTimer\);[^}]*clearTimeout\(S\.trayGoneTimer\)/);
  assert.match(app, /if \(open && !auto\) openedByOwner\(\)/);
});

test('the page keeps room under the highest thing docked over it', () => {
  assert.equal(R.reserve({ innerHeight: 900, tops: [] }), 0);
  assert.equal(R.reserve({ innerHeight: 900, tops: [824] }), 76 + 24, 'a bubble (52 px at 24 px)');
  assert.equal(R.reserve({ innerHeight: 900, tops: [824, 400, 700] }), 500 + 24, 'the popup is the highest');
  assert.match(app, /const DOCKED = \(\) => \[\$\('#bulk'\), \$\('#tray'\), \$\('#tray-bubble'\)\]/);
  assert.match(css, /\.page \{ padding-bottom: max\(96px, calc\(var\(--dock-h, 0px\) \+ 24px\)\); \}/);
});

test('the popup and the bubble stand above the tick bar by its own height, and below every menu and listbox', () => {
  const bar = css.match(/\.bulk \{[^}]*bottom: var\(--s-5\)/); // 20 px from the bottom
  assert.ok(bar);
  assert.match(css, /body:has\(#bulk:not\(\[hidden\]\)\) \.job \{ bottom: 84px; \}/);
  assert.match(css, /body:has\(#bulk:not\(\[hidden\]\)\) \.job-bubble \{ bottom: 84px; \}/);
  const z = (re) => Number(css.match(re)[1]);
  const tray = z(/\.job-bubble \{ position: fixed; right: 24px; bottom: 24px; z-index: (\d+)/);
  assert.equal(tray, z(/\.job \{ position: fixed; left: var\(--page-x\)[^}]*z-index: (\d+)/));
  for (const re of [/\.menu \{ position: fixed; z-index: (\d+)/, /\.gp-pop \{ position: fixed; z-index: (\d+)/, /details\.more\.pop > \.more-body \{[^}]*z-index: (\d+)/, /details\.more\.notes > \.more-body \{[^}]*z-index: (\d+)/, /\.scrim \{ position: fixed; inset: 0; z-index: (\d+)/]) {
    assert.ok(z(re) > tray, String(re));
  }
});

test('the bubble fades out; the ring track is a real grey; Esc folds the popup when nothing else owns it', () => {
  assert.match(css, /\.job-bubble\.leaving \{ opacity: 0;/);
  assert.match(app, /bubble\.classList\.add\('leaving'\)/);
  assert.match(css, /\.job-bubble \.ring-bg \{ stroke: color-mix\(in srgb, var\(--text\) 52%, var\(--bg\)\); \}/);
  assert.match(app, /e\.key === 'Escape' && !e\.defaultPrevented && !\$\('#dlg'\)\.open && !\$\('#tray'\)\.hidden/);
});

test('"Hiện cửa sổ": not on a profile known to be hidden; presses are locked for a moment; no spinner', () => {
  assert.match(app, /S\.config\?\.showWindow && !S\.hiddenOpen\.has\(r\.p\.id\)/);
  assert.match(app, /if \(\(S\.showLockedUntil\.get\(id\) \?\? 0\) > now\) return;/);
  const lock = Number(app.match(/const SHOW_LOCK_MS = (\d+)/)[1]);
  assert.ok(lock >= 1000 && lock <= 2000);
  const fn = app.slice(app.indexOf('function showWindow('), app.indexOf('const SHOW_LOCK_MS'));
  assert.doesNotMatch(fn, /aria-busy|spin/);
});

test('five OS logos on a 16 px grid, each filling its box', () => {
  assert.match(app, /<svg class="os-ico" viewBox="0 0 16 16"/);
  const block = app.slice(app.indexOf('const OS_ICONS = {'), app.indexOf("const osIcon = (os, cls = '')"));
  for (const os of ['macOS', 'Windows', 'Linux', 'Android', 'iOS']) assert.match(block, new RegExp(`\\b${os}:`));
  assert.match(css, /\.os-slot \{[^}]*width: 16px; height: 16px;/);
});
