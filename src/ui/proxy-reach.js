// Can this saved proxy reach the internet? Asked right before a profile is made on it (owner 2026-12-04, choice A:
// «thử trước khi tạo»), so a dead proxy is never given to a new profile.
// One tunnel through the proxy to REACH_TARGET, closed as soon as the proxy says it is open: no request is sent through
// it and nothing is read from the far side. The proxy's login is sent to the proxy only, never logged or returned.
//   http / https  "CONNECT host:443" (https: TLS to the proxy first); "200" is open, "407" a wrong login
//   socks5        greeting, user/password (RFC 1929) when there is one, CONNECT by name; reply 0 is open
// Other types are not asked: { ok: null }. The caller decides what that means.
// Refused like proxy-detect.js: a proxy on this machine's own addresses is not tried.
import net from 'node:net';
import tls from 'node:tls';
import { isLocalAddress } from '../browser/adspower/proxy-detect.js';

export const REACH_TARGET = { host: 'www.gstatic.com', port: 443 }; // Chrome's own connectivity host
export const REACH_TIMEOUT_MS = 8000;

const SOCKS_REPLY = { 1: 'lỗi máy chủ proxy', 2: 'proxy chặn', 3: 'mạng không tới', 4: 'không tới máy đích', 5: 'bị từ chối', 6: 'hết hạn', 7: 'lệnh không hỗ trợ', 8: 'kiểu địa chỉ không hỗ trợ' };

/**
 * @param {{type:string, host:string, port:string|number, login?:{user?:string, password?:string}}} proxy
 * @param {{target?:{host:string,port:number}, timeoutMs?:number, allowLocal?:boolean, connect?:Function, connectTls?:Function}} [opts]
 * @returns {Promise<{ok:true, ms:number} | {ok:false, why:string} | {ok:null, why:string}>}
 */
export async function proxyReach(proxy, { target = REACH_TARGET, timeoutMs = REACH_TIMEOUT_MS, allowLocal = false, connect = net.connect, connectTls = tls.connect } = {}) {
  const type = String(proxy?.type ?? '').toLowerCase();
  const kind = type === 'http' || type === 'https' ? 'http' : type === 'socks5' ? 'socks5' : null;
  if (!kind) return { ok: null, why: `chưa thử được loại ${type || '?'}` };
  const host = String(proxy.host ?? '');
  const port = Number(proxy.port);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, why: 'thiếu địa chỉ' };
  if (!allowLocal && (host === 'localhost' || isLocalAddress(host))) return { ok: false, why: 'địa chỉ máy này' };
  const user = String(proxy.login?.user ?? '');
  const pass = String(proxy.login?.password ?? '');
  const started = Date.now();
  return new Promise((resolve) => {
    let done = false;
    let buf = Buffer.alloc(0);
    let stage = 0;
    const socket = type === 'https' ? connectTls({ host, port, servername: net.isIP(host) ? undefined : host }) : connect({ host, port });
    const end = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(r);
    };
    const timer = setTimeout(() => end({ ok: false, why: `quá ${Math.round(timeoutMs / 1000)} giây` }), timeoutMs);
    socket.on('error', (err) => end({ ok: false, why: err.code === 'ECONNREFUSED' ? 'bị từ chối kết nối' : err.code === 'ENOTFOUND' ? 'không tìm thấy máy' : 'lỗi kết nối' }));
    socket.on('close', () => end({ ok: false, why: 'proxy đóng kết nối' }));
    const ok = () => end({ ok: true, ms: Date.now() - started });
    socket.once(type === 'https' ? 'secureConnect' : 'connect', () => {
      if (kind === 'http') {
        const auth = user ? `Proxy-Authorization: Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}\r\n` : '';
        socket.write(`CONNECT ${target.host}:${target.port} HTTP/1.1\r\nHost: ${target.host}:${target.port}\r\n${auth}\r\n`);
      } else socket.write(Buffer.from(user ? [5, 2, 0, 2] : [5, 1, 0]));
    });
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (kind === 'http') {
        const head = buf.toString('latin1');
        const status = head.match(/^HTTP\/1\.[01] (\d{3})/);
        if (!status) {
          if (buf.length > 64 || head.includes('\r\n')) end({ ok: false, why: 'không phải proxy HTTP' });
          return;
        }
        const code = Number(status[1]);
        if (code >= 200 && code < 300) return ok();
        return end({ ok: false, why: code === 407 ? 'sai đăng nhập proxy' : `proxy trả ${code}` });
      }
      // socks5: one step per reply
      if (stage === 0) {
        if (buf.length < 2) return;
        if (buf[0] !== 5) return end({ ok: false, why: 'không phải proxy SOCKS5' });
        const method = buf[1];
        buf = buf.subarray(2);
        if (method === 0xff) return end({ ok: false, why: user ? 'proxy không nhận đăng nhập' : 'proxy đòi đăng nhập' });
        if (method === 2) {
          if (!user) return end({ ok: false, why: 'proxy đòi đăng nhập' });
          const u = Buffer.from(user);
          const p = Buffer.from(pass);
          stage = 1;
          return socket.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
        }
        stage = 2;
        return socket.write(socksConnect(target));
      }
      if (stage === 1) {
        if (buf.length < 2) return;
        if (buf[1] !== 0) return end({ ok: false, why: 'sai đăng nhập proxy' });
        buf = buf.subarray(2);
        stage = 2;
        return socket.write(socksConnect(target));
      }
      if (buf.length < 2) return;
      return buf[1] === 0 ? ok() : end({ ok: false, why: SOCKS_REPLY[buf[1]] ?? `proxy trả ${buf[1]}` });
    });
  });
}

function socksConnect({ host, port }) {
  const name = Buffer.from(host);
  return Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([port >> 8, port & 0xff])]);
}
