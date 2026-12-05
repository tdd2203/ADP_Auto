// The width rules of the dashboard (owner 2026-12-03, «lỗi UI vì thừa khoảng trống 2 bên trái phải»), measured in
// the page. Used by scripts/ui-width.browser.mjs (offline) and scripts/ui-table-measure.mjs (running dashboard).
//  1. Every tab spans the window: left margin = right margin = 24 px up to 1440, at most 32 px after the zoom steps.
//  2. The top bar (logo, tabs, Tạo profile) has the same two edges.
// All numbers are screen px. "Window" is the window without the scrollbar.
export const TABS = ['accounts', 'quality', 'bundles', 'history'];

/** Page expression: the edges of the top bar and of the content of the tab shown. */
export const FRAME = `(() => {
  const probe = document.createElement('div'); probe.style.cssText = 'position:fixed;left:0;right:0;top:0;height:1px;pointer-events:none';
  document.body.append(probe); const win = probe.getBoundingClientRect(); probe.remove();
  const box = (s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return r.width ? { l: r.left, r: r.right, w: r.width } : null; };
  const tab = [...document.querySelectorAll('.tab-panel')].find((e) => !e.hidden).id.slice(4);
  let parts = { accounts: ['#tab-accounts .list-tools', '#tab-accounts .list-wrap'], quality: ['#quality .qgrid', '#quality > .table-wrap'], bundles: ['#bundles-wrap'], history: ['#history-wrap'] }[tab];
  // an empty tab shows one box instead (no scores, no bundles, no runs): that box is the content
  const blank = { quality: '#quality > .blank', bundles: '#bundles-state > .blank', history: '#history-state > .blank' }[tab];
  if (blank && box(blank) && !parts.some(box)) parts = [blank];
  const first = document.querySelector('.nav-item'); const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  // the share of the table taken by its widest text column: Tài khoản, Nguồn, Việc
  const col = ([s, i]) => { const t = document.querySelector(s); if (!t || !t.offsetWidth) return null; return +(t.tHead.rows[0].cells[i].getBoundingClientRect().width / t.getBoundingClientRect().width).toFixed(3); };
  return { tab, z, inner: innerWidth, win: { l: win.left, r: win.right, w: win.width },
    bar: { l: box('.brand').l, r: box('#btn-create').r, tabsL: first.getBoundingClientRect().left + parseFloat(getComputedStyle(first).paddingLeft) * z },
    parts: parts.map((s) => ({ s, ...box(s) })), table: box(parts.at(-1)), empty: parts[0] === blank,
    firstCol: col({ accounts: ['.grid.accounts', 3], quality: ['.grid.qs', 0], bundles: ['.grid.bundles', 0], history: ['.grid.history', 1] }[tab]) };
})()`;

/** Page expression: text of the tab shown that is cut or runs out of its cell with no tooltip to read it, and a
 *  filter chip cut off in its bar. */
export const CLIPPED = `(() => {
  const tab = [...document.querySelectorAll('.tab-panel')].find((e) => !e.hidden); const out = new Set();
  const walk = document.createTreeWalker(tab, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n.parentElement; if (!n.textContent.trim() || !el.checkVisibility({ visibilityProperty: true }) || el.closest('.sr-only, option, select, .seg, details:not([open]) > :not(summary)')) continue;
    const range = document.createRange(); range.selectNodeContents(n); const r = range.getBoundingClientRect(); if (!r.width) continue;
    for (let a = el; a && a !== tab; a = a.parentElement) {
      if (a.title) break;
      if (!a.matches('td, th') && getComputedStyle(a).overflowX === 'visible') continue;
      const b = a.getBoundingClientRect(); if (r.right > b.right + 1 || r.left < b.left - 1) { out.add(n.textContent.trim().slice(0, 40)); break; }
    }
  }
  const seg = tab.querySelector('.list-tools .seg'); if (seg && seg.scrollWidth > seg.clientWidth + 1) out.add('chip lọc bị cắt');
  return [...out];
})()`;

/** The side margin asked for at a window width. */
export const marginAt = (z) => Math.min(24 * z, 32);

/** [] when the frame follows the rules, else one line per break. */
export function frameFaults(f) {
  const out = [];
  const m = marginAt(f.z);
  const near = (a, b, what) => { if (!(Math.abs(a - b) <= 2)) out.push(`${what}: ${Math.round(a * 10) / 10}, cần ${Math.round(b * 10) / 10}`); };
  if (f.inner <= 1440) near(m, 24, 'lề tới 1440');
  for (const p of f.parts) {
    if (p.l == null) { out.push(`${p.s}: không thấy`); continue; }
    near(p.l - f.win.l, m, `${p.s} lề trái`);
    near(f.win.r - p.r, m, `${p.s} lề phải`);
  }
  if (f.table) near(f.table.w + 2 * m, f.win.w, 'bảng + 2 lề so với cửa sổ');
  near(f.bar.l - f.win.l, m, 'thanh trên: logo');
  near(f.win.r - f.bar.r, m, 'thanh trên: Tạo profile');
  near(f.bar.tabsL - f.win.l, m, 'thanh trên: chữ tab đầu');
  if (f.firstCol > 0.405) out.push(`cột đầu ${Math.round(f.firstCol * 100)} % bảng, cần tối đa 40 %`);
  return out;
}

/** One report line of a frame. */
export const frameLine = (f) => `${f.inner} ${f.tab}: z ${f.z} · cửa sổ ${Math.round(f.win.w)} · nội dung ${Math.round(f.table?.l ?? 0)}-${Math.round(f.table?.r ?? 0)} (${Math.round(f.table?.w ?? 0)}) · lề ${Math.round((f.table?.l ?? 0) - f.win.l)}/${Math.round(f.win.r - (f.table?.r ?? 0))} · thanh trên ${Math.round(f.bar.l - f.win.l)}/${Math.round(f.win.r - f.bar.r)}${f.firstCol ? ` · cột đầu ${Math.round(f.firstCol * 100)} %` : ''}`;
