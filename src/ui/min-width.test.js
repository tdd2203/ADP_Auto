// Owner 2026-12-07: «cần responsive chứ không phải thu to nhỏ»; only shrinking is limited (1280px).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const src = read('./public/views.js');
const app = read('./public/app.js');
const css = read('./public/style.css');
const flooredQuery = new Function(`${/function flooredQuery[\s\S]*?\n}\n/.exec(src)[0]}; return flooredQuery;`)();

test('no breakpoint sees a window narrower than the minimum; wider ones follow the window', () => {
  assert.equal(flooredQuery('(max-width: 860px)', 1280), '(max-width: 0px)');
  assert.equal(flooredQuery('(min-width: 861px)', 1280), '(min-width: 0px)');
  assert.equal(flooredQuery('(max-width: 1500px)', 1280), '(max-width: 1500px)');
  assert.equal(flooredQuery('(min-width: 1800px)', 1280), '(min-width: 1800px)');
  assert.equal(flooredQuery('(min-width: 1024px) and (max-width: 1300px)', 1280), '(min-width: 0px) and (max-width: 1300px)');
  assert.equal(flooredQuery('(prefers-color-scheme: dark)', 1280), '(prefers-color-scheme: dark)');
  assert.match(src, /const MIN_W = 1280;/);
});

test('the page has a narrowest width and no fixed or centred frame', () => {
  assert.match(css, /html body \{ min-width: var\(--min-w, 1280px\); overflow-x: visible; \}/);
  assert.doesNotMatch(css, /--layout-w/);
  assert.doesNotMatch(app + src, /LAYOUT_W/);
  assert.match(app, /const sideCanOpen = \(\) => window\.innerWidth - 208 - 65 >= SIDE_FRAME_NEED;/);
  assert.match(css, /dialog\.dialog:has\(\.score-t\) > \* \{ min-width: 1200px; \}/);
  // Owner 2026-12-07: boxes follow the window; none keeps one pixel size at 1280 and 2400.
  assert.match(css, /dialog\.dialog\.q2-create\[data-src="quick"\] \{ width: clamp\(640px, 44vw, 960px\); height: fit-content;/);
});
