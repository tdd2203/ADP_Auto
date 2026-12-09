// The dashboard in three languages (owner 2026-12-07). Run: node --test src/ui/i18n.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { sourceKeys, composed, vietnamese } from './i18n-extract.js';
import { buildScoreFacts } from './score-facts.js';
import { createAccountStore } from './accounts.js';
import { settingsView, htmlLang } from './settings.js';
import { guardWrites } from './server-wiring.js';

const read = (name) => fs.readFileSync(new URL(`./public/${name}`, import.meta.url), 'utf8');

/** i18n-dict.js and i18n.js as the page loads them, without a document. */
function load() {
  const ctx = vm.createContext({ Intl });
  vm.runInContext(read('i18n-dict.js'), ctx);
  vm.runInContext(read('i18n.js'), ctx);
  return { I18N: ctx.I18N, rows: ctx.I18N_DICT };
}

const holes = (s) => (s.match(/\{\d?\}/g) ?? []).length;

test('every sentence of the sources has English and Chinese: 0 missing', () => {
  const { rows } = load();
  const have = new Map(rows.map((r) => [r[0], r]));
  const missing = [...sourceKeys()].filter(([key]) => !have.get(key)?.[1] || !have.get(key)?.[2]).map(([key, file]) => `${file}: ${key}`);
  assert.deepEqual(missing, [], `add these to public/i18n-dict.js (${missing.length})`);
});

test('every row keeps the values of its sentence, and no key is written twice', () => {
  const { rows } = load();
  assert.deepEqual(Array.from(rows).filter(([vi, en, zh]) => holes(en) !== holes(vi) || holes(zh) !== holes(vi)).map((r) => r[0]), []);
  assert.equal(new Set(rows.map((r) => r[0])).size, rows.length);
});

test('Vietnamese is the default and changes nothing', () => {
  const { I18N } = load();
  assert.equal(I18N.lang, 'vi');
  assert.equal(I18N.locale, 'vi-VN');
  assert.equal(I18N.translate('Tạo profile'), 'Tạo profile');
  assert.equal(I18N.t('Đã chọn {}', [3]), 'Đã chọn 3');
});

test('t() and translate() in English and Chinese, values in their places', () => {
  const { I18N } = load();
  I18N.set('en');
  assert.equal(I18N.t('Tạo profile'), 'New profile');
  assert.equal(I18N.t('Đã chọn {}', [3]), '3 selected');
  assert.equal(I18N.translate('  Cài đặt '), '  Settings ');
  assert.equal(I18N.translate('5 phút trước'), '5 min ago');
  assert.equal(I18N.translate('3 đạt · 1 trượt · 2 chưa kiểm'), '3 pass · 1 fail · 2 unchecked');
  assert.equal(I18N.translate('Bấm để sửa tên\nTên: abc'), 'Click to rename\nName: abc');
  assert.equal(I18N.translate('Thiếu 2 proxy tag "US nhà"'), '2 proxies short in tag "US nhà"');
  // lines the server builds from parts
  assert.equal(I18N.translate('#12 · kiểm tra đạt 26/26 · điểm 100/100 · chưa gắn email'), '#12 · 26/26 checks passed · score 100/100 · no email linked');
  assert.equal(I18N.translate('Điểm 100/100 · bắt buộc 42/42 · 4 chưa kiểm. Bấm để xem'), 'Score 100/100 · required 42/42 · 4 unchecked. Click to view');
  assert.equal(I18N.translate('Xóa 1 profile'), 'Delete 1 profile');
  I18N.set('zh');
  assert.equal(I18N.locale, 'zh-CN');
  assert.equal(I18N.t('Cài đặt'), '设置');
  assert.equal(I18N.translate('Thiếu 2 proxy tag "ab"'), '标签“ab”缺 2 个代理');
  assert.equal(I18N.translate('Hoa Kỳ'), '美国');
});

test('a sentence with no translation stays in Vietnamese; user data is left alone', () => {
  const { I18N } = load();
  I18N.set('en');
  assert.equal(I18N.t('Câu này không có trong từ điển'), 'Câu này không có trong từ điển');
  for (const typed of ['someone@example.com', 'My profile', 'US residential proxy', '10.0.0.1:8080', 'TEST-abc']) assert.equal(I18N.translate(typed), typed);
});

test('the picker saves the language and a restart reads it back', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ui-lang-')), 'accounts.json');
  const first = createAccountStore({ file });
  assert.equal(settingsView(first).lang, 'en'); // nothing saved: English (owner 2026-12-08)
  assert.equal(htmlLang(first.settings.lang), 'en');
  for (const odd of [null, 'fr', '']) assert.equal(htmlLang(odd), 'en');
  first.setLang('zh');
  first.save.flush();
  const again = createAccountStore({ file });
  assert.equal(settingsView(again).lang, 'zh');
  assert.equal(htmlLang(again.settings.lang), 'zh-CN');
  assert.throws(() => again.setLang('fr'), /Ngôn ngữ không hợp lệ/);
});

test('the page gets the saved language: <html lang>, the scripts served, the picker in Hệ thống', () => {
  const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  assert.match(read('index.html'), /<html lang="vi">/);
  assert.match(server, /htmlLang\(store\.settings\.lang\)/);
  assert.match(server, /pathname === '\/api\/language'\) \{\s+store\.setLang\(/);
  for (const f of ['i18n-dict.js', 'i18n.js']) {
    assert.ok(server.includes(`'/${f}': ['${f}'`), f);
    assert.ok(read('index.html').includes(`<script src="/${f}"></script>`), f);
  }
  assert.match(read('views.js'), /data-q2-lang="\$\{code\}"/);
  assert.match(read('app.js'), /api\('\/api\/language', \{ lang: code \}\)/);
});

const VI = /[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/i;

// Every key translated is not enough: a sentence put together from parts can still read Vietnamese (grading 2026-12-08).
test('every template of the sources, with each branch of its holes, reads without Vietnamese', () => {
  const { I18N } = load();
  const all = composed();
  assert.ok(all.length > 1000, `only ${all.length} composed sentences: is the reader of templates broken?`);
  for (const lang of ['en', 'zh']) {
    I18N.set(lang);
    const left = all.filter(([, text]) => vietnamese(I18N.translate(text))).map(([where, text]) => `${where}: ${text} => ${I18N.translate(text)}`);
    assert.deepEqual(Array.from(left), [], `${lang}: ${left.length}`);
  }
});

test('composed sentences the screens showed in Vietnamese', () => {
  const { I18N } = load();
  I18N.set('en');
  const en = {
    '16 đạt · 0 trượt · 1 chưa có giá trị · 4 chưa kiểm': '16 pass · 0 fail · 1 no value · 4 unchecked',
    'gói xuất 07/12 19:49': 'export 07/12 19:49',
    'lần chấm 07/12 19:49': 'score run 07/12 19:49',
    'AdsPower + gói xuất 06/12 23:05': 'AdsPower + export 06/12 23:05',
    'UA 155.0.8059.40 · nhân chưa đọc': 'UA 155.0.8059.40 · kernel unread',
    'Điểm cấu hình ·': 'Config score ·',
    'ghi chép của dự án (kiểm 2026-12-03)': 'project notes (checked 2026-12-03)',
    'Kiểm tra profile dựng lại: KHÔNG ĐẠT 3/54': 'Rebuild check: FAIL 3/54',
    'Mở 3 profile chạy ngầm': 'Open 3 profiles headless',
    'a@example.com → thùng rác #7': 'a@example.com → bin #7',
    'a@example.com → bản lưu #7': 'a@example.com → backup #7',
    '· dùng': '· use',
    'emails.csv: mọi ô có dạng email': 'emails.csv: all email cells',
  };
  for (const [vi, want] of Object.entries(en)) assert.equal(I18N.translate(vi), want, vi);
});

test('a job still running, and other lines with no Vietnamese mark', () => {
  const { I18N } = load();
  assert.ok(vietnamese('1/3 xong') && vietnamese('chi co 2 mang tag') && !vietnamese('login may have failed') && !vietnamese('dang'));
  assert.ok(composed().some(([, text]) => text === '7/7 xong'), 'the template of the running job is read');
  I18N.set('en');
  assert.equal(I18N.translate('1/3 xong'), '1/3 done');
  I18N.set('zh');
  assert.equal(I18N.translate('1/3 xong'), '1/3 完成');
});

test('a value at the end of a sentence never takes the stop that follows it', () => {
  const { I18N, rows } = load();
  I18N.set('en');
  assert.equal(I18N.translate('KHÔNG ĐẠT, đạt 3/54.'), 'FAIL, 3/54 passed.');
  assert.equal(I18N.translate('Chưa tải Chrome 155.'), 'Chrome 155 not downloaded.');
  for (const lang of ['en', 'zh']) {
    I18N.set(lang);
    const moved = Array.from(rows).filter((r) => r[0].endsWith('{}')).map((r) => {
      let n = 0;
      return r[0].replace(/\{\}/g, () => ['3', '54', '7', '9'][n++ % 4]);
    }).filter((text) => !/[.!?…:;,]$/.test(text))
      .filter((text) => {
        const plain = (x) => x.replace(/：/g, ': ');
        return ![`${plain(I18N.translate(text))}.`, `${plain(I18N.translate(text))}。`].includes(plain(I18N.translate(`${text}.`)));
      });
    assert.deepEqual(Array.from(moved), [], `${lang}: ${moved.length}`);
  }
});

test('sentences put together from parts read in the order of their language', () => {
  const { I18N } = load();
  I18N.set('en');
  const en = {
    'Khôi phục mới 2': 'Restore 2 as new',
    'Dữ liệu đã lưu 7/12/2026: 12 cookie; có fingerprint, thiếu số nhiễu, có dữ liệu trình duyệt': 'Saved 7/12/2026: 12 cookies; has fingerprint, no noise seeds, has browser data',
    'Cần 5 proxy chưa dùng, chỉ có 2 mang tag "VIP": thêm proxy (còn 3 proxy chưa đo nước, 1 proxy không phải HTTP, SOCKS5).': 'Need 5 unused proxies, only 2 tagged "VIP": add proxies (also 3 proxies without country, 1 proxy not HTTP/SOCKS5).',
    'Cần 5 proxy chưa dùng, chỉ có 2: thêm proxy.': 'Need 5 unused proxies, only 2: add proxies.',
    'Không ghi được data/x.json (EACCES).': "Can't write data/x.json (EACCES).",
  };
  for (const [vi, want] of Object.entries(en)) assert.equal(I18N.translate(vi), want, vi);
});

test('a profile with no name leaves no separator hanging in a title', () => {
  const views = read('views.js');
  const scoreTitle = vm.runInNewContext(`(${/const scoreTitle = (.*);\n/.exec(views)[1]})`);
  assert.deepEqual([scoreTitle(''), scoreTitle(undefined), scoreTitle('A')], ['Điểm cấu hình', 'Điểm cấu hình', 'Điểm cấu hình · A']);
  assert.match(read('app.js'), /title: report\.name \? `Phiếu đối chiếu · \$\{report\.name\}` : 'Phiếu đối chiếu',/);
});

test('a sentence of a confirm box is one piece, one key: no bold in the middle of it', () => {
  const { I18N } = load();
  for (const [name, code] of [['app.js', read('app.js')], ['views.js', read('views.js')]]) {
    assert.doesNotMatch(code, /(Lấy|lấy lại|Tạo mới từ|rồi|trong|Sau đó|Sẽ gắn) <(b|strong)>|<\/strong> (từ thùng rác|vào thùng rác)|const src = `<strong>/, name);
  }
  const said = ['Chỉ lấy lại #1368 a@x.org từ thùng rác (nguyên fingerprint).', 'Lấy #1368 a@x.org từ thùng rác (nguyên fingerprint).',
    'Tạo mới từ #1368 a@x.org (12 cookie, UA, proxy); sẽ khác: Vài chi tiết nhỏ.', '2 profile thật vào thùng rác 30 ngày; localStorage/IndexedDB chỉ còn trong bản đã lưu.',
    'Lưu dữ liệu rồi xóa profile #7 (thùng rác 30 ngày).', 'Email sang “Email đã xóa”, hoàn tác được trong 7 ngày.', 'Sau đó xóa hẳn cookie, fingerprint, dữ liệu trình duyệt: không lấy lại được.',
    'Sẽ gắn 3 email · không tạo mới', 'khai 2560×1440', '13 font', 'Tag / category'];
  for (const lang of ['en', 'zh']) {
    I18N.set(lang);
    for (const text of said) {
      const out = I18N.translate(text);
      assert.ok(!vietnamese(out) && !/(^|\s)khai\s/.test(out), `${lang}: ${out}`);
      if (lang === 'zh') assert.ok(!/[\u4e00-\u9fff）]\.$/.test(out) && /[\u4e00-\u9fff]/.test(out), `zh: ${out}`);
    }
  }
  I18N.set('en');
  assert.equal(I18N.translate('Sẽ gắn 3 email'), 'Will link 3 emails');
  assert.equal(I18N.translate('Sẽ gắn 1 email'), 'Will link 1 email');
});

test('Chinese reads dates month first, also those the server wrote day first', () => {
  const { I18N } = load();
  I18N.set('zh');
  assert.equal(I18N.translate('gói xuất 07/12 19:49'), '导出包 12-07 19:49');
  assert.equal(I18N.translate('07/12 19:49'), '12-07 19:49');
  assert.equal(I18N.translate('19:49:34 7/12/2026'), '2026/12/7 19:49:34');
  assert.equal(I18N.translate('Đã xóa · hẳn ngày 6/1/2027'), '已删除 · 2027/1/6 彻底清除');
  I18N.set('en');
  assert.equal(I18N.translate('07/12 19:49'), '07/12 19:49');
});

test('what the score table says about a profile with a saved bundle is translated', () => {
  const facts = buildScoreFacts({
    profile: { id: 'p1' },
    score: { at: Date.UTC(2026, 11, 7, 12), groups: [] },
    bundle: { exported_at: '2026-12-07T12:00:00Z', config: { ua: 'Mozilla/5.0 Chrome/155.0.8059.40 Safari/537.36' }, fingerprint: { measured: {} }, settings: {} },
  });
  const said = [];
  const dig = (v) => (typeof v === 'string' ? said.push(v) : v && typeof v === 'object' ? Object.values(v).forEach(dig) : null);
  dig(facts);
  assert.ok(said.some((x) => x.startsWith('gói xuất')) && said.some((x) => x.includes('nhân chưa đọc')), 'the parts under test are there');
  const { I18N } = load();
  for (const lang of ['en', 'zh']) {
    I18N.set(lang);
    assert.deepEqual(said.filter((x) => VI.test(I18N.translate(x))), [], lang);
  }
});

// ---- switching must not lag (owner 2026-12-07) --------------------------------------------------------------------

/** showLang and chooseLang as app.js has them, with the page faked. */
function switching({ save }) {
  const app = read('app.js');
  const block = app.slice(app.indexOf('function showLang(code)'), app.indexOf('function connect()'));
  const seen = [];
  const ctx = vm.createContext({
    I18N: { lang: 'vi', set(v) { if (v === this.lang) return false; this.lang = v; seen.push(`words ${v}`); return true; } },
    document: { documentElement: { classList: { add: () => {}, remove: () => {} } } },
    $$: () => [], syncSegs: () => seen.push('pill'), fullTime: () => '', requestAnimationFrame: () => {},
    api: (url, body) => { seen.push(`save ${url} ${body.lang}`); return save(); },
    toast: (text) => seen.push(`toast ${text}`), S: { config: {} },
    fetch: () => { throw new Error('a switch asked the network for something else'); },
    renderAll: () => { throw new Error('a switch drew everything again'); },
  });
  vm.runInContext(block, ctx);
  return { ctx, seen };
}

test('a switch changes the page before the save, draws nothing again and asks for nothing else', () => {
  const { ctx, seen } = switching({ save: () => new Promise(() => {}) }); // a server that never answers
  vm.runInContext("chooseLang('en')", ctx);
  assert.deepEqual(Array.from(seen), ['words en', 'pill', 'save /api/language en']);
});

test('a save that fails is said and the choice stays', async () => {
  const { ctx, seen } = switching({ save: () => Promise.reject(new Error('x')) });
  vm.runInContext("chooseLang('zh')", ctx);
  await new Promise((r) => setImmediate(r));
  assert.equal(ctx.I18N.lang, 'zh');
  assert.equal(seen.at(-1), 'toast Chưa lưu được ngôn ngữ · x');
  assert.equal(vm.runInContext('langUnsaved', ctx), true, 'a reconnect must not put the old language back');
});

test('a table of words and a formatter are made once per language', () => {
  let tables = 0;
  let formats = 0;
  const count = (Real, add) => new Proxy(Real, { construct(T, a) { add(a); return Reflect.construct(T, a); } });
  const fake = { DisplayNames: count(Intl.DisplayNames, () => tables++), DateTimeFormat: count(Intl.DateTimeFormat, () => formats++), Collator: count(Intl.Collator, () => formats++) };
  const ctx = vm.createContext({ Intl: fake });
  vm.runInContext(read('i18n-dict.js'), ctx);
  vm.runInContext(read('i18n.js'), ctx);
  for (let i = 0; i < 5; i++) {
    for (const lang of ['en', 'zh', 'vi']) {
      ctx.I18N.set(lang);
      ctx.I18N.dateTime(0);
      ctx.I18N.time(0);
      ctx.I18N.compare('a', 'b');
    }
  }
  assert.equal(tables, 4, 'two name lists for English, two for Chinese, once');
  assert.equal(formats, 9, 'date, time and collator for each of the three');
});

test('WebKit picks fonts by a pinned locale, so a new <html lang> costs nothing', () => {
  assert.match(read('style.css'), /:root \{ -webkit-locale: "zh-CN"; \}/);
});

test('saving the language makes no stored copy old', async () => {
  const gone = [];
  const guarded = guardWrites({ sources: { invalidate: () => gone.push('copies') }, newProfileConfig: { forget: () => {} } });
  await guarded('POST', '/api/language', async () => {});
  assert.deepEqual(gone, []);
  await guarded('POST', '/api/settings', async () => {});
  assert.ok(gone.length);
});
