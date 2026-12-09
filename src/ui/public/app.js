'use strict';
// AdsPower dashboard front end. Plain JS, no build step. All data comes from the local server
// (src/ui/server.js) over /api with the per-run token written into the page.

let TOKEN = document.querySelector('meta[name="ui-token"]').content; // new after every server start (freshToken)
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const S = {
  snap: null,
  hiding: new Set(), // "Xóa khỏi danh sách": profile ids off the list from the press on (the server saves them behind)
  jobs: new Map(),
  logs: new Map(), // jobId -> entries
  sites: [],
  config: {},
  selected: new Set(),
  moveErr: new Map(), // row key -> why the last "Đổi nhóm…" or "Đổi proxy…" left it as it was
  batches: new Map(), // job id -> Map(profile id -> row key) of an "Đổi proxy…" still running
  q: '',
  hf: { st: 'all', q: '' }, // Lịch sử: the state chip and the search
  bf: { st: 'all', q: '' }, // Dữ liệu: the same
  group: '',
  filter: 'all',
  sort: null, // { key: one of SORT_KEYS, dir: 'asc' | 'desc' }
  tab: ['accounts', 'quality', 'bundles', 'history'].includes(location.hash.slice(1)) ? location.hash.slice(1)
    : (() => { try { const t = sessionStorage.getItem('adsui.tabUnder'); return /^#(settings-|create$)/.test(location.hash) && ['quality', 'bundles', 'history'].includes(t) ? t : 'accounts'; } catch { return 'accounts'; } })(), // F5 on a screen: the tab under it too
  bundles: null,
  bundlesStale: true,
  vault: null,
  vaultError: null,
  vaultKey: '',
  showTest: false,
  quality: null,
  preview: null,
  progressJob: null,
  follow: true,
  viewJob: null,
  connected: false,
  lastTableKey: '',
  trayOpen: (() => { try { return sessionStorage.getItem('adsui.trayOpen') === '1'; } catch { return false; } })(), // the popup folded or open, kept for the session
  hiddenOpen: new Map(), // ids this page opened hidden (or learnt are hidden): the "Hiện cửa sổ" button has nothing to show there
  showLockedUntil: new Map(),
  trayHiddenAt: 0,
  trayPickedAt: 0,
  captcha: 0,
};

/** F5 keeps how the lists are looked at (owner 2026-12-07, «f5 là mất hết sẽ phải nhập lại»): the searches, chips, group,
 *  sort and "Hiện profile TEST-", in this tab's sessionStorage, written as the page goes away and read back at once. */
const VIEW_KEY = 'adsui.view';
const VIEW_FIELDS = ['q', 'hf', 'bf', 'group', 'filter', 'sort', 'showTest'];
try {
  const v = JSON.parse(sessionStorage.getItem(VIEW_KEY) || 'null');
  if (v) for (const k of VIEW_FIELDS) if (k in v) S[k] = v[k];
} catch { /* nothing kept */ }
addEventListener('pagehide', () => {
  try { sessionStorage.setItem(VIEW_KEY, JSON.stringify(Object.fromEntries(VIEW_FIELDS.map((k) => [k, S[k]])))); } catch { /* not kept */ }
});

// ---- labels ------------------------------------------------------------------

const ITEM_STATUS = {
  pending: ['Chờ', 'neutral'],
  opening: ['Đang mở', 'info'],
  checking: ['Đang kiểm', 'info'],
  'logging-in': ['Đang đăng nhập', 'info'],
  'waiting-email': ['Chờ email xác minh', 'info'],
  'waiting-captcha': ['Chờ giải captcha', 'warn'],
  closing: ['Đang đóng', 'info'],
  working: ['Đang chạy', 'info'],
  ok: ['Còn đăng nhập', 'good'],
  'logged-in': ['Đã đăng nhập lại', 'good'],
  'logged-out': ['Mất đăng nhập', 'bad'],
  'login-failed': ['Đăng nhập lỗi', 'bad'],
  unknown: ['Chưa rõ', 'warn'], // the one word for "the command went out, the result is not known" (also the detail the server writes)
  'no-handler': ['Chưa hỗ trợ', 'warn'],
  skipped: ['Bỏ qua', 'neutral'],
  error: ['Lỗi', 'bad'],
  done: ['Xong', 'good'],
  warn: ['Cần xem', 'warn'],
  cancelled: ['Đã hủy', 'neutral'],
  match: ['Khớp hết', 'good'],
  'known-diff': ['Khác phần đã biết', 'warn'],
  partial: ['Khớp, thiếu bản gốc', 'warn'],
  mismatch: ['Lệch', 'bad'],
  'gate-failed': ['Không đạt kiểm tra', 'bad'],
};
const RUNNING_ITEM = new Set(['opening', 'checking', 'logging-in', 'waiting-email', 'waiting-captcha', 'closing', 'working']);
const JOB_STATUS = {
  queued: ['Đang chờ', 'neutral'],
  running: ['Đang chạy', 'info'],
  done: ['Xong', 'good'],
  failed: ['Lỗi', 'bad'],
  cancelled: ['Đã hủy', 'neutral'],
  interrupted: ['Bị ngắt', 'warn'],
};
const ATTENTION = new Set(['logged-out', 'login-failed', 'error', 'no-handler', 'gate-failed']);
const GOOD_LOGIN = new Set(['ok', 'logged-in']);

function pill(status, map = ITEM_STATUS, extra = '') {
  const [text, tone] = map[status] ?? [status, 'neutral'];
  const icon = RUNNING_ITEM.has(status) || status === 'running' ? '<span class="spin" aria-hidden="true"></span>' : '<span class="dot" aria-hidden="true"></span>';
  return `<span class="pill ${tone}">${icon}${esc(text)}${extra}</span>`;
}

/** Text kept out of sight until asked for: native details, so it opens by click, Enter or Space. head, body: HTML. */
const more = (key, head, body, cls = '') => `<details class="more ${cls}" data-k="${esc(key)}"><summary>${head}</summary><div class="more-body">${body}</div></details>`;
/** A long one-line text: its start, the rest on demand. text: plain. */
const clipped = (key, text, max = 40) => (String(text).length > max ? more(key, `${esc(String(text).slice(0, max).trimEnd())}…`, esc(text)) : esc(text));
/** Inline SVG icons (strict CSP: no icon font, no image file). Stroke paths on a 24 grid, styled by .ico. */
const ICONS = {
  plus: 'M12 5v14M5 12h14',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  search: 'M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM20 20l-4-4',
  close: 'M6 6l12 12M18 6L6 18',
  info: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM12 11v5M12 8h.01',
  alert: 'M12 4l9 16H3zM12 10v4M12 17h.01',
  open: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  'open-hidden': 'M3 3l18 18M10.6 6.1A9.6 9.6 0 0 1 12 6c5 0 9 6 9 6a16 16 0 0 1-2.6 3.3M6.6 6.6C4.3 8.1 3 12 3 12s4 6 9 6a9 9 0 0 0 4.4-1.1M9.9 9.9a3 3 0 0 0 4.2 4.2',
  close_p: 'M7 7h10v10H7z',
  login: 'M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l4-4-4-4M14 12H4',
  verify: 'M12 3l7 3v6c0 4.4-3 7.6-7 9-4-1.4-7-4.6-7-9V6zM9 12l2 2 4-4',
  export: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  upload: 'M12 15V4M8 8l4-4 4 4M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
  check: 'M7 4L3 8l4 4M3 8h13M17 12l4 4-4 4M21 16H8',
  report: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4',
  score: 'M4 18a8 8 0 1 1 16 0M12 18l4-6',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  unlink: 'M9 15l-1.5 1.5a3.5 3.5 0 0 1-5-5L4 10M15 9l1.5-1.5a3.5 3.5 0 0 1 5 5L20 14M8 3v3M3 8h3M16 21v-3M21 16h-3',
  rename: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  copy: 'M9 9h10v11H9zM5 15V4h10',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  restore: 'M3 12a9 9 0 1 0 3-6.7M3 4v5h5',
  renew: 'M12 7v5l3 2M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18z',
  saved: 'M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  empty: 'M4 13l2.5-7h11l2.5 7M4 13v5h16v-5M4 13h5l1 2h4l1-2h5',
  history: 'M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7v5l3 2',
  tick: 'M5 12.5l4.5 4.5L19 7',
  tools: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  chip: 'M8 8h8v8H8zM10 3v3M14 3v3M10 18v3M14 18v3M3 10h3M3 14h3M18 10h3M18 14h3',
  refresh: 'M20 11a8 8 0 0 0-14.3-4.9L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16M20 20v-4h-4',
  chev: 'M6 9l6 6 6-6',
  updown: 'M8 9.5l4-4 4 4M8 14.5l4 4 4-4',
  back: 'M15 5l-7 7 7 7',
  minus: 'M5 12h14',
  swap: 'M4 8h13M14 5l3 3-3 3M20 16H7M10 13l-3 3 3 3',
  front: 'M8.5 7V5.5A1.5 1.5 0 0 1 10 4h8.5A1.5 1.5 0 0 1 20 5.5V14a1.5 1.5 0 0 1-1.5 1.5H17M4 10a1.5 1.5 0 0 1 1.5-1.5H13A1.5 1.5 0 0 1 14.5 10v8.5A1.5 1.5 0 0 1 13 20H5.5A1.5 1.5 0 0 1 4 18.5zM9.25 17.2v-5M7 14.4l2.25-2.4 2.25 2.4',
};
const ACT_ICON = { 'change-proxy': 'swap', open: 'open', 'open-hidden': 'open-hidden', close: 'close_p', login: 'login', verify: 'verify', export: 'export', check: 'check', report: 'report', score: 'score', 'link-email': 'link', link: 'link', unlink: 'unlink', rename: 'rename', delete: 'trash', remove: 'trash', create: 'plus', restore: 'restore', recreate: 'restore', renew: 'renew' };
const icon = (name, cls = '') => (ICONS[name] ? `<svg class="ico ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${ICONS[name]}"/></svg>` : '');
/** The operating system of a profile as a small logo (owner 2026-12-05): drawn here, one colour (currentColor), no network, no bitmap.
 *  f = filled shape, s = stroke. Unknown or empty: nothing (never a guess). The slot is fixed (16 px) so a column does not shift. */
const OS_ICONS = {
  macOS: { f: 'M11.2 8.5c0-1.6 1.3-2.3 1.4-2.4-.8-1.1-2-1.3-2.4-1.3-1-.1-2 .6-2.5.6s-1.3-.6-2.2-.6C4.3 4.8 3.2 5.5 2.6 6.5 1.4 8.5 2.3 11.5 3.4 13.1c.6.8 1.2 1.7 2.1 1.7.8 0 1.1-.5 2.1-.5s1.3.5 2.1.5c.9 0 1.5-.8 2-1.6.6-.9.9-1.8.9-1.8-.1 0-1.8-.7-1.8-2.9zM9.6 3c.5-.6.8-1.4.7-2.2-.7 0-1.5.5-2 1.1-.4.5-.8 1.3-.7 2.1.8.1 1.5-.4 2-1z', t: 'translate(.29 -.29) scale(1.06)' },
  Windows: { f: 'M1.7 3.3L7.3 2.5V7.4H1.7zM8.3 2.4L14.3 1.6V7.4H8.3zM1.7 8.6H7.3V13.5L1.7 12.7zM8.3 8.6H14.3V14.4L8.3 13.6z', t: 'translate(.4 .4) scale(.95)' },
  Linux: { f: 'M4.5 4.3a3.5 3.5 0 1 1 7 0a3.5 3.5 0 1 1-7 0zM2.7 10a5.3 5.1 0 1 1 10.6 0a5.3 5.1 0 1 1-10.6 0zM2 14.9a2.7 1.05 0 1 1 5.4 0a2.7 1.05 0 1 1-5.4 0zM8.6 14.9a2.7 1.05 0 1 1 5.4 0a2.7 1.05 0 1 1-5.4 0zM6.7 10.8a1.3 2.1 0 1 0 2.6 0a1.3 2.1 0 1 0-2.6 0zM5.8 4a.75.75 0 1 0 1.5 0a.75.75 0 1 0-1.5 0zM8.7 4a.75.75 0 1 0 1.5 0a.75.75 0 1 0-1.5 0z', nz: true },
  Android: { f: 'M2.8 9.2a5.2 5.2 0 0 1 10.4 0zM5.15 6.7a.85.85 0 1 0 1.7 0a.85.85 0 1 0-1.7 0zM9.15 6.7a.85.85 0 1 0 1.7 0a.85.85 0 1 0-1.7 0zM3.2 10.6H12.8V13.8a1 1 0 0 1-1 1H4.2a1 1 0 0 1-1-1zM1 10.8a.8.8 0 0 1 1.6 0v2.6a.8.8 0 0 1-1.6 0zM13.4 10.8a.8.8 0 0 1 1.6 0v2.6a.8.8 0 0 1-1.6 0z', s: 'M4.6 1.8L5.9 3.8M11.4 1.8L10.1 3.8', t: 'translate(-.53 -2.15) scale(1.08)' },
  iOS: { f: 'M6.2 1h3.6A2.2 2.2 0 0 1 12 3.2v9.6A2.2 2.2 0 0 1 9.8 15H6.2A2.2 2.2 0 0 1 4 12.8V3.2A2.2 2.2 0 0 1 6.2 1zM7.1 2.4v.8h1.8v-.8zM6.9 12.7v.8h2.2v-.8z' },
};
const osIcon = (os, cls = '') => (OS_ICONS[os]
  ? `<span class="os-slot${cls ? ` ${cls}` : ''}" role="img" aria-label="${os}" title="${os}"><svg class="os-ico" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><g${OS_ICONS[os].t ? ` transform="${OS_ICONS[os].t}"` : ''}${OS_ICONS[os].nz ? ' class="os-nz"' : ''}>${OS_ICONS[os].f ? `<path d="${OS_ICONS[os].f}"/>` : ''}${OS_ICONS[os].s ? `<path class="os-s" d="${OS_ICONS[os].s}"/>` : ''}</g></svg></span>`
  : '<span class="os-slot" aria-hidden="true"></span>');
/** Loading placeholder: grey lines, the words only for screen readers. */
const skeleton = (label, lines = 3, cls = '') => `<div class="skeleton ${cls}" role="status"><span class="sr-only">${esc(label)}</span>${'<span class="sk-line"></span>'.repeat(lines)}</div>`;

/** A small (i) that opens its explanation: for what a tooltip alone would keep from a keyboard. text: HTML. */
const info = (key, text, label = 'Giải thích') => `<details class="more info" data-k="${esc(key)}"><summary aria-label="${esc(label)}" title="${esc(label)}">${icon('info')}</summary><div class="more-body">${text}</div></details>`;

/** Redraw a box without closing what the reader had opened in it. */
function setHtml(box, html) {
  const open = new Set($$('details[data-k][open]', box).map((d) => d.dataset.k));
  const focused = box.contains(document.activeElement) ? document.activeElement.closest('details[data-k]')?.dataset.k : null;
  box.innerHTML = html;
  for (const d of $$('details[data-k]', box)) {
    if (open.has(d.dataset.k)) d.open = true;
    if (focused === d.dataset.k) $('summary', d).focus({ preventScroll: true });
  }
}

// ---- time ----------------------------------------------------------------------

function ago(ms) {
  if (!ms) return '—';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 10) return 'vừa xong';
  if (s < 60) return `${s} giây trước`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} phút trước`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} giờ trước`;
  return `${Math.round(h / 24)} ngày trước`;
}
const fullTime = (ms) => (ms ? globalThis.I18N?.dateTime(ms) ?? new Date(ms).toLocaleString('vi-VN') : '');
const clock = (ms) => globalThis.I18N?.time(ms) ?? new Date(ms).toLocaleTimeString('vi-VN', { hour12: false });
const timeTag = (ms) => (ms ? `<time data-ts="${ms}" title="${esc(fullTime(ms))}">${esc(ago(ms))}</time>` : '<span class="muted">—</span>');
function duration(a, b) {
  if (!a) return '—';
  const s = Math.max(0, Math.round(((b ?? Date.now()) - a) / 1000));
  if (s < 60) return `${s} giây`;
  const m = Math.floor(s / 60);
  if (m >= 60) return `${Math.floor(m / 60)} giờ ${m % 60} phút`;
  return `${m} phút ${s % 60} giây`;
}

// ---- server --------------------------------------------------------------------

// The server was restarted: it holds a new token. The page reads it from its own page again and goes on; the person
// is never told about it (owner 2026-12-04, «Còn xấu · Lỗi»). Only when that fails: one short sentence and a button.
const LOST = 'Mất kết nối: tải lại trang';
let tokenRead = null;
function freshToken() {
  tokenRead ??= (async () => {
    try {
      const page = await (await fetch('/', { cache: 'no-store', signal: AbortSignal.timeout(10_000) })).text();
      const found = /<meta name="ui-token" content="([0-9a-f]+)"/.exec(page)?.[1];
      if (!found) return false;
      TOKEN = found;
      return true;
    } catch {
      return false;
    }
  })().finally(() => (tokenRead = null));
  return tokenRead;
}
function lostConnection() {
  const host = $('dialog[open]') ?? document.body; // an open dialog covers the page
  if ($('.lost', host)) return;
  const bar = document.createElement('div');
  bar.className = 'lost';
  bar.setAttribute('role', 'alert');
  bar.innerHTML = `<span>${LOST}</span><button class="btn btn-sm" type="button">Tải lại</button>`;
  $('button', bar).addEventListener('click', () => location.reload());
  host.append(bar);
}

/** timeout (ms): give up and throw, so a read that never answers cannot leave a cell "loading" for good. */
async function api(path, body, { timeout = 0, again = true } = {}) {
  const opts = { headers: { 'X-UI-Token': TOKEN } };
  if (body !== undefined) {
    opts.method = 'POST';
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  if (timeout) opts.signal = AbortSignal.timeout(timeout);
  let res;
  try {
    res = await fetch(path, opts);
  } catch (err) {
    if (err?.name === 'TimeoutError') throw new Error('Máy chủ không trả lời');
    throw err;
  }
  // Refused for the token before anything was done: safe to ask once more with the new one.
  if (res.status === 401) {
    if (again && (await freshToken())) return api(path, body, { timeout, again: false });
    lostConnection();
    throw Object.assign(new Error(LOST), { status: 401, data: {} });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, data });
  return data;
}

async function act(name, body, { quiet = false } = {}) {
  try {
    const { job } = await api(`/api/actions/${name}`, body);
    if (name === 'open' && Array.isArray(body?.profileIds)) for (const id of body.profileIds) body.show === false ? S.hiddenOpen.set(id, Date.now()) : S.hiddenOpen.delete(id);
    upsertJob(job);
    if (job.lane === 'long') {
      S.follow = false;
      S.viewJob = job.id;
      S.trayOpen = true;
      S.trayPickedAt = Date.now();
    }
    renderActivity();
    renderLog(true);
    toast(job.status === 'queued' ? `Đã xếp hàng (chờ việc trước xong): ${job.title}` : `Bắt đầu: ${job.title}`);
    return job;
  } catch (err) {
    if (!quiet) toast(err.message, 'bad'); // quiet: the caller says it (the create popup shows the reason itself)
    throw err;
  }
}

// A job that is over, whatever way it ended ("interrupted": the server went away under it).
const ENDED = ['done', 'failed', 'cancelled', 'interrupted'];
/** After a (re)connect the page holds a new job list: every job it was following is over, or gone from the list (the
 *  server died before it wrote it down). Over: end it once. Gone: stop following and read the lists again. */
function settleFollowed() {
  const gone = (id) => !S.jobs.has(id);
  const ids = [SET.delJob, ...S.batches.keys(), ...TRASHES.keys()].filter(Boolean);
  for (const id of new Set(ids)) {
    const job = S.jobs.get(id);
    if (job && ENDED.includes(job.status)) onJobEnded(job);
    else if (gone(id)) {
      if (SET.delJob === id) { SET.delJob = null; PXB.at = 0; loadProxyBook().then(redrawProxies); }
      if (S.batches.delete(id)) { loadProxyBook(); renderRows(); }
      if (TRASHES.delete(id)) { renderRows(); scheduleVault(300); }
    }
  }
}
// ---- language ------------------------------------------------------------------

/** A switch is one frame (owner 2026-12-07: «đừng để khi đổi ngôn ngữ thì lag»): i18n.js translates what is on the
 *  page in place. Nothing is drawn again or asked of the server, open boxes and what is typed stay. */
function showLang(code) {
  if (!code || !globalThis.I18N) return;
  const root = document.documentElement;
  root.classList.add('lang-switching'); // widths change with the words: nothing slides there afterwards
  if (I18N.set(code)) {
    for (const b of $$('[data-q2-lang]')) b.setAttribute('aria-pressed', String(b.dataset.q2Lang === I18N.lang));
    // tooltips with a full date are written by this code, in the chosen language
    for (const t of $$('time[data-ts], time[datetime]')) t.title = fullTime(Number(t.dataset.ts) || Date.parse(t.dateTime));
    syncSegs(); // the pill of a segmented control fits its new label in the same frame
  }
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('lang-switching')));
}
let langUnsaved = false;
/** The page changes at once; the save goes on behind it. A save that fails is said, the choice stays. */
function chooseLang(code) {
  if (code === I18N.lang && !langUnsaved) return;
  showLang(code);
  langUnsaved = true;
  api('/api/language', { lang: code }).then(() => {
    if (S.config) S.config.lang = code;
    if (I18N.lang === code) langUnsaved = false;
  }).catch((err) => toast(`Chưa lưu được ngôn ngữ · ${err.message}`, 'bad'));
}

function connect() {
  const es = new EventSource(`/api/events?token=${encodeURIComponent(TOKEN)}`);
  es.addEventListener('hello', (e) => {
    const d = JSON.parse(e.data);
    S.snap = d.snapshot;
    reapplyEdits();
    S.jobs = new Map(d.jobs.map((j) => [j.id, { ...j, title: jobTitle(j.title) }]));
    S.sites = d.sites;
    S.config = d.config;
    if (!langUnsaved) showLang(d.config?.lang); // a choice the server does not have yet stays
    S.connected = true;
    S.lastTableKey = '';
    renderAll();
    loadVault();
    settleFollowed();
  });
  es.addEventListener('snapshot', (e) => {
    S.snap = JSON.parse(e.data);
    reapplyEdits();
    S.connected = true;
    renderHeader();
    renderStats();
    renderRows();
    refreshProxyBook();
    // A profile appeared, went away or changed its email: the vault (recycle bin, saved data) is behind.
    if (vaultKey() !== S.vaultKey) scheduleVault(1200);
  });
  es.addEventListener('job', (e) => {
    const job = JSON.parse(e.data);
    const prev = S.jobs.get(job.id);
    upsertJob(job);
    if (prev?.status !== job.status && ENDED.includes(job.status)) onJobEnded(job);
    renderActivity();
    renderStats();
    if (S.progressJob) renderProgress(); // the run shown, or a "Thử lại" of one of its rows
    if (job.kind === 'probe') onAddJob(job);
    if (S.tab === 'history') renderHistory();
  });
  es.addEventListener('log', (e) => {
    const entry = JSON.parse(e.data);
    const list = S.logs.get(entry.jobId) ?? [];
    list.push(entry);
    if (list.length > 600) list.splice(0, list.length - 400);
    S.logs.set(entry.jobId, list);
    if (entry.jobId === viewedJob()?.id) appendLogLine(entry);
  });
  // Server-side changes to saved data (cookie refresh, purge of a removed email).
  es.addEventListener('vault-changed', () => {
    S.bundlesStale = true;
    scheduleVault(500);
    if (S.tab === 'bundles') loadBundles();
  });
  es.onerror = () => {
    S.connected = false;
    renderHeader();
    // A refused stream (the old token) is closed for good by the browser: open a new one with a fresh token. A server
    // that is down keeps the stream retrying by itself.
    if (es.readyState === EventSource.CLOSED) setTimeout(() => freshToken().then(connect), 1500);
  };
}

function upsertJob(job) {
  const next = { ...(S.jobs.get(job.id) ?? {}), ...job };
  next.title = jobTitle(next.title);
  S.jobs.set(job.id, next);
}

/** Watch an "Đổi proxy…" of many rows: they stay ticked until the job says what became of each. */
function followBatch(job, rows) {
  S.batches.set(job.id, new Map(rows.map((r) => [r.p.id, r.key])));
  for (const r of rows) S.moveErr.delete(r.key);
  upsertJob(job);
  renderActivity();
  renderRows();
  toast(`Bắt đầu: ${job.title}`);
  const now = S.jobs.get(job.id);
  if (now && !['queued', 'running'].includes(now.status)) endBatch(now);
}
/** Done rows are unticked; the others stay ticked with their reason; an unknown one waits for a read. */
function endBatch(job) {
  const keys = S.batches.get(job.id);
  S.batches.delete(job.id);
  let bad = 0;
  for (const it of job.items ?? []) {
    const key = keys.get(it.key);
    if (!key) continue;
    if (it.status === 'done') {
      S.selected.delete(key);
      continue;
    }
    bad++;
    if (it.status === 'unknown') markUnsure(it.key, 'proxy');
    S.moveErr.set(key, it.status === 'unknown' ? UNSURE : it.detail || (it.info?.retry ? 'Chưa đổi · thử lại' : 'Chưa đổi proxy'));
  }
  if (job.lane !== 'long' && job.status !== 'failed') toast(bad ? `${bad} profile chưa đổi` : 'Đã đổi proxy', bad ? 'bad' : '');
  loadProxyBook();
  renderRows();
}

/** The Delete box (new server): rows stay ticked until the job says what became of each. Job id -> Map(profile id -> row key). */
const TRASHES = new Map();
function followTrash(job, ps) {
  TRASHES.set(job.id, new Map(ps.map((p) => [p.id, `p:${p.id}`])));
  for (const p of ps) S.moveErr.delete(`p:${p.id}`);
  renderRows();
  const now = S.jobs.get(job.id);
  if (now && !['queued', 'running'].includes(now.status)) endTrash(now);
}
/** Deleted rows are unticked (the server already took them off the list); the others stay ticked with their reason. */
function endTrash(job) {
  const keys = TRASHES.get(job.id);
  TRASHES.delete(job.id);
  if (!keys) return;
  for (const it of job.items ?? []) {
    const key = keys.get(it.key);
    if (!key) continue;
    if (it.status === 'done') {
      S.selected.delete(key);
      S.moveErr.delete(key);
    } else S.moveErr.set(key, it.status === 'unknown' ? UNSURE : it.detail || 'Chưa xóa được');
  }
  renderRows();
}

// titles start (pure: src/ui/dashboard-sort.test.js runs this block on its own)
/** Job titles stored before 2026-12-03 named the profile raw ("Mở #886 TEST-auto-…") and used old words:
 *  shown in today's wording ("Mở profile #886"). New titles pass through unchanged. */
const OLD_TITLES = [
  [/^Mở #(\d+) .*$/, 'Mở profile #$1'],
  [/^Đóng #(\d+) .*$/, 'Đóng profile #$1'],
  [/^Chạy login (\S+) · #(\d+) .*$/, 'Đăng nhập lại profile #$2 · $1'],
  [/^Chạy login (\S+) · (\d+ profile)$/, 'Đăng nhập lại $2 · $1'],
  [/^Kiểm đăng nhập (\S+) · #(\d+) .*$/, 'Kiểm tra đăng nhập profile #$2 · $1'],
  [/^Kiểm đăng nhập (\S+) · (\d+ profile)$/, 'Kiểm tra đăng nhập $2 · $1'],
  [/^Xuất dữ liệu · #(\d+) .*$/, 'Xuất dữ liệu profile #$1'],
  [/^Xuất dữ liệu · (\d+ profile)$/, 'Xuất dữ liệu $1'],
  [/^Đối chiếu · #(\d+) .*$/, 'So với bản gốc profile #$1'],
  [/^Đối chiếu · (\d+ profile)$/, 'So với bản gốc $1'],
  [/^Lưu dữ liệu rồi xóa · #(\d+) .*$/, 'Xóa profile #$1 (lưu dữ liệu trước)'],
  [/^Lưu dữ liệu rồi xóa · (\d+ profile)$/, 'Xóa $1 (lưu dữ liệu trước)'],
  [/^Xóa · #(\d+) .*$/, 'Xóa profile #$1'],
  [/^Xóa · (\d+ profile)$/, 'Xóa $1'],
  [/^Lưu dữ liệu lần đầu · #(\d+) .*$/, 'Lưu dữ liệu lần đầu profile #$1'],
  [/^Gắn (\S+) ↔ #(\d+) .*$/, 'Gắn $1 với profile #$2'],
  [/^Khôi phục( \(tạo mới\))? #(\d+) .*$/, 'Khôi phục$1 profile #$2'],
  [/^Nạp (\d+ bản dữ liệu) thành profile mới(.*)$/, 'Tạo profile từ $1$2'],
];
function jobTitle(title) {
  const t = String(title ?? '');
  for (const [re, to] of OLD_TITLES) if (re.test(t)) return t.replace(re, to);
  return t;
}
// titles end

function onJobEnded(job) {
  if (['export', 'retire', 'import', 'restore', 'delete', 'link', 'create', 'remove-email'].includes(job.kind)) {
    S.bundlesStale = true;
    if (S.tab === 'bundles') loadBundles();
  }
  // Countries just measured: the create dialog and Cấu hình read them again.
  if (job.kind === 'probe') {
    PXC.at = 0;
    PXB.at = 0;
    if (isScreen('settings') && SET.section === 'config') loadConfig();
    if (isScreen('settings') && SET.section === 'proxy') loadProxyBook().then(() => isScreen('settings') && SET.section === 'proxy' && keepFocus(document.activeElement?.id ? `#${document.activeElement.id}` : null));
  }
  if (['create', 'import', 'restore', 'change-proxy'].includes(job.kind)) PXB.at = 0; // a profile is on another proxy now
  if (job.kind === 'delete-proxy') endProxyDelete(job);
  if (S.batches.has(job.id)) endBatch(job);
  if (TRASHES.has(job.id)) endTrash(job);
  // the profile list refresh that follows these jobs takes a few seconds
  // A delete took each profile off the list as it went (monitor.forget): nothing to wait for.
  if (['delete', 'retire'].includes(job.kind)) scheduleVault(300);
  else if (!['open', 'close'].includes(job.kind)) scheduleVault(3500);
  if (['create', 'import', 'restore', 'delete', 'retire', 'fidelity'].includes(job.kind) && S.tab === 'quality') loadQuality();
  const bad = (job.items ?? []).filter((it) => ['error', 'logged-out', 'login-failed', 'mismatch', 'gate-failed'].includes(it.status)).length;
  if (job.kind === 'delete-proxy') return; // its one message is said by endProxyDelete
  // A restore says its one line, "Đã khôi phục 2 · hết chỗ 1": the rows that did not fit are not errors.
  // One place per message: the popup / bubble says how a job ended, so no toast repeats it.
  void bad;
}

// ---- derived -------------------------------------------------------------------

const byId = (id) => S.snap?.profiles.find((p) => p.id === id) ?? null;
const isOpen = (id) => S.snap?.openIds.includes(id);
const busyOf = (id) => S.snap?.busy?.[id] ?? null;

function latestLogin(p) {
  let best = null;
  for (const [site, r] of Object.entries(p.login ?? {})) if (!best || r.at > best.at) best = { site, ...r };
  return best;
}

function viewedJob() {
  if (!S.follow && S.viewJob && S.jobs.has(S.viewJob)) return S.jobs.get(S.viewJob);
  const all = [...S.jobs.values()];
  return (
    all.find((j) => j.status === 'running' && j.lane === 'long') ??
    all.find((j) => j.status === 'running') ??
    all.sort((a, b) => b.createdAt - a.createdAt)[0] ??
    null
  );
}

// ---- render: header, stats -------------------------------------------------------

function renderHeader() {
  const el = $('#api-status');
  const draw = (html) => {
    if (el.dataset.html === html) return;
    el.dataset.html = html;
    setHtml(el, html);
  };
  // A top-bar status: dot, name, port; an error opens below it (details), never widens the bar.
  if (!S.connected) return draw(`<span class="dot bad" aria-hidden="true"></span>${more('conn', '<span class="err">Mất kết nối</span>', 'Chạy lại server rồi tải lại trang.', 'pop')}`);
  const a = S.snap?.api;
  if (!a || a.up === null) return draw('<span class="dot" aria-hidden="true"></span><span class="lbl">Đang kết nối…</span>');
  const tone = a.up && !a.error ? 'good' : a.up ? 'warn' : 'bad';
  const name = `<span class="lbl">AdsPower</span><span class="num port">${esc(a.port)}</span>`;
  // Down: one pill, dot and four words; the port stays in its tooltip.
  if (!a.up) return draw(`<span class="api-pill bad" role="status" title="AdsPower Local API, cổng ${esc(a.port)}: không trả lời"><span class="dot bad" aria-hidden="true"></span>AdsPower không trả lời</span>`);
  const state = `<span class="sr-only">đang trả lời</span>`;
  draw(`<span class="dot ${tone}" aria-hidden="true" title="AdsPower Local API, cổng ${esc(a.port)}${a.up ? '' : ': không trả lời'}"></span>${a.error || !a.up
    ? more('api', `${name}${a.up ? '' : '<span class="err"> không trả lời</span>'}`, esc(a.error || 'Mở AdsPower rồi bấm Làm mới.'), 'pop')
    : `<span class="api-name" title="AdsPower Local API, cổng ${esc(a.port)}">${name}</span>`}${state}`);
}

// Plan limit, mirrors planLimitInfo / slotText in vault.js: UI_PROFILE_LIMIT (.env) wins, else the newer
// of the owner's number (edited here) and the number from AdsPower's last quota refusal, else 52.
// null = the live count is above the number, which proves it wrong: nothing is disabled for slots
// (AdsPower decides, the job reports its refusal) and the owner is asked to fix the number.
const WRONG_LIMIT_TEXT = 'hạn mức đang đặt nhỏ hơn số profile đang có: sửa lại số';
const LIMIT_SOURCE = { env: 'khóa bởi cấu hình máy chủ', owner: 'bạn đặt', learned: 'AdsPower báo khi từ chối', default: 'mặc định' };
function knownLimit(limit, used) {
  return limit == null || used > limit ? null : limit;
}
function freeSlots(limit, used) {
  const l = knownLimit(limit, used);
  return l == null ? Infinity : l - used;
}

/** Plan usage in the side bar, the count next to the page title, the attention badge on "Profile". */
function renderStats() {
  if (!S.snap) return;
  const ps = S.snap.profiles;
  const attention = allRows().filter((r) => shownRow(r) && needsAttention(r)).length;
  const lim = knownLimit(S.config.planLimit, ps.length);
  const free = lim == null ? null : Math.max(0, lim - ps.length);
  const tone = lim == null ? 'warn' : free <= 0 ? 'bad' : free <= 3 ? 'warn' : '';
  // Top bar: "Gói 15/52" and a thin bar, read only (owner 2026-12-03: the limit is edited in Cài đặt).
  const said = lim == null ? `${ps.length} profile · ${WRONG_LIMIT_TEXT} trong Cài đặt${S.config.planLimitStated ? ` (${S.config.planLimitStated})` : ''}` : `${ps.length}/${lim} profile · ${free} chỗ trống`;
  const html = `<span class="pl">Gói</span><b class="num plan-value ${tone}">${lim == null ? `${esc(ps.length)}<span class="plan-wrong">/?</span>` : `${esc(ps.length)}/${esc(lim)}`}</b><span class="plan-bar ${tone}"><span></span></span>`;
  const box = $('#plan');
  if (box.dataset.html !== html) {
    box.dataset.html = html;
    box.innerHTML = html;
  }
  box.title = said;
  box.setAttribute('aria-label', `Hạn mức: ${said}`);
  const bar = $('.plan-bar span', box);
  if (bar) bar.style.width = `${lim ? Math.min(100, Math.round((ps.length / lim) * 100)) : 100}%`;
  const badge = $('#nav-attn');
  badge.hidden = !attention;
  badge.textContent = attention || '';
  badge.title = attention ? `${attention} cần chú ý` : '';
}

// ---- rows: one line per account or profile ------------------------------------------
//
// The live profile list (S.snap, pushed by the server) and the account vault (S.vault: emails, recycle
// bin, saved data, proxies; read on demand) are joined here, so one table answers "what is this account,
// does it work, what can I do with it". Keys: "p:<profile id>" for a listed profile, "acc:<email>" or
// "unl:<profile id>" for one that is not listed (no profile yet, recycle bin, expired, lost).

const gateBlocked = (x) => Boolean(x?.gate && x.gate.status !== 'pass');
// Vault row that "Gia hạn" can handle (the same rule the server applies): an account, or a test profile.
const canRenew = (x) => Boolean(x.email || String(x.profile?.name ?? '').startsWith(S.config.testPrefix));

function allRows() {
  if (!S.snap) return [];
  const v = S.vault;
  const listed = new Set(S.snap.profiles.map((p) => p.id));
  const rows = S.snap.profiles.map((p) => {
    const acc = v?.accounts.find((a) => a.status === 'active' && a.profile?.id === p.id) ?? null;
    const unl = v?.unlinked.find((u) => u.profile.id === p.id) ?? null;
    const email = p.linked ? p.email : '';
    // The vault may be a few seconds behind the list: only a row that agrees with it is used.
    const x = email ? (acc?.email === email ? acc : null) : unl;
    return { key: `p:${p.id}`, kind: 'active', p, x, email, isTest: p.isTest || Boolean(x?.isTest), score: p.score };
  });
  if (!v) return rows;
  const linkedNow = new Set(rows.map((r) => r.email).filter(Boolean));
  for (const a of v.accounts) {
    if (a.status === 'active' || linkedNow.has(a.email) || (a.profile && listed.has(a.profile.id))) continue;
    if (a.status === 'stored' && S.hiding.has(a.profile?.id)) continue; // being taken off the list with its email
    rows.push({ key: `acc:${a.email}`, kind: a.status, p: null, x: a, email: a.email, isTest: a.isTest, score: a.score });
  }
  for (const u of v.unlinked) {
    if (u.status === 'active' || listed.has(u.profile.id) || S.hiding.has(u.profile.id)) continue;
    rows.push({ key: `unl:${u.profile.id}`, kind: u.status, p: null, x: u, email: '', isTest: u.isTest, score: u.score });
  }
  return rows;
}

// filter start (pure: src/ui/deleted-filter.test.js runs this block on its own)
/** In the AdsPower bin, expired or lost: no live profile. Listed only under "Đã xóa" (owner 2026-12-04, «đừng có show
 *  ở phía dưới như này»); no other filter, count or badge includes them. */
const isDeleted = (r) => ['stored', 'expired', 'lost'].includes(r.kind);
const FILTERS = [
  ['all', 'Tất cả', (r) => !isDeleted(r)],
  ['open', 'Đang mở', (r) => r.p && isOpen(r.p.id)],
  ['attention', 'Cần chú ý', (r) => needsAttention(r)],
  ['unchecked', 'Chưa kiểm tra', (r) => r.p && !Object.keys(r.p.login ?? {}).length],
  ['noemail', 'Chưa gắn email', (r) => r.p && !r.email],
  ['noprofile', 'Chưa có profile', (r) => r.kind === 'none'],
  ['stored', 'Đã xóa', isDeleted],
];
/** A live profile that needs a look. Deleted ones that run out are said by the warnings chip. */
function needsAttention(r) {
  return Boolean(r.p) && (gateBlocked(r.p) || Object.values(r.p.login ?? {}).some((x) => ATTENTION.has(x.status)));
}
/** "Hiện profile TEST-" unticked: no TEST- row at all, live or not (grader 2026-12-04: a running one still showed). */
const isTestRow = (r) => Boolean(r.isTest) || /^TEST-/i.test(r.p?.name ?? r.x?.profile?.name ?? '');
const shownRow = (r) => S.showTest || !isTestRow(r);
// filter end

/** A search that reads as a proxy line (host:port, host:port:user:pass, user:pass@host:port, with or without a scheme):
 *  its "host:port", lowercase; else null. The login is never compared: the profiles on that address are found. */
function proxyQuery(q) {
  const t = q.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/$/, '');
  const at = t.includes('@') ? t.slice(t.lastIndexOf('@') + 1) : t;
  const m = /^(\[[^\]]+\]|[^:\s]+):(\d{1,5})(?::|$)/.exec(at);
  return m && (m[1].includes('.') || m[1].startsWith('[')) ? `${m[1].replace(/^\[|\]$/g, '')}:${m[2]}`.toLowerCase() : null;
}
function filteredRows(filter = S.filter) {
  const q = S.q.trim().toLowerCase();
  const pq = proxyQuery(q);
  const test = (FILTERS.find(([id]) => id === filter) ?? FILTERS[0])[2];
  return allRows().filter((r) => {
    if (!shownRow(r) || !test(r)) return false;
    if (S.group && r.p?.groupId !== S.group) return false;
    if (!q) return true;
    const p = r.p ?? r.x?.profile ?? {};
    const px = rowProxy(r);
    const at = String(px.address ?? '').split(' ').pop().toLowerCase(); // "host:port" of the proxy the row is on
    if (pq) return at === pq;
    return [r.email, p.name, p.no, p.id, p.remark, p.groupName, p.ip, p.country || px.country, at].some((v) => String(v ?? '').toLowerCase().includes(q));
  });
}

// ---- sorting the list by a column (headers are buttons; sections and the selection stay) -------------
// sort start (pure: src/ui/dashboard-sort.test.js runs this block on its own)
const SORT_KEYS = ['no', 'account', 'proxy', 'score', 'login', 'saved', 'opened'];
/** Compares two rows by their facts ({ account, proxy, score, login, saved, opened }). A missing value (null) goes last in
 *  either direction; equal values keep the order they came in (Array.prototype.sort is stable). */
function compareFacts(a, b, key, dir) {
  const x = a[key];
  const y = b[key];
  if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1;
  const d = typeof x === 'string' ? (globalThis.I18N?.compare(x, y) ?? x.localeCompare(y, 'vi', { sensitivity: 'base', numeric: true })) : x - y;
  return dir === 'desc' ? -d : d;
}
/** Login fact: problems first, then warnings, then fine; inside each, the most recent check first. */
const LOGIN_RANK = (status) => (['logged-out', 'login-failed', 'error', 'gate-failed'].includes(status) ? 0 : ['ok', 'logged-in'].includes(status) ? 2 : 1);
const loginFact = (status, at) => (status == null ? null : LOGIN_RANK(status) * 1e13 + (1e13 - (at ?? 0)));
/** Proxy fact: a proxy problem first, then by country, then by proxy number (#2 before #10); none: null. */
function proxyFact(country, id, problem = false) {
  if (!country && id == null) return problem ? '0' : null;
  return `${problem ? 0 : 1} ${String(country ?? '').toUpperCase() || '~'} ${id ?? ''}`;
}
// sort end

// proxy start (pure: src/ui/profile-proxy.test.js runs this block on its own)
/** Does AdsPower route this profile through a proxy at all? */
const onProxy = (p) => Boolean(p?.proxy?.host) && p.proxy.soft !== 'no_proxy';
/** The saved proxy a profile is on: the one whose list names the profile (host, port and user matched by the back
 *  end), else the only saved one at that host and port. book: the proxy book; vault: used while the book is not read. */
function savedProxyOf(p, book, vault) {
  if (!onProxy(p)) return null;
  const list = book ?? (vault ?? []).map((x) => ({ proxyId: String(x.id), name: '', country: null, host: x.host, port: x.port }));
  const same = list.filter((x) => String(x.host).toLowerCase() === String(p.proxy.host).toLowerCase() && String(x.port) === String(p.proxy.port));
  const named = same.find((x) => (x.profiles ?? []).some((u) => u.id === p.id));
  return named ?? (same.length === 1 ? same[0] : null);
}
/** What one table row says about its proxy. A profile with a proxy in AdsPower always has one here, with or without
 *  an email or a country of its own (owner 2026-12-03: «nó có proxy nhưng lại k thê rhienej»).
 *  countryOf(id): the saved proxy's country when neither the profile nor the book entry has one. */
function proxyOfRow(p, kept, book, vault, countryOf = () => null) {
  const saved = savedProxyOf(p, book, vault);
  const own = kept && !kept.missing ? kept : null;
  const id = saved ? String(saved.proxyId) : onProxy(p) ? null : own ? String(own.id) : null;
  const country = String(p?.country || saved?.country || (id ? countryOf(id) : '') || '').toUpperCase();
  const name = String(saved?.name ?? '').trim();
  const proto = (t) => String(t ?? '').trim().toUpperCase();
  const host = (h) => String(h ?? '').split('@').pop(); // never a login typed into the host field
  const address = onProxy(p) ? `${proto(p.proxy.type)} ${host(p.proxy.host)}${p.proxy.port ? `:${p.proxy.port}` : ''}`.trim()
    : own?.host ? `${proto(own.type)} ${host(own.host)}`.trim() : '';
  // The cell: the protocol in front, then the host, never a saved number (owner 2026-12-04, «pw186.datte.org : thể
  // hiện như này là được bỏ #», «giao thức thì để ở đằng trước nằm ở giữa 2 dòng ip và host»). A short name the owner
  // gave a saved proxy stands for the host; a long one stays in the tooltip.
  const way = proto(onProxy(p) ? p.proxy.type : own?.type ?? saved?.type);
  const server = host(onProxy(p) ? p.proxy.host : own?.host ?? saved?.host);
  const short = name && name.length <= 14 && name.split(/\s+/).length <= 2 ? name : '';
  const label = id ? short || server || `#${id}` : server;
  // the way out: the IP AdsPower recorded for the profile, else the saved proxy's; none without a proxy
  const ip = onProxy(p) ? String(p.ip || saved?.exitIp || '') : '';
  return { has: onProxy(p) || Boolean(own) || Boolean(country), country, ip, id, name, label, address, way };
}
// proxy end
const rowProxy = (r) => proxyOfRow(r.p, r.x?.proxy, typeof PXB === 'undefined' ? null : PXB.proxies, S.vault?.proxies, (id) => (typeof PXC === 'undefined' ? null : PXC.map?.get(id)?.country));

/** What a row is sorted by. */
function sortFacts(r) {
  const p = r.p ?? r.x?.profile ?? null;
  const login = latestLogin(r.p ?? r.x ?? {});
  const b = r.x?.bundle;
  const px = rowProxy(r);
  return {
    no: Number(rowProfile(r)?.no) || null,
    account: r.email || p?.name || '',
    proxy: proxyFact(px.country, px.id ?? (px.label || null), Boolean(proxyProblem(r))),
    score: r.score ? Number(r.score.score) : null,
    login: login ? loginFact(login.status, login.at) : null,
    saved: b ? Date.parse(b.exportedAt) : null,
    opened: r.p?.lastOpen ?? null,
  };
}
function sortList(list) {
  if (!S.sort) return list;
  const facts = new Map(list.map((r) => [r, sortFacts(r)]));
  return [...list].sort((a, b) => compareFacts(facts.get(a), facts.get(b), S.sort.key, S.sort.dir));
}
/** Header state: arrow and aria-sort on the sorted column. */
function renderSortHeads() {
  for (const th of $$('.grid.accounts thead th[data-sort-col]')) {
    const on = S.sort?.key === th.dataset.sortCol;
    if (on) th.setAttribute('aria-sort', S.sort.dir === 'asc' ? 'ascending' : 'descending');
    else th.removeAttribute('aria-sort');
    th.classList.toggle('is-sorted', on);
    th.classList.toggle('is-desc', on && S.sort.dir === 'desc');
  }
}

const SECTIONS = [
  ['active', 'Đang có profile'],
  ['none', 'Email chưa có profile'],
  ['stored', 'Trong thùng rác AdsPower'],
  ['gone', 'Hết hạn thùng rác hoặc mất profile'],
];
const sectionOf = (r) => (['expired', 'lost'].includes(r.kind) ? 'gone' : r.kind);

// ---- cells ---------------------------------------------------------------------------
// A row shows what is needed to decide or click, at most two lines per cell. Everything else is in a
// tooltip and in the row's "details" dialog (the name is its button).


/** A coloured word with a small icon: a warning that belongs to one cell. tone: bad | warn. text, tip: plain. */
const flag = (tone, text, tip = '') => `<span class="flag ${tone}"${tip ? ` title="${esc(tip)}"` : ''}>${icon('alert')}${esc(text)}</span>`;

/** What is wrong with an account's mailbox, in a few words, or ''. */
function mailboxWarning(a) {
  const m = a?.mailbox;
  if (!m) return '';
  if (!m.found) return 'Không có hộp thư';
  if (m.suspended) return 'Hộp thư bị khóa';
  const days = m.expiresAt ? Math.floor((m.expiresAt - Date.now()) / 86_400_000) : null;
  return days != null && days <= 7 ? `Hộp thư còn ${days} ngày` : '';
}

/** A proxy's protocol as stored, in capitals: a saved "https" or "ssh" proxy is never shown as HTTP. */
function protoName(type) {
  const t = String(type ?? '').trim().toLowerCase();
  return /^[a-z0-9]{1,12}$/.test(t) ? t.toUpperCase() : '';
}

/** The kind of a saved proxy as a person reads it: one never given out is not named as if it were a choice. */
const savedKind = (type) => (protoName(type) && isOtherType(type) ? 'Loại không dùng' : protoName(type));

/** The proxy problem of a row, or null: [tone, short text, tip]. */
function proxyProblem(r) {
  const vp = r.x?.proxy;
  if (!S.vault || !vp) return null;
  if (vp.missing) return ['bad', 'Proxy mất', 'Proxy không còn trong AdsPower'];
  const where = `${savedKind(vp.type)} ${vp.host}`.trim();
  if (vp.used > S.vault.proxyLimit) return ['bad', 'Proxy quá giới hạn', `Vượt giới hạn ${vp.used}/${S.vault.proxyLimit} · ${where}`];
  if (vp.needsChange) return ['warn', 'Proxy cần đổi', `Proxy cần đổi · ${where}`];
  return null;
}

// One fact a column, as in AdsPower's own list (owner 2026-12-04, «các cột thể hiện đẹp như này cơ mà»). A profile
// with no name has an empty Tên: its number says which row it is («k có tên thì k điền»).
const rowProfile = (r) => r.p ?? r.x?.profile ?? null;
const rowTitle = (r) => r.email || rowProfile(r)?.name || '';
/** What a screen reader is told the row is: its name, else "profile 1036". */
const rowSpoken = (r) => rowTitle(r) || (rowProfile(r)?.no ? `profile ${rowProfile(r).no}` : 'dòng này');
const nameMark = (tone, text, tip = text) => `<span class="nmark ${tone}" role="img" aria-label="${esc(text)}" title="${esc(tip)}">${icon('alert')}</span>`;
/** What is not normal about a row, as a small mark next to the name; a row without a live profile says it in words. */
function stateMarks(r) {
  const out = [];
  if (!r.p) out.push(stateNote(r));
  else if (gateBlocked(r.p)) {
    const g = r.p.gate;
    const text = g.status === 'pending' ? 'Chưa kiểm tra xong' : 'Không đạt kiểm tra';
    const tip = g.status === 'pending' ? 'Kiểm tra sau khi tạo chưa xong: đừng dùng' : `Không đạt kiểm tra sau khi tạo: ${g.fails.join('; ')}`;
    out.push(`<button type="button" class="nmark bad as-btn" data-row-act="details" data-key="${esc(r.key)}" aria-label="${esc(text)}" title="${esc(tip)}">${icon('alert')}</button>`);
  } else if (busyOf(r.p.id)) {
    const busy = busyOf(r.p.id);
    const text = busy.status === 'queued' ? 'Đang chờ' : 'Đang chạy';
    out.push(`<span class="nmark info" role="img" aria-label="${text}" title="${esc(busy.title ?? text)}"><span class="spin" aria-hidden="true"></span></span>`);
  }
  const mail = mailboxWarning(r.x);
  if (mail) out.push(nameMark('bad', mail));
  if (r.x?.nameMismatch) out.push(nameMark('warn', 'Tên khác email'));
  if (S.moveErr.has(r.key)) out.push(nameMark('bad', S.moveErr.get(r.key)));
  return out.join('');
}
function numberCell(r) {
  const no = rowProfile(r)?.no;
  return no ? `<span class="no-line">${osIcon(rowProfile(r)?.os)}<button type="button" class="no" data-row-act="details" data-key="${esc(r.key)}" aria-label="Chi tiết profile ${esc(no)}" title="Xem chi tiết">${esc(no)}</button></span>` : NIL;
}
function groupCell(r) {
  if (r.p) return groupSlot(r.p);
  const g = rowProfile(r)?.groupName;
  return g ? `<span class="cut" data-user title="${esc(g)}">${esc(g)}</span>` : NIL;
}
/** Tên: edited in place on a live profile with no email; else it opens the details (Số does too). Narrow screens
 *  have no Số column: their compact second line carries the number, and a press on the name opens the details. */
function accountCell(r) {
  const p = rowProfile(r);
  const title = rowTitle(r);
  const edits = canRename(r);
  const tip = [title, edits ? 'Bấm để sửa tên' : 'Bấm để xem chi tiết', r.email && p?.name && p.name.toLowerCase() !== r.email ? `Tên: ${p.name}` : '', noLinks(r.p?.remark)].filter(Boolean).join('\n');
  const named = edits ? nameSlot(r.p, tip, r.key) : title ? `<button type="button" class="name" data-user data-row-act="details" data-key="${esc(r.key)}" title="${esc(tip)}">${esc(title)}</button>` : '';
  const name = title ? named : `${named}<button type="button" class="name name-m" data-row-act="details" data-key="${esc(r.key)}" aria-label="Chi tiết ${esc(rowSpoken(r))}">#${esc(p?.no ?? '')}</button>`;
  return `<div class="who${r.kind === 'stored' && !r.p ? ' is-gone' : ''}">
    <div class="name-line">${name}${r.isTest ? '<span class="tag">TEST</span>' : ''}${stateMarks(r)}</div>
    <div class="sub m" title="${esc(plainOf(mobileSub(r)))}">${mobileSub(r)}</div>
  </div>`;
}

/** One test for "the data folder will be copied back" (the server's cacheBundleFor): a saved copy WITH the browser data. A
 *  bundle that has only cookies does not count. The flag, the one-time confirm and the outcome all use it. */
const willCopyBack = (x) => Boolean(x?.bundle?.cache);

/** What the row's open / close button cannot tell: a failed or unfinished gate (wins), a job, the recycle bin, a lost
 *  profile. '' for a profile that is simply open or closed (and for an email with none: its button says "Tạo profile").
 *  asText: no button (the compact line). */
function stateNote(r, asText = false) {
  if (!r.p) {
    const x = r.x;
    if (r.kind === 'stored') {
      const d = x.daysLeft ?? 0;
      const tone = d <= S.vault.warnDays ? 'bad' : d <= 10 ? 'warn' : '';
      return `<span class="state ${tone}" title="Trong thùng rác AdsPower, khôi phục giữ nguyên fingerprint${x.deletedAt ? `. Xóa ${esc(fullTime(x.deletedAt))}` : ''}">${icon('trash')}<span class="sr-only">Thùng rác, </span>còn ${esc(d.toFixed(d < 1 ? 1 : 0))} ngày</span>${willCopyBack(x) ? '' : flag('warn', 'Mất đăng nhập', 'Không có bản sao dữ liệu: khôi phục mất đăng nhập')}`;
    }
    if (r.kind === 'expired') return flag('bad', 'Hết hạn', 'Hết hạn thùng rác');
    if (r.kind === 'lost') return flag('bad', 'Mất profile', 'Đã xóa, hết hạn thùng rác, không có bản gốc');
    return '';
  }
  const p = r.p;
  const g = p.gate;
  if (gateBlocked(p)) {
    const text = g.status === 'pending' ? 'Chưa kiểm tra xong' : 'Không đạt kiểm tra';
    const tip = g.status === 'pending' ? 'Kiểm tra sau khi tạo chưa xong: đừng dùng' : `Không đạt kiểm tra sau khi tạo: ${g.fails.join('; ')}`;
    return asText ? flag('bad', text, tip) : `<button type="button" class="flag bad as-btn" data-row-act="details" data-key="${esc(r.key)}" title="${esc(tip)}">${icon('alert')}${text}</button>`;
  }
  const busy = busyOf(p.id);
  if (busy) return `<span class="state info" title="${esc(busy.title ?? '')}"><span class="spin" aria-hidden="true"></span>${busy.status === 'queued' ? 'Đang chờ' : 'Đang chạy'}</span>`;
  return '';
}

/** "Mở lần cuối": day/month hour:minute (with the year when it is another one). */
function shortDateTime(ms, now = Date.now()) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  const year = d.getFullYear() === new Date(now).getFullYear() ? '' : `/${two(d.getFullYear() % 100)}`;
  return `${two(d.getDate())}/${two(d.getMonth() + 1)}${year} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
function openedCell(r) {
  const at = r.p?.lastOpen ? r.p.lastOpen * 1000 : null;
  // Made here and opened only by the tool itself (tool-opens.js): say so instead of the tool's time.
  if (r.p?.unopened) return '<span class="cell-s muted">Chưa mở</span>';
  if (!at) return r.p ? nilText('Chưa mở lần nào') : NIL;
  return `<time class="cell-s num" datetime="${new Date(at).toISOString()}" title="${esc(fullTime(at))}">${esc(shortDateTime(at))}</time>`;
}

/** Proxy: the protocol in front, centred beside two lines: the exit IP with its country's flag (countryFlag, views.js:
 *  the one Cài đặt › Proxy uses), then the host (or the saved proxy's short name); without an IP one line, protocol,
 *  flag and host. A proxy problem colours the host. inline: the copy shown in the sub line. */
const proxyCell = (r, inline = false) => `${proxyCore(r, inline)}${pUnsure(r.p, 'proxy') ? unsureMark : ''}`;
function proxyCore(r, inline = false) {
  const px = rowProxy(r);
  const vp = r.x?.proxy;
  const bad = proxyProblem(r);
  if (!bad && !px.country && !px.label) return inline ? '' : NIL;
  const title = [px.name && px.name !== px.label ? px.name : '', px.ip, px.address, vp?.test ? 'proxy thử' : ''].filter(Boolean).join(' · ');
  const label = esc(px.label);
  const name = bad ? `<span class="flag ${bad[0]}" title="${esc(bad[2])}">${icon('alert')}${inline || !px.label ? esc(bad[1]) : label}</span>${inline || !px.label ? '' : `<span class="sr-only">${esc(bad[1])}</span>`}`
    : px.label ? `<span class="px-name" data-user title="${esc(title || px.label)}">${label}</span>` : '';
  const flagged = countryFlag(px.country);
  const t = title ? ` title="${esc(title)}"` : '';
  const way = px.way ? `<span class="px-way">${esc(px.way)}</span>` : '';
  if (inline || !px.ip) return `<span class="cell-s px-one"${t}>${way}${flagged}${name}</span>`;
  return `<div class="px"${t}>${way}<div class="two px-two"><div class="two-a"><span class="px-ip mono">${esc(px.ip)}</span>${flagged}</div><div class="two-b">${name}</div></div></div>`;
}

/** A faint dash or a short muted word where a row has no value: never a silent empty cell. */
const NIL = '<span class="nil"><span aria-hidden="true">—</span><span class="sr-only">không có</span></span>';
/** Not there yet (not scored, not checked, not saved): the same faint dash, the reason in its tooltip and for a
 *  screen reader. Repeating the words on every row was noise (review 2026-12-03). */
const nilText = (text) => `<span class="nil" title="${esc(text)}"><span aria-hidden="true">—</span><span class="sr-only">${esc(text)}</span></span>`;
/** Two lines in a cell: the value, then a small muted line (usually "2 giờ trước"). */
const twoLines = (top, bottom, tip = '') => `<div class="two"${tip ? ` title="${esc(tip)}"` : ''}><div class="two-a">${top}</div>${bottom ? `<div class="two-b">${bottom}</div>` : ''}</div>`;

/** Đăng nhập: icon and word of the latest check, its time under it. */
function loginBrief(login, r) {
  const entries = Object.entries(login ?? {}).sort((a, b) => b[1].at - a[1].at);
  if (!entries.length) return r && r.kind === 'none' ? NIL : nilText('Chưa kiểm tra đăng nhập');
  const [site, x] = entries[0];
  const [text, tone] = ITEM_STATUS[x.status] ?? [x.status, 'neutral'];
  const tip = entries.map(([s, y]) => `${s}: ${(ITEM_STATUS[y.status] ?? [y.status])[0]}, ${fullTime(y.at)}${y.detail ? `. ${y.detail}` : ''}`).join('\n');
  const ic = tone === 'good' ? icon('tick') : tone === 'bad' || tone === 'warn' ? icon('alert') : '<span class="dot" aria-hidden="true"></span>';
  return twoLines(`<span class="sig ${tone}" aria-label="${esc(`${site}: ${text}`)}">${ic}${esc(text)}</span>`, timeTag(x.at), tip);
}

/** Đã lưu: icon and time of the saved copy, the fidelity verdict as a small button. */
function dataBrief(r) {
  // Saved data comes from the vault, read a few seconds after the list: a placeholder line meanwhile, never a blank.
  if (!S.vault) return S.vaultError ? NIL : '<span class="sk-line sk-cell" aria-hidden="true"></span><span class="sr-only">Đang đọc</span>';
  const b = r.x?.bundle;
  const f = r.x?.fidelity;
  const [text, tone] = f ? VERDICT[f.verdict] ?? [f.verdict, 'neutral'] : [];
  const check = f ? `<button type="button" class="verdict ${tone}" data-row-act="report" data-key="${esc(r.key)}" title="Đối chiếu với bản gốc: ${esc(text)}" aria-label="Đối chiếu với bản gốc: ${esc(text)}">${icon(tone === 'good' ? 'tick' : 'report')}</button>` : '';
  if (!b) {
    if (r.kind === 'lost') return `${flag('bad', 'Không bản gốc')}${check}`;
    return `${r.kind === 'none' ? NIL : nilText('Chưa lưu dữ liệu')}${check}`;
  }
  const tip = `Dữ liệu đã lưu ${fullTime(Date.parse(b.exportedAt))}: ${b.cookieCount} cookie; ${b.measured ? 'có fingerprint' : 'thiếu fingerprint'}, ${b.seeds ? 'có số nhiễu' : 'thiếu số nhiễu'}, ${b.cache ? 'có dữ liệu trình duyệt' : 'thiếu dữ liệu trình duyệt'}`;
  if (unbuildable(b)) return `<div class="saved-line">${twoLines(flag('bad', 'Chưa đo'), timeTag(Date.parse(b.exportedAt)), `${UNBUILDABLE_NOTE} ${tip}`)}${check}</div>`;
  return `<div class="saved-line">${twoLines(`<span class="sig">${icon('saved')}<span class="num">${esc(b.cookieCount)} cookie</span></span>`, timeTag(Date.parse(b.exportedAt)), tip)}${check}</div>`;
}

/** Text of a bit of markup, for a title. */
const plainOf = (html) => String(html).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** Phone: one line under the name: an abnormal state, else the most urgent thing about the row, #no, score. */
function mobileSub(r) {
  const p = r.p ?? r.x?.profile ?? null;
  const login = latestLogin(r.p ?? r.x ?? {});
  const [ltext, ltone] = login ? ITEM_STATUS[login.status] ?? [login.status, 'neutral'] : [];
  const px = proxyProblem(r);
  const mail = mailboxWarning(r.x);
  let urgent = '';
  if (r.p && gateBlocked(r.p)) urgent = ''; // the state says it
  else if (login && ATTENTION.has(login.status)) urgent = flag(ltone === 'warn' ? 'warn' : 'bad', ltext);
  else if (mail) urgent = flag('bad', mail);
  else if (px) urgent = flag(px[0], px[1]);
  else if (r.kind === 'expired' && unbuildable(r.x?.bundle)) urgent = flag('bad', 'Chưa đo');
  return [stateNote(r, true), urgent, p?.no ? `<span class="mono">#${esc(p.no)}</span>` : '', r.score ? `<span class="num">${esc(r.score.score)} điểm</span>` : '']
    .filter(Boolean).join('<span class="sep" aria-hidden="true">·</span>');
}

// ---- Ghi chú, edited in place (owner 2026-12-03, «Có thể sửa remark ở đây») ------------------------------------
// Enter, or a click anywhere outside (owner 2026-12-08), saves into AdsPower; Esc drops. The page only ever holds the masked text; the server (remark.js) puts the
// hidden values back, and refuses the check's own mark. One editor at a time; it survives a rebuild of the rows.
const REMARK_MAX = 500; // as src/ui/remark.js
let RMK = { id: null, base: '', box: null, saving: false };

/** A link is shown as its site only: a share link carries its key in the path. The editor holds the whole text. */
const noLinks = (text) => String(text ?? '').replace(/(?:https?:\/\/|www\.)([^\s/?#]+)(?:[/?#]\S*)?/gi, (m, host) => (m.replace(/^https?:\/\//i, '').replace(/\/$/, '').toLowerCase() === host.toLowerCase() ? m : `${host}…`));
const remarkButton = (p) => `${remarkCore(p)}${pUnsure(p, 'remark') ? unsureMark : ''}`;
function remarkCore(p) {
  const text = noLinks(p.remark).trim();
  if (p.remarkLocked) return `<span class="rmk locked" data-user title="${esc(`Ghi chú đang khóa\n${text}`)}">${esc(text)}</span>`;
  if (!text) return `<button type="button" class="rmk rmk-none" data-rmk="${esc(p.id)}" title="Thêm ghi chú"><span aria-hidden="true">—</span><span class="sr-only">Thêm ghi chú #${esc(p.no)}</span></button>`;
  return `<button type="button" class="rmk" data-user data-rmk="${esc(p.id)}" title="${esc(`${text}\nBấm để sửa`)}" aria-label="${esc(`Sửa ghi chú #${p.no}: ${text}`)}"><span class="rmk-text">${esc(text)}</span></button>`;
}
const remarkSlot = (p) => `<div class="rmk-slot" data-rmk-slot="${esc(p.id)}">${remarkButton(p)}</div>`;
const remarkScope = () => ($('#dlg').open ? $('#dlg') : $('#rows'));
const remarkInput = () => RMK.box?.querySelector('textarea') ?? null;
const remarkChanged = () => Boolean(RMK.id) && remarkInput().value !== RMK.base;

function sizeRemark(input) {
  input.rows = Math.min(8, Math.max(2, input.value.split('\n').length));
}

/** Put the open editor into its place again (after the rows were rebuilt). */
function mountRemark(focus) {
  if (!RMK.id) return;
  const slot = $(`[data-rmk-slot="${CSS.escape(RMK.id)}"]`, remarkScope());
  if (!slot) return; // filtered away: the text stays until the row is back
  if (RMK.box.parentElement !== slot) slot.append(RMK.box);
  slot.classList.add('editing');
  if (focus) remarkInput().focus({ preventScroll: true });
}

function closeRemark({ focus = false } = {}) {
  const { id, box } = RMK;
  if (!id) return;
  RMK = { id: null, base: '', box: null, saving: false };
  box.parentElement?.classList.remove('editing');
  box.remove();
  if (focus) $(`[data-rmk="${CSS.escape(id)}"]`, remarkScope())?.focus({ preventScroll: true });
}

function openRemark(id) {
  const p = byId(id);
  if (!p || p.remarkLocked) return;
  if (RMK.id === id) return mountRemark(true);
  // Never drop typed text silently: the editor on screen asks for Enter or Esc first.
  if (remarkChanged() && RMK.box.isConnected) return mountRemark(true);
  if (cellChanged() && CELL.box.isConnected) return mountCell(true);
  closeCell();
  closeRemark();
  const box = document.createElement('div');
  box.className = 'rmk-ed';
  box.innerHTML = `<textarea class="input textarea rmk-in" maxlength="${REMARK_MAX}" spellcheck="false" aria-label="Ghi chú #${esc(p.no)}"></textarea><div class="rmk-foot"><span class="rmk-msg" role="alert"></span></div>`;
  RMK = { id, base: p.remark ?? '', box, saving: false };
  const input = remarkInput();
  input.value = RMK.base;
  sizeRemark(input);
  input.oninput = () => {
    sizeRemark(input);
    $('.rmk-msg', box).textContent = '';
  };
  input.onkeydown = (e) => {
    if (e.isComposing) return; // a Vietnamese input method ends its word with Enter / Esc
    if (e.key === 'Escape') {
      e.preventDefault(); // also keeps a dialog around the editor open
      e.stopPropagation();
      closeRemark({ focus: true });
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      saveRemark();
    }
  };
  // Leaving the editor (a click anywhere outside) saves it, as Enter does (owner 2026-12-08); untouched, it just closes.
  // Another app taking the focus leaves activeElement here: nothing happens.
  input.onblur = () => setTimeout(() => {
    if (RMK.box === box && box.isConnected && !box.contains(document.activeElement) && !RMK.saving) saveRemark({ focus: false });
  }, 0);
  mountRemark(true);
  input.setSelectionRange(input.value.length, input.value.length);
}

/** Enter closes the editor and the cell shows the new text at once; the write goes on in the background (commitEdit). */
function saveRemark({ focus = true } = {}) {
  const { id, base } = RMK;
  if (!id) return;
  const value = remarkInput().value;
  if (value === base) return closeRemark({ focus });
  closeRemark();
  commitEdit({
    field: 'remark', id, value, prev: base, failed: 'Chưa lưu ghi chú',
    show: (p, v) => { p.remark = v; },
    request: (b) => api('/api/profiles/remark', { profileId: id, remark: value, base: b }, { timeout: 60_000 }),
    finish: (p, r) => { p.remark = r.remark; },
    slots: (p) => $$(`[data-rmk-slot="${CSS.escape(id)}"]`).filter((s) => !s.querySelector('.rmk-ed')).forEach((s) => (s.innerHTML = remarkButton(p))),
  });
  if (focus) $(`[data-rmk="${CSS.escape(id)}"]`, remarkScope())?.focus({ preventScroll: true });
}

// Closing a dialog drops what was typed in it.
$('#dlg').addEventListener('close', () => {
  if (RMK.box && $('#dlg').contains(RMK.box)) closeRemark();
  if (CELL.box && $('#dlg').contains(CELL.box)) closeCell();
});

// ---- an edit is saved behind the scenes (owner 2026-12-05, «ấn enter là lưu luôn đừng thể hiện thời gian load hay chờ») ----
// Enter shows the new value in the cell at once; the write follows one at a time per cell (the last typed wins, none is lost),
// through the server's queue. Only a failure speaks: the cell goes back to what was saved and one short toast says so.
const EDITS = EditLedger.create({ toast: (m) => toast(m, 'bad') }); // sheet.js: one queue per cell, the last write speaks
/** Profile cells: the typed value now, the write behind (the shared ledger above). show(p, v) / finish(p, answer) get the profile as it is NOW. */
function commitEdit({ field, id, value, prev, failed, show, request, finish, slots, restoreTo }) {
  const k = `${field}:${id}`;
  const now = (fn) => { const p = byId(id); if (p) fn(p); };
  return EDITS.commit({
    entity: 'profile', field, id, value, prev, failed, request,
    show: (v) => now((p) => show(p, v)),
    finish: (r) => now((p) => finish(p, r)),
    baseOf: (r) => r?.[field === 'group' ? 'groupId' : field],
    restoreTo: restoreTo ? () => now(restoreTo) : undefined,
    paint: () => {
      const p = byId(id);
      renderRows();
      if (!p) return;
      slots?.(p);
      if (field !== 'remark') $$(`#dlg [data-ed-slot="${CSS.escape(k)}"]`).forEach((s) => (s.outerHTML = (field === 'name' ? nameSlot : groupSlot)(p)));
    },
  });
}
/** A snapshot from the server replaces the profiles: what is still being written stays on the screen. */
function reapplyEdits() {
  for (const [id, at] of S.hiddenOpen) if (!isOpen(id) && Date.now() - at > 60_000) S.hiddenOpen.delete(id); // closed since: forgotten
  EDITS.read('profile');
  EDITS.reapply('profile');
}

// ---- Tên and Nhóm, edited in place (owner 2026-12-04, «cho phép đổi tên, sửa lại nhóm») -------------------------
// Same manners as Ghi chú: the editor floats over its cell (no column moves), Enter saves into AdsPower, Esc drops,
// and the server (profile-edit.js) checks again. Nhóm also moves every ticked profile from the bar at the bottom.
const NAME_MAX = 100; // as src/ui/profile-edit.js
const GROUP_MAX = 50; // as src/ui/group-name.js
const noCell = () => ({ key: '', kind: '', id: '', base: '', box: null, saving: false, at: -1 });
let CELL = noCell();

/** A linked profile is named after its email, which is what the row shows: its name is not edited here. */
const canRename = (r) => Boolean(r.p) && !r.email;
// A write whose result nobody knows (profile-access.js): a waiting mark stands where the value was, until a read.
const UNSURE = 'Chưa rõ: Làm mới';
// A small STILL dot beside the value (never a spinner: owner 2026-12-05, «đừng thể hiện thời gian load hay chờ»); it goes at the next read.
const unsureMark = `<span class="unsure" role="img" aria-label="${UNSURE}" title="${UNSURE}"></span>`;
const pUnsure = (p, field) => Boolean(p) && EDITS.isUnsure('profile', field, p.id);
/** No answer (the server down or too slow) or the server saying it cannot tell. */
const unknownResult = (err) => !err.status || err.status === 504;
function markUnsure(id, field) {
  EDITS.markUnsure('profile', field, id);
}
function nameSlot(p, tip = `${p.name}\nBấm để sửa tên`, key = '') {
  const data = `data-cell="name:${esc(p.id)}" data-key="${esc(key)}"`;
  const button = p.name ? `<button type="button" class="name" data-user ${data} title="${esc(tip)}" aria-label="Sửa tên #${esc(p.no)}: ${esc(p.name)}">${esc(p.name)}</button>`
    : `<button type="button" class="name-blank" ${data} title="Đặt tên" aria-label="Đặt tên #${esc(p.no)}"></button>`;
  return `<div class="ed-slot nm-slot${p.name ? '' : ' nm-none'}" data-ed-slot="name:${esc(p.id)}">${button}${pUnsure(p, 'name') ? unsureMark : ''}</div>`;
}
function groupSlot(p) {
  const g = p.groupName;
  const button = g ? `<button type="button" class="rmk gcell" data-user data-cell="group:${esc(p.id)}" title="${esc(`${g}\nBấm để đổi nhóm`)}" aria-label="${esc(`Đổi nhóm #${p.no}: ${g}`)}"><span class="cut">${esc(g)}</span></button>`
    : `<button type="button" class="rmk rmk-none" data-cell="group:${esc(p.id)}" title="Chọn nhóm"><span aria-hidden="true">—</span><span class="sr-only">Chọn nhóm #${esc(p.no)}</span></button>`;
  return `<div class="ed-slot" data-ed-slot="group:${esc(p.id)}">${button}${pUnsure(p, 'group') ? unsureMark : ''}</div>`;
}

const cellInput = () => CELL.box?.querySelector('input') ?? null;
const cellChanged = () => Boolean(CELL.key) && (CELL.kind === 'name' ? cellInput().value !== CELL.base : cellInput().value.trim() !== '');

/** Put the open editor into its place again (after the rows or the bar were rebuilt). */
function mountCell(focus) {
  if (!CELL.key) return;
  const slot = $(`[data-ed-slot="${CSS.escape(CELL.key)}"]`, CELL.kind === 'bulk' ? $('#bulk') : remarkScope());
  if (!slot) return; // filtered away: the text stays until the row is back
  if (CELL.box.parentElement !== slot) slot.append(CELL.box);
  slot.classList.add('editing');
  if (focus) cellInput().focus({ preventScroll: true });
}

function closeCell({ focus = false } = {}) {
  const { key, box } = CELL;
  if (!key) return;
  CELL = noCell();
  box.parentElement?.classList.remove('editing');
  box.remove();
  if (focus) $(`[data-cell="${CSS.escape(key)}"], [data-ed-slot="${CSS.escape(key)}"] button`)?.focus({ preventScroll: true });
}

/** @param {string} key "name:<id>", "group:<id>" or "bulk:" (every ticked profile) */
function openCell(key) {
  const [kind, id] = key.split(':');
  const p = id ? byId(id) : null;
  if (id && !p) return;
  if (CELL.key === key) return kind === 'bulk' ? closeCell() : mountCell(true);
  // Never drop typed text silently: the editor on screen asks for Enter or Esc first.
  if (remarkChanged() && RMK.box.isConnected) return mountRemark(true);
  if (cellChanged() && CELL.box.isConnected) return mountCell(true);
  closeRemark();
  closeCell();
  const box = document.createElement('div');
  box.className = `rmk-ed cell-ed ${kind === 'name' ? 'nm-ed' : 'gp-ed'}`;
  const field = kind === 'name'
    ? `<input class="input" maxlength="${NAME_MAX}" spellcheck="false" autocomplete="off" aria-label="Tên #${esc(p.no)}">`
    : `<input class="input" maxlength="${GROUP_MAX}" spellcheck="false" autocomplete="off" placeholder="Chọn hoặc gõ tên mới" aria-label="Nhóm"><div class="gp-list" role="listbox" aria-label="Nhóm"></div>`;
  box.innerHTML = `${field}<div class="rmk-foot"><span class="rmk-msg" role="alert"></span></div>`;
  CELL = { key, kind, id: id ?? '', base: kind === 'name' ? p.name : p?.groupId ?? '', box, saving: false, at: -1 };
  const input = cellInput();
  if (kind === 'name') input.value = CELL.base;
  input.oninput = () => {
    $('.rmk-msg', box).textContent = '';
    if (kind !== 'name') drawGroups();
  };
  input.onkeydown = (e) => {
    if (e.isComposing) return; // a Vietnamese input method ends its word with Enter / Esc
    if (e.key === 'Escape') {
      e.preventDefault(); // also keeps a dialog around the editor open
      e.stopPropagation();
      closeCell({ focus: true });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (kind === 'name') saveName();
      else if (CELL.at < 0) closeCell({ focus: true });
      else pickGroup(groupOptionsNow()[CELL.at]);
    } else if (kind !== 'name' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const n = groupOptionsNow().length;
      CELL.at = CELL.at < 0 ? (e.key === 'ArrowDown' ? 0 : n - 1) : (CELL.at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
      drawGroups(true);
    }
  };
  // Leaving an untouched editor closes it. A changed name is saved, as Enter does (owner 2026-12-08); a typed group
  // still waits for Enter or Esc (it may name a new group).
  box.addEventListener('focusout', () => setTimeout(() => {
    if (CELL.box !== box || !box.isConnected || box.contains(document.activeElement) || CELL.saving) return;
    if (!cellChanged()) closeCell();
    else if (kind === 'name') saveName({ focus: false });
  }, 0));
  const list = $('.gp-list', box);
  if (list) {
    list.onmousedown = (e) => e.preventDefault(); // the focus stays in the field
    list.onclick = (e) => {
      const hit = e.target.closest('[data-gp]');
      e.stopPropagation();
      if (hit) pickGroup(groupOptionsNow()[Number(hit.dataset.gp)]);
    };
  }
  mountCell(true);
  if (kind === 'name') input.select();
  else drawGroups();
  box.scrollIntoView({ block: 'nearest' });
}

/** The options of the create dialog's Nhóm list (views.js), for the text typed here. */
const groupOptionsNow = () => groupMatches(cellInput().value, S.snap?.groups);

function drawGroups(moved = false) {
  const text = cellInput().value.trim().toLowerCase();
  const options = groupOptionsNow();
  // Enter takes the group typed in full, else the new one; with nothing typed it takes nothing.
  if (!moved) CELL.at = !text ? -1 : Math.max(options.findIndex((g) => g.name.toLowerCase() === text), options.findIndex((g) => g.isNew));
  const list = $('.gp-list', CELL.box);
  list.innerHTML = options.map((g, i) => `<button type="button" class="gp-item${i === CELL.at ? ' at' : ''}${groupOptionClass(g)}" role="option" aria-selected="${i === CELL.at}" ${g.id && g.id === CELL.base ? 'aria-current="true"' : ''} data-gp="${i}" title="${esc(g.name)}">${groupOptionHtml(g)}</button>`).join('');
  $('.at', list)?.scrollIntoView({ block: 'nearest' });
}

const groupBody = (g) => (g.isNew ? { groupName: g.name } : { groupId: g.id });
function applyGroup(p, { groupId, groupName }) {
  if (!p) return;
  p.groupId = groupId;
  p.groupName = groupName;
  if (groupId !== '0' && S.snap && !S.snap.groups.some((g) => g.id === groupId)) S.snap.groups.push({ id: groupId, name: groupName });
}

function saveName({ focus = true } = {}) {
  const name = cellInput().value;
  const { id, base } = CELL;
  if (name === base) return closeCell({ focus });
  closeCell();
  commitEdit({
    field: 'name', id, value: name, prev: base, failed: 'Chưa lưu tên',
    show: (p, v) => { p.name = v; },
    request: (b) => api('/api/profiles/name', { profileId: id, name, base: b }, { timeout: 60_000 }),
    // A name that is an email links it (owner 2026-12-08): what became of the link is said.
    finish: (p, r) => { p.name = r.name; if (r.email) toast(r.email.text, r.email.ok ? '' : 'bad'); },
  });
  if (focus) $(`[data-cell="name:${CSS.escape(id)}"]`, remarkScope())?.focus({ preventScroll: true });
}

function pickGroup(g) {
  if (!g) return;
  if (CELL.kind === 'bulk') return moveSelected(g);
  const { id, base } = CELL;
  if (g.id === base) return closeCell({ focus: true });
  const before = { groupId: byId(id)?.groupId, groupName: byId(id)?.groupName };
  closeCell();
  commitEdit({
    field: 'group', id, value: g.name, prev: base, failed: 'Chưa lưu nhóm',
    restoreTo: (p) => Object.assign(p, before),
    show: (p, v) => { p.groupName = v; if (g.id) p.groupId = g.id; },
    request: (b) => api('/api/profiles/group', { profileId: id, ...groupBody(g), base: b }, { timeout: 60_000 }),
    finish: (p, r) => applyGroup(p, r),
  });
  $(`[data-cell="group:${CSS.escape(id)}"]`, remarkScope())?.focus({ preventScroll: true });
}

/** Every ticked profile into one group, one at a time through the same route; what fails stays ticked. */
async function moveSelected(g) {
  const { box } = CELL;
  const list = selectedRows().filter((r) => r.p && !(g.id && r.p.groupId === g.id));
  if (!list.length) return closeCell();
  CELL.saving = true;
  cellInput().readOnly = true;
  let done = 0;
  const failed = [];
  for (const r of list) S.moveErr.delete(r.key);
  for (const [i, r] of list.entries()) {
    $('.rmk-msg', box).textContent = `Đang chuyển ${i + 1}/${list.length}`;
    try {
      const answer = await api('/api/profiles/group', { profileId: r.p.id, ...groupBody(g), base: r.p.groupId }, { timeout: 60_000 });
      applyGroup(byId(r.p.id), answer);
      done++;
    } catch (err) {
      failed.push(r);
      if (unknownResult(err)) markUnsure(r.p.id, 'group');
      S.moveErr.set(r.key, unknownResult(err) ? UNSURE : err.message);
    }
  }
  if (CELL.box === box) closeCell();
  if (!failed.length) S.selected.clear();
  else for (const r of list) if (!failed.includes(r)) S.selected.delete(r.key);
  toast(failed.length ? `${failed.length} profile chưa chuyển` : `Đã chuyển ${done} profile`, failed.length ? 'bad' : '');
  renderRows();
}

/** Everything the row leaves out. */
function detailsDialog(r) {
  const p = r.p;
  const prof = p ?? r.x?.profile ?? null;
  const px = p?.proxy;
  const items = [
    ['Tên profile', p && !r.email ? nameSlot(p) : prof?.name ? esc(prof.name) : ''],
    ['Hệ điều hành', prof?.os ? `<span class="os-line">${osIcon(prof.os)}${esc(prof.os)}</span>` : ''],
    ['Mã', prof?.id ? `<code>${esc(prof.id)}</code>${prof.no ? ` · #${esc(prof.no)}` : ''}` : ''],
    ['Nhóm', p ? groupSlot(p) : esc(prof?.groupName ?? '')],
    ['Ghi chú', p ? remarkSlot(p) : ''],
    ['Trạng thái', p ? `${isOpen(p.id) ? 'Đang mở' : 'Đã đóng'}${p.lastOpen ? ` · mở lần cuối ${timeTag(p.lastOpen * 1000)}` : p.unopened ? ' · chưa mở' : ''}${gateLine(p)}` : statusCell(r.x, S.vault)],
    ['Việc đang chạy', p ? esc(busyOf(p.id)?.title ?? '') : ''],
    ['Đăng nhập', Object.keys((p ?? r.x)?.login ?? {}).length ? loginCell((p ?? r.x).login) : 'Chưa kiểm tra'],
    ['Proxy', `${p && rowProxy(r).id ? `<div>${esc([rowProxy(r).name, rowProxy(r).country].filter(Boolean).join(' · '))}</div>` : ''}${px?.host ? `<div>${esc(protoName(px.type))} ${esc(px.host)}${px.port ? `:${esc(px.port)}` : ''}${p.ip ? ` · IP ${esc(p.ip)}` : ''}</div>` : ''}${!px && r.x?.proxy?.host ? `<div>${esc(protoName(r.x.proxy.type))} ${esc(r.x.proxy.host)}</div>` : ''}${r.x?.proxy ? vaultProxyCell(r.x, S.vault) : ''}`],
    ['Hộp thư', r.x && 'mailbox' in r.x ? mailboxLine(r.x) : ''],
    ['Dữ liệu', r.x ? `${baselineCell(r.x)}${unbuildable(r.x.bundle) ? `<div class="err-text">${UNBUILDABLE_NOTE}</div>` : ''}${r.x.fidelity ? fidelityCell(r.x, r.key) : ''}` : ''],
    ['Điểm', r.score ? scoreCell(r) : 'Chưa chấm điểm'],
  ].filter(([, v]) => v);
  openDialog({
    title: r.email || prof?.name || `#${prof?.no ?? ''}`,
    confirm: 'Đóng',
    viewOnly: true,
    body: `<dl class="facts">${items.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`,
  });
  fillBars($('#dlg'));
}

function loginCell(login) {
  const entries = Object.entries(login ?? {}).sort((a, b) => b[1].at - a[1].at);
  if (!entries.length) return '<span class="muted small">Chưa kiểm tra</span>';
  return `<div class="login-list">${entries
    .map(([site, r]) => `<div class="login-row">${pill(r.status)}<span class="small muted">${esc(site)} · ${timeTag(r.at)}</span></div>${r.detail || r.href ? `<div class="cell-sub">${esc([r.detail, r.href].filter(Boolean).join(' · '))}</div>` : ''}`)
    .join('')}</div>`;
}

/** Verify gate of a profile made here: shown in full only when it did not pass. */
function gateLine(x) {
  const g = x?.gate;
  if (!g) return '';
  if (g.status === 'pass') return `<div class="cell-sub">Kiểm tra sau khi tạo: đạt ${esc(g.passed)}/${esc(g.total)} · ${timeTag(g.at)}</div>`;
  if (g.status === 'pending') return '<div class="cell-sub err-text">Kiểm tra sau khi tạo chưa xong: đừng dùng profile này</div>';
  return `<div class="pills"><span class="pill bad"><span class="dot"></span>Không đạt kiểm tra${g.total ? ` ${esc(g.passed)}/${esc(g.total)}` : ''}</span></div>
    <details class="why"><summary class="err-text">${g.fails.length} lý do</summary>${g.fails.map((f) => `<div class="cell-sub err-text">${esc(f)}</div>`).join('')}</details>`;
}









/** Bring a profile's window to the front. Nothing waits: the server answers fast, and only a failure speaks. */
function showWindow(id) {
  // One press at a time: the next one is ignored for a moment (nothing turns: the window coming up is the answer).
  const now = Date.now();
  if ((S.showLockedUntil.get(id) ?? 0) > now) return;
  S.showLockedUntil.set(id, now + SHOW_LOCK_MS);
  api('/api/profiles/show-window', { profileId: id }, { timeout: 10_000 }).catch((err) => {
    if (err.status === 409 && err.message === 'Đang mở ẩn') { S.hiddenOpen.set(id, Date.now()); renderRows(); } // learnt: the button goes away
    toast(err.status ? err.message : 'Chưa hiện được', 'bad');
  });
}
const SHOW_LOCK_MS = 1500;

// ---- actions of a row ------------------------------------------------------------------

/** Every action a row offers: `main` ones are buttons on the row, the rest live under ⋯. */
function rowActions(r) {
  const v = S.vault;
  const out = [];
  const add = (act, label, extra = {}) => out.push({ act, label, ...extra });
  const free = v ? freeSlots(v.limit, v.used) : Infinity;
  const noSlot = free <= 0 ? `Hết chỗ (${v.used}/${v.limit}): xóa bớt một tài khoản trước` : '';
  if (r.p) {
    const p = r.p;
    const busy = busyOf(p.id) ? 'Profile đang bận với một việc' : '';
    const open = isOpen(p.id);
    const gated = gateBlocked(p) ? 'Không đạt kiểm tra: không dùng' : '';
    const logged = ['ok', 'logged-in'].includes(latestLogin(p)?.status);
    // One button on the row (open / close; "Đăng nhập lại" when the last check lost the login); the rest is under ⋯.
    const lost = Boolean(r.email) && ['logged-out', 'login-failed'].includes(latestLogin(p)?.status) && !open && !busy && !gated;
    // The button says whether the profile is open (owner 2026-12-03): its colour, word and name; there is no state column.
    const state = [open ? 'Đang mở' : 'Đang đóng', p.lastOpen ? `mở lần cuối ${fullTime(p.lastOpen * 1000)}` : '', p.gate?.status === 'pass' ? `kiểm tra đạt ${p.gate.passed}/${p.gate.total}` : ''].filter(Boolean).join(' · ');
    const who = r.email || p.name || `#${p.no}`;
    if (open) add('close', 'Đóng', { main: true, off: busy, tone: 'is-open', tip: state, say: `Đóng ${who}, đang mở` });
    else if (lost) add('login', 'Đăng nhập lại…', { main: true, att: true });
    if (!open) add('open', 'Mở', { main: !lost, off: busy || gated, ...(lost ? {} : { tone: 'go-open', tip: state, say: `Mở ${who}, đang đóng` }) });
    // The step the row needs next comes first in the menu.
    const loginFirst = r.email && !logged && !lost;
    if (loginFirst) add('login', 'Đăng nhập lại…', { off: busy || gated });
    add('verify', 'Kiểm tra đăng nhập…', { off: busy || gated });
    if (!loginFirst && !lost) add('login', 'Đăng nhập lại…', { off: busy || gated });
    add('delete', 'Xóa…', { danger: true, off: busy || (open ? 'Đóng profile trước khi xóa' : ''), menu: 'Xóa profile…' });
    if (!open) add('open-hidden', 'Mở chạy ngầm', { off: busy || gated, tip: 'Mở mà không hiện cửa sổ' });
    add('export', 'Xuất dữ liệu…', { off: busy || gated });
    // Owner 2026-12-03: the proxy given at create is changed here, to an unused one (src/ui/proxy-book-ui.js).
    add('change-proxy', 'Đổi proxy…', { off: !PXB.on ? PXB_OFF : busy || (open ? 'Đóng profile trước' : '') });
    if (r.x?.bundle || r.x?.fidelity) add('check', 'So với bản gốc', { off: busy || gated || (open ? 'Đóng profile trước' : '') });
    if (r.x?.fidelity) add('report', 'Đối chiếu với bản gốc');
    if (p.score) add('score', 'Xem điểm');
    if (!r.email) add('link-email', 'Gắn email…', { off: busy });
    else {
      // The dialog says what will be deleted from the vault entry: without one that agrees with this row, wait.
      const behind = r.x ? '' : 'Đang đọc lại kho tài khoản: thử lại sau vài giây';
      if (r.x?.nameMismatch) add('rename', 'Đổi tên thành email', { off: busy });
      add('unlink', 'Bỏ gắn email', { off: busy || behind });
      add('remove', 'Xóa email…', { danger: true, off: busy || behind || (open ? 'Đóng profile trước' : '') });
    }
    return out;
  }
  switch (r.kind) {
    case 'none':
      add('create', 'Tạo profile', { main: true, off: noSlot });
      add('link', 'Gắn profile…');
      add('remove', 'Xóa email…', { danger: true });
      break;
    case 'stored':
      add('restore', 'Khôi phục', { main: true, off: noSlot, att: (r.x.daysLeft ?? 99) <= (v?.warnDays ?? 5) });
      if (canRenew(r.x)) add('renew', 'Gia hạn thùng rác…', { off: noSlot });
      break;
    case 'expired':
      add('recreate', 'Khôi phục…', { main: true, off: noSlot, att: true });
      break;
    default:
      if (r.email) add('unlink', 'Bỏ gắn email', { main: true });
  }
  if (r.score) add('score', 'Xem điểm');
  if (r.x?.fidelity) add('report', 'Đối chiếu với bản gốc');
  if (r.email && r.kind !== 'none') add('remove', 'Xóa email…', { danger: true });
  return out;
}

function rowButtons(r) {
  // While rows are ticked the bar restores them: the row's own "Khôi phục" steps aside (the ⋯ menu keeps it).
  const list = rowActions(r).filter((a) => !(a.act === 'restore' && r.kind === 'stored' && !r.p && S.selected.size));
  const main = list.filter((a) => a.main);
  const rest = list.filter((a) => !a.main);
  // A row carries one button and the ⋯ menu. "Mở" is filled blue, "Đóng" (an open profile) filled red (owner 2026-12-03).
  // Fixed widths: 72 px for a short word (Mở, Đóng), one wider size for the rest, so the column lines up.
  // A small button left of "Đóng" brings the window of an open profile to the front; the slot is there on every row, so nothing shifts.
  const front = r.p && main.some((a) => a.act === 'close') && S.config?.showWindow && !S.hiddenOpen.has(r.p.id) ? `<button class="icon-btn front-btn" type="button" data-row-act="show" data-key="${esc(r.key)}" aria-label="Hiện cửa sổ ${esc(rowSpoken(r))}" title="Hiện cửa sổ">${icon('front')}</button>` : '<span class="front-gap"></span>';
  return `${front}${main
    .map((a) => `<button class="btn btn-sm prim${a.label.length > 5 ? ' wide' : ''}${a.tone ? ` ${a.tone}` : ''}${a.att && !a.off ? ' att' : ''}${a.danger ? ' btn-quiet-danger' : ''}" type="button" data-row-act="${a.act}" data-key="${esc(r.key)}"${a.say ? ` aria-label="${esc(a.say)}"` : ''} ${a.off ? `disabled title="${esc(a.off)}"` : a.tip ? `title="${esc(a.tip)}"` : ''}>${esc(a.label)}</button>`)
    .join('') || '<span class="prim-gap"></span>'}${rest.length ? `<button class="icon-btn more-btn" type="button" data-menu="${esc(r.key)}" aria-haspopup="menu" aria-label="Thêm thao tác cho ${esc(rowSpoken(r))}" title="Thêm thao tác">${icon('more', 'dots')}</button>` : '<span class="icon-gap"></span>'}`;
}

// ---- render ----------------------------------------------------------------------------

let groupsKey = '';
function renderGroups() {
  const sel = $('#group');
  const groups = S.snap?.groups ?? [];
  const counts = {};
  for (const p of S.snap?.profiles ?? []) counts[p.groupId] = (counts[p.groupId] ?? 0) + 1;
  const key = JSON.stringify([groups, counts]);
  if (key === groupsKey) return; // rebuilding would close the dropdown while the user is in it
  groupsKey = key;
  const ungrouped = counts['0'] ? `<option value="0">Chưa nhóm (${counts['0']})</option>` : '';
  sel.innerHTML = `<option value="">Mọi nhóm</option>${ungrouped}${groups.map((g) => `<option value="${esc(g.id)}">${esc(g.name)} (${counts[g.id] ?? 0})</option>`).join('')}`;
  sel.value = S.group;
}

let filtersKey = '';
function renderFilters(rows) {
  const counts = FILTERS.map(([, , test]) => rows.filter((r) => shownRow(r) && test(r)).length);
  const key = JSON.stringify([counts, S.filter, !S.vault && !S.vaultError]);
  if (key === filtersKey) return;
  filtersKey = key;
  const focused = document.activeElement?.dataset?.filter;
  // A filter with nothing in it stays out of the way, unless it is the one in use.
  const box = $('#filters');
  if (!S.vault && !S.vaultError && !rows.length) { box.innerHTML = ''; return; } // nothing is read yet: no "Tất cả 0"
  box.innerHTML = FILTERS.map(([id, text], i) => (counts[i] || id === 'all' || S.filter === id
    ? `<button type="button" class="seg-btn" data-filter="${id}" aria-pressed="${S.filter === id}">${esc(text)}<span class="n${id === 'attention' && counts[i] ? ' alert' : ''}">${counts[i]}</span></button>`
    : '')).join('');
  if (focused) $(`#filters [data-filter="${focused}"]`)?.focus();
  // On a narrow screen the chips scroll sideways: keep the one in use in view.
  const on = $('[aria-pressed="true"]', box);
  if (on && box.scrollWidth > box.clientWidth) {
    const left = on.offsetLeft; // .chips is position: relative
    if (left < box.scrollLeft || left + on.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = Math.max(0, left - 16);
  }
}

function renderRows() {
  if (!S.snap) return;
  const every = allRows();
  const rows = filteredRows();
  renderGroups();
  renderFilters(every);
  for (const k of [...S.selected]) if (!every.some((r) => r.key === k && selectable(r) && shownRow(r))) S.selected.delete(k);
  renderBulk(every);
  renderSortHeads();
  const shape = tableShape(rows);
  const key = JSON.stringify([rows, [...S.moveErr], EDITS.marks(), S.snap.openIds, S.snap.busy, [...S.hiddenOpen.keys()], S.config?.showWindow, [...S.selected], S.snap.api?.up, Boolean(S.vault), S.vault?.limit, S.vault?.used, S.config.needsMeasured, S.sort, shape]);
  if (key === S.lastTableKey) return;
  S.lastTableKey = key;
  applyShape(shape);

  const tbody = $('#rows');
  // WebKit (the Mac app) drops the page to its top while the rows are rebuilt (a tick, an open / close): same view, same place
  const page = document.scrollingElement;
  const pageY = page?.scrollTop ?? 0;
  // Rebuilding the rows must not throw the keyboard user back to the top of the page.
  const held = tbody.contains(document.activeElement) ? { ...document.activeElement.dataset } : null;
  const typing = Boolean(RMK.box?.contains(document.activeElement));
  const cellTyping = CELL.kind !== 'bulk' && Boolean(CELL.box?.contains(document.activeElement));
  const empty = (html, ic = 'empty') => `<tr><td colspan="11" class="empty">${html.includes('class="skeleton') ? html : `<span class="empty-mark">${icon(ic)}</span>${html}`}</td></tr>`;
  // Loading: rows the shape of the real ones, grey, so the table does not jump when the list arrives
  const skRows = (label) => `<tr class="sk-tr"><td colspan="11"><span class="sr-only" role="status">${label}</span></td></tr>${'<tr class="sk-tr" aria-hidden="true"><td class="col-check"><span class="sk-bar sk-sq"></span></td><td><span class="sk-bar sk-s"></span></td><td><span class="sk-bar sk-m"></span></td><td><span class="sk-bar sk-l"></span></td><td><span class="sk-bar sk-l"></span></td><td><span class="sk-bar sk-m"></span></td><td><span class="sk-bar sk-m"></span></td><td><span class="sk-bar sk-s"></span></td><td><span class="sk-bar sk-m"></span></td><td><span class="sk-bar sk-m"></span></td><td><span class="sk-bar sk-btn"></span></td></tr>'.repeat(8)}`;
  if (!rows.length) {
    if (!S.vault && !S.vaultError) tbody.innerHTML = skRows('Đang đọc kho tài khoản');
    else if (every.some(shownRow)) {
      // What only "Đã xóa" holds is one click away, never mixed into the list.
      const gone = S.filter === 'stored' ? 0 : filteredRows('stored').length;
      const narrowed = Boolean(S.q.trim() || S.group || S.filter !== 'all');
      tbody.innerHTML = empty(`<strong>${narrowed ? 'Không có dòng nào khớp' : 'Chưa có profile nào'}</strong>${narrowed ? '<button class="btn btn-sm" type="button" data-clear-filter>Xóa bộ lọc</button>' : ''}${gone ? `<button class="btn btn-sm" type="button" data-filter="stored">Xem Đã xóa (${gone})</button>` : ''}`, narrowed ? 'search' : 'empty');
    }
    else if (S.snap.api?.up === false) tbody.innerHTML = empty('<strong>AdsPower không trả lời</strong>Mở AdsPower rồi thử lại.<br><button class="btn btn-sm" type="button" data-vault="reload">Đọc lại</button>');
    else if (!S.snap.profilesAt) tbody.innerHTML = skRows('Đang đọc danh sách profile');
    else tbody.innerHTML = empty('<strong>Chưa có profile nào</strong>Bấm Tạo profile để bắt đầu.');
  } else {
    const groups = SECTIONS.map(([id, title]) => [title, rows.filter((r) => sectionOf(r) === id)]).filter(([, list]) => list.length);
    // Removed rows: the latest delete on top (owner 2026-12-08, «đưa các email mới xoá lên đầu»); no time known: by days left
    const order = (a, b) => (b.x?.deletedAt ?? 0) - (a.x?.deletedAt ?? 0) || (b.x?.daysLeft ?? -1) - (a.x?.daysLeft ?? -1) || a.email.localeCompare(b.email);
    tbody.innerHTML = groups
      .map(([title, list]) => `<tr class="section-row"><th colspan="11" scope="colgroup"><span>${esc(title)}</span><span class="count">${list.length}</span></th></tr>${sortList(list[0].kind === 'active' ? list : [...list].sort(order)).map(rowHtml).join('')}`)
      .join('');
    fillBars(tbody);
  }
  fitColumns();
  const view = JSON.stringify([S.filter, S.q, S.group, S.sort, S.showTest]);
  const sameView = view === S.lastRowView;
  if (sameView && page && page.scrollTop !== pageY) page.scrollTop = pageY;
  S.lastRowView = view;
  mountRemark(typing);
  if (CELL.kind !== 'bulk') mountCell(cellTyping);
  if (held?.select) tbody.querySelector(`[data-select="${CSS.escape(held.select)}"]`)?.focus({ preventScroll: true });
  else if (held?.menu) tbody.querySelector(`[data-menu="${CSS.escape(held.menu)}"]`)?.focus({ preventScroll: true });
  else if (held?.rowAct) tbody.querySelector(`[data-row-act="${CSS.escape(held.rowAct)}"][data-key="${CSS.escape(held.key)}"]`)?.focus({ preventScroll: true });
  markSelected(rows);
}
/** One row ticked or unticked: the marks and the bar change in place, the rows are not rebuilt (WKWebView: 10-20 ms, a frame
 *  over 34 ms). The next renderRows rebuilds them as before (S.selected is in its key). Only a removed row's buttons follow
 *  "any row ticked" (rowButtons): when that flips with such a row on screen, the full render. */
function tickRow(anyBefore) {
  const rows = filteredRows();
  if (anyBefore !== S.selected.size > 0 && rows.some((r) => r.kind === 'stored' && !r.p)) return renderRows();
  renderBulk(allRows());
  markSelected(rows);
}
/** The ticks of the rows on screen and of "check all", from S.selected. */
function markSelected(rows) {
  for (const tr of $$('#rows tr[data-row]')) {
    const on = S.selected.has(tr.dataset.row);
    tr.classList.toggle('is-selected', on);
    const box = tr.querySelector('input[data-select]');
    if (box) box.checked = on;
  }
  const pickable = rows.filter(selectable);
  const all = $('#check-all');
  all.checked = pickable.length > 0 && pickable.every((r) => S.selected.has(r.key));
  all.indeterminate = !all.checked && pickable.some((r) => S.selected.has(r.key));
}

// ---- which columns show, and how wide (owner 2026-12-03: no column of dashes, no hole before "Mở") -------------
// A data column that is empty for every visible row (after filter and search) is hidden; "—" only marks the rows
// that lack a value in a column others fill. Ticking a row changes neither, so nothing moves.
/** Did the last vault read show any saved data? Remembered in the browser (one flag, nothing else). */
const SAVED_SEEN_KEY = 'ui.savedSeen';
const savedSeen = () => {
  try {
    return localStorage.getItem(SAVED_SEEN_KEY) !== '0';
  } catch {
    return true;
  }
};
// The columns of the list stay put (nothing jumps with a filter, a tick or an edit). Only these two come with data.
const OPTIONAL_COLS = {
  lg: (r) => Object.keys((r.p ? r.p.login : r.x?.login) ?? {}).length > 0,
  // While the vault is read (the recycle bin alone took 6 s on 2026-12-03) the column keeps a placeholder only if the
  // last read had saved data; when it had none, the column stays hidden instead of a grey line on every row.
  sv: (r) => (!S.vault && !S.vaultError ? savedSeen() : Boolean(r.x?.bundle || r.x?.fidelity || r.kind === 'lost')),
};
/** { hide: [column ids] } for the rows shown. */
function tableShape(rows) {
  if (!rows.length) return { hide: [] };
  return { hide: Object.entries(OPTIONAL_COLS).filter(([, has]) => !rows.some(has)).map(([id]) => id) };
}
function applyShape(shape) {
  const t = $('.grid.accounts');
  for (const id of Object.keys(OPTIONAL_COLS)) t.classList.toggle(`no-${id}`, shape.hide.includes(id));
  t.classList.toggle('is-removed-view', S.filter === 'stored'); // v23: removed rows have no proxy, open time, note or score: those columns give their room to Tên
}

/**
 * Widths of the profile list (desktop layout): Số, Proxy, Mở lần cuối, Điểm, the tick and the actions keep the width style.css gives them;
 * the rest of the table (always the width of the page frame) is shared by the other columns in proportion to theirs.
 * Depends only on which columns show and the window, never on what the cells hold: a tick, an open / close or an
 * edited remark moves no column.
 */
const GROWS = ['c-gr', 'c-who', 'c-nt', 'c-lg', 'c-sv']; // an IP and a time are never squeezed
let fitKey = '';
function fitColumns() {
  const table = $('.grid.accounts');
  // The width of the frame, not of the table: before it is shared, the starting widths may add up to more.
  const box = table.parentElement;
  const W = box.clientWidth;
  // The widths depend only on these (above): a sort, a filter, a tick or a redraw of the same columns measures nothing again
  // (the measuring lays the table out three times: 11-18 ms in WKWebView, a frame over 34 ms on every sort).
  const html = document.documentElement;
  const key = [W, innerWidth, [...table.classList].filter((c) => c !== 'no-nt-fit').join(' '), html.className, html.lang, html.dataset.side].join('|');
  if (key === fitKey) return;
  fitKey = key;
  const cols = $$('col', table);
  for (const c of cols) c.style.width = '';
  table.classList.remove('no-nt-fit');
  if (!W || window.matchMedia('(max-width: 860px)').matches) return;
  const read = () => {
    table.style.width = '0px'; // the declared widths, not the ones the table spread over its room
    let raw = cols.map((c) => parseFloat(getComputedStyle(c).width) || 0);
    // WebKit gives 0 for every <col>: with the table at 0 px the head cells (one per col, same order) hold the declared widths
    if (!raw.some(Boolean)) raw = $$('thead th', table).map((th) => (getComputedStyle(th).visibility === 'hidden' || !th.offsetParent ? 0 : th.getBoundingClientRect().width));
    const out = cols.map((c, i) => ({ w: raw[i] || 0, grow: raw[i] > 0 && GROWS.includes(c.className) }));
    table.style.width = '';
    return out;
  };
  let list = read();
  // v22: Ghi chú is the one column that gives way: when Tên and Proxy cannot keep their widths with it, it goes
  if (list.reduce((n, c) => n + c.w, 0) > W && list.some((c, i) => c.w > 0 && cols[i].className === 'c-nt')) {
    table.classList.add('no-nt-fit');
    list = read();
  }
  // Room beyond the starting widths: first Tên and then Proxy grow to the width a 34-character name beside a state mark / a 15-character IP and
  // its host line like (PREFER); what is left goes to Ghi chú (two lines) below 1600 px (without Ghi chú: Tên and Proxy), and from 1600 px to
  // every shown column in proportion to a weight, so the gaps stay even at any width. Cells stay left-aligned. Less room than the starting
  // widths: shareColumns.
  const base = list.reduce((n, c) => n + c.w, 0);
  let widths;
  if (W > base) {
    widths = list.map((c) => c.w);
    let room = W - base;
    for (const [cls, to] of Object.entries(PREFER)) {
      const i = cols.findIndex((c) => c.className === cls);
      if (i < 0 || !(list[i].w > 0)) continue;
      const add = Math.max(0, Math.min(room, to - widths[i]));
      widths[i] += add;
      room -= add;
    }
    const noteOn = list.some((c, i) => c.w > 0 && cols[i].className === 'c-nt');
    const wt = list.map((c, i) => (c.w > 0 ? (W < 1600 ? (noteOn ? (cols[i].className === 'c-nt' ? 1 : 0) : (['c-who', 'c-px'].includes(cols[i].className) ? 1 : 0)) : COLUMN_WEIGHT[cols[i].className] ?? 0) : 0));
    const sum = wt.reduce((n, x) => n + x, 0);
    if (sum > 0) for (let i = 0; i < widths.length; i++) widths[i] += Math.floor((room * wt[i]) / sum);
    const spare = W - widths.reduce((n, x) => n + x, 0);
    const first = wt.findIndex((x) => x > 0);
    if (first >= 0) widths[first] += spare;
  } else widths = shareColumns(W, list); // views.js; unit test: table-width.test.js
  widths.forEach((w, i) => (cols[i].style.width = `${w}px`));
}
// v22: from 1600 px the room is shared by every column (no gap over ~12 % of the table even at 3840): Ghi chú keeps the largest share, Tên and Proxy next
const PREFER = { 'c-who': 285, 'c-px': 240 }; // widths Tên and Proxy are given first (before Ghi chú); 2026-12-07: Ghi chú was left 101px at the one layout width
const COLUMN_WEIGHT = { 'c-no': 0.3, 'c-gr': 1, 'c-who': 1.3, 'c-px': 1.4, 'c-lo': 0.7, 'c-nt': 2.8, 'c-sc': 0.6, 'c-lg': 1.2, 'c-sv': 0.8, 'c-ac': 0.3 };
let fitFrame = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(fitFrame);
  fitFrame = requestAnimationFrame(fitColumns);
});
// v23 round 3: ONE observer on the content frame (and on the Cài đặt section, which has its own box) dispatches to the relayout of everything whose layout
// depends on its width. The sidebar changes that width with no window resize (the button, the end of its slide, an auto-collapse), so a section that
// listens only to `resize` is wrong the first time the button is pressed. A section that measures its width belongs in this list.
function relayoutFrame() {
  if (S.tab === 'accounts') fitColumns(); // the column budget of the Profile table (and "Đã xóa")
  if (S.tab === 'quality') drawChart(); // the score chart is drawn for a pixel width
  if (typeof isScreen === 'function' && isScreen('settings')) {
    fitProxyList(); // whole rows in the proxy list
    if (SET.section === 'config' && $('#cfg') && CFG.view && cfgColCount() !== cfgCols) renderConfig(); // the number of card columns
  }
  segSoon(); // the sliding pill of a segmented control
}
if (typeof ResizeObserver === 'function') {
  const widths = new Map();
  let frame = 0;
  const watch = new ResizeObserver((entries) => {
    let changed = false;
    for (const e of entries) {
      const w = Math.round(e.contentRect.width);
      if (!w || widths.get(e.target) === w) continue;
      widths.set(e.target, w);
      changed = true;
    }
    if (!changed) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(relayoutFrame);
  });
  for (const el of [$('#main'), $('#dlg')]) if (el) watch.observe(el);
}
$('.shell')?.addEventListener('transitionend', (e) => { if (e.target === e.currentTarget && e.propertyName === 'margin-left') relayoutFrame(); });

/** Bars drawn from data-w (a % width): set from JS, the page's CSP allows no style attribute. */
const fillBars = (root) => $$('.sbar [data-w], .hbar [data-w]', root).forEach((el) => (el.style.width = `${el.dataset.w}%`));

const selectable = (r) => r.kind === 'active' || r.kind === 'none' || (r.kind === 'stored' && !r.p); // stored: "Khôi phục" of many (2026-12-05)

function rowHtml(r) {
  const sel = S.selected.has(r.key);
  return `<tr data-row="${esc(r.key)}" class="${sel ? 'is-selected' : ''}">
    <td class="col-check">${selectable(r) ? `<label class="hit"><input type="checkbox" data-select="${esc(r.key)}" ${sel ? 'checked' : ''} aria-label="Chọn ${esc(rowSpoken(r))}"></label>` : ''}</td>
    <td class="col-no">${numberCell(r)}</td>
    <td class="col-gr">${groupCell(r)}</td>
    <td class="col-account">${accountCell(r)}</td>
    <td class="col-px">${proxyCell(r)}</td>
    <td class="col-lo">${openedCell(r)}</td>
    <td class="col-nt">${r.p ? remarkSlot(r.p) : NIL}</td>
    <td class="col-sc r">${r.score ? scoreCell(r) : r.kind === 'none' ? NIL : nilText('Chưa chấm điểm')}</td>
    <td class="col-lg">${loginBrief(r.p ? r.p.login : r.x?.login, r)}</td>
    <td class="col-sv">${dataBrief(r)}</td>
    <td class="col-actions"><div class="row-actions">${rowButtons(r)}</div></td>
  </tr>`;
}

function selectedRows(rows = allRows()) {
  return rows.filter((r) => S.selected.has(r.key));
}

function renderBulk(rows) {
  const bar = $('#bulk');
  const list = selectedRows(rows);
  bar.hidden = list.length === 0;
  if (CELL.kind === 'bulk' && !list.some((r) => r.p) && !CELL.saving) closeCell();
  if (!list.length) return;
  const profiles = list.filter((r) => r.p);
  const emails = list.filter((r) => r.kind === 'none');
  const stored = list.filter((r) => r.kind === 'stored' && !r.p);
  const expired = list.filter((r) => r.kind === 'expired');
  const free = S.vault ? freeSlots(S.vault.limit, S.vault.used) : Infinity;
  const n = profiles.length;
  const button = (act, text, extra = '') => `<button class="btn btn-sm ${extra}" type="button" data-bulk="${act}">${text}</button>`;
  const html = `<span class="bulk-count">Đã chọn ${list.length}</span>
    ${n ? `${button('login', 'Đăng nhập lại…')}${button('verify', 'Kiểm tra đăng nhập…')}${button('open', 'Mở')}${button('close', 'Đóng')}<button class="btn btn-sm" type="button" data-bulk="proxy" ${PXB.on ? '' : `disabled title="${PXB_OFF}"`}>Đổi proxy…</button>${button('export', 'Xuất dữ liệu…')}<span class="ed-slot" data-ed-slot="bulk:">${button('regroup', 'Đổi nhóm…')}</span>${button('delete', `${icon('trash')}Xóa profile…`, 'btn-quiet-danger')}` : ''}
    ${stored.length ? `<button class="btn btn-sm btn-primary" type="button" data-bulk="restore" ${stored.length > free ? 'disabled' : ''}>Khôi phục ${stored.length}</button>${stored.length > free ? `<span class="bulk-note" role="status">Chỉ còn ${Math.max(0, free)} chỗ trống</span>` : ''}${button('hide-trash', `${icon('trash')}Xóa khỏi danh sách`, 'btn-quiet-danger')}` : ''}${expired.length ? `<span class="bulk-note" title="Hết hạn thùng rác: khôi phục từng dòng bằng Khôi phục…">${expired.length} hết hạn: khôi phục riêng</span>` : ''}
    ${emails.length ? `<button class="btn btn-sm" type="button" data-bulk="create" ${free < emails.length ? `disabled title="Chỉ còn ${Math.max(0, free)} chỗ"` : ''}>${icon('plus')}Tạo profile cho ${emails.length} email</button>` : ''}
    <span class="spacer"></span>
    ${button('clear', 'Bỏ chọn', 'btn-ghost')}`;
  if (bar.dataset.html !== html) {
    const typing = CELL.kind === 'bulk' && Boolean(CELL.box?.contains(document.activeElement));
    bar.dataset.html = html;
    bar.innerHTML = html;
    if (CELL.kind === 'bulk') mountCell(typing);
  }
}

/** The opened warnings sit between the tool row and the table: the tool row keeps that much room free (look only). */
function syncNotesRoom() {
  const body = $('#notices details[open] > .more-body');
  $('.list-tools')?.style.setProperty('--notes-h', body ? `${Math.ceil(body.getBoundingClientRect().height) + 8}px` : '0px');
}
document.addEventListener('toggle', (e) => { if (e.target.matches?.('#notices details')) syncNotesRoom(); }, true);
window.addEventListener('resize', syncNotesRoom);

/** Warnings above the table: only what the owner can act on. */
function renderNotices() {
  const v = S.vault;
  const box = $('#notices');
  // Rows read from the file of the last run (server just restarted) say how old they are, quietly, until the first real read lands.
  const old = S.snap?.fromDisk && S.snap.profilesAt ? `<span class="age-mark" title="Đọc từ lần chạy trước, đang đọc lại">Cũ · ${timeTag(S.snap.profilesAt)}</span>` : '';
  const draw = (html) => {
    html = old + html;
    if (box.dataset.html === html) return;
    box.dataset.html = html;
    setHtml(box, html);
    syncNotesRoom();
  };
  // All warnings sit behind one small chip with their count (review 2026-12-03: two permanent banners were noise).
  const alert = (key, tone, line, detail, row = '') => ({ tone, html: `<li class="note-item ${tone} ${row}">${icon('alert')}<div class="note-text"><div class="note-line">${esc(line)}</div><div class="note-detail">${detail}</div></div></li>` });
  const chip = (list) => {
    if (!list.length) return '';
    const tone = list.some((a) => a.tone === 'bad') ? 'bad' : 'warn';
    const n = list.length;
    return more('notes', `${icon('alert')}<span>${n} cảnh báo</span>`, `<ul class="note-list">${list.map((a) => a.html).join('')}</ul>`, `notes ${tone}`);
  };
  if (S.vaultError) return draw(chip([alert('vault', 'bad', 'Không đọc được kho tài khoản', `<button class="btn btn-sm" type="button" data-vault="reload" title="${esc(String(S.vaultError))}">Đọc lại</button>`, 'row')]));
  // While the vault loads there is nothing to warn about yet: no empty bar.
  if (!v) return draw('');
  const accounts = v.accounts.filter((a) => S.showTest || !a.isTest);
  const unlinked = v.unlinked.filter((u) => S.showTest || !u.isTest);
  const soon = [...accounts, ...unlinked].filter((x) => x.status === 'stored' && (x.daysLeft ?? 0) <= v.warnDays);
  const lost = accounts.filter((a) => ['expired', 'lost'].includes(a.status)).length;
  const free = freeSlots(v.limit, v.used);
  const over = v.proxies.filter((p) => !p.test && p.used > v.proxyLimit);
  const toChange = v.proxies.filter((p) => p.needsChange && (S.showTest || !p.test));
  const hidden = v.accounts.length - accounts.length + v.unlinked.filter((u) => u.status !== 'active').length - unlinked.filter((u) => u.status !== 'active').length;
  $('#hidden-test').textContent = hidden > 0 ? ` (${hidden})` : '';
  const mark = S.vaultMark;
  const mins = Math.round((mark?.age ?? 0) / 60_000);
  draw(chip([
    mark?.error ? alert('ads-down', 'warn', 'AdsPower không trả lời', '<button class="btn btn-sm" type="button" data-vault="reload">Đọc lại</button>', 'row') : '',
    mark?.mailError ? alert('mail-down', 'warn', 'Email không trả lời', '<button class="btn btn-sm" type="button" data-vault="reload">Đọc lại</button>', 'row') : '',
    !mark?.error && mins >= 5 && mark?.stale ? alert('old', 'warn', `Dữ liệu cũ ${mins} phút`, 'Đang đọc lại. ') : '',
    soon.length ? alert('soon', 'warn', `${soon.length} tài khoản sắp hết hạn thùng rác`, `<button class="btn btn-sm" type="button" data-filter="stored">Xem Đã xóa</button> Còn ≤ ${v.warnDays} ngày.${soon.some(canRenew) ? ` <button class="btn btn-sm" type="button" data-vault="renew-soon" ${free <= 0 ? 'disabled' : ''}>Gia hạn ${soon.filter(canRenew).length}</button>` : ''}${soon.some((x) => !canRenew(x)) ? ` ${soon.filter((x) => !canRenew(x)).length} profile chưa gắn email chỉ khôi phục được.` : ''}`) : '',
    lost ? alert('lost', 'bad', `${lost} tài khoản hết hạn hoặc mất`, '<button class="btn btn-sm" type="button" data-filter="stored">Xem Đã xóa</button>') : '',
    !v.mail.configured ? alert('mail', 'warn', 'Chưa nhập khóa dịch vụ email', 'Không đọc được hộp thư, không tự đăng nhập lại được. <button class="btn btn-sm" type="button" data-vault="settings">Nhập khóa</button>') : v.mail.error ? alert('mail', 'bad', 'Hệ thống email lỗi', esc(v.mail.error)) : '',
    // One line per proxy over the limit; who uses it is inside.
    ...over.map((p) => alert(`over-${p.id}`, 'bad', `Proxy #${p.id} quá giới hạn ${p.used}/${v.proxyLimit}`, `${esc(savedKind(p.type))} ${esc(p.host)}${p.port ? `:${esc(p.port)}` : ''}<br>Đang dùng: ${(p.users ?? []).map(esc).join(' · ')}`)),
    // A proxy that ran an email the owner removed is not given to a new email until changed.
    ...toChange.map((p) => {
      const gone = p.removed.filter((r) => !r.changed);
      return alert(`change-${p.id}`, 'warn', `Proxy #${p.id} cần đổi`, `${esc(savedKind(p.type))} ${esc(p.host)}${p.port ? `:${esc(p.port)}` : ''}<br>Email đã xóa: ${gone.map((r) => `${esc(r.email)} (${timeTag(r.removedAt)})`).join(' · ')}${p.used ? `<br>Đang dùng: ${(p.users ?? []).map(esc).join(' · ')}` : ''}<br>Đổi proxy xong, bấm <button class="btn btn-sm" type="button" data-vault="proxy-changed" data-ref="${esc(`px:${p.id}`)}">Đã đổi proxy</button>`);
    }),
  ].filter(Boolean)));
}

function renderRemoved() {
  const v = S.vault;
  const removed = (v?.removed ?? []).filter((r) => S.showTest || !r.isTest);
  // Owner 2026-12-08 («k hiển thị email đã xoá ở đây»): the section is never shown; the removed list is still kept
  // (purged after the grace days) and the proxy-change alerts still name it.
  $('#removed-box').hidden = true;
  $('#removed-count').textContent = removed.length;
  $('#removed').innerHTML = removed
    .map((r) => `<tr>
      <td class="col-title"><div class="cell-title">${esc(r.email)} ${r.isTest ? '<span class="pill test">TEST</span>' : ''}</div>${r.profileNo ? `<div class="cell-sub">Profile #${esc(r.profileNo)} đã xóa cùng email</div>` : ''}</td>
      <td data-label="Xóa lúc">${timeTag(r.removedAt)}</td>
      <td data-label="Proxy đã dùng">${r.proxyId
        ? `<span class="pill ${r.proxyNeedsChange ? 'warn' : ''}">#${esc(r.proxyId)}</span>${r.proxyLabel ? `<div class="cell-sub">${esc(r.proxyLabel)}</div>` : ''}<div class="cell-sub ${r.proxyNeedsChange ? 'err-text' : ''}">${r.proxyMissing ? 'Proxy không còn trong AdsPower' : r.proxyNeedsChange ? 'Cần đổi proxy' : 'Proxy đã đổi'}</div>`
        : '<span class="muted small">Chưa từng có proxy</span>'}</td>
      <td data-label="Dữ liệu đã lưu">${r.purgedAt
        ? `<span class="pill">Đã xóa hẳn</span><div class="cell-sub">${timeTag(r.purgedAt)}</div>`
        : `<span class="pill ${r.daysLeft <= 1 ? 'bad' : 'warn'}"><span class="dot"></span>Xóa hẳn sau ${esc(r.daysLeft.toFixed(r.daysLeft < 1 ? 1 : 0))} ngày</span><div class="cell-sub">${esc(fullTime(r.purgeAt))}</div>`}</td>
      <td class="col-actions"><div class="row-actions">${r.purgedAt ? '' : `<button class="btn btn-sm" type="button" data-vault="restore-email" data-ref="${esc(`rm:${r.email}`)}">Hoàn tác</button>`}</div></td>
    </tr>`)
    .join('');
}

// ---- render: activity + log ------------------------------------------------------------

const idleTitle = () => `${$(`.nav-item[data-tab="${S.tab}"]`)?.dataset.title ?? 'AdsPower'} · AdsPower Dashboard`;

// The tab title shows the running job, so progress is visible from another tab.
function renderTitle() {
  const run = [...S.jobs.values()].find((j) => j.status === 'running' && j.lane === 'long');
  if (!run) {
    document.title = idleTitle();
    return;
  }
  const items = run.items ?? [];
  const done = items.filter((it) => !['pending', ...RUNNING_ITEM].includes(it.status)).length;
  document.title = `(${done}/${items.length}) ${run.title} · AdsPower`;
}

// A visual hCaptcha during login waits for a person (180 s): say so at the top of every tab.
function renderAlerts() {
  const waiting = [];
  for (const j of S.jobs.values()) {
    if (j.status !== 'running') continue;
    for (const it of j.items ?? []) if (it.status === 'waiting-captcha') waiting.push(it);
  }
  const box = $('#alerts');
  box.hidden = waiting.length === 0;
  S.captcha = waiting.length;
  box.innerHTML = waiting
    .map((it) => `<div class="alert-card">${icon('alert')}<span><strong>Cần giải captcha: ${esc(it.label)}</strong><span class="muted"> · giải trong cửa sổ AdsPower, chờ 180 giây</span></span></div>`)
    .join('');
  if (waiting.length) document.title = `⚠ Cần giải captcha (${waiting.length}) · AdsPower`;
}

/** A finished row is a quiet check (the word "Xong" said once, in the header); only a row that is not a success has words.
 *  A success that still tells something the owner must know ("mất đăng nhập") keeps that one phrase. */
function itemOut(it) {
  if (it.status === 'done') {
    const note = it.detail && /mất đăng nhập/i.test(it.detail) ? `<span class="item-detail long" title="${esc(it.detail)}">${esc(it.detail)}</span>` : '';
    const tip = it.info?.saved ? `Xong · ${it.info.saved}` : 'Xong'; // the date of the saved copy: here and in the log, not in the row's words
    return `${note}<span class="item-ok" role="img" aria-label="${esc(tip)}" title="${esc(tip)}">${icon('tick')}</span>`;
  }
  // "Chưa rõ" is the pill; the detail only adds what the pill does not say (never the same word twice on one row)
  const detail = it.status === 'unknown' ? String(it.detail ?? '').replace(/^Chưa rõ:?\s*/i, '') : it.detail;
  return `${detail ? `<span class="item-detail${String(detail).length > 14 ? ' long' : ''}" title="${esc(detail)}">${esc(detail)}</span>` : ''}${pill(it.status)}`;
}
const jobDone = (items) => items.filter((it) => !['pending', ...RUNNING_ITEM].includes(it.status)).length;

/** The opened part of the job strip: when, the cancel button, one cell per profile, the queue. */
function renderActivity() {
  renderTitle();
  renderAlerts();
  const el = $('#activity');
  const job = viewedJob();
  $('#btn-follow').textContent = 'Theo dõi việc đang chạy';
  $('#btn-follow').hidden = S.follow;
  const queued = [...S.jobs.values()].filter((j) => j.status === 'queued' && j.id !== job?.id).sort((a, b) => a.createdAt - b.createdAt);
  const running = [...S.jobs.values()].filter((j) => j.status === 'running' && j.id !== job?.id).sort((a, b) => a.createdAt - b.createdAt);
  renderTray();
  if (!job) {
    el.innerHTML = '<p class="idle">Chưa có việc.</p>';
    renderLog(true);
    return;
  }
  const items = job.items ?? [];
  const done = jobDone(items);
  const active = ['queued', 'running'].includes(job.status);
  // A job update must not scroll the list of the same job back to its top.
  const scrolled = el.dataset.job === job.id ? $('.items', el)?.scrollTop ?? 0 : 0;
  el.dataset.job = job.id;
  // Said once: the header (title · N/M · state) is the strip above; here only when it began, the error, the cancel, and one line per profile.
  setHtml(el, `
    <div class="job-bar">
      <span class="job-meta">${job.startedAt ? `Bắt đầu ${esc(clock(job.startedAt))} · <span class="num job-dur">${esc(duration(job.startedAt, job.endedAt))}</span>` : `Tạo lúc ${esc(clock(job.createdAt))}`}</span>
      ${job.error ? `<span class="err-text job-err">${esc(job.error)}</span>` : ''}
      <span class="spacer"></span>
      ${active ? `<button class="btn btn-sm" type="button" data-cancel="${esc(job.id)}" ${job.cancelRequested ? 'disabled' : ''}>${job.cancelRequested ? 'Đang hủy…' : 'Hủy việc'}</button>` : ''}
    </div>
    ${items.length ? `<div class="items">${[...items.filter((it) => it.status === 'waiting-captcha'), ...items.filter((it) => it.status !== 'waiting-captcha')]
      .map((it) => `<div class="item ${RUNNING_ITEM.has(it.status) ? 'is-active' : ''} ${it.status === 'waiting-captcha' ? 'is-captcha' : ''}">
        <span class="item-label" title="${esc(it.label)}">${esc(it.label)}</span>
        <span class="item-out">${itemOut(it)}</span>
      </div>`)
      .join('')}</div>` : ''}
    ${running.length ? `<div class="queue"><h3>Việc khác <span class="num">${running.length}</span></h3>${running
      .map((j) => `<div class="queue-row"><button class="link-btn" type="button" data-view-job="${esc(j.id)}">${esc(j.title)}</button><span class="num muted">${jobDone(j.items ?? [])}/${(j.items ?? []).length}</span></div>`)
      .join('')}</div>` : ''}
    ${queued.length ? `<div class="queue"><h3>Đang chờ <span class="num">${queued.length}</span></h3>${queued
      .map((j) => `<div class="queue-row"><span>${esc(j.title)}</span><button class="btn btn-sm" type="button" data-cancel="${esc(j.id)}">Hủy</button></div>`)
      .join('')}</div>` : ''}`);
  const list = $('.items', el);
  if (list) list.scrollTop = scrolled;
  renderLog();
}

// The job popup (owner 2026-12-05): a small panel at the bottom right that follows a job and folds into a round bubble. While a
// job runs it shows the job, one line per profile that did not simply succeed, "Nhật ký" and "Hủy việc"; the minus folds it into the
// bubble (a progress ring and the count; a check when done; a colour and a dot when something needs the owner); the bubble opens it
// again. A finished job that went well folds by itself after a few seconds and the bubble goes after ten more; one that did not stays.
// A dialog on the screen folds it too. Nothing here moves the page.
const RECENT_MS = 90_000;
const PAGE_AT = Date.now();
const NEEDS = ['error', 'unknown', 'warn', 'login-failed', 'gate-failed', 'cancelled'];
const needsOwner = (j) => ['failed', 'interrupted'].includes(j.status) || (j.items ?? []).some((it) => NEEDS.includes(it.status) || (j.kind === 'restore' && it.status === 'skipped'));
const RING = 2 * Math.PI * 20;
function renderTray() {
  const tray = $('#tray');
  const bubble = $('#tray-bubble');
  const jobs = [...S.jobs.values()];
  const job = viewedJob();
  const now = Date.now();
  // A bad end stays for half an hour, but only one that happened while this page was open (a reload does not bring the history back as a bubble).
  const live = (j) => ['running', 'queued'].includes(j.status) || (j.endedAt && now - j.endedAt < (needsOwner(j) && j.endedAt >= PAGE_AT ? 30 * 60_000 : RECENT_MS));
  const fresh = jobs.some((j) => (j.createdAt ?? 0) > S.trayHiddenAt && live(j));
  const picked = !S.follow && S.viewJob && S.trayPickedAt > S.trayHiddenAt;
  const show = Boolean(job) && (fresh || picked || S.captcha > 0) && S.bubbleGone !== job.id;
  if (S.captcha > 0) S.trayOpen = true;
  const items = job?.items ?? [];
  const asking = Boolean($('#dlg')?.open);
  const popup = show && S.trayOpen && !asking;
  tray.hidden = !popup;
  setBubbleHidden(bubble, !show || popup, !show);
  if (!show) {
    $('#tray-live').textContent = '';
    return;
  }
  // A job that ended well folds to the bubble after a few seconds, and the bubble goes ten seconds later; anything else stays until read.
  // The owner opening the popup again cancels both (TrayRules, sheet.js).
  if (job.status === 'done' && !needsOwner(job) && S.trayFoldedFor !== job.id) {
    S.trayFoldedFor = job.id;
    const armedAt = Date.now();
    clearTimeout(S.trayTimer);
    clearTimeout(S.trayGoneTimer);
    S.trayTimer = setTimeout(() => {
      if (!TrayRules.mayFold({ armedAt, openedAt: S.trayOpenedAt, captcha: S.captcha, viewed: viewedJob()?.id === job.id })) return;
      if (S.trayOpen) setTray(false, { auto: true });
      const foldedAt = Date.now();
      S.trayGoneTimer = setTimeout(() => {
        const q = S.jobs.get(job.id);
        if (TrayRules.mayVanish({ status: q?.status, needsOwner: !q || needsOwner(q), foldedAt, openedAt: S.trayOpenedAt })) { S.bubbleGone = job.id; renderTray(); }
      }, TrayRules.GONE_MS);
    }, TrayRules.FOLD_MS);
  }
  tray.classList.toggle('is-open', S.trayOpen);
  tray.classList.toggle('is-alert', S.captcha > 0);
  $('#tray-panel').hidden = false;
  const done = jobDone(items);
  const activeJob = ['running', 'queued'].includes(job.status);
  const prog = $('#tray-prog');
  prog.max = items.length || 1;
  prog.value = activeJob || job.status === 'done' ? done : 0;
  const [word, tone0] = JOB_STATUS[job.status] ?? [job.status, 'neutral'];
  // A restore that ran to its end says its one line, the same the rows agree with; a skipped row ("Hết chỗ") is not a failure.
  const sum = job.kind === 'restore' && job.status === 'done' ? job.result?.summary : '';
  const attention = needsOwner(job);
  const [text, tone] = sum ? [sum, attention ? 'warn' : tone0] : [word, tone0];
  const lead = activeJob ? '<span class="spin" aria-hidden="true"></span>' : `<span class="dot ${tone}" aria-hidden="true"></span>`;
  const others = jobs.filter((j) => j.id !== job.id && ['running', 'queued'].includes(j.status)).length;
  const html = `${lead}<span class="tp-title" title="${esc(job.title)}">${esc(job.title)}</span>${items.length ? `<span class="num tp-prog">${done}/${items.length}</span>` : ''}${activeJob ? '' : `<span class="tp-state ${tone}">${esc(text)}</span>`}`;
  const head = $('#tray-pill');
  if (head.dataset.html !== html) {
    head.dataset.html = html;
    head.innerHTML = html;
  }
  const chip = S.captcha ? `<span class="cap-chip">${icon('alert')}Cần giải captcha</span>` : '';
  const chipBox = $('#tray-chip');
  if (chipBox.dataset.html !== chip) {
    chipBox.dataset.html = chip;
    chipBox.innerHTML = chip;
  }
  // The bubble: ring = progress, centre = the count, or a check once done; a dot and a colour when something needs the owner.
  const frac = items.length ? Math.min(1, done / items.length) : 0;
  const bTone = attention ? (job.status === 'failed' || job.status === 'interrupted' || items.some((it) => ['error', 'login-failed', 'gate-failed'].includes(it.status)) ? 'bad' : 'warn') : job.status === 'done' ? 'good' : '';
  const centre = !activeJob && job.status === 'done' && !attention ? icon('tick') : items.length ? `<span class="num">${done}/${items.length}</span>` : '<span class="spin" aria-hidden="true"></span>';
  const bHtml = `<svg class="ring" viewBox="0 0 48 48" aria-hidden="true"><circle class="ring-bg" cx="24" cy="24" r="20"/><circle class="ring-fg ${bTone}" cx="24" cy="24" r="20" stroke-dasharray="${RING.toFixed(2)}" stroke-dashoffset="${(RING * (1 - (job.status === 'done' ? 1 : frac))).toFixed(2)}"/></svg><span class="bb-c">${centre}</span>${attention ? `<span class="bb-dot ${bTone}" aria-hidden="true"></span>` : ''}${others ? `<span class="bb-more" aria-hidden="true">+${others}</span>` : ''}`;
  if (bubble.dataset.html !== bHtml) {
    bubble.dataset.html = bHtml;
    bubble.innerHTML = bHtml;
  }
  bubble.className = `job-bubble${bTone ? ` ${bTone}` : ''}`;
  const said = `${job.title}${items.length ? ` ${done}/${items.length}` : ''}${activeJob ? '' : `: ${text}`}${others ? `, thêm ${others} việc` : ''}`;
  bubble.setAttribute('aria-label', `Hoạt động: ${said}. Mở`);
  bubble.title = said;
  const live2 = $('#tray-live');
  const note = activeJob ? '' : said; // a finished job is said once; progress is not read out
  if (live2.dataset.said !== `${job.id}|${note}`) {
    live2.dataset.said = `${job.id}|${note}`;
    live2.textContent = note;
  }
}

/** The bubble goes by fading (css opacity), never by vanishing; swapping with the popup is at once. */
function setBubbleHidden(bubble, hide, fade) {
  clearTimeout(bubble._fade);
  if (!hide) {
    bubble.classList.remove('leaving');
    bubble.inert = false;
    bubble.hidden = false;
    return;
  }
  if (bubble.hidden) return;
  if (!fade || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    bubble.hidden = true;
    bubble.inert = false;
    bubble.classList.remove('leaving');
    return;
  }
  bubble.classList.add('leaving');
  bubble.inert = true; // fading out: Tab and Enter no longer reach it
  bubble._fade = setTimeout(() => { bubble.hidden = true; bubble.inert = false; bubble.classList.remove('leaving'); }, TrayRules.FADE_MS);
}
function setTray(open, { auto = false } = {}) {
  S.trayOpen = open;
  if (open && !auto) openedByOwner();
  try { sessionStorage.setItem('adsui.trayOpen', open ? '1' : '0'); } catch { /* private mode: the choice is not kept */ }
  renderTray();
  if (open) $('#btn-tray-close')?.focus({ preventScroll: true });
  else if (!$('#tray-bubble').hidden) $('#tray-bubble').focus({ preventScroll: true });
}
/** The owner opened the popup: what would fold or remove it by itself is called off. */
function openedByOwner() {
  S.trayOpenedAt = Date.now();
  clearTimeout(S.trayTimer);
  clearTimeout(S.trayGoneTimer);
}
// A dialog on the screen folds the popup into its bubble, and gives it back when the dialog closes.
new MutationObserver(() => renderTray()).observe($('#dlg'), { attributes: true, attributeFilter: ['open'] });

let logShownFor = null;
async function renderLog(force = false) {
  const job = viewedJob();
  const box = $('#log');
  $('#log').setAttribute('aria-label', job ? `Log: ${job.title}` : 'Log');
  if (!force && logShownFor === job?.id) return;
  logShownFor = job?.id ?? null;
  if (!job) {
    box.innerHTML = '';
    return;
  }
  if (!S.logs.has(job.id) && job.logCount) {
    try {
      const { job: full } = await api(`/api/jobs/${encodeURIComponent(job.id)}`);
      S.logs.set(job.id, full.log ?? []);
    } catch {
      S.logs.set(job.id, []);
    }
    if (viewedJob()?.id !== job.id) return;
  }
  const entries = S.logs.get(job.id) ?? [];
  box.innerHTML = entries.length ? '' : '<div class="log-empty">Trống.</div>';
  entries.forEach((e) => appendLogLine(e, false));
  box.scrollTop = box.scrollHeight;
}

function appendLogLine(e, scroll = true) {
  const box = $('#log');
  $('.log-empty', box)?.remove();
  const job = S.jobs.get(e.jobId);
  const label = e.key ? job?.items?.find((it) => it.key === e.key)?.label ?? e.key : '';
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  box.insertAdjacentHTML('beforeend', `<div class="log-line lvl-${esc(e.level)}"><time>${esc(clock(e.t))}</time><span class="msg">${label ? `<span class="key">${esc(label.split(' ')[0])}</span> ` : ''}${esc(e.msg)}</span></div>`);
  if (scroll && nearBottom) box.scrollTop = box.scrollHeight;
}

// ---- render: bundles, history -----------------------------------------------------

/** An empty, loading or error state in place of a table (never inside it: a wide table would cut it). */
function tableState(name, html) {
  $(`#${name}-state`).innerHTML = html;
  $(`#${name}-wrap`).hidden = Boolean(html);
}
const blank = (title, body = '', ic = 'empty') => `<div class="blank"><span class="empty-mark">${icon(ic)}</span><strong>${title}</strong>${body}</div>`;

async function loadBundles() {
  if (!S.bundles) tableState('bundles', `<div class="card">${skeleton('Đang đọc')}</div>`);
  try {
    S.bundles = (await api('/api/bundles')).bundles;
    S.bundlesStale = false;
  } catch (err) {
    tableState('bundles', `<div class="blank is-error"><strong>Không đọc được dữ liệu</strong><button class="btn" type="button" data-retry title="${esc(err.message)}">Thử lại</button></div>`);
    return;
  }
  renderBundles();
}

const BUNDLE_FILTERS = [['all', 'Tất cả', () => true], ['live', 'Gốc còn', (b, ex) => ex], ['gone', 'Gốc đã xóa', (b, ex) => !ex], ['raw', 'Chưa đo', (b) => !b.error && unbuildable(b)]];
const bundleHay = (b) => [b.source?.name, b.source?.no && `#${b.source.no}`, b.source?.groupName, b.source?.id, b.file, ...(b.topDomains ?? []).map(([d]) => d)].join(' ').toLowerCase();
function renderBundles() {
  const tbody = $('#bundles');
  const all = S.bundles ?? [];
  if (!all.length) {
    $('#bundles-tools').hidden = true;
    tableState('bundles', blank('Chưa có dữ liệu đã xuất', '', 'saved'));
    return;
  }
  $('#bundles-tools').hidden = false;
  const alive = (b) => Boolean(S.snap?.profiles.some((p) => p.id === b.source?.id));
  const counts = BUNDLE_FILTERS.map(([, , test]) => all.filter((b) => test(b, alive(b))).length);
  if (S.bf.st !== 'all' && !counts[BUNDLE_FILTERS.findIndex(([id]) => id === S.bf.st)]) S.bf.st = 'all';
  $('#bundles-filters').innerHTML = BUNDLE_FILTERS.map(([id, text], i) => (counts[i] || id === 'all' ? `<button type="button" class="seg-btn" data-list-filter="${id}" aria-pressed="${S.bf.st === id}">${esc(text)}<span class="n">${counts[i]}</span></button>` : '')).join('');
  const test = BUNDLE_FILTERS.find(([id]) => id === S.bf.st)[2];
  const q = S.bf.q.trim().toLowerCase();
  const list = all.filter((b) => test(b, alive(b)) && (!q || bundleHay(b).includes(q)));
  if (!list.length) {
    tableState('bundles', blank('Không có bản nào khớp', '<button class="btn btn-sm" type="button" data-list-clear>Bỏ lọc</button>', 'search'));
    return;
  }
  tableState('bundles', '');
  const LAYER_LABEL = { cookie: 'cookie', config: 'UA, proxy', fingerprint: 'fingerprint', seeds: 'số nhiễu', cache: 'dữ liệu trình duyệt' };
  setHtml(tbody, list
    .map((b) => {
      if (b.error) return `<tr><td colspan="6" class="col-title"><div class="cell-title">${esc(b.file)}</div><div class="cell-sub err-text">${clipped(`err:${b.file}`, `Không đọc được: ${b.error}`)}</div></td></tr>`;
      const exists = S.snap?.profiles.some((p) => p.id === b.source.id);
      const sourceState = exists ? '<span class="state on"><span class="dot good" aria-hidden="true"></span>Còn</span>' : b.deletedAt ? `<span class="state warn" title="${esc(fullTime(Date.parse(b.deletedAt)))}"><span class="dot warn" aria-hidden="true"></span>Đã xóa</span>` : '<span class="state"><span class="dot" aria-hidden="true"></span>Không thấy</span>';
      const layers = [...new Set([...(b.layers ?? []), ...(b.seeds ? ['seeds'] : []), ...(b.cache ? ['cache'] : [])])];
      const domains = b.topDomains.map(([d, n]) => `${d} (${n})`).join(', ');
      const inside = `${layers.map((l) => esc(LAYER_LABEL[l] ?? l)).join(', ')}${b.cache ? ` (${esc(b.cache.mb)} MB)` : ''}<br>${esc(b.domainCount)} domain: ${esc(domains)}<br>Mã ${esc(b.source.id)}<br>${esc(b.file)}${b.deletedAt ? `<br>Gốc đã xóa ${esc(fullTime(Date.parse(b.deletedAt)))}` : ''}`;
      return `<tr>
        <td class="col-title"><div class="who"><div class="name-line"><span class="name-text" title="${esc(b.source.name)}">${esc(b.source.name)}</span></div>
          <div class="sub d"><span class="mono">#${esc(b.source.no)}</span>${b.source.groupName ? `<span class="sep" aria-hidden="true">·</span>${esc(b.source.groupName)}` : ''}</div>
          <div class="sub m" title="${esc(`${b.cookieCount} cookie`)}">${unbuildable(b) ? flag('bad', 'Chưa đo', UNBUILDABLE_NOTE) : sourceState}<span class="sep" aria-hidden="true">·</span>${timeTag(Date.parse(b.exportedAt))}<span class="sep" aria-hidden="true">·</span><span class="num">${esc(b.cookieCount)} cookie</span></div></div></td>
        <td class="cell-s" data-label="Xuất lúc">${timeTag(Date.parse(b.exportedAt))}</td>
        <td class="r" data-label="Cookie"><span class="num">${esc(b.cookieCount)}</span></td>
        <td class="b-dom" data-label="Tên miền" title="${esc(domains)}">${b.topDomains.map(([d, n], i) => (i < 2 ? `<span class="b-d${i ? ' b-d2' : ''}">${esc(d)}<span class="num">${esc(n)}</span></span>` : '')).join('')}${b.topDomains.length > 1 ? `<span class="b-d more-n num b-nA">+${b.topDomains.length - 1}</span>` : ''}${b.topDomains.length > 2 ? `<span class="b-d more-n num b-nB">+${b.topDomains.length - 2}</span>` : ''}</td>
        <td data-label="Dữ liệu">${more(`b:${b.file}`, esc(layers.map((l) => LAYER_LABEL[l] ?? l).slice(0, 2).join(', ')) + (layers.length > 2 ? ` +${layers.length - 2}` : ''), inside)}${unbuildable(b) ? more(`u:${b.file}`, '<span class="err-text">Chưa đo</span>', `${UNBUILDABLE_NOTE} ${unbuildableAdvice(b, exists)}`) : ''}</td>
        <td data-label="Gốc">${sourceState}</td>
        <td class="col-actions"><div class="row-actions">${bundleButtons(b, exists)}</div></td>
      </tr>`;
    })
    .join(''));
}

/** The two actions of a saved bundle, as on an account row: one button, the other under ⋯.
 *  The main one is the one that can run: Khôi phục while the source profile is gone, else Nạp mới. */
function bundleActions(b, exists) {
  const restore = { attr: 'data-bundle-restore', act: 'restore', label: 'Khôi phục', menu: 'Khôi phục…', off: exists ? 'Profile nguồn vẫn còn' : '' };
  const load = { attr: 'data-bundle-import', act: 'create', label: 'Tạo profile', menu: 'Tạo từ bản này…', off: unbuildable(b) ? UNBUILDABLE_NOTE : '', tip: 'Tạo profile mới từ bản này' };
  return exists ? [load, restore] : [restore, load];
}
const bundleButton = (a, file, cls = 'btn btn-sm prim') => `<button class="${cls}${/\bprim\b/.test(cls) && a.label.length > 5 ? ' wide' : ''}" type="button" ${a.attr}="${esc(file)}" ${a.off ? `disabled title="${esc(a.off)}"` : a.tip ? `title="${esc(a.tip)}"` : ''}>${esc(a.label)}</button>`;
function bundleButtons(b, exists) {
  const [main] = bundleActions(b, exists);
  return `${bundleButton(main, b.file)}<button class="icon-btn more-btn" type="button" data-menu="${esc(`b:${b.file}`)}" aria-haspopup="menu" aria-label="Thêm thao tác cho #${esc(b.source.no)} ${esc(b.source.name)}" title="Thêm thao tác">${icon('more', 'dots')}</button>`;
}

// What a finished job did, in words: "Đã tạo 5 · lỗi 1". The job's own summary (restore) wins; else the rows are counted.
const JOB_DONE = { create: 'Đã tạo', export: 'Đã lưu', delete: 'Đã xóa', open: 'Đã mở', close: 'Đã đóng', 'change-proxy': 'Đã đổi proxy', restore: 'Đã khôi phục', login: 'Đã đăng nhập', import: 'Đã nạp', 'delete-proxy': 'Đã xóa', fidelity: 'Đã đối chiếu', 'remove-email': 'Đã xóa', renew: 'Đã gia hạn', link: 'Đã gắn', probe: 'Đã đo' };
const ITEM_GOOD = new Set(['done', 'ok', 'logged-in', 'match', 'known-diff', 'partial']);
const ITEM_BAD = new Set(['error', 'login-failed', 'logged-out', 'gate-failed', 'mismatch', 'unknown', 'no-handler']);
function jobOutcome(j) {
  const items = j.items ?? [];
  const good = items.filter((it) => ITEM_GOOD.has(it.status)).length;
  const bad = items.filter((it) => ITEM_BAD.has(it.status)).length;
  const rest = items.length - good - bad;
  const said = typeof j.result?.summary === 'string' && j.result.summary.length <= 40 ? j.result.summary : '';
  const parts = [];
  if (said) parts.push(['', said]);
  else if (j.status === 'running' || j.status === 'queued') parts.push(['', `${good}/${items.length} xong`]);
  else {
    if (good) parts.push(['', `${JOB_DONE[j.kind] ?? 'Đã xong'} ${good}`]);
    if (rest && !good && !bad) parts.push(['', `Chưa chạy ${rest}`]);
  }
  if (bad) parts.push(['h-bad', `lỗi ${bad}`]);
  return parts.length ? parts.map(([c, t]) => (c ? `<span class="${c}">${esc(t)}</span>` : esc(t))).join('<span class="sep" aria-hidden="true">·</span>') : '';
}
const jobTargets = (j) => {
  const items = j.items ?? [];
  if (!items.length) return '';
  const more = items.length > 1 ? `<span class="h-more num">+${items.length - 1}</span>` : '';
  return `<span class="h-first" title="${esc(items.map((it) => it.label).join(', '))}">${esc(items[0].label)}</span>${more}`;
};
const HIST_FILTERS = [['all', 'Tất cả', () => true], ['running', 'Đang chạy', (j) => j.status === 'running' || j.status === 'queued'], ['done', 'Xong', (j) => j.status === 'done'], ['failed', 'Lỗi', (j) => j.status === 'failed' || j.status === 'interrupted'], ['cancelled', 'Đã hủy', (j) => j.status === 'cancelled']];
const histHay = (j) => [j.title, j.kind, JOB_DONE[j.kind], j.error, ...(j.items ?? []).map((it) => it.label)].join(' ').toLowerCase();
function renderHistory() {
  const tbody = $('#history');
  const all = [...S.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  if (!all.length) {
    $('#history-tools').hidden = true;
    tableState('history', blank('Chưa có lần chạy nào', '', 'history'));
    return;
  }
  $('#history-tools').hidden = false;
  const counts = HIST_FILTERS.map(([, , test]) => all.filter(test).length);
  if (S.hf.st !== 'all' && !counts[HIST_FILTERS.findIndex(([id]) => id === S.hf.st)]) S.hf.st = 'all';
  $('#history-filters').innerHTML = HIST_FILTERS.map(([id, text], i) => (counts[i] || id === 'all' ? `<button type="button" class="seg-btn" data-list-filter="${id}" aria-pressed="${S.hf.st === id}">${esc(text)}<span class="n">${counts[i]}</span></button>` : '')).join('');
  const test = HIST_FILTERS.find(([id]) => id === S.hf.st)[2];
  const q = S.hf.q.trim().toLowerCase();
  const list = all.filter((j) => test(j) && (!q || histHay(j).includes(q)));
  if (!list.length) {
    tableState('history', blank('Không có lần chạy nào khớp', '<button class="btn btn-sm" type="button" data-list-clear>Bỏ lọc</button>', 'search'));
    return;
  }
  tableState('history', '');
  tbody.innerHTML = list
    .map((j) => {
      const targets = jobTargets(j);
      const outcome = jobOutcome(j);
      return `<tr class="clickable" data-view-job="${esc(j.id)}" tabindex="0" aria-label="${esc(`${j.title}: mở trong dải hoạt động`)}">
        <td class="h-when cell-s">${timeTag(j.startedAt ?? j.createdAt)}</td>
        <td class="col-title"><div class="who"><div class="name-line"><span class="name-text" title="${esc(j.title)}">${esc(j.title)}</span></div>${j.error ? `<div class="sub err-text" title="${esc(j.error)}">${esc(j.error)}</div>` : ''}
          <div class="sub m">${timeTag(j.startedAt ?? j.createdAt)}<span class="sep" aria-hidden="true">·</span><span class="num">${esc(duration(j.startedAt, j.endedAt))}</span></div></div></td>
        <td class="h-targets">${targets || NIL}</td>
        <td class="h-result">${outcome || NIL}</td>
        <td class="r h-dur"><span class="num">${esc(duration(j.startedAt, j.endedAt))}</span></td>
        <td class="h-status">${pill(j.status, JOB_STATUS)}</td>
      </tr>`;
    })
    .join('');
}

const TABS = ['accounts', 'quality', 'bundles', 'history'];
/** #preview, #bundles…: a tab is reachable by its address, and the address follows the tab shown. */
const tabOfHash = () => {
  const h = decodeURIComponent(location.hash.slice(1));
  return TABS.includes(h) ? h : null;
};
// v23: the sidebar (source list) is 208 px from a window of 1600 px, an icon rail of 56 px below; the button in the toolbar flips it
// and the choice is kept. Only the attribute is set here: style.css holds the widths.
const SIDE_KEY = 'ui.side';
// An open sidebar (208 px, and the page's own 65 px of margins and scrollbar) must leave the Profile table the frame it needs so that Số, Nhóm, Tên, the IP
// and the proxy host lines are not cut: SIDE_FRAME_NEED px, measured by the sweep in ui-width (1395-1405 px windows cut 11 / 7 / 3 host lines, 1410 and
// up none). A narrower window keeps the rail, the button says why and does nothing, and a window narrowed below it collapses the sidebar by itself.
const SIDE_FRAME_NEED = 1137;
const sideCanOpen = () => window.innerWidth - 208 - 65 >= SIDE_FRAME_NEED;
function sideMode() {
  if (!sideCanOpen()) return 'rail';
  try {
    const v = localStorage.getItem(SIDE_KEY);
    if (v === 'full' || v === 'rail') return v;
  } catch { /* no storage: the window decides */ }
  return window.innerWidth >= 1600 ? 'full' : 'rail';
}
function applySide() {
  const mode = sideMode();
  document.documentElement.dataset.side = mode;
  const b = $('#btn-side');
  if (b) {
    const off = !sideCanOpen();
    b.setAttribute('aria-expanded', String(mode === 'full'));
    b.setAttribute('aria-disabled', String(off));
    const say = off ? 'Cửa sổ hẹp, không mở được' : 'Thanh bên';
    b.setAttribute('aria-label', say);
    b.title = say;
  }
  requestAnimationFrame(() => typeof fitColumns === 'function' && fitColumns());
}
function toggleSide() {
  if (!sideCanOpen()) return; // too narrow to open it
  const next = sideMode() === 'full' ? 'rail' : 'full';
  try { localStorage.setItem(SIDE_KEY, next); } catch { /* not kept */ }
  document.documentElement.classList.add('side-anim'); // only a press on the button moves the sidebar slowly
  applySide();
  if (calmMotion()) requestAnimationFrame(relayoutFrame); // reduced motion: no width transition, no transitionend to wait for
}
let shownTab = null;
function renderTabs() {
  // Another tab starts at its top: the scroll of the long Profile list would hide the head of a short page under the bar.
  if (shownTab && shownTab !== S.tab) window.scrollTo(0, 0);
  shownTab = S.tab;
  const want = `#${S.tab}`;
  const onScreen = typeof SET !== 'undefined' && SET.hash && DLG().open; // Cài đặt or Tạo profile holds the address (F5 comes back to it)
  if (!onScreen && location.hash !== want && (location.hash || S.tab !== 'accounts')) history.replaceState(null, '', S.tab === 'accounts' ? location.pathname : want);
  $$('.nav-item').forEach((t) => (t.dataset.tab === S.tab ? t.setAttribute('aria-current', 'page') : t.removeAttribute('aria-current')));
  for (const name of TABS) $(`#tab-${name}`).hidden = S.tab !== name;
  $('#page-title').textContent = $(`.nav-item[data-tab="${S.tab}"]`)?.dataset.title ?? '';
  document.body.dataset.tab = S.tab;
  // The job strip sits between the filters and the list on Profile, above the page elsewhere.
  const slot = $(S.tab === 'accounts' ? '#tray-accounts' : '#tray-top');
  if ($('#tray').parentElement !== slot) slot.append($('#tray'));
  closeMenu();
  renderTitle();
  if (S.tab === 'accounts') fitColumns();
  if (S.tab === 'quality') loadQuality();
  if (S.tab === 'bundles' && (S.bundlesStale || !S.bundles)) loadBundles();
  if (S.tab === 'history') renderHistory();
}

function renderAll() {
  renderHeader();
  renderStats();
  renderNotices();
  renderRows();
  renderRemoved();
  renderActivity();
  renderLog(true);
  renderTabs();
}

// ---- menu ----------------------------------------------------------------------

const rowByKey = (key) => allRows().find((r) => r.key === key) ?? null;

/** The ⋯ menu of a row, in this order of groups. */
const MENU_GROUPS = ['open', 'data', 'email', 'delete'];
const ACT_GROUP = {
  open: 'open', 'open-hidden': 'open', close: 'open', login: 'open', verify: 'open', create: 'open', restore: 'open', recreate: 'open', renew: 'open',
  export: 'data', 'change-proxy': 'data', check: 'data', report: 'data', score: 'data',
  'link-email': 'email', link: 'email', rename: 'email', unlink: 'email', remove: 'email',
  delete: 'delete',
};

/** Name of a row's menu, shown as the head of the bottom sheet on a phone. */
const menuHead = (text) => `<div class="mhead" title="${esc(text)}">${esc(text)}</div>`;

function openMenu(button, key) {
  if (key.startsWith('b:')) return openBundleMenu(button, key);
  const r = rowByKey(key);
  if (!r) return;
  const list = rowActions(r);
  const entry = (a) => `<button role="menuitem" type="button" class="${a.danger ? 'danger' : ''}" data-row-act="${a.act}" data-key="${esc(key)}" ${a.off ? `disabled title="${esc(a.off)}"` : a.tip ? `title="${esc(a.tip)}"` : ''}>${icon(ACT_ICON[a.act])}<span>${esc(a.menu ?? a.label)}</span></button>`;
  const rest = list.filter((a) => !a.main);
  // Groups split by a line: open / login · data · email · delete. "Xóa email…" leads its group so it never sits
  // next to "Xóa profile…".
  const groups = MENU_GROUPS.map((g) => rest.filter((a) => (ACT_GROUP[a.act] ?? 'open') === g))
    .map((g) => [...g.filter((a) => a.act === 'remove'), ...g.filter((a) => a.act !== 'remove')])
    .filter((g) => g.length);
  const menu = $('#menu');
  const p = r.p ?? r.x?.profile;
  menu.innerHTML = `${menuHead([p?.no ? `#${p.no}` : '', r.email || p?.name || ''].filter(Boolean).join(' · '))}${groups.map((g) => g.map(entry).join('')).join('<hr>')}`;
  showMenu(menu, button, key);
}

/** Menu of a saved bundle: the action that is not on the row. */
function openBundleMenu(button, key) {
  const file = key.slice(2);
  const b = S.bundles?.find((x) => x.file === file);
  if (!b) return;
  const exists = S.snap?.profiles.some((p) => p.id === b.source.id);
  const [, ...rest] = bundleActions(b, exists);
  const menu = $('#menu');
  menu.innerHTML = menuHead(`#${b.source.no} · ${b.source.name}`) + rest.map((a) => `<button role="menuitem" type="button" ${a.attr}="${esc(file)}" ${a.off ? `disabled title="${esc(a.off)}"` : a.tip ? `title="${esc(a.tip)}"` : ''}>${icon(ACT_ICON[a.act])}<span>${esc(a.menu ?? a.label)}</span></button>`).join('');
  showMenu(menu, button, key);
}

/** Very wide screens zoom the page (style.css). Returns [z, k]: z = CSS zoom of the page, k = how many of the
 *  units getBoundingClientRect reports make one screen pixel (1 or 1/z, depending on the browser's zoom model). */
function zoomUnits() {
  const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  const b = document.body;
  const ratio = b.offsetWidth ? b.getBoundingClientRect().width / b.offsetWidth : 1;
  return [z, ratio / z];
}

function showMenu(menu, button, key) {
  menu._out?.cancel(); // closing fade of the last one stops: this one is shown whole
  menu._out = null;
  menu.inert = false;
  menu.dataset.id = key;
  menu.hidden = false;
  $$('[aria-expanded="true"][data-menu]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
  button.setAttribute('aria-expanded', 'true');
  const sheet = window.matchMedia('(max-width: 720px)').matches;
  $('#scrim').hidden = !sheet;
  menu.style.left = '';
  menu.style.top = '';
  if (!sheet) {
    // Everything in screen pixels, then back to the page's own (zoomed) pixels for left / top.
    const [z, k] = zoomUnits();
    const px = (v) => v / k;
    const rect = button.getBoundingClientRect();
    const m = menu.getBoundingClientRect();
    const mw = px(m.width);
    const mh = px(m.height);
    const W = window.innerWidth;
    const H = window.innerHeight;
    const left = Math.max(8, Math.min(W - mw - 8, px(rect.right) - mw));
    const top = px(rect.bottom) + mh + 8 > H ? Math.max(8, px(rect.top) - mh - 4) : px(rect.bottom) + 4;
    menu.style.left = `${left / z}px`;
    menu.style.top = `${top / z}px`;
  }
  menuAnchor = button;
  $('button:not(:disabled)', menu)?.focus({ preventScroll: true });
}

let menuAnchor = null;
/** The row menu is open: shown and not fading out (closeMenu). */
const menuOpen = () => !$('#menu').hidden && !$('#menu')._out;
function closeMenu() {
  const menu = $('#menu');
  if (!menu.hidden && !menu._out) { // macOS: a menu opens at once and fades as it goes
    const out = cue('menuOut', menu);
    if (out) {
      menu._out = out;
      menu.inert = true; // fading out: no longer clickable or focusable (a quick second click must not run a row action)
      out.onfinish = () => { if (menu._out !== out) return; menu._out = null; menu.hidden = true; out.cancel(); };
    } else menu.hidden = true;
  }
  if (!menu._out) menu.hidden = true;
  $('#scrim').hidden = true;
  $$('[aria-expanded="true"][data-menu]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
}

function rowAction(act, key) {
  const r = rowByKey(key);
  if (!r) return;
  const id = r.p?.id;
  const ref = r.p ? (r.email ? `acc:${r.email}` : `unl:${id}`) : r.key;
  switch (act) {
    case 'open':
    case 'open-hidden':
    case 'close':
    case 'login':
    case 'verify':
    case 'export':
    case 'delete':
      return runAction(act, [id]);
    case 'show':
      return showWindow(id);
    case 'details':
      return detailsDialog(r);
    case 'score':
      return scoreDialog(r);
    case 'report':
      return showReport(id ?? r.x.profile.id);
    case 'create':
      return quickCreateDialog({ emails: [r.email] });
    case 'link-email':
      return S.vault ? linkEmailDialog({ profile: r.p }) : toast('Đang đọc kho tài khoản, thử lại sau vài giây', 'bad');
    case 'unlink':
      return vaultSimple('/api/accounts/unlink', { email: r.email }, `Đã bỏ gắn ${r.email} (profile không bị đổi)`);
    case 'rename':
      return vaultAction('rename', ref);
    case 'check':
      return actNow('fidelity', { profileIds: [id] });
    case 'change-proxy':
      return PXB.on ? changeProxyDialog(r) : toast(PXB_OFF, 'bad');
    default:
      return vaultAction(act, ref);
  }
}

// ---- dialogs ---------------------------------------------------------------------

function openDialog({ title, body, confirm, danger = false, validate, onConfirm, wide = false, viewOnly = false }) {
  const dlg = $('#dlg');
  if (dlg.open) dlg.close();
  FLAT = false; // a plain dialog is modal: it takes the element from Cài đặt (the section comes back at its close)
  document.body.classList.remove('in-section');
  inertShell(false);
  S.progressJob = null;
  // Take the element back from the Tạo profile / Cài đặt screens (views.js shell): their handlers and classes go.
  popClose();
  dlg.className = 'dialog';
  delete dlg.dataset.screen;
  dlg.onclick = dlg.onkeydown = dlg.onfocusout = dlg.oncancel = dlg.onclose = null;
  dlg.innerHTML = `
    <div class="dlg-head"><h2 id="dlg-title">${esc(title)}</h2><button class="icon-btn" type="button" data-close aria-label="Đóng">${icon('close')}</button></div>
    <div class="dlg-body">${body}</div>
    <div class="dlg-foot">${viewOnly ? '' : '<button class="btn" type="button" data-close>Hủy</button>'}<button class="btn ${viewOnly ? '' : danger ? 'btn-danger' : 'btn-primary'}" type="button" data-ok>${esc(confirm)}</button></div>`;
  onConfirm ??= async () => {};
  dlg.style.width = wide ? 'clamp(640px, 52vw, 1100px)' : ''; // follows the window
  const ok = $('[data-ok]', dlg);
  const check = () => {
    ok.disabled = validate ? !validate(dlg) : false;
  };
  dlg.oninput = check;
  dlg.onchange = check;
  check();
  $$('[data-close]', dlg).forEach((b) => (b.onclick = () => dlg.close()));
  ok.onclick = async () => {
    ok.disabled = true;
    ok.setAttribute('aria-busy', 'true');
    try {
      // A confirm that replaced this dialog with another one returns true: leave it open.
      if ((await onConfirm(dlg)) !== true) dlg.close();
    } catch {
      check();
    } finally {
      ok.removeAttribute('aria-busy');
    }
  };
  dlg.setAttribute('aria-labelledby', 'dlg-title');
  dlg.showModal();
  $('input:not([type="checkbox"]):not([type="radio"]), select', dlg)?.focus();
}

const EMAIL_RE = /^[^\s@:;,|<>()\\\/"=]+@(?:[^\s@:;,|<>()\\\/"'=.]+\.)+(?:\p{L}{2,24}|xn--[a-z0-9-]{2,})$/iu; // as src/ui/accounts.js

function checkDialog(ids, login) {
  const ps = ids.map(byId).filter(Boolean);
  const site = S.sites.find((s) => s.canLogin)?.site ?? S.sites[0]?.site ?? 'claude.ai';
  const siteOptions = S.sites.map((s) => `<option value="${esc(s.site)}"></option>`).join('');
  const rows = ps
    .map((p) => `<tr>
      <td><div class="cell-title">#${esc(p.no)} ${esc(p.name)}</div>${isOpen(p.id) ? '<div class="cell-sub">Đang mở: bỏ qua</div>' : ''}</td>
      ${login ? `<td><input class="input" type="email" data-email="${esc(p.id)}" value="${esc(p.email)}" placeholder="email đăng nhập" aria-label="Email cho ${esc(p.name)}"></td>` : ''}
    </tr>`)
    .join('');
  const note = !login ? '' : S.config.mail
    ? '<div class="note warn">Cửa sổ sẽ hiện; captcha giải tay trong 180 giây.</div>'
    : '<div class="note warn">Thiếu API key email: chỉ báo, không đăng nhập lại.</div>';
  openDialog({
    title: login ? `Đăng nhập lại · ${ps.length} profile` : `Kiểm tra đăng nhập · ${ps.length} profile`,
    confirm: login ? 'Đăng nhập lại' : 'Kiểm tra',
    wide: login,
    body: `
      <label class="field"><span>Trang</span><input class="input" id="f-site" list="f-sites" value="${esc(site)}" autocomplete="off"><datalist id="f-sites">${siteOptions}</datalist></label>
      ${note}
      <div class="table-wrap"><table class="mini"><thead><tr><th>Profile</th>${login ? '<th>Email đăng nhập</th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>
      ${login
        ? '<input type="checkbox" id="f-show" checked hidden>'
        : `<div class="with-info"><label class="check" title="Chạy ẩn thì trang web thấy màn hình 800×600, khác lúc dùng bình thường"><input type="checkbox" id="f-show"><span>Hiện cửa sổ</span></label>${info('hidden-mode', 'Chạy ẩn thì trang web thấy màn hình 800×600, khác lúc dùng bình thường.')}</div>`}`,
    validate: (dlg) => {
      const s = $('#f-site', dlg).value.trim();
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s)) return false;
      return $$('[data-email]', dlg).every((i) => !i.value.trim() || EMAIL_RE.test(i.value.trim()));
    },
    onConfirm: (dlg) => {
      const emails = {};
      $$('[data-email]', dlg).forEach((i) => (emails[i.dataset.email] = i.value.trim()));
      return act(login ? 'login' : 'verify', { profileIds: ps.map((p) => p.id), site: $('#f-site', dlg).value.trim().toLowerCase(), show: $('#f-show', dlg).checked, emails });
    },
  });
}

/** A saved bundle this machine cannot build a new profile from (S.config.needsMeasured: src/platform host trait). */
const unbuildable = (b) => Boolean(S.config?.needsMeasured && b && !b.measured);
const UNBUILDABLE_NOTE = 'Không đo fingerprint: máy này không tạo profile mới từ bản này.';

/** What the user can do about an unbuildable bundle (HTML). exists: its source profile is in the list. */
function unbuildableAdvice(b, exists) {
  const better = (S.bundles ?? []).find((x) => !x.error && x.measured && x.source.id === b.source.id);
  if (better) return `Dùng bản đã đo của profile này: ${esc(better.file)}.`;
  // A locked profile cannot be exported: do not send the owner to try.
  if (exists && gateBlocked(byId(b.source.id))) return 'Profile gốc bị khóa vì không đạt kiểm tra nên không Xuất để đo lại được: cookie vẫn nằm trong file này.';
  if (exists) return 'Đóng profile gốc rồi bấm "Xuất dữ liệu" để có bản dùng được.';
  return 'Profile gốc không còn trong danh sách: bấm Khôi phục để lấy từ thùng rác (chưa quá 30 ngày) rồi Xuất.';
}

function exportDialog(ids) {
  const ps = ids.map(byId).filter(Boolean);
  const must = Boolean(S.config.needsMeasured);
  const openNow = must ? ps.filter((p) => isOpen(p.id)) : [];
  const lone = ps.filter((p) => !p.linked).length;
  openDialog({
    title: `Xuất dữ liệu · ${ps.length} profile`,
    confirm: 'Xuất dữ liệu',
    body: `
      ${openNow.length ? `<div class="note warn">Đang mở, không xuất được: ${openNow.map((p) => `#${esc(p.no)} ${esc(p.name)}`).join(', ')}.</div>` : ''}
      ${lone ? `<div class="note">${lone} profile chưa gắn email: cookie không tự cập nhật.</div>` : ''}
      <div class="with-info"><label class="check" title="${must ? 'Bắt buộc trên máy này: bản không đo không dựng lại được profile.' : 'Giúp profile tạo lại giống hơn.'} Mở chạy ngầm một lần, khoảng 15 giây; profile đang mở thì không đo được."><input type="checkbox" id="f-measure" ${must ? 'checked disabled' : ''}><span>Đo fingerprint${must ? ' (bắt buộc)' : ''}</span></label>
      ${info('measure', `${must ? 'Bắt buộc trên máy này: bản không đo không dựng lại được profile.' : 'Giúp profile tạo lại giống hơn.'} Mở chạy ngầm một lần, khoảng 15 giây; profile đang mở thì không đo được.`)}</div>`,
    onConfirm: (dlg) => act('export', { profileIds: ps.map((p) => p.id), measure: $('#f-measure', dlg).checked }),
  });
}

// The Delete box of a server that has config.directDelete: one tick, one click, no typed names. The tick "Lưu dữ liệu trước
// khi xóa" is ON by default (owner 2026-12-07, «xoá thì mặc định là lưu dữ liệu đừng có xoá»): the box goes through retire
// unless it is unticked.
// A server without the flag still wants the typed names: deleteDialogOld below.
const DEL_LINE = { keep: 'Lưu rồi mới xóa.', lose: 'Đăng nhập sẽ mất.' };
// Owner 2026-12-07 («cho phép sử dụng proxy này»): the tick is named in the owner's words, and the line says what happens to the
// proxy either way; it is never deleted from the proxy list, only freed for other profiles or kept for the email.
const DEL_PROXY = { kept: 'Proxy giữ cho email này.', freed: 'Proxy trả về cho profile khác dùng.' };
const delLine = (dlg) => [$('#f-del-save', dlg).checked ? DEL_LINE.keep : DEL_LINE.lose, ...($('#f-del-keep', dlg) ? [$('#f-del-keep', dlg).checked ? DEL_PROXY.kept : DEL_PROXY.freed] : [])].join(' ');
function deleteDialog(ids) {
  if (!S.config?.directDelete) return deleteDialogOld(ids);
  const ps = ids.map(byId).filter(Boolean);
  if (!ps.length) return;
  // A profile whose email holds a saved proxy: the proxy is let go with the profile (owner 2026-12-06), unless this tick (off) says to keep it.
  // Only a server that knows the tick (config.keepProxy) gets it; an older one keeps the old rule and is not told.
  const holdsProxy = Boolean(S.config?.keepProxy) && ps.some((p) => S.vault?.accounts?.some((a) => a.profile?.id === p.id && a.proxy && !a.proxy.missing));
  const list = ps.map((p) => `<li><span class="del-no">#${esc(p.no)}</span> <span class="cut" data-user>${esc(String(p.name).trim() ? p.name : p.email || p.id)}</span></li>`).join('');
  openDialog({
    title: `Xóa ${ps.length} profile`,
    confirm: `Xóa ${ps.length} profile`,
    danger: true,
    body: `
      <ul class="plain del-list" tabindex="0" aria-label="Sẽ xóa">${list}</ul>
      <label class="check"><input type="checkbox" id="f-del-save" checked><span>Lưu dữ liệu trước khi xóa</span></label>
      ${holdsProxy ? '<label class="check"><input type="checkbox" id="f-del-keep"><span>Cho email này dùng tiếp proxy</span></label>' : ''}
      <p class="del-line" id="f-del-line" aria-live="polite">${DEL_LINE.keep}${holdsProxy ? ` ${DEL_PROXY.freed}` : ''}</p>`,
    // Runs at every change: the one line follows the tick.
    validate: (dlg) => {
      $('#f-del-line', dlg).textContent = delLine(dlg);
      return true;
    },
    onConfirm: (dlg) => act('delete-profiles', { profileIds: ps.map((p) => p.id), save: $('#f-del-save', dlg).checked, ...(S.config?.keepProxy ? { keepProxy: Boolean($('#f-del-keep', dlg)?.checked) } : {}) }).then((job) => followTrash(job, ps)),
  });
  $('#dlg').classList.add('del');
  const box = $('#dlg');
  box.onkeydown = (e) => { if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) e.preventDefault(); };
  $('[data-close]', box)?.focus();
}

// Real profiles only ever go through retire; "Chỉ xóa" is offered when every selected profile is a TEST one.
function deleteDialogOld(ids) {
  const ps = ids.map(byId).filter(Boolean);
  const real = ps.filter((p) => !p.isTest);
  const openOnes = ps.filter((p) => isOpen(p.id));
  // What the server asks to be typed: the exact name, or the id for a profile with no name.
  const typed = (p) => (String(p.name).trim() ? p.name : p.id);
  const confirmRows = ps
    .map((p) => p.isTest
      ? `<div class="confirm-row"><div><span class="cell-title">#${esc(p.no)} ${esc(p.name)}</span> <span class="pill test">TEST</span></div></div>`
      : `<div class="confirm-row"><div class="cell-title">#${esc(p.no)} ${esc(p.name)} <span class="pill ${p.linked ? '' : 'warn'}">${p.linked ? esc(p.email) : 'chưa gắn email'}</span></div>
          <label class="field"><span>Gõ lại ${String(p.name).trim() ? 'tên' : 'mã'}: <code>${esc(typed(p))}</code></span>
          <input class="input" data-confirm="${esc(p.id)}" autocomplete="off" spellcheck="false"></label></div>`)
    .join('');
  const noEmail = ps.some((p) => !p.linked && !p.isTest);
  const choice = !real.length;
  const saved = 'Lưu cookie, UA, proxy, fingerprint, dữ liệu trình duyệt, kiểm lại rồi mới xóa; lỗi thì không xóa.';
  const facts = [
    choice ? '' : saved,
    real.length ? `${real.length} profile thật vào thùng rác 30 ngày; localStorage/IndexedDB chỉ còn trong bản đã lưu.` : '',
    ps.some((p) => p.linked) ? 'Email và dữ liệu vẫn trong kho; bỏ hẳn thì dùng “Xóa email”.' : '',
    noEmail ? 'Chưa gắn email: bản lưu nằm ở “Dữ liệu đã xuất”.' : '',
  ].filter(Boolean);
  const modeChoice = !choice
    ? '<input type="radio" name="f-mode" value="retire" checked hidden>'
    : `<div class="radio-group">
        <label class="check"><input type="radio" name="f-mode" value="retire" checked><span>Lưu rồi xóa<small>${saved}</small></span></label>
        <label class="check"><input type="radio" name="f-mode" value="delete"><span>Chỉ xóa<small>Không lưu gì; còn trong thùng rác 30 ngày.</small></span></label>
      </div>`;
  openDialog({
    title: `Xóa ${ps.length} profile`,
    confirm: choice ? 'Xóa profile' : 'Lưu rồi xóa',
    danger: true,
    body: `
      ${facts.length ? `<ul class="plain note bad">${facts.map((x) => `<li>${x}</li>`).join('')}</ul>` : ''}
      ${openOnes.length ? `<div class="note warn">${openOnes.length} profile đang mở: đóng trước.</div>` : ''}
      ${modeChoice}
      ${confirmRows}`,
    validate: (dlg) => {
      let ok = true;
      for (const input of $$('[data-confirm]', dlg)) {
        const p = byId(input.dataset.confirm);
        const match = Boolean(p) && input.value === typed(p);
        input.classList.toggle('ok', match);
        ok &&= match;
      }
      return ok;
    },
    onConfirm: (dlg) => {
      const confirm = {};
      $$('[data-confirm]', dlg).forEach((i) => (confirm[i.dataset.confirm] = i.value));
      const mode = $('input[name="f-mode"]:checked', dlg).value;
      return act('delete', { profileIds: ps.map((p) => p.id), mode, confirm }).then(() => {
        for (const p of ps) S.selected.delete(`p:${p.id}`);
      });
    },
  });
}

function groupOptions(selected) {
  return `<option value="">Giữ nhóm của profile nguồn</option><option value="0" ${selected === '0' ? 'selected' : ''}>Chưa nhóm</option>${(S.snap?.groups ?? [])
    .map((g) => `<option value="${esc(g.id)}" ${selected === g.id ? 'selected' : ''}>${esc(g.name)}</option>`)
    .join('')}`;
}

function importDialog(file, restore) {
  const b = S.bundles?.find((x) => x.file === file);
  if (!b) return;
  const src = `#${esc(b.source.no)} ${esc(b.source.name)}`; // no bold: inside a sentence it would cut the translation
  const facts = restore && unbuildable(b)
    ? [`Chỉ lấy lại ${src} từ thùng rác (nguyên fingerprint).`, `${UNBUILDABLE_NOTE} Hết trong thùng rác thì dừng.`]
    : restore
    ? [`Lấy ${src} từ thùng rác (nguyên fingerprint).`, `Không còn thì tạo mới, sẽ khác: ${esc(recreateDiffs(b))}.`, b.cache ? 'Dữ liệu trình duyệt đã lưu được chép lại.' : '']
    : [`Tạo mới từ ${src} (${esc(b.cookieCount)} cookie, UA, proxy); sẽ khác: ${esc(recreateDiffs(b))}.`];
  openDialog({
    title: restore ? 'Khôi phục profile' : 'Tạo profile từ bản đã lưu',
    confirm: restore ? 'Khôi phục' : 'Tạo profile',
    body: `
      <ul class="plain note">${facts.filter(Boolean).map((x) => `<li>${x}</li>`).join('')}</ul>
      ${restore && !unbuildable(b) ? '<label class="check"><input type="checkbox" id="f-recreate"><span>Bỏ qua thùng rác, tạo mới</span></label>' : ''}
      ${restore && unbuildable(b) ? '' : `<div class="with-info"><label class="check" title="Tên thêm tiền tố ${esc(S.config.testPrefix)}, vào Chưa nhóm, dùng proxy thử"><input type="checkbox" id="f-test" ${restore ? '' : 'checked'}><span>Tạo dạng TEST</span></label>
      ${info('as-test', `Tên thêm tiền tố ${esc(S.config.testPrefix)}, vào Chưa nhóm, dùng proxy thử.`)}</div>
      <label class="field"><span>Tên mới (trống = tên gốc)</span><input class="input" id="f-name" maxlength="100" placeholder="${esc(b.source.name)}"></label>`}
      <label class="field"><span>Nhóm</span><select class="input" id="f-group">${groupOptions('')}</select></label>`,
    onConfirm: (dlg) =>
      act(restore ? 'restore' : 'import', {
        files: [file],
        test: Boolean($('#f-test', dlg)?.checked),
        recreate: restore ? Boolean($('#f-recreate', dlg)?.checked) : undefined,
        name: $('#f-name', dlg)?.value.trim() || undefined,
        groupId: $('#f-group', dlg).value || undefined,
      }),
  });
}

// What a recreate from saved data does not reproduce (measured 2026-11-15 and 2026-12-03). Voices differ only
// for a profile whose User-Agent is not macOS: on the two macOS-UA profiles measured they matched. canvas /
// WebGL image / audio when the data has no noise seeds; platformVersion unless the data has the source's
// uaData AND the server can write it (S.config.clientHints). b = bundle summary.
function recreateDiffs(b) {
  // plain words for the owner; the technical list (noise seeds, voices, platformVersion) stays in the README and the check report
  if (!b.seeds) return 'Dấu vết vẽ hình và âm thanh';
  if (!/Macintosh/.test(b.ua ?? '') || !(b.hints && S.config.clientHints)) return 'Vài chi tiết nhỏ';
  return 'Chỉ mã profile và ghi chú';
}

// ---- vault ---------------------------------------------------------------------------

/** What the vault was read for: when the live list no longer matches it, read again. */
const vaultKey = () => (S.snap?.profilesAt ? S.snap.profiles.map((p) => `${p.id}:${p.linked ? p.email : ''}`).join(',') : '');

let vaultTimer = null;
function scheduleVault(ms) {
  clearTimeout(vaultTimer);
  S.vaultKey = vaultKey();
  vaultTimer = setTimeout(loadVault, ms);
}

let vaultLoading = null;
async function loadVault(fresh = false) {
  if (vaultLoading) {
    scheduleVault(1000);
    return vaultLoading;
  }
  S.vaultKey = vaultKey();
  vaultLoading = (async () => {
    try {
      // The server answers from its local copy at once (stale: a newer one is being built; error: the last renewal failed).
      const r = await api(`/api/vault${fresh ? '?fresh=1' : ''}`, undefined, { timeout: 45_000 });
      S.vault = r.vault;
      S.vaultMark = { stale: Boolean(r.stale), age: r.age ?? 0, error: Boolean(r.error), mailError: Boolean(r.mailError) };
      S.vaultError = null;
      if (r.stale && (S.vaultPolls = (S.vaultPolls ?? 0) + 1) <= 8) scheduleVault(1500); // asks again for the renewed one
      else if (!r.stale) S.vaultPolls = 0;
      try {
        localStorage.setItem(SAVED_SEEN_KEY, [...S.vault.accounts, ...S.vault.unlinked].some((x) => x.bundle || x.fidelity || x.status === 'lost') ? '1' : '0');
      } catch {
        // storage off: the placeholder shows while reading, as before
      }
      // The vault reads the limit fresh (it may have been learned from a refusal since the page connected).
      if (S.config && 'limit' in S.vault) {
        S.config.planLimit = S.vault.limit;
        S.config.planLimitStated = S.vault.limitStated;
      }
    } catch (err) {
      S.vaultError = err.message;
    }
    renderStats();
    renderNotices();
    renderRows();
    renderRemoved();
    if (typeof isScreen === 'function' && isScreen('create')) updateCreate(); // emails and free proxies are now known
    if (typeof isScreen === 'function' && isScreen('settings') && SET.section === 'system' && !SET.sysDirty) renderSettings(); // Hệ thống was opened before the vault came
  })().finally(() => (vaultLoading = null));
  return vaultLoading;
}

const VERDICT = {
  match: ['Khớp hết', 'good'],
  'known-diff': ['Khác phần đã biết', 'warn'],
  partial: ['Khớp, thiếu bản gốc', 'warn'],
  mismatch: ['Lệch', 'bad'],
};

function statusCell(x, v) {
  switch (x.status) {
    case 'none':
      return '<span class="pill"><span class="dot"></span>Chưa có profile</span>';
    case 'active':
      return `<span class="pill good"><span class="dot"></span>Đang dùng</span>${x.profile?.open ? ' <span class="pill info">đang mở</span>' : ''}`;
    case 'stored': {
      const d = x.daysLeft ?? 0;
      const tone = d <= v.warnDays ? 'bad' : d <= 10 ? 'warn' : 'info';
      return `<span class="pill ${tone}"><span class="dot"></span>Trong thùng rác · còn ${esc(d.toFixed(d < 1 ? 1 : 0))} ngày</span>
        <div class="cell-sub">Xóa ${x.deletedAt ? timeTag(x.deletedAt) : '—'} · khôi phục giữ nguyên fingerprint</div>`;
    }
    case 'expired':
      return `<span class="pill bad"><span class="dot"></span>Hết hạn thùng rác</span><div class="cell-sub${unbuildable(x.bundle) ? ' err-text' : ''}">${unbuildable(x.bundle) ? UNBUILDABLE_NOTE : `Khôi phục sẽ tạo profile mới từ dữ liệu đã lưu. Sẽ khác: ${esc(recreateDiffs(x.bundle))}`}</div>`;
    default:
      return '<span class="pill bad"><span class="dot"></span>Mất profile</span><div class="cell-sub">Đã xóa, hết hạn thùng rác, không có bản gốc</div>';
  }
}

function baselineCell(x) {
  const b = x.bundle;
  if (!b) {
    if (x.status === 'none') return '<span class="muted small">—</span>';
    if (x.status === 'active') return '<span class="muted small">Chưa lưu lần nào</span>';
    return '<span class="small err-text">Không có bản gốc, không có bản sao lưu dữ liệu</span>';
  }
  const chip = (ok, text) => `<span class="pill ${ok ? 'good' : 'warn'}">${ok ? '✓' : '✗'} ${esc(text)}</span>`;
  return `<div class="small">${timeTag(Date.parse(b.exportedAt))} · ${esc(b.cookieCount)} cookie</div>
    ${b.cookiesUpdatedAt ? `<div class="cell-sub">Cookie cập nhật ${timeTag(Date.parse(b.cookiesUpdatedAt))}</div>` : ''}
    <div class="pills">${chip(b.measured, 'fingerprint')}${chip(Boolean(b.seeds), 'số nhiễu')}${chip(Boolean(b.cache), 'dữ liệu trình duyệt')}</div>`;
}

function fidelityCell(x, ref) {
  const f = x.fidelity;
  if (!f) return '';
  const [text, tone] = VERDICT[f.verdict] ?? [f.verdict, 'neutral'];
  const s = f.summary;
  return `<div class="pills"><span class="pill ${tone}"><span class="dot"></span>${esc(text)}</span></div>
    <div class="cell-sub">${esc(`${s.ok}/${s.total - s.skip} khớp${s.diff ? ` · ${s.diff} lệch` : ''}${s.known ? ` · ${s.known} khác đã biết` : ''}`)} · ${timeTag(f.at)}</div>
    ${f.gate ? `<div class="cell-sub ${f.gate.verdict === 'pass' ? '' : 'err-text'}">Kiểm tra profile dựng lại: ${f.gate.verdict === 'not-measured' ? 'chưa kiểm tra được' : `${f.gate.verdict === 'pass' ? 'đạt' : 'KHÔNG ĐẠT'} ${esc(f.gate.passed)}/${esc(f.gate.total)}`}</div>` : ''}
    <button class="link-btn" type="button" data-row-act="report" data-key="${esc(ref)}">Đối chiếu với bản gốc</button>`;
}

function vaultProxyCell(x, v) {
  const p = x.proxy;
  if (!p) return x.status === 'none' ? '<span class="muted small">Chưa có</span>' : '<span class="muted small">—</span>';
  if (p.missing) return `<span class="small err-text">Proxy #${esc(p.id)} không còn trong AdsPower</span>`;
  const over = p.used > v.proxyLimit;
  return `<span class="pill ${over ? 'bad' : p.needsChange ? 'warn' : p.test ? 'test' : ''}">#${esc(p.id)} · ${esc(p.used)}/${esc(v.proxyLimit)}</span>${over ? '<div class="cell-sub err-text">Vượt giới hạn</div>' : ''}${p.needsChange ? '<div class="cell-sub err-text">Cần đổi proxy</div>' : ''}<div class="cell-sub">${[esc(savedKind(p.type)), p.test ? 'proxy thử' : ''].filter(Boolean).join(' · ')}</div>`;
}

function mailboxLine(a) {
  const m = a.mailbox;
  if (!m) return '';
  if (!m.found) return '<div class="cell-sub err-text">Không có trong hệ thống email</div>';
  if (m.suspended) return '<div class="cell-sub err-text">Hộp thư đang bị khóa (suspended)</div>';
  if (!m.expiresAt) return `<div class="cell-sub">Hộp thư OK${m.tag ? ` · ${esc(m.tag)}` : ''}</div>`;
  const days = Math.floor((m.expiresAt - Date.now()) / 86_400_000);
  const cls = days <= 7 ? 'err-text' : '';
  return `<div class="cell-sub ${cls}">Hộp thư hết hạn ${esc(new Date(m.expiresAt).toLocaleDateString(globalThis.I18N?.locale ?? 'vi-VN'))} (còn ${esc(days)} ngày)${m.tag ? ` · ${esc(m.tag)}` : ''}</div>`;
}

/** Removing an email ends the account: a second, typed confirmation before anything is deleted. */
function removeEmailDialog(a) {
  const v = S.vault;
  if (!a) return toast('Kho tài khoản đang đọc lại: thử lại sau vài giây', 'bad');
  const p = a.profile;
  const does = [
    a.status === 'active' ? `Lưu dữ liệu rồi xóa profile ${esc([`#${p.no}`, p.name].filter(Boolean).join(' '))} (thùng rác 30 ngày).` : '',
    a.status === 'stored' ? `Profile #${esc(p.no)} để nguyên trong thùng rác.` : '',
    `Email sang “Email đã xóa”, hoàn tác được trong ${esc(v.graceDays)} ngày.`,
    `Sau đó xóa hẳn cookie, fingerprint, dữ liệu trình duyệt: không lấy lại được.`,
    a.proxy && !a.proxy.missing ? `Proxy #${esc(a.proxy.id)} cần đổi.` : '',
  ].filter(Boolean);
  openDialog({
    title: `Xóa email ${a.email}`,
    confirm: 'Xóa email',
    danger: true,
    body: `
      <ul class="plain note bad">${does.map((x) => `<li>${x}</li>`).join('')}</ul>
      <label class="field"><span>Gõ lại email: <code>${esc(a.email)}</code></span>
        <input class="input" id="f-confirm-email" autocomplete="off" spellcheck="false"></label>`,
    validate: (dlg) => {
      const input = $('#f-confirm-email', dlg);
      const match = input.value.trim().toLowerCase() === a.email;
      input.classList.toggle('ok', match);
      return match;
    },
    onConfirm: (dlg) => act('remove-email', { email: a.email, confirm: $('#f-confirm-email', dlg).value }).then(() => {
      S.selected.delete(`acc:${a.email}`);
    }),
  });
}

const SECTION = {
  settings: 'Cài đặt profile',
  cookies: 'Cookie',
  fingerprint: 'Fingerprint (đo trong trình duyệt)',
  storage: 'Dữ liệu trình duyệt',
};
const ROW_STATUS = {
  ok: ['Khớp', 'good'],
  diff: ['Lệch', 'bad'],
  known: ['Khác (đã biết)', 'warn'],
  skip: ['Không có bản gốc', 'warn'],
  info: ['Ghi chú', 'neutral'],
};

function cellValue(r, which) {
  if (r.secret) return '<span class="muted">(ẩn)</span>';
  const raw = String(r[which] ?? '');
  const v = r.field === 'proxy.proxy_type' ? protoName(raw) : raw;
  if (!v) return '<span class="muted">—</span>';
  return v.length > 90 ? `<span title="${esc(v)}">${esc(v.slice(0, 90))}…</span>` : esc(v);
}

async function showReport(id) {
  let report;
  try {
    ({ report } = await api(`/api/fidelity/${encodeURIComponent(id)}`));
  } catch (err) {
    toast(err.message, 'bad');
    return;
  }
  const s = report.summary;
  const [text, tone] = VERDICT[report.verdict] ?? [report.verdict, 'neutral'];
  const headline = {
    match: `Khớp ${s.ok}/${s.total - s.skip} trường với bản gốc.`,
    'known-diff': `Khớp ${s.ok}/${s.total - s.skip}. ${s.known} trường khác vì profile được tạo lại.`,
    partial: `Khớp ${s.ok}/${s.total - s.skip}; ${s.skip} mục không có bản gốc để so.`,
    mismatch: `LỆCH ${s.diff} trường so với bản gốc. Xem các dòng đỏ trước khi dùng tài khoản này.`,
  }[report.verdict];
  const sections = Object.keys(SECTION)
    .map((sec) => {
      const rows = report.rows.filter((r) => r.section === sec);
      if (!rows.length) return '';
      return `<tbody data-section="${sec}">
        <tr class="sec-row"><th colspan="4">${esc(SECTION[sec])}</th></tr>
        ${rows
          .map((r) => {
            const [st, stTone] = ROW_STATUS[r.status] ?? [r.status, 'neutral'];
            return `<tr class="r-${r.status}">
              <td>${esc(r.label)}${r.note ? `<div class="cell-sub">${esc(r.note)}</div>` : ''}</td>
              <td class="mono">${cellValue(r, 'expected')}</td>
              <td class="mono">${cellValue(r, 'actual')}</td>
              <td><span class="pill ${stTone}">${esc(st)}</span></td>
            </tr>`;
          })
          .join('')}
      </tbody>`;
    })
    .join('');
  const g = report.gate;
  const gateTable = !g ? '' : `
      <div class="note ${g.verdict === 'pass' ? '' : 'warn'}"><strong>Kiểm tra profile dựng lại:</strong> ${esc({ pass: `đạt ${g.passed}/${g.total}`, fail: `KHÔNG ĐẠT, đạt ${g.passed}/${g.total}` }[g.verdict] ?? `chưa kiểm tra được (${g.error})`)}. </div>
      ${g.checks.length ? `<details ${g.verdict === 'fail' ? 'open' : ''}><summary class="small">Từng mục kiểm tra</summary><div class="table-wrap"><table class="mini"><thead><tr><th>Mục</th><th>Kết quả</th></tr></thead><tbody>${g.checks
        .map((c) => `<tr><td>${esc(c.id)}${c.detail ? `<div class="cell-sub">${esc(c.detail)}</div>` : ''}</td><td><span class="pill ${c.ok ? 'good' : c.enforced ? 'bad' : 'warn'}">${c.ok ? 'đạt' : c.enforced ? 'trượt' : 'chỉ báo'}</span></td></tr>`)
        .join('')}</tbody></table></div></details>` : ''}`;
  openDialog({
    title: report.name ? `Phiếu đối chiếu · ${report.name}` : 'Phiếu đối chiếu',
    confirm: 'Đóng',
    viewOnly: true,
    wide: true,
    body: `
      <div class="note ${tone === 'good' ? '' : tone}"><span class="pill ${tone}"><span class="dot"></span>${esc(text)}</span> ${esc(headline)}</div>
      <div class="cell-sub">Profile ${esc(report.profileId)}${report.recreated ? ` (tạo lại từ ${esc(report.sourceId)})` : ''} · lưu ${esc(fullTime(Date.parse(report.exportedAt)))} · đối chiếu ${esc(fullTime(report.at))}</div>
      ${gateTable}
      <label class="check small"><input type="checkbox" id="f-only-diff" ${s.diff || s.known ? 'checked' : ''}><span>Chỉ hiện chỗ không khớp</span></label>
      <div class="table-wrap"><table class="mini report"><thead><tr><th>Trường</th><th>Bản gốc</th><th>Bây giờ</th><th>Kết quả</th></tr></thead>${sections}</table></div>`,
  });
  const dlg = $('#dlg');
  const apply = () => dlg.querySelector('table.report').classList.toggle('only-diff', $('#f-only-diff', dlg).checked);
  $('#f-only-diff', dlg).onchange = apply;
  apply();
}

/** "acc:<email>" -> account row, "unl:<profile id>" -> unlinked row. */
function vaultItem(ref) {
  const v = S.vault;
  if (!v || !ref) return null;
  const [kind, ...rest] = ref.split(':');
  const key = rest.join(':');
  return kind === 'acc' ? v.accounts.find((a) => a.email === key) ?? null : v.unlinked.find((u) => u.profile.id === key) ?? null;
}

function recreateDialog(x) {
  const label = `#${x.profile.no} ${x.email ?? x.profile.name}`;
  if (unbuildable(x.bundle)) {
    return openDialog({
      title: `Khôi phục ${label}`,
      confirm: 'Đóng',
      viewOnly: true,
      body: `<dl class="kv-card"><div><dt>Trạng thái</dt><dd>Chưa tạo gì</dd></div><div><dt>Lý do</dt><dd>Bản lưu chưa đo fingerprint</dd></div><div><dt>Cookie</dt><dd class="mono">data/bundles/${esc(x.bundle.file)}</dd></div></dl>`,
    });
  }
  openDialog({
    title: `Khôi phục ${label}`,
    confirm: 'Tạo lại',
    body: `<dl class="kv-card">
      <div><dt>Cách làm</dt><dd>Tạo profile mới</dd></div>
      <div><dt>Từ bản lưu</dt><dd>${esc(fullTime(Date.parse(x.bundle.exportedAt)))}</dd></div>
      <div><dt>Sẽ khác</dt><dd>${esc(recreateDiffs(x.bundle))}</dd></div>
      <div><dt>Giữ lại</dt><dd>${x.bundle.cache ? 'Cookie, proxy, dữ liệu trình duyệt' : 'Cookie, proxy, trình duyệt'}</dd></div>
      <div><dt>Sau đó</dt><dd>Tự đối chiếu</dd></div></dl>`,
    onConfirm: () => act('restore', { files: [x.bundle.file], allowRecreate: true, verify: true }),
  });
}

function renewDialog(items) {
  openDialog({
    title: `Gia hạn thùng rác · ${items.length} profile`,
    confirm: 'Gia hạn thùng rác',
    body: `
      <ul class="plain note warn">
        <li>Khôi phục, lưu dữ liệu rồi xóa lại: 30 ngày mới.</li>
        <li>Cần 1 chỗ trống trong lúc chạy.</li>
        <li>Lưu lỗi thì dừng, profile nằm lại AdsPower.</li>
      </ul>
      <ul class="plain">${items.map((x) => `<li>#${esc(x.profile.no)} ${esc(x.email ?? x.profile.name)} · còn ${esc(x.daysLeft)} ngày</li>`).join('')}</ul>`,
    onConfirm: () => act('renew', { profileIds: items.map((x) => x.profile.id) }),
  });
}

/** Cài đặt lives in views.js (openSettings): Proxy · Cấu hình profile · Hệ thống. */
const settingsDialog = (section = 'proxy') => openSettings(section, false);

function addEmailsDialog() {
  openDialog({
    title: 'Thêm email vào kho',
    confirm: 'Thêm vào kho',
    wide: true,
    body: `
      <div class="field"><div class="with-info"><label class="field-label" for="f-mb-q">Chọn từ hệ thống email</label>${info('add', 'Email trùng tên một profile sẽ tự gắn.')}</div>
        <input class="input" id="f-mb-q" type="search" placeholder="Lọc theo email, tag, category…" autocomplete="off">
      </div>
      <div class="q2-under mb-warn" id="f-mb-warn" role="status"></div>
      <div class="table-wrap mb-wrap"><table class="mini"><thead><tr><th><input type="checkbox" id="f-mb-all" aria-label="Chọn tất cả email đang hiện"></th><th>Email</th><th data-i18n="ngày hết hạn">Hết hạn</th><th>Tag / category</th></tr></thead><tbody id="f-mb-list"><tr><td colspan="4">${skeleton('Đang đọc hộp thư', 3, 'row')}</td></tr></tbody></table></div>
      <label class="field"><span>Hoặc dán email</span>
        <textarea class="input textarea" id="f-paste" rows="5" spellcheck="false" placeholder="a@example.com&#10;b@example.com"></textarea></label>
      <div class="cell-sub" id="f-add-count"></div>`,
    validate: (dlg) => {
      const n = $$('[data-mb]:checked', dlg).length + $('#f-paste', dlg).value.split(/[\s,;]+/).filter((x) => x.includes('@')).length;
      $('#f-add-count', dlg).textContent = n ? `Thêm ${n} email` : '';
      return n > 0;
    },
    onConfirm: async (dlg) => {
      const emails = [...$$('[data-mb]:checked', dlg).map((i) => i.dataset.mb), ...$('#f-paste', dlg).value.split(/[\s,;]+/).filter((x) => x.includes('@'))];
      try {
        const r = await api('/api/accounts/add', { emails });
        const parts = [`Thêm ${r.added} email`];
        if (r.linked.length) parts.push(`tự gắn ${r.linked.length}`);
        if (r.existing.length) parts.push(`${r.existing.length} đã có`);
        if (r.invalid.length) parts.push(`${r.invalid.length} không hợp lệ: ${r.invalid.slice(0, 3).join(', ')}`);
        if (r.notInMail?.length) parts.push(`${r.notInMail.length} không có trong hệ thống email: ${r.notInMail.slice(0, 3).join(', ')}${r.notInMail.length > 3 ? '…' : ''}`);
        toast(parts.join(' · '), r.invalid.length || r.notInMail?.length ? 'bad' : '');
        loadVault();
      } catch (err) {
        toast(err.message, 'bad');
        throw err;
      }
    },
  });
  const dlg = $('#dlg');
  let boxes = null;
  let down = false;
  const warnBox = () => {
    $('#f-mb-warn', dlg).innerHTML = down && boxes ? '<span class="err-text">Email không trả lời</span> <button class="link-btn" type="button" id="f-mb-again">Đọc lại</button>' : '';
  };
  const draw = () => {
    warnBox();
    if (!boxes) {
      $('#f-mb-list', dlg).innerHTML = down ? '<tr><td colspan="4" class="err-text">Email không trả lời <button class="link-btn" type="button" id="f-mb-again">Đọc lại</button></td></tr>' : '';
      return;
    }
    const q = $('#f-mb-q', dlg).value.trim().toLowerCase();
    const shown = boxes.filter((m) => !q || [m.email, m.tag, m.category, m.note].some((x) => String(x ?? '').toLowerCase().includes(q)));
    $('#f-mb-list', dlg).innerHTML = shown.length
      ? shown
          .map((m) => `<tr class="${m.inVault ? 'muted' : ''}">
          <td><input type="checkbox" data-mb="${esc(m.email)}" ${m.inVault ? 'disabled' : ''} aria-label="Chọn ${esc(m.email)}"></td>
          <td>${esc(m.email)}${m.inVault ? ' <span class="pill">đã trong kho</span>' : ''}${m.suspended ? ' <span class="pill bad">khóa</span>' : ''}</td>
          <td>${m.expiresAt ? esc(new Date(m.expiresAt).toLocaleDateString(globalThis.I18N?.locale ?? 'vi-VN')) : '—'}</td>
          <td class="small">${esc([m.tag, m.category].filter(Boolean).join(' · ') || '—')}</td>
        </tr>`)
          .join('')
      : down && !boxes.length ? '<tr><td colspan="4" class="err-text">Email không trả lời <button class="link-btn" type="button" id="f-mb-again">Đọc lại</button></td></tr>' : '<tr><td colspan="4" class="muted">Không có hộp thư nào khớp</td></tr>';
  };
  // A failed renewal (r.error) or a failed read keeps the rows already shown and says so; it never shows "no mailboxes".
  const read = (fresh) => api(`/api/mailboxes${fresh ? '?fresh=1' : ''}`)
    .then((r) => {
      boxes = r.mailboxes.sort((a, b) => Number(a.inVault) - Number(b.inVault) || a.email.localeCompare(b.email));
      down = Boolean(r.error);
    }, () => { down = true; })
    .finally(draw);
  read(false);
  const again = (e) => { if (e.target.id === 'f-mb-again') read(true); };
  $('#f-mb-warn', dlg).addEventListener('click', again);
  $('#f-mb-list', dlg).addEventListener('click', again);
  $('#f-mb-q', dlg).addEventListener('input', draw);
  $('#f-mb-all', dlg).addEventListener('change', (e) => {
    $$('[data-mb]:not(:disabled)', dlg).forEach((i) => (i.checked = e.target.checked));
    dlg.dispatchEvent(new Event('change'));
  });
}

const LOGIN_SITE = () => S.sites.find((x) => x.canLogin)?.site ?? 'claude.ai';
function loginAfterBox() {
  return `<label class="check" title="Đã đăng nhập sẵn thì chỉ ghi nhận. Mất đăng nhập mới đăng nhập lại: cửa sổ hiện, captcha giải tay trong 180 giây."><input type="checkbox" id="f-then-login" checked><span>Kiểm đăng nhập sau khi gắn<small>Chỉ đăng nhập nếu đang mất; cửa sổ hiện, captcha giải tay 180 giây.</small></span></label>`;
}

function linkPreview(profile, email) {
  if (!profile || !email) return '';
  if (/^test/i.test(email)) email = `TEST${email.slice(4)}`; // same rule as profileNameFor (accounts.js)
  const same = profile.name === email;
  return same
    ? '<div class="note">Chỉ gắn, không đổi tên.</div>'
    : `<div class="note warn"><strong>Đổi tên:</strong> <code>${esc(profile.name || `#${profile.no}`)}</code> → <code>${esc(email)}</code></div>`;
}

/** From an email: pick a current profile that no email claims. */
function linkDialog(a) {
  const choices = S.vault.unlinked.filter((u) => u.status === 'active');
  if (!choices.length) {
    toast('Không có profile nào đang có mà chưa gắn email', 'bad');
    return;
  }
  openDialog({
    title: `Gắn profile cho ${a.email}`,
    confirm: 'Gắn, đổi tên',
    body: `
      <label class="field"><span>Profile</span><select class="input" id="f-prof">${choices
        .map((u) => `<option value="${esc(u.profile.id)}">#${esc(u.profile.no)} ${esc(u.profile.name)}${u.isTest ? ' (TEST)' : ''}</option>`)
        .join('')}</select></label>
      <div id="f-preview"></div>
      ${loginAfterBox()}`,
    validate: (dlg) => {
      const u = choices.find((x) => x.profile.id === $('#f-prof', dlg).value);
      $('#f-preview', dlg).innerHTML = linkPreview(u?.profile, a.email);
      return Boolean(u);
    },
    onConfirm: (dlg) => act('link', { email: a.email, profileId: $('#f-prof', dlg).value, thenLogin: $('#f-then-login', dlg).checked, site: LOGIN_SITE() }).then(() => setTimeout(loadVault, 2500)),
  });
}

/** From a profile: pick an email that has no profile yet. */
function linkEmailDialog(u) {
  const choices = S.vault.accounts.filter((a) => a.status === 'none');
  if (!choices.length) {
    toast('Không có email nào chưa có profile. Thêm email trước.', 'bad');
    return;
  }
  openDialog({
    title: `Gắn email cho #${u.profile.no} ${u.profile.name}`,
    confirm: 'Gắn, đổi tên',
    body: `
      <label class="field"><span>Email</span><select class="input" id="f-email">${choices.map((a) => `<option value="${esc(a.email)}">${esc(a.email)}</option>`).join('')}</select></label>
      <div id="f-preview"></div>
      ${loginAfterBox()}`,
    validate: (dlg) => {
      $('#f-preview', dlg).innerHTML = linkPreview(u.profile, $('#f-email', dlg).value);
      return Boolean($('#f-email', dlg).value);
    },
    onConfirm: (dlg) => act('link', { email: $('#f-email', dlg).value, profileId: u.profile.id, thenLogin: $('#f-then-login', dlg).checked, site: LOGIN_SITE() }).then(() => setTimeout(loadVault, 2500)),
  });
}

// ---- Chrome kernels --------------------------------------------------------------------
// The server reads, validates and saves the ratio (src/browser/adspower/). New profiles follow it; restoring a
// profile always keeps its own version, so no version can be picked on that path here.
// Counts cover only profiles linked to the vault's (non-TEST) email accounts.

function kernelRows(k, rows) {
  const total = rows.reduce((n, r) => n + (Number(r.weight) || 0), 0);
  const n = k.profiles.length;
  return rows
    .map((r, i) => {
      const info = k.kernels.find((x) => x.version === r.version);
      const actual = k.spread[r.version] ?? 0;
      const target = total ? Math.round(((Number(r.weight) || 0) / total) * 100) : 0;
      return `<tr>
        <td><strong>Chrome ${esc(r.version)}</strong>${r.isNew ? ' <span class="pill info">mới</span>' : ''}</td>
        <td>${info?.downloaded ? '<span class="pill good">đã tải</span>' : '<span class="pill bad">chưa tải</span>'}</td>
        <td><input class="input weight" type="number" min="0" max="100" step="1" data-k-weight="${i}" value="${esc(r.weight ?? '')}" placeholder="bắt buộc" aria-label="Tỉ lệ cho Chrome ${esc(r.version)}"></td>
        <td class="num" data-k-target="${i}">${target}%</td>
        <td class="num">${n ? `${actual} (${Math.round((actual / n) * 100)}%)` : '—'}</td>
        <td><button class="icon-btn" type="button" data-k-remove="${i}" aria-label="Bỏ Chrome ${esc(r.version)}" title="Bỏ">${icon('close')}</button></td>
      </tr>`;
    })
    .join('');
}

async function kernelsDialog() {
  let k;
  try {
    k = (await api('/api/kernels')).kernels;
  } catch (err) {
    toast(err.message, 'bad');
    return;
  }
  const rows = k.settings.versions.map((v) => ({ version: v.version, weight: v.weight }));
  const others = () => Object.entries(k.spread).filter(([ver]) => ver !== '?' && !rows.some((r) => r.version === ver));
  const addOptions = () =>
    k.kernels
      .filter((x) => !rows.some((r) => r.version === x.version))
      .map((x) => `<option value="${esc(x.version)}">Chrome ${esc(x.version)}${x.downloaded ? '' : ' (chưa tải)'}</option>`)
      .join('');
  openDialog({
    title: 'Phiên bản Chrome',
    confirm: 'Lưu tỉ lệ',
    wide: true,
    body: `
      ${more('k-how', 'Cách chia', `Mỗi profile mới lấy ngẫu nhiên một bản còn thiếu so với tỉ lệ (0 = không dùng). Khôi phục giữ bản cũ.${k.chances?.length ? ` Lần tạo tới: ${k.chances.map((c) => `Chrome ${esc(c.version)} ${esc(c.pct)}%`).join(' · ')}.` : ''}`)}
      <div class="table-wrap"><table class="mini"><thead><tr><th>Bản</th><th>Trên máy</th><th>Tỉ lệ</th><th>Mục tiêu</th><th>Thực tế</th><th></th></tr></thead>
        <tbody id="k-rows">${kernelRows(k, rows)}</tbody></table></div>
      <div class="add-row"><select class="input" id="k-add" aria-label="Bản Chrome để thêm">${addOptions()}</select><button class="btn" type="button" id="k-add-btn">${icon('plus')}Thêm bản</button></div>
      <h3 class="sub-head">Phân bố hiện tại (${k.profiles.length} profile)</h3>
      ${k.profiles.length ? '' : '<div class="cell-sub">Chưa có profile.</div>'}
      <div id="k-others"></div>
      ${k.mismatched.length ? `<div class="note bad"><strong>${k.mismatched.length} profile lệch UA và nhân:</strong> ${k.mismatched.map((p) => `#${esc(p.no)} (UA ${esc(p.ua)}, nhân ${esc(p.engine)})`).join(', ')}</div>` : ''}`,
    validate: (dlg) => {
      $$('[data-k-weight]', dlg).forEach((i) => (rows[Number(i.dataset.kWeight)].weight = i.value === '' ? '' : Number(i.value)));
      const total = rows.reduce((n, r) => n + (Number(r.weight) || 0), 0);
      $$('[data-k-target]', dlg).forEach((c) => (c.textContent = `${total ? Math.round(((Number(rows[Number(c.dataset.kTarget)].weight) || 0) / total) * 100) : 0}%`));
      return rows.length > 0 && rows.every((r) => Number.isInteger(r.weight) && r.weight >= 0) && rows.some((r) => r.weight > 0);
    },
    onConfirm: async () => {
      try {
        await api('/api/kernels', { versions: rows.map((r) => ({ version: r.version, weight: r.weight })) }, { timeout: 15_000 });
        toast('Đã lưu tỉ lệ');
      } catch (err) {
        toast(err.message, 'bad');
        throw err;
      }
    },
  });
  const dlg = $('#dlg');
  const redraw = () => {
    $('#k-rows', dlg).innerHTML = kernelRows(k, rows);
    $('#k-add', dlg).innerHTML = addOptions();
    $('#k-add-btn', dlg).disabled = !$('#k-add', dlg).options.length;
    const o = others();
    $('#k-others', dlg).innerHTML = o.length ? `<div class="cell-sub">Ngoài tỉ lệ: ${o.map(([ver, c]) => `Chrome ${esc(ver)}: ${c}`).join(', ')}</div>` : '';
    dlg.dispatchEvent(new Event('change'));
  };
  redraw();
  // onclick, not addEventListener: the dialog element is reused, and a listener left on it would act on old rows.
  dlg.onclick = (e) => {
    const rm = e.target.closest('[data-k-remove]');
    if (rm) {
      rows.splice(Number(rm.dataset.kRemove), 1);
      redraw();
    }
    if (e.target.id === 'k-add-btn') {
      const ver = $('#k-add', dlg).value;
      if (ver && !rows.some((r) => r.version === ver)) {
        rows.push({ version: ver, weight: '', isNew: true });
        redraw();
        $(`[data-k-weight="${rows.length - 1}"]`, dlg)?.focus();
      }
    }
  };
}

async function vaultSimple(path, body, okText) {
  try {
    await api(path, body);
    toast(okText);
    loadVault();
  } catch (err) {
    toast(err.message, 'bad');
  }
}

function vaultAction(kind, ref) {
  const v = S.vault;
  if (!v && !['add', 'kernels', 'reload'].includes(kind)) return toast('Đang đọc kho tài khoản, thử lại sau vài giây', 'bad');
  const x = vaultItem(ref);
  const pid = x?.profile?.id;
  switch (kind) {
    case 'add': return addEmailsDialog();
    case 'settings': return settingsDialog('system'); // "Nhập khóa": the email API key is in Hệ thống
    case 'kernels': return kernelsDialog();
    case 'plan-limit': return settingsDialog('system');
    case 'reload': return loadVault(true);
    case 'login': return runAction('login', [pid]);
    case 'link': return linkDialog(x);
    case 'rename': return act('link', { email: x.email, profileId: pid }).catch(() => {});
    case 'unlink': return vaultSimple('/api/accounts/unlink', { email: x.email }, `Đã bỏ gắn ${x.email} (profile không bị đổi)`);
    case 'remove': return removeEmailDialog(x);
    case 'restore-email': {
      const email = ref.slice(3);
      return vaultSimple('/api/accounts/restore', { email }, `Đã đưa ${email} trở lại kho`);
    }
    case 'proxy-changed': {
      const proxyId = ref.slice(3);
      return openDialog({
        title: `Proxy #${proxyId} đã đổi?`,
        confirm: 'Đã đổi',
        body: `<div class="note">Đã đổi trong AdsPower chưa?</div>`,
        onConfirm: () => api('/api/accounts/proxy-changed', { proxyId }).then(() => {
          toast(`Đã bỏ dấu proxy #${proxyId}`);
          loadVault();
        }, (err) => {
          toast(err.message, 'bad');
          throw err;
        }),
      });
    }
    case 'restore': return restoreRows([{ x }]);
    case 'renew': return renewDialog([x]);
    case 'renew-soon':
      return renewDialog([...v.accounts, ...v.unlinked].filter((y) => y.status === 'stored' && canRenew(y) && (S.showTest || !y.isTest) && (y.daysLeft ?? 0) <= v.warnDays));
    case 'recreate': return recreateDialog(x);
  }
}

/**
 * Restore from the AdsPower bin: one row or many, ONE job, one at a time (server: restore / restore-bin). Refused up front
 * when there are fewer free slots than rows; a saved copy of the data folder and "no copy" are never mixed in one go; the
 * rows that lose the login (deleted without saving data) are confirmed once, in six words.
 */
function restoreRows(rows) {
  const list = rows.filter((r) => r.x?.status === 'stored' || r.x?.profile?.id);
  if (!list.length) return;
  const withBundle = list.filter((r) => r.x.bundle);
  if (withBundle.length && withBundle.length < list.length) return toast('Chọn cùng loại: có bản lưu hoặc không', 'bad');
  // The same test the row's flag uses: will the data folder be copied back? Not copied = the login is lost.
  const lost = list.filter((r) => !willCopyBack(r.x)).length;
  const free = S.vault ? freeSlots(S.vault.limit, S.vault.used) : Infinity;
  if (list.length > free) return toast(`Chỉ còn ${Math.max(0, free)} chỗ trống`, 'bad');
  const start = () => (withBundle.length
    ? act('restore', { files: [...new Set(list.map((r) => r.x.bundle.file))], verify: true })
    : act('restore-bin', { profileIds: list.map((r) => r.x.profile.id) }));
  if (list.length === 1 && !lost) return start().catch(() => {});
  openDialog({
    title: list.length === 1 ? 'Khôi phục profile' : `Khôi phục ${list.length} profile`,
    confirm: 'Khôi phục',
    body: lost ? `<div class="note warn">${lost === list.length ? 'Mất đăng nhập, vẫn khôi phục?' : `${lost}/${list.length} mất đăng nhập, vẫn khôi phục?`}</div>` : `<div class="note">Khôi phục ${list.length} profile?</div>`,
    onConfirm: () => start().catch(() => {}),
  });
}

/** "Xóa khỏi danh sách" (owner 2026-12-08): AdsPower lets no outside program empty its bin, so this only takes the
 *  rows off the dashboard; AdsPower keeps them until their 30 days end. The owner types CONFIRM first. */
function hideTrashRows(rows) {
  const ids = rows.map((r) => r.x?.profile?.id).filter(Boolean);
  if (!ids.length) return;
  const emails = rows.filter((r) => r.email).length;
  openDialog({
    title: `Xóa ${ids.length} profile khỏi danh sách`,
    confirm: 'Xóa khỏi danh sách',
    danger: true,
    body: `<div class="note warn">Không khôi phục từ dashboard được nữa.${emails ? ` ${emails} email đi kèm cũng bị xóa (khôi phục được trong 7 ngày).` : ''}</div>
      <p class="hint">AdsPower vẫn giữ trong thùng rác đến hết 30 ngày.</p>
      <label class="field"><span>Gõ CONFIRM để xác nhận</span><input class="input" id="f-hide-confirm" type="text" autocomplete="off" spellcheck="false"></label>`,
    validate: (dlg) => $('#f-hide-confirm', dlg).value.trim() === 'CONFIRM',
    // Gone from the list at once (owner 2026-12-08, «cứ xoá đại đi»); the server saves it behind, a refusal brings the rows back
    onConfirm: (dlg) => {
      const confirm = $('#f-hide-confirm', dlg).value.trim();
      for (const id of ids) S.hiding.add(id);
      for (const r of rows) S.selected.delete(r.key);
      renderRows();
      toast(`Đã xóa ${ids.length} profile khỏi danh sách`);
      api('/api/trash/hide', { profileIds: ids, confirm })
        .then(() => loadVault()) // kept in S.hiding: a vault read a moment old would bring the rows back
        .catch((err) => {
          toast(err.message, 'bad');
          for (const id of ids) S.hiding.delete(id);
          renderRows();
        });
    },
  });
}

// ---- actions dispatch ----------------------------------------------------------------

const actNow = (name, body) => act(name, body).catch(() => {});

function runAction(kind, ids) {
  ids = ids.filter((id) => byId(id));
  if (!ids.length) return;
  switch (kind) {
    case 'open': return act('open', { profileIds: ids, show: true }).catch(() => {});
    case 'open-hidden': return act('open', { profileIds: ids, show: false }).catch(() => {});
    case 'close': return act('close', { profileIds: ids }).catch(() => {});
    case 'login': return checkDialog(ids, true);
    case 'verify': return checkDialog(ids, false);
    case 'export': return exportDialog(ids);
    case 'delete': return deleteDialog(ids);
  }
}

// ---- toasts ------------------------------------------------------------------------

function toast(msg, tone = '') {
  const el = document.createElement('div');
  el.className = `toast ${tone}`;
  el.setAttribute('role', tone === 'bad' ? 'alert' : 'status');
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => {
    const out = cue('fadeOut', el);
    if (out) out.onfinish = () => el.remove(); else el.remove();
  }, tone === 'bad' ? 8000 : 4000);
}

// ---- motion (owner 2026-12-10, «hiệu ứng nào cũng không ổn nên làm lại đi»; the spec is at the --m-* tokens in style.css) ----
/** The same numbers as the --m-* tokens in style.css. */
const MOTION = { fast: 120, base: 180, slow: 240, ease: 'cubic-bezier(0.25, 0.1, 0.25, 1)', out: 'cubic-bezier(0.2, 0.8, 0.2, 1)', in: 'cubic-bezier(0.4, 0, 1, 1)', spring: 'cubic-bezier(0.32, 0.72, 0, 1)' };
const calmMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** One Web Animation; none when the viewer asked for less motion (the caller then just does the end state). */
function motion(el, frames, ms = MOTION.base, easing = MOTION.out, more = {}) {
  if (!el?.animate || calmMotion()) return null;
  return el.animate(frames, { duration: ms, easing, ...more });
}
/** Leaving cues (entering ones are CSS, style.css «Motion»): a toast and a menu fade as they go. */
const CUES = {
  fadeOut: [[{ opacity: 1 }, { opacity: 0 }], MOTION.fast, MOTION.in],
  menuOut: [[{ opacity: 1 }, { opacity: 0 }], MOTION.fast, MOTION.in],
};
function cue(name, el) {
  const c = CUES[name];
  return c ? motion(el, c[0], c[1], c[2], { fill: 'forwards' }) : null;
}

// ---- events --------------------------------------------------------------------------

/** "Lọc" (<= 1600 px): group and TEST- folded into one button; its number says how many are in use. */
function setFilterMore(open) {
  const box = $('#filter-more');
  if (box.classList.contains('open') === open) return;
  box.classList.toggle('open', open);
  $('#btn-filter').setAttribute('aria-expanded', String(open));
  if (open) $('#group', box).focus({ preventScroll: true });
}
function renderFilterCount() {
  const n = (S.group ? 1 : 0) + (S.showTest ? 1 : 0);
  const el = $('#filter-n');
  el.hidden = !n;
  el.textContent = n || '';
  $('#btn-filter').setAttribute('aria-label', n ? `Lọc: ${n} đang dùng` : 'Lọc');
}

function setFilter(id) {
  S.filter = id;
  S.tab = 'accounts';
  renderTabs();
  renderRows();
}

// A triple click in a table row selects only the text it landed on. WebKit (the Mac app) selects the whole block up to
// the start of the next row, and paints that run as a blue bar across the cell under the line (owner 2026-12-08).
document.addEventListener('mousedown', (e) => {
  if (e.detail < 3 || e.button !== 0) return;
  const cell = e.target.closest?.('#rows td');
  if (!cell || e.target.closest('input, textarea, select, [contenteditable]')) return;
  e.preventDefault();
  const range = document.createRange();
  range.selectNodeContents(e.target.closest('span, a, button, b, strong, small') ?? cell);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
});

document.addEventListener('click', (e) => {
  let t = e.target.closest('button, [data-view-job], input[type="checkbox"]');
  if (!e.target.closest('#menu') && !e.target.closest('[data-menu]')) closeMenu();
  // The warnings chip opens a small card: a click elsewhere closes it.
  const notes = $('#notices details[open]');
  if (notes && !notes.contains(e.target)) notes.open = false;
  if (!e.target.closest('#filter-more') && !e.target.closest('#btn-filter')) setFilterMore(false);
  if (!t) return;
  const d = t.dataset;

  if (d.tab) {
    const go = () => {
      if (isScreen('settings')) DLG().close(); // Cài đặt is a section: another section of the sidebar leaves it
      S.tab = d.tab;
      renderTabs();
    };
    if (isScreen('settings')) leaveSettings(go);
    else go();
  } else if (t.id === 'btn-side') {
    toggleSide();
  } else if ('retry' in d) { // the short error line of Chất lượng / Dữ liệu: read again
    if (S.tab === 'quality') loadQuality();
    else loadBundles();
  } else if (d.filter || d.filterJump) {
    setFilter(d.filter || d.filterJump);
  } else if ('clearFilter' in d) {
    S.q = '';
    S.group = '';
    $('#q').value = '';
    $('#group').value = '';
    renderFilterCount();
    setFilter('all');
  } else if (d.rmk) {
    openRemark(d.rmk);
  } else if (d.cell) {
    // No Số column on a narrow screen: there a press on the name stays the way into the details.
    if (d.cell.startsWith('name:') && d.key && window.matchMedia('(max-width: 860px)').matches) rowAction('details', d.key);
    else openCell(d.cell);
  } else if (d.sort) {
    const same = S.sort?.key === d.sort;
    S.sort = { key: d.sort, dir: same && S.sort.dir === 'asc' ? 'desc' : 'asc' };
    renderRows();
  } else if (d.select) {
    const any = S.selected.size > 0;
    if (t.checked) S.selected.add(d.select);
    else S.selected.delete(d.select);
    tickRow(any);
  } else if (t.id === 'check-all') {
    for (const r of filteredRows().filter(selectable)) {
      if (t.checked) S.selected.add(r.key);
      else S.selected.delete(r.key);
    }
    renderRows();
  } else if (d.rowAct) {
    closeMenu();
    rowAction(d.rowAct, d.key);
  } else if (d.vault) {
    closeMenu();
    vaultAction(d.vault, d.ref);
  } else if (d.scoreRecord) {
    qualityDetail(d.scoreRecord);
  } else if (t.id === 'show-test') {
    S.showTest = t.checked;
    renderFilterCount();
    renderStats();
    renderNotices();
    renderRows();
    renderRemoved();
  } else if (d.menu) {
    const menu = $('#menu');
    if (menuOpen() && menu.dataset.id === d.menu) closeMenu();
    else openMenu(t, d.menu);
  } else if (d.bulk) {
    const list = selectedRows();
    if (d.bulk === 'clear') {
      S.selected.clear();
      renderRows();
    } else if (d.bulk === 'regroup') openCell('bulk:');
    else if (d.bulk === 'proxy') {
      // Pasted lines are dealt in the order the table shows; a ticked row the filter hides comes after.
      const shown = $$('#rows tr[data-row]').map((tr) => tr.dataset.row);
      const at = (r) => (shown.indexOf(r.key) + 1 || shown.length + 1);
      bulkProxyDialog(list.filter((r) => r.p).sort((a, b) => at(a) - at(b)));
    }
    else if (d.bulk === 'restore') restoreRows(list.filter((r) => r.kind === 'stored' && !r.p));
    else if (d.bulk === 'hide-trash') hideTrashRows(list.filter((r) => r.kind === 'stored' && !r.p));
    else if (d.bulk === 'create') quickCreateDialog({ emails: list.filter((r) => r.kind === 'none').map((r) => r.email) });
    else runAction(d.bulk, list.filter((r) => r.p).map((r) => r.p.id));
  } else if (d.cancel) {
    api(`/api/jobs/${encodeURIComponent(d.cancel)}/cancel`, {}).then(({ job }) => {
      upsertJob(job);
      renderActivity();
    }, (err) => toast(err.message, 'bad'));
  } else if (d.viewJob) {
    S.follow = false;
    S.viewJob = d.viewJob;
    S.trayOpen = true;
    openedByOwner();
    S.trayPickedAt = Date.now();
    renderActivity();
    renderLog(true);
  } else if (d.bundleImport) {
    closeMenu();
    importDialog(d.bundleImport, false);
  } else if (d.bundleRestore) {
    closeMenu();
    importDialog(d.bundleRestore, true);
  } else if (t.id === 'btn-create') {
    quickCreateDialog();
  } else if (t.id === 'btn-settings') {
    if (!isScreen('settings')) settingsDialog('proxy');
  } else if (t.id === 'btn-filter') {
    setFilterMore(t.getAttribute('aria-expanded') !== 'true');
  } else if (d.cfg || d.cfgKey || t.id?.startsWith('cfg-')) {
    configClick(t);
  } else if (t.id === 'btn-follow') {
    S.follow = true;
    renderActivity();
    renderLog(true);
  } else if (t.closest?.('#tray-bubble')) {
    setTray(true);
  } else if (t.id === 'btn-tray-close') {
    setTray(false);
  } else if (t.id === 'btn-refresh' || 'refresh' in d) {
    closeMenu();
    t = $('#btn-refresh');
    t.disabled = true;
    t.setAttribute('aria-busy', 'true');
    t.title = 'Đang làm mới…';
    api('/api/refresh', {})
      .then(({ snapshot }) => {
        S.snap = snapshot;
        renderHeader();
        renderStats();
        renderRows();
        loadVault();
        if (S.tab === 'bundles') loadBundles();
        if (S.tab === 'quality') loadQuality();
      })
      .catch((err) => toast(err.message, 'bad'))
      .finally(() => {
        t.disabled = false;
        t.removeAttribute('aria-busy');
        t.title = 'Làm mới';
      });
  }
});

document.addEventListener('keydown', (e) => {
  const notes = $('#notices details[open]');
  if (e.key === 'Escape' && $('#filter-more').classList.contains('open') && !$('#dlg').open) {
    setFilterMore(false);
    $('#btn-filter').focus();
  } else if (e.key === 'Escape' && notes && !$('#dlg').open) {
    notes.open = false;
    $('summary', notes).focus();
  } else if (e.key === 'Escape' && menuOpen()) {
    closeMenu();
    menuAnchor?.focus();
  } else if (e.key === 'Escape' && !e.defaultPrevented && !$('#dlg').open && !$('#tray').hidden) {
    setTray(false); // the popup folds into its bubble; a menu, a dialog or an editor takes Esc first
  }
  if (menuOpen() && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    const items = $$('#menu button:not(:disabled)');
    const at = items.indexOf(document.activeElement);
    items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset?.viewJob) {
    e.preventDefault();
    e.target.click();
  }
});

$('#q').value = S.q;
$('#show-test').checked = S.showTest;
$('#q').addEventListener('input', (e) => {
  S.q = e.target.value;
  renderRows();
});
$('#group').addEventListener('change', (e) => {
  S.group = e.target.value;
  renderFilterCount();
  renderRows();
});
// Lịch sử and Dữ liệu: a state chip and a search, as on the Profile page.
const listTools = (name, draw) => {
  $(`#${name}-q`).value = S[name === 'history' ? 'hf' : 'bf'].q;
  $(`#${name}-filters`).addEventListener('click', (e) => {
    const b = e.target.closest('[data-list-filter]');
    if (!b) return;
    S[name === 'history' ? 'hf' : 'bf'].st = b.dataset.listFilter;
    draw();
    $(`#${name}-filters [data-list-filter="${b.dataset.listFilter}"]`)?.focus();
  });
  $(`#${name}-q`).addEventListener('input', (e) => {
    S[name === 'history' ? 'hf' : 'bf'].q = e.target.value;
    draw();
  });
  $(`#tab-${name}`).addEventListener('click', (e) => {
    if (!e.target.closest('[data-list-clear]')) return;
    S[name === 'history' ? 'hf' : 'bf'] = { st: 'all', q: '' };
    $(`#${name}-q`).value = '';
    draw();
  });
};
listTools('history', () => renderHistory());
listTools('bundles', () => renderBundles());
$('#log-panel').addEventListener('toggle', () => renderLog(true));
// #preview (the old Cấu hình tab) opens Cài đặt › Cấu hình profile; #settings-<section> and #create are the screens open
// when the page was reloaded (F5): they open again, a create with what was typed in it (sessionStorage, views.js readDraft).
function openHashScreen() {
  const h = location.hash.slice(1);
  const section = h === 'preview' ? 'config' : /^settings-(proxy|config|system)$/.exec(h)?.[1];
  if (section) {
    if (!isScreen('settings') || SET.section !== section) openSettings(section, false);
    return true;
  }
  if (h !== 'create') return false;
  if (!isScreen('create')) quickCreateDialog();
  return true;
}
window.addEventListener('hashchange', () => {
  if (openHashScreen()) return;
  const tab = tabOfHash();
  if (tab && tab !== S.tab) {
    S.tab = tab;
    renderTabs();
  }
});
window.addEventListener('resize', closeMenu);
window.addEventListener('scroll', closeMenu);

// The page's bottom padding follows what is docked over it (the job panel, the bulk bar): the last rows can always be
// scrolled above it. --dock-h = the height from the window's bottom to the top of the highest one that is shown.
const DOCKED = () => [$('#bulk'), $('#tray'), $('#tray-bubble')]; // over the page's bottom right: its last rows scroll above them
function watchDock() {
  const set = () => {
    let top = innerHeight;
    for (const el of DOCKED()) {
      if (!el || el.hidden) continue;
      const box = el.getBoundingClientRect();
      // v23: a popup that animates in is scaled and shifted for a moment: a fixed one is measured from its own size and its bottom offset, not from where the animation has it
      const cs = getComputedStyle(el);
      const at = cs.position === 'fixed' && el.offsetHeight ? innerHeight - (parseFloat(cs.bottom) || 0) - el.offsetHeight : box.top;
      if (box.height) top = Math.min(top, at);
    }
    document.documentElement.style.setProperty('--dock-h', `${Math.max(0, Math.round(innerHeight - top))}px`);
  };
  if (typeof ResizeObserver === 'function') {
    const seen = new ResizeObserver(set);
    for (const el of DOCKED()) if (el) seen.observe(el);
  }
  const moved = new MutationObserver(set); // the bulk bar showing lifts the panel above it; the popup or bubble showing keeps room for itself
  for (const el of DOCKED()) if (el) moved.observe(el, { attributes: true, attributeFilter: ['hidden', 'class'] });
  window.addEventListener('resize', set);
  set();
}
watchDock();

setInterval(() => {
  $$('time[data-ts]').forEach((t) => (t.textContent = ago(Number(t.dataset.ts))));
  renderTray();
  const job = viewedJob();
  if (job?.status === 'running') {
    const dur = $('#activity .job-dur');
    if (dur && job.startedAt) dur.textContent = duration(job.startedAt);
  }
}, 1000);

globalThis.I18N?.alias(say, shortLabel); // server sentences as views.js rewords them
connect();
openHashScreen();
loadProxyBook();

// v23: the window width decides the sidebar when nothing is saved (208 px from 1600 px, else the rail) and always when it is too narrow to open it
applySide();
window.addEventListener('resize', applySide);

// v23: the chosen segment of a segmented control is one pill under the buttons that slides to the new choice.
// The geometry is read from the chosen button; a control drawn again (its parent was rewritten) starts from where the one it replaces ended.
const SEG_LAST = new Map();
function syncSegs() {
  for (const seg of $$('.seg, .q2-tabs')) {
    const on = seg.querySelector('[aria-pressed="true"], [aria-selected="true"]');
    if (!on || !on.offsetWidth) {
      seg.removeAttribute('data-ind');
      continue;
    }
    const key = seg.id || seg.getAttribute('aria-label') || seg.className;
    const next = { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight };
    const set = (g) => {
      seg.style.setProperty('--ind-x', `${g.x}px`);
      seg.style.setProperty('--ind-y', `${g.y}px`);
      seg.style.setProperty('--ind-w', `${g.w}px`);
      seg.style.setProperty('--ind-h', `${g.h}px`);
    };
    const first = !seg.hasAttribute('data-ind');
    if (first && seg.dataset.indKey !== key && SEG_LAST.has(key)) { // a new element for a control that was shown: start at the old place, then move
      seg.dataset.indKey = key;
      set(SEG_LAST.get(key));
      seg.setAttribute('data-ind', '');
      void seg.offsetWidth;
      seg.setAttribute('data-ind-move', '');
      set(next);
    } else {
      seg.dataset.indKey = key;
      if (first) seg.removeAttribute('data-ind-move');
      seg.setAttribute('data-ind', '');
      set(next);
      if (!first) seg.setAttribute('data-ind-move', '');
    }
    SEG_LAST.set(key, next);
  }
}
let segFrame = 0;
const segSoon = () => { cancelAnimationFrame(segFrame); segFrame = requestAnimationFrame(syncSegs); };
new MutationObserver(segSoon).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed', 'aria-selected', 'hidden', 'open'] });
window.addEventListener('resize', segSoon);
segSoon();
warmFlags(); // the flags drawn on earlier visits, drawn ahead while idle (views.js)
