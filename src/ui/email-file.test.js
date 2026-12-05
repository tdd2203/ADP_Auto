// Email list from a file (create dialog, "Tải file"): .xlsx / .csv / .txt read in the browser by public/sheet.js,
// no library. Only the emails come out; a password column (or proxy, cookie...) never reaches the result, the request
// body or a log. The fake files are built here (the .xlsx with node:zlib); no real file is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import zlib from 'node:zlib';

const SECRET = 'Pa55-w0rd!zq';
const ctx = { Blob, Response, DecompressionStream, TextDecoder, Uint8Array, DataView, URL, globalThis: null };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('./public/sheet.js', import.meta.url), 'utf8'), ctx);
const { readEmailFile } = ctx.EmailFile;

/** A zip (deflate) of { name: text }: what an .xlsx is. */
function zip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8');
    const data = zlib.deflateRawSync(raw);
    const n = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8);
    head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(n.length, 26);
    locals.push(head, n, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += head.length + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

const SHEET_XLSX = () => zip({
  'xl/workbook.xml': '<workbook><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/sharedStrings.xml': `<sst><si><t>name</t></si><si><t>password</t></si><si><r><t>A@Example.com</t></r></si><si><t>${SECRET}</t></si><si><t>proxy</t></si></sst>`,
  'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>4</v></c></row>
    <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c><c r="C2" t="inlineStr"><is><t>1.2.3.4:80:u:${SECRET}</t></is></c></row>
    <row r="3"><c r="A3" t="inlineStr"><is><t> a@example.com </t></is></c><c r="B3" t="inlineStr"><is><t>${SECRET}</t></is></c></row>
    <row r="4"><c r="A4" t="inlineStr"><is><t>b&amp;c@example.com</t></is></c></row>
    <row r="5"><c r="A5" t="inlineStr"><is><t>not an email</t></is></c><c r="B5" t="inlineStr"><is><t>x@y.zz</t></is></c></row>
  </sheetData></worksheet>`,
});

test('.xlsx: the "name" column (shared and inline strings), trimmed, de-duplicated without case; nothing else comes out', async () => {
  const r = await readEmailFile('list.xlsx', SHEET_XLSX());
  assert.deepEqual([...r.emails], ['a@example.com', 'b&c@example.com']);
  assert.deepEqual([r.taken, r.duplicates, r.notEmail, r.column], [2, 1, 1, 'true' === 'true']);
  assert.doesNotMatch(JSON.stringify(r), new RegExp(SECRET.replace(/[!]/g, '\\!')), 'the password is in no part of the result');
  // What the dialog sends (views.js onConfirm): mode + the email list. The password is not in it.
  const body = JSON.stringify({ mode: 'email', groupId: '0', emails: [...r.emails] });
  assert.ok(!body.includes(SECRET));
  assert.ok(!body.includes('1.2.3.4'), 'proxy columns are ignored');
});

test('.csv with quotes, a semicolon delimiter and no "name" column: every email-shaped cell', async () => {
  const csv = `email;password;note\n"x@a.com";"${SECRET}";"say ""hi"""\nY@A.com ;${SECRET};\nx@a.com;;bad@\n`;
  const r = await readEmailFile('a.csv', new TextEncoder().encode(`﻿${csv}`));
  assert.deepEqual([...r.emails], ['x@a.com', 'y@a.com']);
  assert.equal(r.duplicates, 1);
  assert.equal(r.notEmail, 1, '"bad@" is counted');
  assert.equal(r.column, false);
  assert.ok(!JSON.stringify(r).includes(SECRET));
});

test('.csv with a "name" column: only that column; .txt: every address', async () => {
  const r = await readEmailFile('b.csv', new TextEncoder().encode(`id,Name,password\n1,a@x.com,${SECRET}\n2,nope,z@x.com\n`));
  assert.deepEqual([...r.emails], ['a@x.com']);
  assert.equal(r.notEmail, 1);
  const t = await readEmailFile('c.txt', new TextEncoder().encode('a@x.com, b@x.com\nA@X.COM;  c@x.com\n'));
  assert.deepEqual([...t.emails], ['a@x.com', 'b@x.com', 'c@x.com']);
  assert.equal(t.duplicates, 1);
});

test('other files and broken .xlsx are refused in plain words', async () => {
  await assert.rejects(() => readEmailFile('a.xls', new Uint8Array(4)), /Chỉ đọc file .xlsx, .csv hoặc .txt/);
  await assert.rejects(() => readEmailFile('a.xlsx', new Uint8Array(40)), /File .xlsx hỏng/);
});

test('the dialog keeps the file to itself: only the email list (and its start pages) come out; nothing is logged or sent', () => {
  const views = fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8');
  const part = views.slice(views.indexOf('async function readFile('), views.indexOf('async function createGo('));
  assert.ok(part.length > 100, 'the upload handler is found');
  assert.doesNotMatch(part, /console\.|api\(|act\(|fetch\(|localStorage|sessionStorage/, 'no log, no request, no storage');
  const uses = [...part.matchAll(/\br\.(\w+)/g)].map((m) => m[1]);
  // tabs: the start pages of the "tab" column (owner 2026-12-03), sent with the create request only.
  assert.deepEqual([...new Set(uses)].sort(), ['column', 'duplicates', 'emails', 'notEmail', 'tabs', 'tabsDropped']);
  assert.match(views, /const file = t\.files\?\.\[0\];\s*t\.value = '';\s*return readFile\(file\);/, 'the file box is emptied at once: the File is not kept');
  assert.doesNotMatch(part, /Q\.\w*[Ff]ile\w* = file\b|q\.file = file\b/, 'the File is kept nowhere');
  const html = fs.readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
  assert.ok(html.indexOf('/sheet.js') > 0 && html.indexOf('/sheet.js') < html.indexOf('/views.js'), 'sheet.js loads before views.js');
});

test('a "tab" column next to "name": each email gets its own start pages (http(s) only), nothing else', async () => {
  const csv = `name,tab,password\nA@x.com,"https://a.example, https://b.example;ftp://no",${SECRET}\nb@x.com,,${SECRET}\na@x.com,https://c.example,\n`;
  const r = await readEmailFile('t.csv', new TextEncoder().encode(csv));
  assert.deepEqual([...r.emails], ['a@x.com', 'b@x.com']);
  assert.deepEqual(JSON.parse(JSON.stringify(r.tabs)), { 'a@x.com': ['https://a.example', 'https://b.example', 'https://c.example'] });
  assert.ok(!JSON.stringify(r).includes(SECRET));
});

test('a "tab" cell with user:pass@ or a token never leaves the file reader; the count of dropped pages does', async () => {
  const csv = `name,tab\na@x.com,"https://u:${SECRET}@h.example/, https://h.example/r?token=${SECRET}, https://ok.example/?q=1"\n`;
  const r = await readEmailFile('s.csv', new TextEncoder().encode(csv));
  assert.deepEqual(JSON.parse(JSON.stringify(r.tabs)), { 'a@x.com': ['https://ok.example/?q=1'] });
  assert.equal(r.tabsDropped, 2);
  assert.ok(!JSON.stringify(r).includes(SECRET));
});

test('the file reader and the server use the same secret rule', async () => {
  const { tabSecret } = await import('./actions.js');
  for (const u of ['https://s.example/#token=x', 'https://s.example/?apikey=x', 'https://s.example/?keyword=a', 'https://u:p@s.example/', 'https://s.example/#/cb?accessToken=x']) assert.equal(ctx.EmailFile.tabSecret(u), tabSecret(u), u);
});
