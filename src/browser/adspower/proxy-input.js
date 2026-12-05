// Proxy lines a person pastes -> proxy settings. Pure: no I/O, no logging.
// The result of a good line holds the pasted user and password (addProxies needs them): keep it in the process that
// received the text; never send it to a page, a log or a file. An error names the line number only, never its content.
import net from 'node:net';

/** The only two kinds taken (owner, 2026-12-03: «chỉ có http và sock5 thôi»). */
export const PROXY_TYPES = Object.freeze(['http', 'socks5']);
/** Other spellings of one of them. socks5h = SOCKS5 with names resolved by the proxy. "socks://" could mean SOCKS4: not taken. */
const SPELLED = Object.freeze({ socks5h: 'socks5' });

const MESSAGES = {
  PROXY_LINE_FORMAT: 'không đúng dạng nào: host:port, host:port:user:mật_khẩu, user:mật_khẩu@host:port, hoặc giao_thức://…',
  PROXY_LINE_SCHEME: 'chỉ nhận HTTP và SOCKS5',
  PROXY_LINE_HOST: 'địa chỉ máy chủ không hợp lệ (IPv6 phải đặt trong [ ])',
  PROXY_LINE_PORT: 'cổng phải là số từ 1 đến 65535',
  PROXY_LINE_AUTH: 'có đăng nhập thì cần cả user và mật khẩu',
  PROXY_LINE_AMBIGUOUS: 'đọc được theo hai cách (có cả ":" và "@"): ghi lại dạng giao_thức://user:mật_khẩu@host:port',
};

/** A host as typed (IPv6 in brackets) -> the bare host, or null. */
export function readHost(text) {
  const s = String(text ?? '');
  if (s.startsWith('[') || s.endsWith(']')) {
    const inner = s.slice(1, -1);
    return s.startsWith('[') && s.endsWith(']') && net.isIPv6(inner) ? inner : null;
  }
  if (!s || s.length > 253 || !/^[A-Za-z0-9._-]+$/.test(s)) return null;
  return /^[\d.]+$/.test(s) && !net.isIPv4(s) ? null : s;
}

/** 1-65535 -> its plain decimal text, or null. */
export function readPort(text) {
  const s = String(text ?? '');
  const n = /^\d{1,5}$/.test(s) ? Number(s) : 0;
  return n >= 1 && n <= 65535 ? String(n) : null;
}

function build(hostText, portText, user, pass) {
  const host = readHost(hostText);
  if (!host) return { code: 'PROXY_LINE_HOST' };
  const port = readPort(portText);
  if (!port) return { code: 'PROXY_LINE_PORT' };
  if (user === undefined) return { proxy: { host, port } };
  if (!user || !pass) return { code: 'PROXY_LINE_AUTH' };
  return { proxy: { host, port, user, pass } };
}

/** host:port or host:port:user:pass (the password may hold ':' and '@'). */
function colonForm(text) {
  const m = /^(\[[^\]]*\]|[^:@[\]]*):([^:]*)(?::([^:]*):(.*))?$/.exec(text);
  return m ? build(m[1], m[2], m[3], m[4]) : { code: 'PROXY_LINE_FORMAT' };
}

/** user:pass@host:port (the password may hold ':' and '@'). */
function atForm(text) {
  const at = text.lastIndexOf('@');
  const address = /^(\[[^\]]*\]|[^:[\]]*):([^:]*)$/.exec(text.slice(at + 1));
  if (!address) return { code: 'PROXY_LINE_FORMAT' };
  const login = text.slice(0, at);
  const colon = login.indexOf(':');
  return build(address[1], address[2], colon < 0 ? login : login.slice(0, colon), colon < 0 ? '' : login.slice(colon + 1));
}

function readAddress(text) {
  if (!text.includes('@')) {
    const read = colonForm(text);
    // "2001:db8::1:8080": say what is wrong, not that the port is.
    return read.proxy || text.startsWith('[') || !/^[0-9a-f]*:[0-9a-f]*:[0-9a-f:]*:\d+$/i.test(text) || !text.includes('::') ? read : { code: 'PROXY_LINE_HOST' };
  }
  const at = atForm(text);
  const colon = colonForm(text);
  // Both readings give an address: only a first field that looks like one (a dot, brackets) makes it a real doubt.
  if (at.proxy && colon.proxy?.user !== undefined && /^\[|^[^:]*\./.test(text)) return { code: 'PROXY_LINE_AMBIGUOUS' };
  if (at.proxy) return at;
  return colon.proxy ? colon : at;
}

function readLine(text) {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text);
  if (!scheme) return { type: null, ...readAddress(text) };
  const written = scheme[1].toLowerCase();
  const type = SPELLED[written] ?? written;
  if (!PROXY_TYPES.includes(type)) return { code: 'PROXY_LINE_SCHEME' };
  const rest = text.slice(scheme[0].length);
  const read = readAddress(rest);
  // A URL's trailing "/" — only when the line does not read without taking it away.
  return { type, ...(!read.proxy && rest.endsWith('/') ? readAddress(rest.slice(0, -1)) : read) };
}

/**
 * @param {string} text  one proxy per line; empty lines are skipped
 * @returns {({line:number, proxy:{type:'http'|'socks5'|null, host:string, port:string, user?:string, pass?:string}}
 *           | {line:number, error:{code:string, message:string}})[]}  line = 1-based line of the text; type null =
 *   the line names no protocol (detectProxyType). IPv6 hosts come back without brackets. Nothing is decoded.
 */
export function parseProxyLines(text) {
  return String(text ?? '').split(/\r\n|\r|\n/).flatMap((raw, index) => {
    const line = index + 1;
    const trimmed = raw.trim();
    if (!trimmed) return [];
    const { type, proxy, code } = readLine(trimmed);
    if (proxy) return [{ line, proxy: { type, ...proxy } }];
    return [{ line, error: { code, message: `Dòng ${line}: ${MESSAGES[code]}.` } }];
  });
}
