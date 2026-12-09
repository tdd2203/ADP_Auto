// Every sentence of the dashboard that can reach the screen, read from the sources: the keys of public/i18n-dict.js.
// i18n.test.js fails when one of them has no English or Chinese. A key is the Vietnamese sentence itself, `{}` where
// the code puts a value, split where the page splits it (markup, new lines). Not served to the page.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Minimal JS lexer: returns every string / template literal as text with {} for each ${...}.
function literals(src) {
  const out = []; let i = 0; const n = src.length; let deep = 0;
  function code(endBrace) {
    let depth = 0; let last = '';
    while (i < n) {
      const c = src[i];
      if (c === '/' && src[i+1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i+1] === '*') { const j = src.indexOf('*/', i+2); i = j < 0 ? n : j+2; continue; }
      if (c === '"' || c === "'") { const line = src.slice(0,i).split('\n').length; let s=''; i++; while (i<n && src[i]!==c) { if (src[i]==='\\') { s+=esc(src[i+1]); i+=2; } else s+=src[i++]; } i++; out.push({s,line,q:c,deep}); last='a'; continue; }
      if (c === '`') { template(); last='a'; continue; }
      if (c === '/') {
        const prev = src.slice(Math.max(0,i-12), i).trimEnd();
        if (last === '' || /[(,=:[!&|?{};+\-*%<>~^]$/.test(last) || /\b(return|typeof|case)$/.test(prev)) {
          i++; let cls=false; while (i<n && (cls || src[i] !== '/') && src[i] !== '\n') { if (src[i]==='\\') i++; else if (src[i]==='[') cls=true; else if (src[i]===']') cls=false; i++; } i++; while (/[a-z]/.test(src[i]??'')) i++; last='a'; continue;
        }
      }
      if (endBrace) { if (c==='{') depth++; else if (c==='}') { if (!depth) { i++; return; } depth--; } }
      if (!/\s/.test(c)) last = c; i++;
    }
  }
  function esc(c) { return c==='n'?'\n':c==='t'?'\t':c; }
  function template() {
    const line = src.slice(0,i).split('\n').length; let s=''; i++;
    while (i<n && src[i] !== '`') {
      if (src[i]==='\\') { s+=esc(src[i+1]); i+=2; }
      else if (src[i]==='$' && src[i+1]==='{') { const a=i+2; i+=2; deep++; code(true); deep--; s+='\u0001'+src.slice(a,i-1)+'\u0002'; }
      else s+=src[i++];
    }
    i++; out.push({s,line,q:'`',deep});
  }
  code(false);
  return out;
}
const VI = /[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/i;
// "7/7 xong" has no mark and is still Vietnamese: these words, in a line of two words or more (alone they are also
// names in a list, ids). None of them is a word English sentences of the sources use.
const PLAIN = /(?<![\p{L}\p{N}_\-./=&#?])(?:xong|dang|chua|khong|roi|moi|cho|va|theo|trong|ngoai|sau|tren|thay|kho|xem|trang|chung|ghi|mang|qua|khi|nay|cung|thanh|thu|luu|nap|doi|dung|loi|gio|phut|giay|ngay|tuan|thang|xoa|sua|tao|chon|dong|chay|xuat|nhom|ghim|khoa|cua|voi|hoac|neu|vao|len|hon|nhau|khai)(?![\p{L}\p{N}_\-=]|\.\p{L})/iu;
export const vietnamese = (s) => VI.test(s) || (/\s/.test(s.trim()) && PLAIN.test(s));
// text pieces of a literal as the page would see them: HTML text runs and visible attributes; {} for an interpolation
// Real markup only: "<rút theo từng profile>" is a sentence, not a tag.
const TAG = /<\/?(?:a|b|br|button|caption|circle|code|col|colgroup|dd|details|dialog|div|dl|dt|em|fieldset|footer|form|g|h[1-6]|header|hr|i|img|input|label|legend|li|line|main|nav|ol|optgroup|option|p|path|polygon|polyline|pre|rect|section|select|small|span|strong|summary|svg|table|tbody|td|text|textarea|th|thead|time|title|tr|ul|use)(?=[\s/>\u0001-\u0004])/;
function pieces(s) {
  s = s.replace(/\u0001[^\u0002]*\u0002/g, '\u0003');
  // nested markers
  s = s.replace(/\u0001|\u0002/g,'');
  const out = [];
  if (TAG.test(s) || /\w+="/.test(s)) {
    s.replace(/\b(?:title|aria-label|placeholder|alt|data-tip|data-label)="([^"]*)"/g, (m, v) => { out.push(v); return m; });
    const text = s.replace(new RegExp(`${TAG.source}[^<>"']*(?:(?:"[^"]*"|'[^']*')[^<>"']*)*>`, 'g'), '\u0004');
    for (const p of text.split('\u0004')) out.push(p);
  } else out.push(s);
  return out.map((x) => x.replace(/\u0003/g, '{}').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&nbsp;/g,' ').trim()).filter(vietnamese);
}

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Where on-screen text is written: the page, its server, and what the server passes on from below it. */
const DIRS = ['ui', 'ui/public', 'browser/adspower', 'browser/session', 'platform', 'tasks/claude'];
/** Words with no Vietnamese mark that are still Vietnamese on the page, or that Chinese says its own way. */
export const UNMARKED = ['Xong', 'Xong · {}', 'Email cho {}', 'Trang', 'Tab', 'Theo email', '{} trang', 'Theo tag', 'Theo tag {}', 'Kho email', 'Xem', 'Chung ({}/{} profile)', '{}: ghi', 'IndexedDB (theo trang)', 'Trang: {}{}', 'WebGPU theo WebGL', 'Theo proxy', 'Theo User-Agent', 'Theo IP proxy{}', 'Proxy ghi trong profile', 'mang tag "{}"', 'Profile', 'Proxy', 'Email', 'Tag', 'profile', 'proxy', '{} profile', '{} proxy', '{} font', 'Tag / category'];
const NOT_PAGE = new Set(['i18n.js', 'i18n-dict.js', 'i18n-extract.js']);

export const tidy = (s) => s.replace(/\s+/g, ' ').trim();
// `$1` of a replacement string is a value too; a piece that is still markup (`title="…"`) was read as its attribute.
// Not sentences of the page: patterns that mask secrets, quotes of measurement tables, a script injected in a site.
const NOT_TEXT = /\\p\{M\}|\(\?:|`|^\||textContent/;
const asKey = (s) => (/(^|\s)[a-z-]+="/.test(s) || NOT_TEXT.test(s) ? '' : tidy(s.replace(/\$\d/g, '{}')));

function pageText(html) {
  const out = [...html.matchAll(/\b(?:title|aria-label|placeholder|alt|data-label|data-tip)="([^"]*)"/g)].map((m) => m[1]);
  out.push(...html.replace(/<!--[\s\S]*?-->/g, '\n').replace(/<\/?[a-zA-Z!][^<>]*>/g, '\n').split('\n'));
  return out;
}

/** key -> the first file (under src/) that writes it. */
export function sourceKeys() {
  const keys = new Map();
  const add = (text, file) => {
    const key = asKey(text);
    if (key && !keys.has(key)) keys.set(key, file);
  };
  for (const dir of DIRS) {
    for (const name of fs.readdirSync(path.join(SRC, dir)).sort()) {
      const file = `${dir}/${name}`;
      if (name.endsWith('.html')) for (const p of pageText(fs.readFileSync(path.join(SRC, file), 'utf8'))) { if (VI.test(p)) add(p, file); }
      if (!name.endsWith('.js') || name.endsWith('.test.js') || NOT_PAGE.has(name)) continue;
      for (const l of literals(fs.readFileSync(path.join(SRC, file), 'utf8'))) for (const p of pieces(l.s)) for (const line of p.split('\n')) if (vietnamese(line)) add(line, file);
    }
  }
  for (const k of UNMARKED) add(k, '(unmarked)');
  return keys;
}

// ---- composed sentences ------------------------------------------------------------------------------------------
// A sentence built from parts ("{n} đạt" + " · {m} chưa có giá trị") can have every part in the table and still reach
// the screen in Vietnamese. So every template is also written out with each branch of its holes; i18n.test.js puts
// the results through the translator. A hole with no words of its own is a value, tried as a number and as a name.
const HOLE = /\u0001([^\u0002]*)\u0002/g;
const JOINER = /^\s*[·→,(+;:—–-]/;

/** A hole that draws its own element: what is around it is read apart from it. */
const MARKUP = /^\s*(?:[\w.]+\s*(?:===|!==)\s*'[\w-]*'\s*\?\s*)?(?:NIL\s*:\s*)?(?:flag|button|chip|nilText|timeTag|icon|info|more|gateLine|statusMark|formRow)\(|^\s*(?:check|state|unsureMark|NIL)\s*$/;

function variants(text, value, depth = 0) {
  const holes = [...text.matchAll(HOLE)].map((m) => {
    if (MARKUP.test(m[1])) return ['<br>'];
    const element = /\b(?:timeTag|flag|nilText|icon)\(/.test(m[1]) ? ['<br>'] : [];
    const words = depth > 2 ? [] : literals(m[1]).filter((l) => l.deep === 0 && (VI.test(l.s) || (JOINER.test(l.s) && /\p{L}/u.test(l.s)))).flatMap((l) => variants(l.s, value, depth + 1));
    if (!words.length) return [...element, value, ...(/(\|\||\?\?)\s*(''|"")\s*$/.test(m[1]) ? [''] : [])];
    // `a ? 'x' : 'y'` is one of them; `a ? 'x' : ''` and `a && 'x'` may be nothing
    return [...new Set([...element, ...words, ...(/:\s*(''|""|``)|\?\?\s*(''|"")/.test(m[1]) ? [''] : [])])].slice(0, 8);
  });
  const write = (pick) => {
    let i = 0;
    return text.replace(HOLE, () => holes[i][pick[i++]] ?? '');
  };
  if (!holes.length) return [text];
  const first = holes.map(() => 0);
  const out = [write(first), write(holes.map((h) => h.length - 1))];
  holes.forEach((h, at) => h.forEach((_, j) => out.push(write(first.map((x, k) => (k === at ? j : x))))));
  return [...new Set(out)];
}

/** [file:line, sentence] for every way a template of the sources can read. */
export function composed() {
  const out = [];
  const seen = new Set();
  for (const dir of DIRS) {
    for (const name of fs.readdirSync(path.join(SRC, dir)).sort()) {
      if (!name.endsWith('.js') || name.endsWith('.test.js') || NOT_PAGE.has(name)) continue;
      for (const l of literals(fs.readFileSync(path.join(SRC, dir, name), 'utf8'))) {
        if (l.q !== '`' || !l.s.includes('\u0001')) continue;
        for (const [value, full] of ['7', 'abc.org'].flatMap((v) => variants(l.s, v).map((x) => [v, x]))) {
          for (const piece of pieces(full)) {
            for (const line of piece.split('\n')) {
              const text = asKey(line);
              // a sentence with no mark takes numbers only, so that a name somebody typed is never rewritten
              if (!text || !vietnamese(text) || (value !== '7' && !VI.test(text)) || text.includes('{}') || text.startsWith('[ui]') || seen.has(text)) continue; // [ui]: the server's console
              seen.add(text);
              out.push([`${dir}/${name}:${l.line}`, text]);
            }
          }
        }
      }
    }
  }
  return out;
}
