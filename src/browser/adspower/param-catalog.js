// The catalogue a settings screen shows: every item of a new profile (the same ones describeNewProfile lists),
// whether it can be changed, its values with their ratings, or why it is locked. Pure apart from reading this
// computer's chip when none is given.
import { describeNewProfile } from './create-preview.js';
import { validateOverrides, chosenLanguageLists, effectiveDraw, NARROWED } from './new-profile-settings.js';
import { EDITABLE, LOCKED, listValue, layoutFor } from './setting-options.js';
import { detectHostOs, assertHostOs, hostGpuChip } from '../../platform/index.js';

/**
 * @param {object} [args]
 * @param {'windows'|'mac'} [args.os]  default: this computer
 * @param {string|null} [args.hostChip] macOS GPU chip; default: this computer's
 * @param {'laptop'|'desktop'|null} [args.hostForm] macOS form factor; default: this computer's; null: both forms
 * @param {object|null} [args.hostLayout] monitor layout (hostMonitors()); default: layoutFor (setting-options.js)
 * @param {string} [args.country]      the proxy's country: language lists and the values of locked items need it
 * @param {object} [args.settings]     saved choices (ads.getNewProfileSettings().overrides)
 * @param {object} [args.kernelSettings] ads.getKernelSettings()
 * @returns {{key:string, describes:string, group:string, label:string, tech?:string, multi:boolean, editable:boolean,
 *   lockReason?:string, note?:string, default:any, current:any,
 *   options:{value:string, label:string, rating:'hop-ly'|'rui-ro'|'bi-cong-loai'|'chua-do', reason:string,
 *            basis:'do'|'luat'|null,
 *            source:{file:string, quote:string, measured?:string, and?:{file:string, quote:string, measured?:string}}|null}[]}[]}
 *   current: what is really drawn: screens only of the drawn machines, machines only those with a chosen screen
 *   (note then says so). The screen options and default are those of the chosen machines.
 *   label: plain words; tech: the code name, for a tooltip. basis and source: setting-options.js.
 *   Locked items: options [], default = current = what describeNewProfile shows (null without a country).
 */
export function parameterCatalog({ os, hostChip, hostForm, hostLayout: given, country, settings = {}, kernelSettings } = {}) {
  const hostLayout = layoutFor({ os, hostChip, hostForm, hostLayout: given });
  const hostOs = assertHostOs(os ?? detectHostOs());
  const chip = hostChip !== undefined ? hostChip : (hostOs === 'mac' ? hostGpuChip() : null);
  const ctx = { os: hostOs, hostChip: chip, hostForm, hostLayout, country };
  validateOverrides(settings, ctx);
  // Without a country the items are still listed (from any known country), but their values are not claimed.
  const items = describeNewProfile({ country: country || 'VN', os: hostOs, hostChip: chip, hostForm, hostLayout, kernelSettings, settings });
  const editable = new Map(Object.entries(EDITABLE).map(([key, spec]) => [spec.describes(hostOs), [key, spec]]));

  return items.map((item) => {
    const base = { describes: item.key, group: item.group, ...(item.tech ? { tech: item.tech } : {}) };
    if (!editable.has(item.key)) {
      const value = country ? item.value : null;
      return { key: item.key, ...base, label: item.label, multi: false, editable: false, lockReason: LOCKED[item.key], default: value, current: value, options: [] };
    }
    const [key, spec] = editable.get(item.key);
    // The screens offered, and their default, are those of the chosen machines.
    const own = key === 'screens' ? { ...ctx, machines: settings.hardware_preset } : ctx;
    const usual = spec.byCountry && !country ? [] : spec.default(own);
    let current = settings[key] ?? usual;
    let note = null;
    if (spec.byCountry) current = chosenLanguageLists(settings, country)?.map(listValue) ?? usual;
    if (key === 'screens') current = effectiveDraw(settings, ctx).screens;
    if (key === 'hardware_preset') {
      const drawn = effectiveDraw(settings, ctx).machines.map((p) => p.key);
      if (drawn.length < [current].flat().length) note = NARROWED;
      current = drawn;
    }
    return {
      key, ...base, label: spec.label, multi: Boolean(spec.multi), editable: true,
      ...(spec.byCountry && !country ? { lockReason: 'Chọn proxy để biết nước trước' } : {}),
      ...(note ? { note } : {}),
      default: usual, current, options: spec.byCountry && !country ? [] : spec.options(own),
    };
  });
}
