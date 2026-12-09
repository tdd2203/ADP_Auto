// stopAfterLink (owner 2026-12-07, «khi dán link xong k cần thao tác gì cả, tất cả các việc sau tôi sẽ làm»): the
// claude.ai login types the email, reads the link, opens it in a new tab of the profile, and stops there.
// A fake tab and a fake mailbox; no browser, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SITE_LOGINS } from './login.js';

const LINK = 'https://claude.ai/magic-link#TOKEN';

function fakes() {
  const t = { opened: [], ranOnMagic: 0, typed: [] };
  const magic = { run: async () => { t.ranOnMagic++; return 'https://claude.ai/new'; } };
  const tab = {
    run: async (js) => (js.includes('.value') && !js.includes('setter') ? 'a@x.com' : js.includes('frame=challenge') ? { visible: false } : undefined),
    typeHuman: async (s) => t.typed.push(s),
    newTab: async (url) => { t.opened.push(url); return magic; },
  };
  const mail = { latestMessage: async () => ({ message: { sender: 'anthropic', links: [{ url: LINK }] } }) };
  return { t, tab, mail };
}

test('stopAfterLink: the link is opened, then nothing is done in it', { timeout: 30_000 }, async () => {
  const { t, tab, mail } = fakes();
  const r = await SITE_LOGINS['claude.ai'].handler(tab, { email: 'a@x.com', mail, log: () => {}, stopAfterLink: true });
  assert.deepEqual(t.typed, ['a@x.com']);
  assert.deepEqual(t.opened, [LINK]);
  assert.equal(t.ranOnMagic, 0, 'no captcha wait or check in the opened link');
  assert.equal(r.handedOver, true);
});

test('without it: the old way, the opened page is checked', { timeout: 30_000 }, async () => {
  const { t, tab, mail } = fakes();
  const r = await SITE_LOGINS['claude.ai'].handler(tab, { email: 'a@x.com', mail, log: () => {} });
  assert.ok(t.ranOnMagic > 0);
  assert.equal(r.success, true);
  assert.equal(r.handedOver, undefined);
});
