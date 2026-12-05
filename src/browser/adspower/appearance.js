// A NEW profile is always light (owner 2026-12-04, «luôn để sáng nếu để tối thì sẽ tuỳ chỉnh riêng»). Chrome's
// own appearance preference in the profile's data folder decides it, whatever the host's appearance is. Measured
// on TEST profiles (out/score/round-12/REPORT.md 10-12): page, CSS, frames and the sec-ch-prefers-color-scheme
// header agree, and retire -> rebuild / recycle-bin restore keep it. The --blink-settings=preferredColorScheme
// switch is NOT used: the navigation header keeps following the host.
// Written once, by AdsPower.setNewProfileAppearance, never on a rebuild: a profile someone set to dark stays dark.
import fs from 'node:fs';
import path from 'node:path';

/** Chrome's browser.theme.color_scheme / color_scheme2 for light (2 = dark, 0 or absent = follow the host). */
export const LIGHT_SCHEME = 1;

export class AppearanceError extends Error {
  /** @param {'PROFILE_NOT_NEW'|'PROFILE_OPEN'|'DATA_DIR_MISSING'|'PREFERENCES_MISSING'|'PREFERENCES_UNREADABLE'|'PREFERENCES_BROKEN'|'PREFERENCES_UNWRITTEN'} code */
  constructor(code, message, options) {
    super(message, options);
    this.name = 'AppearanceError';
    this.code = code;
  }
}

const plainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The preferences as an object; nothing is guessed or recreated when the file is not what Chrome writes. */
function readPreferences(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new AppearanceError('PREFERENCES_MISSING', `no Default/Preferences in the data folder: ${file}`, { cause: err });
    throw new AppearanceError('PREFERENCES_UNREADABLE', `cannot read ${file}: ${err.code ?? err.message}`, { cause: err });
  }
  let prefs;
  try {
    prefs = JSON.parse(text);
  } catch (err) {
    throw new AppearanceError('PREFERENCES_BROKEN', `Default/Preferences is not JSON, left as it is: ${file}`, { cause: err });
  }
  if (!plainObject(prefs)) throw new AppearanceError('PREFERENCES_BROKEN', `Default/Preferences is not a JSON object, left as it is: ${file}`);
  return prefs;
}

/**
 * Set the light appearance in the data folder of a CLOSED profile and read it back. Every other preference is kept.
 * The file is replaced in one step (written beside it, then renamed), so a failure leaves the old one.
 * @param {string} dataDir the profile's data folder (<cache root>/<id>_<suffix>)
 * @returns {{file:string, color_scheme:number, color_scheme2:number}} as read back
 * @throws {AppearanceError}
 */
export function writeLightAppearance(dataDir) {
  const file = path.join(dataDir, 'Default', 'Preferences');
  const prefs = readPreferences(file);
  const browser = plainObject(prefs.browser) ? prefs.browser : {};
  const theme = plainObject(browser.theme) ? browser.theme : {};
  prefs.browser = { ...browser, theme: { ...theme, color_scheme: LIGHT_SCHEME, color_scheme2: LIGHT_SCHEME } };
  const beside = `${file}.appearance-${process.pid}`;
  try {
    fs.writeFileSync(beside, JSON.stringify(prefs), { mode: fs.statSync(file).mode & 0o777 });
    fs.renameSync(beside, file);
  } catch (err) {
    try { fs.rmSync(beside, { force: true }); } catch { /* the write error below is the one to report */ }
    throw new AppearanceError('PREFERENCES_UNWRITTEN', `cannot write ${file}: ${err.code ?? err.message}`, { cause: err });
  }
  const back = readPreferences(file).browser?.theme ?? {};
  if (back.color_scheme !== LIGHT_SCHEME || back.color_scheme2 !== LIGHT_SCHEME) {
    throw new AppearanceError('PREFERENCES_UNWRITTEN', `the light appearance is not in ${file} after writing it`);
  }
  return { file, color_scheme: back.color_scheme, color_scheme2: back.color_scheme2 };
}
