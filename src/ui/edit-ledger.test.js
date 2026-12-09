// The ledger of edits made in place (public/sheet.js, used for profile name / group / note and proxy name / note / tags).
// It is run as the page runs it (vm), over a fake store and a fake slow server. Each test is written so that the mutation it
// guards turns it red: restoring despite a newer edit, writing in parallel, not re-applying over a refresh, a toast for every
// failed write, a spinner for an unknown outcome.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = { TextDecoder, TextEncoder, console };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('./public/sheet.js', import.meta.url), 'utf8'), ctx);
const { EditLedger } = ctx;

const tick = () => new Promise((r) => setImmediate(r));
/** A request the test settles by hand. */
function gate() {
  let ok; let no;
  const p = new Promise((a, b) => { ok = a; no = b; });
  return { p, ok, no };
}
const httpErr = (status = 400) => Object.assign(new Error('refused'), { status });

function rig() {
  const store = { name: 'old' }; // what the page holds (replaced wholesale by a read)
  const toasts = [];
  const ledger = EditLedger.create({ toast: (m) => toasts.push(m) });
  const calls = [];
  const edit = (value, answer) => {
    const g = gate();
    const entry = { value, g, started: false };
    calls.push(entry);
    const done = ledger.commit({
      entity: 'proxy', field: 'name', id: 'x1', value, prev: store.name, failed: 'Chưa lưu tên',
      show: (v) => { store.name = v; },
      request: (base) => { entry.started = true; entry.base = base; return g.p; },
      finish: (r) => { store.name = r.name; },
      baseOf: (r) => r.name,
    });
    return { done, g, entry };
  };
  return { store, toasts, ledger, calls, edit };
}

test('the typed value shows at once, before any answer', () => {
  const { store, edit } = rig();
  edit('A');
  assert.equal(store.name, 'A');
});

test('a failed LAST write puts the cell back to the last confirmed value and speaks once', async () => {
  const { store, toasts, edit } = rig();
  const a = edit('A');
  a.g.no(httpErr());
  await a.done;
  assert.equal(store.name, 'old');
  assert.deepEqual(toasts, ['Chưa lưu tên']);
});

test('restore-despite-newer-edit: an older write failing does not undo, and does not speak, when a newer one is typed', async () => {
  const { store, toasts, edit } = rig();
  const a = edit('A');
  const b = edit('B');
  a.g.no(httpErr());
  await tick();
  assert.equal(store.name, 'B', 'the newer typing stays');
  assert.deepEqual(toasts, [], 'no toast for the superseded write');
  b.g.ok({ name: 'B' });
  await b.done;
  assert.equal(store.name, 'B');
  assert.deepEqual(toasts, []);
});

test('A ok then B fails: the cell goes back to A (the last confirmed), not to the start', async () => {
  const { store, toasts, edit } = rig();
  const a = edit('A');
  a.g.ok({ name: 'A' });
  await a.done;
  const b = edit('B');
  b.g.no(httpErr());
  await b.done;
  assert.equal(store.name, 'A');
  assert.deepEqual(toasts, ['Chưa lưu tên']);
});

test('parallelised queue: the second request does not start before the first one answered, and it carries the confirmed base', async () => {
  const { calls, edit } = rig();
  const a = edit('A');
  const b = edit('B');
  await tick();
  assert.equal(calls[0].started, true);
  assert.equal(calls[1].started, false, 'B waits for A');
  a.g.ok({ name: 'A' });
  await tick();
  await tick();
  assert.equal(calls[1].started, true);
  assert.equal(calls[1].entry?.base ?? calls[1].base, 'A', 'B is written over what A confirmed');
  b.g.ok({ name: 'B' });
  await b.done;
});

test('the answer of an older write does not wipe a newer typed value', async () => {
  const { store, edit } = rig();
  const a = edit('A');
  const b = edit('B');
  a.g.ok({ name: 'A' });
  await tick();
  await tick();
  assert.equal(store.name, 'B');
  b.g.ok({ name: 'B' });
  await b.done;
});

test('removed re-apply: a read that replaces the store brings the still-unwritten value back, a finished one does not', async () => {
  const { store, ledger, edit } = rig();
  const a = edit('A');
  store.name = 'old'; // a refresh replaced the list with what the server still has
  ledger.reapply('proxy');
  assert.equal(store.name, 'A');
  a.g.ok({ name: 'A' });
  await a.done;
  store.name = 'server'; // a later read, nothing is being written
  ledger.reapply('proxy');
  assert.equal(store.name, 'server');
});

test('re-apply is for its own kind only', async () => {
  const { store, ledger, edit } = rig();
  edit('A');
  store.name = 'old';
  ledger.reapply('profile');
  assert.equal(store.name, 'old');
});

test('an unknown outcome: one static mark (no spinner state), the typed value stays, the next read of that kind clears it', async () => {
  const { store, toasts, ledger, edit } = rig();
  const a = edit('A');
  a.g.no(new Error('socket hang up')); // no status: nobody knows
  await a.done;
  assert.equal(ledger.isUnsure('proxy', 'name', 'x1'), true);
  assert.equal(store.name, 'A', 'the value is not rolled back when nobody knows');
  assert.equal(toasts.length, 1);
  assert.equal(ledger.isUnsure('profile', 'name', 'x1'), false, 'the mark is of its own kind');
  ledger.read('profile');
  assert.equal(ledger.isUnsure('proxy', 'name', 'x1'), true);
  ledger.read('proxy');
  assert.equal(ledger.isUnsure('proxy', 'name', 'x1'), false);
});

test('a 504 is unknown too; a newer edit clears the mark of the older one', async () => {
  const { ledger, edit } = rig();
  const a = edit('A');
  a.g.no(httpErr(504));
  await a.done;
  assert.equal(ledger.isUnsure('proxy', 'name', 'x1'), true);
  const b = edit('B');
  assert.equal(ledger.isUnsure('proxy', 'name', 'x1'), false);
  b.g.ok({ name: 'B' });
  await b.done;
});

test('the page draws the mark as a still dot: no spinner on the edit path', () => {
  const app = fs.readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');
  const views = fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8');
  const mark = app.match(/const unsureMark = `([^`]*)`/)[1];
  assert.doesNotMatch(mark, /spin/);
  assert.match(mark, /class="unsure"/);
  assert.doesNotMatch(app.slice(app.indexOf('function nameSlot'), app.indexOf('const cellInput')), /unsureMark\}<\/div>/, 'the value is not replaced by the mark');
  assert.ok(!/p\.unsure\b/.test(app), 'the mark lives in the ledger, not on a profile a snapshot replaces');
  assert.match(views, /pxMark\(x\.proxyId, 'note'\)/);
});

test('wiring: every read of the profiles and of the proxy book re-applies the pending edits', () => {
  const app = fs.readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');
  const views = fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8');
  assert.match(app, /function reapplyEdits\(\) \{[^}]*EDITS\.read\('profile'\);\s*EDITS\.reapply\('profile'\);/);
  assert.equal((app.match(/S\.snap = [^;]+;\s*reapplyEdits\(\);/g) ?? []).length, 2, 'hello and snapshot');
  assert.match(views, /function adoptBook\(\) \{\s*EDITS\.read\('proxy'\);\s*EDITS\.reapply\('proxy'\);/);
  const n = (views.match(/adoptBook\(\);/g) ?? []).length;
  assert.ok(n >= 5, `every place that replaces PXB.proxies adopts the book (found ${n - 0})`);
  for (const fn of ['writeNote', 'renameProxy', 'writeTags']) {
    const body = views.slice(views.indexOf(`function ${fn}(`));
    assert.match(body.slice(0, 900), /EDITS\.commit\(\{\s*entity: 'proxy'/, `${fn} goes through the ledger`);
  }
});
