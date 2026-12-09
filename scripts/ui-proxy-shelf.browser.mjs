#!/usr/bin/env node
// Cài đặt › Proxy, the dashboard's own list (owner 2026-12-06): the one question "Đồng bộ … từ AdsPower?", and "Xóa"
// that takes proxies off this list only (AdsPower's stand-in is never asked to delete). On the scratch lab
// (scripts/ui-lab.mjs): invented proxies, headless Chrome, never 8790, never AdsPower, never data/.
//   node scripts/ui-proxy-shelf.browser.mjs [<shots dir>]       exit 0 pass, 1 fail
import assert from 'node:assert/strict';
import path from 'node:path';
import { startLab } from './ui-lab.mjs';

const OUT = process.argv[2] ?? null;
const lab = await startLab();
const text = (sel) => lab.ev(`[...(document.querySelector(${JSON.stringify(sel)})?.children ?? [])].map((c) => c.textContent.trim()).join(" ").replace(/\\s+/g, " ").trim()`);
const rows = () => lab.ev('document.querySelectorAll(".q2-prow:not(.sk)").length');
let failed = false;
try {
  await lab.size(1440);
  await lab.load();
  await lab.ev(`openSettings('proxy', false)`);
  await lab.until('document.querySelectorAll(".q2-prow:not(.sk)").length >= 10', 'proxy list', 150);
  const total = await rows();
  // 1. the question is there, once, with the count of the list
  assert.match(await text('.q2-shelf-ask'), new RegExp(`^Đồng bộ ${total} proxy từ AdsPower vào danh sách\\? Chỉ hỏi một lần Không Đồng bộ$`));
  if (OUT) await lab.shot(path.join(OUT, 'shelf-ask.png'));
  // 2. tick two rows (one of them in use) and delete: asked once, then gone from the list
  for (const i of [0, 1]) { // a tick redraws the list: each one looked up again
    await lab.ev(`document.querySelectorAll('[data-q2-tick]')[${i}].click()`);
    await lab.sleep(150);
  }
  await lab.ev(`document.querySelector('#q2-del').click()`);
  await lab.sleep(200);
  assert.match(await text('.q2-tickbar'), /^Xóa 2 proxy khỏi danh sách\? AdsPower giữ nguyên Hủy Xóa$/);
  if (OUT) await lab.shot(path.join(OUT, 'shelf-delete-ask.png'));
  await lab.ev(`document.querySelector('#q2-del-yes').click()`);
  await lab.until(`document.querySelectorAll(".q2-prow:not(.sk)").length === ${total - 2}`, 'two rows gone', 50);
  // 3. read again from the server: still gone (kept server side, not only in the page)
  await lab.ev('(PXB.at = 0, loadProxyBook().then(() => renderSettings()), true)');
  await lab.sleep(600);
  assert.equal(await rows(), total - 2);
  // 4. answer the question: it goes and does not come back
  await lab.ev(`document.querySelector('[data-q2-sync="yes"]').click()`);
  await lab.until('!document.querySelector(".q2-shelf-ask")', 'question gone', 50);
  await lab.ev('(PXB.at = 0, loadProxyBook().then(() => renderSettings()), true)');
  await lab.sleep(600);
  assert.equal(await lab.ev('!!document.querySelector(".q2-shelf-ask")'), false);
  assert.equal(await rows(), total - 2);
  if (OUT) await lab.shot(path.join(OUT, 'shelf-after.png'));
  assert.deepEqual(lab.errors, []);
  console.log(`PASS: hỏi một lần, xóa 2/${total} khỏi danh sách, còn ${total - 2}`);
} catch (err) {
  failed = true;
  console.error(`FAIL: ${err.message}`);
} finally {
  await lab.close();
}
process.exit(failed ? 1 : 0);
