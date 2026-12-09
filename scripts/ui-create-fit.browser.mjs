#!/usr/bin/env node
// UI v28 job 5: in the create dialog every control stays inside its card's row padding (same right inset as the stepper), the focus ring is
// inside the control and inside its row (it covers no separator), no text field clips its placeholder, and "Tạo nhanh" leaves at most 24 px
// between its last card and the footer. Scratch lab (scripts/ui-lab.mjs); fakes only.   node scripts/ui-create-fit.browser.mjs   exit 0 / 1
import assert from 'node:assert/strict';
import { startLab } from './ui-lab.mjs';

const lab = await startLab();
let failed = false;
const CHECK = `(() => { const bad = []; const d = document.querySelector('#dlg'); const R = (e) => e.getBoundingClientRect(); const vis = (e) => e.getClientRects().length > 0;
  for (const card of d.querySelectorAll('.q2-body .mc')) {
    const c = R(card); if (!vis(card)) continue;
    for (const e of card.querySelectorAll('.input, .q2-step, .seg, .cr-combo, textarea')) {
      if (!vis(e) || e.closest('.cr-combo') && !e.matches('.cr-combo')) continue;
      const r = R(e); const row = e.closest('.q2-r'); const rr = row ? R(row) : c; const name = e.id || e.className.slice(0, 18);
      if (r.right > c.right - 16 + 0.6 && !e.matches('#q2-names, #q2-emails, .textarea')) bad.push(name + ': right ' + Math.round(r.right) + ' > inner ' + Math.round(c.right - 16));
      if (r.right > c.right - 8) bad.push(name + ': nearly on the card edge');
      if (row && !e.matches('.textarea') && (r.top < rr.top - 0.5 || r.bottom > rr.bottom + 0.5)) bad.push(name + ': taller than its row (ring would cover a separator)');
      if (e.matches('input.input') && e.scrollWidth > e.clientWidth + 1) bad.push(name + ': clipped (' + e.scrollWidth + ' > ' + e.clientWidth + ')');
    }
  }
  return bad; })()`;
const GAP = `(() => { const d = document.querySelector('#dlg'); const last = [...d.querySelectorAll('.q2-body .mc, .q2-body .q2-blk')].filter((e) => e.getClientRects().length).reduce((m, e) => Math.max(m, e.getBoundingClientRect().bottom), 0); return Math.round(d.querySelector('.q2-foot').getBoundingClientRect().top - last); })()`;
try {
  for (const theme of ['light', 'dark']) {
    await lab.theme(theme);
    for (const [w, h] of [[896, 681], [934, 982], [1024, 700], [1024, 768], [1246, 881], [1440, 900], [2560, 1300]]) {
      await lab.size(w, h);
      await lab.load();
      await lab.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await lab.ev('quickCreateDialog()');
      await lab.until('document.querySelector("#q2-n")', 'dialog', 100);
      await lab.sleep(400);
      for (const mode of ['quick', 'list']) {
        await lab.ev(`document.querySelector('#q2-m-${mode}').click()`);
        await lab.sleep(300);
        for (const focus of ['#q2-name', '#q2-tabs', '#q2-group', '#q2-emails, #q2-names']) {
          if (!(await lab.ev(`!!document.querySelector(${JSON.stringify(focus)})`))) continue;
          await lab.ev(`document.querySelector(${JSON.stringify(focus)}).focus()`);
          await lab.sleep(80);
          assert.deepEqual(await lab.ev(CHECK), [], `${theme} ${w}x${h} ${mode} focus ${focus}`);
        }
        await lab.ev('document.activeElement?.blur()');
        assert.equal(await lab.ev(`document.querySelectorAll('[data-q2-noise], #q2-nz').length`), 0);
      }
      await lab.ev(`document.querySelector('#q2-m-quick').click()`);
      await lab.sleep(300);
      const gap = await lab.ev(GAP);
      assert.ok(gap >= 0 && gap <= 24, `${theme} ${w}x${h}: ${gap} px between the last card and the footer in Tạo nhanh`);
      // owner: «đừng để UI cải scroll ở đây»: the body of "Tạo nhanh" never scrolls: counts 1 and 5, each proxy mode, with and without a refusal under the name
      const noScroll = (what) => lab.ev(`(() => { const b = document.querySelector('#dlg .q2-body'); return b.scrollHeight - b.clientHeight; })()`).then((n) => assert.ok(n <= 0, `${theme} ${w}x${h} ${what}: the body scrolls ${n} px`));
      for (const n of ['1', '5']) {
        await lab.ev(`(() => { const i = document.querySelector('#q2-n'); i.value = '${n}'; i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
        await lab.sleep(200);
        for (const hint of ['', 'abc@']) {
          await lab.ev(`(() => { const i = document.querySelector('#q2-name'); i.value = ${JSON.stringify(hint)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
          for (const m of ['one', 'auto', 'batch', 'each']) {
            if (m !== 'one') {
              if (!(await lab.ev(`!!document.querySelector('[data-px-mode="${m}"]')`))) continue;
              await lab.ev(`document.querySelector('[data-px-mode="${m}"]').click()`);
            } else if (n !== '1') continue;
            await lab.sleep(120);
            await noScroll(`n=${n} ${m} hint=${hint || 'none'}`);
          }
        }
      }
      await lab.ev(`(() => { const i = document.querySelector('#q2-n'); i.value = '1'; i.dispatchEvent(new Event('change', { bubbles: true })); const x = document.querySelector('#q2-name'); x.value = ''; x.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await lab.sleep(150);
      assert.equal(await lab.ev(`(() => { const f = document.querySelector('#dlg .q2-foot').getBoundingClientRect().top; return [...document.querySelectorAll('#dlg .q2-body .mc, #dlg .q2-body .q2-blk')].every((e) => e.getBoundingClientRect().bottom <= f); })()`), true, `${theme} ${w}x${h}: no card under the footer`);
      // the line under "Tên profile": the UI font at 13 px, nothing moves when a refusal appears, the reason is said once (footer) and the field is red
      const geo = () => lab.ev(`[...document.querySelectorAll('#dlg .q2-body .q2-r, #dlg .q2-foot')].map((e) => { const r = e.getBoundingClientRect(); return [r.top, r.height].map(Math.round).join('/'); }).join(' ')`);
      const before = await geo();
      await lab.ev(`(() => { const i = document.querySelector('#q2-name'); i.value = 'abc@'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await lab.sleep(250);
      assert.equal(await geo(), before, `${theme} ${w}x${h}: a refusal under the name moves nothing`);
      assert.equal(await lab.ev(`document.querySelector('#q2-name').getAttribute('aria-invalid')`), 'true');
      assert.equal(await lab.ev(`(document.querySelector('#dlg').innerText.match(/không chứa @/gi) ?? []).length`), 1, 'the reason is said once');
      const pv = await lab.ev(`(() => { const c = getComputedStyle(document.querySelector('#q2-name-pv')); return [c.fontSize, /mono|courier/i.test(c.fontFamily)].join('|'); })()`);
      assert.equal(pv, '13px|false', 'the line under the name: 13 px, not monospace');
      await lab.ev(`(() => { const i = document.querySelector('#q2-name'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      // pasted lines in the Proxy card: the parsed rows lie under the text, never over it; the body still does not scroll; an email gets its own words
      if ([[896, 681], [1024, 700], [1440, 900]].some(([a, b]) => a === w && b === h)) {
        for (const n of [0, 1, 3, 10]) {
          const text = Array.from({ length: n }, (_, i) => `pw${i}.example.org`).join('\\n');
          await lab.ev(`(() => { const t = document.querySelector('#pw-text'); t.value = '${text}'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
          await lab.sleep(300);
          assert.equal(await lab.ev(`(() => { const ta = document.querySelector('#pw-text').getBoundingClientRect(); return [...document.querySelectorAll('#pp-list tr')].some((e) => e.getBoundingClientRect().height && e.getBoundingClientRect().top < ta.bottom - 1); })()`), false, `${theme} ${w}x${h} ${n} lines: parsed rows overlap the text`);
          assert.ok(await lab.ev(`document.querySelector('#pw-text').getBoundingClientRect().height`) >= 60, 'two full lines');
          await noScroll(`${n} pasted lines`);
        }
        await lab.ev(`(() => { const t = document.querySelector('#pw-text'); t.value = 'hana@example.org'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await lab.sleep(300);
        assert.match(await lab.ev(`document.querySelector('#pp-list').innerText`), /Đây là email, không phải proxy/);
        await lab.ev(`(() => { const t = document.querySelector('#pw-text'); t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      }
      // the focused name input: its ring is inside the control (inset), so it covers neither the card edge nor a separator
      await lab.ev(`document.querySelector('#q2-name').focus()`);
      await lab.sleep(80);
      assert.match(await lab.ev(`getComputedStyle(document.querySelector('#q2-name')).boxShadow`), /inset/, 'the focus ring is inside the control');
    }
  }
  assert.deepEqual(lab.errors, [], 'no page errors');
  console.log('PASS: controls inside the row padding, focus ring inside the row, no clipped field, Tạo nhanh gap <= 24 px (934x982, 1024x768, 1440x900, 2560x1300, light and dark)');
} catch (err) {
  console.error(`FAIL: ${err.message}`);
  failed = true;
} finally {
  await lab.close?.();
}
process.exit(failed ? 1 : 0);
