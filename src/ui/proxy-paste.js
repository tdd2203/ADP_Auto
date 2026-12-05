// The paste box of "Tự gán" (owner 2026-12-04: «ở ô tự án phải thể hiện ô nhập ra để tôi dán ... một cái là tự
// nhận diện các trường»). Reads pasted lines with the back end's parser and asks a line without a protocol which it
// speaks. Nothing is saved and AdsPower is not called. A password never leaves in an answer: only where it sits in
// the text the page already holds (passAt). Every sentence is at most 6 words.
import { LIST_MAX, detectProxyType, isLocalAddress, parseProxyLines } from '../browser/adspower/index.js';
import { HttpError } from './jobs.js';
import { learnSecrets } from './error-reply.js';
import { isPrivateAddress } from './proxy-batch.js';

const MAX_TEXT = 200_000;
/** Hosts asked for their protocol in one request, and side by side. The rest are asked when they are added. */
export const DETECT_MAX = 20;
const AT_ONCE = 4;

const LINE_BREAK = /\r\n|\r|\n/;

/** Why a line does not read, in the page's words. */
function why(code, raw) {
  const text = raw.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const fields = text.split(':');
  if (code === 'PROXY_LINE_SCHEME') return 'Chỉ nhận HTTP, SOCKS5';
  if (code === 'PROXY_LINE_FORMAT') return fields.length < 2 ? 'Thiếu cổng' : fields.length === 3 && !text.includes('@') ? 'Thiếu mật khẩu' : 'Sai dạng';
  if (code === 'PROXY_LINE_PORT') return /:(:|$)/.test(text) ? 'Thiếu cổng' : 'Sai cổng';
  if (code === 'PROXY_LINE_HOST') return 'Sai địa chỉ';
  if (code === 'PROXY_LINE_AUTH') return 'Thiếu user hoặc mật khẩu';
  if (code === 'PROXY_LINE_AMBIGUOUS') return 'Đọc được hai cách';
  return 'Sai dạng';
}

/** [from, to] of the password inside the raw line, or null. "user:pass@host:port" first, then "…:pass" at the end. */
function passPlace(raw, pass) {
  if (!pass) return null;
  const lead = raw.length - raw.trimStart().length;
  const text = raw.trim();
  const at = text.lastIndexOf('@');
  if (at > pass.length && text.slice(at - pass.length, at) === pass && text[at - pass.length - 1] === ':') {
    return [lead + at - pass.length, lead + at];
  }
  for (const tail of [pass, `${pass}/`]) {
    if (text.endsWith(tail)) return [lead + text.length - tail.length, lead + text.length - tail.length + pass.length];
  }
  return null;
}

const local = (host) => host.toLowerCase() === 'localhost' || isLocalAddress(host);

function read(text, parse) {
  if (typeof text !== 'string') throw new HttpError(400, 'Chưa dán proxy');
  if (text.length > MAX_TEXT) throw new HttpError(413, 'Dán ít dòng hơn');
  const list = parse(text);
  learnSecrets(list); // what was just pasted never comes back in any text
  if (list.length > LIST_MAX) throw new HttpError(413, `Tối đa ${LIST_MAX} dòng mỗi lần`);
  return list;
}

/** Pasted text -> one row per line: { line, host, port, user, passAt, type|null } or { line, error }. */
export function previewPaste(text, parse = parseProxyLines) {
  const raws = String(text).split(LINE_BREAK);
  return {
    lines: read(text, parse).map((item) => {
      const raw = raws[item.line - 1] ?? '';
      if (item.error) return { line: item.line, error: why(item.error.code, raw) };
      const { host, port, user, pass, type } = item.proxy;
      if (local(host)) return { line: item.line, error: 'Địa chỉ máy này' };
      if (isPrivateAddress(host)) return { line: item.line, error: 'Địa chỉ mạng nội bộ' };
      return { line: item.line, host, port, user: user ?? '', passAt: passPlace(raw, pass), type: type ? type.toUpperCase() : null };
    }),
  };
}

const NOT_TOLD = { PROXY_UNREACHABLE: 'Không kết nối được', PROXY_TYPE_UNKNOWN: 'Không rõ giao thức', PROXY_ADDRESS_LOCAL: 'Địa chỉ máy này', PROXY_ADDRESS_INVALID: 'Sai địa chỉ' };

/**
 * The protocol of the lines that name none (up to DETECT_MAX): [{ line, type }] or [{ line, error }].
 * @param {{cfg:{port:number|string}, resolveHost?:Function}} ads  only its port and name lookup are used
 */
export async function detectPaste(ads, text, { parse = parseProxyLines, detect = detectProxyType } = {}) {
  const todo = read(text, parse).filter((x) => x.proxy && !x.proxy.type && !local(x.proxy.host) && !isPrivateAddress(x.proxy.host)).slice(0, DETECT_MAX);
  const lines = [];
  const worker = async () => {
    for (let item = todo.shift(); item; item = todo.shift()) {
      const { host, port } = item.proxy;
      const found = await detect(host, port, { apiPort: ads.cfg.port, ...(ads.resolveHost ? { resolve: ads.resolveHost } : {}) })
        .catch(() => ({ type: null, error: { code: '' } }));
      lines.push(found.type ? { line: item.line, type: String(found.type).toUpperCase() } : { line: item.line, error: NOT_TOLD[found.error?.code] ?? 'Chưa dò được' });
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return { lines: lines.sort((a, b) => a.line - b.line) };
}
