'use strict';
// The page in Tiếng Việt, English or 中文 (owner 2026-12-07). The code writes Vietnamese; for another language this
// translates what reaches the screen, in place: text and the attributes people read, also what the server sends. So
// switching keeps open boxes and half-typed fields. Vietnamese does nothing at all. Sentences: i18n-dict.js.
// An element with translate="no" is left alone (the language buttons). data-user marks what somebody typed (names,
// notes, tags, groups, proxies): its text is never translated, of its tooltips only the page's own lines.
(function (root) {
  const LANGS = { vi: { locale: 'vi-VN', html: 'vi' }, en: { locale: 'en-GB', html: 'en' }, zh: { locale: 'zh-CN', html: 'zh-CN' } };
  const MARKED = /[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/i;
  const LETTER = /\p{L}/u;
  const ATTRS = ['title', 'aria-label', 'placeholder', 'alt', 'data-label', 'data-tip', 'label'];
  const STRONG = 8; // a pattern with this many fixed characters is tried before the sentence is cut at its separators
  const SEPARATORS = [[' · ', / · /], ['·', /·/], [' — ', / — /], [' ', /(?<=[.!?]) /], [' ', /(?<=[。！？]) /], ['; ', /; /], [' + ', / \+ /], [': ', /: /], [', ', /, /]];
  const tidy = (s) => String(s).replace(/\s+/g, ' ').trim();
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  let lang = 'vi';
  let book = null;
  // Built once per language and kept: switching back and forth builds nothing (what it has translated is kept too).
  const books = new Map();
  const formats = new Map(); // Intl formatters and collators, one per language and kind
  const cached = (key, make) => formats.get(key) ?? formats.set(key, make()).get(key);
  const aliases = []; // how the page rewords a server sentence before showing it (views.js: say, shortLabel)

  function build(code) {
    const col = code === 'en' ? 1 : 2;
    const exact = new Map();
    const patterns = new Map();
    const add = (key, value) => {
      if (!key.includes('{}')) {
        if (!exact.has(key)) exact.set(key, value);
        return;
      }
      const parts = key.split('{}');
      const fixed = parts.join('').trim();
      if (!LETTER.test(fixed) || patterns.has(key) || /^\{\}[a-zà-ỹ]{1,3}[a-zà-ỹ]*hưa /.test(key)) return;
      const touching = parts.slice(1, -1).flatMap((x, i) => (x === '' ? [i] : [])); // value i is written right before value i+1
      patterns.set(key, { open: parts[parts.length - 1] === '', re: new RegExp(`^${parts.map(escapeRe).join('(.*?)')}$`), value, size: fixed.length, head: parts[0], touching, marked: MARKED.test(key) });
    };
    const rows = root.I18N_DICT ?? [];
    for (const row of rows) add(row[0], row[col]);
    // A part written with its separator ("· điểm {}/100") also arrives without it, once the line is cut there.
    const LEAD = /^[·,，、]\s*/;
    for (const row of rows) if (LEAD.test(row[0])) add(row[0].replace(LEAD, ''), row[col].replace(LEAD, ''));
    // "Cũ · {}" where the value is an element of its own (a time): the words before it arrive alone.
    const TAIL = /\s*[·：:]?\s*\{\}$/;
    for (const row of rows) {
      const label = row[0].replace(TAIL, '');
      if (label !== row[0] && !label.includes('{}') && /\p{L}{2}/u.test(label) && TAIL.test(row[col])) add(label, row[col].replace(TAIL, ''));
    }
    for (const fn of aliases) for (const row of rows) {
      const other = tidy(fn(row[0]));
      if (other !== row[0]) add(other, row[col]);
    }
    // Country names: the page writes the Vietnamese one.
    if (typeof Intl.DisplayNames === 'function') {
      const from = new Intl.DisplayNames(['vi'], { type: 'region', fallback: 'none' });
      const to = new Intl.DisplayNames([LANGS[code].locale], { type: 'region', fallback: 'none' });
      for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
        const cc = String.fromCharCode(a, b);
        const name = from.of(cc);
        if (name && !exact.has(name)) exact.set(name, to.of(cc) ?? name);
      }
    }
    return { exact, patterns: [...patterns.values()].sort((x, y) => y.size - x.size), seen: new Map() };
  }

  const fill = (value, parts) => {
    let next = 0;
    return value.replace(/\{(\d?)\}/g, (m, n) => parts[n ? n - 1 : next++] ?? '');
  };
  const sameCase = (out, like) => (like === like.toLowerCase() ? out.charAt(0).toLowerCase() : out.charAt(0).toUpperCase()) + out.slice(1);

  function known(s) {
    const hit = book.exact.get(s);
    if (hit !== undefined) return hit;
    const first = s.charAt(0);
    const flipped = (first === first.toLowerCase() ? first.toUpperCase() : first.toLowerCase()) + s.slice(1);
    const other = flipped !== s && MARKED.test(s) ? book.exact.get(flipped) : undefined;
    return other === undefined ? undefined : sameCase(other, first);
  }

  function byPattern(s, strong, depth) {
    const marked = MARKED.test(s);
    for (const p of book.patterns) {
      if (strong !== p.size >= STRONG || (p.head && !s.startsWith(p.head))) continue;
      if (p.marked && !marked) continue;
      const m = p.re.exec(s);
      if (!m) continue;
      const parts = m.slice(1);
      // "{} đạt {}" in front of a full stop: the stop is the sentence's, not the last value's (sentence() sets it aside).
      if (p.open && /[.!?…:;,。]$/.test(parts[parts.length - 1])) continue;
      for (const i of p.touching) { // "{max}{ · n unchecked}": the second one begins at its separator
        const both = parts[i] + parts[i + 1];
        const at = both.indexOf(' · ');
        if (at > 0) [parts[i], parts[i + 1]] = [both.slice(0, at), both.slice(at)];
      }
      // A value never spans two items of a list (an added " · …" part is not two items), a leading one never takes
      // the "name: " in front of a sentence; a pattern with no Vietnamese mark ("{} profile") takes numbers only,
      // so that a profile somebody named "My profile" stays as it is.
      if (parts.some((x) => x.includes(' · ') && !x.startsWith(' · '))) continue;
      if (!p.head && ((parts[0].includes(': ') && !/[.!?]\s*$/.test(parts[0])) || (!p.marked && parts.some((x) => !/^[\d.,/ ]*$/.test(x))))) continue;
      // A value is translated only when it is itself Vietnamese or a whole known word; names and emails pass through.
      return fill(p.value, parts.map((x) => {
        const core = x.trim();
        if (!core) return x;
        const out = sentence(core, depth + 1);
        return out === undefined ? x : x.replace(core, () => out);
      }));
    }
    return undefined;
  }

  function cut(s, depth) {
    for (const [joint, re] of SEPARATORS) {
      const all = s.split(re);
      const parts = joint === ': ' && all.length > 2 ? [all[0], all.slice(1).join(': ')] : all; // ": " cuts at the first one only
      if (parts.length < 2) continue;
      // A known message of several sentences after other words ("claude.ai: …, 19:37. Đã mở link. …") stays whole.
      if (joint === ' ') for (let i = 1; i < parts.length - 1; i++) {
        const tail = known(parts.slice(i).join(' '));
        if (tail === undefined) continue;
        const head = parts.slice(0, i).join(' ');
        return `${sentence(head, depth + 1) ?? head} ${tail}`;
      }
      // The same for one in front of other words.
      if (joint === ' ') for (let i = parts.length - 1; i > 1; i--) {
        const head = known(parts.slice(0, i).join(' '));
        if (head === undefined) continue;
        const tail = parts.slice(i).join(' ');
        return `${head} ${sentence(tail, depth + 1) ?? tail}`;
      }
      let changed = false;
      const out = parts.map((x) => {
        const core = x.trim();
        const done = sentence(core, depth + 1);
        if (done === undefined || done === core) return x;
        changed = true;
        return x.replace(core, () => done);
      });
      if (changed) return out.join(joint);
    }
    return undefined;
  }

  /** The translation of one tidy line, or undefined when nothing of it is known. */
  function sentence(s, depth = 0) {
    if (!s || !LETTER.test(s) || depth > 6) return undefined;
    let out = known(s);
    if (out !== undefined) return out;
    if (book.seen.has(s)) return book.seen.get(s);
    out = byPattern(s, true, depth);
    if (out === undefined) {
      const end = /^(.*?)([.…:;,!?]+)$/.exec(s);
      const bare = end ? sentence(end[1], depth + 1) : undefined;
      // Of several sentences, a half translated one is not the answer: they are read one by one below.
      if (bare !== undefined && (!/[.!?] /.test(end[1]) || !MARKED.test(bare))) out = bare + (lang === 'zh' && end[2] === '.' && /[\u4e00-\u9fff]/.test(bare) ? '。' : end[2]);
    }
    if (out === undefined) { // a chip of a count: "Đã mở 3"
      const counted = /^(.*?) (\d+)$/.exec(s);
      const label = counted && known(counted[1]);
      if (label) out = `${label} ${counted[2]}`;
    }
    out ??= cut(s, depth);
    out ??= byPattern(s, false, depth);
    if (out === undefined && s.includes('<')) { // "<rút theo từng profile>" inside a list of launch arguments
      const done = s.replace(/<[^<>]*>/g, (m) => known(m) ?? byPattern(m, true, depth) ?? m);
      if (done !== s) out = done;
    }
    if (out === undefined) {
      const wrapped = /^([("«“+−–✓✗-]\s?)(.*?)([)"»”]?)$/.exec(s) ?? /^(.*?)( \()(.*)\)$/.exec(s);
      if (wrapped && wrapped[2] === ' (') {
        const a = sentence(wrapped[1], depth + 1);
        const b = sentence(wrapped[3], depth + 1);
        if (a !== undefined || b !== undefined) out = `${a ?? wrapped[1]} (${b ?? wrapped[3]})`;
      } else if (wrapped && wrapped[2] !== s) {
        const inner = sentence(wrapped[2], depth + 1);
        if (inner !== undefined) out = wrapped[1] + inner + wrapped[3];
      }
    }
    if (book.seen.size > 4000) book.seen.clear(); // clocks and counters make new lines all day
    book.seen.set(s, out);
    return out;
  }

  // The table says "{} profiles" once: one of them loses its s.
  const ONE = /(?<![\d.,/])1 (real |more |free |saved )?(profile|proxie|email|warning|day|value|group|line|page|account|slot|row|item|field|domain|reason|version|backup|tag|cookie|character|font|mailboxe|slot|voice)s\b/g;
  const singular = (s) => s.replace(ONE, (m, more = '', word) => `1 ${more}${word === 'proxie' ? 'proxy' : word === 'mailboxe' ? 'mailbox' : word}`);

  // The server writes dates day first ("07/12 19:49", "6/1/2027"); Chinese reads the month first.
  const monthFirst = (s) => s
    .replace(/(?<![\d:])(\d{2}:\d{2}:\d{2}) (\d{1,2})\/(\d{1,2})\/(\d{4})(?![\d/])/g, (m, time, d, mo, y) => `${y}/${mo}/${d} ${time}`) // vi-VN: time first
    .replace(/(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\d/])/g, (m, d, mo, y) => `${y}/${mo}/${d}`)
    .replace(/(?<![\d/])(\d{2})\/(\d{2})\/(\d{2}) (?=\d{2}:\d{2})/g, '$3-$2-$1 ')
    .replace(/(?<![\d/])(\d{2})\/(\d{2}) (?=\d{2}:\d{2})/g, '$2-$1 ');

  /** Text as it is on the page (spaces around it and line breaks kept) in the chosen language. */
  function translate(text) {
    const out = words(String(text ?? ''));
    return lang === 'zh' ? monthFirst(out) : out;
  }
  function words(s) {
    if (lang === 'vi' || !LETTER.test(s)) return s;
    if (s.trim().includes('\n') && s.split('\n').some((x) => x.trim() && known(tidy(x)) !== undefined)) return s.split('\n').map(words).join('\n');
    const core = tidy(s);
    const out = sentence(core);
    if (out === undefined) return s.includes('\n') ? s.split('\n').map((x) => (x === s ? x : words(x))).join('\n') : s;
    return /^\s*/.exec(s)[0] + (lang === 'en' ? singular(out) : out) + /\s*$/.exec(s)[0];
  }

  /** One sentence by its key (the Vietnamese). vars: a list for `{}`, in order. A key with no translation comes back as it is. */
  function t(key, vars = []) {
    const value = lang === 'vi' ? key : (book.exact.get(key) ?? book.patterns.find((p) => p.re.test(key))?.value ?? key);
    return fill(value, [vars].flat());
  }

  // ---- the page --------------------------------------------------------------------------------------------------
  const texts = new WeakMap(); // text node -> { from: what the code wrote, to: what is shown }
  const attrs = new WeakMap(); // element -> { name: { from, to } }
  let observer = null;
  const left = (el) => Boolean(el.closest('[translate="no"], script, style'));
  const typed = (el) => Boolean(el.closest('[data-user]'));
  const OWN_LINE = /^((?:Tên|Sửa tên #\w+|Sửa ghi chú #\w+|Đổi nhóm #\w+): )(.*)$/;
  /** A tooltip of typed data: the page's own words only, what was typed stays. */
  const around = (value) => value.split('\n').map((line) => {
    const own = OWN_LINE.exec(line);
    if (own) return translate(`${own[1]}§`).replace('§', () => own[2]);
    return known(tidy(line)) ?? line;
  }).join('\n');

  function shown(held, now, how = translate) {
    const from = held && held.to === now ? held.from : now;
    return { from, to: lang === 'vi' ? from : how(from) };
  }
  function doText(node) {
    const parent = node.parentElement;
    if (!parent || left(parent) || typed(parent) || parent.tagName === 'TEXTAREA') return;
    const key = parent.getAttribute('data-i18n'); // a word with two meanings names the one meant here
    const next = shown(texts.get(node), node.data, key ? (from) => sameCase(known(key) ?? from, from.trim().charAt(0)) : translate);
    if (next.from === next.to) texts.delete(node);
    else texts.set(node, next);
    if (node.data !== next.to) node.data = next.to;
  }
  function doAttr(el, name) {
    const now = el.getAttribute(name);
    if (now === null || left(el)) return;
    const held = attrs.get(el) ?? {};
    const next = shown(held[name], now, typed(el) ? around : translate);
    if (next.from === next.to) delete held[name];
    else held[name] = next;
    attrs.set(el, held);
    if (now !== next.to) el.setAttribute(name, next.to);
  }
  function sweep(top) {
    if (top.nodeType === 3) return doText(top);
    if (top.nodeType !== 1) return undefined;
    const walker = document.createTreeWalker(top, 5); // elements and text
    for (let node = top; node; node = walker.nextNode()) {
      if (node.nodeType === 3) doText(node);
      else for (const name of ATTRS) if (node.hasAttribute(name)) doAttr(node, name);
    }
    return undefined;
  }
  function onChanges(changes) {
    for (const c of changes) {
      if (c.type === 'childList') c.addedNodes.forEach(sweep);
      else if (c.type === 'characterData') doText(c.target);
      else doAttr(c.target, c.attributeName);
    }
  }

  function apply() {
    if (lang !== 'vi' && !books.has(lang)) books.set(lang, build(lang));
    book = books.get(lang) ?? null;
    if (typeof document === 'undefined' || !document.documentElement) return;
    document.documentElement.lang = LANGS[lang].html;
    observer?.disconnect();
    sweep(document.documentElement);
    if (lang === 'vi') return;
    observer ??= new MutationObserver(onChanges);
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  const codeOf = (value) => (String(value ?? '').toLowerCase().startsWith('zh') ? 'zh' : String(value ?? '').toLowerCase().startsWith('vi') ? 'vi' : 'en'); // unknown: English (owner 2026-12-08)

  root.I18N = {
    langs: [['vi', 'Tiếng Việt'], ['en', 'English'], ['zh', '中文']],
    t,
    translate,
    /** Date and time as toLocaleString writes them in the chosen language. */
    dateTime: (ms) => cached(`d ${lang}`, () => new Intl.DateTimeFormat(LANGS[lang].locale, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })).format(ms),
    time: (ms) => cached(`t ${lang}`, () => new Intl.DateTimeFormat(LANGS[lang].locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })).format(ms),
    /** The sort order of the chosen language, for sort(). */
    compare: (a, b) => cached(`c ${lang}`, () => new Intl.Collator(LANGS[lang].locale, { sensitivity: 'base', numeric: true })).compare(a, b),
    get lang() { return lang; },
    get locale() { return LANGS[lang].locale; },
    /** Returns true when the language changed. */
    set(value) {
      const next = codeOf(value);
      if (next === lang) return false;
      lang = next;
      apply();
      return true;
    },
    alias(...fns) {
      aliases.push(...fns);
      books.clear();
      if (lang !== 'vi') apply();
    },
  };
  // The server writes the saved language on <html>, so the first paint is already in it.
  if (typeof document !== 'undefined') root.I18N.set(document.documentElement?.lang);
})(globalThis);
