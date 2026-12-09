// The page is three files edited together: index.html, app.js, views.js. A script that looks up an element the
// markup no longer has throws on every render (seen 2026-12-03: setDrawer -> #sidebar after the side bar went).
// These tests read the served files and check that every element the scripts fetch by a fixed id exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PUB = join(dirname(fileURLToPath(import.meta.url)), 'public');
const read = (f) => readFileSync(join(PUB, f), 'utf8');

/** Ids the scripts fetch with $('#id') / $(`#id …`) / getElementById, that neither the page nor a script's markup string defines. */
export function missingIds(html, scripts) {
  const js = scripts.join('\n');
  const defined = new Set([...html.matchAll(/\bid="([^"$]+)"/g), ...js.matchAll(/\bid="([^"$]+)"/g)].map((m) => m[1]));
  const wanted = new Set();
  for (const m of js.matchAll(/\$\(\s*['`]#([A-Za-z][\w-]*)(?![\w$-])/g)) wanted.add(m[1]);
  for (const m of js.matchAll(/getElementById\(\s*['`]([A-Za-z][\w-]*)/g)) wanted.add(m[1]);
  // $(`#tab-${name}`), $(`#${name}-state`): the names come from TABS and the two table states.
  for (const t of (js.match(/const TABS = \[([^\]]*)\]/)?.[1] ?? '').matchAll(/'([\w-]+)'/g)) wanted.add(`tab-${t[1]}`);
  for (const n of ['bundles', 'history']) for (const s of ['state', 'wrap']) if (js.includes(`#\${name}-${s}`)) wanted.add(`${n}-${s}`);
  return [...wanted].filter((id) => !defined.has(id)).sort();
}

test('every element the dashboard scripts fetch by id exists in the page or in their own markup', () => {
  assert.deepEqual(missingIds(read('index.html'), [read('app.js'), read('views.js')]), []);
});

test('the check goes red when the markup loses an element a script needs', () => {
  const html = read('index.html').replace('id="tray-prog"', 'id="tray-progress-gone"');
  assert.deepEqual(missingIds(html, [read('app.js'), read('views.js')]), ['tray-prog']);
});

test('no style attribute in the markup or in script markup strings (strict CSP)', () => {
  for (const f of ['index.html', 'app.js', 'views.js']) assert.doesNotMatch(read(f), /<[^>]*\sstyle="/, f);
});

test('the scripts parse', async () => {
  const { Script } = await import('node:vm');
  for (const f of ['app.js', 'views.js']) assert.doesNotThrow(() => new Script(read(f), { filename: f }), f);
});

test('top bar: no Công cụ menu; its entries live in Cài đặt (owner 2026-12-03)', () => {
  const html = read('index.html');
  const app = read('app.js');
  const views = read('views.js');
  // v23: the toolbar holds the sidebar toggle, refresh and Tạo profile; the gear (Cài đặt) is at the foot of the sidebar
  const bar = html.slice(html.indexOf('<div class="bar">'), html.indexOf('</header>'));
  assert.deepEqual([...bar.matchAll(/<button id="([\w-]+)"/g)].map((m) => m[1]), ['btn-side', 'btn-refresh', 'btn-create']);
  assert.match(html.slice(html.indexOf('<aside'), html.indexOf('</aside>')), /<button id="btn-settings"/);
  assert.doesNotMatch(html + app, /btn-tools|openToolsMenu|data-menu="tools"/);
  // Thêm email vào kho (no profile made) and the full Chrome table stay reachable from Cài đặt.
  assert.match(views, /id="q2-sys-add"/);
  // Both come back to their section when closed (one layer, Esc steps back once).
  assert.match(views, /'q2-sys-add'\) leaveSettings\(\(\) => fromSettings\(addEmailsDialog, 'system'\)\)/);
  assert.match(views, /'q2-ker-more'\) leaveSettings\(\(\) => fromSettings\(kernelsDialog, 'config'\)\)/);
  // A phone hides #btn-refresh: Hệ thống keeps a refresh, handled by the page's data-refresh branch.
  assert.match(views, /class="sys-row phone-only">[\s\S]*?<button[^>]*data-refresh/);
  assert.match(app, /'refresh' in d/);
  // "Nhập khóa" (email API key) opens the section that has the key.
  assert.match(app, /case 'settings': return settingsDialog\('system'\)/);
});
