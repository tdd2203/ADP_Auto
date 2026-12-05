// A sentence that reaches the page from the server side of the proxy and create paths: at most six words, whole. Read
// from the source: the text of every error thrown for the page, row update and refusal.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const words = (s) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}@]/u.test(w)).length;
const SAYS = /(?:new (?:HttpError\(\d{3},|RowError\()|ctx\.update\([^,()]+, '[a-z-]+',)\s*('(?:[^'\\\n]|\\.)*'|`(?:[^`$\\]|\\.|\$\{[^{}`]*\})*`)/g;

test('page sentences of actions.js and the proxy files: at most six words each', () => {
  let seen = 0;
  const long = [];
  for (const file of ['actions.js', 'proxy-batch.js', 'proxy-remove.js', 'jobs.js']) {
    const source = fs.readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
    for (const [, literal] of source.matchAll(SAYS)) {
      const text = literal.slice(1, -1).replace(/\$\{[^{}]*\}/g, 'X');
      seen++;
      if (words(text) > 6) long.push(`${file}: ${text}`);
    }
  }
  assert.ok(seen > 100, `the scan sees the files (${seen})`);
  assert.deepEqual(long, []);
});
