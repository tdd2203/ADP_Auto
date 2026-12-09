// Email list from a file the owner picks in the "Tạo profile" dialog: .xlsx, .csv or .txt, read in the browser only.
// Only the email addresses and their start pages (column "tab", owner 2026-12-03) come out of here. Every other
// column (passwords, proxy, cookies...) stays inside
// this function: nothing is sent, logged or stored. No library: an .xlsx is a zip, unpacked with the browser's own
// DecompressionStream('deflate-raw'); its XML is read with a few regular expressions (shared strings, inline strings).
// Proxy columns are ignored entirely (owner 2026-12-03: the dashboard assigns proxies).
'use strict';
(function (root) {
  const EMAIL_RE = /^[^\s@:;,|<>()\\\/"=]+@(?:[^\s@:;,|<>()\\\/"'=.]+\.)+(?:\p{L}{2,24}|xn--[a-z0-9-]{2,})$/iu; // as src/ui/accounts.js
  const MAX_BYTES = 20 * 1024 * 1024;

  const SECRET_KEY_RE = /(^|[_.-]|api|access|auth|refresh|id|client)(token|key|pass|passwd|password|pwd|secret|code|sig|signature|auth|session|sessionid|otp)$/i;
  const CAMEL_SECRET_RE = /[a-z0-9](Token|Key|Pass|Passwd|Password|Pwd|Secret|Code|Sig|Signature|Auth|Session|SessionId|Otp)$/;
  /** Every key of the query and of the hash ("#token=x", "#/cb?token=x&y=1"). */
  const urlKeys = (url) => {
    const hash = url.hash.replace(/^#/, '');
    const part = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : hash;
    return [...url.searchParams.keys(), ...part.split('&').filter((x) => x.includes('=')).map((x) => x.slice(0, x.indexOf('=')))];
  };
  const secretKey = (k) => SECRET_KEY_RE.test(k) || CAMEL_SECRET_RE.test(k);
  function tabSecret(u) {
    let url;
    try {
      url = new URL(u);
    } catch {
      return true;
    }
    if (url.username || url.password) return true;
    return urlKeys(url).some(secretKey);
  }

  const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  const unxml = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    return ENTITY[e.toLowerCase()] ?? m;
  });

  async function inflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  /** The files of a zip, by name -> async () => bytes. Only stored and deflate entries (what .xlsx uses). */
  function unzip(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
      if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) throw new Error('File .xlsx hỏng (không đọc được mục lục zip)');
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    const names = new TextDecoder();
    const files = new Map();
    for (let n = 0; n < count; n++) {
      if (view.getUint32(at, true) !== 0x02014b50) throw new Error('File .xlsx hỏng (mục lục zip sai)');
      const method = view.getUint16(at + 10, true);
      const size = view.getUint32(at + 20, true);
      const nameLen = view.getUint16(at + 28, true);
      const extraLen = view.getUint16(at + 30, true);
      const commentLen = view.getUint16(at + 32, true);
      const local = view.getUint32(at + 42, true);
      const name = names.decode(bytes.subarray(at + 46, at + 46 + nameLen));
      files.set(name, async () => {
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        const data = bytes.subarray(start, start + size);
        if (method === 0) return data;
        if (method === 8) return inflate(data);
        throw new Error('File .xlsx nén kiểu lạ');
      });
      at += 46 + nameLen + extraLen + commentLen;
    }
    return files;
  }

  const colIndex = (ref) => {
    const letters = String(ref ?? '').match(/^[A-Z]+/i)?.[0].toUpperCase() ?? '';
    let n = 0;
    for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  };
  const attr = (attrs, name) => attrs.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1] ?? null;
  const texts = (xml) => [...String(xml).matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g)].map((m) => unxml(m[1] ?? '')).join('');

  /** Rows of the first sheet of an .xlsx, as arrays of strings. */
  async function xlsxRows(bytes) {
    const files = unzip(bytes);
    const read = async (name) => (files.has(name) ? new TextDecoder().decode(await files.get(name)()) : null);
    let sheetName = null;
    const book = await read('xl/workbook.xml');
    const rels = await read('xl/_rels/workbook.xml.rels');
    const first = book?.match(/<sheet\b([^>]*)\/?>/)?.[1];
    const rid = first && (attr(first, 'r:id') ?? attr(first, 'id'));
    if (rid && rels) {
      const rel = [...rels.matchAll(/<Relationship\b([^>]*)\/?>/g)].map((m) => m[1]).find((a) => attr(a, 'Id') === rid);
      const target = rel && attr(rel, 'Target');
      if (target) sheetName = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    }
    if (!sheetName || !files.has(sheetName)) {
      sheetName = [...files.keys()].filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))[0];
    }
    if (!sheetName) throw new Error('File .xlsx không có trang tính nào');
    const shared = [...String((await read('xl/sharedStrings.xml')) ?? '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')));
    const sheet = await read(sheetName);
    const rows = [];
    for (const row of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      let next = 0;
      for (const c of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(c[1], 'r');
        const at = ref ? colIndex(ref) : next;
        next = at + 1;
        const type = attr(c[1], 't');
        const body = c[2] ?? '';
        let value = '';
        if (type === 'inlineStr') value = texts(body.match(/<is\b[^>]*>([\s\S]*?)<\/is>/)?.[1] ?? '');
        else {
          const v = unxml(body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1] ?? '');
          value = type === 's' ? shared[Number(v)] ?? '' : v;
        }
        cells[at] = value;
      }
      rows.push(Array.from(cells, (x) => x ?? ''));
    }
    return rows;
  }

  /** Rows of a CSV (quotes, doubled quotes, line breaks inside quotes); the delimiter is guessed from the first line. */
  function csvRows(text) {
    const firstLine = text.split(/\r?\n/, 1)[0];
    const delim = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"' && cell === '') quoted = true;
      else if (ch === delim) { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
      } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  /**
   * The emails of a file: the column headed "name" if there is one (its other cells count as "not an email"),
   * else every email-shaped cell. De-duplicated without regard to case or spaces.
   * With a "name" column, a "tab" (or "tabs") column gives each email its start pages: http(s) URLs split on
   * new lines, commas or semicolons, as in the batch template (template.js parseTabs).
   * @returns {Promise<{emails:string[], tabs:Object<string,string[]>, taken:number, duplicates:number, notEmail:number, column:boolean}>}
   */
  async function readEmailFile(name, data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.length > MAX_BYTES) throw new Error('File quá lớn (tối đa 20 MB)');
    const ext = String(name).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
    let rows;
    if (ext === 'xlsx') rows = await xlsxRows(bytes);
    else if (ext === 'csv' || ext === 'txt') {
      const text = new TextDecoder().decode(bytes).replace(/^﻿/, '');
      rows = ext === 'csv' ? csvRows(text) : text.split(/\r?\n/).map((line) => line.split(/[\s,;]+/));
    } else throw new Error('Chỉ đọc file .xlsx, .csv hoặc .txt');
    const head = (rows[0] ?? []).map((c) => String(c).trim().toLowerCase());
    const col = head.indexOf('name');
    const tabCol = col >= 0 ? head.findIndex((h) => h === 'tab' || h === 'tabs') : -1;
    const tabs = {};
    let tabsDropped = 0;
    let cells;
    let notEmail = 0;
    if (col >= 0) {
      cells = [];
      for (const r of rows.slice(1)) {
        const v = String(r[col] ?? '').trim();
        if (!v) continue;
        if (EMAIL_RE.test(v)) {
          cells.push(v);
          const all = tabCol >= 0 ? String(r[tabCol] ?? '').split(/[\r\n,;]+/).map((u) => u.trim()).filter((u) => /^https?:\/\/\S+$/i.test(u)) : [];
          // A page with a login or a key in it never leaves this function (the same rule as actions.js tabSecret).
          const urls = all.filter((u) => !tabSecret(u));
          tabsDropped += all.length - urls.length;
          if (urls.length) tabs[v.toLowerCase()] = [...new Set([...(tabs[v.toLowerCase()] ?? []), ...urls])];
        } else notEmail++;
      }
    } else {
      cells = rows.flat().map((c) => String(c).trim()).filter((c) => EMAIL_RE.test(c));
      notEmail = rows.flat().filter((c) => String(c).includes('@') && !EMAIL_RE.test(String(c).trim())).length;
    }
    const seen = new Set();
    const emails = [];
    for (const c of cells) {
      const e = c.toLowerCase();
      if (seen.has(e)) continue;
      seen.add(e);
      emails.push(e);
    }
    return { emails, tabs, tabsDropped, taken: emails.length, duplicates: cells.length - emails.length, notEmail, column: col >= 0 };
  }

  root.EmailFile = { readEmailFile, csvRows, EMAIL_RE, tabSecret };
})(typeof window !== 'undefined' ? window : globalThis);

// The ledger of edits made in place (owner 2026-12-05, «ấn enter là lưu luôn đừng thể hiện thời gian load hay chờ»): ONE mechanism
// for the name, group and note of a profile and the name, note and tags of a proxy. It lives in this file because it is already
// served as a static file and loads before views.js and app.js; it touches no page element, so a test can run it as it is.
//   commit  shows the typed value at once, then writes behind: one request at a time per cell, the last typed wins.
//   reapply puts every still-unwritten value back over a list that was just read again (a snapshot, the proxy book).
//   Only the LAST write of a cell speaks when it fails: the cell goes back to the last confirmed value and one toast says so.
//   Newer writes behind it: a failed older one is silent (the newer one decides).
//   A write nobody knows the end of marks the cell with a small STATIC mark (no spinner) until the next read of that kind.
(function (root) {
  const isUnknown = (err) => !err?.status || err.status === 504;
  function createEditLedger({ toast = () => {}, unknownText = 'Chưa rõ: Làm mới', unknownResult = isUnknown } = {}) {
    const pending = new Map(); // "entity:field:id" -> { n, base, show, restore, queue }
    const unsure = new Set();
    const keyOf = (entity, field, id) => `${entity}:${field}:${id}`;
    function commit({ entity, field, id, value, prev, failed, show, request, finish, baseOf, restoreTo, paint = () => {} }) {
      const k = keyOf(entity, field, id);
      let e = pending.get(k);
      if (!e) {
        e = { n: 0, base: prev, queue: Promise.resolve(), restore: restoreTo ?? (() => show(prev)), show: null };
        pending.set(k, e);
      }
      const mine = ++e.n;
      e.show = () => show(value);
      unsure.delete(k);
      e.show();
      paint();
      const run = e.queue.then(async () => {
        try {
          const answer = await request(e.base, value);
          finish(answer);
          e.restore = () => finish(answer);
          if (baseOf) e.base = baseOf(answer) ?? e.base;
          if (e.n !== mine) e.show(); // the answer must not wipe a newer typed value
        } catch (err) {
          if (e.n === mine) {
            if (unknownResult(err)) {
              unsure.add(k);
              toast(unknownText);
            } else {
              e.restore();
              toast(failed);
            }
          }
        } finally {
          if (e.n === mine) pending.delete(k);
          paint();
        }
      });
      e.queue = run;
      return run;
    }
    return {
      commit,
      /** After a list of this kind was replaced by a read: what is still being written shows again. */
      reapply(entity, only) {
        for (const [k, e] of pending) if (k.startsWith(`${entity}:`) && (!only || only(k.split(':').slice(2).join(':')))) e.show?.();
      },
      /** A read of this kind arrived: it confirms whatever the cells hold, so the marks go. */
      read(entity) {
        for (const k of [...unsure]) if (k.startsWith(`${entity}:`)) unsure.delete(k);
      },
      markUnsure: (entity, field, id) => { unsure.add(keyOf(entity, field, id)); },
      isUnsure: (entity, field, id) => unsure.has(keyOf(entity, field, id)),
      marks: () => [...unsure].sort(),
      isPending: (entity, field, id) => pending.has(keyOf(entity, field, id)),
    };
  }
  root.EditLedger = { create: createEditLedger };
})(typeof window !== 'undefined' ? window : globalThis);

// The rules of the job popup and its bubble (owner 2026-12-05), pure so that a test can run them as they are.
(function (root) {
  const FOLD_MS = 4000; // a job that ended well folds into its bubble after this
  const GONE_MS = 10000; // and the bubble goes after this more
  const FADE_MS = 300; // the bubble fades out over this (css opacity transition), it never just vanishes
  /** May a finished, good job fold by itself? Not when the owner opened the popup after the timer was armed, nor with a captcha, nor when another job is viewed. */
  const mayFold = ({ armedAt, openedAt = 0, captcha = 0, viewed = true }) => viewed && !captcha && !(openedAt >= armedAt);
  /** May the bubble go? Only a job that ended well and needs nobody, and only when the owner did not open it again since it folded. */
  const mayVanish = ({ status, needsOwner, foldedAt, openedAt = 0 }) => status === 'done' && !needsOwner && !(openedAt >= foldedAt);
  /** The room the page keeps free at its bottom: from the window's bottom to the top of the highest thing shown (popup, bubble, tick bar), plus a gap. */
  const reserve = ({ innerHeight, tops = [], gap = 24 }) => (tops.length ? Math.max(0, Math.round(innerHeight - Math.min(...tops))) + gap : 0);
  root.TrayRules = { FOLD_MS, GONE_MS, FADE_MS, mayFold, mayVanish, reserve };
})(typeof window !== 'undefined' ? window : globalThis);
