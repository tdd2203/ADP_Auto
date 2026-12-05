'use strict';
// The create dialog, the live progress of a create, scores and the quality screen, and the preview of a
// new profile's settings. Loaded before app.js; everything here runs only once app.js is up.

// ---- profile table widths (used by fitColumns in app.js) -------------------------------------------------------

/**
 * Widths of the profile table's columns. The table is the width of the page frame whatever columns show (owner
 * 2026-12-03). cols: every column but Tài khoản, in order: { w: its CSS width (0 when hidden), grow: a data column }.
 * The room left over goes to Tài khoản (from accNeed, what its longest line needs, at least 20 % of the table) and to
 * the data columns, in proportion to their widths, Tài khoản at most 40 %. Returns whole pixels; they add up to W.
 */
function shareColumns(W, cols) {
  const fixed = cols.reduce((n, c) => n + (c.grow ? 0 : c.w), 0);
  const total = cols.reduce((n, c) => n + (c.grow ? c.w : 0), 0);
  const free = Math.max(0, W - fixed);
  const widths = cols.map((c) => (c.grow && total ? Math.floor((c.w * free) / total) : c.w));
  const spare = W - widths.reduce((n, w) => n + w, 0);
  const first = cols.findIndex((c) => c.grow);
  if (first >= 0 && spare > 0) widths[first] += spare; // the rounding
  return widths;
}

// ---- score ---------------------------------------------------------------------

const GROUP_STATE = { pass: ['đạt', 'good'], fail: ['trượt', 'bad'], unmeasured: ['chưa kiểm', 'neutral'] };
const PART = { required: 'Bắt buộc', advanced: 'Nâng cao' };
const SOURCE = { new: 'tạo mới', rebuilt: 'dựng lại' };

/** required group lost -> bad; only advanced points lost -> warn; everything measured passed -> good. */
const scoreTone = (s) => (s.required.got < s.required.max ? 'bad' : s.advanced.got < s.advanced.max ? 'warn' : 'good');
const unmeasuredCount = (s) => s.groups.filter((g) => g.state === 'unmeasured').length;

/** Tone of a plain number out of 100 (the average has no required / advanced split). */
const numberTone = (v) => (v == null ? '' : v >= 90 ? 'good' : v >= 70 ? 'warn' : 'bad');
/** Colour of a score number: plain unless a required group was lost (red) or it is under 70 (amber). */
const scoreInk = (s) => (s.required.got < s.required.max ? 'bad' : s.score < 70 ? 'warn' : '');

/** Score band for the eye: >= 90 good, 75-89 plain, < 75 warning (owner 2026-12-03). */
const scoreBand = (v) => (v >= 90 ? 'good' : v >= 75 ? 'mid' : 'low');
/** A score: the number and a short bar in its band colour; the button opens the score. */
function scoreBadge(s, attr, label) {
  const v = Math.max(0, Math.min(100, Number(s.score) || 0));
  return `<button type="button" class="score-b ${scoreBand(v)}" ${attr} title="${esc(label)}" aria-label="${esc(label)}"><span class="num">${esc(s.score)}</span><span class="sbar" aria-hidden="true"><span data-w="${v}"></span></span></button>`;
}

function scoreCell(r) {
  const s = r.score;
  if (!s) return nilText('Chưa chấm điểm');
  const missing = unmeasuredCount(s);
  return scoreBadge(s, `data-row-act="score" data-key="${esc(r.key)}"`, `Điểm ${s.score}/100 · bắt buộc ${s.required.got}/${s.required.max}${missing ? ` · ${missing} chưa kiểm` : ''}. Bấm để xem`);
}

function scoreBody(s) {
  const max = s.required.max + s.advanced.max;
  const points = (w) => Math.round((1000 * w) / max) / 10;
  const order = { fail: 0, unmeasured: 1, pass: 2 };
  const groups = [...s.groups].sort((a, b) => order[a.state] - order[b.state] || b.weight - a.weight);
  const count = (state) => s.groups.filter((g) => g.state === state).length;
  return `
    <div class="score-head">
      <div class="big-num ${scoreInk(s)}"><strong class="num">${esc(s.score)}</strong><small>/100</small></div>
      <div class="small" title="${esc(SOURCE[s.source] ?? s.source)}, chấm ${esc(fullTime(s.at))}. Điểm tính trên phần đã kiểm; mục chưa kiểm không được coi là đạt.">
        <div>Bắt buộc <strong>${esc(s.required.got)}/${esc(s.required.max)}</strong> · nâng cao <strong>${esc(s.advanced.got)}/${esc(s.advanced.max)}</strong></div>
        <div>${count('pass')} đạt · ${count('fail')} trượt · ${count('unmeasured')} chưa kiểm</div>
        ${info('score-how', `${esc(SOURCE[s.source] ?? s.source)}, chấm ${esc(fullTime(s.at))}. Điểm tính trên phần đã kiểm; mục chưa kiểm không được coi là đạt.`)}
      </div>
    </div>
    <div class="table-wrap flat"><table class="mini score-t"><thead><tr><th>Nhóm</th><th>Phần</th><th>Kết quả</th><th class="right">Trọng số</th><th class="right">Mất điểm</th></tr></thead><tbody>
    ${groups
      .map((g) => {
        const [text, tone] = GROUP_STATE[g.state] ?? [g.state, 'neutral'];
        const details = g.state === 'pass' ? [] : g.details.filter((d) => d !== 'chưa đo');
        return `<tr><td>${details.length ? more(`g:${g.key}`, esc(g.label), details.map((d) => esc(say(d))).join('<br>')) : esc(g.label)}</td><td><span class="tag">${esc(PART[g.part] ?? g.part)}</span></td><td><span class="pill ${tone}">${esc(text)}</span></td><td class="right num">${esc(g.weight)}</td><td class="right num">${g.state === 'fail' ? `−${esc(points(g.weight))}` : ''}</td></tr>`;
      })
      .join('')}
    </tbody></table></div>`;
}

function showScore(title, s) {
  openDialog({ title, confirm: 'Đóng', viewOnly: true, wide: true, body: scoreBody(s) });
}

function scoreDialog(r) {
  if (r.score) showScore(`Điểm cấu hình · ${r.email || r.p?.name || r.x?.profile?.name || ''}`, r.score);
}

// ---- quality screen ------------------------------------------------------------

async function loadQuality() {
  const box = $('#quality');
  if (!S.quality) box.innerHTML = `<div class="card">${skeleton('Đang đọc điểm', 4)}</div>`;
  try {
    S.quality = (await api('/api/quality')).quality;
  } catch (err) {
    box.innerHTML = `<div class="blank"><strong>Không đọc được điểm</strong>${esc(err.message)}</div>`;
    return;
  }
  renderQuality();
}

/** Score over time as an SVG: one dot per gate run, oldest left. Presentation attributes only (strict CSP).
 *  Drawn at the width it is shown at (1 unit = 1 px): labels keep their size on a phone and on a wide screen. */
function scoreChart(history, width = 640) {
  const list = history.slice(-60);
  const W = Math.max(260, Math.round(width));
  const H = 180;
  const left = 34;
  const low = Math.max(0, Math.floor((Math.min(...list.map((h) => h.score)) - 5) / 10) * 10);
  const x = (i) => (list.length === 1 ? (W + left) / 2 : left + 8 + (i * (W - left - 16)) / (list.length - 1));
  const y = (v) => 10 + ((100 - v) / (100 - low || 1)) * (H - 24);
  const grid = [100, (100 + low) / 2, low]
    .map((v) => `<line class="chart-grid" x1="${left}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text class="chart-label" x="${left - 6}" y="${y(v) + 4}" text-anchor="end">${Math.round(v)}</text>`)
    .join('');
  const pts = list.map((h, i) => `${x(i)},${y(h.score)}`);
  const line = list.length > 1 ? `<polygon class="chart-area" points="${x(0)},${y(low)} ${pts.join(' ')} ${x(list.length - 1)},${y(low)}"/><polyline class="chart-line" fill="none" points="${pts.join(' ')}"/>` : '';
  const dots = list
    .map((h, i) => `<circle class="chart-dot ${h.verdict === 'pass' ? 'good' : 'bad'}" cx="${x(i)}" cy="${y(h.score)}" r="4.5"><title>${esc(`${h.name} · ${h.score}/100 · ${fullTime(h.at)} · kiểm tra ${h.verdict === 'pass' ? 'đạt' : 'không đạt'}`)}</title></circle>`)
    .join('');
  return `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Điểm của ${list.length} lượt chấm gần nhất, từ ${esc(list[0].score)} đến ${esc(list.at(-1).score)}">${grid}${line}${dots}</svg>
    `;
}

function renderQuality() {
  const q = S.quality;
  const box = $('#quality');
  if (!q) return;
  const unscored = (S.snap?.profiles ?? []).filter((p) => !p.score).length;
  if (!q.profiles.length) {
    box.innerHTML = `<div class="blank" title="Chấm khi tạo bằng dashboard và khi dựng lại từ dữ liệu đã lưu"><span class="empty-mark">${icon('score')}</span><strong>Chưa chấm profile nào</strong><span class="muted">Chấm khi tạo bằng dashboard hoặc dựng lại từ dữ liệu đã lưu.</span><button class="btn" type="button" data-row-new>${icon('plus')}Tạo profile</button></div>`;
    $('[data-row-new]', box).onclick = () => quickCreateDialog();
    return;
  }
  const s = q.summary;
  const worst = Math.max(1, ...s.lost.map((g) => g.pointsLost));
  const low = q.profiles.filter((p) => p.score < 70).length;
  const row = (label, value, cls = '', title = '') => `<div class="stat-row"${title ? ` title="${esc(title)}"` : ''}><span>${esc(label)}</span><b class="num ${cls}">${esc(value)}</b></div>`;
  const lost = [
    ...s.lost.map((g) => `<tr><td>${esc(g.label)}</td><td><span class="tag">${esc(PART[g.part] ?? g.part)}</span></td>
      <td><div class="bar-cell" title="${esc(`${g.label}: mất ${g.pointsLost}`)}"><span class="num">−${esc(g.pointsLost)}</span><span class="hbar" aria-hidden="true"><span data-w="${Math.round((100 * g.pointsLost) / worst)}"></span></span></div></td>
      <td class="r"><span class="num" title="profile trượt / đã kiểm">${esc(g.failed)}/${esc(g.measured)}</span></td></tr>`),
    ...s.unmeasured.map((g) => `<tr><td>${esc(g.label)}</td><td><span class="tag">trọng số ${esc(g.weight)}</span></td><td></td><td class="r"><span class="muted nowrap" title="${esc(`${g.profiles} profile chưa kiểm nhóm này`)}">Chưa kiểm</span></td></tr>`),
  ];
  box.innerHTML = `
    <div class="qgrid">
      <section class="stat" aria-label="Tổng quan điểm">
        <div><div class="k">Điểm trung bình</div><div class="big-num ${s.average != null && s.average < 70 ? 'warn' : ''}"><strong class="num">${esc(s.average ?? '—')}</strong><small>/100</small></div></div>
        <hr>
        ${row('Đã chấm', `${s.scored} profile`)}
        ${low ? row('Dưới 70', `${low} profile`, 'warn-t') : ''}
        ${row('Chưa chấm', `${unscored} profile`, '', 'Profile đang có: tạo ngoài dashboard hoặc trước khi có điểm')}
        ${row('Lượt chấm', q.history.length, '', 'giữ tối đa 500 lượt gần nhất')}
      </section>
      <section class="q-lost">
        <div class="sec-h"><h2>Nhóm mất nhiều điểm nhất</h2></div>
        ${lost.length
          ? `<div class="table-wrap"><table class="grid ql"><colgroup><col><col class="l-lv"><col class="l-pt"><col class="l-pf"></colgroup><thead><tr><th>Nhóm kiểm</th><th>Mức</th><th>Điểm mất</th><th class="r">Profile</th></tr></thead><tbody>${lost.join('')}</tbody></table></div>`
          : '<p class="hint">Chưa nhóm nào trượt.</p>'}
      </section>
      <section class="q-chart">
        <div class="sec-h"><h2>Điểm theo thời gian</h2>${info('chart', `Cũ bên trái; chấm xanh đạt kiểm tra, đỏ không đạt. ${s.scored} profile đã chấm, giữ tối đa 500 lượt.`)}</div>
        <div class="chart-card"><div class="chart-box" id="q-chart"></div></div>
      </section>
    </div>
    <div class="sec-h"><h2>Điểm từng profile</h2></div>
    <div class="table-wrap">
      <table class="grid qs"><colgroup><col><col class="q-sc"><col class="q-n"><col class="q-n"><col class="q-u"><col class="q-lost"><col class="q-src"><col class="q-at"></colgroup>
      <thead><tr><th>Tài khoản</th><th class="r">Điểm</th><th class="r">Bắt buộc</th><th class="r">Nâng cao</th><th class="r">Chưa kiểm</th><th>Nhóm trượt</th><th>Nguồn</th><th>Chấm lúc</th></tr></thead><tbody>
      ${q.profiles
        .map((p) => {
          const lostG = p.groups.filter((g) => g.state === 'fail');
          const un = unmeasuredCount(p);
          return `<tr><td class="col-title"><div class="who"><div class="name-line"><button type="button" class="name" data-score-record="${esc(p.profileId)}" title="${esc(`${p.name || `#${p.no}`}\nBấm để xem chi tiết điểm`)}">${esc(p.name || `#${p.no}`)}</button></div>
              <div class="sub d">${p.no ? `<span class="mono">#${esc(p.no)}</span>` : ''}${p.exists ? '' : `${p.no ? '<span class="sep" aria-hidden="true">·</span>' : ''}đã xóa`}</div>
              <div class="sub m" title="${esc(`Bắt buộc ${p.required.got}/${p.required.max} · Nâng cao ${p.advanced.got}/${p.advanced.max}${un ? ` · ${un} chưa kiểm` : ''}${p.verdict === 'pass' ? '' : ' · Không đạt kiểm tra'}`)}"><span class="num">Bắt buộc ${esc(p.required.got)}/${esc(p.required.max)}</span><span class="sep" aria-hidden="true">·</span><span class="num">Nâng cao ${esc(p.advanced.got)}/${esc(p.advanced.max)}</span>${un ? `<span class="sep" aria-hidden="true">·</span><span class="num">${un} chưa kiểm</span>` : ''}${p.verdict === 'pass' ? '' : `<span class="sep" aria-hidden="true">·</span>${flag('bad', 'Không đạt kiểm tra')}`}</div></div></td>
            <td class="r q-score">${scoreBadge(p, `data-score-record="${esc(p.profileId)}"`, `Điểm ${p.score}/100: xem chi tiết`)}</td>
            <td class="r"><span class="num">${esc(p.required.got)}/${esc(p.required.max)}</span></td>
            <td class="r"><span class="num">${esc(p.advanced.got)}/${esc(p.advanced.max)}</span></td>
            <td class="r">${un ? `<span class="num">${un}</span>` : NIL}</td>
            <td>${lostG.length ? more(`q:${p.profileId}`, `${lostG.length} nhóm`, lostG.map((g) => esc(g.label)).join(', '), 'pop') : NIL}</td>
            <td><span class="cell-s">${esc(SOURCE[p.source] ?? p.source)}</span></td>
            <td><span class="cell-s">${timeTag(p.at)}</span>${p.verdict === 'pass' ? '' : flag('bad', 'Không đạt kiểm tra')}</td></tr>`;
        })
        .join('')}
      </tbody></table>
    </div>`;
  fillBars(box);
  drawChart();
}

/** (Re)draws the score chart at the width of its box. */
function drawChart() {
  const box = $('#q-chart');
  if (!box || !S.quality?.history.length || box.offsetParent === null) return;
  box.innerHTML = scoreChart(S.quality.history, box.clientWidth);
}
let chartTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(chartTimer);
  chartTimer = setTimeout(drawChart, 150);
});

function qualityDetail(profileId) {
  const p = S.quality?.profiles.find((x) => x.profileId === profileId);
  if (p) showScore(`Điểm cấu hình · ${p.name}`, p);
}

// ---- preview of a new profile ----------------------------------------------------

const regionNames = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['vi'], { type: 'region' }) : null;
const countryName = (code) => {
  try {
    return regionNames?.of(code) ?? code;
  } catch {
    return code;
  }
};
// flag start (one function for a country's flag; unit test: country-flag.test.js)
/** Can this machine draw flag emoji? Windows draws none: the two letters are written instead. */
const drawsFlags = (nav = globalThis.navigator) => !/\bWin(32|64|dows)/i.test(`${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`);
/** A country (two-letter code) as its flag, its Vietnamese name as title and aria-label; '' for anything else. */
function countryFlag(code, draws = drawsFlags()) {
  const cc = String(code ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return '';
  const name = esc(countryName(cc));
  return `<span class="cc-flag${draws ? '' : ' txt'}" role="img" aria-label="${name}" title="${name}">${draws ? String.fromCodePoint(...[...cc].map((c) => 0x1f1a5 + c.charCodeAt(0))) : cc}</span>`;
}
// flag end

const SETTING_STATE = { on: ['bật', 'good'], off: ['tắt', 'neutral'], fixed: ['cố định', 'info'], random: ['ngẫu nhiên', 'warn'] };

/** The value of a setting as plain text lines (empty: nothing to show). */
function settingLines(item) {
  const v = item.value;
  if (v === null || v === undefined || v === '') return [];
  if ((item.state === 'on' && v === '1') || (item.state === 'off' && v === '0')) return [];
  const one = (x) => {
    if (Array.isArray(x)) return x.join(', ');
    if (x && typeof x === 'object') {
      if ('version' in x && 'share' in x) return `Chrome ${x.version} (${Math.round(x.share * 100)}%)`;
      if ('label' in x && 'share' in x) return `${x.label} (${Math.round(x.share * 100)}%)`;
      return JSON.stringify(x);
    }
    return String(x);
  };
  if (!Array.isArray(v)) return [one(v)];
  // A pool of values, or a list that is itself the value.
  return item.state === 'random' || v.some((x) => x && typeof x === 'object') ? v.map(one) : [v.join(', ')];
}

/** One line; a long value or a pool opens to show all of it. */
function settingValue(item) {
  const lines = settingLines(item);
  if (!lines.length) return '<span class="muted">—</span>';
  const MAX = 34;
  if (lines.length === 1 && lines[0].length <= MAX) return esc(lines[0]);
  const head = lines.length > 1 ? `${lines.length} giá trị` : `${lines[0].slice(0, MAX - 8).trimEnd()}…`;
  return more(`v:${item.key}`, esc(head), lines.map((x) => `<div>${esc(x)}</div>`).join(''));
}

function previewTable(items) {
  const groups = [...new Set(items.map((i) => i.group))];
  // One small table per group, laid side by side as far as the width allows (one column in the create dialog).
  return `<div class="settings-grid">${groups
    .map((g) => `<div class="table-wrap"><table class="mini settings"><caption>${esc(g)}</caption><thead><tr><th>Mục</th><th>Trạng thái</th><th>Giá trị</th></tr></thead><tbody>${items
      .filter((i) => i.group === g)
      .map((i) => {
        const [text, tone] = SETTING_STATE[i.state] ?? [i.state, 'neutral'];
        // "Name (field list)" and the note go behind the name.
        const cut = i.label.indexOf(' (');
        const name = cut > 0 ? i.label.slice(0, cut) : i.label;
        const extra = [cut > 0 ? i.label.slice(cut + 1) : '', i.note ?? ''].filter(Boolean).join(' ');
        return `<tr><td${extra ? ` title="${esc(extra)}"` : ''}>${extra ? more(`s:${i.key}`, esc(name), esc(extra)) : esc(name)}</td><td><span class="pill ${tone}">${esc(text)}</span></td><td class="mono">${settingValue(i)}</td></tr>`;
      })
      .join('')}</tbody></table></div>`)
    .join('')}</div>`;
}

const fetchPreview = (country) => api(`/api/preview?country=${encodeURIComponent(country)}`);

// ---- Cấu hình: what a new profile will be; the items that can be changed, rated (owner 2026-12-03) -------------
// The server holds the catalogue, the ratings, the expected score and the saved file (src/browser/adspower). The page
// keeps the choices not saved yet (draft) and asks the server for the expected score of draft + saved at each change.
// The country is the measured one of the saved proxies, never picked here.

const RATING = { 'hop-ly': ['Hợp lý', 'good'], 'rui-ro': ['Rủi ro', 'warn'], 'bi-cong-loai': ['Bị loại', 'bad'], 'chua-do': ['Chưa kiểm', 'neutral'] };
const BASIS = { do: 'đã kiểm', luat: 'suy từ quy tắc' };
const WORST = ['bi-cong-loai', 'rui-ro', 'chua-do', 'hop-ly'];
const LOCK = 'M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z';
const CFG = { view: null, draft: {}, forecast: null, busy: false, error: null, seq: 0, loading: null, open: new Set() };

const sameValue = (a, b) => (Array.isArray(a) || Array.isArray(b)
  ? Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v) => b.includes(v))
  : a === b);
const cfgItems = () => CFG.view?.catalog ?? [];
const isByCountry = (item) => item.key === 'language_lists';
/** The value shown for an item: the draft if any, else what is in force. */
function cfgValue(item) {
  if (!(item.key in CFG.draft)) return item.current;
  return CFG.draft[item.key];
}
const isDirty = (item) => item.key in CFG.draft && !sameValue(CFG.draft[item.key], item.current);
const dirtyItems = () => cfgItems().filter((i) => i.editable && isDirty(i));

/** Saved choices with the draft laid over them: the settings the expected score is computed for. */
const machineChanged = () => 'hardware_preset' in CFG.draft;
function draftSettings() {
  const out = structuredClone(CFG.view?.saved ?? {});
  // Choosing a machine is enough: its sizes follow on the server; the saved sizes may not fit the new machine.
  if (machineChanged()) delete out.screens;
  for (const item of dirtyItems()) {
    const v = cfgValue(item);
    const isDefault = sameValue(v, item.default);
    if (isByCountry(item)) {
      const lists = { ...(out.language_lists ?? {}) };
      if (isDefault) delete lists[CFG.view.country];
      else lists[CFG.view.country] = v;
      if (Object.keys(lists).length) out.language_lists = lists;
      else delete out.language_lists;
    } else if (isDefault) delete out[item.key];
    else out[item.key] = v;
  }
  return out;
}
/** What to send to save: changed items; a value equal to the default goes back to the default (null). */
function draftPatch() {
  const patch = {};
  for (const item of dirtyItems()) {
    if (item.key === 'screens' && machineChanged()) continue;
    const v = cfgValue(item);
    const value = sameValue(v, item.default) ? null : v;
    patch[item.key] = isByCountry(item) ? { [CFG.view.country]: value } : value;
  }
  return patch;
}

/** The rating of the value(s) in force: one value, or the worst of a list with how many share it. */
function itemRating(item, value = cfgValue(item)) {
  const picked = [value].flat().map((v) => item.options.find((o) => o.value === v)).filter(Boolean);
  if (!picked.length) return null;
  const worst = WORST.find((r) => picked.some((o) => o.rating === r));
  const of = picked.filter((o) => o.rating === worst);
  return { rating: worst, option: of[0], count: of.length, total: picked.length };
}
// Owner 2026-12-03 («nội dung hiển thị nhiều quá»): a row is its label, its control and ONE mark. The mark is a dot
// (filled: measured; hollow: inferred from a rule or not measured), with words only for what needs a look before
// saving ("Rủi ro", "Bị loại"). The reason is in the mark's title and in "Chi tiết".
/** API wording -> page wording (strings of src/browser/adspower): "kiểm tra sau khi tạo", never "cổng kiểm"; and
 *  "kiểm", never "đo" (measuring is internal). "đo" is matched as a whole word: "độ", "đỏ", "đoạn" stay. */
const SAY = [
  [/(^|[.:;]\s*)Cổng kiểm/g, '$1Kiểm tra sau khi tạo'],
  [/cổng kiểm/gi, 'kiểm tra sau khi tạo'],
  [/Chưa có số đo cho giá trị này/g, 'Giá trị này chưa kiểm'],
  [/([Cc])hưa có số đo/g, '$1hưa kiểm'],
  [/([Cc])hưa đo thật/g, '$1hưa thử thật'],
  [/số đo/g, 'lần kiểm'],
  [/(?<!\p{L})đo(?!\p{L})/gu, 'kiểm'],
  [/(?<!\p{L})Đo(?!\p{L})/gu, 'Kiểm'],
];
const say = (text) => SAY.reduce((s, [from, to]) => s.replace(from, to), String(text ?? ''));
function markTip(r) {
  const [text] = RATING[r.rating] ?? [r.rating];
  const share = r.total > 1 && r.count < r.total ? ` ${r.count}/${r.total}` : '';
  return `${text}${share} · ${BASIS[r.option.basis] ?? 'chưa kiểm'}: ${say(r.option.reason)}`;
}
function statusMark(r) {
  if (!r) return '';
  const [text, tone] = RATING[r.rating] ?? [r.rating, 'neutral'];
  const tip = markTip(r);
  const hollow = r.option.basis === 'do' ? '' : ' hollow';
  if (r.rating === 'rui-ro' || r.rating === 'bi-cong-loai') return `<span class="rate ${tone}" title="${esc(tip)}"><span class="dot${hollow}" aria-hidden="true"></span>${esc(text)}<span class="sr-only">. ${esc(tip)}</span></span>`;
  return `<span class="mk ${tone}${hollow}" title="${esc(tip)}" role="img" aria-label="${esc(tip)}"></span>`;
}
const optDot = (o) => `<span class="mk ${RATING[o.rating]?.[1] ?? 'neutral'}${o.basis === 'do' ? '' : ' hollow'}" aria-hidden="true"></span>`;

/** Where a reason comes from, in words (the file paths stay in the API's data, never on the page). */
function sourceName(src) {
  const f = String(src?.file ?? '');
  const round = f.match(/round-?0*(\d+)/i)?.[1];
  if (round) return `đợt kiểm ${round}`;
  if (/bang-cham-thong-so/.test(f)) return 'bảng chấm thông số';
  if (/adspower\/README/.test(f)) return 'ghi chép của dự án';
  if (/fingerprint-verify|gate/.test(f)) return 'quy tắc kiểm tra sau khi tạo';
  if (/session\//.test(f)) return 'quy tắc dựng lại profile';
  if (/skills|references/.test(f)) return 'tài liệu AdsPower';
  if (/^docs\//.test(f)) return 'tài liệu dự án';
  return 'quy tắc trong công cụ';
}
const sourceList = (src, out = []) => {
  if (!src) return out;
  out.push(`${sourceName(src)}${src.measured ? ` (kiểm ${src.measured})` : ''}`);
  return sourceList(src.and, out);
};

/** Has "Chi tiết" anything the row does not already say: a list, or values that cannot be chosen. */
// "Chi tiết" only where there is more to see than the row: a list, or values that are risky or cannot be used. A plain
// choice says the rest in its mark's title and in its options.
const isSwitch = (item) => item.options.length === 2 && item.default === '1' && item.options.every((o) => o.value === '1' || o.value === '0');
const hasMore = (item) => item.multi || (!isSwitch(item) && item.options.some((o) => o.rating === 'bi-cong-loai' || o.rating === 'rui-ro'));
const MAX_LINES = 6;

/** "Chi tiết", in the flow of the card (pushes what is below, never covers): at most 6 lines before another expand.
 *  Usable values first, one line each; the values that cannot be used in ONE line with their count and reason;
 *  where it comes from behind "Nguồn", in words. */
function cfgDetails(item) {
  const usable = item.options.filter((o) => o.rating !== 'bi-cong-loai');
  const shut = item.options.filter((o) => o.rating === 'bi-cong-loai');
  const line = (o) => `<li title="${esc(say(o.reason))}">${optDot(o)}<b>${esc(o.label)}</b><span>${esc(say(o.reason))}</span></li>`;
  const whys = [...new Set(shut.map((o) => say(o.reason)))];
  const sources = [...new Set(item.options.flatMap((o) => sourceList(o.source)))];
  // At most MAX_LINES lines open at once: the "không dùng" and "Nguồn" lines first, the values in what is left.
  const room = MAX_LINES - (shut.length ? 1 : 0) - (sources.length ? 1 : 0);
  const head = usable.length <= room ? usable : usable.slice(0, Math.max(1, room - 1));
  const rest = usable.slice(head.length);
  return `<div class="cfg-det" id="det-${esc(item.key)}">
    <ul class="cfg-opts">${head.map(line).join('')}</ul>
    ${rest.length ? `<details class="cfg-sub" data-k="r:${esc(item.key)}"><summary>${rest.length} giá trị khác</summary><ul class="cfg-opts">${rest.map(line).join('')}</ul></details>` : ''}
    ${shut.length ? `<details class="cfg-sub" data-k="x:${esc(item.key)}"><summary>${shut.length} không dùng: ${esc(whys.length === 1 ? whys[0] : `${whys.length} lý do`)}</summary><div class="cfg-sub-body">${whys.length === 1 ? esc(shut.map((o) => o.label).join(', ')) : whys.map((w) => `<div><b>${esc(w)}</b>: ${esc(shut.filter((o) => say(o.reason) === w).map((o) => o.label).join(', '))}</div>`).join('')}</div></details>` : ''}
    ${sources.length ? `<details class="cfg-sub" data-k="s:${esc(item.key)}"><summary>Nguồn</summary><div class="cfg-sub-body">${esc(sources.join('; '))}</div></details>` : ''}
  </div>`;
}

/** The control of an editable item: a switch for a two-way on/off item, a select otherwise, chips for a list. */
function cfgControl(item) {
  const value = cfgValue(item);
  const attr = `data-cfg-key="${esc(item.key)}"`;
  const values = item.options.map((o) => o.value);
  if (item.multi) {
    const picked = new Set([value].flat());
    const wait = item.key === 'screens' && machineChanged() ? 'Cỡ màn đi theo máy đã chọn: lưu máy trước' : '';
    // Only the values that can be used; the others are counted in "Chi tiết".
    const chips = item.options.filter((o) => o.rating !== 'bi-cong-loai').map((o) => {
      const on = picked.has(o.value);
      const last = on && picked.size === 1;
      const why = wait || (last ? `${o.label}: cần giữ ít nhất một` : `${o.label}: ${say(o.reason)}`);
      const risky = o.rating === 'rui-ro' ? ' warn' : '';
      return `<button type="button" class="chip${risky}" ${attr} data-v="${esc(o.value)}" aria-pressed="${on}" ${last || wait ? 'aria-disabled="true"' : ''} title="${esc(why)}">${icon('tick')}${esc(o.label)}</button>`;
    }).join('');
    return `<div class="chips" role="group" aria-label="${esc(item.label)}">${chips}</div>`;
  }
  if (isSwitch(item)) { // on/off, on by default
    const on = value === '1';
    const other = item.options.find((o) => o.value === (on ? '0' : '1'));
    const cur = item.options.find((o) => o.value === value);
    const blocked = other?.rating === 'bi-cong-loai';
    const why = blocked ? `${other.label}: không dùng, ${say(other.reason)}` : `${other?.label ?? ''}: ${say(other?.reason)}`;
    // Locked on: the other value cannot be used. A lock says so (a grey switch alone read as "half off").
    const lock = blocked ? `<svg class="ico lock" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${LOCK}"/></svg>` : '';
    const tip = blocked ? `Không đổi được: ${other.label} ${say(other.reason).replace(/^./, (c) => c.toLowerCase())}` : why;
    return `<button type="button" role="switch" class="sw${blocked ? ' locked' : ''}" ${attr} aria-checked="${on}" aria-label="${esc(item.label)}${blocked ? ', khóa' : ''}" ${blocked ? 'aria-disabled="true"' : ''} title="${esc(tip)}"><span class="sw-track" aria-hidden="true"><span class="sw-knob"></span></span><span class="sw-text">${esc(cur?.label ?? value)}</span>${lock}</button>`;
  }
  const shut = item.options.filter((o) => o.rating === 'bi-cong-loai');
  const tip = shut.map((o) => `${o.label}: không dùng, ${say(o.reason)}`).join('\n');
  const opts = item.options.map((o) => {
    const tag = o.rating === 'bi-cong-loai' ? ' · không dùng' : o.rating === 'rui-ro' ? ' · rủi ro' : '';
    return `<option value="${esc(o.value)}" ${o.value === value ? 'selected' : ''} ${o.rating === 'bi-cong-loai' ? 'disabled' : ''} title="${esc(say(o.reason))}">${esc(o.label + tag)}</option>`;
  }).join('');
  return `<select class="input cfg-sel" ${attr} aria-label="${esc(item.label)}"${tip ? ` title="${esc(tip)}"` : ''}>${opts}</select>`;
}

/** "Cấu hình máy được rút" -> "Cấu hình máy": the chips already say these are the ones drawn from (full label in the title). */
const shortLabel = (label) => String(label).replace(/ được rút$/, '').replace(/^Chế độ WebRTC$/, 'WebRTC');
const moreBtn = (item, open) => `<button type="button" class="cfg-more-btn" data-cfg="more" data-item="${esc(item.key)}" aria-expanded="${open}" aria-controls="det-${esc(item.key)}">Chi tiết</button>`;
function cfgItem(item) {
  const r = itemRating(item);
  const dirty = isDirty(item);
  const changed = !dirty && !sameValue(item.current, item.default);
  const more = hasMore(item);
  const open = CFG.open.has(item.key);
  const note = (item.key === 'screens' && machineChanged() ? 'Cỡ màn đi theo máy đã chọn: lưu máy trước' : '') || say(item.note ?? '');
  return `<div class="cfg-item${item.multi ? ' multi' : ''}${more && !item.multi ? ' has-more' : ''}${dirty ? ' dirty' : ''}" data-item="${esc(item.key)}">
    <div class="cfg-label"><span class="cfg-name" title="${esc([item.label, note].filter(Boolean).join(': '))}">${esc(shortLabel(item.label))}</span>${statusMark(r)}${dirty ? '<span class="cfg-mark" title="Chưa lưu"><span class="sr-only">, chưa lưu</span></span>' : changed ? '<span class="cfg-mark off" title="Khác mặc định"><span class="sr-only">, khác mặc định</span></span>' : ''}${more ? moreBtn(item, open) : ''}</div>
    <div class="cfg-ctl">${cfgControl(item)}</div>
    ${more && open ? cfgDetails(item) : ''}
  </div>`;
}

/** A locked item: lock, name, a short value; why it is locked and the full value on hover / focus. */
function lockedItem(item) {
  const v = item.current;
  const plain = typeof v === 'string' || typeof v === 'number' ? String(v) : Array.isArray(v) && v.every((x) => typeof x !== 'object') ? v.join(', ') : '';
  const short = plain && plain.length <= 24 && !/Mozilla|[{}]/.test(plain) ? plain : '';
  const full = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  const why = say(item.lockReason ?? 'Cố định');
  const tip = `${why}${full ? `\n${full}` : ''}`;
  return `<li tabindex="0" title="${esc(tip)}"><svg class="ico lock" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${LOCK}"/></svg><span class="lk-name">${esc(say(item.label))}</span>${short ? `<span class="lk-val">${esc(say(short))}</span>` : ''}<span class="sr-only">. Khóa: ${esc(why)}</span></li>`;
}

function renderCountry() {
  const v = CFG.view;
  const box = $('#cfg-country');
  if (!box) return;
  const list = v?.countries ?? [];
  let html;
  if (!v) html = '';
  else if (!list.length) html = `<span class="flag warn" title="Thêm proxy để biết nước">${icon('alert')}Chưa rõ nước proxy nào</span>`;
  else if (list.length === 1) html = `<span class="cfg-ctry" title="Nước proxy: ${esc(countryName(list[0].code))}">Proxy <b>${esc(list[0].code)}</b><span class="muted"> · ${esc(list[0].proxies)}</span></span>`;
  else html = `<span class="cfg-ctry-k">Proxy</span><div class="seg" role="group" aria-label="Nước của proxy">${list.map((c) => `<button type="button" class="seg-btn" data-cfg="country" data-country="${esc(c.code)}" aria-pressed="${c.code === v.country}" title="${esc(countryName(c.code))}">${esc(c.code)}<span class="n">${esc(c.proxies)}</span></button>`).join('')}</div>`;
  if (box.dataset.html !== html) {
    box.dataset.html = html;
    box.innerHTML = html;
  }
}

const coverText = (f) => `Điểm chỉ tính trên phần đã kiểm: các nhóm đã kiểm nặng ${f.coveredWeight} trên tổng ${f.totalWeight} trọng số; nhóm chưa kiểm không cộng, không trừ.`;
function renderScore() {
  const f = CFG.forecast;
  const box = $('#cfg-score');
  if (!box) return;
  const head = '<span class="k">Điểm dự kiến</span>';
  let html;
  if (CFG.error) html = `${head}<b class="num cfg-num">—</b><span class="cfg-cover err-text" title="${esc(CFG.error)}">lỗi</span>`;
  else if (!f || f.score == null) html = `${head}<b class="num cfg-num">—</b><span class="sr-only">chưa kiểm</span>`;
  else html = `${head}<b class="num cfg-num ${scoreBand(f.score)}">${esc(f.score)}</b><small>/100</small><span class="cfg-cover" title="${esc(coverText(f))}">phủ ${esc(f.coveredWeight)}/${esc(f.totalWeight)}<span class="sr-only">: ${esc(coverText(f))}</span></span>`;
  const risks = f?.risks ?? [];
  const tip = [say(f?.reason ?? ''), f ? 'Dự kiến từ cấu hình mặc định; mục chưa kiểm không tính.' : 'Thêm proxy để tính điểm.', ...risks.map((x) => `${RATING[x.rating]?.[0] ?? x.rating}: ${x.label} = ${x.value} (${say(x.reason)})`)].filter(Boolean).join('\n');
  if (box.dataset.html !== html) {
    box.dataset.html = html;
    box.innerHTML = html;
  }
  box.title = tip;
  box.classList.toggle('busy', CFG.busy);
}

function renderButtons() {
  if (!$('#cfg-save')) return; // Cài đặt is on another section or asking
  const n = dirtyItems().length + (kernDirty() ? 1 : 0);
  const v = CFG.view;
  $('#cfg-save').disabled = !n || (!v && !kernDirty());
  $('#cfg-discard').disabled = !n;
  $('#cfg-discard').classList.toggle('is-idle', !n); // keeps its room: nothing moves when a change appears
  $('#cfg-save').title = n ? '' : 'Chưa có thay đổi';
  $('#cfg-reset').disabled = !v || (!Object.keys(v.saved ?? {}).length && !v.problem);
}

/** Cards in N fixed columns (by width), placed from their item counts, not their heights: opening "Chi tiết" makes
 *  its own column longer and moves nothing else (CSS columns rebalanced the whole page). */
const cfgColCount = () => {
  const w = $('#cfg')?.clientWidth || 0;
  return w >= 1100 ? 3 : w >= 700 ? 2 : 1;
};
function cfgColumns(cards) {
  const n = cfgColCount();
  const cols = Array.from({ length: n }, () => ({ h: 0, list: [] }));
  for (const c of cards) {
    const h = 1 + c.edit.reduce((k, i) => k + (i.multi ? 2 : 1), 0);
    const col = cols.reduce((a, b) => (b.h < a.h ? b : a));
    col.list.push(c);
    col.h += h;
  }
  return cols.map((c) => c.list);
}
/** Cards go to the column that is shortest at that moment, tallest card first: measured after drawing, so the three columns end at nearly the same line. */
function balanceCfg(box) {
  const cols = [...box.querySelectorAll('.cfg-col')];
  if (cols.length < 2) return;
  const cards = cols.flatMap((c) => [...c.children]);
  const order = new Map(cards.map((c, i) => [c, i]));
  box.classList.add('measuring'); // natural heights: the last card of a column does not stretch while it is measured
  const h = new Map(cards.map((c) => [c, c.getBoundingClientRect().height]));
  box.classList.remove('measuring');
  const bins = cols.map(() => ({ h: 0, list: [] }));
  for (const c of [...cards].sort((x, y) => h.get(y) - h.get(x))) {
    const bin = bins.reduce((x, y) => (y.h < x.h ? y : x));
    bin.list.push(c);
    bin.h += h.get(c) + 16;
  }
  bins.forEach((b, i) => b.list.sort((x, y) => order.get(x) - order.get(y)).forEach((c) => cols[i].appendChild(c)));
}
let cfgCols = 0;
window.addEventListener('resize', () => {
  if (typeof $ !== 'function' || !$('#cfg') || !CFG.view) return;
  if (cfgColCount() !== cfgCols) renderConfig();
});

function renderConfig() {
  const box = $('#cfg');
  const v = CFG.view;
  if (!box) return; // Cài đặt › Cấu hình profile is not on screen
  renderCountry();
  renderScore();
  renderButtons();
  if (!v) { // no list of settings (loading, or it could not be read): the Chrome shares still work
    if (!box.querySelector('.cfg-kern')) box.insertAdjacentHTML('beforeend', `<div class="cfg-grid"><div class="cfg-col">${kernCard()}</div></div>`);
    return;
  }
  cfgCols = cfgColCount();
  const groups = [...new Set(v.catalog.map((i) => i.group))];
  const cards = groups.map((g) => {
    const items = v.catalog.filter((i) => i.group === g);
    return { g, edit: items.filter((i) => i.editable && i.options.length), fixed: items.filter((i) => !(i.editable && i.options.length)) };
  });
  const fixed = cards.filter((c) => c.fixed.length);
  const nFixed = fixed.reduce((n, c) => n + c.fixed.length, 0);
  // One summary line for the page instead of a word on every row.
  const tally = new Map();
  for (const item of v.catalog.filter((i) => i.editable && i.options.length)) {
    const r = itemRating(item);
    if (r) tally.set(r.rating, (tally.get(r.rating) ?? 0) + 1);
  }
  const sum = ['hop-ly', 'rui-ro', 'bi-cong-loai', 'chua-do'].filter((k) => tally.get(k)).map((k) => `<span class="cfg-tally ${RATING[k][1]}"><span class="mk ${RATING[k][1]}" aria-hidden="true"></span>${tally.get(k)} ${RATING[k][0].toLowerCase()}</span>`).join('');
  const held = box.contains(document.activeElement) ? { key: document.activeElement.dataset.cfgKey, v: document.activeElement.dataset.v, more: document.activeElement.dataset.cfg === 'more' ? document.activeElement.dataset.item : null } : null;
  setHtml(box, `${v.problem ? `<div class="note bad cfg-problem">${esc(v.problem)}</div>` : ''}<div class="cfg-sum" title="Đánh giá giá trị đang dùng của từng mục. Chấm đặc: đã kiểm; chấm rỗng: suy từ quy tắc hoặc chưa kiểm.">${sum}</div><div class="cfg-grid">${cfgColumns([...cards.filter((c) => c.edit.length), { kern: true, edit: [1, 1, 1] }]).map((col) => `<div class="cfg-col">${col.map(({ g, edit, kern }) => kern ? kernCard() : `<section class="cfg-card" aria-label="${esc(g)}">
      ${edit.map(cfgItem).join('')}
    </section>`).join('')}</div>`).join('')}</div>
    ${nFixed ? `<details class="fold cfg-fixed" data-k="fixed"><summary>Mục cố định (${nFixed})</summary><div class="cfg-fixed-grid">${fixed.map(({ g, fixed: list }) => `<div><h3>${esc(g)}</h3><ul class="cfg-locked">${list.map(lockedItem).join('')}</ul></div>`).join('')}</div></details>` : ''}`);
  balanceCfg(box);
  if (held?.more) $(`[data-cfg="more"][data-item="${CSS.escape(held.more)}"]`, box)?.focus({ preventScroll: true });
  else if (held?.key) $(`[data-cfg-key="${CSS.escape(held.key)}"]${held.v ? `[data-v="${CSS.escape(held.v)}"]` : ''}`, box)?.focus({ preventScroll: true });
}

async function loadConfig(country = CFG.view?.country) {
  const box = $('#cfg');
  if (!CFG.view && box) box.innerHTML = `<div class="card">${skeleton('Đang đọc cấu hình', 6)}</div>`;
  const run = (CFG.loading = api(`/api/new-profile${country ? `?country=${encodeURIComponent(country)}` : ''}`, undefined, { timeout: 30_000 }));
  try {
    const { view } = await run;
    if (CFG.loading !== run) return;
    CFG.view = view;
    CFG.error = null;
    CFG.forecast = view.forecast;
    // A draft for items this view no longer offers is dropped.
    for (const k of Object.keys(CFG.draft)) if (!view.catalog.some((i) => i.key === k && i.editable)) delete CFG.draft[k];
    renderConfig();
    if (dirtyItems().length) updateForecast();
  } catch (err) {
    if (CFG.loading !== run) return;
    CFG.view = null;
    const old = err.status === 404 ? 'Màn này cần chạy lại server dashboard (bản cũ đang chạy).' : esc(err.message);
    if (box?.isConnected) box.innerHTML = `<div class="blank"><span class="empty-mark">${icon('alert')}</span><strong>Không đọc được cấu hình</strong>${old}</div>`;
    renderConfig();
  } finally {
    if (CFG.loading === run) CFG.loading = null;
  }
}

/** Expected score of what is on screen (saved + draft), asked at each change; an older answer is dropped. */
async function updateForecast() {
  const v = CFG.view;
  if (!v?.country) return;
  const seq = ++CFG.seq;
  CFG.busy = true;
  renderScore();
  try {
    const { forecast } = await api('/api/new-profile/forecast', { country: v.country, settings: draftSettings() }, { timeout: 15_000 });
    if (seq !== CFG.seq) return;
    CFG.forecast = forecast;
    CFG.error = null;
  } catch (err) {
    if (seq !== CFG.seq) return;
    CFG.error = err.message;
  }
  CFG.busy = false;
  renderScore();
}

function setDraft(item, value) {
  if (sameValue(value, item.current)) delete CFG.draft[item.key];
  else CFG.draft[item.key] = value;
  if (item.key === 'hardware_preset') delete CFG.draft.screens;
  renderConfig();
  if (dirtyItems().length || CFG.forecast !== CFG.view.forecast) updateForecast();
}

function showPreviewTab(fresh = false) {
  if (fresh || !CFG.view) loadConfig();
  else renderConfig();
}

/** Clicks inside the Cấu hình screen (delegated from app.js). */
function configClick(t) {
  const item = cfgItems().find((i) => i.key === t.dataset.cfgKey);
  if (t.id === 'cfg-save') return saveSection();
  if (t.id === 'cfg-discard') {
    discardSection();
    CFG.error = null;
    return renderSettings();
  }
  if (t.id === 'cfg-reset') return cfgReset();
  if (t.dataset.cfg === 'more') {
    const k = t.dataset.item;
    if (CFG.open.has(k)) CFG.open.delete(k);
    else CFG.open.add(k);
    return renderConfig();
  }
  if (t.dataset.cfg === 'country') {
    delete CFG.draft.language_lists; // the lists of one country mean nothing for another
    return loadConfig(t.dataset.country);
  }
  if (!item || t.getAttribute('aria-disabled') === 'true') return;
  if (t.getAttribute('role') === 'switch') return setDraft(item, cfgValue(item) === '1' ? '0' : '1');
  if (t.dataset.v != null) {
    const now = new Set([cfgValue(item)].flat());
    if (now.has(t.dataset.v)) now.delete(t.dataset.v);
    else now.add(t.dataset.v);
    // keep the catalogue's order
    return setDraft(item, item.options.map((o) => o.value).filter((x) => now.has(x)));
  }
}

function riskyDraft() {
  return dirtyItems().flatMap((item) => [cfgValue(item)].flat()
    .map((v) => item.options.find((o) => o.value === v))
    .filter((o) => o?.rating === 'rui-ro' && ![item.current].flat().includes(o.value))
    .map((o) => ({ label: item.label, value: o.label, reason: o.reason })));
}

/** Save the draft; true when saved. A risky value asks once more in the footer of Cài đặt (one layer). */
async function cfgSave() {
  const v = CFG.view;
  const patch = draftPatch();
  if (!v || !Object.keys(patch).length) return true;
  const send = async (acceptRisk) => {
    const { view } = await api('/api/new-profile/settings', { patch, country: v.country, acceptRisk });
    CFG.view = view;
    CFG.draft = {};
    CFG.forecast = view.forecast;
    CFG.error = null;
    renderConfig();
    renderButtons();
    toast('Đã lưu cấu hình profile mới');
    return true;
  };
  const confirmRisk = (list) => new Promise((done) => settingsAsk({
    text: `Lưu giá trị rủi ro: ${list.map((r) => `${r.label} = ${r.value}`).join(', ')}?`, no: 'Hủy', yes: 'Lưu',
    onNo: () => done(false),
    onYes: () => send(true).then(done, (err) => {
      toast(err.message, 'bad');
      done(false);
    }),
  }));
  const risky = riskyDraft();
  if (risky.length) return confirmRisk(risky);
  try {
    return await send(false);
  } catch (err) {
    if (err.status === 409 && Array.isArray(err.data?.risky)) return confirmRisk(err.data.risky);
    toast(err.message, 'bad');
    return false;
  }
}

function cfgReset() {
  const v = CFG.view;
  settingsAsk({
    text: 'Đặt lại mọi mục về mặc định? Profile đã tạo không đổi.', no: 'Hủy', yes: 'Đặt lại',
    onYes: async () => {
      try {
        const { view } = await api('/api/new-profile/reset', { country: v?.country });
        CFG.view = view;
        CFG.draft = {};
        CFG.forecast = view.forecast;
        CFG.error = null;
        settingsAsk(null);
        renderConfig();
        toast('Đã đặt lại mặc định');
      } catch (err) {
        toast(err.message, 'bad');
      }
    },
  });
}

// A select changes the draft; hovering or focusing a value shows its reason on the item's one reason line.
document.addEventListener('change', (e) => {
  const sel = e.target.closest?.('#cfg select[data-cfg-key]');
  const item = sel && cfgItems().find((i) => i.key === sel.dataset.cfgKey);
  if (item) setDraft(item, sel.value);
});
// ---- create ----------------------------------------------------------------------
// One dialog layer, three screens (approved mockup v3, out/ui-variants/create/): "Tạo profile", "Cài đặt" (Proxy ·
// Cấu hình profile · Hệ thống) and "Đổi proxy". Owner 2026-12-03: email optional, a proxy NOT used by any profile is
// given automatically (changed later from the row's ⋯), group optional with "+ Nhóm mới…", the rarely used settings
// behind the gear. What was typed in "Tạo profile" stays while the person visits Cài đặt and comes back.

const isTestText = (t) => /^test/i.test(t);
/** The name typed for a create without emails: one name as typed; a count prefix "test" is upper-cased by the server. */
const testName = (name, n) => (n > 1 ? isTestText(name) : String(name).startsWith('TEST'));
/** A profile that takes test proxies only: as the server judges it (proxy-batch.js testProfile). */
const testProfile = (p) => Boolean(p.isTest) || String(p.name).startsWith('TEST') || (String(p.name).includes('@') && isTestText(p.name));
const EMAIL_ENTRY = /^[^\s@:;,|<>()\\\/"=]+@(?:[^\s@:;,|<>()\\\/"'=.]+\.)+(?:\p{L}{2,24}|xn--[a-z0-9-]{2,})$/iu; // the server's EMAIL_RE (src/ui/accounts.js)
/** The entries of the paste box: split by line , ; — each email in a piece is one entry, a piece with none stays whole. */
function emailEntries(text) {
  return String(text).split(/[\r\n,;]+/).map((x) => x.trim()).filter(Boolean).flatMap((piece) => {
    const found = piece.split(/\s+/).map((w) => w.replace(/^(mailto:|[<("'\[])+|[>)"'\].:]+$/gi, '')).filter((w) => EMAIL_ENTRY.test(w));
    return found.length ? found : [piece];
  });
}
// An email already in the vault without a profile: created, or skipped. The server's CREATE_VAULT_EMAILS decides both.
const vaultCreates = () => S.config.createVaultEmails !== false;
/** Every entry with what happens to it (the server's classifyEmails decides again). Of an existing profile: its number only. */
function classifyEntries(entries) {
  const accounts = new Map((S.vault?.accounts ?? []).map((a) => [a.email, a]));
  const removed = new Map((S.vault?.removed ?? []).filter((r) => !r.purgedAt).map((r) => [r.email, r]));
  const profiles = S.snap?.profiles ?? [];
  // A new email named like a profile no email claims (listed, in the bin, or saved data) is only linked to it.
  const claimable = new Set([...profiles.filter((p) => !p.linked).map((p) => p.name), ...(S.vault?.unlinked ?? []).map((u) => u.profile.name)].map((x) => String(x).toLowerCase()));
  const has = (no) => (no ? `đã có profile #${no} — bỏ qua` : 'đã có profile — bỏ qua');
  const seen = new Set();
  return entries.map((raw) => {
    const email = raw.toLowerCase();
    const row = (kind, text, goes = false) => ({ raw, email: kind === 'bad' ? null : email, label: kind === 'bad' ? raw : email, kind, text, goes });
    if (!EMAIL_ENTRY.test(email)) return row('bad', 'không phải email — bỏ');
    if (seen.has(email)) return row('dup', 'trùng — bỏ');
    seen.add(email);
    const acc = accounts.get(email);
    if (acc?.profile) return row('has', has(profiles.find((p) => p.id === acc.profile.id)?.no));
    const gone = acc ? null : removed.get(email);
    if (gone?.hasProfile) return row('has', has(profiles.find((p) => String(p.no) === String(gone.profileNo))?.no));
    if (acc) return vaultCreates() ? row('vault', 'trong kho — sẽ tạo', true) : row('held', 'trong kho — bỏ qua');
    return claimable.has(email) ? row('link', 'trùng tên profile — tự gắn') : row('new', '', true);
  });
}
const GEAR = 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z';
const gearIcon = () => `<svg class="ico gear" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${GEAR}"/></svg>`;

// Country of each saved proxy (server: ads.proxyCountries; id -> { country | null, reason }). A proxy without a
// measured country is never given to a new profile, so it is not counted as free. Read quietly: never shown as "reading".
const PXC = { map: null, at: 0, error: null, loading: null };
function loadProxyCountries(fresh = false) {
  if (PXC.loading) return PXC.loading;
  if (!fresh && PXC.map && Date.now() - PXC.at < 60_000) return Promise.resolve();
  PXC.error = null;
  PXC.loading = api('/api/proxy-countries', undefined, { timeout: 30_000 })
    .then(({ proxies }) => {
      PXC.map = new Map(proxies.map((p) => [String(p.id), p]));
      PXC.at = Date.now();
    }, (err) => {
      PXC.error = err.status === 404 ? 'cần chạy lại server dashboard' : err.message;
    })
    .finally(() => (PXC.loading = null));
  return PXC.loading;
}
const pxCountry = (p) => PXC.map?.get(String(p.id))?.country ?? null;

/** The saved proxies as rows of the book: the book's own list when it is on, else the read-only vault data. */
function bookRows() {
  if (PXB.on && PXB.proxies) {
    // What only the vault knows: accounts that hold a proxy (a profile in the bin keeps it) and proxies to be changed.
    const held = new Map((S.vault?.proxies ?? []).map((p) => [String(p.id), p]));
    return PXB.proxies.map((x) => ({ ...x, appTags: x.appTags ?? [], profiles: x.profiles ?? [], usedBy: Math.max(x.usedBy, held.get(x.proxyId)?.used ?? 0), needsChange: Boolean(held.get(x.proxyId)?.needsChange) }));
  }
  return (S.vault?.proxies ?? []).map((p) => ({ proxyId: String(p.id), name: '', type: protoName(p.type), otherType: isOtherType(p.type), country: pxCountry(p), host: p.host, port: p.port, exitIp: null, tags: [], appTags: [], profiles: [], users: p.users ?? [], usedBy: p.used, test: p.test, needsChange: p.needsChange }));
}
/** Saved, but of a kind that is never given out: only HTTP and SOCKS5 are (server: otherType). */
const isOtherType = (type) => !['http', 'socks5'].includes(String(type ?? '').trim().toLowerCase());
/** True once countries are known and this proxy has none. */
const noCountry = (x) => !x.country && Boolean(PXB.on || PXC.map);
/** Unused proxies with a measured country that a new profile of this kind may get; null while not known yet. */
function freeProxies(test) {
  if (!(PXB.on && PXB.proxies) && (!S.vault || !PXC.map)) return null;
  return bookRows().filter((x) => x.test === test && !x.needsChange && x.usedBy === 0 && !x.otherType && x.country && !x.unsupported && !downWord(x)).length;
}
/** May this vault account keep the proxy it holds? HTTP / SOCKS5, no other account, no profile (server: ownProxyFree). */
function keepsOwnProxy(email) {
  const a = S.vault?.accounts.find((x) => x.email === email);
  if (!a?.proxy || a.proxy.missing) return false;
  const id = String(a.proxy.id);
  if (S.vault.accounts.some((x) => x !== a && String(x.proxy?.id) === id)) return false;
  const saved = S.vault.proxies?.find((p) => String(p.id) === id);
  return Boolean(saved) && !isOtherType(saved.type) && !(saved.others ?? []).length;
}

/** The next names a count create would use (the server decides for real, from the same rule). */
function previewNames(prefix, n) {
  const clean = isTestText(prefix) ? `TEST${prefix.slice(4)}` : prefix;
  const low = clean.toLowerCase();
  let at = 0;
  for (const p of S.snap?.profiles ?? []) {
    const name = p.name.toLowerCase();
    const rest = name.startsWith(low) ? name.slice(low.length) : '';
    if (/^\d{1,6}$/.test(rest)) at = Math.max(at, Number(rest));
  }
  const name = (i) => `${clean}${String(at + i).padStart(2, '0')}`;
  return n > 1 ? `${name(1)} … ${name(n)}` : name(1);
}

/** What the create dialog holds; kept while Cài đặt is open on top of it (owner: back to it with the typing intact). */
let Q = null;
const KEPT = new Map(); // typing left while the email key was missing, per opening: '' plain, else the row's emails
const newQ = (emails = []) => ({
  mode: emails.length ? 'list' : 'quick',
  // where "Theo email" takes its emails: 'new' (mailboxes made now), 'file', 'paste', 'mb'; null until first shown.
  // New mailboxes and given emails are never sent together (the server takes one kind a request).
  src: emails.length ? 'paste' : null,
  emails: emails.join('\n'), fileList: [], mb: new Set(), mbFilter: '', boxes: null, boxesErr: '', boxesBusy: false,
  count: 1, name: '', groupText: '', tabs: (S.config.startTabs ?? []).join('\n'), saveTabs: true,
  rowTabs: {}, file: null, fileErr: '', tags: null, busy: false,
  mailTag: '', domain: '', subOn: false, sub: '*', names: [], newTouched: false, more: false, // new mailboxes
  ask: null, // "Bỏ N email đã chọn?" before the other kind replaces what was chosen
  px: {}, // a proxy picked by hand: row key -> proxy id
  pw: newWay(), // how the proxies of the whole request are chosen
  pxMode: 'auto', mem: {}, // two or more profiles (owner 2026-12-04): 'auto' | 'batch' (the whole batch) | 'each' (one by one); what was entered in the other modes waits in mem
  pp: newPaste(), // the proxies pasted under "Tự gán"
});

const DLG = () => $('#dlg');
/** Take the dialog element for one of these screens (openDialog in app.js gives it back to the plain dialogs). */
function shell(screen, cls) {
  const dlg = DLG();
  popClose();
  dlg.className = `dialog q2 ${cls}`;
  dlg.style.width = '';
  dlg.dataset.screen = screen;
  delete dlg.dataset.src;
  delete dlg.dataset.px;
  dlg.oninput = dlg.onchange = dlg.onclick = dlg.onkeydown = dlg.onfocusout = dlg.ondragenter = dlg.ondragover = dlg.ondrop = dlg.ondragleave = null;
  dlg.setAttribute('aria-labelledby', 'q2-title');
  dlg.oncancel = (e) => {
    if (dlg.dataset.screen === 'create') { // Esc steps back once: the question, then the dialog
      if (Q?.ask) { e.preventDefault(); return answerAsk(false); }
      return;
    }
    if (dlg.dataset.screen !== 'settings') return;
    e.preventDefault(); // Esc steps back once
    if (SET.ask) return settingsAsk(null);
    leaveSettings(exitSettings);
  };
  dlg.onclose = () => {
    if (dlg.open) return; // a late close event of the screen this one replaced
    popClose();
    delete dlg.dataset.screen;
    if (Q) Q.pw.text = ''; // pasted logins do not outlive the dialog
    SET.resume = null; // closed without a key: the draft stays in KEPT for the next create, nothing reopens by itself
    SET.acc = null; // the logins of the proxies live in the page only while Cài đặt › Proxy is open
    if (SET.hash) {
      SET.hash = false;
      history.replaceState(null, '', S.tab === 'accounts' ? location.pathname : `#${S.tab}`);
    }
  };
  return dlg;
}
const isScreen = (name) => DLG().open && DLG().dataset.screen === name;
/** Closed with × or Esc while the email key is missing, the typing comes back at the next open (the person has to
 *  leave to enter the key). "Hủy" and a create that was sent drop it. */
function quickCreateDialog({ emails = [] } = {}) {
  if (Q?.keep && !Q.busy) KEPT.set(Q.key, withoutPaste(Q)); // one being sent is not a draft
  // Each opening gets back only its own draft: a create for given emails (a row, the selected rows) never carries
  // what was typed elsewhere, so nothing is ever sent unseen with them.
  const key = emails.join(',');
  const kept = KEPT.get(key);
  KEPT.delete(key);
  Q = kept ? Object.assign(kept, { keep: false, tags: null, boxes: null, boxesErr: '', boxesBusy: false, ask: null, pw: { ...kept.pw, text: '' }, pp: { ...newPaste(), first: kept.pp.first, added: kept.pp.added, jobs: kept.pp.jobs, keepResults: true } }) : Object.assign(newQ(emails), { key });
  renderCreate();
  if (!PXB.at) loadProxyBook().then(() => isScreen('create') && updateCreate());
  loadProxyCountries().then(() => isScreen('create') && updateCreate());
}

/** A two-line box never rests on half a line: a wheel or a drag settles on the nearest whole one. */
function wholeLines(box) {
  const style = getComputedStyle(box);
  const line = parseFloat(style.lineHeight);
  const top = Math.round(box.scrollTop / line) * line;
  if (line && Math.abs(top - box.scrollTop) > 0.5) box.scrollTop = top;
}

// ---- a list of the page's own under a box (no native datalist or select popup) ---------------------------------------
// One at a time, for the create dialog's Nhóm, Tag, domain boxes and proxy rows. The box keeps the focus; ↑↓ move, Enter takes,
// Esc closes the list only. Nhóm edited on the table shows the same options and rows (groupOptions, groupOptionHtml).
const NO_GROUP_NAME = 'Không nhóm';
/** What a group box offers for the text typed: no group, the groups that match, and a new one by that name. */
function groupMatches(text, groups) {
  const typed = String(text).trim();
  const low = typed.toLowerCase();
  const all = [{ id: '0', name: NO_GROUP_NAME }, ...(groups ?? []).filter((g) => String(g.id) !== '0')];
  const out = all.filter((g) => g.name.toLowerCase().includes(low));
  if (typed && !all.some((g) => g.name.toLowerCase() === low)) out.push({ isNew: true, name: typed });
  return out;
}
const makeHtml = (what, name) => `${icon('plus')}<span class="cut">Tạo ${what} «${esc(name)}»</span>`;
const groupOptionHtml = (g) => (g.isNew ? makeHtml('nhóm', g.name) : `<span class="cut">${esc(g.name)}</span>`);
const groupOptionClass = (g) => (g.isNew ? ' make' : String(g.id) === '0' ? ' none' : '');

const POP = { anchor: null, el: null, list: null, input: null, all: [], rows: [], at: -1, pick: null, within: '', minWidth: 0 };
function popClose() {
  if (!POP.el) return;
  POP.el.remove();
  POP.anchor.setAttribute('aria-expanded', 'false');
  POP.anchor.removeAttribute('aria-activedescendant');
  POP.anchor.removeAttribute('aria-controls');
  Object.assign(POP, { anchor: null, el: null, list: null, input: null, all: [], rows: [], at: -1, pick: null, within: '', minWidth: 0 });
}
const popRowHtml = (r, i) => `<div role="option" id="gp-opt-${i}" data-opt="${i}" class="gp-item${r.cls ?? ''}${r.off ? ' off' : ''}" aria-selected="false"${r.off ? ' aria-disabled="true"' : ''}${r.on ? ' aria-current="true"' : ''}>${r.html}</div>`;
function popFill(rows) {
  POP.rows = rows;
  POP.list.innerHTML = rows.length ? rows.map(popRowHtml).join('') : '<div class="gp-empty">Không có kết quả</div>';
}
/** rows: [{ value, html, cls, on, off, text }]; at: the row the keys start on, -1 none. filter: a box over the rows
 *  that keeps the focus (its words), within: the element the list must stay inside (it never covers the footer). */
function popOpen(anchor, rows, { pick, at = -1, label, cls = '', filter = '', within = '', minWidth = 0, extra = null }) {
  popClose();
  if (!rows.length) return;
  const el = document.createElement('div');
  el.className = `gp-pop ${cls}`;
  el.id = 'gp-pop';
  if (!filter) {
    el.setAttribute('role', 'listbox');
    el.setAttribute('aria-label', label);
  }
  el.innerHTML = `${filter ? `<input class="input gp-filter" id="gp-filter" type="search" role="combobox" aria-expanded="true" aria-controls="gp-rows" aria-autocomplete="list" aria-label="${esc(filter)}" placeholder="${esc(filter)}" autocomplete="off" spellcheck="false">` : ''}<div class="gp-rows" id="gp-rows" ${filter ? `role="listbox" aria-label="${esc(label)}"` : 'role="presentation"'}></div>`;
  DLG().append(el);
  Object.assign(POP, { anchor, el, list: $('#gp-rows', el), input: $('#gp-filter', el), all: rows, pick, at: -1, within, minWidth });
  popFill(rows);
  anchor.setAttribute('aria-expanded', 'true');
  anchor.setAttribute('aria-controls', filter ? 'gp-rows' : el.id);
  el.onmousedown = (e) => {
    if (e.target !== POP.input) e.preventDefault(); // the focus stays in the box
  };
  el.onclick = (e) => {
    e.stopPropagation();
    const hit = e.target.closest('[data-opt]');
    if (hit) popTake(Number(hit.dataset.opt));
  };
  if (POP.input) {
    POP.input.oninput = () => {
      const q = POP.input.value.trim().toLowerCase();
      popFill([...(extra ? extra(POP.input.value.trim()) : []), ...(q ? POP.all.filter((r) => (r.text ?? '').includes(q)) : POP.all)]);
      popPlace();
      popMark(q ? POP.rows.findIndex((r) => !r.off) : -1);
    };
    POP.input.focus({ preventScroll: true });
  }
  popPlace();
  popMark(at);
}
/** Under the box, or over it where there is more room; as wide as the box; inside `within` when one is given. */
function popPlace() {
  const { anchor, el } = POP;
  const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  const r = anchor.getBoundingClientRect();
  const lim = POP.within ? $(POP.within)?.getBoundingClientRect() : null;
  const wide = Math.max(r.width, POP.minWidth * z);
  const x = Math.max(lim ? lim.left + 4 : 0, Math.min(r.left, (lim ? lim.right : innerWidth) - wide - 8)); // a narrow box still gets a readable list
  el.style.width = `${wide / z}px`;
  const top = lim ? Math.max(lim.top, 0) + 4 : 12;
  const bottom = lim ? Math.min(lim.bottom, innerHeight) - 4 : innerHeight - 12;
  const want = Math.min(el.scrollHeight * z + 2, 344 * z);
  const below = bottom - r.bottom - (lim ? 8 : 0);
  const above = r.top - top - (lim ? 8 : 0);
  const up = below < want && above > below;
  let h = Math.min(want, up ? above : below);
  let y = up ? r.top - h - 4 : r.bottom + 4;
  // Below the box when it fits, above only when that side is roomier; never on the box itself: with little room on both sides the list is
  // short and scrolls (the footer's button stays visible: the list stays inside `within`).
  if (lim && h < Math.min(want, 150 * z)) {
    {
      const upSide = above > below;
      h = Math.max(96 * z, upSide ? above : below);
      y = upSide ? Math.max(top, r.top - h - 4) : r.bottom + 4;
      if (!upSide && y + h > bottom) h = Math.max(48 * z, bottom - y);
      if (upSide) h = Math.min(h, r.top - 4 - top);
    }
  }
  Object.assign(el.style, { left: `${x / z}px`, top: `${y / z}px`, maxHeight: `${h / z}px` });
}
function popMark(at) {
  POP.at = at;
  const owner = POP.input ?? POP.anchor;
  for (const [i, o] of [...POP.list.children].entries()) {
    o.classList.toggle('at', i === at);
    o.setAttribute('aria-selected', String(i === at));
  }
  if (at < 0) return owner.removeAttribute('aria-activedescendant');
  owner.setAttribute('aria-activedescendant', `gp-opt-${at}`);
  POP.list.children[at].scrollIntoView({ block: 'nearest' });
}
function popTake(i) {
  const row = POP.rows[i];
  if (row?.off) return; // marked, not to be taken
  const { pick } = POP;
  popClose();
  if (row) pick(row.value);
}
/** @returns {boolean} the key was the open list's */
function popKey(e) {
  if (!POP.el || e.target !== (POP.input ?? POP.anchor) || e.isComposing) return false;
  const n = POP.rows.length;
  const button = !POP.input && POP.anchor.tagName === 'BUTTON';
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const step = e.key === 'ArrowDown' ? 1 : -1;
    let i = POP.at < 0 ? (step > 0 ? -1 : n) : POP.at;
    for (let k = 0; k < n; k++) {
      i = (i + step + n) % n;
      if (!POP.rows[i].off) {
        popMark(i);
        break;
      }
    }
  } else if (button && (e.key === 'Home' || e.key === 'End')) popMark(e.key === 'Home' ? 0 : n - 1);
  else if (e.key === 'Enter' || (button && e.key === ' ')) POP.at < 0 ? popClose() : popTake(POP.at);
  else if (e.key === 'Escape') {
    const { anchor, input } = POP;
    popClose();
    if (input) anchor.focus({ preventScroll: true });
  } else if (e.key === 'Tab') return popClose(), false;
  else return false;
  e.preventDefault(); // Esc: the dialog stays
  e.stopPropagation();
  return true;
}

/** Nhóm: every choice when just opened; only what matches once typed. */
function openGroupList(input, typed) {
  const text = typed ? input.value.trim() : '';
  const options = groupMatches(text, S.snap?.groups);
  const now = input.value.trim().toLowerCase();
  const mine = (g) => !g.isNew && (String(g.id) === '0' ? !now : g.name.toLowerCase() === now);
  // Typed: Enter takes the group typed in full, else the new one. Just opened: the one chosen now.
  const at = text ? Math.max(options.findIndex((g) => g.name.toLowerCase() === text.toLowerCase()), options.findIndex((g) => g.isNew)) : options.findIndex(mine);
  popOpen(input, options.map((g) => ({ value: String(g.id) === '0' ? '' : g.name, html: groupOptionHtml(g), cls: groupOptionClass(g), on: mine(g) })), { label: 'Nhóm', at, pick: (v) => putText(input, v) });
}
/** The tag of the new mailboxes: none, one in use, or a new one. */
function openTagList(input, typed) {
  const text = typed ? input.value.trim() : '';
  const low = text.toLowerCase();
  const tags = Q.tags ?? [];
  const rows = [...(text ? [] : [{ value: '', html: '<span class="cut">Không gắn tag</span>', cls: ' none' }]),
    ...tags.filter((t) => t.toLowerCase().includes(low)).map((t) => ({ value: t, html: `<span class="cut">${esc(t)}</span>`, on: t === input.value.trim() })),
    ...(text && !tags.some((t) => t.toLowerCase() === low) ? [{ value: text, html: makeHtml('tag', text), cls: ' make' }] : [])];
  popOpen(input, rows, { label: 'Tag', at: text ? rows.length - 1 : -1, pick: (v) => putText(input, v) });
}
function putText(input, value) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  popClose(); // the input event above opened it again
}
const LISTS = { 'q2-group': openGroupList, 'q2-mk-tag': openTagList };

// A box that only picks (Tên miền, Tên miền phụ, "Chọn theo tag"): a button that opens the same list.
// The id is written out by the caller (dashboard-markup.test.js reads the ids from the markup strings).
const pickBox = (attrs) => `<button type="button" class="input cr-sel" ${attrs} role="combobox" aria-haspopup="listbox" aria-expanded="false"><span class="cut"></span>${icon('updown', 'cr-chev')}</button>`;
function drawPickBox(box, value, text) {
  box.dataset.value = value;
  const span = $('.cut', box);
  if (span.textContent !== text) span.textContent = text;
}
const warnText = (r) => `${r.name}${r.warn ? ' · cảnh báo' : ''}`;
const domainOptions = () => [['', 'Tự xoay vòng'], ...(MAILD.roots ?? []).map((r) => [r.name, warnText(r)])];
function subOptions() {
  const root = rootNow();
  return [['', 'Không dùng'], ['*', 'Ngẫu nhiên'], ...(root?.subs ?? []).map((d) => [d, d.slice(0, d.length - root.name.length - 1)])];
}
const freeTags = () => [...new Set((Q.boxes ?? []).filter((m) => !m.inVault && m.tag).map((m) => m.tag))].sort((a, b) => a.localeCompare(b));
/** What each picking box offers, and what taking a value does. Taking the value it already shows changes nothing. */
const PICKS = {
  'q2-domain': { label: 'Tên miền', options: domainOptions, take(v) {
    Object.assign(Q, { domain: v, sub: '*', newTouched: true });
    drawDomains();
  } },
  'q2-sub': { label: 'Tên miền phụ', options: subOptions, take(v) {
    Object.assign(Q, { subOn: Boolean(v), sub: v || '*', newTouched: true });
    drawDomains();
  } },
  // not a value: every free mailbox with the tag is chosen, and the box goes back to its label
  'q2-mb-tag': { label: 'Chọn theo tag', cls: 'cr-tags', options: () => freeTags().map((t) => [t, `${t} (${Q.boxes.filter((m) => !m.inVault && m.tag === t).length})`]), take(v) {
    for (const m of Q.boxes ?? []) if (!m.inVault && m.tag === v) Q.mb.add(m.email);
    drawMailboxes();
  } },
};
function openPickList(button) {
  const box = PICKS[button.id];
  const now = button.dataset.value ?? '';
  const options = box.options();
  const rows = options.map(([value, text]) => ({ value, html: `<span class="cut" title="${esc(text)}">${esc(text)}</span>`, on: value === now }));
  button.focus({ preventScroll: true });
  popOpen(button, rows, { label: box.label, cls: box.cls ?? '', at: Math.max(0, rows.findIndex((r) => r.on)), pick: (value) => {
    if (value === now && button.id !== 'q2-mb-tag') return;
    box.take(value);
    updateCreate();
  } });
}

// ---- the dialog ---------------------------------------------------------------------------------------------------
// Option A (owner 2026-12-04, out/ui-redesign/after-16/A-*.png): "Tạo nhanh" / "Theo email" beside the title; one
// column read from the top, the label left of its control; with emails, a column "Đã chọn" at the right that holds
// every email of the request. The proxy block is always on view (no extra screen, no pasted-list tab here).
const formRow = (label, body, forId = '', cls = '') => `<div class="q2-r ${cls}">${forId ? `<label class="q2-rlab" for="${forId}">${label}</label>` : `<span class="q2-rlab">${label}</span>`}<div class="q2-rc">${body}</div></div>`;
const stepper = () => `<span class="q2-step" id="q2-step"><button class="icon-btn" type="button" id="q2-dec" aria-label="Bớt một">${icon('minus')}</button><input id="q2-n" inputmode="numeric" autocomplete="off" aria-label="Số lượng"><button class="icon-btn" type="button" id="q2-inc" aria-label="Thêm một">${icon('plus')}</button></span>`;
const comboBox = (id, value, placeholder, max, extra = '') => `<div class="cr-combo"><input class="input" id="${id}" role="combobox" aria-expanded="false" aria-autocomplete="list" maxlength="${max}" autocomplete="off" spellcheck="false" placeholder="${placeholder}" value="${esc(value)}">${extra}${icon('updown', 'cr-chev')}</div>`;

// A name before @ the way the email system makes its own: a person's name, sometimes with digits.
const MAIL_FIRST = ['an', 'anh', 'binh', 'chi', 'dung', 'giang', 'hai', 'hoa', 'huy', 'khanh', 'lan', 'linh', 'minh', 'nam', 'ngoc', 'phuong', 'quang', 'thao', 'trang', 'tuan', 'vinh', 'daniel', 'david', 'emma', 'grace', 'james', 'laura', 'olivia', 'ryan', 'sarah'];
const MAIL_LAST = ['nguyen', 'tran', 'le', 'pham', 'hoang', 'phan', 'vu', 'vo', 'dang', 'bui', 'do', 'ngo', 'duong', 'dinh', 'brown', 'clark', 'miller', 'parker', 'scott', 'smith', 'taylor', 'walker', 'wilson'];
const randomInt = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
function randomMailName() {
  const [a, b] = [MAIL_FIRST[randomInt(MAIL_FIRST.length)], MAIL_LAST[randomInt(MAIL_LAST.length)]];
  const d = String(10 + randomInt(990));
  return [`${a}.${b}${d}`, `${a}${b}${d}`, `${a[0]}${b}${d}`, `${a}${d}.${b}`][randomInt(4)];
}
/** The name lines of the new mailboxes: as many as asked, the missing ones drawn at random, typed ones kept. */
function mailNames(n) {
  while (Q.names.length < n) Q.names.push(randomMailName());
  return Q.names.slice(0, n).map((x) => x.trim().toLowerCase());
}
const MAIL_NAME = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
const mailNameFault = (names) => (names.some((x) => x && (!MAIL_NAME.test(x) || x.includes('..'))) ? 'Tên email không hợp lệ' : new Set(names.filter(Boolean)).size < names.filter(Boolean).length ? 'Tên email bị trùng' : '');

/** Domains of the email system (read once; "Đọc lại" after a failure). */
const MAILD = { roots: null, error: '', loading: false };
function loadDomains() {
  if (MAILD.roots || MAILD.loading || !S.config.mail) return;
  MAILD.loading = true;
  MAILD.error = '';
  api('/api/mail/domains', undefined, { timeout: 30_000 })
    .then((r) => (MAILD.roots = r.roots), () => (MAILD.error = 'Chưa đọc được tên miền'))
    .finally(() => {
      MAILD.loading = false;
      if (!isScreen('create')) return;
      drawDomains();
      updateCreate();
    });
}
const rootNow = () => MAILD.roots?.find((r) => r.name === Q.domain) ?? null;
function drawDomains() {
  const box = $('#q2-domain');
  if (!box) return;
  if (MAILD.roots && Q.domain && !rootNow()) Q.domain = '';
  const root = rootNow();
  drawPickBox(box, Q.domain, root ? warnText(root) : 'Tự xoay vòng');
  const subs = $('#q2-sub');
  if (Q.sub !== '*' && !root?.subs.includes(Q.sub)) Q.sub = '*';
  lockButton(subs, root?.subs.length ? '' : root ? 'Không có tên miền phụ' : 'Chọn tên miền trước');
  const value = !subs.disabled && Q.subOn ? Q.sub : '';
  drawPickBox(subs, value, subOptions().find(([v]) => v === value)?.[1] ?? 'Không dùng');
  $('#q2-dom-msg').innerHTML = MAILD.error ? `<span class="err-text">${esc(MAILD.error)}</span><button class="link-btn" type="button" id="q2-dom-again">Đọc lại</button>` : '';
}

// A file of emails (owner 2026-12-04, «kéo file vào là tab chuyển sang chế độ đó … ấn vào đó thì mới show ra finder»):
// "Tải file" only shows the drop zone; the system's file window opens from the zone; a file dragged anywhere on the
// dialog switches to it.
const FILE_TYPES = /\.(xlsx|csv|txt)$/i;
const dropZone = () => `<button type="button" class="q2-drop" id="q2-drop" aria-describedby="q2-drop-msg">${icon('upload')}<span>Kéo file vào hoặc bấm chọn</span><span class="q2-drop-types"><span>.xlsx</span><span>.csv</span><span>.txt</span></span><span class="q2-drop-msg" id="q2-drop-msg" role="alert">${esc(Q.fileErr ?? '')}</span></button>`;
const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
function wireDrop(dlg) {
  dlg.ondragenter = dlg.ondragover = (e) => {
    if (!isScreen('create') || !hasFiles(e)) return;
    e.preventDefault(); // else the browser opens the file in place of the page
    e.dataTransfer.dropEffect = 'copy';
    // the zone is shown at once, unless that would drop what was chosen: that is asked when the file lands
    if (e.type === 'dragenter' && !switchCost('file')) goSource('file');
    $('#q2-drop', dlg)?.classList.add('over');
  };
  dlg.ondragleave = (e) => {
    if (!dlg.contains(e.relatedTarget)) $('#q2-drop', dlg)?.classList.remove('over');
  };
  dlg.ondrop = (e) => {
    if (!isScreen('create') || !hasFiles(e)) return;
    e.preventDefault();
    $('#q2-drop', dlg)?.classList.remove('over');
    const file = e.dataTransfer.files[0];
    goSource('file', '#q2-drop', () => readFile(file));
  };
}

// ---- where the emails come from ------------------------------------------------------------------------------------
const SOURCES = [['new', 'Email mới'], ['file', 'Tải file'], ['paste', 'Dán email'], ['mb', 'Hộp thư']];
const needsKey = (src) => src === 'new' || src === 'mb';
function sourceNow() {
  Q.src ??= S.config.mail ? 'new' : 'paste';
  return Q.src;
}
/** Emails given (not made now): pasted, from files, picked mailboxes. */
const givenCount = () => emailEntries(Q.emails).length + Q.fileList.length + Q.mb.size;
/** How many chosen emails going to this source would drop: new mailboxes and given emails never go together. */
function switchCost(src) {
  if (src === 'new') return givenCount();
  return Q.src === 'new' && Q.newTouched ? Q.count : 0;
}
function dropOtherKind(src) {
  if (src === 'new') Object.assign(Q, { emails: '', fileList: [], mb: new Set(), rowTabs: {}, file: null, fileErr: '' });
  else if (Q.src === 'new' && Q.newTouched) Object.assign(Q, { count: 1, names: [], newTouched: false, more: false });
  Q.px = {};
}
/** To "Theo email" at this source. Asks first when chosen emails would be dropped; then() runs once there. */
function goSource(src, focus, then) {
  if (needsKey(src) && !S.config.mail) return;
  if (Q.mode === 'list' && Q.src === src && !Q.ask) return void then?.();
  const n = switchCost(src);
  if (n) {
    popClose();
    Object.assign(Q, { ask: { n, src, focus, then, back: document.activeElement?.id } });
    updateCreate();
    $('#q2-ask-no')?.focus();
    return;
  }
  if (Q.src !== src) Q.px = {};
  Object.assign(Q, { mode: 'list', src, ask: null, fileErr: '' });
  renderCreate(focus);
  then?.();
}
function answerAsk(yes) {
  const ask = Q.ask;
  if (!ask) return;
  Q.ask = null;
  if (!yes) {
    updateCreate();
    return void (ask.back && $(`#${ask.back}`)?.focus());
  }
  dropOtherKind(ask.src);
  Object.assign(Q, { mode: 'list', src: ask.src, fileErr: '' });
  renderCreate(ask.focus);
  ask.then?.();
}

function sourceRows() {
  const src = sourceNow();
  const off = (id) => (needsKey(id) && !S.config.mail ? ' disabled title="Chưa có API key email"' : '');
  const pick = formRow('Email', `<div class="seg cr-src" role="group" aria-label="Nguồn email">${SOURCES.map(([id, text]) => `<button type="button" class="seg-btn" id="q2-s-${id}" data-q2-src="${id}" aria-pressed="${src === id}"${off(id)}>${text}</button>`).join('')}</div>${S.config.mail ? '' : '<div class="q2-nokey"><span class="q2-soon">Chưa có API key email</span><button class="btn btn-sm" type="button" id="q2-key-set">Mở Cài đặt</button></div>'}`);
  if (src === 'new') {
    return `${pick}<div class="mc">${formRow('Số lượng', stepper(), 'q2-n')}
      ${formRow('Tên miền', `${pickBox('id="q2-domain" data-q2-pick')}<span class="q2-under" id="q2-dom-msg"></span>`, 'q2-domain')}
      ${formRow('Tên miền phụ', pickBox('id="q2-sub" data-q2-pick'), 'q2-sub')}
      </div><div class="mc"><div class="q2-r cr-names"><div class="q2-rlab cr-nl"><label for="q2-names">Tên email</label><button class="icon-btn" type="button" id="q2-reroll" aria-label="Đổi tên khác" title="Đổi tên khác">${icon('refresh')}</button></div><div class="q2-rc"><textarea class="input textarea" id="q2-names" rows="${Math.min(8, Math.max(1, Q.count))}" spellcheck="false" autocomplete="off"></textarea></div></div></div>`;
  }
  if (src === 'file') return `${pick}<div class="mc">${formRow('File', `${dropZone()}<input type="file" id="q2-file" accept=".xlsx,.csv,.txt" tabindex="-1" hidden><div class="q2-meta" id="q2-em-meta" role="status"></div>`)}</div>`;
  if (src === 'paste') return `${pick}<div class="mc">${formRow('Email', '<textarea class="input textarea ph-sans" id="q2-emails" rows="6" spellcheck="false" placeholder="Mỗi dòng một email"></textarea>', 'q2-emails')}</div>`;
  return `${pick}<div class="mc">${formRow('Hộp thư', `<div class="q2-mbp" id="q2-mbp">
      <div class="q2-tools"><input class="input" id="q2-mb-q" type="search" placeholder="Lọc email" aria-label="Lọc hộp thư" autocomplete="off" value="${esc(Q.mbFilter)}">
        ${pickBox('id="q2-mb-tag" data-q2-pick aria-label="Chọn theo tag"')}
        <button class="btn" type="button" id="q2-mb-all">Chọn tất cả</button></div>
      <ul id="q2-mb-list" aria-label="Hộp thư"></ul></div>`)}</div>`;
}

/** More than six new mailboxes: Tag and Trang mở fold away, so the dialog gets no taller; what they hold is said. */
const folded = () => Q.mode === 'list' && Q.src === 'new' && Q.count > 6 && !Q.more;
function sharedRows() {
  const tag = Q.mode === 'list' && Q.src === 'new' ? formRow('Tag', comboBox('q2-mk-tag', Q.mailTag, 'Không bắt buộc', 40), 'q2-mk-tag') : '';
  const group = formRow('Nhóm', comboBox('q2-group', Q.groupText, NO_GROUP_NAME, 50, '<span class="q2-new" id="q2-gnew" hidden>Nhóm mới</span>'), 'q2-group');
  if (folded()) {
    const n = tabLines().length;
    return `<div class="mc">${group}${formRow('', `<div class="cr-fold"><button class="btn" type="button" id="q2-more-tag" title="${esc(Q.mailTag)}">Tag${Q.mailTag.trim() ? `: <span class="cut">${esc(Q.mailTag.trim())}</span>` : ''}</button><button class="btn" type="button" id="q2-more-tabs">Trang mở${n ? ` · ${n}` : ''}</button></div>`)}</div>`;
  }
  return `${Q.mode === 'list' ? `<div class="mc">${tag}${group}</div>` : ''}${tabsPanel()}`;
}
/** "Trang mở" (owner 2026-12-04, «UI này vẫn còn xấu quá»): a panel of its own, the title and the switch on one line,
 *  the box under them across the panel. */
const tabsPanel = () => `<div class="mc q2-tp"><div class="q2-r"><label class="q2-rlab" for="q2-tabs">Trang mở</label><div class="q2-rc"><textarea class="input textarea ph-sans" id="q2-tabs" rows="1" spellcheck="false" placeholder="Mặc định: trang AdsPower"></textarea></div></div>
    <div class="q2-r q2-tp-row"><span class="q2-rlab">Nhớ cho lần sau</span><div class="q2-rc"><span class="q2-tp-n sr-only" id="q2-tabs-n" role="status"></span><label class="check inline q2-tp-save"><input type="checkbox" id="q2-tabs-save" ${Q.saveTabs ? 'checked' : ''} aria-label="Nhớ trang mở cho lần sau"></label></div></div></div>`;

function renderCreate(focus) {
  const scroll = isScreen('create') ? $('#q2-pk', DLG())?.scrollTop : 0;
  const dlg = shell('create', 'q2-create');
  const list = Q.mode === 'list';
  dlg.dataset.src = list ? sourceNow() : 'quick';
  dlg.dataset.pxAt = list ? 'pick' : 'form'; // by email the block is in the right column, under the list
  const quick = () => `<div class="mc">${formRow('Số lượng', stepper(), 'q2-n')}
    ${formRow('<span id="q2-name-l">Tên profile</span>', `<input class="input" id="q2-name" maxlength="100" autocomplete="off" spellcheck="false" placeholder="Không bắt buộc" value="${esc(Q.name)}"><span id="q2-name-pv" class="q2-under mono"></span>`, 'q2-name')}
    ${formRow('Nhóm', comboBox('q2-group', Q.groupText, NO_GROUP_NAME, 50, '<span class="q2-new" id="q2-gnew" hidden>Nhóm mới</span>'), 'q2-group')}</div>`;
  dlg.innerHTML = `
    <div class="q2-head"><div class="cr-title"><h2 id="q2-title">Tạo profile</h2>
      <div class="seg" id="q2-modes" role="group" aria-label="Cách tạo">${[['quick', 'Tạo nhanh'], ['list', 'Theo email']].map(([id, text]) => `<button type="button" class="seg-btn" id="q2-m-${id}" data-q2-mode="${id}" aria-pressed="${Q.mode === id}">${text}</button>`).join('')}</div></div>
      <div class="q2-head-r">
        <button class="icon-btn" type="button" id="q2-to-set" aria-label="Cài đặt" title="Cài đặt">${gearIcon()}</button>
        <button class="icon-btn" type="button" data-close aria-label="Đóng">${icon('close')}</button></div></div>
    <div class="q2-body">
      <div class="cr-wrap"><div class="cr-form">${list ? sourceRows() + sharedRows() : quick()}${!list ? proxyBlock() : ''}${list ? '' : tabsPanel()}</div>
        ${list ? `<section class="cr-pick" aria-labelledby="q2-pk-h"><div class="cr-pick-in"><h3 id="q2-pk-h">Đã chọn <b id="q2-pk-n">0</b></h3><ul class="cr-pk" id="q2-pk"></ul>${proxyBlock()}</div></section>` : ''}</div>
    </div>
    <div class="q2-foot" id="q2-foot"></div>`;
  if ($('#q2-emails', dlg)) $('#q2-emails', dlg).value = Q.emails;
  $('#pw-text', dlg).value = Q.pw.text;
  if ($('#q2-names', dlg)) {
    mailNames(Q.count);
    $('#q2-names', dlg).value = Q.names.slice(0, Q.count).join('\n');
    loadDomains();
    drawDomains();
    loadTags();
  }
  const tabs = $('#q2-tabs', dlg);
  if (tabs) {
    tabs.value = Q.tabs;
    tabs.onscrollend = () => wholeLines(tabs);
  }
  wireCreate(dlg);
  if (!dlg.open) dlg.showModal(); // first: the footer is drawn only on an open dialog, and must not wait for any read
  drawMailboxes();
  updateCreate();
  if (scroll && $('#q2-pk', dlg)) $('#q2-pk', dlg).scrollTop = scroll;
  const to = (focus && $(focus, dlg)) || (!focus && $('#q2-n', dlg)) || $('[data-q2-src][aria-pressed="true"]', dlg) || $('[data-q2-mode][aria-pressed="true"]', dlg);
  to.focus({ preventScroll: true });
  if (list && Q.src === 'mb' && !Q.boxes && !Q.boxesErr) readBoxes();
}

/** From a create with no email key to Cài đặt › Hệ thống: the draft waits in KEPT; a saved key reopens it. */
function openKeySettings() {
  const { key } = Q;
  KEPT.set(key, withoutPaste(Q));
  Q = null;
  openSettings('system', false);
  SET.resume = key;
}
/** The key is in: back to the create that asked for it. false when none is waiting. */
function resumeCreate() {
  if (SET.resume === null || !S.config.mail || !isScreen('settings')) return false;
  const key = SET.resume;
  SET.resume = null;
  quickCreateDialog({ emails: key ? key.split(',') : [] });
  return true;
}

/** Tags already used in the email system, offered for a new mailbox (read once per dialog). */
function loadTags() {
  if (Q.tags || !S.config.mail) return;
  Q.tags = [];
  const q = Q;
  api('/api/mailboxes').then((r) => (q.tags = [...new Set(r.mailboxes.map((m) => m.tag).filter(Boolean))].sort((a, b) => a.localeCompare(b))), () => {});
}

const tabLines = () => [...new Set(Q.tabs.split(/[\r\n]+/).map((u) => u.trim()).filter(Boolean))];
const MAX_ENTRIES = 500; // the server's limit of pasted entries
/** The given emails as they are sent: pasted entries, then the files', then the picked mailboxes. */
function givenEntries() {
  return [...emailEntries(Q.emails).map((raw, at) => ({ raw, from: 'paste', at })),
    ...Q.fileList.map((raw, at) => ({ raw, from: 'file', at })),
    ...[...Q.mb].map((raw) => ({ raw, from: 'mb', at: raw }))];
}

/** The group typed: none, one that exists (any case), or a new name. */
function groupChoice() {
  const text = Q.groupText.trim();
  if (!text) return { id: '0' };
  const hit = (S.snap?.groups ?? []).find((g) => g.name.toLowerCase() === text.toLowerCase());
  return hit ? { id: String(hit.id) } : { isNew: true, name: text };
}

/** One row per profile to be made, for the proxy choice: the key its pick is kept under, what it is called. */
function proxySlots(p) {
  if (p.typed) return p.make.map((e) => ({ key: e, label: e, test: isTestText(e) }));
  if (!(p.n >= 1 && p.n <= (S.config.maxCreate ?? 50))) return [];
  return Array.from({ length: p.n }, (_, i) => {
    const mail = p.mk ? p.names[i] : '';
    const label = p.mk ? (mail ? `${mail}${Q.domain ? `@${Q.domain}` : ''}` : `Email ${i + 1}`) : p.name ? (p.n > 1 ? `${p.name} · ${i + 1}` : p.name) : `Profile ${i + 1}`;
    return { key: `#${i}`, label, test: p.mk ? isTestText(mail) : testName(p.name, p.n) };
  });
}
/** Unused proxies a new profile of this kind may be given by hand. */
const freeRows = (test) => bookRows().filter((x) => x.test === test && !x.needsChange && x.usedBy === 0 && !x.otherType && x.country && !x.unsupported && !downWord(x));
/** The picks by hand that still hold: a free proxy of the row's kind, each once. Anything else falls back to automatic. */
function handPicks(slots) {
  const used = new Set();
  const out = new Map();
  for (const slot of slots) {
    const id = Q.px[slot.key];
    if (!id || used.has(id) || !freeRows(slot.test).some((x) => String(x.proxyId) === id)) continue;
    used.add(id);
    out.set(slot.key, id);
  }
  return out;
}
/** The picks that go with the request: those by hand, then under "Tự gán" the proxies just added, row by row. */
function liveProxyPicks(slots) {
  const out = handPicks(slots);
  if (Q.pw.way !== 'auto' || !Q.pp.first.length) return out;
  const used = new Set(out.values());
  for (const slot of slots) {
    if (out.has(slot.key)) continue;
    const id = Q.pp.first.find((x) => !used.has(x) && freeRows(slot.test).some((r) => String(r.proxyId) === x));
    if (!id) continue;
    used.add(id);
    out.set(slot.key, id);
  }
  return out;
}

/** What "Tạo" would do now, and the one reason it cannot (<= 6 words, also the button's title). */
function createPlan() {
  const max = S.config.maxCreate ?? 50;
  const maxTabs = S.config.maxTabs ?? 20;
  const list = Q.mode === 'list';
  const mk = list && Q.src === 'new';
  const given = list && !mk ? givenEntries() : [];
  const entries = given.map((x) => x.raw);
  const items = classifyEntries(entries).map((x, i) => ({ ...x, from: given[i].from, at: given[i].at }));
  const typed = list && !mk && (Q.emails.trim() !== '' || Q.fileList.length > 0 || Q.mb.size > 0);
  const byEmail = typed && items.length > 0;
  const noEmail = !typed;
  const empty = list && !mk && !typed; // the list way with nothing in it yet
  const make = items.filter((x) => x.goes).map((x) => x.email);
  const link = items.filter((x) => x.kind === 'link').length;
  const count = Number(Q.count);
  const n = typed ? make.length : empty ? 0 : count;
  const linkOnly = typed && !n && link > 0;
  const name = !list ? Q.name.trim() : '';
  const names = mk && count >= 1 && count <= max ? mailNames(count) : [];
  const test = typed ? make.filter(isTestText).length : mk ? names.filter(isTestText).length : testName(name, n) ? n : 0;
  const group = groupChoice();
  const tabs = tabLines();
  const lim = knownLimit(S.config.planLimit, S.snap?.profiles.length ?? 0);
  const slots = lim == null ? Infinity : Math.max(0, lim - (S.snap?.profiles.length ?? 0));
  const sending = pasteSend();
  // Lines waiting in the box under "Tự gán" go with the request as a pasted list: they first, then free proxies.
  const pasted = !sending.why && sending.n > 0;
  const way = pasted ? 'list' : Q.pw.way;
  const tagged = way === 'tag' ? Q.pw.tag : '';
  const lines = pasted ? sending.n : 0; // the way of this dialog is auto or tag; "list" only when lines wait in the box
  const byWay = way !== 'auto' || Q.pp.first.length > 0; // rows are looked at one by one
  const slotRows = byWay ? proxySlots({ typed, make, n, mk, names, name }) : [];
  const picks = byWay ? liveProxyPicks(slotRows) : new Map();
  const picked = new Set(picks.values());
  const unpicked = (test) => freeRows(test).filter((x) => !picked.has(String(x.proxyId)) && (!tagged || x.tags.includes(tagged))).length;
  const realFree = freeProxies(false) == null || !byWay ? freeProxies(false) : unpicked(false);
  const testFree = byWay ? unpicked(true) : freeProxies(true);
  // A vault email that holds a saved proxy no other profile uses keeps it: it needs no further unused one. By tag only
  // when that proxy carries the tag; a pasted list goes to every row first.
  const own = typed && way !== 'list' ? make.filter((e) => !picks.has(e) && keepsOwnProxy(e) && (!tagged || ownTags(e).includes(tagged))) : [];
  const ownTest = own.filter(isTestText).length;
  const handTest = slotRows.filter((x) => x.test && picks.has(x.key)).length;
  const hand = picks.size;
  const short = !(n > 0) || realFree == null || (way === 'tag' && !tagged) ? 0
    : way === 'list' ? Math.max(0, n - hand - lines - ((test === n ? testFree : realFree) ?? 0))
      : Math.max(0, n - test - (hand - handTest) - (own.length - ownTest) - realFree) + Math.max(0, test - handTest - ownTest - (testFree ?? 0));
  // Said apart from the shortage: unused proxies left out only because their country has no language list.
  const idle = short ? bookRows().filter((x) => !x.needsChange && x.usedBy === 0 && (x.test ? test > 0 : n > test)) : [];
  const unsupported = idle.filter((x) => !x.otherType && x.unsupported).length;
  const other = idle.filter((x) => x.otherType).length;
  const makes = !linkOnly;
  // A read that failed is not "still reading": say it and offer to read again.
  const down = S.vaultError && !S.vault ? 'Không đọc được kho tài khoản' : PXC.error && !PXC.map && !(PXB.on && PXB.proxies) ? 'Chưa đọc được proxy' : '';
  const reload = Boolean(down) && (byEmail || n > 0);
  let why = '';
  let shown = '';
  if (empty) why = 'Chưa có email';
  else if (typed && !n && !link) why = shown = 'Không có email cần tạo';
  else if (entries.length > MAX_ENTRIES) why = shown = `Tối đa ${MAX_ENTRIES} dòng`;
  else if (typed && n > max) why = shown = `Tối đa ${max} email`;
  else if (!typed && (!Number.isInteger(count) || count < 1 || count > max)) why = shown = `Số lượng từ 1 đến ${max}`;
  else if (name.includes('@')) why = shown = 'Tên không chứa @';
  else if (makes && group.isNew && !PXB.on) why = shown = 'Chưa tạo được nhóm mới';
  else if (tabs.some((u) => !/^https?:\/\/\S+$/i.test(u) || u.length > 2000)) why = shown = 'Trang mở phải là https://';
  else if (tabs.some((u) => EmailFile.tabSecret(u))) why = shown = 'Trang mở chứa mật khẩu, khóa';
  else if (tabs.length > maxTabs) why = shown = `Tối đa ${maxTabs} trang mở`;
  else if (mk && !S.config.mail) why = shown = 'Chưa có API key email';
  else if (mk && mailNameFault(names)) why = shown = mailNameFault(names);
  else if (reload) why = shown = down;
  else if (byEmail && !S.vault) why = 'Đang chuẩn bị'; // which emails already have a profile is not known yet
  else if (makes && lim == null) why = shown = 'Hạn mức gói đang sai';
  else if (makes && n > slots) why = shown = `Gói chỉ còn ${slots} chỗ`;
  else if (makes && n > 0 && way === 'tag' && !tagged) why = shown = 'Chọn tag proxy';
  else if (makes && n > 0 && way === 'list' && (!lines || lines > PXB.maxLines)) why = shown = pasteRefusal(sending.text);
  else if (makes && n > 0 && Q.pw.way === 'auto' && sending.why) why = shown = sending.why;
  else if (makes && n > 0 && Q.pw.way === 'auto' && sending.wait) why = sending.wait;
  else if (makes && n > 0 && Q.pw.way === 'auto' && Q.pp.adding) why = shown = 'Đang thêm proxy';
  else if (makes && n > 0 && Q.pw.way === 'auto' && pasteMeasuring()) why = shown = 'Đang kiểm proxy';
  else if (short) why = tagged ? `Thiếu ${short} proxy tag này` : `Thiếu ${short} proxy trống`;
  return { entries, items, typed, byEmail, noEmail, mk, make, link, linkOnly, n, name, names, group, tabs, why, shown, pasted: pasted ? sending : null, short, unsupported, other, reload: reload && why === down };
}

// ---- "Đã chọn": every email of the request, one line each ----------------------------------------------------------
/** The word of a line: it will be new, it has a profile already, or it is left out. The whole reason is in its title. */
const pickWord = (x) => (x.goes ? 'Mới' : x.kind === 'has' || x.kind === 'link' ? 'Đã có' : 'Bỏ');
function pickedRows(p) {
  if (!p.mk) return p.items.map((x) => ({ key: `${x.from}:${x.at}`, label: x.label, goes: x.goes, word: pickWord(x), tip: x.text, tone: x.goes ? '' : x.kind === 'has' || x.kind === 'link' ? 'has' : x.kind === 'bad' ? 'bad' : 'out', lock: '' }));
  const seen = new Set();
  return p.names.map((n, i) => {
    const wrong = n && (!MAIL_NAME.test(n) || n.includes('..')) ? 'Tên email không hợp lệ' : n && seen.has(n) ? 'Tên email bị trùng' : '';
    seen.add(n);
    return { key: `new:${i}`, label: Q.domain ? `${n || 'ten'}@${Q.domain}` : n || 'Tên hộp thư', goes: !wrong, word: wrong ? 'Bỏ' : 'Mới', tip: wrong, tone: wrong ? 'bad' : '', lock: p.names.length > 1 ? '' : 'Ít nhất 1 email' };
  });
}
let PICKROWS = [];
function drawPicked(p) {
  const box = $('#q2-pk');
  if (!box) { PICKROWS = []; return; } // quick create: no list of what was chosen, so no × in the proxy rows
  const rows = pickedRows(p);
  PICKROWS = rows;
  $('#q2-pk-n').textContent = rows.filter((x) => x.goes).length;
  const html = rows.length ? rows.map((x) => `<li class="${x.tone}" title="${esc([x.label, x.tip].filter(Boolean).join(' · '))}"><span class="e">${addressHtml(x.label)}</span><span class="st">${x.word}</span><button type="button" class="icon-btn" data-q2-drop="${esc(x.key)}" aria-label="${esc(`Bỏ ${x.label}`)}" ${x.lock ? `disabled title="${x.lock}"` : 'title="Bỏ dòng"'}>${icon('close')}</button></li>`).join('')
    : '<li class="none">Chưa chọn email nào</li>';
  if (box.q2Html !== html) box.innerHTML = box.q2Html = html;
  const meta = $('#q2-em-meta');
  if (meta) meta.innerHTML = Q.file ? `<span class="q2-fname" title="${esc(Q.file.tip)}">${icon('report')}<span>${esc(Q.file.name ?? 'File')}</span></span><span class="q2-fcount">${esc(Q.file.text)}</span>${Q.file.more ? `<span class="err-text">${esc(Q.file.more)}</span>` : ''}` : '';
}
/** An address of a line: it may wrap before "@", the domain moving down whole; nothing of it is cut. */
function addressHtml(label) {
  const at = label.lastIndexOf('@');
  return at > 0 ? `${esc(label.slice(0, at))}<span class="dom">${esc(label.slice(at))}</span>` : esc(label);
}
const USE_MAX_LINES = 4;
/** A short list does not stretch down the column. */
function drawUse(p) {
  const col = $('#q2-pk')?.parentElement;
  col?.classList.toggle('short', pickedRows(p).length <= USE_MAX_LINES);
}

/** × on a line: that email leaves the request. */
function dropPicked(key) {
  const [from, ...rest] = key.split(':');
  const at = rest.join(':');
  const index = $$('[data-q2-drop]').findIndex((b) => b.dataset.q2Drop === key);
  if (from === 'mb') Q.mb.delete(at);
  else if (from === 'file') Q.fileList.splice(Number(at), 1);
  else if (from === 'paste') Q.emails = emailEntries(Q.emails).filter((_, i) => i !== Number(at)).join('\n');
  else {
    if (Q.count <= 1) return;
    const i = Number(at);
    Q.names.splice(i, 1);
    Q.count -= 1;
    Q.newTouched = true;
    // the picks of the rows below move up with their names
    Q.px = Object.fromEntries(Object.entries(Q.px).flatMap(([k, v]) => {
      const n = /^#(\d+)$/.exec(k)?.[1];
      return n === undefined || Number(n) < i ? [[k, v]] : Number(n) === i ? [] : [[`#${Number(n) - 1}`, v]];
    }));
  }
  if (!Q.fileList.length) Q.file = null;
  renderCreate('[data-q2-src][aria-pressed="true"]');
  const left = $$('[data-q2-drop]:not(:disabled)');
  left[Math.min(index, left.length - 1)]?.focus();
}

/** A button that is off always says why (<= 6 words). */
function lockButton(b, why) {
  b.disabled = Boolean(why);
  if (why) b.title = why;
  else b.removeAttribute('title');
}

const FROM_WORD = { new: 'mới', file: 'từ file', paste: 'dán', mb: 'hộp thư' };
function footHtml(p, slots) {
  const dot = '<span aria-hidden="true">·</span>';
  const parts = Q.mode !== 'list' || p.linkOnly ? [] : p.mk ? [`${p.n} mới`]
    : Object.entries(FROM_WORD).map(([from, word]) => [p.items.filter((x) => x.goes && x.from === from).length, word]).filter(([n]) => n).map(([n, word]) => `${n} ${word}`);
  if (p.link && !p.linkOnly) parts.push(`gắn ${p.link}`);
  const tail = p.short ? `${p.unsupported ? `${dot}<span class="err-text">${p.unsupported} proxy nước chưa hỗ trợ</span>` : ''}${p.other ? `${dot}<span class="err-text">${p.other} proxy khác HTTP và SOCKS5</span>` : ''}`
    : '';
  const sum = p.linkOnly ? `<span>Sẽ gắn <b>${p.link}</b> email · không tạo mới</span>` : p.n ? `<span>Sẽ tạo <b>${esc(p.n)}</b> profile</span>${parts.map((x) => `${dot}<span class="cr-part">${x}</span>`).join('')}${tail}` : '';
  const label = p.linkOnly ? `Gắn ${p.link} email` : p.n > 1 ? `Tạo ${p.n} profile` : 'Tạo profile';
  // Why "Tạo" is off, beside the button (<= 6 words).
  const reason = p.shown ? `<span class="err-text q2-reason" role="status">${esc(p.shown)}</span>` : p.why && !Q.busy && !p.short ? `<span class="q2-why q2-reason" role="status">${esc(p.why)}</span>` : '';
  return `<div class="q2-sum" role="status">${sum}${p.reload ? '<button class="btn btn-sm att" type="button" id="q2-reload">Đọc lại</button>' : ''}</div>
    <div class="q2-acts">${reason}<button class="btn" type="button" id="q2-cancel" data-close>Hủy</button><button class="btn btn-primary" type="button" id="q2-go" ${p.why || Q.busy ? `disabled title="${esc(Q.busy ? 'Đang gửi' : p.why)}"${p.short && !Q.busy ? ' aria-describedby="q2-px-warn-t"' : ''}` : ''}>${Q.busy ? 'Đang gửi…' : esc(label)}</button></div>`;
}

function updateCreate() {
  const dlg = DLG();
  if (!isScreen('create')) return;
  const p = createPlan();
  const max = S.config.maxCreate ?? 50;
  Q.keep = !S.config.mail;
  const num = $('#q2-n', dlg);
  if (num) {
    if (document.activeElement !== num) num.value = Q.count;
    lockButton($('#q2-dec', dlg), Q.count <= 1 ? 'Ít nhất 1' : '');
    lockButton($('#q2-inc', dlg), Q.count >= max ? `Tối đa ${max}` : '');
  }
  drawPicked(p);
  if ($('#q2-name', dlg)) {
    $('#q2-name-l', dlg).textContent = Q.count > 1 ? 'Tiền tố tên' : 'Tên profile';
    $('#q2-name-pv', dlg).innerHTML = p.name.includes('@') ? '<span class="err-text">Không chứa @</span>' : p.name && Q.count > 1 ? esc(previewNames(p.name, Q.count)) : '';
  }
  $('#q2-gnew', dlg).hidden = !p.group.isNew;
  const tabsSaid = $('#q2-tabs-n', dlg);
  const rowOwn = p.make.filter((e) => Q.rowTabs[e]).length;
  if (tabsSaid) tabsSaid.textContent = [p.tabs.length ? `${p.tabs.length} trang` : '', p.typed && rowOwn ? `${rowOwn} email có trang riêng` : ''].filter(Boolean).join(' · ');
  const slots = p.linkOnly ? [] : proxySlots(p);
  if (slots.length <= 1 && Q.pw.way !== 'auto') { // one profile has nothing to share out by tag
    Q.pw.way = 'auto';
    return updateCreate();
  }
  drawProxyBlock(slots);
  const foot = $('#q2-foot', dlg);
  const held = foot.contains(document.activeElement) ? document.activeElement.id : null;
  foot.classList.toggle('ask', Boolean(Q.ask));
  $('.cr-wrap', dlg).inert = Boolean(Q.ask);
  foot.innerHTML = Q.ask
    ? `<div class="q2-sum" role="alert">Bỏ ${Q.ask.n} email đã chọn?</div><div class="q2-acts"><button class="btn" type="button" id="q2-ask-no">Giữ</button><button class="btn btn-primary" type="button" id="q2-ask-yes">Bỏ</button></div>`
    : footHtml(p, slots);
  if (held) $(`#${held}`, foot)?.focus();
  fitCreate();
  drawUse(p);
}

/** The dialog never grows past its height: with new mailboxes the name lines give way and scroll. */
function fitCreate() {
  const names = $('#q2-names');
  if (!names) return;
  const body = names.closest('.q2-body');
  names.style.maxHeight = '';
  const over = body.scrollHeight - body.clientHeight;
  // whole lines (22 px each, 18 px of padding and border), three at least
  if (over > 2) names.style.maxHeight = `${18 + 22 * Math.max(3, Math.floor((names.offsetHeight - over - 18) / 22))}px`;
}

// ---- proxies of the whole request (owner 2026-12-04: «proxy cũng nên cho thao tác hàng loạt chứ đừng để chọn tay»):
// one choice for all, "Tự gán" (the default), "Theo tag" or "Dán danh sách". "Tạo profile" and the table's "Đổi
// proxy" draw the same block. One profile at a time is the exception, folded under it.
const WAY_NAMES = [['auto', 'Tự gán'], ['tag', 'Theo tag'], ['list', 'Dán danh sách']];
const newWay = () => ({ way: 'auto', tag: '', text: '' });
const wayWords = (w) => (w.way === 'tag' ? (w.tag ? `Theo tag ${w.tag}` : 'Theo tag') : w.way === 'list' ? `Dán ${pastedLines(w.text)} dòng` : 'Tự gán');
const freeCount = (test, tag = '') => freeRows(test).filter((x) => !tag || x.tags.includes(tag)).length;
const ownTags = (email) => {
  const id = S.vault?.accounts.find((a) => a.email === email)?.proxy?.id;
  return bookRows().find((x) => String(x.proxyId) === String(id))?.tags ?? [];
};
/** What a pasted line goes to, without its login: "host:port". Only a preview; the server reads the lines itself. */
function lineAddress(line) {
  const rest = line.trim().replace(/^[a-z0-9+.-]+:\/\//i, '').replace(/\/$/, '');
  const host = String.raw`(\[[0-9a-f:.]+\]|[a-z0-9_-]+(?:\.[a-z0-9_-]+)+)`;
  const front = new RegExp(`^${host}:(\\d{1,5})(?::|$)`, 'i').exec(rest); // host:port[:user:pass]
  const back = front ? null : new RegExp(`@${host}:(\\d{1,5})$`, 'i').exec(rest); // user:pass@host:port
  const found = front ?? back;
  return found ? `${found[1]}:${found[2]}` : 'Dòng dán'; // neither form: nothing of the line is shown
}
const textLines = (text) => text.split(/\r\n|\r|\n/).filter((l) => l.trim());
/**
 * The line under the choice. rows: the profiles that need a proxy, [{test}]; change: the table's "Đổi proxy", where a
 * profile without a line keeps its proxy (a new one takes a free proxy). -> {text, bad}
 */
function wayNote(w, rows, { change = false } = {}) {
  const test = rows.length > 0 && rows.every((r) => r.test);
  return { ...wayWordsUnder(w, rows, change), test };
}
function wayWordsUnder(w, rows, change) {
  if (!PXB.proxies) return { text: PXB.on ? 'Đang tải' : '', bad: false };
  const n = rows.length;
  const tests = rows.filter((r) => r.test).length;
  const short = (tag) => Math.max(0, n - tests - freeCount(false, tag)) + Math.max(0, tests - freeCount(true, tag));
  const free = (tag) => (n > tests || !n ? freeCount(false, tag) : 0) + (tests ? freeCount(true, tag) : 0); // TEST rows: the test pool
  if (w.way === 'tag') {
    if (!w.tag) return { text: PXB.tags.length ? 'Chọn một tag' : 'Chưa có tag nào', bad: false };
    const s = short(w.tag);
    return s ? { text: `Thiếu ${s} proxy tag này`, bad: true } : { text: `Cần ${n} · còn ${free(w.tag)}`, bad: false };
  }
  if (w.way === 'list') {
    const lines = pastedLines(w.text);
    if (!lines) return { text: 'Mỗi dòng một proxy', bad: false };
    if (lines > PXB.maxLines) return { text: `Tối đa ${PXB.maxLines} dòng`, bad: true };
    if (lines > n) return { text: `Dư ${lines - n} dòng: chỉ lưu`, bad: false };
    if (lines === n) return { text: `${lines} dòng · ${n} profile`, bad: false };
    if (change) return { text: `Thiếu ${n - lines} dòng: giữ nguyên`, bad: false };
    const s = Math.max(0, n - lines - free(''));
    return s ? { text: `Thiếu ${s} proxy trống`, bad: true } : { text: `Thiếu ${n - lines} dòng: tự gán`, bad: false };
  }
  const s = short('');
  return s ? { text: `Thiếu ${s} proxy trống`, bad: true } : { text: `Còn ${free('')} proxy trống`, bad: false };
}
/** Draw the choice into host (the table's "Đổi proxy"; the create dialog has its own block). note.test: every row is a TEST one, so the tags count test proxies. The box is built again only when the way or the tags change: typing is never redrawn. */
function drawProxyWay(host, w, note) {
  const key = JSON.stringify([w.way, w.way === 'tag' ? PXB.tags : '', PXB.on]);
  if (host.pwKey !== key) {
    const held = host.contains(document.activeElement) ? document.activeElement.id : '';
    host.pwKey = key;
    const off = (id) => (!PXB.on && id !== 'auto' ? `disabled title="${PXB_OFF}"` : '');
    const body = w.way === 'tag' ? `<div class="q2-r"><span class="q2-rlab">Tag</span><div class="q2-rc"><div class="pw-tags" role="group" aria-label="Tag proxy">${PXB.tags.map((t, i) => `<button type="button" class="q2-fchip" id="pw-tag-${i}" data-pw-tag="${esc(t)}"><span class="cut">${esc(t)}</span><span class="n"></span></button>`).join('')}</div></div></div>`
      : w.way === 'list' ? `<div class="q2-r"><label class="q2-rlab" for="pw-text">Danh sách</label><div class="q2-rc"><textarea class="input textarea mono" id="pw-text" rows="6" spellcheck="false" autocomplete="off" placeholder="host:port:user:pass"></textarea><div class="q2-sub">Dòng dán được lưu vào sổ</div></div></div>`
 : '';
    host.innerHTML = `<div class="q2-r"><span class="q2-rlab">Cách gán</span><div class="q2-rc"><div class="seg pw-ways" role="group" aria-label="Cách gán proxy">${WAY_NAMES.map(([id, text]) => `<button type="button" class="seg-btn" id="pw-way-${id}" data-pw-way="${id}" ${off(id)}>${text}</button>`).join('')}</div></div></div>
      ${body}<div class="q2-r"><span></span><div class="q2-rc"><p class="pw-note" id="pw-note" role="status"></p></div></div>`;
    if (held) $(`#${held}`, host)?.focus({ preventScroll: true });
  }
  const box = $('#pw-text', host);
  if (box && box.value !== w.text) box.value = w.text; // what is being typed already is the value
  $$('[data-pw-way]', host).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pwWay === w.way)));
  $$('[data-pw-tag]', host).forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.pwTag === w.tag));
    $('.n', b).textContent = freeCount(Boolean(note.test), b.dataset.pwTag);
    b.title = `${b.dataset.pwTag}: số proxy trống`;
  });
  const p = $('#pw-note', host);
  p.textContent = note.text;
  p.className = `pw-note${note.bad ? ' err-text' : ''}`;
}
/** Another way to give proxies to two or more profiles: what the current one holds waits, the other's comes back. */
function setPxMode(mode) {
  if (!['auto', 'batch', 'each'].includes(mode) || Q.pxMode === mode) return;
  Q.mem[Q.pxMode] = { pw: { ...Q.pw }, px: { ...Q.px } };
  Q.pxMode = mode;
  const kept = Q.mem[mode];
  Q.pw = mode === 'batch' ? { ...newWay(), ...(kept?.pw ?? {}) } : newWay(); // "Tự gán" and "Từng profile" hold no tag and no lines
  Q.px = mode === 'each' ? { ...(kept?.px ?? {}) } : {};
  Object.assign(Q.pp, { keepResults: false });
  updateCreate();
}
/** One profile's own line, typed into the list of its row: saved in the book, chosen for that row once its country is known. */
async function addForRow(key, line) {
  const q = Q;
  if (pasteRefusal(line) || q.pp.adding) return;
  q.pp.adding = true;
  updateCreate();
  try {
    const r = await api('/api/proxy-book/add', { text: line }, { timeout: 600_000 });
    PXB.proxies = r.proxies ?? PXB.proxies;
    PXB.tags = r.tags ?? PXB.tags;
    const saved = r.results.find((x) => !x.error);
    if (!saved) {
      toast(r.results[0]?.error ?? 'Chưa thêm được', 'bad');
    } else {
      q.px[key] = String(saved.proxyId);
      if (r.job && !jobRuns(r.job)) rereadBook();
      scheduleVault(300);
    }
  } catch (err) {
    toast(err.message, 'bad');
  } finally {
    q.pp.adding = false;
    if (Q === q && isScreen('create')) updateCreate();
  }
}
/** A click on the block: true when it was one. */
function wayClick(w, t) {
  if (t.dataset.pwWay) w.way = t.dataset.pwWay;
  else if (t.dataset.pwTag !== undefined) w.tag = t.dataset.pwTag;
  else return false;
  return true;
}

// ---- a proxy by hand (owner 2026-12-03: «k có email thì chỉ tự chọn proxy, hoặc tự thêm 1 proxy, nếu có nhiều hơn 1
// email ... profile đó thì dùng cho proxy nào»): folded under the one choice; a row left alone follows that choice.
/** The name a person gave the proxy, else its host: never "#N". */
const proxyTitle = (x) => (x?.name && !/^#?\d+$/.test(x.name.trim()) ? x.name : x?.host ?? '');
/** Row key -> what a row not picked by hand will get, as the server deals: the pasted lines in order, else the way. */
function rowPlans(slots, picks) {
  const lines = textLines(pasteSend().text);
  let at = 0;
  return new Map(slots.filter((x) => !picks.has(x.key)).map((x) => [x.key, Q.pw.way === 'tag' ? wayWords(Q.pw) : at < lines.length ? lineAddress(lines[at++]) : 'Tự gán']));
}
// ---- the proxy block of "Tạo profile" (owner 2026-12-04: «giao diện xấu và khó thao tác», «luôn thể hiện proxy ra, chứ
// không cần ấn vào tuỳ chọn»): always in the form, under a small heading and a rule. The paste box is there at once and
// reads the fields as pasted; one choice follows, "Tự gán" first. Nothing in it waits for a read of the proxies.
const WAYS_HERE = [['auto', 'Tự gán'], ['batch', 'Cả lô'], ['each', 'Từng profile']];
// Owner 2026-12-04 («không cần button thêm. dán vô nếu sử dụng được là mặc định thêm rồi»): no "Thêm"; a paste is saved
// at once, typed lines on Enter or on leaving the box. The choice of one profile sits beside the title.
const proxyBlock = () => `<section class="q2-blk" id="q2-px" aria-labelledby="q2-px-h">
    <div class="q2-blk-hd"><h3 class="q2-blk-h" id="q2-px-h">Proxy</h3><div class="seg pw-ways" id="q2-px-way" role="group" aria-label="Cách gán proxy" hidden>${WAYS_HERE.map(([id, text]) => `<button type="button" class="seg-btn" id="pw-mode-${id}" data-px-mode="${id}" aria-pressed="false">${text}</button>`).join('')}</div><div class="q2-px-one" id="q2-px-one"><div id="q2-px-pick"></div></div></div>
    <div class="q2-r" id="q2-px-tagr" hidden><span class="q2-rlab">Tag</span><div class="q2-rc"><div class="pw-tags" id="pw-tags" role="group" aria-label="Tag proxy"></div></div></div>
    <p class="q2-px-free" id="q2-px-free" role="status" hidden></p>
    <ul class="q2-pxl" id="q2-pxl" aria-label="Proxy từng profile" hidden></ul>
    <div class="pp-in"><textarea class="input textarea mono pp-text" id="pw-text" rows="1" wrap="off" spellcheck="false" autocomplete="off" aria-label="Dán proxy" placeholder="Dán proxy: host:port:user:pass"></textarea><span class="pp-state" id="pp-state" role="status"></span></div>
    <div class="pp" id="pp-list"></div>
    <p class="pw-note" id="pw-note" role="status" hidden></p>
    <div class="q2-warn" id="q2-px-warn" role="status" hidden><span class="q2-warn-t" id="q2-px-warn-t"></span><button class="btn btn-sm" type="button" id="q2-add-px">Thêm proxy</button></div>
  </section>`;

/** One proxy on one line: protocol, name (or host), exit IP and flag, tags; word: why it cannot be taken. */
function proxyLine(x, word = '') {
  const tags = word ? `<span class="px-down">${esc(word)}</span>` : (x.tags ?? []).slice(0, 2).map((t) => `<span class="px-tag">${esc(t)}</span>`).join('');
  const name = `<span class="px-name">${esc(proxyTitle(x))}</span>`;
  // two lines in a list (the exit IP and flag, then its name); one line in the box
  return `<span class="cr-pxv one" title="${esc([x.exitIp, `${x.host ?? ''}:${x.port ?? ''}`].filter(Boolean).join(' · '))}"><span class="px-way">${esc(protoName(x.type))}</span><span class="px-main"><span class="px-l1">${x.exitIp ? `<span class="px-ip mono">${esc(x.exitIp)}</span>` : name}${countryFlag(x.country)}</span>${x.exitIp ? `<span class="px-l2">${name}</span>` : ''}</span>${tags}</span>`;
}
/** What a row left alone gets, said in the box: the default, with how many are free once that is known. */
function autoWords(test) {
  const n = freeProxies(test);
  return n == null ? 'Tự gán' : `Tự gán · còn ${n} trống`;
}
let PXSLOTS = [];
const pickHtml = (slot, i, picks, plan, one) => {
  const mine = picks.get(slot.key) ?? '';
  const x = freeRows(slot.test).find((r) => String(r.proxyId) === mine);
  const off = slot.none ? ' disabled' : '';
  return `<button type="button" class="input cr-px" id="q2-px-${i}" data-q2-px="${esc(slot.key)}" data-value="${esc(mine)}" role="combobox" aria-haspopup="listbox" aria-expanded="false"${off} aria-label="${esc(`${one ? 'Proxy' : `Proxy của ${slot.label}`}: ${x ? proxyTitle(x) : plan}`)}">${x ? proxyLine(x) : `<span class="cr-auto">${esc(plan)}</span>`}${icon('updown', 'cr-chev')}</button>`;
};
function drawProxyBlock(slots) {
  const box = $('#q2-px');
  if (!box) return;
  const many = slots.length > 1;
  const shown = slots.length ? slots : [{ key: '#0', label: 'Proxy', test: false, none: true }];
  PXSLOTS = slots;
  DLG().dataset.px = many ? 'many' : 'one';
  $('#q2-px-way', box).hidden = !many;
  const mode = many ? Q.pxMode : 'one';
  box.dataset.mode = mode;
  $('#q2-px-tagr', box).hidden = mode !== 'batch';
  box.classList.toggle('tagw', mode === 'batch'); // the tags take a row
  $('#q2-px-one', box).hidden = many;
  $('#q2-pxl', box).hidden = mode !== 'each';
  const picks = liveProxyPicks(slots);
  const left = slots.filter((x) => !picks.has(x.key)).slice(pasteSend().n); // lines in the box cover the first ones
  const note = wayNote(Q.pw, left);
  const noteBox = $('#pw-note', box);
  const short = note.bad ? /^Thiếu (\d+) proxy/.exec(note.text) : null;
  noteBox.hidden = mode !== 'batch' || Boolean(short);
  const freeLine = $('#q2-px-free', box);
  const freeN = freeProxies(Boolean(note.test));
  freeLine.hidden = mode !== 'auto' || freeN == null;
  freeLine.textContent = freeN == null ? '' : `Còn ${freeN} trống`;
  noteBox.textContent = note.text;
  noteBox.className = `pw-note${note.bad ? ' err-text' : ''}`;
  $('#q2-px-warn', box).hidden = !(slots.length && short);
  if (short) $('#q2-px-warn-t', box).textContent = `Thiếu ${short[1]} proxy`;
  for (const b of $$('[data-px-mode]', box)) {
    b.setAttribute('aria-pressed', String(b.dataset.pxMode === Q.pxMode));
    b.disabled = !PXB.on && b.dataset.pxMode !== 'auto';
    if (b.disabled) b.title = PXB_OFF;
  }
  const tags = $('#pw-tags', box);
  const tagKey = JSON.stringify(PXB.tags);
  if (tags.pwKey !== tagKey) {
    tags.pwKey = tagKey;
    tags.innerHTML = PXB.tags.map((t, i) => `<button type="button" class="q2-fchip" id="pw-tag-${i}" data-pw-tag="${esc(t)}"><span class="cut">${esc(t)}</span><span class="n"></span></button>`).join('');
  }
  for (const b of $$('[data-pw-tag]', tags)) {
    b.setAttribute('aria-pressed', String(b.dataset.pwTag === Q.pw.tag));
    $('.n', b).textContent = freeCount(Boolean(note.test), b.dataset.pwTag);
    b.title = `${b.dataset.pwTag}: số proxy trống`;
  }
  const plans = rowPlans(shown, picks);
  const htmlOf = (host, html) => {
    if (host.q2Html === html) return;
    const held = host.contains(document.activeElement) ? document.activeElement.dataset.q2Px : null;
    const at = host.scrollTop;
    if (host.contains(POP.anchor)) popClose();
    host.innerHTML = host.q2Html = html;
    host.scrollTop = at;
    if (held) $(`[data-q2-px="${CSS.escape(held)}"]`, host)?.focus({ preventScroll: true });
  };
  htmlOf($(many ? '#q2-px-pick' : '#q2-pxl', box), ''); // only the one that is shown holds buttons (ids are shared)
  if (many) {
    const named = PICKROWS.length > 0 && PICKROWS[0].key.startsWith('new:');
    const dropOf = (slot, i) => (named ? PICKROWS[i] : PICKROWS.find((r) => r.goes && r.label === slot.key));
    htmlOf($('#q2-pxl', box), slots.map((slot, i) => { // the one list of the request: the address, its proxy, and × to leave
      const x = dropOf(slot, i);
      return `<li class="q2-r"><span class="q2-rlab" title="${esc(slot.label)}">${addressHtml(slot.label)}</span>${pickHtml(slot, i, picks, plans.get(slot.key) ?? 'Tự gán', false)}${x ? `<button type="button" class="icon-btn" data-q2-drop="${esc(x.key)}" aria-label="${esc(`Bỏ ${x.label}`)}" ${x.lock ? `disabled title="${x.lock}"` : 'title="Bỏ dòng"'}>${icon('close')}</button>` : ''}</li>`;
    }).join(''));
  } else {
    const slot = shown[0];
    const plan = plans.get(slot.key) ?? 'Tự gán';
    htmlOf($('#q2-px-pick', box), pickHtml(slot, 0, picks, plan === 'Tự gán' ? autoWords(slot.test) : plan, true));
  }
  drawPaste();
}
/** The list of one row: "Tự gán" (follow the one choice), the free proxies no other row holds, then those lost (marked). */
function openProxyList(button) {
  const slot = PXSLOTS.find((s) => s.key === button.dataset.q2Px) ?? { key: button.dataset.q2Px, test: false, label: 'Proxy' };
  if (button.disabled) return;
  const picks = liveProxyPicks(PXSLOTS);
  const mine = picks.get(slot.key) ?? '';
  const taken = new Set(picks.values());
  const rank = (x) => { const i = Q.pp.first.indexOf(String(x.proxyId)); return i < 0 ? Infinity : i; };
  const free = freeRows(slot.test).filter((x) => String(x.proxyId) === mine || !taken.has(String(x.proxyId))).sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) < rank(b) ? -1 : 1));
  const lost = bookRows().filter((x) => x.test === slot.test && !x.needsChange && x.usedBy === 0 && !x.otherType && x.country && !x.unsupported && downWord(x));
  const text = (x) => [proxyTitle(x), x.exitIp, x.host, x.port, ...(x.tags ?? [])].join(' ').toLowerCase();
  let line = ''; // what was typed into the list: a proxy line, when it reads as one
  const auto = PXSLOTS.length > 1 ? 'Tự gán' : autoWords(slot.test);
  const rows = [{ value: '', html: `<span class="cr-auto">${esc(auto)}</span>`, on: mine === '', text: 'tự gán' },
    ...free.map((x) => ({ value: String(x.proxyId), html: proxyLine(x), on: String(x.proxyId) === mine, text: text(x) })),
    ...lost.map((x) => ({ value: String(x.proxyId), html: proxyLine(x, downWord(x)), off: true, text: text(x) }))];
  popOpen(button, rows, {
    label: PXSLOTS.length > 1 ? `Proxy của ${slot.label}` : 'Proxy', cls: 'cr-pxlist', at: rows.findIndex((r) => r.on),
    filter: PXSLOTS.length > 1 ? 'Lọc hoặc dán proxy' : rows.length > 9 ? 'Lọc proxy' : '', within: '.q2-body', minWidth: 340,
    extra: PXSLOTS.length > 1 && PXB.on ? (raw) => { line = raw; return localLines(raw).some((x) => !x.error) ? [{ value: '+', html: '<span class="cr-auto">Thêm proxy này</span>', text: '' }] : []; } : null,
    pick: (value) => {
      if (value === '+') return void addForRow(slot.key, line);
      if (value) Q.px[slot.key] = value;
      else delete Q.px[slot.key];
      updateCreate();
      $(`[data-q2-px="${CSS.escape(slot.key)}"]`)?.focus({ preventScroll: true });
    },
  });
}

// ---- "Tự gán": proxies pasted right there (owner 2026-12-04: «ở ô tự án phải thể hiện ô nhập ra để tôi dán ... một
// cái là tự nhận diện các trường»). The server reads the lines (/api/proxy-book/preview) and asks the protocol of a
// line that names none (…/detect); no password comes back: it is only shown from the text in the box. "Thêm" saves
// them in the book and gives them first to this create; "Tạo" with lines still in the box sends them with it.
const newPaste = () => ({ rows: null, asked: null, failed: '', types: new Map(), shown: new Set(), first: [], added: [], keepResults: false, jobs: [], countryError: '', adding: false, timer: 0, probe: 0, hide: 0 });
/** A draft that waits for later keeps no pasted login. */
function withoutPaste(q) {
  q.pw.text = '';
  Object.assign(q.pp, { rows: null, asked: null });
  return q;
}
/** The server of this page reads pasted lines (an older one, not restarted yet, only adds them). */
const pasteReads = () => PXB.on && S.config.proxyPaste === true;
const textRows = (text) => text.split(/\r\n|\r|\n/);
const endpoint = (x) => `${String(x.host).toLowerCase()}:${x.port}`;
const isIPv4 = (x) => /^\d{1,3}(\.\d{1,3}){3}$/.test(x) && x.split('.').every((n) => Number(n) <= 255);
const isIPv6 = (x) => /^[0-9a-f:.]+$/i.test(x) && (x.match(/::/g) || []).length <= 1 && x.split(':').length >= 3 && x.split(':').length <= 9;
/** A host as the server reads it (IPv6 in brackets, an IP made only of digits and dots must be an IPv4). */
function hostText(x) {
  if (x.startsWith('[') || x.endsWith(']')) return x.startsWith('[') && x.endsWith(']') && isIPv6(x.slice(1, -1)) ? x.slice(1, -1) : null;
  if (!x || x.length > 253 || !/^[A-Za-z0-9._-]+$/.test(x)) return null;
  return /^[\d.]+$/.test(x) ? (isIPv4(x) ? x : null) : x;
}
/** One address with its login, as the server's reader builds it. Result { host, port, user, pass } or { error }. */
function buildProxy(h, p, user, pass) {
  const host = hostText(h);
  if (!host) return { error: 'Sai địa chỉ' };
  if (!/^\d{1,5}$/.test(p) || Number(p) < 1 || Number(p) > 65535) return { error: 'Sai cổng' };
  if (user === undefined) return { host, port: p, user: '' };
  if (!user || !pass) return { error: 'Thiếu mật khẩu' };
  return { host, port: p, user, pass };
}
/** host:port or host:port:user:pass; the password may hold ":" and "@". */
function colonForm(t) {
  const m = /^(\[[^\]]*\]|[^:@[\]]*):([^:]*)(?::([^:]*):(.*))?$/.exec(t);
  if (!m) return { error: t.split(':').length === 4 || t.split(':').length === 3 ? 'Thiếu mật khẩu' : t.includes(':') ? 'Sai địa chỉ' : 'Thiếu cổng' };
  const r = buildProxy(m[1], m[2], m[3], m[4]);
  return m[4] !== undefined && !r.error ? { ...r, passFrom: t.length - m[4].length, passTo: t.length } : r;
}
/** user:pass@host:port; the password may hold ":" and "@". */
function atForm(t) {
  const at = t.lastIndexOf('@');
  const a = /^(\[[^\]]*\]|[^:[\]]*):([^:]*)$/.exec(t.slice(at + 1));
  if (!a) return { error: 'Thiếu cổng' };
  const login = t.slice(0, at);
  const c = login.indexOf(':');
  const r = buildProxy(a[1], a[2], c < 0 ? login : login.slice(0, c), c < 0 ? '' : login.slice(c + 1));
  return c >= 0 && !r.error ? { ...r, passFrom: c + 1, passTo: at } : r;
}
/** The server's rule: the colon form first; the "@" form only when it reads and the colon form does not (or says nothing). */
function addressRead(t) {
  if (!t.includes('@')) {
    const r = colonForm(t);
    return r.error && !t.startsWith('[') && t.includes('::') && /^[0-9a-f]*:[0-9a-f]*:[0-9a-f:]*:\d+$/i.test(t) ? { error: 'Sai địa chỉ' } : r;
  }
  const at = atForm(t);
  const colon = colonForm(t);
  if (!at.error && !colon.error && colon.user && /^\[|^[^:]*\./.test(t)) return { error: 'Không rõ dạng' };
  if (!at.error) return at;
  return colon.error ? at : colon;
}
/**
 * The fields of the pasted text as the page itself reads them, at once, with nothing asked, by the same rules as the
 * server (src/browser/adspower/proxy-input.js): host:port[:user:pass], user:pass@host:port, [IPv6] forms, with or
 * without http:// or socks5://. Rows like the server's (line, host, port, user, passAt, type) or { line, error }. The
 * server's own read replaces these when it comes (it also knows what is saved).
 */
function localLines(text) {
  return textRows(text).flatMap((raw, i) => {
    const line = i + 1;
    const t = raw.trim();
    if (!t) return [];
    let rest = t;
    let type = null;
    let skip = raw.length - raw.trimStart().length;
    const sch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(rest);
    if (sch) {
      const name = sch[1].toLowerCase();
      if (name === 'socks5' || name === 'socks5h') type = 'SOCKS5';
      else if (name === 'http') type = 'HTTP';
      else return [{ line, error: 'Chỉ nhận HTTP, SOCKS5' }];
      rest = rest.slice(sch[0].length);
      skip += sch[0].length;
    }
    let r = addressRead(rest);
    if (r.error && rest.endsWith('/') && sch) r = addressRead(rest.slice(0, -1));
    if (r.error) return [{ line, error: r.error }];
    return [{ line, host: r.host, port: r.port, user: r.user, passAt: r.passFrom === undefined ? null : [skip + r.passFrom, skip + r.passTo], type }];
  });
}
/** The rows of the text now in the box: the server's read when it has come, else the page's own; each with what the book
 *  and the protocol check say. Never null while there is text: the box and "Tạo" wait for nothing. */
function pasteRows() {
  const pp = Q.pp;
  if (!textLines(Q.pw.text).length) return [];
  const server = pp.rows?.for === Q.pw.text;
  const seen = new Set();
  return (server ? pp.rows.lines : localLines(Q.pw.text)).map((x) => {
    if (x.error) return x;
    const there = bookRows().filter((b) => endpoint(b) === endpoint(x));
    const saved = there.find((b) => (b.user ?? '') === x.user) ?? (there.length === 1 ? there[0] : null);
    const renew = Boolean(saved) && x.user !== '' && (saved.user ?? '') !== x.user;
    const found = pp.types.get(endpoint(x));
    const key = `${endpoint(x)} ${x.user}`;
    const twice = seen.has(key);
    seen.add(key);
    return {
      ...x, twice,
      type: saved ? protoName(saved.type) : x.type ?? found?.type ?? '',
      asking: server && !saved && !x.type && !found,
      fault: !saved && !x.type ? found?.error ?? '' : '',
      state: twice ? 'Trùng' : !saved ? '' : renew ? 'Sẽ cập nhật' : saved.usedBy > 0 ? 'Đang dùng' : 'Đã có',
    };
  });
}
/** What the box adds to a create: the lines to send, how many, and why "Tạo" waits (why: said). */
function pasteSend() {
  const none = { n: 0, text: '', why: '', wait: '' };
  if (Q.pw.way !== 'auto' || !textLines(Q.pw.text).length) return none;
  if (!PXB.on) return { ...none, why: PXB.at || !PXB.loading ? PXB_OFF : 'Đang tải proxy' };
  if (!pasteReads()) return { ...none, why: 'Enter để thêm proxy' };
  const rows = pasteRows();
  if (rows.some((x) => x.error)) return { ...none, why: 'Sửa dòng proxy sai' };
  const all = textRows(Q.pw.text);
  const lines = rows.filter((x) => !x.twice && x.state !== 'Đang dùng').map((x) => all[x.line - 1]);
  if (lines.length > PXB.maxLines) return { ...none, why: `Tối đa ${PXB.maxLines} dòng` };
  return { ...none, n: lines.length, text: lines.join('\n') };
}
const jobRuns = (id) => {
  const j = S.jobs.get(id);
  return !j || ['queued', 'running'].includes(j.status);
};
/** A proxy just added whose country is still being found: it cannot be given yet. */
const pasteMeasuring = () => Q.pp.jobs.some(jobRuns) && Q.pp.first.some((id) => {
  const x = bookRows().find((r) => String(r.proxyId) === id);
  return x && !x.country && x.usedBy === 0;
});
/** The word of an added line, by what the book says now. */
function addedState(x) {
  const b = bookRows().find((r) => String(r.proxyId) === x.proxyId);
  const word = x.updated ? 'Đã cập nhật' : x.existed ? 'Đã có' : 'Đã thêm';
  if (!b) return { word };
  if (b.usedBy > 0) return { word: 'Đang dùng' };
  if (!b.country) return Q.pp.jobs.some(jobRuns) ? { word, more: 'đang đo nước' } : { word, more: Q.pp.countryError || 'chưa rõ nước', bad: true };
  return { word, flag: b.country };
}
const ppRow = (addr, user, pass, last) => `<tr><td class="mono pp-cut" title="${esc(addr)}">${esc(addr)}</td><td class="mono pp-cut" title="${esc(user)}">${esc(user || '—')}</td><td class="mono">${pass}</td><td>${last}</td></tr>`;
const ppError = (text) => `<tr><td colspan="4" class="err-text">${esc(text)}</td></tr>`;
const DOTS = '••••••';
/** The rows under the box: every pasted line read into host:port · user · password (masked) · protocol and state. */
function pasteTable() {
  const pp = Q.pp;
  if (textLines(Q.pw.text).length && !pp.keepResults) {
    const all = textRows(Q.pw.text);
    return pasteRows().map((x) => {
      if (x.error) return ppError(`Dòng ${x.line}: ${x.error}`);
      const on = pp.shown.has(x.line);
      const pass = x.passAt ? `<span class="pp-pass"><span class="pp-cut">${esc(on ? all[x.line - 1].slice(...x.passAt) : DOTS)}</span><button type="button" class="link-btn" id="pp-eye-${x.line}" data-pp-eye="${x.line}" aria-label="${on ? 'Ẩn' : 'Hiện'} mật khẩu dòng ${x.line}">${on ? 'Ẩn' : 'Hiện'}</button></span>` : '—';
      const type = x.type ? esc(x.type) : x.asking ? '<span class="pp-dim">đang dò</span>' : '';
      const state = x.fault ? `<span class="err-text">${esc(x.fault)}</span>` : x.state ? `<span class="pp-word">${esc(x.state)}</span>` : '';
      return ppRow(`${x.host}:${x.port}`, x.user, pass, [type, state].filter(Boolean).join(' · ') || '—');
    }).join('');
  }
  return pp.added.map((x) => {
    if (x.error) return ppError(x.error);
    const s = addedState(x);
    return ppRow(`${x.host}:${x.port}`, x.user, x.login ? DOTS : '—', `${esc(x.type)} · <span class="pp-word">${esc(s.word)}${s.flag ? ` ${countryFlag(s.flag)}` : ''}</span>${s.more ? ` <span class="pp-word ${s.bad ? 'err-text' : 'pp-dim'}">${esc(s.more)}</span>` : ''}`);
  }).join('');
}
/** The fields under the box, and the reads they wait for. */
function drawPaste() {
  const host = $('#pp-list');
  if (!host) return;
  const pp = Q.pp;
  const lines = textLines(Q.pw.text).length;
  const box = $('#pw-text');
  if (box.value !== Q.pw.text) box.value = Q.pw.text;
  box.rows = Math.min(3, Math.max(1, textRows(Q.pw.text).length));
  const state = $('#pp-state');
  const said = pp.adding ? '<span class="spin" aria-hidden="true"></span>Đang thêm' : lines && !pp.keepResults ? 'Enter để thêm' : '';
  if (state.ppHtml !== said) state.innerHTML = state.ppHtml = said;
  const body = lines || pp.added.length ? pasteTable() : '';
  const html = body ? `<table class="pp-t"><thead><tr><th scope="col">Host:cổng</th><th scope="col">User</th><th scope="col">Mật khẩu</th><th scope="col"><span class="sr-only">Giao thức và tình trạng</span></th></tr></thead><tbody>${body}</tbody></table>` : '';
  if (host.ppHtml !== html) {
    const held = host.contains(document.activeElement) ? document.activeElement.id : '';
    const at = host.scrollTop;
    host.innerHTML = host.ppHtml = html;
    host.scrollTop = at;
    if (held) $(`#${held}`, host)?.focus({ preventScroll: true });
  }
  if (!pasteReads() || !lines || pp.asked === Q.pw.text) return;
  pp.asked = Q.pw.text;
  clearTimeout(pp.timer);
  clearTimeout(pp.probe);
  const q = Q;
  const text = q.pw.text;
  pp.timer = setTimeout(() => readPaste(q, text), 150);
}
const stillPasted = (q, text) => Q === q && q.pw.text === text && isScreen('create');
async function readPaste(q, text) {
  if (!stillPasted(q, text)) return;
  try {
    const r = await api('/api/proxy-book/preview', { text }, { timeout: 15_000 });
    if (!stillPasted(q, text)) return;
    Object.assign(q.pp, { rows: { for: text, lines: r.lines }, failed: '' });
  } catch (err) {
    if (!stillPasted(q, text)) return;
    q.pp.failed = err.message;
  }
  updateCreate();
  q.pp.probe = setTimeout(() => askProtocols(q, text), 600); // once the typing rests: this connects to the proxies
}
async function askProtocols(q, text) {
  if (!stillPasted(q, text)) return;
  const want = (pasteRows() ?? []).filter((x) => x.asking);
  if (!want.length) return;
  let lines = [];
  try {
    lines = (await api('/api/proxy-book/detect', { text }, { timeout: 90_000 })).lines;
  } catch {
    lines = [];
  }
  // Kept by host and port: an answer holds for any later text that names them.
  for (const x of want) q.pp.types.set(endpoint(x), lines.find((y) => y.line === x.line) ?? { error: 'Chưa dò được' });
  if (Q === q && isScreen('create')) updateCreate();
}
/** The password of one line, for a few seconds. */
function showPassword(line) {
  const { shown } = Q.pp;
  if (shown.has(line)) shown.delete(line);
  else shown.add(line);
  clearTimeout(Q.pp.hide);
  const q = Q;
  Q.pp.hide = setTimeout(() => {
    q.pp.shown.clear();
    if (Q === q && isScreen('create')) drawPaste();
  }, 5000);
  drawPaste();
}
/** The box saves itself (no "Thêm"): when at least one line reads, they go to the book; lines that do not read stay
 *  in the box with their reason. The server matches a saved proxy by host and port, so nothing is saved twice. */
function autoAdd() {
  if (!isScreen('create') || Q.pw.way !== 'auto' || !PXB.on || Q.pp.adding || pasteRefusal(Q.pw.text)) return;
  if (!localLines(Q.pw.text).some((x) => !x.error)) return;
  addPasted();
}
/** The lines into the book; what was saved leaves the box and goes first to this create. */
async function addPasted() {
  const q = Q;
  const text = q.pw.text;
  if (q.pp.adding || pasteRefusal(text)) return;
  const read = pasteRows();
  q.pp.adding = true;
  updateCreate();
  try {
    // The server may check the hosts for ~60 s before it saves.
    const r = await api('/api/proxy-book/add', { text }, { timeout: 600_000 });
    PXB.proxies = r.proxies ?? PXB.proxies;
    PXB.tags = r.tags ?? PXB.tags;
    const all = textRows(text);
    const saved = r.results.filter((x) => !x.error);
    q.pp.added = r.results.map((x) => {
      if (x.error) return { error: x.error };
      const book = (r.proxies ?? []).find((b) => String(b.proxyId) === x.proxyId);
      const seen = read?.find((y) => y.line === x.line);
      return { proxyId: x.proxyId, type: x.type, existed: x.existed, updated: Boolean(x.updated), host: book?.host ?? seen?.host ?? '', port: book?.port ?? seen?.port ?? '', user: book?.user ?? seen?.user ?? '', login: Boolean(book?.user || seen?.passAt) };
    });
    q.pp.first = [...new Set([...q.pp.first, ...saved.map((x) => x.proxyId)])];
    if (PXSLOTS.length <= 1 && saved.length) { // one profile: the line just added is the one chosen
      q.pp.first = [saved[0].proxyId];
      q.px = {};
    }
    if (r.job) q.pp.jobs.push(r.job);
    q.pp.countryError = r.countryError ?? '';
    if (q.pw.text === text) {
      q.pw.text = r.results.filter((x) => x.error).map((x) => all[x.line - 1]).join('\n'); // only what was not saved stays
      Object.assign(q.pp, { rows: null, asked: null, keepResults: true });
      q.pp.shown.clear();
    }
    if (r.job && !jobRuns(r.job)) rereadBook();
    scheduleVault(300);
  } catch (err) {
    toast(err.message, 'bad');
  } finally {
    q.pp.adding = false;
    if (Q === q && isScreen('create')) updateCreate();
  }
}
function rereadBook() {
  PXB.at = 0;
  loadProxyBook().then(() => isScreen('create') && updateCreate());
}

// ---- the mailboxes of the email system ------------------------------------------------------------------------------
function readBoxes() {
  const q = Q;
  if (q.boxesBusy) return;
  Object.assign(q, { boxesBusy: true, boxesErr: '' });
  drawMailboxes();
  api('/api/mailboxes').then((r) => {
    q.boxes = r.mailboxes.sort((a, b) => Number(a.inVault) - Number(b.inVault) || a.email.localeCompare(b.email));
  }, (err) => {
    q.boxesErr = err.message;
  }).finally(() => {
    q.boxesBusy = false;
    if (Q === q && isScreen('create')) drawMailboxes();
  });
}
const mailboxMatches = (m, f) => !f || [m.email, m.tag, m.category, m.note].some((x) => String(x ?? '').toLowerCase().includes(f));
function drawMailboxes() {
  const list = $('#q2-mb-list');
  if (!list) return;
  const state = (html) => { list.innerHTML = `<li class="cr-state">${html}</li>`; };
  if (!Q.boxes) {
    lockButton($('#q2-mb-all'), 'Chưa đọc xong hộp thư');
    drawPickBox($('#q2-mb-tag'), '', 'Chọn theo tag');
    lockButton($('#q2-mb-tag'), 'Chưa đọc xong hộp thư');
    return state(Q.boxesErr ? `<span class="err-text" title="${esc(Q.boxesErr)}">Chưa đọc được hộp thư</span><button class="btn btn-sm" type="button" id="q2-mb-again">Đọc lại</button>` : '<span class="spin" aria-hidden="true"></span><span role="status">Đang tải hộp thư</span>');
  }
  const f = Q.mbFilter.trim().toLowerCase();
  const shown = Q.boxes.filter((m) => mailboxMatches(m, f));
  // Picked mailboxes stay in the list while filtering: a hidden tick would still be sent.
  const all = [...Q.boxes.filter((m) => Q.mb.has(m.email) && !shown.includes(m)), ...shown];
  if (!all.length) state(`<span>${Q.boxes.length ? 'Không có hộp thư khớp' : 'Chưa có hộp thư nào'}</span>`);
  else {
    const at = list.scrollTop;
    const held = list.contains(document.activeElement) ? document.activeElement.dataset.q2Mb : null;
    list.innerHTML = all.map((m) => `<li class="${m.inVault ? 'muted' : ''}"><label><input type="checkbox" data-q2-mb="${esc(m.email)}" ${Q.mb.has(m.email) ? 'checked' : ''} ${m.inVault ? 'disabled' : ''}><span class="e" title="${esc(m.email)}">${addressHtml(m.email)}</span>${m.inVault ? '<span class="px-tag">đã trong kho</span>' : ''}${m.tag ? `<span class="px-tag">${esc(m.tag)}</span>` : ''}</label></li>`).join('');
    list.scrollTop = at;
    if (held) $(`[data-q2-mb="${CSS.escape(held)}"]`, list)?.focus({ preventScroll: true });
  }
  const free = shown.filter((m) => !m.inVault);
  const on = free.length > 0 && free.every((m) => Q.mb.has(m.email));
  $('#q2-mb-all').textContent = on ? 'Bỏ chọn tất cả' : 'Chọn tất cả';
  lockButton($('#q2-mb-all'), free.length ? '' : 'Không có hộp thư trống');
  drawPickBox($('#q2-mb-tag'), '', 'Chọn theo tag');
  lockButton($('#q2-mb-tag'), freeTags().length ? '' : 'Không có tag nào');
}

function wireCreate(dlg) {
  wireDrop(dlg);
  dlg.oninput = (e) => {
    const t = e.target;
    if (t.id === 'q2-emails') Q.emails = t.value;
    else if (t.id === 'pw-text') {
      Q.pw.text = t.value;
      Object.assign(Q.pp, { keepResults: false, failed: '' });
      Q.pp.shown.clear();
      if (e.inputType === 'insertFromPaste' || e.inputType === 'insertFromDrop') setTimeout(autoAdd, 0); // after the draw below
    } else if (t.id === 'q2-name') Q.name = t.value;
    else if (t.id === 'q2-tabs') Q.tabs = t.value;
    else if (t.id === 'q2-group') Q.groupText = t.value;
    else if (t.id === 'q2-names') {
      Q.names.splice(0, Q.count, ...t.value.split('\n').slice(0, Q.count).concat(Array(Q.count).fill('')).slice(0, Q.count));
      Q.newTouched = true;
    } else if (t.id === 'q2-mk-tag') {
      Q.mailTag = t.value;
      Q.newTouched = true;
    } else if (t.id === 'q2-mb-q') return (Q.mbFilter = t.value, drawMailboxes());
    else return;
    updateCreate();
    if (LISTS[t.id] && document.activeElement === t) LISTS[t.id](t, true);
  };
  dlg.onchange = (e) => {
    const t = e.target;
    if (t.id === 'q2-tabs-save') return (Q.saveTabs = t.checked);
    else if (t.id === 'pw-text') return void autoAdd(); // typed lines: saved on leaving the box
    else if (t.id === 'q2-n') return setCount(parseInt(t.value, 10), '#q2-n');
    else if (t.dataset.q2Mb) {
      if (t.checked) Q.mb.add(t.dataset.q2Mb);
      else Q.mb.delete(t.dataset.q2Mb);
      drawMailboxes();
    } else if (t.id === 'q2-file') {
      const file = t.files?.[0];
      t.value = '';
      return readFile(file);
    }
    else return;
    updateCreate();
  };
  dlg.onkeydown = (e) => {
    if (popKey(e)) return;
    const t = e.target;
    if (t.id === 'pw-text' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault(); // a typed line saved with Enter: it comes to the top of the list, chosen
      autoAdd();
    } else if (LISTS[t.id] && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !POP.el) {
      e.preventDefault();
      LISTS[t.id](t, false);
    } else if (t.dataset.q2Px !== undefined && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      openProxyList(t);
    } else if (t.dataset.q2Pick !== undefined && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !POP.el) {
      e.preventDefault();
      openPickList(t);
    }
  };
  dlg.onfocusout = () => setTimeout(() => {
    if (POP.el && document.activeElement !== (POP.input ?? POP.anchor)) popClose();
  }, 0);
  $('.q2-body', dlg).onscroll = popClose;
  dlg.onclick = (e) => {
    const input = e.target.closest('input[role="combobox"]');
    if (input && LISTS[input.id]) return LISTS[input.id](input, false);
    const t = e.target.closest('button');
    const again = t && POP.anchor === t; // a second press of the button closes its list
    popClose();
    if (!t) return;
    if (t.dataset.q2Px !== undefined) {
      if (!again) openProxyList(t);
    } else if (t.dataset.q2Pick !== undefined) {
      if (!again) openPickList(t);
    } else if ('close' in t.dataset) {
      if (t.id === 'q2-cancel') Q = null;
      dlg.close();
    } else if (t.id === 'q2-ask-no') answerAsk(false);
    else if (t.id === 'q2-ask-yes') answerAsk(true);
    else if (t.id === 'q2-reload') reloadForCreate();
    else if (t.id === 'q2-add-px') $('#pw-text', dlg).focus();
    else if (t.id === 'q2-to-set') openSettings('proxy', true);
    else if (t.id === 'q2-key-set') openKeySettings();
    else if (t.dataset.q2Mode) {
      if (Q.mode === t.dataset.q2Mode) return;
      Object.assign(Q, { mode: t.dataset.q2Mode, ask: null, px: {} });
      renderCreate(`#${t.id}`);
    } else if (t.dataset.q2Src) goSource(t.dataset.q2Src, `#${t.id}`);
    else if (t.dataset.q2Drop !== undefined) dropPicked(t.dataset.q2Drop);
    else if (t.id === 'q2-more-tag' || t.id === 'q2-more-tabs') {
      Q.more = true;
      renderCreate(t.id === 'q2-more-tag' ? '#q2-mk-tag' : '#q2-tabs');
    } else if (t.id === 'q2-reroll') {
      Q.names = [];
      renderCreate('#q2-reroll');
    } else if (t.id === 'q2-dom-again') {
      loadDomains();
      drawDomains();
    }
    else if (t.dataset.ppEye !== undefined) showPassword(Number(t.dataset.ppEye));
    else if (t.dataset.pxMode) setPxMode(t.dataset.pxMode);
    else if (t.dataset.pwTag !== undefined && t.closest('#q2-px')) { // "Cả lô": a tag takes the batch, the same tag again lets it go
      Q.pw.tag = Q.pw.tag === t.dataset.pwTag ? '' : t.dataset.pwTag;
      Q.pw.way = Q.pw.tag ? 'tag' : 'auto';
      updateCreate();
    } else if (wayClick(Q.pw, t)) updateCreate();
    else if (t.id === 'q2-drop') $('#q2-file', dlg).click();
    else if (t.id === 'q2-mb-again') readBoxes();
    else if (t.id === 'q2-mb-all') {
      const f = Q.mbFilter.trim().toLowerCase();
      const free = (Q.boxes ?? []).filter((m) => !m.inVault && mailboxMatches(m, f));
      const on = free.every((m) => Q.mb.has(m.email));
      for (const m of free) on ? Q.mb.delete(m.email) : Q.mb.add(m.email);
      drawMailboxes();
      updateCreate();
    } else if (t.id === 'q2-dec' || t.id === 'q2-inc') setCount(Q.count + (t.id === 'q2-inc' ? 1 : -1));
    else if (t.id === 'q2-go') createGo();
  };
}

/** A new number of profiles; the name lines of new mailboxes follow it. */
function setCount(value, focus) {
  Q.count = Number.isFinite(value) ? Math.min(S.config.maxCreate ?? 50, Math.max(1, value)) : 1;
  const n = $('#q2-n');
  if (n) n.value = Q.count;
  if (Q.mode === 'list' && Q.src === 'new') {
    Q.newTouched = true;
    return renderCreate(focus ?? `#${document.activeElement?.id || 'q2-n'}`);
  }
  updateCreate();
}

/** "Đọc lại" in the footer: the account list and the proxy countries, again. */
function reloadForCreate() {
  S.vaultError = null;
  const countries = loadProxyCountries(true);
  updateCreate();
  loadVault();
  countries.then(() => isScreen('create') && updateCreate());
}

/** File: read here, only the email list is kept, as lines of "Đã chọn". The File is dropped right after. A file that
 *  gives nothing leaves one short sentence in the drop zone. */
async function readFile(file) {
  if (!file || !Q) return;
  const q = Q;
  const refuse = (text) => {
    if (Q !== q) return;
    Object.assign(q, { fileErr: text });
    if (isScreen('create')) renderCreate('#q2-drop');
  };
  if (!FILE_TYPES.test(file.name)) return refuse('Chỉ nhận xlsx, csv, txt');
  try {
    const r = await EmailFile.readEmailFile(file.name, await file.arrayBuffer());
    if (!r.emails.length) return refuse('File không có email');
    const had = new Set([...emailEntries(q.emails), ...q.fileList].map((x) => x.toLowerCase()));
    const add = r.emails.filter((x) => !had.has(x));
    const again = r.duplicates + r.emails.length - add.length;
    q.fileList.push(...add);
    Object.assign(q.rowTabs, r.tabs ?? {});
    q.file = { name: file.name, text: [`Lấy ${add.length}`, again ? `trùng ${again}` : '', r.notEmail ? `bỏ ${r.notEmail}` : ''].filter(Boolean).join(' · '), more: r.tabsDropped ? `Bỏ ${r.tabsDropped} trang có khóa` : '', tip: `${file.name}${r.column ? ': cột "name"' : ': mọi ô có dạng email'}` };
  } catch (err) {
    return refuse(/quá lớn/.test(err.message) ? 'File quá 20 MB' : 'Không đọc được file');
  }
  if (Q !== q) return;
  q.fileErr = '';
  if (isScreen('create')) renderCreate('#q2-drop');
}

async function createGo() {
  const p = createPlan();
  if (p.why || Q.busy || Q.ask) return;
  const q = Q; // the dialog being sent: another may be opened while the answer is on its way
  q.busy = true;
  updateCreate();
  try {
    // A new group goes by name: the server makes it only once nothing refuses and a profile is about to exist.
    const body = { groupId: p.group.id ?? '0', ...(p.group.isNew && !p.linkOnly ? { groupName: p.group.name } : {}), tabs: p.tabs, saveTabs: Q.saveTabs };
    const slots = p.linkOnly ? [] : proxySlots(p);
    const picks = liveProxyPicks(slots);
    if (p.byEmail) {
      // Every entry as given: the server classifies them again and shows each skipped one in the job.
      Object.assign(body, { mode: 'email', emails: p.entries });
      const own = Object.entries(Q.rowTabs).filter(([e]) => p.make.includes(e));
      if (own.length) body.rowTabs = Object.fromEntries(own);
      if (picks.size) body.proxies = Object.fromEntries(picks);
    } else {
      if (p.mk) {
        body.newEmail = { tag: Q.mailTag.trim(), domain: Q.domain, sub: Q.domain && Q.subOn && rootNow()?.subs.length ? Q.sub : '', names: p.names };
      }
      if (picks.size) body.proxyIds = slots.map((x) => picks.get(x.key) ?? '');
      if (Q.count > 1) Object.assign(body, { mode: 'count', count: Q.count, prefix: p.name });
      else Object.assign(body, { mode: 'email', emails: [], ...(p.mk ? {} : { name: p.name }) });
    }
    if (slots.length && Q.pw.way === 'tag') body.proxyTag = Q.pw.tag;
    if (slots.length && p.pasted) body.proxyLines = p.pasted.text;
    const job = await act('quick-create', body);
    q.pw.text = ''; // sent: the pasted logins leave the page
    q.pp = newPaste();
    if (body.saveTabs) S.config.startTabs = p.tabs;
    S.selected.clear();
    KEPT.delete(q.key); // sent: no draft of it comes back
    if (Q === q) Q = null;
    else q.keep = false;
    progressDialog(job.id);
  } catch (err) {
    scheduleVault(500); // a refusal may come after the emails were already added to the vault
    q.busy = false; // act() said why in a toast
    if (Q === q) updateCreate();
  }
}

// ---- Cài đặt: Proxy · Cấu hình profile · Hệ thống, in the same dialog layer -----------------------------------------
const SET = { section: 'proxy', resume: null, fromCreate: false, ask: null, pfilter: '', open: null, paste: '', pasteTag: '', bulkTag: '', ticked: new Set(), tagging: false, adding: 0, results: null, delAsk: false, delJob: null, delSending: false, delErr: new Map(), delErrFresh: false, delTrash: new Map(), binUnknown: null, kern: null, kernAt: null, sysDirty: false, hash: false };
const SECTIONS_SET = [['proxy', 'Proxy'], ['config', 'Cấu hình profile'], ['system', 'Hệ thống']];
// Owner 2026-12-03: «hệ thống thì k cần cho vào cài đặt ở tạo profile đâu».
const sections = () => (SET.fromCreate ? SECTIONS_SET.filter(([k]) => k !== 'system') : SECTIONS_SET);
const kernDirty = () => Boolean(SET.kern && SET.kernAt && SET.kern.some((r, i) => String(r.weight) !== String(SET.kernAt[i].weight)));
const sectionDirty = () => (SET.section === 'config' ? dirtyItems().length > 0 || kernDirty() : SET.section === 'system' ? SET.sysDirty : false);

function openSettings(section = 'proxy', fromCreate) {
  if (fromCreate !== undefined) {
    SET.fromCreate = fromCreate && Boolean(Q);
    SET.resume = null; // a fresh visit: no create waits on it unless openKeySettings says so
    SET.paste = ''; // pasted logins do not outlive the visit
    SET.pasteTag = SET.bulkTag = '';
    SET.ticked = new Set();
    SET.open = null;
  }
  SET.section = sections().some(([k]) => k === section) ? section : 'proxy';
  section = SET.section;
  SET.ask = null;
  const dlg = shell('settings', 'q2-set');
  if (SET.fromCreate) dlg.setAttribute('aria-label', 'Cài đặt'); // the title is not drawn: the way back is the button
  else dlg.removeAttribute('aria-label');
  renderSettings();
  if (!dlg.open) dlg.showModal();
  ($('#q2-back', dlg) || $(`[data-q2-sect="${section}"]`, dlg)).focus({ preventScroll: true });
  if (section === 'config') {
    showPreviewTab(!CFG.view);
    loadKernels();
  } else if (section === 'proxy') {
    loadProxyBook().then(() => {
      if (isScreen('settings') && SET.section === 'proxy') renderSettings();
      checkReach();
    });
    loadProxyCountries().then(() => isScreen('settings') && SET.section === 'proxy' && renderSettings());
  }
}
const exitSettings = () => (SET.fromCreate && Q ? renderCreate('#q2-to-set') : DLG().close());
/** Leave the section: unsaved changes ask Lưu / Bỏ first (one line in the footer, never a second dialog). */
function leaveSettings(then) {
  if (!sectionDirty()) return then();
  settingsAsk({
    text: 'Lưu thay đổi?', no: 'Bỏ', yes: 'Lưu',
    onNo: () => { discardSection(); then(); },
    onYes: async () => { if (await saveSection() && !resumeCreate()) then(); },
  });
}
function discardSection() {
  if (SET.section === 'config') {
    CFG.draft = {};
    CFG.forecast = CFG.view?.forecast ?? null;
    CFG.seq++;
    CFG.busy = false;
    if (SET.kernAt) SET.kern = SET.kernAt.map((r) => ({ ...r }));
  }
  SET.sysDirty = false;
}
async function saveSection() {
  if (SET.section === 'config') {
    if (kernDirty() && !(await saveKernels())) return false;
    if (dirtyItems().length) return cfgSave();
    return true;
  }
  if (SET.section === 'system') return saveSystem();
  return true;
}
function settingsAsk(ask) {
  SET.ask = ask;
  renderSettingsFoot();
  if (ask) $('#q2-ask-yes')?.focus();
}

/** A plain dialog opened from Cài đặt: closing it (Esc, ×, Hủy, done) steps back to the section, never further. */
async function fromSettings(open, section) {
  await open();
  const dlg = DLG();
  if (!dlg.open || dlg.dataset.screen) return; // it could not open (the reason was said)
  // The close event of the Cài đặt screen it replaced may still be on its way: only a dialog really closed counts.
  dlg.onclose = () => { if (!dlg.open) openSettings(section); };
}

function renderSettings() {
  const dlg = DLG();
  if (SET.section !== 'proxy') SET.acc = null;
  const body = SET.section === 'proxy' ? sectProxy() : SET.section === 'config' ? sectConfig() : sectSystem();
  const held = dlg.contains(document.activeElement) && document.activeElement.tagName === 'BUTTON' ? document.activeElement.id : ''; // a late redraw keeps a button's focus
  const sb = $('#q2-sb', dlg);
  const top = sb?.dataset.section === SET.section ? sb.scrollTop : 0;
  const listTop = sb?.dataset.section === SET.section ? $('.q2-plist', sb)?.scrollTop ?? 0 : 0; // the list's own frame
  dlg.innerHTML = `
    <div class="q2-head"><div class="q2-head-l">${SET.fromCreate ? '<button class="btn q2-backbtn" type="button" id="q2-back" aria-label="Quay lại"><span aria-hidden="true">‹</span>Quay lại</button>' : ''}<h2 id="q2-title"${SET.fromCreate ? ' class="sr-only"' : ''}>Cài đặt</h2></div>
      <div class="q2-tabs" role="tablist" aria-label="Mục cài đặt">${sections().map(([k, l]) => `<button type="button" role="tab" id="q2-tab-${k}" data-q2-sect="${k}" aria-controls="q2-sb" aria-selected="${SET.section === k}" tabindex="${SET.section === k ? 0 : -1}">${l}</button>`).join('')}</div>
      <div class="q2-head-r">${SET.fromCreate ? '' : `<button class="icon-btn" type="button" id="q2-close" aria-label="Đóng">${icon('close')}</button>`}</div></div>
    <div class="q2-body" id="q2-sb" role="tabpanel" aria-labelledby="q2-tab-${SET.section}" data-section="${SET.section}">${body}</div>
    <div class="q2-foot" id="q2-sf"></div>`;
  $('#q2-sb', dlg).scrollTop = top;
  fitProxyList();
  if (listTop) $('.q2-plist', dlg).scrollTop = listTop;
  const all = $('#q2-tickall', dlg);
  if (all) all.indeterminate = SET.ticked.size > 0 && !all.checked;
  renderSettingsFoot();
  if (SET.section === 'proxy') loadAccounts();
  if (SET.section === 'config') renderConfig();
  wireSettings(dlg);
  if (held) $(`#${held}`, dlg)?.focus({ preventScroll: true });
}

/** The list of proxies shows whole rows only: its height is the head and a whole number of rows (it scrolls, the last row is never cut). */
function fitProxyList() {
  const list = $('.q2-plist', DLG());
  if (!list || !matchMedia('(min-width: 1024px)').matches) return;
  list.style.maxHeight = '';
  const row = $('.q2-prow', list);
  const head = $('.q2-phead', list);
  if (!row || !head || list.scrollHeight <= list.clientHeight + 1) return;
  const rows = Math.max(3, Math.floor((list.clientHeight - head.offsetHeight - 2) / row.offsetHeight));
  list.style.maxHeight = `${head.offsetHeight + rows * row.offsetHeight + 2}px`;
}
if (typeof addEventListener === 'function') addEventListener('resize', () => isScreen('settings') && fitProxyList());

function renderSettingsFoot() {
  const foot = $('#q2-sf');
  if (!foot) return;
  foot.classList.toggle('ask', Boolean(SET.ask));
  if (SET.ask) {
    foot.innerHTML = `<div class="q2-sum">${esc(SET.ask.text)}</div><div class="q2-acts"><button class="btn" type="button" id="q2-ask-no">${esc(SET.ask.no)}</button><button class="btn btn-primary" type="button" id="q2-ask-yes">${esc(SET.ask.yes)}</button></div>`;
    return;
  }
  if (SET.section === 'proxy') {
    const rows = bookRows().filter((x) => !x.test);
    foot.innerHTML = !PXB.known ? '<div class="q2-sum"><span class="muted">—</span></div><div class="q2-acts"><button class="btn btn-primary" type="button" id="q2-done">' + (SET.fromCreate ? 'Về Tạo profile' : 'Xong') + '</button></div>' : `<div class="q2-sum"><span><b class="num">${rows.length}</b> proxy · <b class="num">${rows.filter((x) => x.usedBy === 0 && !x.needsChange && !x.otherType && !noCountry(x) && !x.unsupported && !downWord(x)).length}</b> trống</span></div><div class="q2-acts"><button class="btn btn-primary" type="button" id="q2-done">${SET.fromCreate ? 'Về Tạo profile' : 'Xong'}</button></div>`;
  } else if (SET.section === 'config') {
    foot.innerHTML = `<div class="q2-sum"></div><div class="q2-acts"><button class="btn" type="button" id="cfg-reset">Đặt lại mặc định</button><button class="btn btn-ghost" type="button" id="cfg-discard" disabled>Bỏ thay đổi</button><button class="btn btn-primary" type="button" id="cfg-save" disabled>Lưu</button></div>`;
    renderButtons();
  } else {
    foot.innerHTML = `<div class="q2-sum"></div><div class="q2-acts"><button class="btn btn-primary" type="button" id="q2-sys-save" ${SET.sysDirty ? '' : 'disabled title="Chưa có thay đổi"'}>Lưu</button></div>`;
  }
}

function wireSettings(dlg) {
  dlg.onclick = async (e) => {
    const t = e.target.closest('button');
    if (e.target.closest('.q2-ptick')) return; // a tick is not a press on the row
    // A proxy row opens its detail wherever it is pressed (the name is its button, for the keyboard).
    const row = e.target.closest('[data-q2-row]');
    if (row && (!t || t.dataset.q2Open)) return openProxy(row.dataset.q2Row);
    if (!t || t.id?.startsWith('cfg-') || t.dataset.cfg || t.dataset.cfgKey) return; // Cấu hình: configClick (app.js)
    const d = t.dataset;
    if (t.id === 'q2-back' || t.id === 'q2-close') leaveSettings(exitSettings);
    else if (t.id === 'q2-done') exitSettings();
    else if (d.q2Sect && d.q2Sect !== SET.section) leaveSettings(() => openSettings(d.q2Sect));
    else if (t.id === 'q2-ask-no') {
      const a = SET.ask;
      settingsAsk(null);
      a.onNo?.();
    } else if (t.id === 'q2-ask-yes') {
      const a = SET.ask;
      t.disabled = true;
      t.setAttribute('aria-busy', 'true');
      try {
        await a.onYes();
      } finally {
        if (SET.ask === a) settingsAsk(null);
      }
    } else if (t.id === 'q2-sys-save') saveSystem().then((ok) => ok && resumeCreate());
    else if (t.id === 'q2-sys-add') leaveSettings(() => fromSettings(addEmailsDialog, 'system'));
    else if (t.id === 'q2-ker-more') leaveSettings(() => fromSettings(kernelsDialog, 'config'));
    else if (d.q2Pf !== undefined) {
      SET.pfilter = d.q2Pf;
      keepFocus(`[data-q2-pf="${CSS.escape(d.q2Pf)}"]`);
    } else if (t.id === 'q2-det-x') closeProxy();
    else if (d.q2Untag) writeTags(d.q2Untag, (row) => row.tags.filter((x) => x !== d.q2T));
    else if (t.id === 'q2-px-add') addProxies();
    else if (d.q2Tags) tagTicked(d.q2Tags);
    else if (t.id === 'q2-copy') copyTicked();
    else if (t.id === 'q2-del') {
      SET.delAsk = true;
      SET.binUnknown = null;
      keepFocus('#q2-del-no');
      // profiles already in the AdsPower bin whose proxy nothing knows: said beside the question (a server without the route says nothing)
      api('/api/proxy-book/bin-unknown').then((r) => { if (SET.delAsk) { SET.binUnknown = r.binUnknown; keepFocus('#q2-del-no'); } }, () => {});
    } else if (t.id === 'q2-del-no') {
      SET.delAsk = false;
      keepFocus('#q2-del');
    } else if (t.id === 'q2-del-yes') deleteTicked();
    else if (t.id === 'q2-untick') {
      SET.ticked.clear();
      keepFocus('#q2-tickall');
    }
  };
  dlg.onkeydown = (e) => {
    const t = e.target;
    if (t.dataset?.q2Sect && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      const tabs = sections();
      const i = tabs.findIndex(([k]) => k === SET.section);
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length][0];
      leaveSettings(() => openSettings(next));
    } else if (t.id === 'q2-tagin' && e.key === 'Enter') {
      e.preventDefault();
      const tag = t.value.trim();
      if (tag) writeTags(SET.open, (row) => [...new Set([...row.tags, tag])]);
    } else if (e.key === 'Escape') {
      e.preventDefault(); // a second Esc in a row is not cancelable as a dialog "cancel" in Chrome
      // One step back each time: the footer question, then the proxy detail, then the screen.
      if (SET.ask) settingsAsk(null);
      else if (SET.section === 'proxy' && SET.delAsk) {
        SET.delAsk = false;
        keepFocus('#q2-del');
      } else if (SET.section === 'proxy' && SET.open) {
        if (t.dataset?.q2Note) t.value = bookRows().find((x) => x.proxyId === t.dataset.q2Note)?.note ?? '';
        if (t.dataset?.q2Name) t.value = bookRows().find((x) => x.proxyId === t.dataset.q2Name)?.name ?? ''; // Esc drops the typing
        closeProxy();
      } else leaveSettings(exitSettings);
    } else if (t.id === 'q2-bulktag' && e.key === 'Enter') {
      e.preventDefault();
      tagTicked('add');
    } else if ((t.dataset?.q2Name || t.dataset?.q2Note) && e.key === 'Enter') t.blur();
    else if (e.key === 'Enter' && t.dataset?.q2Open) e.stopPropagation();
  };
  dlg.oninput = (e) => {
    const t = e.target;
    if (t.id === 'q2-paste') {
      SET.paste = t.value;
      const b = $('#q2-px-add');
      const why = pasteRefusal(t.value);
      b.disabled = Boolean(why) || SET.adding > 0;
      b.className = `btn ${why ? '' : 'btn-primary'}`;
      b.title = why;
    } else if (t.id === 'q2-paste-tag') SET.pasteTag = t.value;
    else if (t.id === 'q2-bulktag') {
      SET.bulkTag = t.value;
      for (const b of $$('[data-q2-tags]', dlg)) lockButton(b, t.value.trim() ? '' : 'Chưa có tag');
    } else if (t.dataset.q2Kern !== undefined) {
      SET.kern[Number(t.dataset.q2Kern)].weight = t.value.trim() === '' ? '' : Number(t.value);
      renderButtons();
    } else if (t.id === 'q2-plan' || t.id === 'q2-mailkey') {
      const was = SET.sysDirty;
      SET.sysDirty = $('#q2-plan').value !== String(S.vault?.limitStated ?? '') || $('#q2-mailkey').value.trim() !== '';
      if (was !== SET.sysDirty) renderSettingsFoot();
    }
  };
  dlg.onchange = (e) => {
    const t = e.target;
    if (t.dataset?.q2Name) renameProxy(t.dataset.q2Name, t);
    else if (t.dataset?.q2Note) writeNote(t.dataset.q2Note, t);
    else if (t.dataset?.q2Tick !== undefined) {
      SET.delAsk = false;
      if (t.checked) SET.ticked.add(t.dataset.q2Tick);
      else SET.ticked.delete(t.dataset.q2Tick);
      keepFocus(`[data-q2-tick="${CSS.escape(t.dataset.q2Tick)}"]`);
    } else if (t.id === 'q2-tickall') {
      const shown = tickable();
      SET.ticked = new Set(t.checked ? shown.map((x) => x.proxyId) : []);
      keepFocus('#q2-tickall');
    }
  };
}
function keepFocus(sel) {
  renderSettings();
  if (sel) $(sel, DLG())?.focus({ preventScroll: true });
}

// Proxy section: on the left the add box, or the detail of the row pressed; on the right one entry per proxy with all
// of it said and the accounts on it (owner 2026-12-03: «thể hiện tài khoản luôn không cần làm nhiều cột đâu»), which
// does not move when the left side changes. Off: read-only vault data, writes disabled.
const pxbShown = () => bookRows().filter((x) => !x.test || S.showTest);
/** The rows in the list as filtered: what "chọn tất cả" ticks, and the only ticks kept. */
const tickable = () => pxbShown().filter((x) => !SET.pfilter || x.tags.includes(SET.pfilter));
const isChecking = (id) => [...S.jobs.values()].some((j) => j.kind === 'probe' && ['queued', 'running'].includes(j.status)
  && (j.items ?? []).some((it) => it.key === `proxy:${id}` && ['pending', 'working'].includes(it.status)));
const SPIN = '<span class="spin" role="status" aria-label="Đang xử lý"></span>';
const countryCell = (x) => countryFlag(x.country) || (isChecking(x.proxyId) ? SPIN : '—');
/** The way out of a proxy: its exit IP as it is (no label), then its country's flag; no IP, only the flag. */
// One rule for every row: the flag first, then the exit IP in full (never cut), else the country code, else "—".
const exitHtml = (x) => `<span class="q2-pcc">${countryCell(x)}${x.exitIp ? `<span class="q2-pip" title="${esc(x.exitIp)}">${esc(x.exitIp)}</span>` : /^[A-Za-z]{2}$/.test(x.country ?? '') ? `<span class="q2-pcode">${esc(x.country.toUpperCase())}</span>` : ''}</span>`;
const OTHER_TYPE = 'Loại không dùng'; // a saved proxy of a kind never given out: its raw kind is not offered as a choice
const addressOf = (x) => `${x.host ?? ''}:${x.port ?? ''}`;
/** Which saved proxies connect (server: proxy-reach.js, their logins stay there). Asked when the list is opened. */
const PX_LOST = 'Mất kết nối';
const PX_AUTH = 'Sai đăng nhập';
/** The word of a proxy whose connection test failed lately ('lost' | 'auth' from the server or this page's test), or ''. */
const downWord = (x) => ({ lost: PX_LOST, auth: PX_AUTH })[REACH.by.get(x.proxyId)] ?? '';
const REACH = { by: new Map(), at: 0, busy: false };
const REACH_BATCH = 25; // a request ends well inside its time even when every proxy of it is dead
function checkReach() {
  if (!PXB.on || REACH.busy) return;
  const stale = Date.now() - REACH.at >= 60_000;
  const ids = (PXB.proxies ?? []).map((x) => x.proxyId).filter((id) => stale || !REACH.by.has(id));
  if (!ids.length) return;
  const redraw = () => isScreen('settings') && SET.section === 'proxy' && keepFocus(document.activeElement?.id ? `#${document.activeElement.id}` : null);
  REACH.busy = true;
  if (stale) REACH.at = Date.now();
  (async () => {
    for (let i = 0; i < ids.length; i += REACH_BATCH) {
      const part = ids.slice(i, i + REACH_BATCH);
      for (const id of part) REACH.by.delete(id);
      const r = await api('/api/proxy-book/reach', { proxyIds: part }, { timeout: 180_000 });
      for (const [id, state] of Object.entries(r.results)) REACH.by.set(id, state);
      redraw();
    }
  })().catch(() => (REACH.at = 0)) // no answer: those stay "Chưa thử", asked again next time
    .finally(() => {
      REACH.busy = false;
      redraw();
    });
  redraw();
}
/** [dot class, words, tooltip] of a proxy's state; a use count comes without a dot while it connects. */
function proxyState(x) {
  const lost = downWord(x);
  // In use: the number of profiles on it; a red dot when it does not connect. Free: "Trống" only once it connected.
  if (x.usedBy) return [lost ? 'bad' : '', `Đang dùng ${x.usedBy}`, lost];
  if (lost) return ['bad', lost];
  const tried = REACH.by.has(x.proxyId); // 'ok', or 'unknown' for a kind that is not tried
  if (x.otherType) return ['', 'Chưa dùng'];
  if (x.needsChange) return ['warn', 'Cần đổi'];
  if (noCountry(x)) return ['warn', isChecking(x.proxyId) ? 'Chờ' : 'Chưa rõ nước'];
  if (x.unsupported) return ['warn', 'Chưa hỗ trợ'];
  if (!tried) return ['', REACH.busy ? 'Đang thử' : 'Chưa thử'];
  return ['good', 'Trống'];
}
const stateHtml = (x) => { const [dot, text, tip] = proxyState(x); return `${dot ? `<span class="dot ${dot}" aria-hidden="true"></span>` : ''}${tip ? `<span title="${tip}">${esc(text)}<span class="sr-only"> · ${tip}</span></span>` : esc(text)}`; };
const protoHtml = (x) => (x.otherType ? `<small>${OTHER_TYPE}</small>` : esc(x.type || '—'));
/** The proxy's login user (never a password): cut with … when long, all of it in the title. */
// The second line of the account column: the user, and `:password` once Cài đặt › Proxy has read it (owner 2026-12-04,
// «dòng 2 là user pass»). The password is only ever in this cell's text and title, and in SET.acc while the dialog is open.
const loginText = (x) => { const a = SET.acc?.get(x.proxyId); return a?.password ? `${a.user || x.user}:${a.password}` : x.user; };
const userHtml = (x) => { const t = loginText(x); return `<span class="q2-puser" data-q2-acc="${esc(x.proxyId)}" title="${esc(t || 'Chưa có user')}"><span class="sr-only">User </span><span class="q2-pu-t">${esc(t || '—')}</span></span>`; };
/** Read the logins of the listed proxies, 200 at a time, and put them into the cells in place (the cell is one line, cut with …: nothing moves). */
async function loadAccounts() {
  if (!S.config?.proxyAccounts || !PXB.on || !PXB.proxies?.length || !isScreen('settings') || SET.section !== 'proxy') return;
  if (SET.accBusy) return;
  SET.accBusy = true;
  SET.acc ??= new Map();
  const acc = SET.acc;
  const todo = PXB.proxies.map((x) => x.proxyId).filter((id) => !acc.has(id));
  for (let i = 0; i < todo.length && SET.acc === acc; i += 200) {
    const part = todo.slice(i, i + 200);
    try {
      const r = await api('/api/proxy-book/accounts', { proxyIds: part });
      if (SET.acc !== acc) break; // closed meanwhile: the logins are dropped
      for (const a of r.accounts) acc.set(a.proxyId, a);
    } catch {
      for (const id of part) acc.set(id, { proxyId: id, user: '', password: '' }); // no login shown, the user stays
    }
    if (SET.acc === acc && isScreen('settings') && SET.section === 'proxy') {
      for (const el of $$('[data-q2-acc]', DLG())) {
        const x = PXB.proxies.find((y) => y.proxyId === el.dataset.q2Acc);
        const t = x ? loginText(x) : '';
        if (t) { el.title = t; $('.q2-pu-t', el).textContent = t; }
      }
    }
  }
  SET.accBusy = false;
}
const tagChip = (x, t) => `<span class="px-tag${x.appTags.includes(t) ? ' app' : ''}"${x.appTags.includes(t) ? ' title="Tag của AdsPower: chỉ đọc"' : ''}>${esc(t)}</span>`;
/** Who is on a proxy: its profiles (by the email on them, else their name), and vault emails that keep it without one. */
function accountsOn(x) {
  if (!PXB.on) return (x.users ?? []).map((u) => ({ no: '', name: String(u), held: false }));
  const accounts = S.vault?.accounts ?? [];
  const listed = new Set(x.profiles.map((p) => p.id));
  return [
    ...x.profiles.map((p) => ({ no: p.no, name: accounts.find((a) => a.profile?.id === p.id)?.email ?? p.name, held: false })),
    ...accounts.filter((a) => String(a.proxy?.id) === x.proxyId && !listed.has(a.profile?.id)).map((a) => ({ no: '', name: a.email, held: true })),
  ];
}
const accountHtml = (u) => `${u.no ? `<b class="num">#${esc(u.no)}</b> ` : ''}${esc(u.name)}${u.held ? ' <small>đang giữ</small>' : ''}`;
const accountText = (u) => `${u.no ? `#${u.no} ` : ''}${u.name}${u.held ? ' (đang giữ)' : ''}`;
/** Under a proxy's name: what became of a delete, else its state and who is on it (the first, then how many more). */
/** Line 2 of the table row after the protocol: how many profiles are on it, or its state. Who they are: in the detail only. */
function pxUse(x) {
  const refused = SET.delErr.get(x.proxyId);
  if (refused) return `<span class="q2-pst err-text" title="${esc(refused)}">${esc(refused)}</span>`;
  const [dot, text, tip] = proxyState(x);
  const word = text.replace(/^Đang dùng (\d+)$/, '$1 profile');
  return `<span class="q2-dotsep" aria-hidden="true">·</span><span class="q2-pst">${dot ? `<span class="dot ${dot}" aria-hidden="true"></span>` : ''}${tip ? `<span title="${tip}">${esc(word)}<span class="sr-only"> · ${tip}</span></span>` : esc(word)}</span>`;
}
/** The short name of a proxy in the table: the one given to it, else the first label of its host (an IP stays whole).
 *  The whole address is column 2 and the tooltip. */
function proxyShort(x, all) {
  const given = proxyTitle(x);
  if (x?.name && given === x.name) return given;
  const host = String(x?.host ?? '');
  if (/^[\d.]+$/.test(host) || host.includes(':')) return host;
  const label = host.split('.')[0] || host;
  // Two unnamed proxies of one first label (pw1.a.example, pw1.b.example) would look the same: the whole host then.
  const same = all ? all.filter((y) => y !== x && !(y?.name && proxyTitle(y) === y.name) && String(y?.host ?? '').split('.')[0] === label && String(y?.host ?? '') !== host).length : 0;
  return same ? host : label;
}
/** Why a ticked proxy cannot be deleted, or ''. The server refuses these again. */
const keptWhy = (x) => (x.usedBy ? 'Đang dùng' : accountsOn(x).length ? 'Dành cho email' : x.test ? 'Proxy thử' : '');
/** The bar of the ticked proxies: tag them, delete them; the delete is asked once, in the same place. */
function tickBar(all, shown, lock) {
  const ticked = shown.filter((x) => SET.ticked.has(x.proxyId));
  const go = ticked.filter((x) => !keptWhy(x));
  const kept = ticked.length - go.length;
  if (SET.delAsk && go.length) {
    return `<div class="q2-tickbar" role="alertdialog" aria-label="Xóa proxy"><span class="q2-ask-t">Xóa ${go.length} proxy khỏi AdsPower?</span>${SET.binUnknown > 0 ? `<span class="q2-sub warn-t">${SET.binUnknown} profile đã xóa không rõ proxy</span>` : ''}${kept ? `<span class="q2-sub">Giữ lại ${kept} đang dùng</span>` : ''}<button class="btn btn-sm" type="button" id="q2-del-no">Hủy</button><button class="btn btn-sm btn-danger" type="button" id="q2-del-yes">Xóa</button></div>`;
  }
  const busy = SET.delSending || SET.delJob;
  const why = busy ? 'Đang xóa' : !go.length ? 'Proxy đang dùng: giữ' : go.length > PX_DELETE_MAX ? `Tối đa ${PX_DELETE_MAX} proxy` : '';
  // "Sao chép": needs a server that has the route (config.proxyCopy); up to PX_COPY_MAX at a time
  const copy = S.config.proxyCopy ? `<button class="btn btn-sm" type="button" id="q2-copy" ${SET.copying ? 'aria-busy="true" disabled' : ticked.length > PX_COPY_MAX ? `disabled title="Tối đa ${PX_COPY_MAX} proxy"` : ''}>${icon('copy')}Sao chép</button>` : '';
  const del = S.config.proxyEdit ? `<button class="btn btn-sm" type="button" id="q2-del" ${why ? `disabled title="${why}"` : ''}>${icon('trash')}Xóa</button>` : '';
  return `<div class="q2-tickbar">${all}<input class="input" id="q2-bulktag" list="q2-bulk-tags" maxlength="30" placeholder="Tag" aria-label="Tag cho proxy đã chọn" autocomplete="off" value="${esc(SET.bulkTag)}"><datalist id="q2-bulk-tags">${PXB.tags.map((t) => `<option value="${esc(t)}">`).join('')}</datalist><button class="btn btn-sm" type="button" data-q2-tags="add" ${lock}>Gắn tag</button><button class="btn btn-sm" type="button" data-q2-tags="remove" ${lock}>Gỡ tag</button>${copy}${del}<button class="btn btn-sm btn-ghost" type="button" id="q2-untick">Bỏ chọn</button>${SET.tagging || busy ? SPIN : ''}</div>`;
}
/** The one toast of a copy: how many went to the clipboard and how many could not be written as a line. */
const copyMessage = (got, failed) => (!got ? { msg: `${failed} proxy không chép được`, tone: 'bad' }
  : failed ? { msg: `Đã chép ${got} · ${failed} không chép được`, tone: 'bad' } : { msg: `Đã chép ${got} proxy`, tone: '' });
const PX_COPY_MAX = 200; // the server takes this many a call
/**
 * "Sao chép" (owner 2026-12-04, «Đủ cả mật khẩu»): the ticked proxies as lines, in table order, straight to the
 * clipboard. The only place a proxy password reaches the page: it is never put in the DOM, never kept in a variable
 * past this call, never in the URL, a toast or the console.
 */
async function copyTicked() {
  const ids = pxbShown().filter((x) => SET.ticked.has(x.proxyId) && (!SET.pfilter || x.tags.includes(SET.pfilter))).map((x) => x.proxyId);
  if (!ids.length || ids.length > PX_COPY_MAX || SET.copying) return;
  SET.copying = true;
  keepFocus('#q2-copy');
  let msg = 'Chưa chép được';
  let tone = 'bad';
  try {
    const { lines } = await api('/api/proxy-book/lines', { proxyIds: ids }, { timeout: 60_000 });
    const got = lines.filter((x) => x.line);
    const failed = lines.length - got.length;
    if (got.length) await navigator.clipboard.writeText(got.map((x) => x.line).join('\n'));
    ({ msg, tone } = copyMessage(got.length, failed));
  } catch {
    msg = 'Chưa chép được';
  }
  SET.copying = false;
  toast(msg, tone);
  if (isScreen('settings') && SET.section === 'proxy') renderSettings();
}
const PX_DELETE_MAX = 50; // the back end takes this many a call
/** "Xóa" confirmed: the ticked proxies nothing keeps. The answer is a job; its rows say what became of each. */
async function deleteTicked() {
  const rows = pxbShown().filter((x) => SET.ticked.has(x.proxyId));
  const go = rows.filter((x) => !keptWhy(x)).map((x) => x.proxyId);
  SET.delAsk = false;
  if (!go.length || go.length > PX_DELETE_MAX || SET.delSending || SET.delJob) return;
  SET.delSending = true;
  SET.delErr = new Map(rows.filter(keptWhy).map((x) => [x.proxyId, `${keptWhy(x)}: giữ lại`]));
  keepFocus(null);
  try {
    const { job } = await api('/api/proxy-book/delete', { proxyIds: go }, { timeout: 60_000 });
    upsertJob(job);
    SET.delJob = job.id;
    SET.delSending = false;
    const now = S.jobs.get(job.id);
    if (!['queued', 'running'].includes(now.status)) return endProxyDelete(now);
  } catch (err) {
    SET.delSending = false;
    toast(err.message, 'bad');
  }
  redrawProxies();
}
function redrawProxies() {
  if (isScreen('settings') && SET.section === 'proxy') keepFocus(document.activeElement?.id ? `#${document.activeElement.id}` : null);
}
/** The delete job ended: what is gone leaves the ticks, the rest says why in its row. */
function endProxyDelete(job) {
  if (SET.delJob !== job.id) return;
  SET.delJob = null;
  SET.delSending = false;
  SET.delTrash = new Map(); // the refusals the page itself wrote when the question was answered stay
  const r = job.result;
  for (const it of job.items ?? []) {
    if (['done', 'skipped'].includes(it.status)) SET.ticked.delete(it.key);
    else if (it.status === 'cancelled') continue; // never sent: stays ticked, the button is open again
    else if (it.status === 'unknown') SET.delErr.set(it.key, 'Chưa rõ');
    else if (it.status === 'warn' && it.info?.kept) SET.delErr.set(it.key, it.detail || 'Giữ lại');
    else SET.delErr.set(it.key, it.detail || 'Chưa xóa được');
    if (Array.isArray(it.info?.trash)) SET.delTrash.set(it.key, it.info.trash);
  }
  SET.delErrFresh = true; // the next list read keeps these; the one after clears them
  // ONE message: the server's own sentence (a job that broke half way has none)
  const said = r?.summary || (job.status === 'interrupted' ? 'Xóa bị ngắt: đọc lại' : job.status === 'failed' ? job.error || 'Chưa xóa được' : '');
  if (said) toast(said, job.status === 'done' && !r?.failed && !r?.unknown ? '' : 'bad');
  PXB.at = 0;
  loadProxyBook().then(redrawProxies);
}
/** The note typed in a proxy's detail, kept by this tool. */
async function writeNote(id, input) {
  const was = bookRows().find((x) => x.proxyId === id)?.note ?? '';
  const note = input.value.trim();
  if (note === was) return;
  try {
    const r = await api('/api/proxy-book/note', { proxyId: id, note }, { timeout: 30_000 });
    const row = PXB.proxies?.find((x) => x.proxyId === id);
    if (row) row.note = r.note;
  } catch (err) {
    toast(err.message, 'bad');
    input.value = was;
  }
  redrawProxies();
}
/** Every profile on a proxy, said in full: its number, who it is, its group, open or closed. */
function usersHtml(x) {
  const listed = new Set(x.profiles.map((p) => p.id));
  const rows = accountsOn(x);
  const lines = x.profiles.map((p, i) => {
    const live = S.snap?.profiles.find((q) => q.id === p.id);
    const group = (S.snap?.groups ?? []).find((g) => String(g.id) === String(live?.groupId))?.name;
    const u = rows[i];
    const state = live ? (isOpen(p.id) ? 'Đang mở' : 'Đang đóng') : '';
    const facts = [state, group ?? ''].filter(Boolean).join(' · ');
    // one line: number · name, then the group (the only part that may be cut) at the right, or open / closed when it has no group; both are in the tooltip
    return `<li title="${esc([accountText(u), facts].filter(Boolean).join(' · '))}"><span class="q2-uu">${accountHtml(u)}</span>${group || state ? `<small class="q2-ug">${esc(group || state)}</small>` : ''}</li>`;
  });
  for (const u of rows.filter((r) => r.held)) lines.push(`<li title="${esc(accountText(u))}">${esc(u.name)} <small>giữ, chưa có profile</small></li>`);
  for (const t of SET.delTrash.get(x.proxyId) ?? []) lines.push(`<li title="${esc(`${t.no ? `#${t.no} ` : ''}${t.name ?? ''} · Đã xóa`)}">${t.no ? `<b class="num">#${esc(t.no)}</b> ` : ''}${esc(t.name ?? '')} <small>Đã xóa</small></li>`);
  const more = x.usedBy - listed.size;
  if (more > 0) lines.push(`<li><small>Thêm ${more} profile chưa rõ</small></li>`);
  return lines.length ? `<ul class="q2-users">${lines.join('')}</ul>` : '<div class="q2-sub">Chưa profile nào dùng</div>';
}

function sectProxy() {
  const waiting = !PXB.known; // the first answer has not come: nothing is said about the proxies yet (no "0", no "off")
  const on = PXB.on || waiting;
  const rows = pxbShown();
  const tags = on ? PXB.tags : [];
  const shown = rows.filter((x) => !SET.pfilter || x.tags.includes(SET.pfilter));
  const open = on ? rows.find((x) => x.proxyId === SET.open) : null;
  if (!open) SET.open = null;
  // A tick that the filter hides would be tagged unseen: dropped.
  SET.ticked = new Set(shown.map((x) => x.proxyId).filter((id) => SET.ticked.has(id)));
  const ticks = SET.ticked.size;
  const lock = SET.tagging ? 'disabled' : SET.bulkTag.trim() ? '' : 'disabled title="Chưa có tag"';
  const all = !on || !shown.length || waiting ? '' : `<label class="check inline q2-all"><input type="checkbox" id="q2-tickall" ${ticks && ticks === shown.length ? 'checked' : ''} ${ticks ? '' : 'aria-label="Chọn tất cả"'}>${ticks ? `<span>Đã chọn ${ticks}</span>` : ''}</label>`;
  // With ticks the bar takes the filter's place: the list below does not move.
  if (!ticks) SET.delAsk = false;
  const head = ticks ? tickBar(all, shown, lock)
    : `<div class="q2-fchips" role="group" aria-label="Lọc theo tag">${all}<button class="q2-fchip" type="button" data-q2-pf="" aria-pressed="${!SET.pfilter}">Tất cả${waiting ? '' : ` <span class="n">${rows.length}</span>`}</button>${tags.map((t) => `<button class="q2-fchip" type="button" data-q2-pf="${esc(t)}" aria-pressed="${SET.pfilter === t}">${esc(t)} <span class="n">${rows.filter((x) => x.tags.includes(t)).length}</span></button>`).join('')}</div>`;
  const list = waiting ? `<div class="q2-plist" role="table" aria-label="Proxy" aria-busy="true"><div class="q2-phead act" role="row"><span></span><span role="columnheader">Proxy</span><span role="columnheader">Tài khoản</span><span role="columnheader">IP</span><span role="columnheader">Chú thích</span></div>${Array.from({ length: 12 }, () => '<div class="q2-prow act sk" role="row" aria-hidden="true"><span></span><span class="sk-line"></span><span class="sk-line"></span><span class="sk-line"></span><span class="sk-line"></span></div>').join('')}<span class="sr-only" role="status">Đang tải</span></div>` : `<div class="q2-plist" role="table" aria-label="Proxy">
      <div class="q2-phead${on ? ' act' : ''}" role="row">${on ? '<span role="columnheader" aria-label="Chọn"></span>' : ''}<span role="columnheader">Proxy</span><span role="columnheader">Tài khoản</span><span role="columnheader">IP</span><span role="columnheader">Chú thích</span></div>
      ${shown.map((x) => `<div class="q2-prow${on ? ' act' : ''}" role="row" ${on ? `data-q2-row="${esc(x.proxyId)}"` : ''} ${SET.open === x.proxyId ? 'aria-current="true"' : ''}>
        ${on ? `<label class="hit q2-ptick" role="cell"><input type="checkbox" data-q2-tick="${esc(x.proxyId)}" ${SET.ticked.has(x.proxyId) ? 'checked' : ''} aria-label="${esc(`Chọn ${proxyTitle(x)} cổng ${x.port}`)}"></label>` : ''}
        <span class="q2-pc" role="cell">
          <span class="q2-pname">${on ? `<button type="button" data-q2-open="${esc(x.proxyId)}" title="${esc(proxyTitle(x))}" aria-label="${esc(`${proxyShort(x, rows)} ${addressOf(x)}`)}">${esc(proxyShort(x, rows))}</button>` : `<span title="${PXB_OFF}">${esc(proxyShort(x, rows))}</span>`}${x.test ? '<small>TEST</small>' : ''}</span>
          <span class="q2-pline"><span class="q2-pty">${protoHtml(x)}</span>${pxUse(x)}</span></span>
        <span class="q2-pc" role="cell">
          <span class="q2-pline"><span class="q2-phost" title="${esc(addressOf(x))}">${esc(addressOf(x))}</span></span>
          <span class="q2-pline">${on ? userHtml(x) : ''}</span></span>
        <span class="q2-pc" role="cell"><span class="q2-pline q2-way">${exitHtml(x)}</span></span>
        <span class="q2-pc" role="cell">
          ${S.config.proxyEdit ? `<input class="q2-note-in" id="q2-cn-${esc(x.proxyId)}" data-q2-note="${esc(x.proxyId)}" value="${esc(x.note ?? '')}" placeholder="+" maxlength="200" autocomplete="off" aria-label="${esc(`${x.note ? 'Chú thích' : 'Thêm chú thích'} ${proxyTitle(x)}`)}">` : `<span class="q2-note" title="${esc(x.note ?? '')}">${esc(x.note ?? '')}</span>`}
          <span class="q2-tags" title="${esc(x.tags.join(', '))}">${x.tags.map((t) => tagChip(x, t)).join('')}</span></span></div>`).join('')}
    </div>`;
  const off = on ? '' : `disabled title="${PXB_OFF}"`;
  const side = open ? proxyDetail(open) : `<div class="q2-add"><label class="q2-lbl" for="q2-paste">Thêm proxy</label>
        <textarea class="input textarea" id="q2-paste" rows="8" spellcheck="false" autocomplete="off" placeholder="host:port:user:pass&#10;socks5://user:pass@host:port" ${off}>${esc(SET.paste)}</textarea>
        <label class="q2-lbl" for="q2-paste-tag">Gắn tag cho cả lô</label>
        <input class="input" id="q2-paste-tag" list="q2-add-tags" maxlength="30" placeholder="Không bắt buộc" autocomplete="off" value="${esc(SET.pasteTag)}" ${off}><datalist id="q2-add-tags">${tags.map((t) => `<option value="${esc(t)}">`).join('')}</datalist>
        <button class="btn ${pasteRefusal(SET.paste) ? '' : 'btn-primary'}" type="button" id="q2-px-add" ${!PXB.on || pasteRefusal(SET.paste) || SET.adding ? 'disabled' : ''} title="${PXB.on ? pasteRefusal(SET.paste) : waiting ? '' : PXB_OFF}">${SET.adding ? '<span class="spin" aria-hidden="true"></span>' : icon('plus')}Thêm</button>
        <div class="q2-res" id="q2-res" role="status">${addResultsHtml()}</div></div>`;
  return `<div class="q2-px">${side}
      <div class="q2-pside">
        ${head}
        ${list}
      </div></div>`;
}

/** The detail of one proxy: its name (written into AdsPower), its facts, its tags (kept by this tool), who uses it. */
function proxyDetail(x) {
  const note = S.config.proxyEdit ? `<div class="q2-fl"><label class="q2-lbl" for="q2-dnote">Chú thích</label>
      <input class="input" id="q2-dnote" data-q2-note="${esc(x.proxyId)}" value="${esc(x.note ?? '')}" placeholder="Không bắt buộc" maxlength="200" autocomplete="off"></div>` : '';
  return `<div class="q2-det" role="group" aria-label="${esc(proxyTitle(x))}">
    <div class="q2-det-h"><b class="cut">${esc(proxyTitle(x))}</b><button class="icon-btn" type="button" id="q2-det-x" aria-label="Đóng chi tiết" title="Đóng">${icon('close')}</button></div>
    <div class="q2-fl"><label class="q2-lbl" for="q2-dname">Tên</label>
      <input class="input" id="q2-dname" data-q2-name="${esc(x.proxyId)}" value="${esc(x.name)}" placeholder="${esc(x.host ?? '')}" maxlength="100" spellcheck="false" autocomplete="off"></div>
    <dl class="q2-facts"><dt>Giao thức</dt><dd>${x.otherType ? OTHER_TYPE : esc(x.type || '—')}</dd><dt>Địa chỉ</dt><dd class="mono">${esc(addressOf(x))}</dd><dt>User</dt><dd class="q2-duser mono" title="${esc(x.user ?? '')}">${esc(x.user || '—')}</dd><dt>IP</dt><dd class="q2-exit">${exitHtml(x)}</dd><dt>Trạng thái</dt><dd>${stateHtml(x)}</dd></dl>
    <div class="q2-fl"><span class="q2-lbl">Profile đang dùng</span>
      ${usersHtml(x)}</div>
    <div class="q2-fl"><label class="q2-lbl" for="q2-tagin">Tag</label>
      <div class="q2-dtags">${x.tags.map((t) => (x.appTags.includes(t) ? tagChip(x, t) : `<span class="px-tag x">${esc(t)}<button type="button" data-q2-untag="${esc(x.proxyId)}" data-q2-t="${esc(t)}" aria-label="Bỏ tag ${esc(t)}">${icon('close')}</button></span>`)).join('')}</div>
      <input class="input" id="q2-tagin" list="q2-tag-list" maxlength="30" placeholder="Thêm tag, rồi Enter" autocomplete="off">
      <datalist id="q2-tag-list">${PXB.tags.map((t) => `<option value="${esc(t)}">`).join('')}</datalist></div>
    ${note}</div>`;
}
function openProxy(id) {
  SET.open = id;
  renderSettings();
  if (matchMedia('(max-width: 1023px)').matches) $('#q2-sb', DLG()).scrollTop = 0; // one column: the detail is on top
  $('#q2-det-x', DLG())?.focus({ preventScroll: true });
}
function closeProxy() {
  const id = SET.open;
  SET.open = null;
  keepFocus(id ? `[data-q2-open="${CSS.escape(id)}"]` : null);
}

/** One line per pasted line: "SOCKS5 · VN", a spinner while the country is on its way, or 2-4 words of what went wrong. */
function addResultsHtml(r = SET.results, flag = null) {
  if (!r) return '';
  if (r.failed) return `<span class="err-text">${esc(r.failed)}</span>`;
  const job = r.job ? S.jobs.get(r.job) : null;
  return r.lines.map((x) => {
    if (x.error) return `<span class="err-text">${esc(x.error)}</span>`;
    const px = PXB.proxies?.find((p) => p.proxyId === x.proxyId);
    const item = job?.items?.find((it) => it.key === `proxy:${x.proxyId}`);
    const done = item && !['pending', 'working'].includes(item.status) ? item : null;
    const said = (code) => (flag && /^[A-Z]{2}$/.test(code) ? flag(code) : esc(code)); // in the proxy rows: the flag, not the letters
    const country = px?.country ? said(px.country)
      : done ? (done.status === 'done' ? said(done.detail) : `<span class="err-text">${esc(done.detail || 'Chưa rõ nước')}</span>`)
        : r.job && (!job || ['queued', 'running'].includes(job.status)) ? SPIN
          : `<span class="err-text">${esc(r.countryError ?? 'Chưa rõ nước')}</span>`;
    return `<span class="q2-rl">Dòng ${esc(x.line)}: ${isOtherType(x.type) ? OTHER_TYPE : esc(x.type)} · ${country}${x.existed ? ' · đã có' : ''}</span>`;
  }).join('');
}
/** The job that finds the countries of the lines just added moved on: only its lines and the rows are drawn again. */
function onAddJob(job) {
  if (Q?.pp.jobs.includes(job.id) && !['queued', 'running'].includes(job.status)) rereadBook();
  if (SET.results?.job !== job.id || !isScreen('settings') || SET.section !== 'proxy') return;
  const box = $('#q2-res');
  if (box) box.innerHTML = addResultsHtml();
}

/** Paste box -> server (parsed and dropped there). The box is emptied first: no login stays on the page. */
async function addProxies() {
  const box = $('#q2-paste');
  const text = box.value;
  if (!PXB.on || pasteRefusal(text)) return; // too many lines: the paste stays, to be cut down
  box.value = '';
  SET.paste = '';
  SET.adding = pastedLines(text);
  SET.results = null;
  renderSettings();
  try {
    // The back end may check the hosts for ~60 s before it saves (200 lines at 5 a second on top).
    const tag = SET.pasteTag.trim();
    const r = await api('/api/proxy-book/add', { text, ...(tag ? { tag } : {}) }, { timeout: 600_000 });
    PXB.proxies = r.proxies ?? PXB.proxies;
    PXB.tags = r.tags ?? PXB.tags;
    if (r.job) PXB.at = 0;
    if (r.tagError) toast(r.tagError, 'bad');
    else SET.pasteTag = '';
    SET.results = { lines: r.results, job: r.job ?? null, countryError: r.countryError ?? null };
    scheduleVault(300);
  } catch (err) {
    SET.results = { failed: err.message };
  }
  SET.adding = 0;
  if (isScreen('settings') && SET.section === 'proxy') keepFocus('#q2-paste');
  checkReach(); // the proxies just added
}
/** One tag on or off every ticked proxy; what failed stays ticked. */
async function tagTicked(op) {
  const tag = SET.bulkTag.trim();
  if (!PXB.on || !tag || !SET.ticked.size || SET.tagging) return;
  SET.tagging = true;
  keepFocus('#q2-bulktag');
  try {
    const r = await api('/api/proxy-book/tags-many', { proxyIds: [...SET.ticked], [op]: tag }, { timeout: 600_000 });
    PXB.proxies = r.proxies ?? PXB.proxies;
    PXB.tags = r.tags ?? PXB.tags;
    const bad = r.results.filter((x) => !x.ok);
    SET.ticked = new Set((bad.length ? bad : r.results).map((x) => x.proxyId));
    if (SET.pfilter && !PXB.tags.includes(SET.pfilter)) SET.pfilter = '';
    toast(bad.length ? `${bad.length} proxy chưa xong` : `Đã ${op === 'add' ? 'gắn' : 'gỡ'} tag: ${r.results.length} proxy`, bad.length ? 'bad' : '');
  } catch (err) {
    // No answer: some may have changed. The list is read again and says which.
    if (!err.status) PXB.at = 0;
    if (!err.status) await loadProxyBook();
    toast(err.status ? err.message : 'Chưa rõ: xem lại danh sách', 'bad');
  }
  SET.tagging = false;
  if (isScreen('settings') && SET.section === 'proxy') keepFocus('#q2-bulktag');
}
async function renameProxy(id, input) {
  const row = PXB.proxies?.find((x) => x.proxyId === id);
  if (!row || input.value.trim() === row.name) return;
  try {
    const r = await api('/api/proxy-book/rename', { proxyId: id, name: input.value });
    row.name = r.name;
    toast(r.name ? 'Đã đổi tên proxy' : 'Đã xóa tên proxy');
    if (isScreen('settings') && SET.section === 'proxy') keepFocus(document.activeElement?.id ? `#${document.activeElement.id}` : null);
  } catch (err) {
    input.value = row.name;
    toast(err.message, 'bad');
  }
}
async function writeTags(id, next) {
  const row = PXB.proxies?.find((x) => x.proxyId === id);
  if (!row) return keepFocus();
  const app = new Set(row.appTags ?? []); // AdsPower's own tags are not this tool's to write
  try {
    const r = await api('/api/proxy-book/tags', { proxyId: id, tags: next({ ...row, tags: row.tags }).filter((t) => !app.has(t)) });
    row.tags = r.tags;
    PXB.tags = [...new Set(PXB.proxies.flatMap((x) => x.tags))].sort((a, b) => a.localeCompare(b, 'vi'));
    if (SET.pfilter && !PXB.tags.includes(SET.pfilter)) SET.pfilter = '';
  } catch (err) {
    toast(err.message, 'bad');
  }
  if (isScreen('settings') && SET.section === 'proxy') keepFocus('#q2-tagin');
}

// Cấu hình profile: the old tab, same ids (#cfg, #cfg-country, #cfg-score; save / reset / discard in the footer).
function sectConfig() {
  return `<div class="q2-cfgtop"><div id="cfg-country" class="cfg-country"></div><div id="cfg-score" class="cfg-score" role="status" aria-live="polite"></div></div>
    <div id="cfg"></div>`;
}
/** The Chrome versions and their share: one more card among the cards of Cấu hình profile (balanced with them). */
function kernCard() {
  const rows = SET.kern ?? [];
  return `<section class="cfg-card cfg-kern" aria-labelledby="q2-ker-h"><h2 id="q2-ker-h">Chrome · tỉ lệ</h2><div class="q2-ker">
      ${rows.length ? rows.map((r, i) => `<div class="cfg-item"><label class="cfg-name" for="q2-k${i}">Chrome ${esc(r.version)}</label><input class="input num" id="q2-k${i}" data-q2-kern="${i}" aria-label="Tỉ lệ Chrome ${esc(r.version)}" inputmode="numeric" value="${esc(r.weight)}"></div>`).join('') : `<div class="cfg-item"><span class="muted">${SET.kern === null ? 'Đang tải' : 'Chưa có bản nào'}</span></div>`}
      <div class="cfg-item"><span class="cfg-name">Danh sách bản</span><button class="btn btn-sm" type="button" id="q2-ker-more">Thêm bản…</button></div>
    </div></section>`;
}
function loadKernels() {
  api('/api/kernels').then(({ kernels }) => {
    SET.kernAt = kernels.settings.versions.map((v) => ({ version: v.version, weight: v.weight }));
    SET.kern = SET.kernAt.map((r) => ({ ...r }));
    if (isScreen('settings') && SET.section === 'config' && !kernDirty()) keepFocus();
  }, (err) => toast(err.message, 'bad'));
}
async function saveKernels() {
  const rows = SET.kern;
  if (!rows.every((r) => Number.isInteger(r.weight) && r.weight >= 0) || !rows.some((r) => r.weight > 0)) {
    toast('Tỉ lệ là số nguyên từ 0, ít nhất một bản lớn hơn 0', 'bad');
    return false;
  }
  try {
    const { kernels } = await api('/api/kernels', { versions: rows.map((r) => ({ version: r.version, weight: r.weight })) });
    SET.kernAt = kernels.settings.versions.map((v) => ({ version: v.version, weight: v.weight }));
    SET.kern = SET.kernAt.map((r) => ({ ...r }));
    toast('Đã lưu tỉ lệ');
    renderButtons();
    return true;
  } catch (err) {
    toast(err.message, 'bad');
    return false;
  }
}

// Hệ thống: plan limit and the email API key ("Tài khoản tối đa mỗi proxy" is gone: a new profile gets an unused proxy).
function sectSystem() {
  const v = S.vault;
  if (!v) return `${skeleton('Đang tải', 3)}<div class="q2-sys">${SYS_TOOLS}</div>`;
  const env = v.limitSource === 'env';
  const src = LIMIT_SOURCE[v.limitSource] ?? v.limitSource;
  return `<div class="q2-sys"><div class="sys-card">
    <div class="sys-row"><div class="sys-t"><label class="q2-lbl" for="q2-plan">Hạn mức profile của gói</label>
      <div class="q2-sub">${env ? 'Khóa bởi cấu hình máy chủ' : v.limitDisproved ? `<span class="err-text">Sai: đang có ${esc(v.used)} profile</span>` : `Đang có ${esc(v.used)}`}</div></div>
      <span class="sys-in">${env ? '' : icon('rename')}<input class="input num" id="q2-plan" type="number" min="1" max="${esc(v.limitMax ?? 10000)}" step="1" value="${esc(v.limitStated)}" ${env ? 'readonly' : ''}></span></div>
    <div class="sys-row"><div class="sys-t"><label class="q2-lbl" for="q2-mailkey">API key email</label>
      <div class="q2-sub">${v.mail.configured ? `${esc(v.mail.mailboxes ?? '?')} hộp thư` : 'Chưa nối hộp thư'}</div></div>
      <span class="sys-in">${icon('rename')}<input class="input" id="q2-mailkey" type="password" autocomplete="off" spellcheck="false" placeholder="${v.mail.configured ? 'Đã có key · đổi' : 'Chưa có key'}" aria-label="API key email"></span></div>
    </div>${SYS_TOOLS}${SYS_HELP}</div>`;
}
// What the old top-bar "Công cụ" menu held besides Chrome versions (owner 2026-12-03: rarely used, so here).
// "Thêm email vào kho" stays: Tạo profile cannot add an email without making a profile, nor link one by name.
const SYS_TOOLS = `<div class="sys-card"><div class="sys-row"><div class="sys-t"><span class="q2-lbl">Kho email</span>
      </div>
      <button class="btn" type="button" id="q2-sys-add">Thêm email vào kho…</button></div>
    <div class="sys-row phone-only"><div class="sys-t"><span class="q2-lbl">Dữ liệu</span></div><button class="btn" type="button" id="q2-sys-refresh" data-refresh>Làm mới dữ liệu</button></div></div>`;
// "Trợ giúp" moved here from under the table of the Profile page (owner 2026-12-04, «đưa vào trong cài đặt»). Every line
// was read against the code: deleting goes to the AdsPower bin for 30 days and saves data only when the box is ticked
// (deleteDialog), a restore after 30 days is a rebuild (README "Khôi phục"), a removed email is purged after REMOVE_GRACE_DAYS = 7 (accounts.js), cookies renew once an email is linked (README,
// retention.js), "Còn đăng nhập" is the status of the last check, "Cần chú ý" is ATTENTION or a failed check.
const HELP_ROWS = [['Thùng rác AdsPower', '30 ngày'], ['Lưu dữ liệu khi xóa', 'Chỉ khi tích ô'], ['Khôi phục trong hạn', 'Đúng profile cũ, cùng mã'], ['Khôi phục quá hạn', 'Dựng lại, mã mới'],
  ['Xóa email', 'Xóa hẳn dữ liệu sau 7 ngày'], ['Cookie', 'Cập nhật khi có email'], ['Còn đăng nhập', 'Kết quả lần kiểm cuối'], ['Cần chú ý', 'Lỗi hoặc không đạt kiểm tra']];
const SYS_HELP = `<section class="sys-help" aria-labelledby="sys-help-h"><h3 class="sys-h" id="sys-help-h">Trợ giúp</h3><dl class="sys-card sys-kv">${HELP_ROWS.map(([k, v]) => `<div class="sys-row"><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl></section>`;
async function saveSystem() {
  const v = S.vault;
  const env = v.limitSource === 'env';
  const plan = Number($('#q2-plan').value);
  const key = $('#q2-mailkey').value.trim();
  if (!env && !(Number.isInteger(plan) && plan >= 1 && plan <= (v.limitMax ?? 10000))) {
    toast('Hạn mức là số nguyên từ 1', 'bad');
    return false;
  }
  try {
    const done = [];
    if (key) {
      const r = await api('/api/settings', { emailApiKey: key });
      S.config.mail = Boolean(r.mail); // the create dialog offers the mailboxes without a reload
      done.push(r.mail ? `Key email dùng được (${r.mail.domains} domain)` : 'Đã lưu key');
    }
    if (!env && plan !== Number(v.limitStated)) {
      const p = await api('/api/plan-limit', { limit: plan });
      done.push(`hạn mức ${p.plan.stated} profile`);
    }
    toast(done.join(' · ') || 'Không có gì đổi');
    SET.sysDirty = false;
    await loadVault();
    if (isScreen('settings') && SET.section === 'system') keepFocus('#q2-sys-save');
    return true;
  } catch (err) {
    toast(err.message, 'bad');
    return false;
  }
}

// ---- the result of a create (owner 2026-12-04: «nếu mà tạo xong mà nhiều thì cần thể hiện như nào», «thêm 1 tab xem
// chi tiết thông số») -----------------------------------------------------------------------------------------------
// One layout for 1, 10 or 100 profiles: tab "Kết quả" one line per profile, trouble first; tab "Thông số" what was
// sent to each: the values all share said once, the rest a table. The sent values are held by the server in memory
// only (`applied`), never kept on disk: they are of the run just made.
// result start (pure: src/ui/create-result.test.js runs this block on its own)
const RS_FAILED = ['error', 'gate-failed'];
const RS_ORDER = (status) => (RS_FAILED.includes(status) ? 0 : status === 'warn' ? 1 : RUNNING_ITEM.has(status) ? 2 : status === 'pending' ? 3 : status === 'done' ? 4 : 5);
const rsSorted = (rows) => rows.map((r, i) => [r, i]).sort((a, b) => RS_ORDER(a[0].status) - RS_ORDER(b[0].status) || a[1] - b[1]).map(([r]) => r);
/** "12 đạt · 2 lỗi": a count of zero is not said. */
function rsCounts(rows) {
  const n = (list) => rows.filter((r) => list.includes(r.status)).length;
  return [['good', n(['done']), 'đạt'], ['warn', n(['warn']), 'cần xem'], ['bad', n(RS_FAILED), 'lỗi'], ['', n(['skipped', 'cancelled']), 'bỏ qua']].filter((x) => x[1] > 0);
}
/** The few words of a row. detail (the long sentence) stays in the tooltip. */
function rsWord(r) {
  if (r.status === 'done') return 'Đạt';
  if (r.status === 'pending') return 'Chờ';
  if (r.status === 'cancelled') return 'Đã hủy';
  if (r.status === 'skipped') return r.detail && r.detail.split(/\s+/).filter((w) => w !== '—').length <= 6 ? r.detail : 'Bỏ qua';
  if (r.status === 'warn') return r.info?.why || 'Cần xem';
  if (RS_FAILED.includes(r.status)) return [r.info?.why || (r.status === 'gate-failed' ? 'Không đạt kiểm tra' : 'Lỗi'), r.info?.note].filter(Boolean).join(' · ');
  return RS_DOING[rsStep(r).at] ?? 'Đang tạo';
}
/** A saved proxy in a result: its name or host from the book, followed by " · "; nothing when the book has none. */
function rsProxy(id) {
  if (!PXB.at && !PXB.loading) loadProxyBook();
  const x = PXB.proxies?.find((p) => p.proxyId === String(id));
  return x ? `<span class="px-way">${esc(protoName(x.type))}</span><span class="rs-px">${esc(proxyTitle(x))}</span> ` : '';
}
/** The steps of one create, as the server reports them (actions.js): a proxy picked and tried (info.proxy, with
 * testing: true until proxy-reach.js answered), the profile made
 * (info.no), the gate ('checking'), the first save ('working' once it has a number). */
const RS_STEPS = ['Proxy', 'Tạo', 'Kiểm tra', 'Lưu'];
const RS_DOING = ['Thử proxy', 'Đang tạo', 'Đang kiểm tra', 'Đang lưu'];
/** at: the step running, or the one it stopped on (-1: not started, 4: all done). end: null while it runs. */
function rsStep(r) {
  const info = r.info ?? {};
  if (r.status === 'pending') return { at: -1, end: null };
  if (r.status === 'done') return { at: 4, end: 'done' };
  if (r.status === 'warn') return { at: 3, end: 'warn' }; // made and checked, something after it not finished
  if (r.status === 'gate-failed') return { at: 2, end: 'fail' };
  const reached = info.no ? 2 : info.proxy && !info.proxy.testing ? 1 : r.startedAt ? 0 : -1;
  if (RS_FAILED.includes(r.status)) return { at: Math.min(reached, 1), end: 'fail' };
  if (r.status === 'skipped' || r.status === 'cancelled') return { at: reached, end: 'stop' };
  return { at: r.status === 'checking' ? 2 : info.no ? 3 : reached, end: null };
}
/** How far the run is, 0..100: a row with an outcome (done, warn, failed) counts whole; a running or stopped one by
 * the steps it has behind it, so a cancelled run never reads 100%. */
function rsPercent(rows) {
  if (!rows.length) return 0;
  const sum = rows.reduce((n, r) => { const st = rsStep(r); return n + (st.end && st.end !== 'stop' ? 1 : Math.max(st.at, 0) / RS_STEPS.length); }, 0);
  return Math.round((100 * sum) / rows.length);
}
/** m:ss of a span in ms. */
const rsClock = (ms) => { const t = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
/** Split what was sent into what every profile shares and the keys that differ. rows: [{ name, applied | null }]. */
function rsParams(rows) {
  const have = rows.filter((r) => Array.isArray(r.applied) && r.applied.length);
  if (!have.length) return null;
  const meta = new Map();
  for (const r of have) for (const x of r.applied) if (x.key !== 'remark' && !meta.has(x.key)) meta.set(x.key, x);
  const of = (r, key) => r.applied.find((x) => x.key === key)?.value ?? '—';
  const same = [];
  const differ = [];
  for (const [key, x] of meta) {
    if (have.every((r) => of(r, key) === of(have[0], key))) same.push({ key, label: x.label, value: of(have[0], key), tech: x.tech ?? '' });
    else differ.push({ key, label: x.label });
  }
  return { same, differ, rows: rows.map((r) => ({ name: r.name, values: Array.isArray(r.applied) && r.applied.length ? differ.map((d) => of(r, d.key)) : null })), without: rows.length - have.length };
}
// result end

const RES = { jobId: null, tab: 'rows', endAt: new Map(), retry: new Map(), applied: new Map(), asked: new Map(), sending: new Set() };
/** The rows of the run shown, each taken from its latest "Thử lại". */
function resultRows(job) {
  return (job.items ?? []).map((first) => {
    let row = first;
    let jobId = job.id;
    while (RES.retry.has(`${jobId}|${row.key}`)) {
      jobId = RES.retry.get(`${jobId}|${row.key}`);
      row = S.jobs.get(jobId)?.items.find((x) => x.key === first.key) ?? { key: first.key, label: first.label, status: 'pending' };
    }
    return { ...row, jobId };
  });
}
const rsName = (r) => (String(r.key).startsWith('blank:') ? '' : r.info?.name || r.label); // an unnamed profile: empty

function progressDialog(jobId) {
  openDialog({ title: 'Đang tạo profile', confirm: 'Đóng', viewOnly: true, wide: true, body: '<div id="progress" class="rs-box"></div>' });
  const dlg = DLG();
  dlg.classList.add('rs');
  dlg.style.width = '';
  Object.assign(RES, { jobId, tab: 'rows' });
  S.progressJob = jobId;
  // The clock moves between job events: only its text, once a second, while the dialog is open.
  clearInterval(RES.tick);
  RES.tick = setInterval(() => {
    const box = $('#progress');
    if (!box || !$('#dlg').open || S.progressJob !== jobId) return clearInterval(RES.tick);
    for (const el of box.querySelectorAll('[data-since]')) el.textContent = rsClock(Date.now() - Number(el.dataset.since));
  }, 1000);
  // The two tabs sit in the head, between the title and ×; the count of finished profiles in the foot, left of "Đóng".
  const head = $('.dlg-head', dlg);
  head.insertAdjacentHTML('beforeend', `<div class="seg" id="rs-tabs" role="tablist" aria-label="Xem">${[['rows', 'Kết quả'], ['params', 'Thông số']].map(([id, text]) => `<button type="button" class="seg-btn" role="tab" data-rs-tab="${id}" aria-pressed="${id === 'rows'}">${text}</button>`).join('')}</div>`);
  head.insertBefore($('#rs-tabs', head), $('[data-close]', head));
  $('.dlg-foot', dlg).insertAdjacentHTML('afterbegin', '<span class="rs-foot-n" id="rs-foot-n" role="status"></span>');
  $('[data-ok]', dlg).classList.add('btn-primary');
  dlg.onclick = (e) => {
    const t = e.target.closest('button');
    if (!t || !dlg.contains(t)) return;
    if (t.dataset.rsTab) {
      RES.tab = t.dataset.rsTab;
      renderProgress();
    } else if (t.dataset.rsRetry) retryRow(t.dataset.rsJob, t.dataset.rsRetry);
  };
  renderProgress();
}

async function retryRow(jobId, key) {
  const id = `${jobId}|${key}`;
  if (RES.sending.has(id)) return;
  RES.sending.add(id);
  renderProgress();
  try {
    const { job } = await api('/api/actions/retry-create', { jobId, key });
    upsertJob(job);
    RES.retry.set(id, job.id);
  } catch (err) {
    toast(err.message, 'bad');
  }
  RES.sending.delete(id);
  renderProgress();
}

/** Read what was sent, for each job on screen, again when its rows moved on. */
function loadApplied(rows) {
  for (const jobId of new Set(rows.map((r) => r.jobId))) {
    const stamp = rows.filter((r) => r.jobId === jobId).map((r) => `${r.status}:${r.info?.no ?? ''}`).join();
    if (RES.asked.get(jobId) === stamp) continue;
    RES.asked.set(jobId, stamp);
    api(`/api/jobs/${encodeURIComponent(jobId)}/applied`).then(
      (r) => RES.applied.set(jobId, r.applied),
      () => RES.applied.set(jobId, null),
    ).then(() => RES.tab === 'params' && renderProgress());
  }
}

function resultTable(rows) {
  const body = rsSorted(rows).map((r) => {
    const info = r.info ?? {};
    const failed = RS_FAILED.includes(r.status);
    const tone = failed ? 'bad' : r.status === 'warn' ? 'warn' : r.status === 'done' ? 'good' : r.status === 'pending' || r.status === 'skipped' || r.status === 'cancelled' ? '' : 'info';
    // Which row, in words a screen reader can tell apart: its profile number, else its place in the run.
    const which = info.no ? `profile ${info.no}` : `dòng ${rows.indexOf(r) + 1}`;
    const unnamed = rsName(r) ? '' : `<span class="sr-only">${esc(which.replace(/^./, (c) => c.toUpperCase()))}</span>`;
    const retry = failed && info.retry ? `<button class="btn btn-sm" type="button" aria-label="Thử lại ${esc(which)}" data-rs-retry="${esc(r.key)}" data-rs-job="${esc(r.jobId)}" ${RES.sending.has(`${r.jobId}|${r.key}`) ? 'disabled title="Đang gửi"' : ''}>Thử lại</button>` : '';
    return `<tr class="${tone}"><td class="num">${info.no ? esc(info.no) : NIL}</td><td class="rs-name" title="${esc(rsName(r))}">${esc(rsName(r))}${unnamed}</td>
      <td class="rs-pxc">${info.proxy ? `${rsProxy(info.proxy.id)}${countryFlag(info.proxy.country) || esc(info.proxy.country)}${info.proxy.ms != null ? `<span class="rs-ms">${esc(info.proxy.ms)} ms</span>` : info.proxy.untested ? `<span class="rs-ms" title="${esc(info.proxy.untested)}">chưa thử</span>` : ''}` : NIL}</td>
      <td class="num right">${info.score != null ? esc(info.score) : NIL}</td>
      <td class="rs-state" title="${esc(say(r.detail ?? ''))}">${retry}<span class="pill ${tone}">${esc(rsWord(r))}</span></td></tr>`;
  }).join('');
  return `<table class="mini rs-t"><thead><tr><th>Số</th><th>Email</th><th>Proxy</th><th class="right">Điểm</th><th class="right">Kết quả</th></tr></thead><tbody>${body}</tbody></table>`;
}

const RS_MARK = { done: '✓', fail: '✕', warn: '!', now: '', todo: '', stop: '–' };
/** State of step i of a row: done | now | fail | stop | todo. */
function rsState(st, i) {
  if (i < st.at) return 'done';
  if (i > st.at) return 'todo';
  return st.end === 'fail' ? 'fail' : st.end === 'stop' ? 'stop' : st.end === 'warn' ? 'warn' : st.end === 'done' ? 'done' : 'now';
}
/** The profile being made: a card "Đang làm" with its steps, each with what it got (proxy, number, score). */
function rsStepper(r, active) {
  const st = rsStep(r);
  const info = r.info ?? {};
  const got = [
    info.proxy ? `${rsProxy(info.proxy.id)}${countryFlag(info.proxy.country) || esc(info.proxy.country)}${info.proxy.ms != null ? ` · ${esc(info.proxy.ms)} ms` : info.proxy.untested ? ' · chưa thử' : ''}` : '',
    info.no ? `Số ${esc(info.no)}` : '',
    info.score != null ? `${esc(info.score)} điểm` : '',
    '',
  ];
  const steps = RS_STEPS.map((label, i) => {
    const state = rsState(st, i);
    const sub = got[i] || (state === 'now' ? 'Đang chạy' : '');
    return `<li class="${state}"${state === 'now' ? ' aria-current="step"' : ''}><span class="dot">${state === 'now' ? '<span class="spin" aria-hidden="true"></span>' : RS_MARK[state]}</span><span class="lbl">${label}</span><span class="got">${sub}</span></li>`;
  }).join('');
  return `<section class="rs-now" aria-label="${active ? 'Đang làm' : 'Các bước'}"><div class="rs-now-h"><h3>${active ? 'Đang làm' : 'Các bước'}</h3><span class="rs-now-n" title="${esc(rsName(r))}">${esc(rsName(r))}</span></div><ol class="rs-steps">${steps}</ol></section>`;
}
/** The % of the run, its bar and its time. */
function rsHead(rows, job, active) {
  const pct = rsPercent(rows);
  const tone = active ? 'now' : rows.every((r) => r.status === 'done') ? 'good' : 'mixed';
  const starts = rows.map((r) => r.startedAt).filter(Boolean);
  const from = starts.length ? Math.min(...starts) : job.startedAt;
  const ends = rows.map((r) => r.endedAt).filter(Boolean);
  // Finished: the clock stands. With no end time from the server, the first moment it was seen finished.
  if (!active && !RES.endAt.has(job.id)) RES.endAt.set(job.id, Date.now());
  const to = active ? null : (ends.length ? Math.max(...ends) : job.endedAt) || RES.endAt.get(job.id);
  const clock = from ? `<span class="rs-clock" ${to ? '' : `data-since="${from}"`}>${rsClock((to ?? Date.now()) - from)}</span>` : '';
  const sum = `<div class="rs-sum" role="status">${rsCounts(rows).map(([t, n, text]) => `<span class="${t}">${n} ${text}</span>`).join('')}</div>`;
  const cancel = active ? `<button class="btn btn-sm" type="button" data-cancel="${esc(active.id)}" ${active.cancelRequested ? 'disabled title="Đang hủy"' : ''}>${active.cancelRequested ? 'Đang hủy…' : 'Hủy việc'}</button>` : '';
  return `<div class="rs-prog ${tone}"><b class="rs-pct">${pct}%</b>${sum}<span class="spacer"></span>${cancel}${clock}
    <progress class="rs-track" max="100" value="${pct}" aria-label="Tiến độ"></progress></div>`;
}

function paramsView(rows) {
  const made = rows.filter((r) => r.info?.no);
  if (!made.length) return rows.some((r) => !['skipped', 'cancelled', ...RS_FAILED].includes(r.status)) ? '<p class="rs-none">Chưa có profile nào</p>' : '<p class="rs-none">Không có thông số</p>';
  if (made.some((r) => !RES.applied.has(r.jobId))) return skeleton('Đang đọc', 3);
  const view = rsParams(made.map((r) => ({ name: `#${r.info.no}${rsName(r) ? ` · ${rsName(r)}` : ''}`, applied: RES.applied.get(r.jobId)?.[r.key] ?? null })));
  if (!view) return '<p class="rs-none">Không có thông số</p>';
  const group = (id) => S.snap?.groups?.find((g) => String(g.id) === id)?.name;
  const shown = (key, value) => say(key === 'group_id' ? group(value) ?? value : value);
  const head = view.without ? `Chung (${made.length - view.without}/${made.length} profile)` : made.length > 1 ? 'Chung cho cả lượt' : 'Thông số đã gửi';
  const same = view.same.length ? `<h3 class="rs-h">${head}</h3><dl class="rs-same">${view.same.map((x) => `<div><dt>${esc(say(x.label))}</dt><dd title="${esc(x.tech || shown(x.key, x.value))}">${esc(shown(x.key, x.value))}</dd></div>`).join('')}</dl>` : '';
  const differ = view.differ.length || view.without
    ? `<h3 class="rs-h">Khác nhau theo profile</h3><div class="rs-wide"><table class="mini rs-d"><thead><tr><th>Profile</th>${view.differ.map((d) => `<th>${esc(say(d.label))}</th>`).join('')}</tr></thead><tbody>${view.rows.map((r) => `<tr><th scope="row" title="${esc(r.name)}">${esc(r.name)}</th>${r.values ? r.values.map((v, i) => `<td title="${esc(shown(view.differ[i].key, v))}">${esc(shown(view.differ[i].key, v))}</td>`).join('') : `<td colspan="${Math.max(1, view.differ.length)}" class="muted">Không có thông số</td>`}</tr>`).join('')}</tbody></table></div>` : '';
  return same + differ;
}

function renderProgress() {
  const box = $('#progress');
  const job = S.jobs.get(RES.jobId);
  if (!box || !job || !$('#dlg').open) return;
  const rows = resultRows(job);
  const done = rows.filter((r) => !['pending', ...RUNNING_ITEM].includes(r.status)).length;
  const active = [job, ...new Set(rows.map((r) => S.jobs.get(r.jobId)))].find((j) => j && ['queued', 'running'].includes(j.status));
  $('#dlg-title').textContent = !active ? 'Kết quả tạo profile' : active.status === 'queued' ? 'Đang chờ lượt trước' : 'Đang tạo profile';
  $('#rs-foot-n').innerHTML = `Xong <b>${done}</b> / ${rows.length} profile`;
  for (const b of $$('[data-rs-tab]')) b.setAttribute('aria-pressed', String(b.dataset.rsTab === RES.tab));
  $('#dlg [data-ok]').title = active ? 'Việc vẫn chạy tiếp' : '';
  if (RES.tab === 'params') loadApplied(rows);
  const scrolled = $('.rs-body', box)?.scrollTop ?? 0;
  const tabWas = $('.rs-body', box)?.dataset.tab;
  const a = document.activeElement;
  const held = box.contains(a) ? (a.dataset.rsRetry ? `[data-rs-retry="${CSS.escape(a.dataset.rsRetry)}"]` : a.dataset.cancel ? '[data-cancel]' : null) : null;
  const doing = rows.find((r) => RUNNING_ITEM.has(r.status)) ?? (rows.length === 1 ? rows[0] : null);
  setHtml(box, `
    ${rsHead(rows, job, active)}${doing && RES.tab === 'rows' ? rsStepper(doing, Boolean(active) && RUNNING_ITEM.has(doing.status)) : ''}
    <div class="rs-body${rows.length === 1 && RES.tab === 'rows' ? ' one' : ''}" data-tab="${RES.tab}">${RES.tab === 'params' ? paramsView(rows) : resultTable(rows)}</div>`);
  if (tabWas === RES.tab) $('.rs-body', box).scrollTop = scrolled;
  if (held) $(held, box)?.focus({ preventScroll: true });
}

// ---- proxy book (server: src/ui/proxy-book-ui.js, one switch there; its list carries host, port and login user) -------
// While off (or on a server that has not been restarted: 404) every control that writes is disabled with PXB_OFF as
// its title, and the page shows only the read-only data it already had (S.vault.proxies). Nothing is made up.
const PXB_OFF = 'Chưa dùng được';
const PXB = { on: false, known: false, proxies: null, tags: [], maxLines: 200, at: 0, loading: null, again: 0 };
const pastedLines = (text) => text.split(/\r\n|\r|\n/).filter((l) => l.trim()).length;
/** Why "Thêm" is off for this paste, or ''. */
const pasteRefusal = (text) => (!pastedLines(text) ? 'Chưa dán proxy' : pastedLines(text) > PXB.maxLines ? `Tối đa ${PXB.maxLines} dòng` : '');
function loadProxyBook() {
  if (SET.delErrFresh) SET.delErrFresh = false;
  else if (SET.delErr.size && !SET.delJob && !SET.delSending) SET.delErr = new Map(); // a stale refusal does not outlive a reload
  if (PXB.loading) return PXB.loading;
  // The page has a list but knows it is old (a job ended, a write): ask for one built now; the old rows stay on screen meanwhile.
  // Nothing in the page yet: the server's copy, at once.
  PXB.loading = api(PXB.proxies && !PXB.at ? '/api/proxy-book?fresh=1' : '/api/proxy-book', undefined, { timeout: 30_000 })
    .then((r) => {
      PXB.on = r.on === true;
      PXB.proxies = PXB.on ? r.proxies : null;
      noteReach(PXB.proxies);
      PXB.tags = PXB.on ? r.tags : [];
      PXB.maxLines = r.maxLines ?? PXB.maxLines;
      PXB.at = Date.now();
      PXB.known = true;
      // The server answered from its copy while it builds a newer one: ask again in a moment (at most 5 times).
      if (r.stale && PXB.again < 5) {
        PXB.again += 1;
        setTimeout(() => { PXB.at = 0; loadProxyBook().then(() => isScreen('settings') && SET.section === 'proxy' && renderSettings()); }, 1500);
      } else if (!r.stale) PXB.again = 0;
    }, () => {
      // A failed reload keeps the rows already shown; only a book never read says it is off.
      if (!PXB.proxies) { PXB.on = false; PXB.tags = []; }
      PXB.known = true;
    })
    .finally(() => {
      PXB.loading = null;
      if (S.snap) renderRows(); // the table names each profile's saved proxy from the book
    });
  return PXB.loading;
}
/** What the server's own tests found replaces what the page remembered: found down, or no longer said down. */
function noteReach(proxies) {
  for (const x of proxies ?? []) {
    if (x.reach) REACH.by.set(x.proxyId, x.reach);
    else if (['lost', 'auth'].includes(REACH.by.get(x.proxyId)) && S.config.proxyEdit) REACH.by.delete(x.proxyId);
  }
}
/** Read the book again when a profile is on a proxy it does not list that profile under (at most once a minute). */
function refreshProxyBook() {
  if (!PXB.on || PXB.loading || Date.now() - PXB.at < 60_000) return;
  const named = new Set((PXB.proxies ?? []).flatMap((x) => (x.profiles ?? []).map((u) => u.id)));
  if (!PXB.at || (S.snap?.profiles ?? []).some((p) => onProxy(p) && !named.has(p.id))) loadProxyBook();
}
/** The number of the saved proxy a profile is on, or null. */
const profileProxyId = (p) => savedProxyOf(p, PXB.proxies, S.vault?.proxies)?.proxyId ?? null;
const pxbName = (x) => proxyTitle(x) || 'proxy lạ';

/** "Đổi proxy…" of the ticked profiles: the same one choice as "Tạo profile"; the server does them one at a time. */
function bulkProxyDialog(rows) {
  const busy = rows.filter((r) => isOpen(r.p.id) || busyOf(r.p.id));
  const go = rows.filter((r) => !busy.includes(r));
  const need = go.map((r) => ({ test: testProfile(r.p) }));
  const w = newWay();
  let asked = false;
  let code;
  const note = () => wayNote(w, need, { change: true });
  const ok = () => go.length > 0 && PXB.on && !note().bad && (w.way !== 'tag' || w.tag) && (w.way !== 'list' || !pasteRefusal(w.text));
  const label = `Đổi ${go.length} profile`;
  openDialog({
    title: 'Đổi proxy',
    confirm: label,
    wide: true,
    body: `${busy.length ? `<p class="note warn">${busy.length} đang mở, bận: bỏ qua</p>` : ''}<div class="pw" id="bk-pw"></div><p class="note warn" id="bk-ask" role="alert" hidden></p>`,
    validate: (dlg) => {
      // Anything changed after the question: ask again.
      asked = false;
      $('#bk-ask', dlg).hidden = true;
      $('[data-ok]', dlg).textContent = label;
      drawProxyWay($('#bk-pw', dlg), w, note());
      return Boolean(ok());
    },
    onConfirm: async (dlg) => {
      let r;
      try {
        // Every ticked profile goes: the server says which it leaves, and why, on its own row.
        r = await api('/api/proxy-book/change-many', { profileIds: rows.map((x) => x.p.id), way: w.way, ...(w.way === 'tag' ? { tag: w.tag } : w.way === 'list' ? { text: w.text } : {}), ...(asked ? { acceptCountryChange: true, confirm: code } : {}) }, { timeout: 120_000 });
      } catch (err) {
        toast(err.status ? err.message : 'Chưa rõ: xem Lịch sử', 'bad');
        throw err;
      }
      if (r.ask) {
        const { change, unknown } = r.ask;
        const box = $('#bk-ask', dlg);
        box.textContent = unknown ? 'Chưa rõ nước. Vẫn đổi?' : `${change} profile đổi nước. Vẫn đổi?`;
        box.hidden = false;
        asked = true;
        code = r.confirm; // the yes goes back with the code of this very question (an older server sends none)
        const b = $('[data-ok]', dlg);
        b.textContent = 'Vẫn đổi cả lô';
        setTimeout(() => (b.disabled = false));
        return true; // the dialog stays for the one question
      }
      w.text = ''; // sent: the pasted logins leave the page
      followBatch(r.job, rows);
    },
  });
  const dlg = $('#dlg');
  dlg.classList.add('pw-dlg');
  const redraw = () => dlg.dispatchEvent(new Event('change'));
  dlg.oninput = (e) => {
    if (e.target.id === 'pw-text') w.text = e.target.value;
    redraw();
  };
  dlg.onclick = (e) => {
    const t = e.target.closest('button');
    if (t && wayClick(w, t)) redraw();
  };
  dlg.onclose = () => (w.text = '');
  if (!PXB.at) loadProxyBook().then(() => dlg.open && dlg.classList.contains('pw-dlg') && redraw());
  $('[data-pw-way="auto"]', dlg)?.focus();
}

/** "Đổi proxy…" of a row: an unused, measured proxy of the profile's kind; one-line confirm; a quick job (Lịch sử). */
function changeProxyDialog(r) {
  const p = r.p;
  const curId = profileProxyId(p);
  const cur = PXB.proxies?.find((x) => x.proxyId === String(curId));
  const curCountry = (cur?.country ?? p.country ?? '').toUpperCase() || null;
  let tag = '';
  const free = () => bookRows().filter((x) => x.usedBy === 0 && !x.needsChange && !x.otherType && x.country && !x.unsupported && x.test === testProfile(p) && x.proxyId !== String(curId) && (!tag || x.tags.includes(tag)));
  const list = () => {
    const f = free();
    return f.length ? f.map((x) => `<label class="px-pick"><input type="radio" name="px-new" value="${esc(x.proxyId)}"><span class="px-pn"><b>${esc(pxbName(x))}</b><span>${[x.type, x.country].filter(Boolean).map(esc).join(' · ')}</span></span><span class="px-tags">${x.tags.map((t) => `<span class="px-tag">${esc(t)}</span>`).join('')}</span></label>`).join('')
      : '<div class="cell-sub">Không còn proxy trống phù hợp.</div>';
  };
  openDialog({
    title: 'Đổi proxy',
    confirm: 'Đổi proxy',
    body: `<div class="px-cur"><b title="${esc(r.email || p.name)}">${esc(r.email || p.name || `#${p.no}`)}</b><span class="muted">${esc(cur ? pxbName(cur) : curId ? 'proxy lạ' : 'không proxy')}${curCountry ? ` · ${esc(curCountry)}` : ''}</span></div>
      ${PXB.tags.length ? `<div class="px-filter" role="group" aria-label="Lọc theo tag"><button type="button" class="seg-btn" data-px-tag="" aria-pressed="true">Tất cả</button>${PXB.tags.map((t) => `<button type="button" class="seg-btn" data-px-tag="${esc(t)}" aria-pressed="false">${esc(t)}</button>`).join('')}</div>` : ''}
      <fieldset class="px-list"><legend class="sr-only">Proxy trống</legend><div id="px-list">${list()}</div></fieldset>
      <div id="px-sum" class="note" role="status"></div>`,
    validate: (dlg) => {
      const id = $('input[name="px-new"]:checked', dlg)?.value;
      const to = PXB.proxies?.find((x) => x.proxyId === id);
      const other = to && curCountry && to.country !== curCountry;
      $('#px-sum', dlg).innerHTML = to ? `${cur ? `Đổi <b>${esc(pxbName(cur))}</b> → ` : curId ? 'Đổi sang ' : 'Gắn '}<b>${esc(pxbName(to))}</b>?${other ? ` <span class="err-text">Nước đổi ${esc(curCountry)} → ${esc(to.country)}</span>` : ''}` : '';
      $('[data-ok]', dlg).title = to ? '' : 'Chưa chọn proxy';
      return Boolean(to);
    },
    onConfirm: async (dlg) => {
      const id = $('input[name="px-new"]:checked', dlg).value;
      const to = PXB.proxies.find((x) => x.proxyId === id);
      // The confirm line said the new country: that is the latch (changeProfileProxy acceptCountryChange).
      try {
        const { job } = await api('/api/proxy-book/change', { profileId: p.id, proxyId: id, acceptCountryChange: Boolean(curCountry && to.country !== curCountry) });
        upsertJob(job);
        renderActivity();
        toast(`Bắt đầu: ${job.title}`);
        PXB.at = 0;
      } catch (err) {
        toast(err.message, 'bad');
        throw err;
      }
    },
  });
  const dlg = $('#dlg');
  dlg.onclick = (e) => {
    const b = e.target.closest('[data-px-tag]');
    if (!b) return;
    tag = b.dataset.pxTag;
    $$('[data-px-tag]', dlg).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $('#px-list', dlg).innerHTML = list();
    dlg.dispatchEvent(new Event('change'));
  };
}
