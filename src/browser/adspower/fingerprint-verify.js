// Verify gate for freshly-created NEW profiles, per HOST OS (the rules are in src/platform/gate-rules.js).
//
// One preset = one real machine. The gate's job is coherence: every value a website can read (Chrome
// version, CPU architecture, OS name and version, core count, memory, GPU in WebGL, GPU in WebGPU,
// screen, fonts, voices, languages) must belong to that ONE machine. A profile with a single value off is
// deleted and re-created (see batch-create.js). The gate has no "light" mode: a missing measurement fails.
//
// Rules are distilled from the reference batch script's `validateProbe` (written for Apple Silicon) and
// re-measured on this project's Windows host (2026-12-01, scripts/browser/adspower-gate-measure.mjs):
//
//   check              windows                                   mac
//   version            kernel === UA === UA-CH === the version   same, and UA-CH fullVersionList and
//                      created (majors), and that version has    uaFullVersion === the kernel's full build
//                      a weight above 0 (rule 7)
//   arch               x86 / 64                                  arm / 64
//   osIdentity         platform 'Windows', Win32, 'Windows NT'   'macOS', MacIntel, 'Macintosh'
//   osVersion          UA-CH platformVersion is a real Windows   >= the chip's first macOS (preset.min_os)
//                      10 (1-10) or 11 (>= 13) value
//   cores / memory     === preset / === preset (8)               === preset / === preset (16 or 32)
//   renderer           === preset's D3D11 string                 contains the preset's chip name
//   webgpu             adapter vendor === preset.gpu_vendor,     vendor === 'apple'
//                      architecture too where measured
//   gpuCaps            WebGPU subgroup min / max and WebGL       only on a preset with gpu_caps
//                      MAX_VERTEX_UNIFORM_VECTORS === the
//                      preset vendor's (GPU_FAMILY_CAPS)
//   hostGpu            not used (families, gpuCaps)              preset.chip === the host's GPU chip
//   screen             CSS == JS, window inside the available    hidden: the screen of the stored
//                      area, size === the pin, dpr 1             --screen-info, which is one of the preset's:
//                      (a profile made with 'none': the host's)  size, dpr, colour depth, menu bar, window
//                                                                inside, CSS size and resolution == JS,
//                                                                colour gamut p3.
//                                                                Shown: one of this computer's displays
//                                                                (size and dpr), menu bar, window inside.
//                                                                800x600 fails always.
//   launchArgs         the stored launch args really reached     same (--screen-info and --window-size)
//                      the browser process (hidden or visible)
//   canvasStable       REPORTED only (GPU-2D read-back wobbles)  ENFORCED (diff1b 0, sameUrl; noise off:
//                                                                decodedDiff 0). A kernel major with a measured
//                                                                first-read step (gate-rules.js, 158) must show
//                                                                exactly that step and be stable otherwise
//   audioStable        two renders equal                         same
//   voices             at least one local voice                  count readable and !== 67
//   fonts              Windows fonts present, no macOS-only      macOS fonts present, no Windows-only
//   languages          exactly the list written on the profile   same; and (new desktop profile) the browser's
//                                                                locale, default voice and form strings are
//                                                                the first language's
//   timezone           a zone of the proxy's country; Date       same
//                      offsets are that zone's (no country known:
//                      the first part is only reported)
//   noise + dedup      seeds present; canvas/audio SEEDS unique  seeds present; canvas HASH / audio VALUE
//                                                                AND seeds unique
import { assertHostOs, HOST_TRAITS, GATE_RULES, parseScreenInfoArg, parseScreenLayout, parseScreenPlace, macScreenMismatch, MAC_SRGB_PROFILE_ARG, MAC_SCROLLBAR_ARG, macUiLanguageArgs } from '../../platform/index.js';
import { zoneIsInCountry, offsetsOfZone } from './timezones.js';
import { DEVICE_MEMORY } from './hardware-presets.js';
import { NOISE_MODES, resolveNoiseFields, modeOfFields, noiseSeedChecks } from './noise-modes.js';

/** The noise seeds that must exist for a config-E new profile (clientRects is written but unproven). */
export const REQUIRED_NOISE_SEEDS = ['canvas_id', 'webgl_image_id', 'audio_id'];

const parsed = (v) => {
  try {
    return (typeof v === 'string' ? JSON.parse(v) : v) ?? {};
  } catch {
    return {};
  }
};

/** userAgentData values out of a probe: FINGERPRINT_PROBE keeps them as one JSON string (probe.uaData). */
export function uaDataOf(probe) {
  const v = parsed(probe?.uaData);
  return {
    platform: v.platform ?? null,
    platformVersion: v.platformVersion ?? null,
    architecture: v.architecture ?? null,
    bitness: v.bitness ?? null,
    fullVersion: (v.fullVersionList || []).find((e) => /chrom/i.test(e.brand))?.version ?? null,
  };
}

/** Every Chrome / Chromium version in userAgentData.fullVersionList. */
const chromeFullVersions = (probe) => (parsed(probe?.uaData).fullVersionList || []).filter((e) => /chrom/i.test(e.brand)).map((e) => e.version);

/** The WebGL unmasked renderer / vendor out of a probe (probe.webgl is a JSON string). null when unreadable. */
export const rendererOf = (probe) => parsed(probe?.webgl).renderer ?? null;
export const vendorOf = (probe) => parsed(probe?.webgl).vendor ?? null;

const majorOf = (v) => /(\d+)/.exec(String(v ?? ''))?.[1] ?? null;
/** Chrome major in the UA string. */
export const uaMajorOf = (probe) => /Chrome\/(\d+)/.exec(String(probe?.userAgent ?? ''))?.[1] ?? null;

/** '1920_1080' -> [1920, 1080]; anything else (e.g. 'none') -> null. */
export function parseResolution(res) {
  const m = /^(\d+)_(\d+)$/.exec(String(res ?? ''));
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Versions a NEW profile may run (rule 7): the kernel list entries with a weight above 0. */
export function newProfileVersions(kernelSettings) {
  return (kernelSettings?.versions ?? []).filter((v) => v.weight > 0).map((v) => String(v.version));
}

const j = (v) => JSON.stringify(v ?? null);

/**
 * Is the canvas read-back of the gate probe the one a browser of this kernel major gives?
 * @param {object} gate            the gate probe's canvas* values
 * @param {{bytes:number, maxDelta:number}|null} shift the major's measured first-read step (GATE_RULES
 *                                 canvasReadShift); null: every read must be the same
 */
function canvasReadsStable(gate, shift) {
  if (!shift) return gate.canvasDiff1b === 0 && gate.canvasSameUrl === true;
  // The step is exactly the measured one; the export of a read canvas then differs from a never-read one; and
  // canvases with the same history must agree in every byte.
  return gate.canvasDiff1b === shift.bytes && gate.canvasDiffMax1b === shift.maxDelta && gate.canvasSameUrl === false &&
    gate.canvasSettledDiff === 0 && gate.canvasTwinDiff === 0 && gate.canvasTwinSameUrl === true && gate.canvasFreshSameUrl === true;
}

/**
 * Check one probed profile against its intended machine. Pure (does NOT mutate `seen`): the caller adds
 * a PASSING profile's identity to `seen` itself (addSeen), so a failed-and-deleted profile never
 * reserves a value.
 *
 * @param {object} args
 * @param {'windows'|'mac'} args.os       host OS (detectHostOs)
 * @param {object} args.probe             FINGERPRINT_PROBE output
 * @param {object} args.gate              GATE_PROBE output
 * @param {string|null} args.kernel       Chrome version the browser process runs (CDP Browser.getVersion)
 * @param {object|null} [args.seeds]      the four noise seeds read from the browser process (Windows)
 * @param {{scaleFactor:string|null, windowSize:string|null}|null} [args.switches] launch switches found on
 *                                        the browser process (readBrowserProcess)
 * @param {object} args.preset            the intended machine (hardware-presets.js)
 * @param {string|number} args.chromeVersion the version the profile was created with
 * @param {string[]} args.allowedVersions versions rule 7 allows for new profiles (newProfileVersions)
 * @param {string[]} args.languages       the languages written on the profile
 * @param {string|null} [args.country]    country of the proxy's exit IP (ISO-3166 alpha-2)
 * @param {{canvas:Set, audio:Set}} [args.seen]  identities already taken by PASSED profiles
 * @param {boolean} [args.headless]       the browser was opened hidden (default true)
 * @param {'middle'|'batch'|'clean'} [args.noiseMode] the noise mode the profile was created with (noise-modes.js);
 *                                        wins over `noise`. middle: canvas_id + audio_id present, webgl_image_id +
 *                                        client_rects_id absent; batch: canvas, webgl_image, audio present; clean: no seed check
 * @param {{canvas:string, webgl_image:string, client_rects:string, audio?:string}} [args.noiseFields] the noise fields the profile
 *                                        was created with ('0'/'1'; absent = the host default); wins over noiseMode and noise.
 *                                        Any of the 8 combinations of canvas / webgl_image / client_rects is judged per field.
 * @param {boolean} [args.noise]          legacy: true = batch, false = clean (default true); used when noiseMode is absent
 * @param {string}  [args.screenResolution] the screen_resolution the profile was created with
 * @param {string[]|null} [args.launchArgs] the launch args stored on the profile
 * @param {{width:number, height:number, dpr:number}|null} [args.hostScreen] host screen, for a 'none' profile
 * @param {string|null} [args.hostChip]   the host's GPU chip (macOS: hostGpu)
 * @param {{width:number, height:number, dpr:number}[]|null} [args.hostDisplays] the host's displays (macOS, shown window)
 * @param {{monitors:object[], classicScrollbars:boolean}|null} [args.hostLayout] the host's monitors (macOS
 *                                        hostMonitors): a NEW profile of a desktop Mac must declare ONE screen,
 *                                        completed from them; null: not asked (a rebuild, a profile made before);
 *                                        {unreadable: reason} where they were needed and could not be read: the check
 *                                        then fails
 * @returns {{ok:boolean, fails:string[], checks:{id:string, ok:boolean, enforced:boolean, detail:string}[]}}
 *   fails: one short string per ENFORCED check that failed (empty on pass). checks: every check that
 *   ran, enforced or only reported, with what was seen.
 */
export function verifyProfile({
  os, probe, gate, kernel, seeds, switches, preset, chromeVersion, allowedVersions, languages, country, seen,
  headless = true, noise: noiseFlag, noiseMode, noiseFields: noiseFieldsArg, screenResolution, launchArgs, hostScreen, hostChip, hostDisplays, hostLayout,
}) {
  assertHostOs(os);
  if (noiseMode !== undefined && noiseMode !== null && !NOISE_MODES.includes(noiseMode)) throw new Error(`unknown noise mode ${JSON.stringify(noiseMode)} (use ${NOISE_MODES.join(', ')})`);
  const noiseSet = resolveNoiseFields({ noiseFields: noiseFieldsArg, noiseMode, noise: noiseFlag }, os);
  const mode = modeOfFields(noiseSet);
  if (mode === 'middle' && !HOST_TRAITS[os].middleNoise) {
    const err = new Error("noise mode 'middle' cannot be judged on Windows: it was measured on macOS only and the Windows gate has no rules for it");
    err.code = 'MIDDLE_REFUSED';
    throw err;
  }
  if (mode === null && !HOST_TRAITS[os].cleanNoise) {
    const err = new Error('this noise combination cannot be judged on Windows: only the measured modes have Windows rules (use batch)');
    err.code = 'NOISE_REFUSED';
    throw err;
  }
  const noise = noiseSet.canvas === '1'; // canvas noise is on
  const rules = GATE_RULES[os];
  const isObject = (v) => v !== null && typeof v === 'object';
  if (!isObject(probe) || !isObject(gate)) {
    return { ok: false, fails: ['noMeasurement(the probe returned no data)'], checks: [] };
  }
  const checks = [];
  const check = (id, ok, detail, enforced = true) => checks.push({ id, ok: Boolean(ok), enforced, detail });
  const ua = uaDataOf(probe);

  // ---- identity of the browser and the machine ------------------------------------------------
  const want = String(chromeVersion ?? '');
  const allowed = (allowedVersions ?? []).map(String);
  const got = { kernel: majorOf(kernel), ua: uaMajorOf(probe), uaCh: majorOf(ua.fullVersion) };
  const build = String(kernel ?? '');
  const fullVersions = chromeFullVersions(probe);
  const buildOk = !rules.fullBuild ||
    (fullVersions.length > 0 && fullVersions.every((v) => v === build) && gate.uaFullVersion === build);
  check('version', allowed.includes(want) && got.kernel === want && got.ua === want && got.uaCh === want && buildOk,
    `version kernel=${got.kernel} ua=${got.ua} uaCH=${got.uaCh} created=${want || null} allowed=${allowed.join('/') || 'none'}` +
    (rules.fullBuild ? ` build kernel=${build || null} fullVersionList=${fullVersions.join('/') || null} uaFullVersion=${gate.uaFullVersion ?? null}` : ''));

  check('arch', ua.architecture === rules.arch, `arch=${j(ua.architecture)}!=${rules.arch}`);
  check('bitness', ua.bitness === rules.bitness, `bitness=${j(ua.bitness)}!=${rules.bitness}`);
  check('osIdentity',
    ua.platform === rules.uaPlatform && gate.navigatorPlatform === rules.navigatorPlatform && rules.uaOsToken.test(String(gate.uaOsToken ?? '')),
    `os=${j(ua.platform)}/${j(gate.navigatorPlatform)}/${j(gate.uaOsToken)} is not ${rules.uaPlatform}`);
  check('osVersion', rules.osVersion(ua.platformVersion, preset), `${rules.uaPlatform} platformVersion=${j(ua.platformVersion)}`);

  // ---- one machine: cores, memory, GPU (WebGL and WebGPU) --------------------------------------
  check('cores', Number(probe.hardwareConcurrency) === Number(preset?.hardware_concurrency),
    `cores=${probe.hardwareConcurrency}!=${preset?.hardware_concurrency}`);
  // No preset value (a rebuild whose card is in no table): 8, as before; a source with another value is excused there.
  const wantMemory = Number(preset?.device_memory ?? DEVICE_MEMORY);
  check('memory', Number(probe.deviceMemory) === wantMemory, `deviceMemory=${probe.deviceMemory}!=${wantMemory}`);
  check('renderer', rules.renderer(rendererOf(probe), preset), `renderer=${j(rendererOf(probe))}!=${j(rules.rendererWanted(preset))}`);
  const wantGlVendor = preset?.webgl_config?.unmasked_vendor ?? null;
  check('glVendor', vendorOf(probe) === wantGlVendor, `webglVendor=${j(vendorOf(probe))}!=${j(wantGlVendor)}`);
  // gpu_arch is set only on presets whose WebGPU architecture was measured; then it must match too.
  const archOk = !preset?.gpu_arch || gate.webgpuArch === preset.gpu_arch;
  check('webgpu', gate.webgpuAdapter === true && archOk && String(gate.webgpuVendor ?? '').toLowerCase() === preset?.gpu_vendor,
    `webgpu=${j(gate.webgpuVendor)}/${j(gate.webgpuArch)} adapter=${gate.webgpuAdapter}!=${preset?.gpu_vendor}/${preset?.gpu_arch ?? '*'}`);

  // What the GPU can do must belong to the claimed card's vendor too: AdsPower replaces only the WebGPU label, so on
  // a host whose real adapter is another vendor's the subgroup sizes and the WebGL vertex-uniform maximum give it away.
  const caps = preset?.gpu_caps ?? null;
  if (caps || rules.gpuCapsRequired) {
    const capsOk = Boolean(caps) &&
      gate.webgpuSubgroupMin === caps.subgroup_min && gate.webgpuSubgroupMax === caps.subgroup_max &&
      gate.webglMaxVertexUniformVectors === caps.webgl_max_vertex_uniform_vectors;
    check('gpuCaps', capsOk, caps
      ? `gpuCaps subgroup=${j(gate.webgpuSubgroupMin)}/${j(gate.webgpuSubgroupMax)} webglVertexUniforms=${j(gate.webglMaxVertexUniformVectors)}` +
        ` != ${preset.gpu_vendor} ${caps.subgroup_min}/${caps.subgroup_max} ${caps.webgl_max_vertex_uniform_vectors}`
      : `gpuCaps: preset ${preset?.key ?? '?'} has no capability reference, cannot be checked`);
  }

  // The preset must be this computer's own chip: AdsPower replaces the GPU label, never the GPU.
  if (rules.hostChipRequired) {
    check('hostGpu', Boolean(hostChip) && preset?.chip === hostChip,
      `hostGpu: preset chip ${j(preset?.chip)}, host chip ${hostChip ? j(hostChip) : 'unknown, cannot be checked'}`);
  }

  // ---- screen ----------------------------------------------------------------------------------
  const pin = parseResolution(screenResolution);
  // Where the host stores the screen in the launch args (--screen-info), it applies to a hidden browser.
  const stored = rules.storedScreen && headless ? parseScreenInfoArg(launchArgs) : null;
  const [maxW, maxH] = rules.windowLimit(gate);
  const fits = (headless && !rules.windowFitsWhenHidden) ||
    (gate.outerW > 0 && gate.outerH > 0 && gate.outerW <= maxW && gate.outerH <= maxH);
  const size = pin ?? (stored ? [stored.width, stored.height] : hostScreen ? [hostScreen.width, hostScreen.height] : null);
  const sizeRequired = rules.screenSizeRequired && (headless || !rules.storedScreen);
  const fromHost = rules.shownScreenFromHost && !headless;
  const onDisplay = Boolean(hostDisplays?.some((d) => d.width === gate.screenW && d.height === gate.screenH && d.dpr === Number(gate.dpr)));
  const sizeOk = fromHost ? onDisplay : size === null ? !sizeRequired : (gate.screenW === size[0] && gate.screenH === size[1]);
  const wantDpr = pin ? rules.pinnedDpr : (stored?.dpr ?? hostScreen?.dpr ?? null);
  const dprOk = wantDpr === null || Number(gate.dpr) === wantDpr;
  const menuBarOk = !rules.menuBarWhenShown || (headless && !rules.storedScreen) || Number(gate.availTop) > 0;
  const sameSize = (s) => s.width === gate.screenW && s.height === gate.screenH && s.dpr === Number(gate.dpr);
  // A desktop Mac whose new profiles declare one screen: what the computer knows of a monitor of that size counts.
  const declared = rules.storedScreen ? parseScreenLayout(launchArgs) : null;
  const wantLayout = rules.hostLayoutRequired && preset?.form === 'desktop' && hostLayout?.monitors?.length && hostLayout.monitors.every((m) => m.dpr === 1) ? hostLayout : null;
  const place = rules.storedScreen ? parseScreenPlace(launchArgs) : null;
  const monitor = wantLayout && stored ? wantLayout.monitors.find(sameSize) : null;
  const presetOk = !rules.screenFromPreset || !headless || Boolean(monitor) || Boolean(preset?.screens?.some(sameSize));
  const depthOk = !stored?.colorDepth || gate.colorDepth === stored.colorDepth;
  const cssDprOk = !rules.cssDprRequired || gate.cssDprMatch === true;
  // The gamut is the screen's: P3, except where the preset's screen says it is not (an sRGB monitor). A rebuild's
  // screen comes from the bundle and does not say: then the stored colour profile does.
  const matched = monitor ?? preset?.screens?.find(sameSize);
  const wantP3 = matched?.p3 ?? !launchArgs?.includes(MAC_SRGB_PROFILE_ARG);
  const gamutOk = !rules.p3Required || !headless || gate.colorGamutP3 === wantP3;
  const notDefault = !rules.headlessDefaultRejected || !(gate.screenW === 800 && gate.screenH === 600);
  // Hidden and shown are one machine (part of the screen check).
  // For a profile that declares several screens or scrollbars, and for every new profile of a desktop Mac.
  let one = null;
  const scrollbarsStored = Boolean(launchArgs?.includes(MAC_SCROLLBAR_ARG));
  if (rules.hostLayoutRequired && (wantLayout || (declared && (declared.length > 1 || scrollbarsStored)))) {
    const window = place && { ...parseScreenInfoArg(launchArgs), ...place };
    const page = { isExtended: gate.isExtended, scrollbars: Number.isFinite(gate.scrollbar) ? gate.scrollbar > 0 : null,
      screen: `${gate.screenW}x${gate.screenH}`, availLeft: gate.availLeft, availTop: gate.availTop, avail: `${gate.availW}x${gate.availH}` };
    const want = window && { isExtended: window.screens > 1, scrollbars: scrollbarsStored,
      screen: `${window.width}x${window.height}`, availLeft: window.availLeft, availTop: window.availTop, avail: `${window.availWidth}x${window.availHeight}` };
    // A shown window follows the computer, and the person's Dock may have moved since: the reserved sizes are not held then.
    // A declared size this computer does not have cannot be what a shown window reports, and a computer with several
    // monitors shows them all to a profile that declares one: those differences are known, not failures.
    const elsewhere = !headless && Boolean(window) && !hostDisplays?.some((d) => d.width === window.width && d.height === window.height);
    const more = !headless && window?.screens === 1 && hostDisplays?.length > 1;
    if (want && more) want.isExtended = true;
    const keys = want ? Object.keys(want).filter((k) => headless || !['avail', 'availLeft', 'availTop', ...(elsewhere || more ? ['screen'] : [])].includes(k)) : [];
    const accepted = more ? `shown on ${hostDisplays.length} monitors a one-screen profile reports them: isExtended true, the screen of any of them (declared ${window.width}x${window.height})` : null;
    const missing = !wantLayout ? [] : [
      declared ? macScreenMismatch(launchArgs.find((a) => a.startsWith('--screen-info=')), wantLayout, preset) : 'no --screen-info stored',
      scrollbarsStored === wantLayout.classicScrollbars ? null : `scrollbar switch stored=${scrollbarsStored}, this computer shows scrollbars=${wantLayout.classicScrollbars}`,
    ].filter(Boolean);
    const off = keys.filter((k) => page[k] !== want[k]);
    const said = [...off.map((k) => `${k}=${j(page[k])}!=${j(want[k])}`), ...missing].join('; ');
    one = { ok: Boolean(want) && !said, detail: ` oneMachine(${headless ? 'hidden' : 'shown'}): ${said || (want ? accepted ?? 'as declared' : 'no --screen-info stored')}` };
  }
  // A new desktop profile on a computer whose monitors cannot be compared (a scale other than 1): one screen of the
  // machine's list all the same, at scale 1, with one of its Docks, and hidden the page must show exactly that.
  if (rules.hostLayoutRequired && preset?.form === 'desktop' && hostLayout && !hostLayout.unreadable && !wantLayout) {
    const block = declared?.length === 1 ? declared[0] : null;
    const screen = block && preset.screens?.find((s) => s.share > 0 && s.width === block.width && s.height === block.height && s.dpr === block.dpr);
    const wrong = [
      screen ? null : `declares ${declared?.length ?? 'no readable'} screens${block ? ` of ${block.width}x${block.height} at scale ${block.dpr}` : ''}, a new profile declares one of this machine's screens`,
      screen && !(screen.docks ?? [0]).includes(block.bottom) ? `a Dock of ${block.bottom} is not one of this screen's` : null,
    ];
    if (screen && headless) {
      const want = { isExtended: false, availLeft: 0, availTop: block.top, availW: block.width, availH: block.height - block.top - block.bottom };
      wrong.push(...Object.entries(want).filter(([k, v]) => gate[k] !== v).map(([k, v]) => `${k}=${j(gate[k])}!=${j(v)}`));
    }
    const said = wrong.filter(Boolean).join('; ');
    one = { ok: !said && one?.ok !== false, detail: `${one?.detail ?? ''} oneScreen: ${said || "one screen of the list; this computer's monitors cannot be compared with it"}` };
  }
  // The computer's monitors were needed and could not be read: nothing about the layout can be confirmed.
  if (rules.hostLayoutRequired && preset?.form === 'desktop' && hostLayout?.unreadable) {
    one = { ok: false, detail: ` oneMachine: this computer's monitors could not be read (${hostLayout.unreadable}), cannot be checked` };
  }
  check('screen', gate.cssScreenMatch === true && fits && sizeOk && dprOk && menuBarOk && presetOk && depthOk && cssDprOk && gamutOk && notDefault && one?.ok !== false,
    `screen=${gate.screenW}x${gate.screenH} dpr=${gate.dpr} css=${gate.cssScreenMatch} outer=${gate.outerW}x${gate.outerH} avail=${gate.availW}x${gate.availH} availTop=${gate.availTop}` +
    (rules.cssDprRequired ? ` cssDpr=${gate.cssDprMatch} colorDepth=${gate.colorDepth} p3=${gate.colorGamutP3} wantP3=${wantP3} presetScreen=${presetOk}` : '') +
    (fromHost
      ? ` expected=a display of this computer: ${hostDisplays?.length ? hostDisplays.map((d) => `${d.width}x${d.height}@${d.dpr}`).join('/') : 'unknown, cannot be checked'}`
      : ` expected=${size ? size.join('x') : sizeRequired ? 'unknown, cannot be checked' : 'any'} dpr=${wantDpr ?? 'any'}`) + (one?.detail ?? ''));
  if (rules.launchArgsRequired && (pin || rules.launchArgsAlways)) {
    // The page alone cannot prove the args are stored (Windows hidden: dpr 1 whatever they are).
    const arg = (name) => launchArgs?.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
    const stored = (rules.storedLaunchSwitches ?? []).filter(([name]) => arg(name) !== null);
    const rows = [...rules.launchSwitches, ...stored].map(([name, key, label]) => ({ label, want: arg(name), got: switches?.[key] ?? null }));
    // The UI language (two arguments, one dash): a new profile that must declare the computer's monitors must also
    // store it for its first language; a stored one must reach the process and, hidden, be the language AdsPower set.
    const after = (list) => (list?.includes('-AppleLanguages') ? list[list.indexOf('-AppleLanguages') + 1] ?? null : null);
    const apple = after(launchArgs);
    const wantApple = wantLayout ? after(macUiLanguageArgs(languages?.[0])) : null;
    const notRequired = wantLayout && !wantApple ? `; -AppleLanguages not required: the first language ${j(languages?.[0] ?? null)} was never measured` : '';
    const wrong = [
      wantApple && apple !== wantApple ? `stored -AppleLanguages=${j(apple)}, expected ${wantApple}` : null,
      apple && switches?.appleLanguages !== apple ? `-AppleLanguages on the process=${j(switches?.appleLanguages ?? null)}, stored ${apple}` : null,
      apple && headless && apple !== `(${switches?.lang})` ? `-AppleLanguages ${apple} is not the browser's --lang=${j(switches?.lang ?? null)}` : null,
    ].filter(Boolean);
    check('launchArgs', rows.every((r) => r.want !== null && r.got === r.want) && !wrong.length,
      `launchArgs on the process: ${rows.map((r) => `${r.label}=${j(r.got)}`).join(' ')} stored=${launchArgs?.join(' ') ?? 'none'}${wrong.length ? `; ${wrong.join('; ')}` : ''}${notRequired}`);
  }

  // ---- canvas read-back and audio stability -----------------------------------------------------
  // By the major the browser RUNS: some kernels step once between the first and the later reads, as Chrome does.
  const shift = rules.canvasReadShift?.[got.kernel] ?? null;
  check('canvasStable', canvasReadsStable(gate, shift) && (noise || gate.canvasDecodedDiff === 0),
    `canvasInstability(diff1b=${gate.canvasDiff1b},sameUrl=${gate.canvasSameUrl},decodedDiff=${gate.canvasDecodedDiff})` +
    (shift ? ` Chrome ${got.kernel} steps ${shift.bytes}/${shift.maxDelta} once: maxDelta=${gate.canvasDiffMax1b} settled=${gate.canvasSettledDiff} twin=${gate.canvasTwinDiff}/${gate.canvasTwinSameUrl} fresh=${gate.canvasFreshSameUrl}` : ''),
    rules.canvasStableEnforced);
  check('audioStable', gate.audioDeterministic === true, `audioNonDeterministic(${gate.audioA1}/${gate.audioA2})`);

  // ---- voices, fonts and languages --------------------------------------------------------------
  check('voices', rules.voices(gate), `voices=${gate.voicesCount} local=${gate.voicesLocal} (replaced list)`);
  const own = rules.ownFonts(gate);
  const foreign = rules.foreignFonts(gate);
  check('fonts', Boolean(own) && !String(own).startsWith('ERR') && foreign === '', `fonts own=${j(own)} foreign=${j(foreign)}`);

  const seenLangs = String(probe.languages ?? '').split(',').filter(Boolean);
  const expected = languages ?? [];
  const stray = seenLangs.filter((l) => !expected.some((e) => e.toLowerCase() === l.toLowerCase()));
  // This computer's own language must not show (part of the languages check): the default voice, the default locale and
  // the strings the browser writes itself are those of a computer set to the profile's first language, hidden and shown.
  // Held where a new profile must declare this computer (as -AppleLanguages is).
  let ui = null;
  if (rules.uiExpectation && expected.length) {
    const first = expected[0];
    const expect = rules.uiExpectation(first);
    const primary = (tag) => String(tag ?? '').split('-')[0].toLowerCase();
    // The locale needs no measured value; the voice and the message do.
    const off = [
      primary(gate.uiLocale) === primary(first) ? null : `locale=${j(gate.uiLocale)} is not ${primary(first)}`,
      !expect || gate.voiceDefaultLang === expect.voice ? null : `defaultVoice=${j(gate.voiceDefaultLang)}!=${expect.voice}`,
      !expect || gate.requiredMessage === expect.requiredMessage ? null : `formMessage=${j(gate.requiredMessage)}!=${j(expect.requiredMessage)}`,
    ].filter(Boolean);
    const unmeasured = expect ? '' : ' (voice and form message of this first language were never measured, not checked)';
    const said = (off.join(' ') || (expect ? `locale=${gate.uiLocale} defaultVoice=${gate.voiceDefaultLang} as a computer set to ${first}` : `locale=${gate.uiLocale}`)) + unmeasured;
    ui = { ok: !(wantLayout && off.length), detail: ` uiLanguage(${headless ? 'hidden' : 'shown'}${wantLayout ? '' : ', reported only'}): ${said}` };
  }
  const listOk = expected.length > 0 && seenLangs.join(',') === expected.join(',');
  check('languages', listOk && ui?.ok !== false,
    (!expected.length
      ? `languages=${j(probe.languages)}: no expected list, cannot be checked`
      : `languages=${j(probe.languages)}${listOk ? '=' : '!='}${expected.join(',')}${stray.length ? ` stray: ${stray.join(',')}` : ''}`) + (ui?.detail ?? ''));
  // The zone must be one of the proxy's country and Date must agree with it. Without a country (explicit languages
  // only) the first part cannot be checked: reported. A country without known zones (a typo) fails.
  const offsets = offsetsOfZone(gate.timezone);
  check('timezoneOffset', offsets !== null && gate.tzOffsets === offsets,
    `timezone=${j(gate.timezone)} Date offsets=${j(gate.tzOffsets)}!=${offsets}`);
  const inCountry = zoneIsInCountry(gate.timezone, country);
  check('timezone', inCountry === true,
    inCountry === null ? `timezone=${j(gate.timezone)}: country ${j(country)} unknown, cannot be checked` : `timezone=${j(gate.timezone)} is not in ${country}`,
    Boolean(country));

  // ---- noise and "no two profiles are the same device" -----------------------------------------
  if (rules.seedsRequired) {
    // Per field, from what was really sent: an on field's seed must exist, an off field's must not (a seed that should
    // not exist means the setting was not applied). The measured modes keep their exact check sets (noiseSeedChecks).
    const { present, absent } = noiseSeedChecks(noiseSet);
    for (const { key, enforced } of present) check(`noise:${key}`, seeds?.[key] !== null && seeds?.[key] !== undefined, `noiseOff(${key})`, enforced);
    for (const key of absent) check(`noiseExtra:${key}`, seeds?.[key] === null || seeds?.[key] === undefined, `noiseOn(${key}) but ${mode ? `mode ${mode}` : 'its noise'} has it off`);
  }
  if (seen) {
    // Reported on every run, passing or not. An identity that could not be read cannot be told apart from
    // another device's. With canvas noise off every profile renders the same canvas, so only audio tells devices apart.
    const id = rules.identity({ probe, gate, seeds });
    const reasons = (key, Name, mustExist) => {
      const out = [];
      for (const [field, kind] of [[key, rules.identityName], [`${key}Seed`, 'Seed']]) {
        if (!(field in id)) continue;
        const value = id[field];
        if (value == null) { if (mustExist) out.push(`no${Name}${kind}`); } else if (seen[field]?.has(value)) out.push(`duplicate${Name}${kind}(${value})`);
      }
      return out;
    };
    for (const [key, Name] of [['canvas', 'Canvas'], ['audio', 'Audio']]) {
      if (key === 'canvas' && !noise) continue;
      const bad = reasons(key, Name, noise);
      // One entry per reason: the dashboard strips the value out of a detail that is exactly "duplicateX(value)".
      if (!bad.length) check(`dedup${Name}`, true, `${key} identity not used by an earlier profile of this run`);
      for (const reason of bad) check(`dedup${Name}`, false, reason);
    }
  }

  // What was measured, short, for the score dialog (public traits only: never seeds or identity values).
  const has = (v) => v !== null && v !== undefined && v !== '';
  const measuredValue = {
    version: `UA ${got.ua ?? '?'} · nhân ${got.kernel ?? '?'}`,
    arch: has(ua.architecture) ? `${ua.architecture} · ${ua.bitness ?? '?'} bit` : null,
    osIdentity: has(ua.platform) ? `${ua.platform} · ${gate.navigatorPlatform ?? '?'}` : null,
    osVersion: has(ua.platformVersion) ? `${ua.platformVersion}` : null,
    cores: has(probe.hardwareConcurrency) ? `${probe.hardwareConcurrency} nhân` : null,
    memory: has(probe.deviceMemory) ? `${probe.deviceMemory} GB` : null,
    renderer: rendererOf(probe),
    glVendor: vendorOf(probe),
    webgpu: has(gate.webgpuVendor) ? `${gate.webgpuVendor}${has(gate.webgpuArch) ? ` / ${gate.webgpuArch}` : ''}` : null,
    gpuCaps: has(gate.webgpuSubgroupMin) ? `subgroup ${gate.webgpuSubgroupMin}–${gate.webgpuSubgroupMax} · uniform ${gate.webglMaxVertexUniformVectors}` : null,
    screen: has(gate.screenW) ? `${gate.screenW}×${gate.screenH} · dpr ${gate.dpr}` : null,
    voices: has(gate.voicesCount) ? `${gate.voicesCount} giọng` : null,
    languages: has(probe.languages) ? String(probe.languages) : null,
    timezone: has(gate.timezone) ? `${gate.timezone}${country ? ` · ${country}` : ''}` : null,
  };
  for (const c of checks) if (has(measuredValue[c.id])) c.value = String(measuredValue[c.id]);

  const fails = checks.filter((c) => c.enforced && !c.ok).map((c) => c.detail);
  return { ok: fails.length === 0, fails, checks };
}

/** The identity a passed profile reserves in the batch: seeds on Windows; rendered values and seeds on macOS. */
export function identityOf({ os, probe, gate, seeds }) {
  assertHostOs(os);
  return GATE_RULES[os].identity({ probe, gate, seeds });
}

/** A fresh dedup set for a batch: { canvas:Set, audio:Set }. Add a PASSED profile with addSeen. */
export function newSeen() {
  return { canvas: new Set(), audio: new Set() };
}

/** Record a passed profile's identityOf() result so later profiles in the batch dedup against it. */
export function addSeen(seen, id) {
  for (const [key, value] of Object.entries(id ?? {})) {
    if (value != null) (seen[key] ??= new Set()).add(value);
  }
  return seen;
}
