// Read an AdsPower batch-import template (.xlsx / .csv / .tsv) into profile records, with no
// dependency. Ported from the reference batch script (parseXlsxBuffer / parseDelimitedText /
// parseTemplateFile / buildProxyPayload), with ONE deliberate difference: a row without a proxy is an
// ERROR here. The reference turned `noproxy` into proxy_soft:'no_proxy'; this project never creates a
// profile on the real IP (owner rule: proxy mandatory).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/** proxytype dropdown values the official .xlsx template lists in helper rows at the bottom. */
export const TEMPLATE_HELPER_VALUES = new Set([
  'noproxy', 'adspowerauto', 'http', 'https', 'socks5', 'ssh', 'brightdata', 'brightdatahttps',
  'brightdatasocks5', 'brightauto', 'oxylabsauto', 'ipfoxyauto', 'ipfoxyautosocks5', 'kookauto',
  'kookautosocks5', 'proxy302auto', 'proxy302autosocks5', 'lumiproxyauto', 'lumiproxyautosocks5',
  'sxorgauto', 'floppyauto', 'adsmobileauto',
]);

function decodeXmlEntities(str) {
  return String(str)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&'); // last, so "&amp;lt;" stays the literal text "&lt;"
}

function colLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) idx = idx * 26 + (letters.charCodeAt(i) - 64);
  return idx - 1;
}

/** Entries of a ZIP buffer (stored or deflated), name -> Buffer. */
export function readZipEntries(buffer) {
  let eocd = -1;
  const min = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= min; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error('not a valid .xlsx file (ZIP end-of-central-directory not found)');
  const count = buffer.readUInt16LE(eocd + 10);
  let ptr = buffer.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(ptr) !== 0x02014b50) throw new Error('not a valid .xlsx file (bad ZIP central directory)');
    const method = buffer.readUInt16LE(ptr + 10);
    const compressedSize = buffer.readUInt32LE(ptr + 20);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const local = buffer.readUInt32LE(ptr + 42);
    const name = buffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + compressedSize);
    if (method === 0) files.set(name, raw);
    else if (method === 8) files.set(name, zlib.inflateRawSync(raw));
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

/** First worksheet of an .xlsx buffer as rows of strings. */
export function parseXlsxBuffer(buffer) {
  const entries = readZipEntries(buffer);
  const texts = (body) => [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeXmlEntities(m[1])).join('');

  const shared = [];
  const ss = entries.get('xl/sharedStrings.xml');
  if (ss) for (const m of ss.toString('utf8').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) shared.push(texts(m[1]));

  let sheetPath = 'xl/worksheets/sheet1.xml';
  const wb = entries.get('xl/workbook.xml');
  const rels = entries.get('xl/_rels/workbook.xml.rels');
  if (wb && rels) {
    const rid = wb.toString('utf8').match(/<sheet\b[^>]*r:id="([^"]+)"/)?.[1];
    if (rid && /^[\w-]+$/.test(rid)) {
      const target = rels.toString('utf8').match(new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"`))?.[1];
      if (target) {
        const t = target.replace(/^\/+/, '');
        sheetPath = t.startsWith('xl/') ? t : `xl/${t}`;
      }
    }
  }
  const sheet = entries.get(sheetPath) || entries.get('xl/worksheets/sheet1.xml');
  if (!sheet) throw new Error(`worksheet not found in .xlsx: ${sheetPath}`);

  const rows = [];
  for (const rm of sheet.toString('utf8').matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1];
      const body = cm[2] ?? '';
      const ref = attrs.match(/\br="([A-Z]+)\d+"/)?.[1];
      const type = attrs.match(/\bt="([^"]+)"/)?.[1] ?? '';
      const col = ref ? colLettersToIndex(ref) : cells.length;
      let value = '';
      if (type === 'inlineStr') value = texts(body);
      else {
        const v = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1];
        if (v !== undefined) value = type === 's' ? (shared[Number(decodeXmlEntities(v))] ?? '') : decodeXmlEntities(v);
      }
      cells[col] = value;
    }
    if (cells.length) {
      for (let i = 0; i < cells.length; i++) if (cells[i] === undefined) cells[i] = '';
      rows.push(cells);
    }
  }
  return rows;
}

/** RFC-4180 CSV / TSV (BOM, quoted delimiters and newlines, doubled quotes). */
export function parseDelimitedText(text, delimiter = ',') {
  const s = text.replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(field); field = ''; }
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** "a,b;c" or one URL per line -> http(s) URLs only. */
export function parseTabs(raw) {
  if (!raw) return [];
  return String(raw).split(/[\r\n,;]+/).map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u));
}

/** "host:port", "host:port:user:pass" (password may contain ':') or "user:pass@host:port". */
export function parseProxyString(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (s.includes('@')) {
    const at = s.lastIndexOf('@');
    const auth = s.slice(0, at);
    const addr = s.slice(at + 1);
    const colon = auth.indexOf(':');
    const last = addr.lastIndexOf(':');
    if (last === -1) return null;
    return {
      host: addr.slice(0, last), port: addr.slice(last + 1),
      user: colon === -1 ? auth : auth.slice(0, colon), password: colon === -1 ? '' : auth.slice(colon + 1),
    };
  }
  const parts = s.split(':');
  if (parts.length < 2) return null;
  const host = parts[0].trim();
  const port = parts[1].trim();
  if (!host || !port) return null;
  return { host, port, user: parts.length >= 3 ? parts[2].trim() : '', password: parts.length >= 4 ? parts.slice(3).join(':').trim() : '' };
}

/**
 * The create-browser proxy fields of one record. A row with no proxy throws (code NO_PROXY): this
 * project never creates a profile on the real IP.
 */
export function buildProxyPayload(record) {
  if (record.proxyid) return { proxyid: record.proxyid };
  const type = record.proxytype;
  if (!type || type === 'noproxy' || type === 'no_proxy') {
    const err = new Error(`row ${record.rowNumber} (${record.name}): no proxy. A profile without a proxy would use the real IP; give proxyid or proxytype + proxy.`);
    err.code = 'NO_PROXY';
    throw err;
  }
  if (['http', 'https', 'socks5', 'ssh'].includes(type)) {
    const p = parseProxyString(record.proxy);
    if (!p) {
      const err = new Error(`row ${record.rowNumber} (${record.name}): cannot read the proxy (expected host:port or host:port:user:pass)`);
      err.code = 'BAD_PROXY';
      throw err;
    }
    return {
      user_proxy_config: {
        proxy_soft: 'other', proxy_type: type, proxy_host: p.host, proxy_port: p.port,
        proxy_user: p.user, proxy_password: p.password, ...(record.proxyurl ? { proxy_url: record.proxyurl } : {}),
      },
    };
  }
  const cfg = { proxy_soft: type };
  const p = parseProxyString(record.proxy);
  if (p) Object.assign(cfg, { proxy_host: p.host, proxy_port: p.port, proxy_user: p.user, proxy_password: p.password });
  if (record.countrycode) cfg.country = record.countrycode;
  if (record.regioncode) cfg.region = record.regioncode;
  if (record.citycode) cfg.city = record.citycode;
  if (record.proxyurl) cfg.proxy_url = record.proxyurl;
  return { user_proxy_config: cfg };
}

/** Rows (first row containing a `name` cell is the header) -> records. */
export function recordsFromRows(rawRows) {
  if (rawRows.length < 2) throw new Error('template is empty or has no data rows');
  const lower = (r) => r.map((c) => String(c || '').trim().toLowerCase());
  const headerIdx = rawRows.slice(0, 5).findIndex((r) => lower(r).includes('name'));
  if (headerIdx === -1) throw new Error('template header not found (a `name` column is required)');
  const headers = lower(rawRows[headerIdx]);
  const records = [];
  let skippedHelperRows = 0;
  for (let i = headerIdx + 1; i < rawRows.length; i++) {
    const obj = {};
    headers.forEach((h, j) => { if (h) obj[h] = String(rawRows[i][j] ?? '').trim(); });
    const name = obj.name || '';
    const others = Object.entries(obj).filter(([k, v]) => k !== 'name' && v);
    if (!name && !others.length) continue;
    if (TEMPLATE_HELPER_VALUES.has(name.toLowerCase()) && !others.length) { skippedHelperRows++; continue; }
    if (!name) throw new Error(`row ${i + 1}: the name cell is empty`);
    records.push({
      rowNumber: i + 1, name, remark: obj.remark || '', tabs: parseTabs(obj.tab || ''),
      platform: obj.platform || '', username: obj.username || '', password: obj.password || '',
      fakey: obj.fakey || '', cookie: obj.cookie || '', proxytype: (obj.proxytype || '').toLowerCase(),
      proxy: obj.proxy || '', proxyurl: obj.proxyurl || '', proxyid: obj.proxyid || '',
      countrycode: (obj.countrycode || '').toLowerCase(), regioncode: obj.regioncode || '', citycode: obj.citycode || '',
    });
  }
  return { records, skippedHelperRows };
}

/**
 * @param {string} filePath .xlsx, .csv or .tsv
 * @returns {{records:object[], skippedHelperRows:number}}
 */
export function parseTemplateFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.xlsx') return recordsFromRows(parseXlsxBuffer(fs.readFileSync(filePath)));
  const content = fs.readFileSync(filePath, 'utf8');
  const first = content.replace(/^﻿/, '').split(/\r?\n/)[0] || '';
  const delimiter = ext === '.tsv' || (first.includes('\t') && !first.includes(',')) ? '\t' : ',';
  return recordsFromRows(parseDelimitedText(content, delimiter));
}
