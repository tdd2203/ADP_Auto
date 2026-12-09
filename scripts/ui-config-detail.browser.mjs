#!/usr/bin/env node
// Cài đặt › Cấu hình profile: opening and closing any "Chi tiết" moves no other row and no card, and "Chi tiết" has one position
// per column (UI v27 job J). Scratch lab (scripts/ui-lab.mjs): invented data, headless Chrome, never 8790, never AdsPower.
// UI v29: the popover is also checked for being COMPLETELY visible (inside the window and not cut by its card: elementsFromPoint on a grid of
// its own points), Escape closes only it, Enter and Space open it from the keyboard and focus comes back, and no name runs under "Chi tiết".
//   node scripts/ui-config-detail.browser.mjs        exit 0 pass, 1 fail
import assert from 'node:assert/strict';
import { startLab } from './ui-lab.mjs';

const lab = await startLab();
let failed = false;
const RECTS = `(() => { const out = {}; const r = (e) => { const b = e.getBoundingClientRect(); return [b.top, b.left, b.width, b.height].map((n) => Math.round(n * 10) / 10).join('/'); };
  for (const e of document.querySelectorAll('#cfg .cfg-item')) out['item:' + e.dataset.item] = r(e);
  [...document.querySelectorAll('#cfg .cfg-card')].forEach((e, i) => { out['card:' + i] = r(e); });
  return out; })()`;
// the popover must be seen whole: inside the window, and every sampled point of it is the topmost thing there (no card paints over it)
const SEEN = (key) => `(() => { const d = document.querySelector('.cfg-item[data-item="${key}"] .cfg-det'); if (!d) return { none: true };
  const b = d.getBoundingClientRect(); const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  const bad = []; const xs = [0.02, 0.25, 0.5, 0.75, 0.98], ys = [0.04, 0.25, 0.5, 0.75, 0.96];
  for (const fx of xs) for (const fy of ys) { const x = b.left + b.width * fx, y = b.top + b.height * fy; const top = document.elementsFromPoint(x, y)[0]; if (!top || !d.contains(top)) bad.push([Math.round(x), Math.round(y)]); }
  return { rect: [b.left, b.top, b.right, b.bottom].map(Math.round), inside: b.left >= 0 && b.top >= 0 && b.right <= vw && b.bottom <= vh, bad, full: d.scrollHeight <= d.clientHeight + 1, vw, vh }; })()`;
const OVERLAP = `(() => [...document.querySelectorAll('#cfg .cfg-label')].filter((l) => l.querySelector('.cfg-more-btn')).map((l) => { const n = l.querySelector('.cfg-name').getBoundingClientRect(), b = l.querySelector('.cfg-more-btn').getBoundingClientRect(), m = l.querySelector('.mk, .rate')?.getBoundingClientRect();
  return { key: l.closest('.cfg-item').dataset.item, over: n.right > b.left + 0.5 && n.bottom > b.top + 1 && n.top < b.bottom - 1, overMark: !!m && n.right > m.left + 0.5 && m.right > n.left && n.bottom > m.top + 1 && n.top < m.bottom - 1, w: Math.round(n.width), cut: l.querySelector('.cfg-name').scrollWidth > l.querySelector('.cfg-name').clientWidth + 1 }; }))()`;
const key = (type, k, code, vk, text) => ({ type, key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
try {
  // 1. whole popover, every window size, every item (light; dark at the common heights)
  for (const theme of ['light', 'dark']) {
    await lab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    for (const [w, h] of [1280, 1440, 2000, 2560].flatMap((x) => [900, 1080, 1300].map((y) => [x, y]))) {
      if (theme === 'dark' && h !== 900) continue;
      await lab.size(w, h);
      await lab.load();
      await lab.ev(`openSettings('config', false)`);
      await lab.until('document.querySelectorAll("#cfg .cfg-item").length > 10', 'config items', 200);
      await lab.sleep(250);
      for (const o of await lab.ev(OVERLAP)) { assert.equal(o.over || o.overMark, false, `${theme} ${w}x${h}: name of "${o.key}" runs under its mark or "Chi tiết"`); assert.ok(o.w >= 40, `${theme} ${w}x${h}: name of "${o.key}" is not a stub (${o.w} px)`); }
      const keys = await lab.ev(`[...document.querySelectorAll('#cfg .cfg-more-btn')].map((b) => b.dataset.item)`);
      assert.ok(keys.length >= 5, `${w}x${h}: items with a detail (${keys.length})`);
      for (const k of keys) {
        await lab.ev(`document.querySelector('.cfg-more-btn[data-item="${k}"]').click()`);
        await lab.sleep(40);
        const s = await lab.ev(SEEN(k));
        assert.equal(s.none, undefined, `${theme} ${w}x${h}: "${k}" shows a popover`);
        assert.equal(s.inside, true, `${theme} ${w}x${h}: "${k}" popover inside the window ${JSON.stringify(s.rect)} of ${s.vw}x${s.vh}`);
        assert.deepEqual(s.bad, [], `${theme} ${w}x${h}: "${k}" popover is not cut or covered`);
        assert.equal(s.full, true, `${theme} ${w}x${h}: "${k}" popover shows all its lines (no inner scroll at this size)`);
        assert.equal(await lab.ev(`document.querySelectorAll('.cfg-det').length`), 1, 'one popover at a time');
      }
      await lab.ev(`document.querySelector('.cfg-more-btn[data-item="${keys[0]}"]').click()`); // close the last one
    }
  }
  // 2. keyboard and outside click, at 1440x900
  await lab.theme('light');
  await lab.size(1440, 900);
  await lab.load();
  await lab.ev(`openSettings('config', false)`);
  await lab.until('document.querySelectorAll("#cfg .cfg-item").length > 10', 'config items', 200);
  await lab.sleep(250);
  const dialogOpen = `(document.querySelector('dialog[open]') !== null || document.querySelector('[data-screen="settings"]:not([hidden])') !== null) && !!document.querySelector('#cfg')`;
  for (const k of ['webrtc', 'language_lists', 'screens']) {
    const sel = `.cfg-more-btn[data-item="${k}"]`;
    for (const [name, down, up] of [['Enter', [key('rawKeyDown', 'Enter', 'Enter', 13, '\r'), key('char', 'Enter', 'Enter', 13, '\r')], [key('keyUp', 'Enter', 'Enter', 13)]], ['Space', [key('keyDown', ' ', 'Space', 32, ' ')], [key('keyUp', ' ', 'Space', 32)]]]) {
      await lab.ev(`document.querySelector('${sel}').focus()`);
      for (const e of down) await lab.send('Input.dispatchKeyEvent', e);
      for (const e of up) await lab.send('Input.dispatchKeyEvent', e);
      await lab.sleep(80);
      assert.equal(await lab.ev(`document.querySelectorAll('.cfg-det').length`), 1, `${k}: ${name} on "Chi tiết" opens it`);
      assert.equal(await lab.ev(`document.querySelector('${sel}').getAttribute('aria-expanded')`), 'true', `${k}: ${name} sets aria-expanded`);
      // Escape: only the popover goes; the Settings screen stays; focus is back on the button
      await lab.send('Input.dispatchKeyEvent', key('keyDown', 'Escape', 'Escape', 27));
      await lab.send('Input.dispatchKeyEvent', key('keyUp', 'Escape', 'Escape', 27));
      await lab.sleep(80);
      assert.equal(await lab.ev(`document.querySelectorAll('.cfg-det').length`), 0, `${k}: Escape closes the popover`);
      assert.equal(await lab.ev(dialogOpen), true, `${k}: Escape after ${name} leaves the Settings screen open`);
      assert.equal(await lab.ev(`document.activeElement === document.querySelector('${sel}')`), true, `${k}: focus returns to "Chi tiết"`);
      assert.equal(await lab.ev(`document.querySelector('${sel}').getAttribute('aria-expanded')`), 'false', `${k}: aria-expanded back to false`);
    }
    // outside click closes it, and the click still reaches its target
    await lab.ev(`document.querySelector('${sel}').click()`);
    await lab.sleep(60);
    assert.equal(await lab.ev(`document.querySelectorAll('.cfg-det').length`), 1);
    await lab.click('#cfg .cfg-sum');
    assert.equal(await lab.ev(`document.querySelectorAll('.cfg-det').length`), 0, `${k}: a click outside closes the popover`);
    assert.equal(await lab.ev(dialogOpen), true, `${k}: an outside click leaves the Settings screen open`);
    // a click inside the popover keeps it
    await lab.ev(`document.querySelector('${sel}').click()`);
    await lab.sleep(60);
    await lab.click('#cfg .cfg-det');
    assert.equal(await lab.ev(`document.querySelectorAll('.cfg-det').length`), 1, `${k}: a click inside keeps it`);
    await lab.ev(`document.querySelector('${sel}').click()`);
  }
  // 3. nothing moves (as before)
  for (const theme of ['light', 'dark']) {
    await lab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    for (const w of [1280, 1440, 2000, 2560]) {
      await lab.size(w, 900);
      await lab.load();
      await lab.ev(`openSettings('config', false)`);
      await lab.until('document.querySelectorAll("#cfg .cfg-item").length > 10', 'config items', 200);
      await lab.sleep(300);
      const keys = await lab.ev(`[...document.querySelectorAll('#cfg .cfg-more-btn')].map((b) => b.dataset.item)`);
      assert.ok(keys.length >= 3, `${w}: some items have a detail (${keys.length})`);
      const base = await lab.ev(RECTS);
      for (const key of keys) {
        await lab.ev(`document.querySelector('.cfg-more-btn[data-item="${key}"]').click()`);
        await lab.sleep(60);
        const opened = await lab.ev(RECTS);
        assert.deepEqual(opened, base, `${theme} ${w}: opening "${key}" moves nothing`);
        assert.equal(await lab.ev(`!!document.querySelector('.cfg-item[data-item="${key}"] .cfg-det')`), true, `${key}: the detail is shown`);
        await lab.ev(`document.querySelector('.cfg-more-btn[data-item="${key}"]').click()`);
        await lab.sleep(60);
        assert.deepEqual(await lab.ev(RECTS), base, `${theme} ${w}: closing "${key}" moves nothing`);
      }
      // one x for "Chi tiết" in a column: the distance from the item's right edge, the same in every row (single and multi)
      const gaps = await lab.ev(`[...document.querySelectorAll('#cfg .cfg-more-btn')].map((b) => { const it = b.closest('.cfg-item'); return { col: Math.round(it.getBoundingClientRect().left), from: Math.round((it.getBoundingClientRect().right - b.getBoundingClientRect().right) * 10) / 10, key: b.dataset.item }; })`);
      for (const col of new Set(gaps.map((g) => g.col))) {
        const list = gaps.filter((g) => g.col === col);
        assert.ok(Math.max(...list.map((g) => g.from)) - Math.min(...list.map((g) => g.from)) <= 1, `${theme} ${w}: "Chi tiết" is at one x per column (${list.map((g) => `${g.key}:${g.from}`).join(', ')})`);
      }
    }
  }
  assert.deepEqual(lab.errors, [], 'no page errors');
  console.log('PASS: every "Chi tiết" opens and closes without moving a row or a card (1280 / 1440 / 2000 / 2560, light and dark); one position per column');
} catch (err) {
  console.error(`FAIL: ${err.message}`);
  failed = true;
} finally {
  await lab.close?.();
}
process.exit(failed ? 1 : 0);
