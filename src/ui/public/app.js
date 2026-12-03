'use strict';
// AdsPower dashboard front end. Plain JS, no build step. All data comes from the local server
// (src/ui/server.js) over /api with the per-run token written into the page.

const TOKEN = document.querySelector('meta[name="ui-token"]').content;
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const S = {
  snap: null,
  jobs: new Map(),
  logs: new Map(), // jobId -> entries
  sites: [],
  config: {},
  selected: new Set(),
  q: '',
  group: '',
  filter: 'all',
  tab: 'profiles',
  bundles: null,
  bundlesStale: true,
  vault: null,
  vaultStale: true,
  vaultShowTest: false,
  vaultSel: new Set(),
  follow: true,
  viewJob: null,
  connected: false,
  lastTableKey: '',
};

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
  unknown: ['Không rõ', 'warn'],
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
  'gate-failed': ['Trượt cổng kiểm', 'bad'],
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
const fullTime = (ms) => (ms ? new Date(ms).toLocaleString('vi-VN') : '');
const clock = (ms) => new Date(ms).toLocaleTimeString('vi-VN', { hour12: false });
const timeTag = (ms) => (ms ? `<time data-ts="${ms}" title="${esc(fullTime(ms))}">${esc(ago(ms))}</time>` : '<span class="muted">—</span>');
function duration(a, b) {
  if (!a) return '—';
  const s = Math.max(0, Math.round(((b ?? Date.now()) - a) / 1000));
  if (s < 60) return `${s} giây`;
  const m = Math.floor(s / 60);
  return `${m} phút ${s % 60} giây`;
}

// ---- server --------------------------------------------------------------------

async function api(path, body) {
  const opts = { headers: { 'X-UI-Token': TOKEN } };
  if (body !== undefined) {
    opts.method = 'POST';
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function act(name, body) {
  try {
    const { job } = await api(`/api/actions/${name}`, body);
    upsertJob(job);
    if (job.lane === 'long') {
      S.follow = false;
      S.viewJob = job.id;
    }
    renderActivity();
    renderLog(true);
    toast(job.status === 'queued' ? `Đã xếp hàng (chờ việc trước xong): ${job.title}` : `Bắt đầu: ${job.title}`);
    return job;
  } catch (err) {
    toast(err.message, 'bad');
    throw err;
  }
}

function connect() {
  const es = new EventSource(`/api/events?token=${encodeURIComponent(TOKEN)}`);
  es.addEventListener('hello', (e) => {
    const d = JSON.parse(e.data);
    S.snap = d.snapshot;
    S.jobs = new Map(d.jobs.map((j) => [j.id, j]));
    S.sites = d.sites;
    S.config = d.config;
    S.connected = true;
    S.lastTableKey = '';
    renderAll();
  });
  es.addEventListener('snapshot', (e) => {
    S.snap = JSON.parse(e.data);
    S.connected = true;
    for (const id of [...S.selected]) if (!S.snap.profiles.some((p) => p.id === id)) S.selected.delete(id);
    renderHeader();
    renderStats();
    renderProfiles();
  });
  es.addEventListener('job', (e) => {
    const job = JSON.parse(e.data);
    const prev = S.jobs.get(job.id);
    upsertJob(job);
    if (prev?.status !== job.status && ['done', 'failed', 'cancelled'].includes(job.status)) onJobEnded(job);
    renderActivity();
    renderStats();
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
    S.vaultStale = true;
    S.bundlesStale = true;
    if (S.tab === 'vault') loadVault();
    if (S.tab === 'bundles') loadBundles();
  });
  es.onerror = () => {
    S.connected = false;
    renderHeader();
  };
}

function upsertJob(job) {
  S.jobs.set(job.id, { ...(S.jobs.get(job.id) ?? {}), ...job });
}

function onJobEnded(job) {
  if (['export', 'retire', 'import', 'restore', 'delete', 'link', 'create', 'remove-email'].includes(job.kind)) {
    S.bundlesStale = true;
    if (S.tab === 'bundles') loadBundles();
  }
  if (['retire', 'restore', 'delete', 'fidelity', 'renew', 'import', 'export', 'link', 'create', 'remove-email'].includes(job.kind)) {
    S.vaultStale = true;
    // the profile list refresh that follows these jobs takes a few seconds
    if (S.tab === 'vault') setTimeout(loadVault, 4000);
  }
  const bad = (job.items ?? []).filter((it) => ['error', 'logged-out', 'login-failed', 'mismatch', 'gate-failed'].includes(it.status)).length;
  if (job.status === 'failed') toast(`${job.title}: ${job.error ?? 'lỗi'}`, 'bad');
  else if (job.lane === 'long') toast(`${job.title}: xong${bad ? ` · ${bad} cần chú ý` : ''}`, bad ? 'bad' : '');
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

function filtered() {
  if (!S.snap) return [];
  const q = S.q.trim().toLowerCase();
  return S.snap.profiles.filter((p) => {
    if (S.group && p.groupId !== S.group) return false;
    if (q && ![p.name, p.no, p.id, p.remark, p.groupName, p.email, p.ip, p.country].some((v) => String(v ?? '').toLowerCase().includes(q))) return false;
    if (S.filter === 'open' && !isOpen(p.id)) return false;
    if (S.filter === 'attention' && !Object.values(p.login ?? {}).some((r) => ATTENTION.has(r.status))) return false;
    if (S.filter === 'unchecked' && Object.keys(p.login ?? {}).length) return false;
    return true;
  });
}

// ---- render: header, stats -------------------------------------------------------

function renderHeader() {
  const el = $('#api-status');
  if (!S.connected) {
    el.innerHTML = '<span class="dot bad"></span><span class="err">Mất kết nối với dashboard: chạy lại server rồi tải lại trang.</span>';
    return;
  }
  const a = S.snap?.api;
  if (!a || a.up === null) {
    el.innerHTML = '<span class="dot"></span><span>Đang kết nối AdsPower…</span>';
    return;
  }
  const tone = a.up && !a.error ? 'good' : a.up ? 'warn' : 'bad';
  const label = a.up ? `AdsPower API · cổng ${esc(a.port)}` : `AdsPower API không trả lời · cổng ${esc(a.port)}`;
  el.innerHTML = `<span class="dot ${tone}"></span><span>${label}</span><span class="muted">· cập nhật ${timeTag(a.checkedAt)}</span>${a.error ? `<span class="err">· ${esc(a.error)}</span>` : ''}`;
}

// Plan limit, mirrors planLimitInfo / slotText in vault.js: UI_PROFILE_LIMIT (.env) wins, else the newer
// of the owner's number (edited here) and the number from AdsPower's last quota refusal, else 52.
// null = the live count is above the number, which proves it wrong: nothing is disabled for slots
// (AdsPower decides, the job reports its refusal) and the owner is asked to fix the number.
const WRONG_LIMIT_TEXT = 'hạn mức đang đặt nhỏ hơn số profile đang có: sửa lại số';
const LIMIT_SOURCE = { env: 'từ UI_PROFILE_LIMIT trong .env', owner: 'bạn đặt', learned: 'AdsPower báo khi từ chối', default: 'mặc định' };
function knownLimit(limit, used) {
  return limit == null || used > limit ? null : limit;
}
function freeSlots(limit, used) {
  const l = knownLimit(limit, used);
  return l == null ? Infinity : l - used;
}

function renderStats() {
  if (!S.snap) return;
  const ps = S.snap.profiles;
  const open = ps.filter((p) => isOpen(p.id)).length;
  let good = 0;
  let attention = 0;
  let unchecked = 0;
  for (const p of ps) {
    const l = latestLogin(p);
    if (!l) unchecked++;
    else if (GOOD_LOGIN.has(l.status)) good++;
    if (Object.values(p.login ?? {}).some((r) => ATTENTION.has(r.status))) attention++;
  }
  const jobs = [...S.jobs.values()];
  const running = jobs.filter((j) => j.status === 'running').length;
  const queued = jobs.filter((j) => j.status === 'queued').length;
  const tile = (label, value, sub, tone = '', filter = '') => `
    <div class="stat ${tone ? `is-${tone}` : ''}">
      <div class="stat-label">${esc(label)}</div>
      <div class="stat-value">${esc(value)}</div>
      <div class="stat-sub">${filter ? `<button class="link-btn" type="button" data-filter-jump="${filter}">${esc(sub)}</button>` : esc(sub)}</div>
    </div>`;
  const lim = knownLimit(S.config.planLimit, ps.length);
  const tests = `${ps.filter((p) => p.isTest).length} TEST`;
  $('#stats').innerHTML = [
    lim == null
      ? tile('Profile', `${ps.length}`, `${WRONG_LIMIT_TEXT}${S.config.planLimitStated ? ` (${S.config.planLimitStated})` : ''} · ${tests}`, 'warn')
      : tile('Profile', `${ps.length}/${lim}`, `${Math.max(0, lim - ps.length)} chỗ trống · ${tests}`, lim - ps.length <= 0 ? 'bad' : ''),
    tile('Đang mở', open, open ? 'Xem các profile đang mở' : 'Không có profile nào mở', open ? 'good' : '', open ? 'open' : ''),
    tile('Còn đăng nhập', good, 'theo lần kiểm gần nhất', good ? 'good' : ''),
    tile('Cần chú ý', attention, attention ? 'Mất đăng nhập hoặc lỗi' : 'Không có', attention ? 'bad' : '', attention ? 'attention' : ''),
    tile('Chưa kiểm', unchecked, unchecked ? 'Chưa chạy kiểm lần nào' : 'Đã kiểm hết', unchecked ? 'warn' : '', unchecked ? 'unchecked' : ''),
    tile('Việc', running + queued, running ? `${running} đang chạy, ${queued} đang chờ` : queued ? `${queued} đang chờ` : 'Không có việc nào'),
  ].join('');
}

// ---- render: profiles -------------------------------------------------------------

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

function loginCell(p) {
  const entries = Object.entries(p.login ?? {}).sort((a, b) => b[1].at - a[1].at);
  if (!entries.length) return '<span class="muted small">Chưa kiểm</span>';
  return `<div class="login-list">${entries
    .map(([site, r]) => `<div class="login-row" title="${esc(r.detail || '')}${r.href ? `\n${esc(r.href)}` : ''}">${pill(r.status)}<span class="small muted">${esc(site)} · ${timeTag(r.at)}</span></div>`)
    .join('')}</div>`;
}

/** Verify gate of a profile made here: what it is, and for one that did not pass, every reason. */
const gateBlocked = (x) => Boolean(x.gate && x.gate.status !== 'pass');
function gateLine(x, { pass = true } = {}) {
  const g = x.gate;
  if (!g) return '';
  if (g.status === 'pass') return pass ? `<div class="cell-sub">Cổng kiểm: đạt ${esc(g.passed)}/${esc(g.total)} · ${timeTag(g.at)}</div>` : '';
  if (g.status === 'pending') return '<div class="cell-sub err-text">Cổng kiểm chưa chạy xong: đừng dùng profile này</div>';
  return `<div><span class="pill bad"><span class="dot"></span>Trượt cổng kiểm${g.total ? ` ${esc(g.passed)}/${esc(g.total)}` : ''}</span></div>${g.fails.map((f) => `<div class="cell-sub err-text">${esc(f)}</div>`).join('')}`;
}

function stateCell(p) {
  const busy = busyOf(p.id);
  const open = isOpen(p.id);
  const parts = [];
  if (busy) parts.push(`<span class="pill info" title="${esc(busy.title)}"><span class="spin" aria-hidden="true"></span>${busy.status === 'queued' ? 'Đang chờ việc' : 'Đang chạy việc'}</span>`);
  parts.push(open ? '<span class="pill good"><span class="dot"></span>Đang mở</span>' : '<span class="pill"><span class="dot"></span>Đóng</span>');
  return `<div class="pills">${parts.join('')}</div>${gateLine(p, { pass: false })}${busy ? `<div class="cell-sub">${esc(busy.title)}</div>` : ''}`;
}

function proxyCell(p) {
  const px = p.proxy;
  const proxy = !px.soft || px.soft === 'no_proxy' ? 'Không proxy' : `${px.type || px.soft}${px.host ? ` · ${px.host}` : ''}`;
  return `<div>${esc(p.country ? p.country.toUpperCase() + ' · ' : '')}${esc(p.ip || '—')}</div><div class="cell-sub">${esc(proxy)}</div>`;
}

/** Data is saved only for profiles that carry an email (TEST profiles excepted). */
const canSave = (p) => Boolean(p.linked || p.isTest);
// Vault row (account or unlinked profile) that "Gia hạn" can handle: it ends in save-then-delete.
const canRenew = (x) => Boolean(x.email || x.isTest);
// Fingerprint fields a recreate from saved data does not reproduce (measured 2026-11-15): voices always;
// canvas / WebGL image / audio when the data has no noise seeds; platformVersion unless the data has the
// source's uaData AND the server can write it (S.config.clientHints). b = bundle summary.
function recreateDiffs(b) {
  const d = [];
  if (!b.seeds) d.push('nhiễu canvas', 'ảnh WebGL', 'audio');
  d.push('giọng đọc');
  if (!(b.hints && S.config.clientHints)) d.push('platformVersion');
  return d.join(', ') + (b.seeds ? '' : ' (dữ liệu này không có số nhiễu)');
}

function renderProfiles() {
  if (!S.snap) return;
  const rows = filtered();
  const key = JSON.stringify([rows, S.snap.openIds, S.snap.busy, [...S.selected], S.snap.api?.up]);
  renderGroups();
  renderBulk();
  if (key === S.lastTableKey) return;
  S.lastTableKey = key;

  const tbody = $('#profiles');
  if (!S.snap.profiles.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty">${
      S.snap.api?.up === false
        ? '<strong>Chưa đọc được danh sách profile</strong>AdsPower không trả lời. Mở AdsPower rồi bấm Làm mới.'
        : '<strong>Chưa có profile</strong>Đang tải, hoặc AdsPower chưa có profile nào.'
    }</td></tr>`;
  } else if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty"><strong>Không có profile nào khớp bộ lọc</strong><button class="link-btn" type="button" data-clear-filter>Xóa bộ lọc</button></td></tr>';
  } else {
    tbody.innerHTML = rows
      .map((p) => {
        const busy = Boolean(busyOf(p.id));
        const open = isOpen(p.id);
        const sel = S.selected.has(p.id);
        return `<tr data-row="${esc(p.id)}" class="${sel ? 'is-selected' : ''}">
          <td><input type="checkbox" data-select="${esc(p.id)}" ${sel ? 'checked' : ''} aria-label="Chọn ${esc(p.name)}"></td>
          <td class="num">${esc(p.no)}</td>
          <td><div class="cell-title">${esc(p.name || '(không tên)')} ${p.isTest ? '<span class="pill test">TEST</span>' : ''}</div><div class="cell-sub">${esc(p.groupName || 'Chưa nhóm')}</div>${p.remark ? `<div class="cell-sub">${esc(p.remark)}</div>` : ''}</td>
          <td>${proxyCell(p)}</td>
          <td>${stateCell(p)}</td>
          <td>${loginCell(p)}</td>
          <td>${p.lastOpen ? timeTag(p.lastOpen * 1000) : '<span class="muted">—</span>'}</td>
          <td class="col-actions"><div class="row-actions">
            ${open
              ? `<button class="btn btn-sm" type="button" data-act="close" data-id="${esc(p.id)}" ${busy ? 'disabled' : ''}>Đóng</button>`
              : `<button class="btn btn-sm" type="button" data-act="open" data-id="${esc(p.id)}" ${busy || gateBlocked(p) ? 'disabled' : ''}>Mở</button>`}
            <button class="btn btn-sm" type="button" data-act="export" data-id="${esc(p.id)}" ${busy || !canSave(p) || gateBlocked(p) ? 'disabled' : ''} title="${canSave(p) ? 'Lưu cookie, UA, proxy của profile này' : 'Chưa gắn email: gắn email trong Kho tài khoản rồi mới lưu dữ liệu'}">Xuất</button>
            <button class="icon-btn" type="button" data-menu="${esc(p.id)}" aria-haspopup="menu" aria-label="Thêm thao tác cho ${esc(p.name)}">⋯</button>
          </div></td>
        </tr>`;
      })
      .join('');
  }
  const all = $('#check-all');
  all.checked = rows.length > 0 && rows.every((p) => S.selected.has(p.id));
  all.indeterminate = !all.checked && rows.some((p) => S.selected.has(p.id));
}

function renderBulk() {
  const bar = $('#bulk');
  const n = S.selected.size;
  bar.hidden = n === 0;
  if (!n) return;
  bar.innerHTML = `<span class="bulk-count">Đã chọn ${n}</span>
    <button class="btn btn-sm btn-primary" type="button" data-bulk="login">Chạy login</button>
    <button class="btn btn-sm" type="button" data-bulk="verify">Kiểm đăng nhập</button>
    <button class="btn btn-sm" type="button" data-bulk="open">Mở</button>
    <button class="btn btn-sm" type="button" data-bulk="close">Đóng</button>
    <button class="btn btn-sm" type="button" data-bulk="export">Xuất</button>
    <button class="btn btn-sm" type="button" data-bulk="delete">Xóa…</button>
    <span class="spacer"></span>
    <button class="btn btn-sm btn-ghost" type="button" data-bulk="clear">Bỏ chọn</button>`;
}

// ---- render: activity + log ------------------------------------------------------------

// The tab title shows the running job, so progress is visible from another tab.
function renderTitle() {
  const run = [...S.jobs.values()].find((j) => j.status === 'running' && j.lane === 'long');
  if (!run) {
    document.title = 'AdsPower Dashboard';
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
  box.innerHTML = waiting
    .map((it) => `<div class="alert-card"><strong>Cần giải captcha: ${esc(it.label)}</strong><span>Mở cửa sổ AdsPower của profile này và giải captcha hình ảnh. Công cụ chờ tối đa 180 giây rồi đi tiếp.</span></div>`)
    .join('');
  if (waiting.length) document.title = `⚠ Cần giải captcha (${waiting.length}) · AdsPower`;
}

function renderActivity() {
  renderTitle();
  renderAlerts();
  const el = $('#activity');
  const job = viewedJob();
  $('#btn-follow').textContent = S.follow ? 'Đang tự theo dõi việc mới' : 'Theo dõi việc đang chạy';
  $('#btn-follow').disabled = S.follow;
  const queued = [...S.jobs.values()].filter((j) => j.status === 'queued' && j.id !== job?.id).sort((a, b) => a.createdAt - b.createdAt);
  if (!job) {
    el.innerHTML = '<p class="idle">Chưa có việc nào. Chọn profile rồi bấm <strong>Chạy login</strong> hoặc <strong>Kiểm đăng nhập</strong>.</p>';
    renderLog(true);
    return;
  }
  const items = job.items ?? [];
  const done = items.filter((it) => !['pending', ...RUNNING_ITEM].includes(it.status)).length;
  const active = ['queued', 'running'].includes(job.status);
  el.innerHTML = `
    <div class="job-head">
      <div>
        <div class="job-title">${esc(job.title)}</div>
        <div class="job-meta">${job.startedAt ? `Bắt đầu ${esc(clock(job.startedAt))} · ${esc(duration(job.startedAt, job.endedAt))}` : `Tạo lúc ${esc(clock(job.createdAt))}`}</div>
      </div>
      ${pill(job.status, JOB_STATUS)}
    </div>
    <progress class="bar" max="${items.length || 1}" value="${done}" aria-label="Tiến độ ${done}/${items.length}"></progress>
    <div class="job-bar">
      <span class="small muted">${done}/${items.length} xong${job.error ? ` · <span class="err-text">${esc(job.error)}</span>` : ''}</span>
      ${active ? `<button class="btn btn-sm" type="button" data-cancel="${esc(job.id)}" ${job.cancelRequested ? 'disabled' : ''}>${job.cancelRequested ? 'Đang hủy…' : 'Hủy việc'}</button>` : ''}
    </div>
    <div class="items">${items
      .map((it) => `<div class="item ${RUNNING_ITEM.has(it.status) ? 'is-active' : ''}">
        <span class="item-label">${esc(it.label)}</span>${pill(it.status)}
        ${it.detail ? `<span class="item-detail">${esc(it.detail)}</span>` : ''}
      </div>`)
      .join('')}</div>
    ${queued.length ? `<div class="queue"><h3>Đang chờ (${queued.length})</h3>${queued
      .map((j) => `<div class="queue-row"><span>${esc(j.title)}</span><button class="btn btn-sm" type="button" data-cancel="${esc(j.id)}">Hủy</button></div>`)
      .join('')}</div>` : ''}`;
  renderLog();
}

let logShownFor = null;
async function renderLog(force = false) {
  const job = viewedJob();
  const box = $('#log');
  $('#log-scope').textContent = job ? job.title : '';
  if (!force && logShownFor === job?.id) return;
  logShownFor = job?.id ?? null;
  if (!job) {
    box.innerHTML = '<div class="log-empty">Log của việc đang xem hiện ở đây.</div>';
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
  box.innerHTML = entries.length ? '' : '<div class="log-empty">Chưa có dòng log nào.</div>';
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

async function loadBundles() {
  const tbody = $('#bundles');
  if (!S.bundles) tbody.innerHTML = '<tr><td colspan="6" class="empty">Đang đọc…</td></tr>';
  try {
    S.bundles = (await api('/api/bundles')).bundles;
    S.bundlesStale = false;
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty"><strong>Không đọc được dữ liệu đã xuất</strong>${esc(err.message)}</td></tr>`;
    return;
  }
  renderBundles();
}

function renderBundles() {
  const tbody = $('#bundles');
  const list = S.bundles ?? [];
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty"><strong>Chưa có dữ liệu đã xuất</strong>Bấm Xuất ở một profile để lưu cookie, UA và proxy của nó.</td></tr>';
    return;
  }
  tbody.innerHTML = list
    .map((b) => {
      if (b.error) return `<tr><td colspan="6"><div class="cell-title">${esc(b.file)}</div><div class="cell-sub err-text">Không đọc được: ${esc(b.error)}</div></td></tr>`;
      const exists = S.snap?.profiles.some((p) => p.id === b.source.id);
      const sourceState = exists ? '<span class="pill good"><span class="dot"></span>Còn trong AdsPower</span>' : b.deletedAt ? `<span class="pill warn"><span class="dot"></span>Đã xóa ${esc(ago(Date.parse(b.deletedAt)))}</span>` : '<span class="pill"><span class="dot"></span>Không thấy</span>';
      const LAYER_LABEL = { cookie: 'cookie', config: 'UA, proxy', fingerprint: 'fingerprint', seeds: 'số nhiễu', cache: 'dữ liệu trình duyệt' };
      const layers = [...new Set([...(b.layers ?? []), ...(b.seeds ? ['seeds'] : []), ...(b.cache ? ['cache'] : [])])]
        .map((l) => `<span class="pill">${esc(LAYER_LABEL[l] ?? l)}</span>`).join('');
      const domains = b.topDomains.map(([d, n]) => `${d} (${n})`).join(', ');
      return `<tr>
        <td><div class="cell-title">#${esc(b.source.no)} ${esc(b.source.name)}</div><div class="cell-sub">${esc(b.source.groupName || 'Chưa nhóm')} · ${esc(b.file)}</div></td>
        <td>${timeTag(Date.parse(b.exportedAt))}</td>
        <td><div>${esc(b.cookieCount)} cookie · ${esc(b.domainCount)} domain</div><div class="cell-sub">${esc(domains)}</div></td>
        <td><div class="pills">${layers}</div>${b.cache ? `<div class="cell-sub">cache ${esc(b.cache.mb)} MB</div>` : ''}${unbuildable(b) ? `<div class="cell-sub err-text">${UNBUILDABLE_NOTE} ${unbuildableAdvice(b, exists)}</div>` : ''}</td>
        <td>${sourceState}</td>
        <td class="col-actions"><div class="row-actions">
          <button class="btn btn-sm" type="button" data-bundle-restore="${esc(b.file)}" ${exists ? 'disabled title="Profile nguồn vẫn còn"' : ''}>Khôi phục</button>
          <button class="btn btn-sm" type="button" data-bundle-import="${esc(b.file)}" ${unbuildable(b) ? `disabled title="${UNBUILDABLE_NOTE}"` : ''}>Nạp thành profile mới</button>
        </div></td>
      </tr>`;
    })
    .join('');
}

function renderHistory() {
  const tbody = $('#history');
  const list = [...S.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty"><strong>Chưa có lần chạy nào</strong></td></tr>';
    return;
  }
  tbody.innerHTML = list
    .map((j) => {
      const tally = {};
      for (const it of j.items ?? []) tally[it.status] = (tally[it.status] ?? 0) + 1;
      const chips = Object.entries(tally).map(([st, n]) => pill(st, ITEM_STATUS, ` ${n}`)).join('');
      return `<tr class="clickable" data-view-job="${esc(j.id)}" tabindex="0">
        <td>${timeTag(j.startedAt ?? j.createdAt)}</td>
        <td><div class="cell-title">${esc(j.title)}</div>${j.error ? `<div class="cell-sub">${esc(j.error)}</div>` : ''}</td>
        <td><div class="pills">${chips}</div></td>
        <td class="num">${esc(duration(j.startedAt, j.endedAt))}</td>
        <td>${pill(j.status, JOB_STATUS)}</td>
      </tr>`;
    })
    .join('');
}

function renderTabs() {
  $$('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === S.tab)));
  for (const name of ['profiles', 'vault', 'bundles', 'history']) $(`#tab-${name}`).hidden = S.tab !== name;
  if (S.tab === 'vault' && (S.vaultStale || !S.vault)) loadVault();
  if (S.tab === 'bundles' && (S.bundlesStale || !S.bundles)) loadBundles();
  if (S.tab === 'history') renderHistory();
}

function renderAll() {
  renderHeader();
  renderStats();
  renderProfiles();
  renderActivity();
  renderLog(true);
  renderTabs();
}

// ---- menu ----------------------------------------------------------------------

function openMenu(button, id) {
  const p = byId(id);
  if (!p) return;
  const busy = Boolean(busyOf(id));
  const open = isOpen(id);
  const menu = $('#menu');
  const dis = (cond) => (cond ? 'disabled' : '');
  menu.innerHTML = `
    <button role="menuitem" type="button" data-menu-act="login" ${dis(busy)}>Chạy login…</button>
    <button role="menuitem" type="button" data-menu-act="verify" ${dis(busy)}>Kiểm đăng nhập…</button>
    <hr>
    ${open ? `<button role="menuitem" type="button" data-menu-act="close" ${dis(busy)}>Đóng profile</button>` : `<button role="menuitem" type="button" data-menu-act="open" ${dis(busy)}>Mở (hiện cửa sổ)</button><button role="menuitem" type="button" data-menu-act="open-hidden" ${dis(busy)}>Mở ẩn</button>`}
    <button role="menuitem" type="button" data-menu-act="export" ${dis(busy)}>Xuất…</button>
    <hr>
    <button role="menuitem" type="button" class="danger" data-menu-act="delete" ${dis(busy || open)}>Xóa profile…</button>`;
  menu.dataset.id = id;
  menu.hidden = false;
  const r = button.getBoundingClientRect();
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - mw - 8, r.right - mw))}px`;
  menu.style.top = `${r.bottom + mh + 8 > window.innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4}px`;
  $('button:not(:disabled)', menu)?.focus();
}

function closeMenu() {
  $('#menu').hidden = true;
}

// ---- dialogs ---------------------------------------------------------------------

function openDialog({ title, body, confirm, danger = false, validate, onConfirm, wide = false, viewOnly = false }) {
  const dlg = $('#dlg');
  dlg.innerHTML = `
    <div class="dlg-head"><h2>${esc(title)}</h2><button class="icon-btn" type="button" data-close aria-label="Đóng">×</button></div>
    <div class="dlg-body">${body}</div>
    <div class="dlg-foot">${viewOnly ? '' : '<button class="btn" type="button" data-close>Hủy</button>'}<button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" type="button" data-ok>${esc(confirm)}</button></div>`;
  onConfirm ??= async () => {};
  dlg.style.width = wide ? 'min(760px, calc(100vw - 32px))' : '';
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
    try {
      await onConfirm(dlg);
      dlg.close();
    } catch {
      check();
    }
  };
  dlg.showModal();
  $('input:not([type="checkbox"]):not([type="radio"]), select', dlg)?.focus();
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function checkDialog(ids, login) {
  const ps = ids.map(byId).filter(Boolean);
  const site = S.sites.find((s) => s.canLogin)?.site ?? S.sites[0]?.site ?? 'claude.ai';
  const siteOptions = S.sites.map((s) => `<option value="${esc(s.site)}"></option>`).join('');
  const openOnes = ps.filter((p) => isOpen(p.id));
  const mailNote = S.config.mail
    ? 'Email xác minh được đọc tự động rồi mở trong profile; mỗi profile chờ email tối đa 2 phút.'
    : '<strong>Chưa có API key hệ thống email</strong> (Cài đặt ở tab Kho): profile mất đăng nhập chỉ được báo, không đăng nhập lại.';
  const rows = ps
    .map((p) => `<tr>
      <td><div class="cell-title">#${esc(p.no)} ${esc(p.name)}</div>${isOpen(p.id) ? '<div class="cell-sub">Đang mở: sẽ bỏ qua</div>' : ''}</td>
      ${login ? `<td><input class="input" type="email" data-email="${esc(p.id)}" value="${esc(p.email)}" placeholder="email đăng nhập" aria-label="Email cho ${esc(p.name)}"></td>` : ''}
    </tr>`)
    .join('');
  openDialog({
    title: login ? `Chạy login · ${ps.length} profile` : `Kiểm đăng nhập · ${ps.length} profile`,
    confirm: login ? 'Bắt đầu chạy login' : 'Bắt đầu kiểm',
    wide: login,
    body: `
      <label class="field"><span>Trang</span><input class="input" id="f-site" list="f-sites" value="${esc(site)}" autocomplete="off"><datalist id="f-sites">${siteOptions}</datalist></label>
      <div class="note">${login
        ? `Lần lượt từng profile: mở → vào trang kiểm còn đăng nhập không → nếu mất thì đăng nhập lại bằng email → đóng. ${mailNote}`
        : 'Lần lượt từng profile: mở → vào trang kiểm còn đăng nhập không → đóng. Không đăng nhập lại.'}</div>
      ${openOnes.length ? `<div class="note warn">${openOnes.length} profile đang mở sẽ bị bỏ qua để không đóng trình duyệt đang dùng.</div>` : ''}
      <div class="table-wrap"><table class="mini"><thead><tr><th>Profile</th>${login ? '<th>Email đăng nhập</th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>
      ${login
        ? '<div class="note warn"><strong>Cửa sổ trình duyệt sẽ hiện.</strong> Gặp captcha thì giải tay trong cửa sổ đó (tối đa 180 giây); đầu dashboard sẽ báo.</div><input type="checkbox" id="f-show" checked hidden>'
        : '<label class="check"><input type="checkbox" id="f-show"><span>Hiện cửa sổ trình duyệt<small>Chạy ẩn thì trang web thấy màn hình 800×600, khác lúc bạn dùng profile bình thường.</small></span></label>'}`,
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
  if (exists) return 'Đóng profile gốc rồi bấm Xuất để có bản dùng được (profile thật phải gắn email trước).';
  return 'Profile gốc không còn trong danh sách: bấm Khôi phục để lấy từ thùng rác (chưa quá 30 ngày) rồi Xuất.';
}

function exportDialog(ids) {
  const ps = ids.map(byId).filter(Boolean);
  const must = Boolean(S.config.needsMeasured);
  const openNow = must ? ps.filter((p) => isOpen(p.id)) : [];
  openDialog({
    title: `Xuất dữ liệu · ${ps.length} profile`,
    confirm: 'Xuất',
    body: `
      <div class="note">Lưu cookie, User-Agent và proxy của từng profile. Profile không bị sửa.</div>
      ${openNow.length ? `<div class="note warn">Đang mở nên sẽ không xuất được: ${openNow.map((p) => `#${esc(p.no)} ${esc(p.name)}`).join(', ')}. Đóng rồi xuất lại.</div>` : ''}
      <label class="check"><input type="checkbox" id="f-measure" ${must ? 'checked disabled' : ''}><span>Đo fingerprint trong trình duyệt<small>${must
        ? 'Bắt buộc trên máy này: bản không đo không dựng lại được profile. Mở profile ẩn một lần (khoảng 15 giây). Profile đang mở thì không xuất được.'
        : 'Mở profile ẩn một lần để đo WebGL, CPU, RAM, giúp profile tạo lại giống hơn. Profile đang mở thì không xuất được khi chọn đo.'}</small></span></label>`,
    onConfirm: (dlg) => act('export', { profileIds: ps.map((p) => p.id), measure: $('#f-measure', dlg).checked }),
  });
}

// store=true: the vault's "Xóa" — always export + measure + back up, then delete (the bundle is the
// baseline every later fidelity check compares against).
function deleteDialog(ids, { store = false } = {}) {
  const ps = ids.map(byId).filter(Boolean);
  const real = ps.filter((p) => !p.isTest);
  const openOnes = ps.filter((p) => isOpen(p.id));
  const confirmRows = ps
    .map((p) => p.isTest
      ? `<div class="confirm-row"><div><span class="cell-title">#${esc(p.no)} ${esc(p.name)}</span> <span class="pill test">TEST</span></div><div class="cell-sub">Profile thử: không cần gõ xác nhận.</div></div>`
      : `<div class="confirm-row"><div class="cell-title">#${esc(p.no)} ${esc(p.name)}</div>
          <label class="field"><span>Gõ lại đúng tên để xác nhận: <code>${esc(p.name)}</code></span>
          <input class="input" data-confirm="${esc(p.id)}" autocomplete="off" spellcheck="false"></label></div>`)
    .join('');
  // A real profile is deleted only after its data is saved, and data is saved only for a profile
  // linked to an email: a real profile with no email cannot be deleted here. "Chỉ xóa" is for TEST only.
  const blocked = ps.filter((p) => !canSave(p));
  const choice = !real.length && !store;
  const modeChoice = blocked.length
    ? `<input type="radio" name="f-mode" value="retire" checked hidden>
       <div class="note bad"><strong>${blocked.length} profile chưa gắn email</strong> (${blocked.map((p) => `#${esc(p.no)}`).join(', ')}): không xóa được. Profile thật chỉ xóa sau khi đã lưu dữ liệu, mà dữ liệu chỉ lưu cho profile đã gắn email. Gắn email cho nó ở tab Kho tài khoản trước.</div>`
    : !choice
    ? `<input type="radio" name="f-mode" value="retire" checked hidden>
       <div class="note">Trước khi xóa, công cụ lưu cookie, UA, proxy, fingerprint (mở ẩn một lần, khoảng 15 giây) và bản chép dữ liệu trình duyệt, kiểm lại, rồi mới xóa. Lưu không được thì dừng và báo, không xóa. Profile vào thùng rác 30 ngày, không chiếm chỗ.</div>`
    : `<div class="radio-group">
        <label class="check"><input type="radio" name="f-mode" value="retire" checked><span>Lưu dữ liệu rồi xóa (khuyên dùng)<small>Lưu cookie, UA, proxy, fingerprint (mở ẩn một lần, khoảng 15 giây) và dữ liệu trình duyệt trước khi xóa, để khôi phục được về sau.</small></span></label>
        <label class="check"><input type="radio" name="f-mode" value="delete"><span>Chỉ xóa (chỉ profile thử)<small>Không lưu gì. Chỉ khôi phục được từ thùng rác trong 30 ngày.</small></span></label>
      </div>`;
  openDialog({
    title: store ? `Xóa trình duyệt của ${ps.length} tài khoản (email vẫn giữ)` : `Xóa ${ps.length} profile`,
    confirm: store ? 'Lưu dữ liệu rồi xóa trình duyệt' : 'Xóa profile',
    danger: true,
    body: `
      ${real.length && !blocked.length ? `<div class="note bad"><strong>${real.length} profile thật.</strong> Profile bị xóa vào thùng rác AdsPower 30 ngày: thùng rác giữ fingerprint nhưng mất localStorage/IndexedDB (bản chép đã lưu được đưa lại khi khôi phục).</div>` : ''}
      ${openOnes.length ? `<div class="note warn">${openOnes.length} profile đang mở: đóng chúng trước, server sẽ từ chối xóa.</div>` : ''}
      ${store ? '<div class="note">Chỉ xóa trình duyệt: email và dữ liệu đã lưu vẫn ở trong kho, khôi phục lại được. Muốn bỏ hẳn tài khoản thì dùng "Xóa email".</div>' : ''}
      ${modeChoice}
      ${blocked.length ? '' : confirmRows}`,
    validate: (dlg) => {
      if (blocked.length) return false;
      let ok = true;
      for (const input of $$('[data-confirm]', dlg)) {
        const match = input.value === byId(input.dataset.confirm)?.name;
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
        for (const p of ps) S.selected.delete(p.id);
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
  openDialog({
    title: restore ? 'Khôi phục profile' : 'Nạp dữ liệu thành profile mới',
    confirm: restore ? 'Khôi phục' : 'Tạo profile',
    body: `
      <div class="note">${restore && unbuildable(b)
        ? `Chỉ lấy lại được <strong>#${esc(b.source.no)} ${esc(b.source.name)}</strong> từ thùng rác AdsPower (giữ nguyên profile và fingerprint). ${UNBUILDABLE_NOTE} Không còn trong thùng rác thì việc này sẽ dừng, không tạo gì.`
        : restore
        ? `Tìm <strong>#${esc(b.source.no)} ${esc(b.source.name)}</strong> trong thùng rác AdsPower trước (giữ nguyên profile và fingerprint). Không còn thì tạo profile mới từ dữ liệu đã lưu; khi đó sẽ khác: ${esc(recreateDiffs(b))}.${b.cache ? ' Thư mục dữ liệu trình duyệt đã sao lưu sẽ được chép lại.' : ''}`
        : `Tạo một profile <strong>mới</strong> với ${esc(b.cookieCount)} cookie, UA và proxy của <strong>#${esc(b.source.no)} ${esc(b.source.name)}</strong>. Sẽ khác profile cũ: ${esc(recreateDiffs(b))}.`}</div>
      ${restore && !unbuildable(b) ? '<label class="check"><input type="checkbox" id="f-recreate"><span>Bỏ qua thùng rác, luôn tạo profile mới</span></label>' : ''}
      ${restore && unbuildable(b) ? '' : `<label class="check"><input type="checkbox" id="f-test" ${restore ? '' : 'checked'}><span>Tạo dạng profile TEST<small>Tên thêm tiền tố ${esc(S.config.testPrefix)}, vào Chưa nhóm, dùng proxy thử thay cho proxy của nguồn. Dùng để thử trước khi làm thật.</small></span></label>
      <label class="field"><span>Tên profile mới (bỏ trống = tên nguồn)</span><input class="input" id="f-name" maxlength="100" placeholder="${esc(b.source.name)}"></label>`}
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

// ---- vault ---------------------------------------------------------------------------

async function loadVault() {
  const tbody = $('#vault');
  if (!S.vault) tbody.innerHTML = '<tr><td colspan="5" class="empty">Đang đọc…</td></tr>';
  try {
    S.vault = (await api('/api/vault')).vault;
    S.vaultStale = false;
    // The vault reads the limit fresh (it may have been learned from a refusal since the page connected).
    if (S.config && 'limit' in S.vault && (S.config.planLimit !== S.vault.limit || S.config.planLimitStated !== S.vault.limitStated)) {
      S.config.planLimit = S.vault.limit;
      S.config.planLimitStated = S.vault.limitStated;
      renderStats();
    }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty"><strong>Không đọc được kho</strong>${esc(err.message)}</td></tr>`;
    return;
  }
  renderVault();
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
      return `<span class="pill bad"><span class="dot"></span>Hết hạn thùng rác</span><div class="cell-sub${unbuildable(x.bundle) ? ' err-text' : ''}">${unbuildable(x.bundle) ? UNBUILDABLE_NOTE : 'Khôi phục sẽ tạo profile mới từ dữ liệu đã lưu (khác 5 trường fingerprint)'}</div>`;
    default:
      return '<span class="pill bad"><span class="dot"></span>Mất profile</span><div class="cell-sub">Đã xóa, hết hạn thùng rác, không có bản gốc</div>';
  }
}

function baselineCell(x) {
  const b = x.bundle;
  if (!b) {
    if (x.status === 'none') return '<span class="muted small">—</span>';
    if (x.status === 'active') return '<span class="muted small">Chưa lưu dữ liệu lần nào</span>';
    return '<span class="small err-text">Không có bản gốc, không có bản sao lưu dữ liệu</span>';
  }
  const chip = (ok, text) => `<span class="pill ${ok ? 'good' : 'warn'}">${ok ? '✓' : '✗'} ${esc(text)}</span>`;
  return `<div>${timeTag(Date.parse(b.exportedAt))} · ${esc(b.cookieCount)} cookie</div>
    ${b.cookiesUpdatedAt ? `<div class="cell-sub">Cookie cập nhật ${timeTag(Date.parse(b.cookiesUpdatedAt))}</div>` : ''}
    <div class="pills">${chip(b.measured, 'fingerprint')}${chip(Boolean(b.seeds), 'số nhiễu')}${chip(Boolean(b.cache), 'dữ liệu trình duyệt')}</div>`;
}

function fidelityCell(x, ref) {
  const f = x.fidelity;
  if (!f) return '<span class="muted small">Chưa đối chiếu</span>';
  const [text, tone] = VERDICT[f.verdict] ?? [f.verdict, 'neutral'];
  const s = f.summary;
  return `<span class="pill ${tone}"><span class="dot"></span>${esc(text)}</span>
    <div class="cell-sub">${esc(`${s.ok}/${s.total - s.skip} khớp${s.diff ? ` · ${s.diff} lệch` : ''}${s.known ? ` · ${s.known} khác đã biết` : ''}`)} · ${timeTag(f.at)}</div>
    ${f.gate ? `<div class="cell-sub ${f.gate.verdict === 'pass' ? '' : 'err-text'}">Cổng kiểm: ${f.gate.verdict === 'not-measured' ? 'chưa đo được' : `${f.gate.verdict === 'pass' ? 'đạt' : 'TRƯỢT'} ${esc(f.gate.passed)}/${esc(f.gate.total)}`}</div>` : ''}
    <button class="link-btn" type="button" data-report="${esc(ref)}">Xem phiếu đối chiếu</button>`;
}

function vaultProxyCell(x, v) {
  const p = x.proxy;
  if (!p) return x.status === 'none' ? '<span class="muted small">Tự gán khi tạo</span>' : '<span class="muted small">—</span>';
  if (p.missing) return `<span class="small err-text">Proxy #${esc(p.id)} không còn trong AdsPower</span>`;
  const over = p.used > v.proxyLimit;
  return `<span class="pill ${over ? 'bad' : p.needsChange ? 'warn' : p.test ? 'test' : ''}">#${esc(p.id)} · ${esc(p.used)}/${esc(v.proxyLimit)}</span>${over ? '<div class="cell-sub err-text">Vượt giới hạn</div>' : ''}${p.needsChange ? '<div class="cell-sub err-text">Từng chạy email đã xóa: cần đổi</div>' : ''}<div class="cell-sub">${esc(p.type)}${p.test ? ' · proxy thử' : ''}</div>`;
}

function mailboxLine(a) {
  const m = a.mailbox;
  if (!m) return '';
  if (!m.found) return '<div class="cell-sub err-text">Không có trong hệ thống email</div>';
  if (m.suspended) return '<div class="cell-sub err-text">Hộp thư đang bị khóa (suspended)</div>';
  if (!m.expiresAt) return `<div class="cell-sub">Hộp thư OK${m.tag ? ` · ${esc(m.tag)}` : ''}</div>`;
  const days = Math.floor((m.expiresAt - Date.now()) / 86_400_000);
  const cls = days <= 7 ? 'err-text' : '';
  return `<div class="cell-sub ${cls}">Hộp thư hết hạn ${esc(new Date(m.expiresAt).toLocaleDateString('vi-VN'))} (còn ${esc(days)} ngày)${m.tag ? ` · ${esc(m.tag)}` : ''}</div>`;
}

function latestLogin2(x) {
  return Object.entries(x.login ?? {}).sort((a, b) => b[1].at - a[1].at)[0] ?? null;
}

function loginLine(x) {
  if (x.status !== 'active') return '';
  const last = latestLogin2(x);
  if (!last) return '<div class="cell-sub">Đăng nhập: chưa kiểm</div>';
  const [site, r] = last;
  return `<div class="login-row" title="${esc(r.detail || '')}">${pill(r.status)}<span class="small muted">${esc(site)} · ${timeTag(r.at)}</span></div>`;
}

function profileLine(x) {
  if (!x.profile) return '';
  const name = x.profile.name ? ` ${esc(x.profile.name)}` : '';
  return `<div class="small">#${esc(x.profile.no || '?')}${name}</div>`;
}

function accountActions(a, v) {
  const free = freeSlots(v.limit, v.used);
  const noSlot = free <= 0 ? `disabled title="Hết chỗ (${v.used}/${v.limit}): xóa bớt một tài khoản trước"` : '';
  const ref = esc(`acc:${a.email}`);
  const busy = a.profile ? Boolean(busyOf(a.profile.id)) : false;
  const lock = busy || a.profile?.open ? 'disabled' : '';
  // Removing the email ends the account (profile and saved data go with it); "Xóa trình duyệt" keeps both.
  const removeBtn = `<button class="link-btn danger" type="button" data-vault="remove" data-ref="${ref}" ${lock}>Xóa email…</button>`;
  switch (a.status) {
    case 'none':
      return `<button class="btn btn-sm btn-primary" type="button" data-vault="create" data-ref="${ref}" ${v.canCreate ? noSlot : 'disabled'}>Tạo profile</button>
        <button class="btn btn-sm" type="button" data-vault="link" data-ref="${ref}">Gắn profile có sẵn…</button>
        ${removeBtn}`;
    case 'active': {
      const logged = ['ok', 'logged-in'].includes(latestLogin2(a)?.[1]?.status);
      return `<button class="btn btn-sm ${logged ? '' : 'btn-primary'}" type="button" data-vault="login" data-ref="${ref}" ${gateBlocked(a) ? 'disabled title="Trượt cổng kiểm: không dùng"' : lock}>Kiểm & đăng nhập</button>
        <button class="btn btn-sm" type="button" data-vault="store" data-ref="${ref}" ${lock}>Xóa trình duyệt…</button>
        ${a.bundle || a.fidelity ? `<button class="btn btn-sm" type="button" data-vault="check" data-ref="${ref}" ${lock}>Đối chiếu</button>` : ''}
        ${a.nameMismatch ? `<button class="btn btn-sm" type="button" data-vault="rename" data-ref="${ref}" ${busy ? 'disabled' : ''}>Đổi tên thành email</button>` : ''}
        <button class="link-btn" type="button" data-vault="unlink" data-ref="${ref}" ${busy ? 'disabled' : ''}>Bỏ gắn</button>
        ${removeBtn}`;
    }
    case 'stored':
      return `<button class="btn btn-sm btn-primary" type="button" data-vault="restore" data-ref="${ref}" ${noSlot}>Khôi phục</button>
        <button class="btn btn-sm" type="button" data-vault="renew" data-ref="${ref}" ${noSlot}>Gia hạn</button>
        ${removeBtn}`;
    case 'expired':
      return `<button class="btn btn-sm" type="button" data-vault="recreate" data-ref="${ref}" ${noSlot}>Khôi phục…</button>
        ${removeBtn}`;
    default:
      return `<button class="btn btn-sm" type="button" data-vault="unlink" data-ref="${ref}">Bỏ gắn</button>
        ${removeBtn}`;
  }
}

function unlinkedActions(u, v) {
  const free = freeSlots(v.limit, v.used);
  const noSlot = free <= 0 ? `disabled title="Hết chỗ (${v.used}/${v.limit})"` : '';
  const ref = esc(`unl:${u.profile.id}`);
  const busy = Boolean(busyOf(u.profile.id));
  switch (u.status) {
    case 'active':
      // A real profile with no email cannot be saved, so it cannot be deleted (rule 1): link it first.
      return `<button class="btn btn-sm btn-primary" type="button" data-vault="link-email" data-ref="${ref}" ${busy ? 'disabled' : ''}>Gắn email…</button>
        ${u.isTest ? `<button class="btn btn-sm" type="button" data-vault="store" data-ref="${ref}" ${busy || u.profile.open ? 'disabled' : ''}>Xóa trình duyệt…</button>` : ''}`;
    case 'stored':
      // Renewing ends in "save then delete", which needs an email (TEST exempt).
      return `<button class="btn btn-sm" type="button" data-vault="restore" data-ref="${ref}" ${noSlot}>Khôi phục</button>
        ${u.isTest ? `<button class="btn btn-sm" type="button" data-vault="renew" data-ref="${ref}" ${noSlot}>Gia hạn</button>` : ''}`;
    case 'expired':
      return `<button class="btn btn-sm" type="button" data-vault="recreate" data-ref="${ref}" ${noSlot}>Khôi phục…</button>`;
    default:
      return '';
  }
}

function renderVault() {
  const v = S.vault;
  if (!v) return;
  const accounts = v.accounts.filter((a) => S.vaultShowTest || !a.isTest);
  const unlinked = v.unlinked.filter((u) => S.vaultShowTest || !u.isTest);
  const by = (s) => accounts.filter((a) => a.status === s).length;
  const soon = [...accounts, ...unlinked].filter((x) => x.status === 'stored' && (x.daysLeft ?? 0) <= v.warnDays);
  const lim = knownLimit(v.limit, v.used);
  const free = freeSlots(v.limit, v.used);
  for (const e of [...S.vaultSel]) if (!accounts.some((a) => a.email === e && ['none', 'active'].includes(a.status))) S.vaultSel.delete(e);
  const selNone = accounts.filter((a) => S.vaultSel.has(a.email) && a.status === 'none');
  const selActive = accounts.filter((a) => S.vaultSel.has(a.email) && a.status === 'active');

  // Header: one summary line, warnings only when there is something to act on.
  const real = v.proxies.filter((p) => !p.test);
  const proxyFree = real.filter((p) => p.used < v.proxyLimit && !p.needsChange).length;
  const over = real.filter((p) => p.used > v.proxyLimit);
  const toChange = v.proxies.filter((p) => p.needsChange && (S.vaultShowTest || !p.test));
  const lost = by('expired') + by('lost');
  const parts = [
    `${lim == null ? `<strong>${v.used}</strong> profile · <span class="err-text">${WRONG_LIMIT_TEXT} (${esc(v.limitStated)}, ${esc(LIMIT_SOURCE[v.limitSource] ?? v.limitSource)})</span>` : `<strong>${v.used}/${lim}</strong> · ${Math.max(0, lim - v.used)} chỗ trống`} <button class="link-btn" type="button" data-vault="plan-limit" title="Hạn mức profile của tài khoản AdsPower: ${esc(LIMIT_SOURCE[v.limitSource] ?? v.limitSource)}">${v.limitSource === 'env' ? 'Hạn mức (.env)' : 'Sửa hạn mức'}</button>`,
    `<strong>${accounts.length}</strong> email`,
    by('stored') ? `${by('stored')} trong thùng rác` : '',
    by('none') ? `${by('none')} chưa có profile` : '',
    `proxy còn chỗ ${proxyFree}/${real.length}`,
  ].filter(Boolean);
  const alerts = [
    soon.length ? ['warn', `${soon.length} tài khoản còn ≤ ${v.warnDays} ngày trong thùng rác${soon.some(canRenew) ? ` <button class="btn btn-sm" type="button" data-vault="renew-soon" ${free <= 0 ? 'disabled' : ''}>Gia hạn ${soon.filter(canRenew).length}</button>` : ''}${soon.some((x) => !canRenew(x)) ? ` · ${soon.filter((x) => !canRenew(x)).length} profile chưa gắn email chỉ khôi phục được` : ''}`] : null,
    lost ? ['bad', `${lost} tài khoản hết hạn thùng rác hoặc mất profile`] : null,
    !v.mail.configured ? ['warn', 'Chưa có API key hệ thống email (Cài đặt)'] : v.mail.error ? ['bad', `Hệ thống email lỗi: ${esc(v.mail.error)}`] : null,
    // One line per proxy over the limit: which proxy, how full, who uses it.
    ...over.map((p) => ['bad', `<strong>Proxy #${esc(p.id)} vượt giới hạn: ${p.used}/${v.proxyLimit}</strong> · ${esc(p.type)} ${esc(p.host)}${p.port ? `:${esc(p.port)}` : ''}<br>Đang dùng: ${(p.users ?? []).map(esc).join(' · ')}`]),
    // One line per proxy that ran an email the owner removed: it is not given to a new email until changed.
    ...toChange.map((p) => {
      const gone = p.removed.filter((r) => !r.changed);
      return ['warn', `<strong>Proxy #${esc(p.id)} cần đổi</strong> · ${esc(p.type)} ${esc(p.host)}${p.port ? `:${esc(p.port)}` : ''}<br>Từng chạy email đã xóa: ${gone.map((r) => `${esc(r.email)} (xóa ${timeTag(r.removedAt)})`).join(' · ')}${p.used ? `<br>Đang dùng: ${(p.users ?? []).map(esc).join(' · ')}` : ''}<br>Chưa đổi thì không gán cho email mới. Đổi proxy này trong AdsPower rồi bấm <button class="btn btn-sm" type="button" data-vault="proxy-changed" data-ref="${esc(`px:${p.id}`)}">Đã đổi proxy</button>`];
    }),
  ].filter(Boolean);
  const hasTest = v.accounts.some((a) => a.isTest) || v.unlinked.some((u) => u.isTest) || v.removed.some((r) => r.isTest);
  const bulk = S.vaultSel.size
    ? `<span class="row-actions"><span class="bulk-count">Đã chọn ${S.vaultSel.size}</span>${selNone.length ? `<button class="btn btn-sm btn-primary" type="button" data-vault="create-selected" ${!v.canCreate ? 'disabled' : free < selNone.length ? `disabled title="Chỉ còn ${Math.max(0, free)} chỗ"` : ''}>Tạo profile cho ${selNone.length} email</button>` : ''}${selActive.length ? `<button class="btn btn-sm btn-primary" type="button" data-vault="login-selected">Kiểm & đăng nhập ${selActive.length}</button>` : ''}<button class="btn btn-sm btn-ghost" type="button" data-vault="clear-sel">Bỏ chọn</button></span>`
    : '<span></span>';
  $('#vault-head').innerHTML = `
    <div class="vault-row">
      <div class="slots">
        <div class="slots-label">${parts.join(' · ')}</div>
        ${lim == null ? '' : `<meter min="0" max="${lim}" low="${Math.floor(lim * 0.8)}" high="${lim - 1}" optimum="0" value="${v.used}" aria-label="Chỗ đã dùng ${v.used}/${lim}"></meter>`}
      </div>
      <div class="row-actions">
        <button class="btn btn-primary" type="button" data-vault="add">+ Thêm email</button>
        <button class="btn" type="button" data-vault="kernels">Bản nhân Chrome</button>
        <button class="btn" type="button" data-vault="settings">Cài đặt</button>
      </div>
    </div>
    ${alerts.map(([tone, html]) => `<div class="note ${tone}">${html}</div>`).join('')}
    ${S.vaultSel.size || hasTest ? `<div class="vault-row">${bulk}${hasTest ? `<label class="check small"><input type="checkbox" id="vault-test" ${S.vaultShowTest ? 'checked' : ''}><span>Hiện TEST</span></label>` : ''}</div>` : ''}`;

  const order = { expired: 0, lost: 0, stored: 1, none: 2, active: 3 };
  const rows = [...accounts].sort((a, b) => order[a.status] - order[b.status] || (a.daysLeft ?? 99) - (b.daysLeft ?? 99) || a.email.localeCompare(b.email));
  $('#vault').innerHTML = rows.length
    ? rows
        .map((a) => `<tr>
        <td>${['none', 'active'].includes(a.status) ? `<input type="checkbox" data-vault-sel="${esc(a.email)}" ${S.vaultSel.has(a.email) ? 'checked' : ''} aria-label="Chọn ${esc(a.email)}">` : ''}</td>
        <td><div class="cell-title">${esc(a.email)} ${a.isTest ? '<span class="pill test">TEST</span>' : ''}</div>${mailboxLine(a)}</td>
        <td>${statusCell(a, v)}${profileLine(a)}${a.status === 'active' ? gateLine(a) : ''}${loginLine(a)}${a.nameMismatch ? '<div class="cell-sub err-text">Tên profile khác email</div>' : ''}</td>
        <td>${vaultProxyCell(a, v)}</td>
        <td>${baselineCell(a)}</td>
        <td>${a.profile ? fidelityCell(a, `acc:${a.email}`) : '<span class="muted small">—</span>'}</td>
        <td class="col-actions"><div class="row-actions">${accountActions(a, v)}</div></td>
      </tr>`)
        .join('')
    : v.accounts.length
      ? `<tr><td colspan="7" class="empty"><strong>${v.accounts.length} email TEST đang ẩn</strong>Bật "Hiện TEST" để xem.</td></tr>`
      : '<tr><td colspan="7" class="empty"><strong>Chưa có email nào</strong>Bấm "+ Thêm email" để chọn từ hệ thống email hoặc dán danh sách.</td></tr>';

  $('#vault-unlinked-count').textContent = unlinked.length;
  $('#vault-unlinked').innerHTML = unlinked.length
    ? unlinked
        .sort((a, b) => order[a.status] - order[b.status] || (a.daysLeft ?? 99) - (b.daysLeft ?? 99))
        .map((u) => `<tr>
        <td class="num">${esc(u.profile.no || '?')}</td>
        <td title="${esc(u.profile.id)}"><div class="cell-title">${esc(u.profile.name || '(không tên)')} ${u.isTest ? '<span class="pill test">TEST</span>' : ''}</div><div class="cell-sub">${esc(u.profile.groupName || 'Chưa nhóm')}</div></td>
        <td>${statusCell(u, v)}${u.status === 'active' ? gateLine(u) : ''}</td>
        <td>${baselineCell(u)}</td>
        <td class="col-actions"><div class="row-actions">${unlinkedActions(u, v)}</div></td>
      </tr>`)
        .join('')
    : '<tr><td colspan="5" class="empty">Mọi profile đều đã gắn email.</td></tr>';

  const removed = v.removed.filter((r) => S.vaultShowTest || !r.isTest);
  $('#vault-removed-box').hidden = !removed.length;
  $('#vault-removed-count').textContent = removed.length;
  $('#vault-removed').innerHTML = removed
    .map((r) => `<tr>
      <td><div class="cell-title">${esc(r.email)} ${r.isTest ? '<span class="pill test">TEST</span>' : ''}</div>${r.profileNo ? `<div class="cell-sub">Profile #${esc(r.profileNo)} đã xóa cùng email</div>` : ''}</td>
      <td>${timeTag(r.removedAt)}</td>
      <td>${r.proxyId
        ? `<span class="pill ${r.proxyNeedsChange ? 'warn' : ''}">#${esc(r.proxyId)}</span>${r.proxyLabel ? `<div class="cell-sub">${esc(r.proxyLabel)}</div>` : ''}<div class="cell-sub ${r.proxyNeedsChange ? 'err-text' : ''}">${r.proxyMissing ? 'Proxy không còn trong AdsPower' : r.proxyNeedsChange ? 'Cần đổi proxy' : 'Proxy đã đổi'}</div>`
        : '<span class="muted small">Chưa từng có proxy</span>'}</td>
      <td>${r.purgedAt
        ? `<span class="pill">Đã xóa hẳn</span><div class="cell-sub">${timeTag(r.purgedAt)}</div>`
        : `<span class="pill ${r.daysLeft <= 1 ? 'bad' : 'warn'}"><span class="dot"></span>Xóa hẳn sau ${esc(r.daysLeft.toFixed(r.daysLeft < 1 ? 1 : 0))} ngày</span><div class="cell-sub">${esc(fullTime(r.purgeAt))}</div>`}</td>
      <td class="col-actions"><div class="row-actions">${r.purgedAt ? '' : `<button class="btn btn-sm" type="button" data-vault="restore-email" data-ref="${esc(`rm:${r.email}`)}">Hoàn tác</button>`}</div></td>
    </tr>`)
    .join('');
}

/** Removing an email ends the account: a second, typed confirmation before anything is deleted. */
function removeEmailDialog(a) {
  const v = S.vault;
  const p = a.profile;
  const does = [
    a.status === 'active' ? `Lưu dữ liệu lần cuối rồi <strong>xóa profile #${esc(p.no)} ${esc(p.name)}</strong> (vào thùng rác AdsPower 30 ngày).` : '',
    a.status === 'stored' ? `Profile #${esc(p.no)} đang ở thùng rác AdsPower: để nguyên ở đó cho tới khi AdsPower tự xóa.` : '',
    `Đưa <strong>${esc(a.email)}</strong> sang danh sách "Email đã xóa". Trong <strong>${esc(v.graceDays)} ngày</strong> còn bấm Hoàn tác được.`,
    `Sau ${esc(v.graceDays)} ngày: <strong>xóa hẳn</strong> mọi dữ liệu đã lưu của email này (cookie, fingerprint, bản sao dữ liệu trình duyệt). Không lấy lại được.`,
    a.proxy && !a.proxy.missing ? `Đánh dấu <strong>proxy #${esc(a.proxy.id)}</strong> là cần đổi: không gán cho email mới cho tới khi bạn đổi nó.` : '',
  ].filter(Boolean);
  openDialog({
    title: `Xóa email ${a.email}`,
    confirm: 'Xóa email và profile',
    danger: true,
    body: `
      <div class="note bad"><strong>Xóa email nghĩa là không dùng tài khoản này nữa.</strong> Khác với "Xóa trình duyệt", vốn giữ lại email và dữ liệu để khôi phục.</div>
      <ul class="plain">${does.map((x) => `<li>${x}</li>`).join('')}</ul>
      <label class="field"><span>Gõ lại đúng email để xác nhận: <code>${esc(a.email)}</code></span>
        <input class="input" id="f-confirm-email" autocomplete="off" spellcheck="false"></label>`,
    validate: (dlg) => {
      const input = $('#f-confirm-email', dlg);
      const match = input.value.trim().toLowerCase() === a.email;
      input.classList.toggle('ok', match);
      return match;
    },
    onConfirm: (dlg) => act('remove-email', { email: a.email, confirm: $('#f-confirm-email', dlg).value }).then(() => S.vaultSel.delete(a.email)),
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
  const v = String(r[which] ?? '');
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
      <div class="note ${g.verdict === 'pass' ? '' : 'warn'}"><strong>Cổng kiểm trên profile dựng lại:</strong> ${esc({ pass: `đạt ${g.passed}/${g.total}`, fail: `TRƯỢT, đạt ${g.passed}/${g.total}` }[g.verdict] ?? `chưa đo được (${g.error})`)}. Chỉ báo: profile không bị xóa hay sửa.</div>
      ${g.checks.length ? `<details ${g.verdict === 'fail' ? 'open' : ''}><summary class="small">Từng mục của cổng</summary><div class="table-wrap"><table class="mini"><thead><tr><th>Mục</th><th>Kết quả</th></tr></thead><tbody>${g.checks
        .map((c) => `<tr><td>${esc(c.id)}${c.detail ? `<div class="cell-sub">${esc(c.detail)}</div>` : ''}</td><td><span class="pill ${c.ok ? 'good' : c.enforced ? 'bad' : 'warn'}">${c.ok ? 'đạt' : c.enforced ? 'trượt' : 'chỉ báo'}</span></td></tr>`)
        .join('')}</tbody></table></div></details>` : ''}`;
  openDialog({
    title: `Phiếu đối chiếu · ${report.name}`,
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
      body: `<div class="note warn">Chưa tạo gì. Profile cũ đã hết hạn trong thùng rác, và bản dữ liệu đã lưu (${esc(x.bundle.file)}) được lưu không đo fingerprint nên máy này không dựng profile từ nó. Không còn profile gốc để đo lại; cookie vẫn nằm trong file đó (data/bundles/).</div>`,
    });
  }
  openDialog({
    title: `Khôi phục ${label}`,
    confirm: 'Tạo lại profile từ dữ liệu đã lưu',
    danger: true,
    body: `
      <div class="note warn">Profile cũ đã hết hạn trong thùng rác nên khôi phục sẽ <strong>tạo profile mới</strong> từ dữ liệu đã lưu lúc ${esc(fullTime(Date.parse(x.bundle.exportedAt)))}.</div>
      <div class="note"><strong>Sẽ khác bản gốc:</strong> ${esc(recreateDiffs(x.bundle))}. Cookie, UA, proxy${x.bundle.cache ? ' và dữ liệu trình duyệt' : ''} giữ nguyên. Xong sẽ tự đối chiếu.</div>
      `,
    onConfirm: () => act('restore', { files: [x.bundle.file], allowRecreate: true, verify: true }),
  });
}

function renewDialog(items) {
  openDialog({
    title: `Gia hạn ${items.length} tài khoản`,
    confirm: 'Gia hạn',
    body: `
      <div class="note">Lấy profile khỏi thùng rác, chép lại dữ liệu trình duyệt đã lưu, rồi lưu dữ liệu và xóa lại như nút Xóa trình duyệt (mở ẩn một lần, khoảng 15 giây). Vẫn đúng profile cũ, hạn 30 ngày tính lại từ bây giờ. Cần 1 chỗ trống trong lúc chạy.</div>
      <div class="note warn">Lưu không được thì dừng: profile đó nằm lại trong AdsPower (chiếm 1 chỗ) và được báo, không xóa bằng cách khác.</div>
      <ul class="plain">${items.map((x) => `<li>#${esc(x.profile.no)} ${esc(x.email ?? x.profile.name)} · còn ${esc(x.daysLeft)} ngày</li>`).join('')}</ul>`,
    onConfirm: () => act('renew', { profileIds: items.map((x) => x.profile.id) }),
  });
}

function settingsDialog() {
  const v = S.vault;
  openDialog({
    title: 'Cài đặt kho tài khoản',
    confirm: 'Lưu',
    body: `
      <label class="field"><span>Mỗi proxy dùng cho tối đa bao nhiêu tài khoản</span>
        <input class="input" id="f-limit" type="number" min="1" max="50" step="1" value="${esc(v.proxyLimit)}"></label>
      <div class="cell-sub">Tính cả tài khoản đang trong thùng rác.</div>
      <div class="proxy-strip">${v.proxies.filter((p) => !p.test).map((p) => `<span class="pill ${p.used > v.proxyLimit ? 'bad' : p.used === v.proxyLimit || p.needsChange ? 'warn' : 'good'}" title="${esc(p.type)} ${esc(p.host)}${(p.users ?? []).length ? ` · ${esc(p.users.join(', '))}` : ''}${(p.removed ?? []).length ? ` · email đã xóa: ${esc(p.removed.map((r) => r.email).join(', '))}` : ''}">#${esc(p.id)} ${esc(p.used)}/${esc(v.proxyLimit)}${p.needsChange ? ' · cần đổi' : ''}</span>`).join('')}</div>
      <label class="field"><span>API key hệ thống email</span>
        <input class="input" id="f-mailkey" type="password" autocomplete="off" spellcheck="false" placeholder="${v.mail.configured ? 'Đã có key: nhập để thay' : 'Chưa có key'}"></label>
      <div class="cell-sub">Key được kiểm tra trước khi lưu và không hiện lại.${v.mail.configured ? ` Đang đọc được ${esc(v.mail.mailboxes ?? '?')} hộp thư.` : ''}</div>`,
    validate: (dlg) => {
      const n = Number($('#f-limit', dlg).value);
      return Number.isInteger(n) && n >= 1 && n <= 50;
    },
    onConfirm: async (dlg) => {
      const body = { proxyLimit: Number($('#f-limit', dlg).value) };
      const key = $('#f-mailkey', dlg).value.trim();
      if (key) body.emailApiKey = key;
      try {
        const r = await api('/api/settings', body);
        toast(r.mail ? `Đã lưu. Key email dùng được (${r.mail.domains} domain).` : 'Đã lưu cài đặt');
        loadVault();
      } catch (err) {
        toast(err.message, 'bad');
        throw err;
      }
    },
  });
}

/** Plan limit (owner 2026-12-02: default 52, editable). UI_PROFILE_LIMIT in .env wins and makes this read-only. */
function planLimitDialog() {
  const v = S.vault;
  const env = v.limitSource === 'env';
  const src = LIMIT_SOURCE[v.limitSource] ?? v.limitSource;
  const max = v.limitMax ?? 10000;
  openDialog({
    title: 'Hạn mức profile',
    confirm: env ? 'Đóng' : 'Lưu',
    viewOnly: env,
    body: `
      <div class="note">AdsPower không trả hạn mức qua API. Dashboard dùng: UI_PROFILE_LIMIT trong .env nếu có; không thì số mới hơn giữa số bạn đặt ở đây và số AdsPower báo khi từ chối tạo profile; không thì 52.</div>
      <label class="field"><span>Số profile tối đa của tài khoản AdsPower</span>
        <input class="input" id="f-plan" type="number" min="1" max="${esc(max)}" step="1" value="${esc(v.limitStated)}" ${env ? 'readonly' : ''}></label>
      <div class="cell-sub">Đang dùng ${esc(v.limitStated)} (${esc(src)}${v.limitAt ? `, ${timeTag(v.limitAt)}` : ''}) · đang có ${esc(v.used)} profile.${v.limitDisproved ? ' <span class="err-text">Số này nhỏ hơn số profile đang có nên chắc chắn sai: dashboard không chặn theo nó.</span>' : ''}</div>
      ${env ? '<div class="note warn">Số trong .env thắng: muốn đổi thì sửa UI_PROFILE_LIMIT trong .env rồi chạy lại dashboard.</div>' : ''}`,
    validate: (dlg) => {
      if (env) return true;
      const n = Number($('#f-plan', dlg).value);
      return Number.isInteger(n) && n >= 1 && n <= max;
    },
    onConfirm: async (dlg) => {
      if (env) return;
      try {
        const r = await api('/api/plan-limit', { limit: Number($('#f-plan', dlg).value) });
        toast(`Đã lưu hạn mức ${r.plan.stated} profile`);
        loadVault();
      } catch (err) {
        toast(err.message, 'bad');
        throw err;
      }
    },
  });
}

function addEmailsDialog() {
  openDialog({
    title: 'Thêm email vào kho',
    confirm: 'Thêm vào kho',
    wide: true,
    body: `
      <div class="cell-sub">Email trùng tên một profile sẽ tự gắn với profile đó.</div>
      <div class="field"><span>Chọn từ hệ thống email</span>
        <input class="input" id="f-mb-q" type="search" placeholder="Lọc theo email, tag, category…" autocomplete="off">
      </div>
      <div class="table-wrap mb-wrap"><table class="mini"><thead><tr><th><input type="checkbox" id="f-mb-all" aria-label="Chọn tất cả email đang hiện"></th><th>Email</th><th>Hết hạn</th><th>Tag / category</th></tr></thead><tbody id="f-mb-list"><tr><td colspan="4" class="muted">Đang đọc hộp thư…</td></tr></tbody></table></div>
      <label class="field"><span>Hoặc dán danh sách (mỗi dòng một email)</span>
        <textarea class="input textarea" id="f-paste" rows="5" spellcheck="false" placeholder="a@example.com&#10;b@example.com"></textarea></label>
      <div class="cell-sub" id="f-add-count">Chưa chọn email nào</div>`,
    validate: (dlg) => {
      const n = $$('[data-mb]:checked', dlg).length + $('#f-paste', dlg).value.split(/[\s,;]+/).filter((x) => x.includes('@')).length;
      $('#f-add-count', dlg).textContent = n ? `${n} email sẽ được thêm (email đã có trong kho được bỏ qua)` : 'Chưa chọn email nào';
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
  let boxes = [];
  const draw = () => {
    const q = $('#f-mb-q', dlg).value.trim().toLowerCase();
    const shown = boxes.filter((m) => !q || [m.email, m.tag, m.category, m.note].some((x) => String(x ?? '').toLowerCase().includes(q)));
    $('#f-mb-list', dlg).innerHTML = shown.length
      ? shown
          .map((m) => `<tr class="${m.inVault ? 'muted' : ''}">
          <td><input type="checkbox" data-mb="${esc(m.email)}" ${m.inVault ? 'disabled' : ''} aria-label="Chọn ${esc(m.email)}"></td>
          <td>${esc(m.email)}${m.inVault ? ' <span class="pill">đã trong kho</span>' : ''}${m.suspended ? ' <span class="pill bad">khóa</span>' : ''}</td>
          <td>${m.expiresAt ? esc(new Date(m.expiresAt).toLocaleDateString('vi-VN')) : '—'}</td>
          <td class="small">${esc([m.tag, m.category].filter(Boolean).join(' · ') || '—')}</td>
        </tr>`)
          .join('')
      : '<tr><td colspan="4" class="muted">Không có hộp thư nào khớp</td></tr>';
  };
  api('/api/mailboxes')
    .then((r) => {
      boxes = r.mailboxes.sort((a, b) => Number(a.inVault) - Number(b.inVault) || a.email.localeCompare(b.email));
      draw();
    })
    .catch((err) => {
      $('#f-mb-list', dlg).innerHTML = `<tr><td colspan="4" class="err-text">${esc(err.message)}</td></tr>`;
    });
  $('#f-mb-q', dlg).addEventListener('input', draw);
  $('#f-mb-all', dlg).addEventListener('change', (e) => {
    $$('[data-mb]:not(:disabled)', dlg).forEach((i) => (i.checked = e.target.checked));
    dlg.dispatchEvent(new Event('change'));
  });
}

const LOGIN_SITE = () => S.sites.find((x) => x.canLogin)?.site ?? 'claude.ai';
function loginAfterBox() {
  return `<label class="check"><input type="checkbox" id="f-then-login" checked><span>Sau khi gắn: kiểm đăng nhập ${esc(LOGIN_SITE())}, chỉ đăng nhập nếu đang mất đăng nhập<small>Profile đã đăng nhập sẵn thì chỉ ghi nhận "Còn đăng nhập", không đăng nhập lại. Cửa sổ trình duyệt sẽ hiện; nếu gặp captcha bạn phải giải tay trong 180 giây.</small></span></label>`;
}

function linkPreview(profile, email) {
  if (!profile || !email) return '';
  if (/^test/i.test(email)) email = `TEST${email.slice(4)}`; // same rule as profileNameFor (accounts.js)
  const same = profile.name === email;
  return same
    ? `<div class="note">Tên profile đã là ${esc(email)}: chỉ gắn, không đổi tên.</div>`
    : `<div class="note warn">Profile <strong>#${esc(profile.no)}</strong> sẽ được <strong>đổi tên</strong> trong AdsPower:<br><code>${esc(profile.name || '(không tên)')}</code> → <code>${esc(email)}</code></div>`;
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
    confirm: 'Gắn và đổi tên',
    body: `
      <label class="field"><span>Profile</span><select class="input" id="f-prof">${choices
        .map((u) => `<option value="${esc(u.profile.id)}">#${esc(u.profile.no)} ${esc(u.profile.name || '(không tên)')}${u.isTest ? ' (TEST)' : ''}</option>`)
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
    confirm: 'Gắn và đổi tên',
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

function createDialog(emails) {
  const v = S.vault;
  openDialog({
    title: `Tạo profile cho ${emails.length} email`,
    confirm: 'Tạo profile',
    body: `
      <div class="note">Mỗi email một profile mới, tên = email. Bản Chrome theo tỉ lệ, proxy tự gán (tối đa ${esc(v.proxyLimit)} tài khoản/proxy). ${knownLimit(v.limit, v.used) == null ? `Đang có ${esc(v.used)} profile, ${esc(WRONG_LIMIT_TEXT)}: không chặn trước, nếu đầy AdsPower sẽ từ chối và việc sẽ báo lại.` : `Còn ${esc(Math.max(0, v.limit - v.used))} chỗ trống.`}</div>
      <label class="field"><span>Nhóm</span><select class="input" id="f-group"><option value="0">Chưa nhóm</option>${(S.snap?.groups ?? []).map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('')}</select></label>
      <ul class="plain">${emails.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>
      <div class="cell-sub">Tạo xong, profile được mở ẩn để qua cổng kiểm (khoảng 15 giây). Trượt thì bị xóa ngay (profile còn rỗng) hoặc bị khóa, kèm lý do. Đạt thì bấm "Kiểm & đăng nhập" để đăng nhập.</div>`,
    onConfirm: (dlg) => act('create', { emails, groupId: $('#f-group', dlg).value }).then(() => {
      S.vaultSel.clear();
      setTimeout(loadVault, 3000);
    }),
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
        <td><button class="icon-btn" type="button" data-k-remove="${i}" aria-label="Bỏ Chrome ${esc(r.version)}">×</button></td>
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
    title: 'Bản nhân Chrome và tỉ lệ',
    confirm: 'Lưu tỉ lệ',
    wide: true,
    body: `
      <div class="cell-sub">Mỗi profile mới lấy ngẫu nhiên một bản trong các bản còn thiếu so với tỉ lệ, nên tổng số luôn bám tỉ lệ (0 = không dùng cho profile mới). Khôi phục giữ bản cũ.${k.chances?.length ? ` Xác suất ở lần tạo tới: ${k.chances.map((c) => `Chrome ${esc(c.version)} ${esc(c.pct)}%`).join(' · ')}.` : ''}</div>
      <div class="table-wrap"><table class="mini"><thead><tr><th>Bản</th><th>Trên máy</th><th>Tỉ lệ</th><th>Mục tiêu</th><th>Thực tế</th><th></th></tr></thead>
        <tbody id="k-rows">${kernelRows(k, rows)}</tbody></table></div>
      <div class="row-actions"><select class="input" id="k-add" aria-label="Bản Chrome để thêm">${addOptions()}</select><button class="btn btn-sm" type="button" id="k-add-btn">Thêm bản</button></div>
      <h3 class="sub-head">Phân bố hiện tại (${k.profiles.length} profile)</h3>
      ${k.profiles.length ? '' : '<div class="cell-sub">Chưa có profile nào gắn với email trong kho.</div>'}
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
        await api('/api/kernels', { versions: rows.map((r) => ({ version: r.version, weight: r.weight })) });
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
  dlg.addEventListener('click', (e) => {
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
  });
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
  const x = vaultItem(ref);
  const pid = x?.profile?.id;
  switch (kind) {
    case 'add': return addEmailsDialog();
    case 'settings': return settingsDialog();
    case 'kernels': return kernelsDialog();
    case 'plan-limit': return planLimitDialog();
    case 'create': return createDialog([x.email]);
    case 'create-selected': return createDialog(v.accounts.filter((a) => S.vaultSel.has(a.email) && a.status === 'none').map((a) => a.email));
    case 'login-selected': return runAction('login', v.accounts.filter((a) => S.vaultSel.has(a.email) && a.status === 'active').map((a) => a.profile.id));
    case 'login': return runAction('login', [pid]);
    case 'clear-sel': S.vaultSel.clear(); return renderVault();
    case 'link': return linkDialog(x);
    case 'link-email': return linkEmailDialog(x);
    case 'rename': return act('link', { email: x.email, profileId: pid }).then(() => setTimeout(loadVault, 2500)).catch(() => {});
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
        confirm: 'Đã đổi, dùng lại được',
        body: `<div class="note">Chỉ xác nhận khi bạn đã đổi proxy #${esc(proxyId)} trong AdsPower sang địa chỉ khác. Sau đó proxy này lại được gán cho email mới. Các email đã xóa vẫn nằm trong lịch sử của nó.</div>`,
        onConfirm: () => api('/api/accounts/proxy-changed', { proxyId }).then(() => {
          toast(`Proxy #${proxyId}: đã bỏ đánh dấu cần đổi`);
          loadVault();
        }, (err) => {
          toast(err.message, 'bad');
          throw err;
        }),
      });
    }
    case 'store': return deleteDialog([pid], { store: true });
    case 'check': return act('fidelity', { profileIds: [pid] }).catch(() => {});
    case 'restore':
      return x.bundle
        ? act('restore', { files: [x.bundle.file], verify: true }).catch(() => {})
        : act('restore-bin', { profileIds: [pid] }).catch(() => {});
    case 'renew': return renewDialog([x]);
    case 'renew-soon':
      return renewDialog([...v.accounts, ...v.unlinked].filter((y) => y.status === 'stored' && canRenew(y) && (S.vaultShowTest || !y.isTest) && (y.daysLeft ?? 0) <= v.warnDays));
    case 'recreate': return recreateDialog(x);
  }
}

// ---- actions dispatch ----------------------------------------------------------------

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
  setTimeout(() => el.remove(), tone === 'bad' ? 8000 : 4000);
}

// ---- events --------------------------------------------------------------------------

document.addEventListener('click', (e) => {
  const t = e.target.closest('button, [data-view-job], input[type="checkbox"]');
  if (!e.target.closest('#menu') && !e.target.closest('[data-menu]')) closeMenu();
  if (!t) return;
  const d = t.dataset;

  if (d.tab) {
    S.tab = d.tab;
    renderTabs();
  } else if (d.filter || d.filterJump) {
    S.filter = d.filter || d.filterJump;
    S.tab = 'profiles';
    $$('[data-filter]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filter === S.filter)));
    renderTabs();
    renderProfiles();
  } else if ('clearFilter' in d) {
    S.q = '';
    S.group = '';
    S.filter = 'all';
    $('#q').value = '';
    $$('[data-filter]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filter === 'all')));
    renderProfiles();
  } else if (d.select) {
    if (t.checked) S.selected.add(d.select);
    else S.selected.delete(d.select);
    renderProfiles();
  } else if (t.id === 'check-all') {
    const rows = filtered();
    if (t.checked) rows.forEach((p) => S.selected.add(p.id));
    else rows.forEach((p) => S.selected.delete(p.id));
    renderProfiles();
  } else if (d.act) {
    runAction(d.act, [d.id]);
  } else if (d.vault) {
    vaultAction(d.vault, d.ref);
  } else if (d.vaultSel) {
    if (t.checked) S.vaultSel.add(d.vaultSel);
    else S.vaultSel.delete(d.vaultSel);
    renderVault();
  } else if (d.report) {
    showReport(vaultItem(d.report)?.profile?.id ?? d.report);
  } else if (t.id === 'vault-test') {
    S.vaultShowTest = t.checked;
    renderVault();
  } else if (d.menu) {
    const menu = $('#menu');
    if (!menu.hidden && menu.dataset.id === d.menu) closeMenu();
    else openMenu(t, d.menu);
  } else if (d.menuAct) {
    const id = $('#menu').dataset.id;
    closeMenu();
    runAction(d.menuAct, [id]);
  } else if (d.bulk) {
    if (d.bulk === 'clear') {
      S.selected.clear();
      renderProfiles();
    } else runAction(d.bulk, [...S.selected]);
  } else if (d.cancel) {
    api(`/api/jobs/${encodeURIComponent(d.cancel)}/cancel`, {}).then(({ job }) => {
      upsertJob(job);
      renderActivity();
    }, (err) => toast(err.message, 'bad'));
  } else if (d.viewJob) {
    S.follow = false;
    S.viewJob = d.viewJob;
    renderActivity();
    renderLog(true);
  } else if (d.bundleImport) {
    importDialog(d.bundleImport, false);
  } else if (d.bundleRestore) {
    importDialog(d.bundleRestore, true);
  } else if (t.id === 'btn-follow') {
    S.follow = true;
    renderActivity();
    renderLog(true);
  } else if (t.id === 'btn-refresh') {
    t.disabled = true;
    t.textContent = 'Đang làm mới…';
    api('/api/refresh', {})
      .then(({ snapshot }) => {
        S.snap = snapshot;
        renderHeader();
        renderStats();
        renderProfiles();
        if (S.tab === 'bundles') loadBundles();
        if (S.tab === 'vault') loadVault();
      })
      .catch((err) => toast(err.message, 'bad'))
      .finally(() => {
        t.disabled = false;
        t.textContent = 'Làm mới';
      });
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMenu();
  if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset?.viewJob) {
    e.preventDefault();
    e.target.click();
  }
});

$('#q').addEventListener('input', (e) => {
  S.q = e.target.value;
  renderProfiles();
});
$('#group').addEventListener('change', (e) => {
  S.group = e.target.value;
  renderProfiles();
});
window.addEventListener('resize', closeMenu);
window.addEventListener('scroll', closeMenu);

setInterval(() => {
  $$('time[data-ts]').forEach((t) => (t.textContent = ago(Number(t.dataset.ts))));
  const job = viewedJob();
  if (job?.status === 'running') {
    const meta = $('#activity .job-meta');
    if (meta && job.startedAt) meta.textContent = `Bắt đầu ${clock(job.startedAt)} · ${duration(job.startedAt)}`;
  }
}, 1000);

connect();
