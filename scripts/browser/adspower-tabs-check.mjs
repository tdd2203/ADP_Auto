// Do startup tabs written AFTER create (update-browser) really open? Compares, on throwaway TEST-
// profiles: tabs given at create vs written by update, each opened hidden and with a visible window.
// Loads https://example.com/ through the test proxy (the only outside request).
//
// Usage: node scripts/browser/adspower-tabs-check.mjs [--show]   (--show: also the visible-window case)
import { AdsPower, TEST_PREFIX } from '../../src/browser/adspower/index.js';
import { connectCdp } from '../../src/browser/adspower/cdp.js';
import { timestamp, testCountry } from '../lib.mjs';

const ads = new AdsPower({ account: 'test' });
const TABS = ['https://example.com/', 'https://example.org/'];
const rows = [];

async function pages(id, headless, extra = {}) {
  return ads.withProfile(id, async ({ ws }) => {
    await new Promise((r) => setTimeout(r, 8000));
    const cdp = await connectCdp(ws);
    try {
      return (await cdp.send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page').map((t) => t.url);
    } finally { cdp.close(); }
  }, { headless, ip_tab: '0', proxy_detection: '0', ...extra });
}

for (const how of ['create', 'update']) {
  let id = null;
  try {
    const made = await ads.createProfile({
      name: `${TEST_PREFIX}-tabs-${how}-${timestamp()}`, remark: 'scripts/browser/adspower-tabs-check.mjs - safe to delete',
      ...ads.testProxy(0), ...(how === 'create' ? { tabs: TABS } : {}),
    }, { country: testCountry() });
    id = made.profile_id;
    if (how === 'update') await ads.updateProfile(id, { tabs: TABS });
    for (const [label, headless, extra] of [['hidden', '1', {}], ['hidden last_opened_tabs=0', '1', { last_opened_tabs: '0' }], ...(process.argv.includes('--show') ? [['visible', '0', {}]] : [])]) {
      const urls = await pages(id, headless, extra).catch((e) => [`ERR ${e.message}`]);
      rows.push({ tabs_written_by: how, opened: label, pages: urls.join(' , ') });
      console.log(`${how.padEnd(7)} | ${label.padEnd(26)} | ${urls.join(' , ')}`);
    }
  } catch (e) {
    id ??= e.profile?.profile_id ?? null;
    console.log(`${how}: ERROR ${e.message}`);
  } finally {
    if (id) { await ads.closeAndConfirm(id).catch(() => {}); await ads.deleteTestProfiles([id]).catch((e) => console.log(`cleanup ${id}: ${e.message}`)); }
  }
}
