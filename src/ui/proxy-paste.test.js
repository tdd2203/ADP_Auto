// The paste box of "Tự gán" on the server: every accepted form read into fields by the back end's parser, short
// words for a bad line, no password in any answer, the protocol asked only of lines that name none.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DETECT_MAX, detectPaste, previewPaste } from './proxy-paste.js';

const PW = 'FAKE:pw@77';
const slice = (text, row) => text.split('\n')[row.line - 1].slice(...row.passAt);

test('each accepted form becomes fields; the password is only a place in the pasted text', () => {
  const text = [`192.0.2.10:8000:khach:${PW}`, '192.0.2.11:8000', `khach:${PW}@192.0.2.12:8000`, `  http://khach:${PW}@192.0.2.13:8000/`, `socks5://192.0.2.14:1080:khach:80`, 'u:80@192.0.2.15:80'].join('\n');
  const { lines } = previewPaste(text);
  assert.deepEqual(lines.map((x) => [x.host, x.port, x.user, x.type]), [
    ['192.0.2.10', '8000', 'khach', null], ['192.0.2.11', '8000', '', null], ['192.0.2.12', '8000', 'khach', null],
    ['192.0.2.13', '8000', 'khach', 'HTTP'], ['192.0.2.14', '1080', 'khach', 'SOCKS5'], ['192.0.2.15', '80', 'u', null],
  ]);
  assert.deepEqual(lines.filter((x) => x.passAt).map((x) => slice(text, x)), [PW, PW, PW, '80', '80']);
  assert.equal(lines[1].passAt, null);
  assert.equal(lines[5].passAt[0], 2, 'the password, not the port that spells the same');
  assert.ok(!JSON.stringify(lines).includes(PW));
});

test('a bad line says what is wrong in at most six words', () => {
  const { lines } = previewPaste(['192.0.2.10', 'ftp://192.0.2.10:21', '192.0.2.10:99999', '192.0.2.10:80:khach', '192.0.2.10:', '127.0.0.1:8080', 'bad host:80'].join('\n'));
  assert.deepEqual(lines.map((x) => x.error), ['Thiếu cổng', 'Chỉ nhận HTTP, SOCKS5', 'Sai cổng', 'Thiếu mật khẩu', 'Thiếu cổng', 'Địa chỉ máy này', 'Sai địa chỉ']);
  assert.ok(lines.every((x) => x.error.split(' ').length <= 6 && !('host' in x)));
  assert.throws(() => previewPaste('192.0.2.1:80\n'.repeat(201)), /Tối đa/);
});

test('the protocol is asked only of lines that name none, at most DETECT_MAX', async () => {
  const asked = [];
  const detect = async (host, port, options) => {
    asked.push(host);
    assert.equal(options.apiPort, 50325);
    if (host === '192.0.2.2') return { type: null, error: { code: 'PROXY_UNREACHABLE', message: 'dài' } };
    if (host === '192.0.2.3') throw new Error(`boom ${PW}`);
    return { type: 'socks5', error: null };
  };
  const ads = { cfg: { port: 50325 } };
  const out = await detectPaste(ads, [`192.0.2.1:80:u:${PW}`, '192.0.2.2:80', '192.0.2.3:80', 'http://192.0.2.4:80', '192.0.2.5', '127.0.0.1:80'].join('\n'), { detect });
  assert.deepEqual(out.lines, [{ line: 1, type: 'SOCKS5' }, { line: 2, error: 'Không kết nối được' }, { line: 3, error: 'Chưa dò được' }]);
  assert.deepEqual(asked.sort(), ['192.0.2.1', '192.0.2.2', '192.0.2.3']);
  asked.length = 0;
  await detectPaste(ads, Array.from({ length: 30 }, (_, i) => `192.0.2.${i + 10}:80`).join('\n'), { detect });
  assert.equal(asked.length, DETECT_MAX);
});

test('the page is told this server reads pastes, and an older one is not asked to', () => {
  const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.match(read('./server.js'), /config: \{[^\n]*proxyPaste: true/);
  assert.match(read('./public/views.js'), /const pasteReads = \(\) => PXB\.on && S\.config\.proxyPaste === true;/);
});

test('private-network addresses are refused, in the preview and in a list', async () => {
  const { readList } = await import('./proxy-batch.js');
  const lan = ['10.0.0.1:80', '192.168.1.2:80', '172.16.0.1:80', '172.31.9.9:80', '[fd00::1]:80'];
  assert.deepEqual(previewPaste(lan.join('\n')).lines.map((x) => x.error), lan.map(() => 'Địa chỉ mạng nội bộ'));
  for (const line of lan) assert.throws(() => readList(line), /Dòng 1: địa chỉ nội bộ/);
  assert.ok(previewPaste(['172.32.0.1:80', '11.0.0.1:80', 'fd-proxy.example:80'].join('\n')).lines.every((x) => x.host));
});
