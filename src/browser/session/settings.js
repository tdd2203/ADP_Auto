// Profile settings a rebuild must carry that a page cannot show (or not completely): screen, stored launch
// args, languages, WebRTC, voices, media devices, MAC address, device name. The API cannot read
// fingerprint_config back, so they are derived from what AdsPower launches the open browser with
// (ads.readBrowserProcess(id).launch, an allow-list without secrets). Pure functions only.
//
// Measured 2026-12-01/02 (TEST, Chrome 155, hidden, one profile per value):
//   field                where it shows                       value -> what is launched
//   screen_resolution    ScreenSize                           '1920_1080' -> "1920,1080"; 'none' -> absent
//   launch_args          the command line                     --force-device-scale-factor is there only when stored;
//                                                             --window-size alone is AdsPower's own (pinned screen)
//   language             Langs                                the list written, or AdsPower's by-IP list
//   webrtc               WebRTCAddress / WebRTCStun /         forward: both; proxy: address only; disabled: DisableWebRTC;
//                        DisableWebRTC / IP handling policy   omitted: policy disable_non_proxied_udp; local: none of them
//   speech_switch        TTSEngines                           '1' -> list; '0' -> absent
//   media_devices        MediaDevices / MediaDevicesMask      '0': neither; '1': devices; '2': mask with the counts
//   mac_address_config   MacAddress                           model 0: absent; 1 (drawn) and 2 (custom): the address
//   device_name_switch   DeviceName                           '0': absent; '1' (drawn) and '2' (custom): the name
//   webgpu_switch        WebGLFP file, --disable-features     '1' / omitted: GPUAdapterInfo; '0': WebGPU disabled; '2': neither
// webgpu_switch is part of webgl_config, which comes from the measurement: kept apart here, merged by rebuildFingerprint.
// A drawn MAC address / device name is rebuilt as a custom one, so the new profile shows the SAME value.
// "The computer's own" (MAC / device name / media devices / screen absent, noise off; not
// the voices, see below) is never written, only named as a
// gap: no profile may follow the real machine (owner), and a key AdsPower renamed would look the same as absent.
// The field is then left out, as before these settings were read.

/**
 * @param {object|null|undefined} launch   ads.readBrowserProcess(id).launch
 * @param {{scaleFactor:string|null, windowSize:string|null}|null} [switches]
 * @returns {{config:object, languages:string[]|null, launch_args:string[]|null, webgpu_switch:'0'|'1'|null, gaps:string[]}|null}
 *   null when nothing was read. config: fingerprint_config fields. languages / launch_args are written after the create.
 */
export function settingsFromLaunch(launch, switches = null) {
  if (!launch) return null;
  const config = {};
  const gaps = [];

  const screen = /^(\d+),(\d+)$/.exec(launch.screenSize ?? '');
  if (screen) config.screen_resolution = `${screen[1]}_${screen[2]}`;
  else gaps.push('screen_resolution (none in the launch data: AdsPower default, the screen follows the computer)');

  if (launch.webrtcDisabled) config.webrtc = 'disabled';
  else if (launch.webrtcStun) config.webrtc = 'forward';
  else if (launch.webrtcAddress) {
    config.webrtc = 'proxy';
    gaps.push('webrtc proxy / forward (concluded from a missing STUN address)');
  } else if (!launch.webrtcPolicy) {
    // 'local', or 'proxy' without a known exit IP. 'local' shows the real IP, so it is never guessed:
    // left out, AdsPower's default (UDP off) applies.
    gaps.push('webrtc mode (not identifiable: AdsPower default, UDP off)');
  }

  // '0' = the computer's voices, the decided value of new profiles. Concluded from an absent list only when other
  // values of the same file were there, so an unreadable or changed file cannot turn '1' into '0'.
  if (launch.speechReplaced) config.speech_switch = '1';
  else if (launch.macAddress || launch.deviceName) config.speech_switch = '0';
  else gaps.push('speech_switch (launch data too empty to conclude: AdsPower default)');

  if (launch.mediaMask) {
    const n = (kind) => Number(launch.mediaMask[kind] ?? 0);
    const counts = { audioinput_num: n('audioinput'), videoinput_num: n('videoinput'), audiooutput_num: n('audiooutput') };
    if (Object.values(counts).every((v) => v >= 1 && v <= 9)) {
      config.media_devices = '2';
      config.media_devices_num = Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, String(v)]));
    } else {
      config.media_devices = '1';
      gaps.push('media device counts (outside 1-9)');
    }
  } else if (launch.mediaDevices) {
    config.media_devices = '1';
  } else {
    gaps.push('media devices (none in the launch data: not set to the computer\'s own, AdsPower default)');
  }
  if (launch.mediaDevices || launch.mediaMask) gaps.push('media device labels (no writable field)');
  if (launch.webrtcAddress) gaps.push('webrtc local address (AdsPower derives it from the profile id)');

  if (launch.macAddress) config.mac_address_config = { model: '2', address: launch.macAddress };
  else gaps.push('MAC address (none in the launch data: not set to the computer\'s own, AdsPower default)');
  if (launch.deviceName) Object.assign(config, { device_name_switch: '2', device_name: launch.deviceName });
  else gaps.push('device name (none in the launch data: not set to the computer\'s own, AdsPower default)');

  // '2' shows the real machine's GPU, so it is never written back.
  const webgpuSwitch = { match: '1', disabled: '0' }[launch.webgpu] ?? null;
  if (launch.webgpu === 'real') gaps.push('webgpu (the source shows the computer\'s own GPU: not carried over, AdsPower default, follows WebGL)');
  else if (!webgpuSwitch) gaps.push('webgpu (not in the launch data: AdsPower default, follows WebGL)');

  let launchArgs = null;
  if (switches?.scaleFactor) {
    launchArgs = [`--force-device-scale-factor=${switches.scaleFactor}`];
    if (switches.windowSize) launchArgs.push(`--window-size=${switches.windowSize}`);
  }
  gaps.push('stored launch args other than the two screen switches, and a custom page language (not recognisable in the launch data)');
  return { config, languages: languageTags(launch.langs), launch_args: launchArgs, webgpu_switch: webgpuSwitch, gaps };
}

/** "vi-VN,vi,en" -> ['vi-VN','vi','en'], or null. */
function languageTags(list) {
  const tags = String(list ?? '').split(',').map((t) => t.trim()).filter(Boolean);
  return tags.length ? tags : null;
}

/** The list AdsPower makes by itself for a Vietnamese IP (language by IP): fr-FR / fr do not belong there. */
const INJECTED_LANGUAGES = 'vi-VN,vi,fr-FR,fr,en-US,en';
const CLEAN_LANGUAGES = ['vi-VN', 'vi', 'en-US', 'en'];

/**
 * What a rebuild writes for this bundle. Exactly INJECTED_LANGUAGES becomes CLEAN_LANGUAGES (owner, 2026-12-02:
 * drop the stray fr-FR) and the result says so (languagesCleaned); any other list, also one with fr-FR, is kept. Bundles without `settings` (made before they were read) give
 * the measured languages only; everything else keeps AdsPower's defaults and is named in `gaps`.
 * @returns {{config:object, languages:string[]|null, languagesCleaned:boolean, launch_args:string[]|null, webgpu_switch:'0'|'1'|null, gaps:string[]}}
 */
export function settingsForBundle(bundle) {
  const recorded = bundle?.settings?.languages ?? languageTags(bundle?.fingerprint?.measured?.languages);
  const languagesCleaned = recorded?.join(',') === INJECTED_LANGUAGES;
  const languages = languagesCleaned ? [...CLEAN_LANGUAGES] : recorded;
  const cleanedGap = languagesCleaned ? ['languages: the fr-FR and fr AdsPower injected on the source are not carried over (differs from the source on purpose)'] : [];
  if (bundle?.settings) {
    // Bundles of 2026-12-02 made before webgpu was read have settings without the key.
    const noWebgpu = 'webgpu_switch' in bundle.settings ? [] : ['webgpu (bundle made before it was read: AdsPower default, follows WebGL)'];
    return {
      ...bundle.settings, languages, languagesCleaned, webgpu_switch: bundle.settings.webgpu_switch ?? null,
      gaps: [...bundle.settings.gaps, ...noWebgpu, ...cleanedGap, ...(languages ? [] : ['languages (not read: AdsPower matches them by IP)'])],
    };
  }
  return {
    config: {},
    languages,
    languagesCleaned,
    launch_args: null,
    webgpu_switch: null,
    gaps: [...cleanedGap, 'bundle without launch settings (exported before they were read, or not measured): screen_resolution, launch_args, webrtc, ' +
      `speech_switch, media devices, webgpu, MAC address${languages ? '' : ', languages'} and device name are AdsPower defaults`],
  };
}

const NOISE_MODES = { canvas: 'canvas_id', webgl_image: 'webgl_image_id', audio: 'audio_id', client_rects: 'client_rects_id' };

/**
 * Noise modes for a profile rebuilt from these seeds ({} without seeds): '1' where the source has a seed. A null
 * seed means the source was launched without that noise (measured: audio 2026-11-15; canvas / webgl_image /
 * client_rects 2026-12-02, TEST, 155). Audio then is '0' (rule since 2026-11-15); the other three are left out, so
 * AdsPower's default (noise) applies: off would show the real machine's hash. noiseGaps names them.
 */
export function noiseModesForSeeds(seeds) {
  return Object.fromEntries(Object.entries(NOISE_MODES)
    .filter(([mode, id]) => seeds && id in seeds && (mode === 'audio' || seeds[id] !== null))
    .map(([mode, id]) => [mode, seeds[id] === null ? '0' : '1']));
}

/** Gaps for the noises the source was launched without and a rebuild turns on (see noiseModesForSeeds). */
export function noiseGaps(seeds) {
  return Object.entries(NOISE_MODES)
    .filter(([mode, id]) => mode !== 'audio' && seeds && seeds[id] === null)
    .map(([mode]) => `${mode} noise is off on the source and on in the rebuilt profile`);
}
