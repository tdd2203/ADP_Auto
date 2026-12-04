// open-browser options for the opens this folder makes by itself (measure, compare, verify): nobody looks at the
// window, so AdsPower's start page is not loaded. That page goes to start.adspower.net directly (not through the
// profile's proxy) and calls the AdsPower application on this computer. Measured 2026-12-04 on TEST- profiles, hidden
// (out/score/round-14): `proxy_detection` '0' with `ip_tab` '0' opens about:blank instead.
// `last_opened_tabs` is left to the profile on purpose: these opens run on real profiles too.
export const NO_START_PAGE = Object.freeze({ ip_tab: '0', proxy_detection: '0' });
