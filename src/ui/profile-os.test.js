// The OS of a profile comes from its User-Agent only; unknown gives nothing (no logo), never a guess.
import test from 'node:test';
import assert from 'node:assert/strict';
import { osFromUa, createProfileOs } from './profile-os.js';

const UA = {
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
  win: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Mobile Safari/537.36',
  ios: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/155.0.0.0 Mobile/15E148 Safari/604.1',
  cros: 'Mozilla/5.0 (X11; CrOS x86_64 15662.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
};

test('each User-Agent gives its system; Android and iPhone are not read as Linux or macOS; anything else gives nothing', () => {
  assert.deepEqual(Object.entries(UA).map(([k, v]) => [k, osFromUa(v)]), [['mac', 'macOS'], ['win', 'Windows'], ['linux', 'Linux'], ['android', 'Android'], ['ios', 'iOS'], ['cros', '']]);
  for (const nothing of ['', null, undefined, 'curl/8', 'Mozilla/5.0']) assert.equal(osFromUa(nothing), '');
});

test('the book reads ten at a time, one read at a time, keeps what it learnt, tries an unknown again only later', async () => {
  const state = {};
  const asked = [];
  let t = 1000;
  let changes = 0;
  const ads = { async getUA(ids) { asked.push(ids.length); return { list: ids.map((id, i) => ({ profile_id: id, ua: id === 'p3' ? 'nonsense' : i % 2 ? UA.win : UA.mac })) }; } };
  const book = createProfileOs({ ads, state, onChange: () => changes++, now: () => t });
  const ids = Array.from({ length: 23 }, (_, i) => `p${i}`);
  const a = book.read(ids);
  assert.equal(book.read(ids), a, 'a second call while reading shares the read');
  await a;
  assert.deepEqual(asked, [10, 10, 3]);
  assert.equal(book.of('p0'), 'macOS');
  assert.equal(book.of('p1'), 'Windows');
  assert.equal(book.of('p3'), '', 'the unknown stays unknown');
  assert.equal(changes, 1);
  assert.equal(state.profileOs.p0, 'macOS');
  await book.read(ids);
  assert.deepEqual(asked, [10, 10, 3], 'nothing new to ask: the unknown one was tried a moment ago');
  t += 11 * 60_000;
  await book.read(ids);
  assert.deepEqual(asked, [10, 10, 3, 1], 'tried again after the wait');
});

test('a failed read leaves everything as it was and does not throw', async () => {
  const state = { profileOs: { a: 'Linux' } };
  const book = createProfileOs({ ads: { getUA: async () => { throw new Error('down'); } }, state });
  await book.read(['a', 'b']);
  assert.equal(book.of('a'), 'Linux');
  assert.equal(book.of('b'), '');
});

test('the monitor puts the system on each profile of the page once it is read; unknown ones carry no field', async () => {
  const { Monitor } = await import('./monitor.js');
  const state = { login: {}, emails: {}, fidelity: {}, gate: {}, opens: {}, scores: [], prefs: {}, jobs: [] };
  const ads = {
    cfg: { port: 1 },
    status: async () => true,
    call: async () => ({ list: [] }),
    listProfiles: async () => [{ profile_id: 'a1', profile_no: 1, name: 'x' }, { profile_id: 'a2', profile_no: 2, name: 'y' }, { profile_id: 'a3', profile_no: 3, name: 'z' }],
    listGroups: async () => [],
    getUA: async () => ({ list: [{ profile_id: 'a1', ua: UA.mac }, { profile_id: 'a2', ua: UA.linux }, { profile_id: 'a3', ua: 'nonsense' }] }),
  };
  const m = new Monitor({ ads, hub: { send() {} }, state });
  let saved = 0;
  m.onOsChange = () => saved++;
  await m.tick({ full: true });
  await m.os.read(['a1']); // joins the read the tick started
  const by = Object.fromEntries(m.snapshot().profiles.map((p) => [p.id, p]));
  assert.equal(by.a1.os, 'macOS');
  assert.equal(by.a2.os, 'Linux');
  assert.ok(!('os' in by.a3), 'unknown: no field, never a guess');
  assert.equal(saved, 1);
  assert.deepEqual(state.profileOs, { a1: 'macOS', a2: 'Linux' });
});
