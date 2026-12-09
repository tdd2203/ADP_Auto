#!/usr/bin/env node
// UI v28 job 3 (H): deleting a profile frees its proxy by default. What the page does about it, on the scratch lab
// (scripts/ui-lab.mjs): the Delete box has the tick "Cho email này dùng tiếp proxy" (off) only for a profile whose email holds a proxy and
// sends it as keepProxy; a proxy the server lets go is counted free in the create dialog ("Tự gán · còn N trống"); a host typed
// without a port that is a saved proxy's host is offered as host:port instead of only "Thiếu cổng". The server side is in
// src/ui/proxy-freed.test.js. Nothing is sent anywhere: `act` is stubbed for the Delete box.
//   node scripts/ui-proxy-freed.browser.mjs        exit 0 pass, 1 fail
import assert from 'node:assert/strict';
import { startLab } from './ui-lab.mjs';

const lab = await startLab();
let failed = false;
const count = async () => lab.ev(`(document.querySelector('#q2-px')?.innerText.match(/còn (\\d+) trống/) ?? [])[1] ?? null`);
try {
  for (const theme of ['light', 'dark']) {
    await lab.theme(theme);
    await lab.size(1440, 900);
    await lab.load();

    // A. the Delete box: the tick exists only where an email holds a proxy; off; toggling it moves nothing; the request carries it
    await lab.ev(`window.__acts = []; act = async (kind, body) => { window.__acts.push([kind, body]); return {}; }; followTrash = () => {}; true`);
    const withProxy = await lab.ev(`S.vault.accounts.find((a) => a.profile && a.proxy && !a.proxy.missing).profile.id`);
    await lab.ev(`deleteDialog([${JSON.stringify(withProxy)}])`);
    await lab.until('document.querySelector("#f-del-save")', 'delete box');
    assert.equal(await lab.ev(`!!document.querySelector('#f-del-keep')`), true, `${theme}: the tick is there for a profile whose email holds a proxy`);
    assert.equal(await lab.ev(`document.querySelector('#f-del-keep').checked`), false, `${theme}: off by default`);
    const label = await lab.ev(`document.querySelector('#f-del-keep').closest('label').textContent.trim()`);
    assert.equal(label, 'Cho email này dùng tiếp proxy');
    assert.ok(label.split(/\s+/).length <= 6);
    const rect = () => lab.ev(`(() => { const r = document.querySelector('#dlg').getBoundingClientRect(); const k = document.querySelector('#f-del-keep').getBoundingClientRect(); return [r.top, r.height, k.top, k.height].map(Math.round).join('/'); })()`);
    const before = await rect();
    await lab.click('#f-del-keep');
    assert.equal(await lab.ev(`document.querySelector('#f-del-keep').checked`), true);
    assert.equal(await rect(), before, `${theme}: ticking it moves nothing`);
    await lab.click('#f-del-keep');
    assert.equal(await lab.ev(`document.querySelector('#f-del-keep').checked`), false);
    const control = await lab.ev(`(() => { const r = document.querySelector('#f-del-keep').getBoundingClientRect(); return Math.min(r.width, r.height); })()`);
    assert.ok(control >= 16, `the tick is a real target (${control})`);
    // default: the request says keepProxy false; ticked: true
    await lab.ev(`document.querySelector('#dlg .btn-danger, #dlg .btn-primary:last-of-type, #dlg [data-confirm], #dlg .dlg-ok')?.click()`);
    await lab.sleep(150);
    let sent = await lab.ev('window.__acts');
    if (!sent.length) {
      await lab.ev(`[...document.querySelectorAll('#dlg button')].find((b) => /^Xóa \\d+ profile$/.test(b.textContent.trim()))?.click()`);
      await lab.sleep(150);
      sent = await lab.ev('window.__acts');
    }
    assert.equal(sent.length, 1, `${theme}: one request`);
    assert.equal(sent[0][0], 'delete-profiles');
    assert.equal(sent[0][1].keepProxy, false, `${theme}: default = let the proxy go`);
    assert.equal(sent[0][1].save, true, `${theme}: "Lưu dữ liệu trước khi xóa" on by default (owner 2026-12-07)`);
    await lab.ev(`window.__acts = []; deleteDialog([${JSON.stringify(withProxy)}])`);
    await lab.until('document.querySelector("#f-del-keep")', 'delete box again');
    await lab.click('#f-del-keep');
    await lab.ev(`[...document.querySelectorAll('#dlg button')].find((b) => /^Xóa \\d+ profile$/.test(b.textContent.trim()))?.click()`);
    await lab.sleep(150);
    assert.equal((await lab.ev('window.__acts'))[0][1].keepProxy, true, `${theme}: ticked = keep`);
    // no email with a proxy: no tick
    const noProxy = await lab.ev(`(S.snap.profiles.find((p) => !S.vault.accounts.some((a) => a.profile?.id === p.id && a.proxy))?.id) ?? null`);
    if (noProxy) {
      await lab.ev(`deleteDialog([${JSON.stringify(noProxy)}])`);
      await lab.until('document.querySelector("#f-del-save")', 'delete box, no proxy');
      assert.equal(await lab.ev(`!!document.querySelector('#f-del-keep')`), false, `${theme}: no tick when no email holds a proxy`);
      await lab.ev(`document.querySelector('#dlg [data-close]')?.click()`);
    }
    // an older server (no flag): no tick, nothing extra sent
    await lab.ev(`S.config.keepProxy = false; window.__acts = []; deleteDialog([${JSON.stringify(withProxy)}])`);
    await lab.until('document.querySelector("#f-del-save")', 'delete box, old server');
    assert.equal(await lab.ev(`!!document.querySelector('#f-del-keep')`), false, `${theme}: an older server gets no tick`);
    await lab.ev(`document.querySelector('#dlg [data-close]')?.click()`);
  }

  // B. a proxy the server lets go is free in the create dialog
  await lab.size(1440, 900);
  await lab.load();
  await lab.ev('quickCreateDialog()');
  await lab.until('document.querySelector("#q2-px") && /còn \\d+ trống/.test(document.querySelector("#q2-px").innerText)', 'free count');
  const n0 = Number(await count());
  const held = lab.book.find((p) => p.usedBy > 0);
  held.usedBy = 0; // what the server's release does to the use of that proxy (the node test proves the server side)
  await lab.ev(`(PXB.at = 0, rereadBook ? rereadBook() : loadProxyBook(), loadVault(true), true)`);
  await lab.until(`Number((document.querySelector('#q2-px')?.innerText.match(/còn (\\d+) trống/) ?? [])[1]) === ${n0 + 1}`, 'the freed proxy is counted');
  assert.equal(Number(await count()), n0 + 1, 'one more free proxy in the create dialog');
  await lab.ev(`document.querySelector('#q2-cancel')?.click()`);

  // C. host without a port that is a saved proxy's host: offered
  await lab.load();
  await lab.ev('quickCreateDialog()');
  await lab.until('document.querySelector("#pw-text")', 'paste box');
  const host = lab.book[0].host;
  const type = (text) => lab.ev(`(() => { const t = document.querySelector('#pw-text'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await type(host);
  await lab.until(`document.querySelector('#pp-list [data-pp-use]')`, 'the offer');
  const row = await lab.ev(`document.querySelector('#pp-list tbody tr').innerText.replace(/\\s+/g, ' ').trim()`);
  assert.match(row, /^Dòng 1: Thiếu cổng · dùng /, row);
  const offered = await lab.ev(`[...document.querySelectorAll('#pp-list [data-pp-use]')].map((b) => b.textContent)`);
  const same = lab.book.filter((p) => p.host === host).map((p) => `${p.host}:${p.port}`);
  assert.deepEqual(offered, same.slice(0, 3), 'the saved proxies of that host, as host:port');
  assert.equal(await lab.ev(`/pass|mật khẩu/i.test(document.querySelector('#pp-list tbody tr').innerText) || document.querySelector('#pp-list tbody tr').innerText.includes(${JSON.stringify(lab.book[0].password)})`), false, 'no login on the page');
  await lab.ev(`document.querySelector('#pp-list [data-pp-use]').click()`);
  await lab.until(`document.querySelector('#pw-text').value === ${JSON.stringify(offered[0])}`, 'the line takes the host:port');
  await lab.until(`!/Thiếu cổng/.test(document.querySelector('#pp-list')?.innerText ?? '')`, 'the error is gone');
  // a host nobody saved: only the error
  await type('chua-luu.example.org');
  await lab.until(`/Thiếu cổng/.test(document.querySelector('#pp-list')?.innerText ?? '')`, 'error for an unknown host');
  assert.equal(await lab.ev(`document.querySelectorAll('#pp-list [data-pp-use]').length`), 0, 'no offer for a host that is not saved');
  assert.deepEqual(lab.errors, [], 'no page errors');
  console.log('PASS: Delete box tick (off, no shift, sent as keepProxy, only where an email holds a proxy); freed proxy counted in the create dialog; a host with no port offers the saved proxy');
} catch (err) {
  console.error(`FAIL: ${err.message}`);
  failed = true;
} finally {
  await lab.close?.();
}
process.exit(failed ? 1 : 0);
