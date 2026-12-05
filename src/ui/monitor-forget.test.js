// A profile a job deleted leaves the page at once (monitor.forget), and a list read that started before the delete
// cannot bring it back; a read started after it is trusted (owner 2026-12-04: deleted rows took long to go).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Monitor } from './monitor.js';

function fake(listed) {
  const sent = [];
  let release = null;
  const ads = {
    status: async () => true,
    cfg: { port: 1, testProxyIds: [] },
    call: async (cmd) => {
      if (cmd === 'get-proxy-list' && ads.onProxies) { const f = ads.onProxies; ads.onProxies = null; await f(); }
      return { list: [] };
    },
    listProfiles: async () => {
      const copy = listed.map((p) => ({ ...p }));
      if (release) await new Promise((r) => { const go = release; release = null; go(r); });
      return copy;
    },
    listGroups: async () => [],
    hold(fn) { release = fn; },
  };
  const hub = { size: 1, send: (kind, data) => sent.push(data) };
  const m = new Monitor({ ads, hub, state: { emails: {}, login: {} } });
  m.api.up = true;
  return { m, ads, sent };
}
const item = (id, no) => ({ profile_id: id, profile_no: no, name: `p${no}` });

test('forget takes the profile off the snapshot at once', async () => {
  const { m, sent } = fake([item('a', 1), item('b', 2)]);
  await m.tick({ full: true });
  m.forget('a');
  assert.deepEqual(sent.at(-1).profiles.map((p) => p.id), ['b']);
});

test('a list read started before the delete cannot bring it back; a later one can', async () => {
  const listed = [item('a', 1), item('b', 2)];
  const { m, ads } = fake(listed);
  await m.tick({ full: true });
  let resume;
  ads.hold((r) => { resume = r; });
  const inFlight = m.tick({ full: true }); // read has started, holding the old list
  await new Promise((r) => setImmediate(r));
  m.forget('a');
  resume();
  await inFlight;
  assert.deepEqual(m.profiles.map((p) => p.id), ['b']);
  // restored from the bin: the next read lists it again and is trusted
  await new Promise((r) => setTimeout(r, 2));
  await m.tick({ full: true });
  assert.deepEqual(m.profiles.map((p) => p.id).sort(), ['a', 'b']);
});

test('a delete made while the saved proxies are read still holds', async () => {
  const { m, ads } = fake([item('a', 1), item('b', 2)]);
  await m.tick({ full: true });
  ads.onProxies = async () => m.forget('a'); // lands after the list read, before the list is kept
  await m.tick({ full: true });
  assert.deepEqual(m.profiles.map((p) => p.id), ['b']);
});
