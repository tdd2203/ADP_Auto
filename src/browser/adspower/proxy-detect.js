// Which protocol a pasted proxy speaks, asked of that proxy alone (coordinator's decision (a), 2026-12-03): plain TCP
// to host:port, no third host, no user or password sent, nothing logged. This is not a client of the Local API.
// Refused unless allowLocal (tests and measurements): this machine's own addresses (127.0.0.0/8, ::1, 0.0.0.0/8, ::),
// link-local ones (169.254.0.0/16, fe80::/10), a name that resolves to any of them, and the Local API's port on any
// host. Private networks (10/8, 192.168/16, ...) stay allowed: a proxy may live there.
// Only HTTP and SOCKS5 are taken (owner, 2026-12-03: «chỉ có http và sock5 thôi»):
//   http    "OPTIONS *" is answered with "HTTP/1."
//   socks5  the greeting (offers: no login, user/password) is answered with a SOCKS5 method choice
// Both run side by side; when both answer, http wins. Neither: type null. Never guessed.
// Whether the login works is not asked here: measuring the proxy's country shows that.
// Measured 2026-12-03 on the three test proxies: http answers "400" after 17-19 ms, the SOCKS5 greeting gets nothing.
// SOCKS5 has only been seen answering from the stand-in servers of proxy-detect.test.js.
import dns from 'node:dns';
import net from 'node:net';
import { loadDotEnv } from './config.js';
import { readHost, readPort } from './proxy-input.js';

export const DETECT_TIMEOUT_MS = 5000;

const LOCAL = new net.BlockList();
LOCAL.addSubnet('127.0.0.0', 8, 'ipv4');
LOCAL.addSubnet('0.0.0.0', 8, 'ipv4');
LOCAL.addSubnet('169.254.0.0', 16, 'ipv4');
LOCAL.addAddress('::1', 'ipv6');
LOCAL.addAddress('::', 'ipv6');
LOCAL.addSubnet('fe80::', 10, 'ipv6');
// The same IPv4 ranges written the other ways an IPv6 address can carry them: IPv4-compatible (::a.b.c.d),
// IPv4-translated (::ffff:0:a.b.c.d) and the NAT64 prefix (64:ff9b::a.b.c.d). Refused: the safe side.
for (const [prefix, bits] of [['::', 104], ['::ffff:0:', 104], ['64:ff9b::', 104]]) {
  LOCAL.addSubnet(`${prefix}7f00:0`, bits, 'ipv6');
  LOCAL.addSubnet(`${prefix}0:0`, bits, 'ipv6');
  LOCAL.addSubnet(`${prefix}a9fe:0`, bits + 8, 'ipv6');
}

/** Is this IP address one detection refuses? IPv4 written inside IPv6 (::ffff:127.0.0.1) counts as the IPv4. */
export function isLocalAddress(ip) {
  const family = net.isIP(String(ip));
  return family !== 0 && LOCAL.check(String(ip), `ipv${family}`);
}

const apiPortInUse = () => {
  loadDotEnv();
  return process.env.ADS_PORT || '50325';
};

/** The addresses of a host, or [] when there are none within the time. */
async function addressesOf(host, resolve, timeoutMs) {
  const family = net.isIP(host);
  if (family) return [{ address: host, family }];
  let timer;
  try {
    return await Promise.race([resolve(host), new Promise((done) => { timer = setTimeout(done, timeoutMs, []); })]);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

const resolveAll = (host) => dns.promises.lookup(host, { all: true });

/** A resolver that asks once per name: a check and the detection after it see the same answer. */
export function onceResolver(resolve = resolveAll) {
  const asked = new Map();
  return (host) => {
    if (!asked.has(host)) asked.set(host, resolve(host));
    return asked.get(host);
  };
}

/**
 * Is host:port one this tool refuses to talk to or save: a local address, a name that resolves to one, or the Local
 * API's port? A name that does not resolve is not local. Looks the name up; opens no connection.
 * @returns {Promise<{local:boolean, addresses:{address:string, family:number}[]}>}
 */
export async function localCheck(host, port, { apiPort, resolve = resolveAll, timeoutMs = DETECT_TIMEOUT_MS } = {}) {
  if (readPort(port) === String(apiPort ?? apiPortInUse())) return { local: true, addresses: [] };
  const text = String(host ?? '').trim().replace(/^\[(.*)\]$/, '$1');
  const addresses = await addressesOf(text, resolve, timeoutMs);
  return { local: addresses.some((a) => isLocalAddress(a.address)), addresses };
}

const SOCKS5_GREETING = Buffer.from([5, 2, 0, 2]);
const SOCKS5_CHOICES = [0x00, 0x02, 0xff];

const PROBES = [
  {
    type: 'http',
    hello: (host, port) => `OPTIONS * HTTP/1.1\r\nHost: ${net.isIPv6(host) ? `[${host}]` : host}:${port}\r\nConnection: close\r\n\r\n`,
    read: (got) => (got.length < 7 ? null : got.subarray(0, 7).toString('latin1') === 'HTTP/1.'),
  },
  {
    type: 'socks5',
    hello: () => SOCKS5_GREETING,
    read: (got) => (got.length < 2 ? null : got[0] === 5 && SOCKS5_CHOICES.includes(got[1])),
  },
];

/** One question on its own connection. @returns {{done:Promise<{yes:boolean, reached:boolean}>, stop:() => void}} */
function ask(probe, host, port, lookup, timeoutMs) {
  let reached = false;
  let finish;
  const done = new Promise((resolve) => {
    const socket = net.connect({ host, port, lookup });
    const timer = setTimeout(() => finish(false), timeoutMs);
    finish = (yes) => {
      clearTimeout(timer);
      socket.destroy();
      resolve({ yes, reached });
    };
    socket.on('error', () => finish(false));
    socket.on('close', () => finish(false));
    socket.on('connect', () => {
      reached = true;
      socket.write(probe.hello(host, port));
    });
    let got = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      got = Buffer.concat([got, chunk]);
      const answer = probe.read(got);
      if (answer !== null) finish(answer);
    });
  });
  return { done, stop: () => finish(false) };
}

const unknown = (code, message) => ({ type: null, error: { code, message } });

/**
 * @param {string} host  no brackets needed for IPv6
 * @param {string|number} port
 * @param {object} [options]
 * @param {number} [options.timeoutMs]
 * @param {string|number} [options.apiPort]  the Local API port in use (default: ADS_PORT)
 * @param {boolean} [options.allowLocal]  tests and measurements only: nothing is refused as local
 * @param {(host:string) => Promise<{address:string, family:number}[]>} [options.resolve]  name lookup (tests)
 * @returns {Promise<{type:'http'|'socks5', error:null} | {type:null, error:{code:'PROXY_ADDRESS_INVALID'
 *   |'PROXY_ADDRESS_LOCAL'|'PROXY_UNREACHABLE'|'PROXY_TYPE_UNKNOWN', message:string}}>}
 */
export async function detectProxyType(host, port, { timeoutMs = DETECT_TIMEOUT_MS, apiPort, allowLocal = false, resolve = resolveAll } = {}) {
  const text = String(host ?? '');
  const address = net.isIPv6(text) ? text : readHost(text);
  const number = readPort(port);
  if (!address || !number) return unknown('PROXY_ADDRESS_INVALID', 'Địa chỉ hoặc cổng của proxy không hợp lệ.');
  const local = () => unknown('PROXY_ADDRESS_LOCAL', 'Không dò địa chỉ nội bộ của máy này.');
  const deadline = Date.now() + timeoutMs;
  let found;
  if (allowLocal) found = await addressesOf(address, resolve, timeoutMs);
  else {
    const checked = await localCheck(address, number, { apiPort, resolve, timeoutMs });
    if (checked.local) return local();
    found = checked.addresses;
  }
  const unreachable = () => unknown('PROXY_UNREACHABLE', 'Không kết nối được tới proxy: kiểm lại địa chỉ, cổng, hoặc proxy đang tắt.');
  if (!found.length) return unreachable();
  // The connections go to the addresses just checked: the name is not looked up a second time.
  const lookup = (_name, options, done) => (options?.all ? done(null, found) : done(null, found[0].address, found[0].family));
  const left = Math.max(1, deadline - Date.now());
  const asked = PROBES.map((probe) => ({ type: probe.type, ...ask(probe, address, Number(number), lookup, left) }));
  let reached = false;
  try {
    for (const { type, done } of asked) {
      const answer = await done;
      if (answer.yes) return { type, error: null };
      reached ||= answer.reached;
    }
  } finally {
    for (const { stop } of asked) stop();
  }
  return reached
    ? unknown('PROXY_TYPE_UNKNOWN', 'Máy chủ có trả kết nối nhưng không nhận ra giao thức (HTTP, SOCKS5): chọn giao thức bằng tay.')
    : unreachable();
}
