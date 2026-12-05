// The Profile list, one fact a column as in AdsPower's own (owner 2026-12-04, «các cột thể hiện đẹp như này cơ mà»),
// and nothing written for a profile that has no name («k có tên thì k điền k cần thể hiện k tên»).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
const html = read('./public/index.html');
const app = read('./public/app.js');
const table = html.slice(html.indexOf('<table class="grid accounts">'), html.indexOf('<tbody id="rows">'));

test('the head names each column in at most 3 words, in the order asked', () => {
  const heads = [...table.matchAll(/<th class="col-[^"]*"[^>]*>(?:<button[^>]*>)?([^<]+)/g)].map((m) => m[1].trim()).filter(Boolean);
  assert.deepEqual(heads, ['Số', 'Nhóm', 'Tên', 'Proxy', 'Mở lần cuối', 'Ghi chú', 'Điểm', 'Đăng nhập', 'Đã lưu', 'Thao tác']);
  for (const h of heads) assert.ok(h.split(/\s+/).length <= 3, h);
  assert.deepEqual([...table.matchAll(/data-sort="(\w+)"/g)].map((m) => m[1]), ['no', 'account', 'proxy', 'opened', 'score', 'login', 'saved']);
  assert.doesNotMatch(table, /Platform|Tags|Ngày tạo/);
});

test('the cells follow the head, one fact each; no second line repeats number, group or proxy under the name', () => {
  const row = app.slice(app.indexOf('function rowHtml(r) {'), app.indexOf('function selectedRows('));
  assert.deepEqual([...row.matchAll(/<td class="(col-[\w-]+)/g)].map((m) => m[1]), [...table.matchAll(/<th class="(col-[\w-]+)/g)].map((m) => m[1]));
  const cell = app.slice(app.indexOf('function accountCell(r) {'), app.indexOf("/** What the row's open / close button cannot tell"));
  assert.doesNotMatch(cell, /sub d|groupName|proxyCell/);
});

test('"(không tên)" is nowhere a person reads', () => {
  for (const f of ['./public/app.js', './public/views.js', './public/index.html', './actions.js', './vault.js', './monitor.js', './proxy-book-ui.js']) {
    assert.doesNotMatch(read(f), /\(không tên\)|· không tên|'không tên'|Profile không tên/, f);
  }
});

test('an unnamed row is still said to a screen reader by its number', () => {
  assert.match(app, /const rowSpoken = \(r\) => rowTitle\(r\) \|\| \(rowProfile\(r\)\?\.no \? `profile \$\{rowProfile\(r\)\.no\}` : 'dòng này'\);/);
  assert.match(app, /aria-label="Chọn \$\{esc\(rowSpoken\(r\)\)\}"/);
});

test('the stylesheet has no stray or missing brace', () => {
  let depth = 0;
  for (const c of read('./public/style.css').replace(/\/\*[\s\S]*?\*\//g, '')) {
    if (c === '{') depth++;
    if (c === '}') assert.ok(--depth >= 0, 'a closing brace with nothing open');
  }
  assert.equal(depth, 0);
});
