// What a failed request tells the page, and what goes to the server log. Only an error written for the page (HttpError,
// also what a translator turns a known back-end error into) keeps its own text. Anything else may hold a file path or
// what a command was sent, so the page gets one fixed sentence and the detail goes to the log, with logins masked.
import { HttpError } from './jobs.js';

export const SERVER_ERROR_TEXT = 'Lỗi máy chủ, xem log';
const SECRET_ENV = ['EMAIL_API_KEY', 'ADS_API_KEY'];
/** Proxy login users the page's proxy list has shown: they are for that list only, so they are masked in text that is
 *  logged or put on a job. Short ones are left (they are ordinary words); only a whole word is masked. */
const LOGINS = new Set();
export function hideLogins(users) {
  for (const u of users) if (typeof u === 'string' && u.length >= 4) LOGINS.add(u);
}
export function maskLogins(text) {
  let s = maskProxyText(text);
  for (const u of LOGINS) {
    if (s.includes(u)) s = s.replace(new RegExp(`(?<![\\p{L}\\p{N}])${u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'gu'), '***');
  }
  return s;
}

// Secrets the server has seen (proxy passwords of saved proxies and of profiles, account passwords and 2FA keys a
// profile list carries): whatever shape the text around them has, they never leave the server. In memory only.
const SECRETS = new Set();
const SECRET_FIELD = /^(proxy_password|proxy_pass|password|pass|fakey)$/i;
const MIN_SECRET = 4; // shorter ones are ordinary text
const ANYWHERE = 6; // a known value this long is masked wherever it stands; a shorter one only in a proxy-shaped line
/** Remember every secret field found anywhere in what AdsPower, a saved bundle or a pasted proxy answered. */
export function learnSecrets(data, depth = 0) {
  if (!data || typeof data !== 'object' || depth > 6) return;
  for (const [k, v] of Object.entries(data)) {
    if (typeof v === 'string') {
      if (SECRET_FIELD.test(k) && v.trim().length >= MIN_SECRET && !/^\*+$/.test(v)) SECRETS.add(v);
    } else learnSecrets(v, depth + 1);
  }
}
/** Tests only. */
export const forgetSecrets = () => SECRETS.clear();

const IPV6 = '\\[[0-9A-Fa-f]*:[0-9A-Fa-f:.]*(?:%[\\w.]+)?\\]'; // as it is written before a port
const HOST = `(?:(?:\\d{1,3}\\.){3}\\d{1,3}|localhost|${IPV6}|[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,})`;
const SEP = '(?:[ \\t]*[,;|][ \\t]*|[ \\t]+)';
const WORD = '[!-+\\--:<-{}~]+'; // printable ASCII without , ; | and space
const re = (source, flags = 'g') => new RegExp(source, flags);

// ---- passwords behind a label. Vietnamese may arrive composed or decomposed: \p{M}* takes the loose marks.
const VI_PASSWORD = 'm[aậâ]\\p{M}*t[ _-]*kh[aẩâ]\\p{M}*u';
const LABEL = `(?:(?:proxy[_ ]?)?(?:password|passwd|pass|pwd)|${VI_PASSWORD}|mk)`;
const IS = 'l[aà]\\p{M}*';
const FILLER = `(?:(?:${IS}|is|m[oớơ]\\p{M}*i|c[uũ]\\p{M}*)[ \\t]+)*`; // "mật khẩu mới là x"
const BEFORE = '(?<![\\p{L}\\p{N}_])';
/** Where a word after a space starts: checked before the long look behind, so a run of spaces costs nothing. */
const WORD_START = '(?<=[ \\t])(?=\\S)';
const ACCOUNT = '(?:tk|t[aà]\\p{M}*i[ _-]*kho[aả]\\p{M}*n|user(?:name)?|acc)';
const DATE_OR_TIME = /^\d{1,4}(?:[/:.-]\d{1,4}){1,2}$/;
/** Does the word after a bare label look like a password (not a word of a sentence)? */
function secretish(word) {
  const core = word.replace(/^[("'\[«“]+|[)"'\]».,;:!?…”]+$/g, '');
  if (core.length < 4 || core.includes('***') || DATE_OR_TIME.test(core) || /^https?:\/\//i.test(core)) return false;
  return /\d|[@#$%^&*_=+~\\|<>{}]|\p{Ll}\p{Lu}/u.test(core);
}
/** Words that may end a "pwd …" / "mk …" line without being one. */
const NOT_A_PASSWORD = /^(?:proxy|mail|email|reset|change|none|null|sai|chung|nhe|thoi|roi|moi)$/i;

/** "(mk x)": the ")" that closes a bracket opened before the label stays; any other is part of the password. */
function closing(word, before) {
  const more = (s) => s.split('(').length - s.split(')').length;
  return more(before) > 0 && more(word) < 0 ? /\)[.,;:!?…]*$/.exec(word)?.[0] ?? '' : '';
}
const hidden = (word, offset, line) => `***${closing(word, line.slice(0, offset))}`;

/** The shapes a proxy login takes in free text, most specific first. Applying them twice changes nothing more. */
const SHAPES = [
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*:[^\s/?#]*@/gi, '$1***@'], // scheme://user:pass@
  [re(`(?<![\\w@.-])[^\\s:/@]+:[^\\s/@]+@(?=(?:[A-Za-z0-9.-]+|${IPV6}):\\d{1,5})`), '***@'], // user:pass@host:port
  [re(`(${HOST}:\\d{1,5})@[^\\s:@]+:[^\\s@]+`), '$1@***'], // host:port@user:pass
  [re(`(?<![\\w@.+-])(?!(?:mailto|email|acc|unl|dup):)[^\\s:/@]+:[^\\s/@]+@(?=${HOST})`), '***@'], // user:pass@host
  [re(`(?<![^\\s,;|])(?!${HOST}:)[^\\s:@/,;|]+:[^\\s:@/,;|]+:(${HOST}:\\d{2,5})(?![\\d:])`), '***:$1'], // user:pass:host:port
  [/(?<!T\d\d)(:\d{1,5})(?![^[\]\s]*\])[:|][^\s:|]+[:|](?!\*\*\*)\S+/g, '$1:***'], // host:port:user:pass (not inside [ipv6])
  [re(`^([ \\t]*${HOST}(?:${SEP}|:)\\d{2,5})(?:${SEP}|:)${WORD}${SEP}${WORD}[ \\t]*$`, 'gm'), '$1 ***'], // host port user pass
  [re(`^([ \\t]*${HOST}(?:${SEP}|:)\\d{2,5})${SEP}(?!\\*)[^\\s:]+:\\S+[ \\t]*$`, 'gm'), '$1 ***'], // host:port user:pass
  [re(`^[ \\t]*(?!\\*)${WORD}${SEP}${WORD}${SEP}(${HOST}(?:${SEP}|:)\\d{2,5})[ \\t]*$`, 'gm'), '*** $1'], // user pass host port
  // labelled: "pass: x", "pwd=x", "mật khẩu: x"
  [re(`${BEFORE}(${LABEL})(["']?[ \\t]*[:=][ \\t]*)(?!\\*\\*\\*)(\\S+)`, 'giu'), (m, label, is, word, offset, line) => `${label}${is}***${closing(word, line.slice(0, offset))}`],
  // "tk a / mk x": an account named next to it, so whatever plain ASCII follows is the password
  [re(`${WORD_START}(?<=${BEFORE}${ACCOUNT}[ \\t]*[:=]?[ \\t]*[^\\s/|,;]+(?:[ \\t]*[/|,;]|[ \\t]+-)[ \\t]*${LABEL}[ \\t]+${FILLER})(?!\\*\\*\\*)[!-~]{3,}(?!\\S)`, 'giu'), hidden],
  // "pwd x", "mk x", "mật khẩu là x": no ":" or "=", so only a word that looks like a password
  [re(`${WORD_START}(?<=${BEFORE}${LABEL}[ \\t]+${FILLER})\\S+`, 'giu'), (word, offset, line) => (secretish(word) ? hidden(word, offset, line) : word)],
  // …or plain letters that end the line after a label nobody writes in a sentence ("pwd", "mk", "… là")
  [re(`${WORD_START}(?<=${BEFORE}(?:pwd|passwd|mk|${LABEL}[ \\t]+${IS})[ \\t]+)[A-Za-z]{4,}(?=[ \\t]*$)`, 'gimu'), (word) => (NOT_A_PASSWORD.test(word) ? word : '***')],
];
const applyShapes = (text) => SHAPES.reduce((s, [shape, to]) => s.replace(shape, to), text);

const HOST_PORT = re(`${HOST}(?:${SEP}|[:：])\\d{2,5}(?!\\d)`, '');
const PROXY_LINE = re(`${HOST_PORT.source}|[^\\s@]+@${HOST}`, '');
/** Several proxies on one line: split where every piece has its own host and port. Odd items are what stood between. */
const BETWEEN = [/((?<![ \t])[ \t]*;[ \t]*)/, /((?<![ \t])[ \t]*\|[ \t]*)/, /((?<![ \t])[ \t]*,[ \t]*)/, /((?<![ \t])[ \t]+\/[ \t]+)/, re(`((?<![ \\t])[ \\t]+)(?=${HOST}(?:[ \\t]+|:)\\d{2,5}(?!\\d))`, '')];
function proxiesOf(line) {
  for (const between of BETWEEN) {
    const parts = line.split(re(between.source));
    if (parts.length > 1 && parts.every((x, i) => i % 2 || HOST_PORT.test(x))) return parts;
  }
  return [line];
}
/** One line by shape. A full-width colon counts as ":" (the line is kept as typed when nothing in it is hidden). */
function maskLine(line) {
  const plain = line.replaceAll('：', ':');
  const out = proxiesOf(plain).map((part, i) => (i % 2 ? part : applyShapes(part))).join('');
  return out === plain ? line : out;
}

/** A password as it may stand in text: as it is, in a URL (also with small hex digits), in a query or form body
 *  (a space written "+"), inside JSON. */
function formsOf(password) {
  const out = [password, JSON.stringify(password).slice(1, -1)];
  const small = (s) => s.replace(/%[0-9A-F]{2}/g, (x) => x.toLowerCase());
  try {
    const inUrl = encodeURIComponent(password);
    const inQuery = new URLSearchParams({ p: password }).toString().slice(2);
    out.push(inUrl, small(inUrl), inQuery, small(inQuery));
  } catch {
    // a lone surrogate has no URL form
  }
  return [...new Set(out)];
}

/**
 * Free text before it leaves the server (a profile's remark or name, a group, a tag, a job line): every line is kept;
 * what has the shape of a proxy login goes, and so does every secret the server knows (limits: README, "Che bí mật").
 */
export function maskProxyText(text, passwords = []) {
  let lines = String(text ?? '').split('\n').map(maskLine);
  const known = [...new Set([...passwords, ...SECRETS])].filter((p) => p && String(p).length >= MIN_SECRET).map(String);
  const values = known.flatMap((p) => formsOf(p).map((form) => ({ form, anywhere: p.length >= ANYWHERE })))
    .sort((a, b) => b.form.length - a.form.length);
  if (values.length) {
    lines = lines.map((line) => {
      const proxy = PROXY_LINE.test(line);
      return values.reduce((s, v) => ((v.anywhere || proxy) && s.includes(v.form) ? s.split(v.form).join('***') : s), line);
    });
  }
  return lines.join('\n');
}

/** Every string of an answer or an event, masked. The one door of everything sent to the page. */
export function scrub(value) {
  if (typeof value === 'string') return maskProxyText(value);
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    if (typeof value.toJSON === 'function') return scrub(value.toJSON());
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v)]));
  }
  return value;
}

/** One line of an error's text without logins or keys: cut before anything that looks like data, the rest masked. */
export function safeText(text, { secrets = [] } = {}) {
  let s = maskLogins(text);
  for (const secret of [...secrets, ...SECRET_ENV.map((n) => process.env[n])]) {
    if (secret && String(secret).length >= 4) s = s.split(String(secret)).join('***');
  }
  return s.split(/\r?\n/)[0]
    .split(/[{[]|\bparams\b|Executing command/i)[0]
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/]*@/gi, '$1***@') // scheme://user:pass@
    .replace(/[^\s:/@]+:[^\s]*@(?=[A-Za-z0-9[])/g, '***@') // user:pass@host
    .replace(/(:\d{1,5}):[^\s:]+:\S+/g, '$1:***') // host:port:user:pass
    .replace(/\b(\w*(?:password|passwd|pwd|secret|token|api[_-]?key|proxy_user|user))(["']?\s*[=:]\s*)\S+/gi, '$1$2***')
    .trim()
    .slice(0, 300);
}

/** The detail of an unexpected error, for the server log only: name, code, masked first line, stack frames. */
export function logDetail(err, where = '', log = console.error) {
  const frames = String(err?.stack ?? '').split('\n').filter((l) => /^\s+at .*:\d+:\d+\)?$/.test(l)).slice(0, 12);
  const head = `[ui] ${where || 'lỗi'}: ${err?.name ?? typeof err}${err?.code ? ` ${err.code}` : ''}: ${safeText(err?.message ?? err)}`;
  log([head, ...frames].join('\n'));
}

/** @returns {{status:number, body:{error:string, risky?:object[]}}} what the server answers for a thrown error. */
export function errorReply(err, { translate = (e) => e, where = '', log = console.error } = {}) {
  const known = translate(err);
  if (known instanceof HttpError) {
    return { status: known.status, body: { error: known.message, ...(Array.isArray(known.risky) ? { risky: known.risky } : {}) } };
  }
  logDetail(err, where, log);
  return { status: 500, body: { error: SERVER_ERROR_TEXT } };
}
