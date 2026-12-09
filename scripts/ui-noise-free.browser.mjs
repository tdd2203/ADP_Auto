#!/usr/bin/env node
// UI v28 job 1 (L): the three noise items are free to switch. In Cài đặt › Cấu hình profile each item's rating follows the
// combination on screen (saved + unsaved), nothing moves when a rating changes; the create dialog has no noise control (owner:
// the noise is set in Cài đặt only). Scratch lab (scripts/ui-lab.mjs): invented data,
// headless Chrome, never 8790, never AdsPower.   node scripts/ui-noise-free.browser.mjs        exit 0 pass, 1 fail
import assert from 'node:assert/strict';
import { startLab } from './ui-lab.mjs';

const lab = await startLab();
let failed = false;
const KEYS = ['canvas', 'webgl_image', 'client_rects'];
const RECTS = `(() => { const out = {}; const r = (e) => { const b = e.getBoundingClientRect(); return [b.top, b.left, b.width, b.height].map((n) => Math.round(n * 10) / 10).join('/'); };
  for (const e of document.querySelectorAll('#cfg .cfg-item')) { out['item:' + e.dataset.item] = r(e); const c = e.querySelector('.cfg-ctl'); if (c) out['ctl:' + e.dataset.item] = r(c); const l = e.querySelector('.cfg-label'); if (l) out['label:' + e.dataset.item] = r(l); }
  [...document.querySelectorAll('#cfg .cfg-card')].forEach((e, i) => { out['card:' + i] = r(e); });
  return out; })()`;
// what an item shows: the mark class, the words of a risk label, the options with their tags, and the mark's title
const SHOWN = `(() => Object.fromEntries(${JSON.stringify(KEYS)}.map((k) => { const it = document.querySelector('#cfg .cfg-item[data-item="' + k + '"]');
  const m = it.querySelector('.cfg-label .mk, .cfg-label .rate');
  return [k, { mark: m ? m.className.replace(/\\s+/g, ' ') : null, word: it.querySelector('.cfg-label .rate')?.textContent.replace(/\\..*$/, '').trim() ?? null, title: m?.getAttribute('title') ?? null, value: it.querySelector('select')?.value, options: [...it.querySelectorAll('option')].map((o) => o.textContent.trim()) }]; })))()`;
const pick = (key, value) => lab.ev(`(() => { const s = document.querySelector('#cfg select[data-cfg-key="${key}"]'); s.value = '${value}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const openConfig = async () => {
  await lab.ev(`openSettings('config', false)`);
  await lab.until('document.querySelectorAll("#cfg .cfg-item").length > 10 && document.querySelector("#cfg select[data-cfg-key=canvas]")', 'config items', 200);
  await lab.sleep(300);
};
const pressed = () => lab.ev(`[...document.querySelectorAll('[data-q2-noise]')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.q2Noise)`);
const note = () => lab.ev(`document.querySelector('#q2-nz-note')?.textContent.trim()`);
try {
  for (const theme of ['light', 'dark']) {
    await lab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await lab.size(1440, 900);
    await lab.load();
    await openConfig();

    // a. the default (host default combination) is never shown with a risk label, and nothing asks for confirmation
    const base = await lab.ev(SHOWN);
    for (const k of KEYS) {
      assert.equal(base[k].word, null, `${theme}: the default of "${k}" has no risk label (${base[k].word})`);
      assert.match(base[k].mark, /\bgood\b/, `${theme}: the default of "${k}" is rated reasonable (${base[k].mark})`);
    }
    assert.equal(await lab.ev('document.querySelectorAll("#cfg-save:not([disabled])").length'), 0, 'nothing to save yet');
    const rects0 = await lab.ev(RECTS);

    // b. switching ONE item re-rates the other two in the same turn (read right after the change, before any answer) and moves nothing
    await pick('webgl_image', '1'); // WebGL image on alone: no level measured it
    const odd = await lab.ev(SHOWN);
    for (const k of KEYS) {
      assert.match(odd[k].mark, /\bneutral\b/, `${theme}: with WebGL image on alone, "${k}" is "chưa kiểm" (${odd[k].mark})`);
      assert.match(odd[k].title ?? '', /Tổ hợp nhiễu này chưa/, `${theme}: "${k}" shows the backend's unmeasured text (${odd[k].title})`);
    }
    assert.deepEqual(await lab.ev(RECTS), rects0, `${theme}: changing one item moved nothing`);
    await pick('canvas', '1'); // canvas + WebGL image on, rects off: still no level
    await lab.sleep(120);
    const odd2 = await lab.ev(SHOWN);
    assert.match(odd2.client_rects.mark, /\bneutral\b/);
    assert.deepEqual(await lab.ev(RECTS), rects0, `${theme}: and again nothing moved`);
    await pick('webgl_image', '0'); // canvas on alone = the middle level: measured; canvas "Bật" is a risk, the other two are fine
    await lab.sleep(120);
    const mid = await lab.ev(SHOWN);
    assert.equal(mid.canvas.word, 'Rủi ro', `${theme}: canvas on in the middle level is labelled as a risk (${mid.canvas.word})`);
    assert.match(mid.webgl_image.mark, /\bgood\b/);
    assert.match(mid.client_rects.mark, /\bgood\b/);
    assert.deepEqual(await lab.ev(RECTS), rects0, `${theme}: the middle level moved nothing (a risk word is in the reserved label cell)`);
    await pick('canvas', '0'); // back to the default: the same as the start
    await lab.sleep(120);
    assert.deepEqual(await lab.ev(SHOWN), base, `${theme}: back to the default = the first rating`);
    assert.deepEqual(await lab.ev(RECTS), rects0);
  }

  // c. the create dialog has no noise control, in either mode (the noise is set here only); the server uses the saved setting
  await lab.size(1440, 900);
  await lab.load();
  await lab.ev('quickCreateDialog()');
  await lab.until('document.querySelector("#q2-n")', 'create dialog', 100);
  for (const mode of ['quick', 'list']) {
    await lab.ev(`document.querySelector('#q2-m-${mode}').click()`);
    await lab.sleep(300);
    assert.equal(await lab.ev(`document.querySelectorAll('#q2-nz, [data-q2-noise], #q2-nz-note').length`), 0, `${mode}: no noise control in the dialog`);
    assert.equal(await lab.ev(`/Mức nhiễu|Theo Cấu hình profile|Chọn ở hộp/.test(document.querySelector('#dlg').innerText)`), false, `${mode}: no noise words in the dialog`);
  }
  await lab.ev(`document.querySelector('#q2-cancel').click()`);
  assert.deepEqual(lab.errors, [], 'no page errors');
  console.log('PASS: ratings follow the combination on screen at once (nothing moves, light and dark); the create dialog has no noise control; the default shows no risk');
} catch (err) {
  console.error(`FAIL: ${err.message}`);
  failed = true;
} finally {
  await lab.close?.();
}
process.exit(failed ? 1 : 0);
