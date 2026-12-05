// What a failed request tells the page (error-reply.js): only an error written for the page keeps its text; anything
// else answers one fixed sentence, and its detail goes to the log with logins and keys masked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { errorReply, logDetail, safeText, SERVER_ERROR_TEXT } from './error-reply.js';
import { HttpError } from './jobs.js';

const SECRET = 'FAKE-key-77ab';
const quiet = () => {};

test('a 500 never copies err.message to the page, whatever was thrown', () => {
  const thrown = [
    new Error(`ENOENT /Users/x/data/accounts.json ${SECRET}`),
    new TypeError('Cannot read properties of undefined'),
    Object.assign(new Error('upstream said 401 for token abc'), { status: 401 }),
    Object.assign(new Error('chi tiết nội bộ'), { status: 400, name: 'HttpError' }), // looks like one, is not one
    Object.assign(new Error('risky detail'), { risky: [{ reason: SECRET }] }),
    'a thrown string with /etc/passwd',
    { message: `plain object ${SECRET}` },
    null,
    undefined,
  ];
  for (const err of thrown) {
    assert.deepEqual(errorReply(err, { log: quiet }), { status: 500, body: { error: SERVER_ERROR_TEXT } }, String(err?.message ?? err));
  }
});

test('an HttpError keeps its own text and status; the risky list goes with it; nothing is logged', () => {
  const logged = [];
  const err = Object.assign(new HttpError(409, 'Cần xác nhận giá trị rủi ro'), { risky: [{ label: 'x' }] });
  assert.deepEqual(errorReply(err, { log: (t) => logged.push(t) }), { status: 409, body: { error: 'Cần xác nhận giá trị rủi ro', risky: [{ label: 'x' }] } });
  assert.deepEqual(logged, []);
});

test('a translator turns a known back-end error into the page text; what it leaves unchanged stays a 500', () => {
  const translate = (e) => (e.code === 'KNOWN' ? new HttpError(422, 'Câu cho trang') : e);
  assert.deepEqual(errorReply(Object.assign(new Error('raw'), { code: 'KNOWN' }), { translate, log: quiet }), { status: 422, body: { error: 'Câu cho trang' } });
  assert.equal(errorReply(new Error('raw'), { translate, log: quiet }).body.error, SERVER_ERROR_TEXT);
});

test('the log has the request, the code and the frames, without logins or keys', () => {
  const logged = [];
  const err = Object.assign(new Error(`fail http://u1:${SECRET}@203.0.113.1:80 password=${SECRET}\nsecond line ${SECRET}`), { code: 'EFAIL' });
  logDetail(err, 'POST /api/x', (t) => logged.push(t));
  assert.match(logged[0], /\[ui\] POST \/api\/x: Error EFAIL: fail/);
  assert.match(logged[0], /\n\s+at .*error-reply\.test\.js:\d+:\d+/);
  assert.ok(!logged[0].includes(SECRET));
});

test('safeText: one line, cut before data, known keys and given secrets masked', () => {
  const was = process.env.EMAIL_API_KEY;
  process.env.EMAIL_API_KEY = SECRET;
  try {
    assert.equal(safeText(`key ${SECRET} refused`), 'key *** refused');
  } finally {
    if (was === undefined) delete process.env.EMAIL_API_KEY;
    else process.env.EMAIL_API_KEY = was;
  }
  assert.equal(safeText('refused {"password":"x"}'), 'refused');
  assert.equal(safeText('a\nb'), 'a');
  for (const line of ['203.0.113.1:80:u1:pw-12345', 'u1:pw-12345@203.0.113.1:80', 'proxy_password=pw-12345']) assert.ok(!safeText(line).includes('pw-12345'), line);
});
