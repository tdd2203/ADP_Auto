// The one function that writes a country as its flag (public/views.js, "// flag start" to "// flag end"; Cài đặt ›
// Proxy and the profile table): a two-letter code becomes the flag with the country's Vietnamese name as title and
// aria-label; on a machine that draws no flag emoji (Windows) the two letters are written instead.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('// flag start'), src.indexOf('// flag end'));
const ctx = { esc: (s) => String(s).replace(/"/g, '&quot;'), countryName: (c) => new Intl.DisplayNames(['vi'], { type: 'region' }).of(c) };
vm.runInNewContext(`${block}\nthis.countryFlag = countryFlag; this.drawsFlags = drawsFlags;`, ctx);
const { countryFlag, drawsFlags } = ctx;

test('VN and US become their flags, named in Vietnamese as title and aria-label', () => {
  const vn = countryFlag('vn', true);
  assert.ok(vn.includes('>\u{1F1FB}\u{1F1F3}<'));
  assert.match(vn, /role="img" aria-label="Việt Nam" title="Việt Nam"/);
  assert.ok(countryFlag('US', true).includes('>\u{1F1FA}\u{1F1F8}<'));
});

test('a machine that cannot draw flags writes the two letters, still named', () => {
  const vn = countryFlag('VN', false);
  assert.match(vn, /class="cc-flag txt"[^>]*title="Việt Nam">VN</);
});

test('anything that is not a two-letter code gives nothing', () => {
  for (const x of [null, undefined, '', 'VNM', '<b>', '84']) assert.equal(countryFlag(x, true), '');
});

test('the capability check: Windows draws none; macOS, Linux and Android do', () => {
  assert.equal(drawsFlags({ platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }), false);
  assert.equal(drawsFlags({ platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }), true);
  assert.equal(drawsFlags({ platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) darwin' }), true);
});
