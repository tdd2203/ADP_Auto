// Open a profile and measure whether it is still logged in to a site.
// Reports cookie NAMES and HTTP status codes only, never cookie values or page content.
import { connectCdp, evaluateInNewTab } from '../adspower/cdp.js';
import { domainMatches } from './cookies.js';
import { NO_START_PAGE } from './open-options.js';

const wait = (ms) => `await new Promise((r) => setTimeout(r, ${ms}));`;

/** Known sites: where to go, what to measure, and what "logged in" means. */
export const SITES = {
  'claude.ai': {
    url: 'https://claude.ai/new',
    // Logged-in browsers get 200 from /api/organizations; logged-out ones get 401/403
    // and the app redirects to /login.
    probe: `(async () => {
      ${wait(6000)}
      let api = null;
      try { api = (await fetch('/api/organizations', { credentials: 'include' })).status; }
      catch (e) { api = 'error: ' + e.message; }
      return { href: location.href, title: document.title, api };
    })()`,
    loggedIn: (r) => r.api === 200 && !/\/login\b/.test(r.href),
  },
};

function genericSite(site) {
  return {
    url: `https://${site}/`,
    probe: `(async () => { ${wait(6000)} return { href: location.href, title: document.title }; })()`,
    loggedIn: () => null, // unknown: look at href/title
  };
}

/** Names of cookies for `site` that the running browser actually has. */
async function liveCookieNames(ws, site) {
  const cdp = await connectCdp(ws);
  try {
    const { cookies } = await cdp.send('Storage.getCookies');
    return cookies.filter((c) => domainMatches(c.domain, site)).map((c) => c.name).sort();
  } finally {
    cdp.close();
  }
}

/**
 * @param {import('../adspower/index.js').AdsPower} ads
 * @param {string} profileId
 * @param {string} site e.g. "claude.ai"
 * @param {object} [options] passed to open-browser (e.g. headless). Note: hidden mode reports an
 *   800x600 screen to the site (API session measurement), unlike normal use of the profile.
 */
export async function verifyProfile(ads, profileId, site, options = {}) {
  const spec = SITES[site] ?? genericSite(site);
  const startedAt = Date.now();
  return ads.withProfile(
    profileId,
    async ({ ws }) => {
      if (!ws) throw new Error('open-browser returned no CDP websocket');
      const cookiesBefore = await liveCookieNames(ws, site);
      const page = await evaluateInNewTab(ws, spec.probe, { url: spec.url, timeoutMs: 60_000 });
      const cookiesAfter = await liveCookieNames(ws, site);
      return {
        profile_id: profileId,
        site,
        loggedIn: spec.loggedIn(page),
        page: { href: page.href, title: page.title, api: page.api },
        cookiesAtLaunch: cookiesBefore,
        cookiesAfterLoad: cookiesAfter,
        seconds: Math.round((Date.now() - startedAt) / 1000),
      };
    },
    { ...NO_START_PAGE, ...options }, // headless follows ADS_HEADLESS (default hidden) unless options.headless is given
  );
}
