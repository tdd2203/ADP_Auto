// The width rules of the dashboard (owner 2026-12-03, «lỗi UI vì thừa khoảng trống 2 bên trái phải»), measured in
// the page. Used by scripts/ui-width.browser.mjs (offline) and scripts/ui-table-measure.mjs (running dashboard).
//  1. Every tab spans the window: left margin = right margin = 24 px up to 1440, at most 32 px after the zoom steps.
//  2. The top bar (logo, tabs, Tạo profile) has the same two edges.
// All numbers are screen px. "Window" is the window without the scrollbar.
export const TABS = ['accounts', 'quality', 'bundles', 'history'];

/** Page expression: the edges of the top bar and of the content of the tab shown. */
export const FRAME = `(() => {
  const probe = document.createElement('div'); probe.style.cssText = 'position:fixed;left:0;right:0;top:0;height:1px;pointer-events:none';
  document.body.append(probe); const full = probe.getBoundingClientRect(); probe.remove();
  const side = document.querySelector('.shell').getBoundingClientRect().left; // v23: the sidebar takes the left of the window: the content area starts after it
  const win = { left: full.left + side, right: full.right, width: full.width - side };
  const box = (s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return r.width ? { l: r.left, r: r.right, w: r.width } : null; };
  const tab = [...document.querySelectorAll('.tab-panel')].find((e) => !e.hidden).id.slice(4);
  let parts = { accounts: ['#tab-accounts .list-tools', '#tab-accounts .list-wrap'], quality: ['#quality .qgrid', '#quality > .table-wrap'], bundles: ['#bundles-wrap'], history: ['#history-wrap'] }[tab];
  // an empty tab shows one box instead (no scores, no bundles, no runs): that box is the content
  const blank = { quality: '#quality > .blank', bundles: '#bundles-state > .blank', history: '#history-state > .blank' }[tab];
  if (blank && box(blank) && !parts.some(box)) parts = [blank];
  const first = document.querySelector('#btn-side'); const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  // the share of the table taken by its widest text column: Tài khoản, Nguồn, Việc
  const col = ([s, i]) => { const t = document.querySelector(s); if (!t || !t.offsetWidth) return null; return +(t.tHead.rows[0].cells[i].getBoundingClientRect().width / t.getBoundingClientRect().width).toFixed(3); };
  return { tab, z, inner: innerWidth, win: { l: win.left, r: win.right, w: win.width },
    bar: { l: box('#btn-side').l, r: box('#btn-create').r, tabsL: first.getBoundingClientRect().left },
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
    if (el.closest('[title]')) continue; // v22: a native tooltip belongs to everything inside the element that has it (Nhóm: the span is cut, its button carries the title)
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
  near(f.bar.l - f.win.l, m, 'thanh công cụ: nút thanh bên');
  near(f.win.r - f.bar.r, m, 'thanh công cụ: Tạo profile');
  near(f.bar.tabsL - f.win.l, m, 'thanh công cụ: điều khiển đầu');
  if (f.firstCol > 0.405) out.push(`cột đầu ${Math.round(f.firstCol * 100)} % bảng, cần tối đa 40 %`);
  return out;
}

/** One report line of a frame. */
export const frameLine = (f) => `${f.inner} ${f.tab}: z ${f.z} · cửa sổ ${Math.round(f.win.w)} · nội dung ${Math.round(f.table?.l ?? 0)}-${Math.round(f.table?.r ?? 0)} (${Math.round(f.table?.w ?? 0)}) · lề ${Math.round((f.table?.l ?? 0) - f.win.l)}/${Math.round(f.win.r - (f.table?.r ?? 0))} · thanh trên ${Math.round(f.bar.l - f.win.l)}/${Math.round(f.win.r - f.bar.r)}${f.firstCol ? ` · cột đầu ${Math.round(f.firstCol * 100)} %` : ''}`;

/** v22 (page expression): the Profile table with realistic data: every essential cell (Số, Nhóm, Tên, IP, Mở lần cuối, Điểm, Thao tác) and
 *  every header cell, and what is cut in them (an element with scrollWidth > clientWidth, or text running past its cell). Ghi chú is the one
 *  column allowed to cut (two-line clamp, full text in the title). Returns { cols, table, heights, cut: [{ col, what, w }] }. */
export const CUT_MEASURE = `(() => {
  const t = document.querySelector('.grid.accounts'); const W = (e) => Math.round(e.getBoundingClientRect().width);
  const heads = [...t.tHead.rows[0].cells].filter((c) => c.getBoundingClientRect().width > 1);
  const cols = heads.map((c) => (c.textContent.trim().slice(0, 8) || 'tick') + ' ' + W(c));
  const rows = [...document.querySelectorAll('#rows tr[data-row]')].filter((r) => r.offsetHeight > 0);
  const ESSENTIAL = ['col-no', 'col-gr', 'col-account', 'col-px', 'col-lo', 'col-sc', 'col-actions', 'col-check'];
  const cut = [];
  const inspect = (td, label) => {
    const cls = ESSENTIAL.find((c) => td.classList.contains(c)); if (!cls || td.getBoundingClientRect().width < 2) return;
    const tdr = td.getBoundingClientRect();
    for (const e of [td, ...td.querySelectorAll('*')]) {
      if (!e.checkVisibility?.({ visibilityProperty: true }) || e.closest('.sr-only') || e.closest('.px-name') || e.matches('.px-one')) continue; // the proxy's own name / host: a title carries it
      if (e.scrollWidth > e.clientWidth + 0 && e.clientWidth > 0 && getComputedStyle(e).overflowX !== 'visible') cut.push({ col: cls, what: (e.textContent || e.className).trim().slice(0, 36), len: (e.textContent || '').trim().length, marked: Boolean(td.querySelector('.nmark')), w: e.clientWidth + '<' + e.scrollWidth, row: label });
    }
    const walk = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.textContent.trim() || !n.parentElement.checkVisibility?.({ visibilityProperty: true }) || n.parentElement.closest('.sr-only, .px-name')) continue;
      const g = document.createRange(); g.selectNodeContents(n); const r = g.getBoundingClientRect();
      if (r.width && r.right > tdr.right + 0.5) cut.push({ col: cls, what: n.textContent.trim().slice(0, 36), len: n.textContent.trim().length, marked: Boolean(td.querySelector('.nmark')), w: 'past cell +' + Math.round(r.right - tdr.right), row: label });
    }
  };
  rows.forEach((r, i) => [...r.cells].forEach((td) => inspect(td, i)));
  // the widest empty stretch of each column: the cell width minus the furthest right edge of anything in it (Thao tác: the room left of its buttons)
  const gaps = {};
  const tw = t.getBoundingClientRect().width;
  for (const cls of ESSENTIAL.concat('col-nt', 'col-lg', 'col-sv')) {
    if (cls === 'col-check') continue;
    let far = null; let near = null; let tr0 = null;
    for (const r of rows) {
      const td = r.querySelector('td.' + cls); if (!td) continue; const tr = td.getBoundingClientRect(); if (tr.width < 2) break;
      tr0 = tr;
      const boxes = [];
      const walk = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (!n.textContent.trim() || !n.parentElement.checkVisibility?.({ visibilityProperty: true }) || n.parentElement.closest('.sr-only')) continue;
        const g = document.createRange(); g.selectNodeContents(n); const b = g.getBoundingClientRect(); if (b.width) boxes.push(b);
      }
      for (const e of td.querySelectorAll('svg, input, button.btn, .score-b, .flag, .icon-btn, .prim-gap, .front-gap, .icon-gap')) {
        if (!e.checkVisibility?.({ visibilityProperty: true }) || e.closest('.sr-only')) continue;
        const b = e.getBoundingClientRect(); if (b.width) boxes.push(b);
      }
      for (const b of boxes) { far = Math.max(far ?? 0, Math.min(b.right, tr.right)); near = Math.min(near ?? 1e9, b.left); }
    }
    if (tr0) gaps[cls] = Math.round(cls === 'col-actions' ? (near ?? tr0.right) - tr0.left : tr0.right - (far ?? tr0.left));
  }
  const gapMax = Math.max(...Object.entries(gaps).filter(([k]) => k !== 'col-nt').map(([, v]) => v));
  for (const th of t.tHead.rows[0].cells) {
    if (th.getBoundingClientRect().width < 2) continue;
    for (const e of [th, ...th.querySelectorAll('*')]) if (e.clientWidth > 0 && e.scrollWidth > e.clientWidth && getComputedStyle(e).overflowX !== 'visible') cut.push({ col: 'th', what: e.textContent.trim().slice(0, 20), len: 0, w: e.clientWidth + '<' + e.scrollWidth, row: -1 });
  }
  const hs = [...new Set(rows.map((r) => Math.round(r.getBoundingClientRect().height)))];
  return { cols, table: W(t), heights: hs, cut, rows: rows.length, gaps, gapMax, gapPct: Math.round((gapMax / tw) * 1000) / 10 };
})()`;

/** v22 (page expression): every visible element of the page whose text is cut by an ellipsis or clipped (scrollWidth > clientWidth with overflow hidden / clip),
 *  with its text and whether a tooltip carries it. For looking at the other tables with realistic data. */
export const ELLIPSIS_ALL = `(() => {
  const out = [];
  const scope = document.querySelector('dialog[open]') ?? [...document.querySelectorAll('.tab-panel')].find((t) => !t.hidden) ?? document.body; // a dialog open: only the dialog
  for (const e of scope.querySelectorAll('*')) {
    if (!e.checkVisibility?.({ visibilityProperty: true }) || e.closest('.sr-only, [hidden], .skeleton')) continue;
    const cs = getComputedStyle(e); if (cs.overflowX === 'visible' || !e.clientWidth || e.scrollWidth <= e.clientWidth + 0) continue;
    if (!(e.textContent || '').trim() || e.matches('input, textarea, select, dialog, .dialog-body, .table-wrap, .menu, .list-wrap')) continue;
    const r = e.getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight) continue;
    out.push({ cls: String(e.className.baseVal ?? e.className).slice(0, 30), text: e.textContent.trim().slice(0, 40), w: e.clientWidth + '<' + e.scrollWidth, tip: Boolean(e.title || e.closest('[title]')) });
  }
  return out;
})()`;
