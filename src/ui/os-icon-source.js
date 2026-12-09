// Test helper: the real page `osIcon` (with its OS_ICONS table) cut out of public/app.js, for tests that run page
// code from public/views.js in a vm sandbox. Both are classic scripts on the page, so views.js sees app.js's
// top-level `osIcon`; a sandbox must define it the same way.
import fs from 'node:fs';

const app = fs.readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');
const from = app.indexOf('const OS_ICONS = {');
const to = app.indexOf('/** Loading placeholder');
if (from < 0 || to < from) throw new Error('osIcon block not found in public/app.js');
export const OS_ICON_SOURCE = app.slice(from, to);
