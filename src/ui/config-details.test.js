// Cấu hình, "Chi tiết" (owner 2026-12-03: «UI bị vỡ rồi», «nội dung hiển thị nhiều quá»): the box sits in the flow of
// its card (never absolute, never over another card), the cards stay in fixed columns (CSS columns rebalanced the page
// when one grew), usable values come first, the values that cannot be used are ONE line with a count and the reason
// once, and no file path, code or "cổng kiểm" reaches the page. The browser script runs here in a vm with stubs.
// The rendered measure (overlap, jump, lines, words at 1440 / 2560 / 800) is scripts/ui-config-measure.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { OS_ICON_SOURCE } from './os-icon-source.js';

const css = fs.readFileSync(new URL('./public/style.css', import.meta.url), 'utf8');
const rule = (sel) => {
  const re = new RegExp(`(^|\\n)\\s*${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'g');
  return [...css.matchAll(re)].map((m) => m[2]).join(';');
};

function loadViews() {
  const noop = () => {};
  const ctx = {
    console, structuredClone, CSS: { escape: (x) => x },
    document: { addEventListener: noop, querySelector: () => null },
    window: { addEventListener: noop },
    esc: (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]),
    icon: () => '', $: () => null, $$: () => [], S: {}, api: async () => ({}), skeleton: () => '', info: () => '', setHtml: noop,
  };
  vm.createContext(ctx);
  vm.runInContext(`${OS_ICON_SOURCE}\n${fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8')}\n;globalThis.__t = { cfgDetails, cfgItem, say, sourceName, hasMore, CFG };`, ctx);
  return ctx.__t;
}

const SRC = { file: 'src/browser/adspower/fingerprint-verify.js', quote: "check('hostGpu', Boolean(hostChip) && preset?.chip === hostChip)" };
const MACHINE = {
  key: 'hardware_preset', label: 'Cấu hình máy được rút', editable: true, multi: true, current: ['studio'], default: ['studio'],
  options: [
    { value: 'studio', label: 'Mac Studio · Apple M4 Max · 16 cores', rating: 'hop-ly', basis: 'do', reason: 'Đã đo trên máy này, cổng kiểm đạt', source: { file: 'docs/bang-cham-thong-so.md', quote: 'x', measured: '2026-12-03' } },
    ...Array.from({ length: 13 }, (_, i) => ({ value: `m${i}`, label: `Apple M${i} · 8 cores`, rating: 'bi-cong-loai', basis: 'luat', reason: 'Khác chip của máy này, cổng kiểm sẽ loại', source: SRC })),
  ],
};

test('Chi tiết is in the flow of its card: not absolute or fixed, no z-index; cards in fixed columns, not CSS columns', () => {
  const det = rule('.cfg-det');
  assert.ok(det, 'a .cfg-det rule exists');
  assert.doesNotMatch(det, /position\s*:\s*(absolute|fixed)/);
  assert.doesNotMatch(det, /z-index/);
  assert.doesNotMatch(rule('.cfg-grid'), /columns\s*:/, 'CSS columns move earlier cards when one grows');
  assert.match(rule('.cfg-grid'), /display\s*:\s*flex/);
});

test('Chi tiết: usable value first, the 13 rejected ones in ONE line with the reason once, no path / code / "cổng kiểm"', () => {
  const t = loadViews();
  const html = t.cfgDetails(MACHINE);
  const top = html.replace(/<details[\s\S]*?<\/details>/g, (d) => d.match(/<summary>[\s\S]*?<\/summary>/)[0]);
  assert.equal((top.match(/<li/g) ?? []).length, 1, 'one usable value');
  assert.equal((html.match(/Khác chip của máy này/g) ?? []).length, 1, 'the reason is said once');
  assert.match(top, /13 không dùng: Khác chip của máy này, kiểm tra sau khi tạo sẽ loại/);
  const lines = (top.match(/<li|<summary>/g) ?? []).length;
  assert.ok(lines <= 6, `at most 6 lines before another expand (got ${lines})`);
  assert.doesNotMatch(html, /src\/|\.js\b|\.md\b|check\(|hostGpu/i, 'no file path or code');
  assert.doesNotMatch(html, /cổng kiểm/i);
  assert.match(html, /bảng chấm thông số \(kiểm 2026-12-03\)/, 'the source in words, behind "Nguồn"');
});

test('a row: label, control, one mark; "Chi tiết" only where there is more to see; nothing says "cổng kiểm"', () => {
  const t = loadViews();
  const sw = { key: 'audio', label: 'Nhiễu âm thanh', editable: true, current: '1', default: '1', options: [
    { value: '1', label: 'Bật', rating: 'hop-ly', basis: 'do', reason: 'Đã đo trên máy này, cổng kiểm đạt' },
    { value: '0', label: 'Tắt', rating: 'chua-do', basis: null, reason: 'Chưa có số đo cho giá trị này' }] };
  const row = t.cfgItem(sw);
  assert.doesNotMatch(row, /Chi tiết/, 'a plain switch has nothing more to show');
  assert.doesNotMatch(row, /cổng kiểm/i);
  assert.doesNotMatch(row.replace(/title="[^"]*"|aria-label="[^"]*"/g, ''), /Đã đo trên máy này/, 'the reason is in the title, not on the row');
  assert.equal(t.hasMore(MACHINE), true);
  const machine = t.cfgItem(MACHINE);
  assert.match(machine, /Chi tiết/);
  assert.doesNotMatch(machine, /bị loại<\/button>|Apple M0/, 'rejected machines are not chips on the row');
  assert.equal(t.say('Cổng kiểm đòi đúng bộ chữ. Dữ liệu chỉ ghi sau khi qua cổng kiểm'), 'Kiểm tra sau khi tạo đòi đúng bộ chữ. Dữ liệu chỉ ghi sau khi qua kiểm tra sau khi tạo');
});

test('page wording: "đo" as a word becomes "kiểm"; words that only look like it stay', () => {
  const t = loadViews();
  assert.equal(t.say('Chưa có số đo cho giá trị này'), 'Giá trị này chưa kiểm');
  assert.equal(t.say('Mặc định hiện tại, chưa có số đo'), 'Mặc định hiện tại, chưa kiểm');
  assert.equal(t.say('Suy từ quy tắc kiểm, chưa đo thật: tắt bị loại'), 'Suy từ quy tắc kiểm, chưa thử thật: tắt bị loại');
  assert.equal(t.say('Đã đo: bật thì âm thanh khác nhau'), 'Đã kiểm: bật thì âm thanh khác nhau');
  assert.equal(t.say('độ phân giải, chấm đỏ, đoạn'), 'độ phân giải, chấm đỏ, đoạn');
});
