// showProfileWindow with a fake ads and a fake CDP connection: no AdsPower, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { showProfileWindow } from './window-show.js';

const WS = 'ws://127.0.0.1:50999/devtools/browser/secret-token-123';

function fakeAds(list) {
  return { calls: [], async call(cmd) { this.calls.push(cmd); if (list instanceof Error) throw list; return { list }; } };
}

function fakeCdp({ windowState = 'normal', product = 'Chrome/155.0', targets, failWindow = false, hang = false, failSend = null } = {}) {
  const f = { connects: 0, closed: 0, log: [] };
  f.connect = async () => {
    f.connects++;
    return {
      close: () => { f.closed++; },
      send: async (method, params) => {
        f.log.push(method);
        if (hang) return new Promise(() => {});
        if (failSend) throw new Error(`${failSend} ${WS} /Users/x/y`);
        if (method === 'Browser.getVersion') return { product };
        if (method === 'Target.getTargets') return { targetInfos: targets ?? [{ type: 'page', targetId: 'T1' }] };
        if (method === 'Browser.getWindowForTarget') { if (failWindow) throw new Error('no window'); return { windowId: 7, bounds: { windowState } }; }
        return {};
      },
    };
  };
  return f;
}

const open = [{ user_id: 'abc123', ws: { puppeteer: WS } }];
const noRun = async () => { throw new Error('no os'); };
const LINE = '/Applications/Foo/Chrome.app/Contents/MacOS/Chrome --user-data-dir=/x/cache/abc123_1';
const opts = (f, extra) => ({ commandLine: async () => LINE, connect: f.connect, platform: 'linux', run: noRun, timeoutMs: 200, ...extra });

test('not open: WINDOW_NOT_OPEN, zero connects', async () => {
  const f = fakeCdp();
  await assert.rejects(showProfileWindow(fakeAds([{ user_id: 'zzz', ws: WS }]), 'abc123', opts(f)), { code: 'WINDOW_NOT_OPEN' });
  assert.equal(f.connects, 0);
});

test('hidden (headless product) -> WINDOW_HIDDEN_MODE, connection closed', async () => {
  const f = fakeCdp({ product: 'HeadlessChrome/155.0' });
  await assert.rejects(showProfileWindow(fakeAds(open), 'abc123', opts(f)), { code: 'WINDOW_HIDDEN_MODE' });
  assert.equal(f.closed, 1);
});

test('hidden (no window for target) -> WINDOW_HIDDEN_MODE', async () => {
  const f = fakeCdp({ failWindow: true });
  await assert.rejects(showProfileWindow(fakeAds(open), 'abc123', opts(f)), { code: 'WINDOW_HIDDEN_MODE' });
});

test('minimised: setWindowBounds normal, then activateTarget', async () => {
  const f = fakeCdp({ windowState: 'minimized' });
  const r = await showProfileWindow(fakeAds(open), 'abc123', opts(f));
  assert.deepEqual(r, { shown: true, how: ['unminimize', 'activateTarget'] });
  const i = f.log.indexOf('Browser.setWindowBounds');
  assert.ok(i > 0 && f.log.indexOf('Target.activateTarget') > i);
  assert.equal(f.closed, 1);
});

test('normal: activateTarget only', async () => {
  const f = fakeCdp();
  const r = await showProfileWindow(fakeAds(open), 'abc123', opts(f));
  assert.deepEqual(r.how, ['activateTarget']);
  assert.ok(!f.log.includes('Browser.setWindowBounds'));
});

test('no page targets -> WINDOW_SHOW_FAILED', async () => {
  const f = fakeCdp({ targets: [{ type: 'service_worker', targetId: 'S' }] });
  await assert.rejects(showProfileWindow(fakeAds(open), 'abc123', opts(f)), { code: 'WINDOW_SHOW_FAILED' });
  assert.equal(f.closed, 1);
});

test('CDP timeout -> WINDOW_SHOW_FAILED and connection closed', async () => {
  const f = fakeCdp({ hang: true });
  await assert.rejects(showProfileWindow(fakeAds(open), 'abc123', opts(f, { timeoutMs: 50 })), { code: 'WINDOW_SHOW_FAILED' });
  assert.equal(f.closed, 1);
});

test('never Runtime.evaluate / Target.createTarget / navigate', async () => {
  const f = fakeCdp({ windowState: 'minimized' });
  await showProfileWindow(fakeAds(open), 'abc123', opts(f));
  for (const m of f.log) assert.ok(!/^(Runtime|Page)\./.test(m) && m !== 'Target.createTarget', m);
});

test('invalid profile id rejected before any call', async () => {
  const f = fakeCdp();
  const ads = fakeAds(open);
  for (const bad of ['', 'a b', '../x', 5, null, 'x'.repeat(65)]) {
    await assert.rejects(showProfileWindow(ads, bad, opts(f)), { code: 'WINDOW_SHOW_FAILED' });
  }
  assert.equal(ads.calls.length, 0);
  assert.equal(f.connects, 0);
});

test('error detail has no ws URL, token or path', async () => {
  const f = fakeCdp({ failSend: 'Target.getTargets: boom' });
  try {
    await showProfileWindow(fakeAds(open), 'abc123', opts(f));
    assert.fail('should throw');
  } catch (err) {
    assert.equal(err.code, 'WINDOW_SHOW_FAILED');
    assert.ok(err.detail && !/ws:|secret-token|\/Users|127\.0\.0\.1/.test(err.detail + err.message), err.detail);
  }
});

const EXE = '/Applications/Foo/Chrome.app/Contents/MacOS/Chrome';
/** Fake OS: listener pids, the ps table (profile process), the listener's executable and ppids. */
function fakeOs({ listeners = '4242\n', table = `4242 ${LINE}\n`, exe = EXE, ppid = {} } = {}) {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'lsof') return listeners;
    if (cmd === 'ps' && args[0] === '-axww') return table;
    if (cmd === 'ps' && args.at(-1) === 'comm=') return exe;
    if (cmd === 'ps' && args.at(-1) === 'ppid=') return String(ppid[args[1]] ?? 1);
    if (cmd === 'open') return '';
    throw new Error('unexpected');
  };
  return { run, calls, opened: () => calls.some((c) => c[0] === 'open') };
}
const mac = (os, ads = fakeAds(open)) => showProfileWindow(ads, 'abc123', opts(fakeCdp(), { platform: 'darwin', run: os.run }));

test('macOS: single browser, same pid -> open the app bundle; two browsers -> skipped', async () => {
  const os = fakeOs();
  assert.deepEqual((await mac(os)).how, ['activateTarget', 'open-app']);
  assert.deepEqual(os.calls.at(-1), ['open', '/Applications/Foo/Chrome.app']);
  const os2 = fakeOs();
  const r2 = await mac(os2, fakeAds([...open, { user_id: 'other', ws: WS }]));
  assert.deepEqual(r2.how, ['activateTarget']);
  assert.equal(os2.calls.length, 0);
});

test('macOS: several listener pids -> skipped', async () => {
  const os = fakeOs({ listeners: '4242\n4243\n' });
  assert.deepEqual((await mac(os)).how, ['activateTarget']);
  assert.ok(!os.opened());
});

test('macOS: executable outside <bundle>/Contents/MacOS -> skipped', async () => {
  for (const exe of ['/Applications/Other/Chrome.app/Contents/MacOS/Chrome', '/Applications/Foo/Chrome.app/Contents/Frameworks/x']) {
    const os = fakeOs({ exe });
    assert.deepEqual((await mac(os)).how, ['activateTarget']);
    assert.ok(!os.opened());
  }
});

test('macOS: listener is not this profile (stale port of the same bundle) -> skipped', async () => {
  const os = fakeOs({ listeners: '9999\n', ppid: { 9999: 1, 4242: 1 } });
  assert.deepEqual((await mac(os)).how, ['activateTarget']);
  assert.ok(!os.opened());
  const none = fakeOs({ table: '' });
  assert.ok(!(await mac(none), none.opened()));
  const two = fakeOs({ table: `4242 ${LINE}\n4300 ${LINE}\n` });
  await mac(two);
  assert.ok(!two.opened());
});

test('macOS: listener that is a direct child or parent of the profile process -> allowed', async () => {
  const child = fakeOs({ listeners: '5000\n', ppid: { 5000: 4242 } });
  assert.ok((await mac(child)).how.includes('open-app'));
  const parent = fakeOs({ listeners: '3000\n', ppid: { 4242: 3000, 3000: 1 } });
  assert.ok((await mac(parent)).how.includes('open-app'));
});

test('{account} reaches ads.call; absent -> no options', async () => {
  const seen = [];
  const ads = { async call(cmd, params, o) { seen.push([cmd, params, o]); return { list: open }; } };
  await showProfileWindow(ads, 'abc123', opts(fakeCdp(), { account: 'test' }));
  await showProfileWindow(ads, 'abc123', opts(fakeCdp()));
  assert.deepEqual(seen[0], ['get-opened-browser', undefined, { account: 'test' }]);
  assert.equal(seen[1][2], undefined);
});

test('macOS: OS step failing does not fail the show', async () => {
  const r = await showProfileWindow(fakeAds(open), 'abc123', opts(fakeCdp(), { platform: 'darwin', run: noRun }));
  assert.deepEqual(r.how, ['activateTarget']);
});

test('headless from the command line (3 forms): HIDDEN_MODE, zero window commands, no open', async () => {
  for (const flag of ['--headless', '--headless=new', '--headless=old']) {
    const f = fakeCdp();
    const ran = [];
    await assert.rejects(
      showProfileWindow(fakeAds(open), 'abc123', opts(f, { platform: 'darwin', run: async (...a) => { ran.push(a); return ''; }, commandLine: async () => `${LINE} ${flag} --x=1` })),
      { code: 'WINDOW_HIDDEN_MODE' },
    );
    assert.deepEqual(f.log, []);
    assert.equal(ran.length, 0);
  }
});

test('unreadable command line -> refusal, nothing sent', async () => {
  for (const commandLine of [async () => null, async () => { throw new Error('ps failed'); }]) {
    const f = fakeCdp();
    await assert.rejects(showProfileWindow(fakeAds(open), 'abc123', opts(f, { commandLine })), { code: 'WINDOW_SHOW_FAILED' });
    assert.equal(f.connects, 0);
  }
});

test('devtools / extension targets are never picked', async () => {
  const f = fakeCdp({ targets: [{ type: 'page', targetId: 'D', url: 'devtools://devtools/x' }, { type: 'page', targetId: 'E', url: 'chrome-extension://abc/p.html' }, { type: 'page', targetId: 'N', url: 'chrome://newtab/' }] });
  const sent = [];
  const conn = f.connect;
  f.connect = async (...a) => { const c = await conn(...a); const s = c.send; c.send = async (m, p) => { sent.push([m, p]); return s(m, p); }; return c; };
  await showProfileWindow(fakeAds(open), 'abc123', opts(f));
  assert.equal(sent.find(([m]) => m === 'Target.activateTarget')[1].targetId, 'N');
  const g = fakeCdp({ targets: [{ type: 'page', targetId: 'D', url: 'devtools://devtools/x' }] });
  await assert.rejects(showProfileWindow(fakeAds(open), 'abc123', opts(g)), { code: 'WINDOW_SHOW_FAILED' });
});
