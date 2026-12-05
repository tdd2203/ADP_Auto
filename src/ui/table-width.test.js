// The profile table is always as wide as the page frame (owner 2026-12-03, «trang profile tại sao lại bị co UI lại
// rồi ?»): showing 4 or 7 columns never changes its width, the spare room is shared (Tài khoản at most 40 %), and no
// CSS rule narrows a page: the pages and the top bar span the window. The rendered check at 1024-3840 is
// scripts/ui-width.browser.mjs (offline); scripts/ui-table-measure.mjs checks a running dashboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function shareColumns() {
  const noop = () => {};
  const ctx = { document: { addEventListener: noop }, window: { addEventListener: noop }, console };
  vm.createContext(ctx);
  vm.runInContext(`${fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8')}\n;globalThis.__f = shareColumns;`, ctx);
  return ctx.__f;
}
// check 44 · no 76 · gr 150 · name 260 · px 172 · lo 124 · nt 230 · sc 84 · actions 164 (style.css starting widths)
const col = (w, grow) => ({ w, grow });
const full = [col(44), col(76), col(150, true), col(260, true), col(172), col(124), col(230, true), col(84), col(0), col(0), col(164)];

test('the widths add up to the table width; no column is over 30 % at 2000 px; the fixed ones keep theirs', () => {
  const share = shareColumns();
  for (const W of [1377, 1716, 1930, 2150]) {
    const widths = share(W, full);
    assert.equal(widths.reduce((a, b) => a + b, 0), W, `W ${W}`);
    assert.deepEqual([widths[0], widths[1], widths[4], widths[5], widths[7], widths[8], widths[10]], [44, 76, 172, 124, 84, 0, 164]);
    assert.ok(Math.max(...widths) <= 0.3 * W, `W ${W}: ${widths}`);
  }
});

test('a narrow window that hides columns still fills the table exactly', () => {
  const share = shareColumns();
  const narrow = [col(44), col(60), col(0), col(260, true), col(172), col(0), col(0), col(64), col(0), col(0), col(164)];
  const widths = share(830, narrow);
  assert.equal(widths.reduce((a, b) => a + b, 0), 830);
  assert.ok(widths[3] >= 250 && widths[4] === 172, `${widths}`);
});

test('no CSS or script narrows the Profile page by the number of columns', () => {
  const css = fs.readFileSync(new URL('./public/style.css', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /#tab-accounts\.[\w-]+\s*\{[^}]*(max-)?width/);
  assert.doesNotMatch(app, /tab-accounts['"]?\)?\.style\.maxWidth/);
  assert.match(css, /\.grid \{ width: 100%;/);
});

test('the pages and the top bar have no widest width and no centring: only the small side margin', () => {
  const css = fs.readFileSync(new URL('./public/style.css', import.meta.url), 'utf8');
  const frame = [...css.matchAll(/^[ \t]*(?:\.top|\.bar|\.tabs|\.page|\.tab-panel|#main)(?:[ ,][^{\n]*)?\{([^}]*)\}/gm)].map((m) => m[1]).join(';');
  assert.match(frame, /padding-left: var\(--page-x\); padding-right: var\(--page-x\)/);
  assert.doesNotMatch(frame, /max-width|margin(-left|-right|-inline)?: [^;]*auto/);
  assert.doesNotMatch(css, /--page-max/);
  // round 2: the page is not zoomed (no --z steps, no `html { zoom }`): the side margin is 24 px at every width
  assert.match(css, /--page-x: 24px;/);
  assert.doesNotMatch(css, /^html \{ zoom:|--z: 1\.(125|25|5|75)/m);
});
