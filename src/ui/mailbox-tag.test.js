// "Hộp thư" › the tag box (owner 2026-12-07): picking a tag FILTERS the list («phải chọn thì mới đưa vào danh sách»), each tag
// is offered with its count, and the list is wide enough that a long tag keeps that count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const views = readFileSync(new URL('./public/views.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('./public/style.css', import.meta.url), 'utf8');
const box = views.slice(views.indexOf("'q2-mb-tag': {"), views.indexOf('function openPickList'));

test('the tag box offers "Tất cả tag" and every tag with its count of free mailboxes', () => {
  assert.match(box, /\['', 'Tất cả tag'\]/);
  assert.match(box, /freeTags\(\)\.map\(\(t\) => \[t, `\$\{t\} \(\$\{Q\.boxes\.filter\(\(m\) => !m\.inVault && m\.tag === t\)\.length\}\)`\]\)/);
});

test('picking a tag only filters: nothing is ticked until the owner ticks it or presses "Chọn tất cả"', () => {
  assert.match(box, /Q\.mbTag = v;\s*drawMailboxes\(\);/);
  assert.doesNotMatch(box, /Q\.mb\.add/);
});

test('the tag list is at least 300 px wide', () => {
  assert.match(css, /\.gp-pop\.cr-tags \{ min-width: 300px; \}/);
});
