import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8');

test('score table: a passed row without a browser value is neutral, 0 points shown as a dash, and counted in a note', () => {
  assert.match(src, /const bare = \(g\) => g\.state === 'pass' && !valueOf\(g\)/);
  assert.match(src, /'chưa có giá trị', 'neutral'/);
  assert.match(src, /\$\{bareCount\} dòng chưa có giá trị \(\$\{bareWeight\} điểm\) không tính vào tổng/);
  assert.match(src, /\$\{bareCount\} chưa có giá trị/);
  assert.match(src, /class="sc-src"/);
  assert.match(src, /count\('pass'\) - bareCount\} đạt/);
  assert.match(src, /g\.state === 'pass' \? '—'/);
});

test('score header: no measured row -> «chưa có giá trị», never 100/100; dialog has no width cap', () => {
  assert.match(src, /shownScore === null \? 'chưa có giá trị'/);
  assert.match(src, /: shownMax \? Math\.round/);
  const css = fs.readFileSync(new URL('./public/style.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.dialog:has\(\.score-t\)[^}]*2100px/);
});
