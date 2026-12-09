// Extra in-page measurements for the verify gate (fingerprint-verify.js). Kept apart from
// FINGERPRINT_PROBE on purpose: that probe's keys are compared field-by-field between a source and a
// rebuilt profile (src/browser/session, src/ui/fidelity.js), and several values here are not stable identities
// (canvas read-back wobble on Windows), so they must not enter that comparison.
//
// Every check comes from the reference batch script's CDP probe (canvas determinism, audio determinism,
// CSS-vs-JS screen, WebGPU adapter, SpeechVoices count) plus two the reference only described in prose
// (toDataURL-vs-getImageData `decodedDiff`, OS marker fonts). Needs a secure context: run it on
// http://localhost:<port>/ (see probe-server.js), not about:blank.

async function gateProbe() {
  const safe = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      return 'ERR: ' + (e && e.message);
    }
  };
  const out = {};
  out.secureContext = window.isSecureContext;

  // ---- canvas determinism (reference draw, 200x40) -------------------------------------------
  const draw = (ctx) => {
    ctx.fillStyle = '#f60'; ctx.fillRect(10, 1, 62, 20);
    ctx.fillStyle = '#069'; ctx.font = '14px Arial';
    ctx.fillText('Cwm fjordbank glyphs 123', 2, 15);
    ctx.fillStyle = 'rgba(102, 204, 0, 0.7)';
    ctx.fillText('Cwm fjordbank glyphs 123', 4, 17);
  };
  const canvas = await safe(async () => {
    const c1 = document.createElement('canvas'); c1.width = 200; c1.height = 40;
    const ctx1 = c1.getContext('2d'); draw(ctx1);
    const a = ctx1.getImageData(0, 0, 200, 40).data;
    const b = ctx1.getImageData(0, 0, 200, 40).data;
    let diff1b = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff1b++;
    const url1 = c1.toDataURL();
    const c2 = document.createElement('canvas'); c2.width = 200; c2.height = 40;
    draw(c2.getContext('2d'));
    const sameUrl = url1 === c2.toDataURL();
    // decodedDiff: decode toDataURL back onto a canvas and compare with getImageData of the original.
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('decode failed')); img.src = url1; });
    const c3 = document.createElement('canvas'); c3.width = 200; c3.height = 40;
    const ctx3 = c3.getContext('2d'); ctx3.drawImage(img, 0, 0);
    const d = ctx3.getImageData(0, 0, 200, 40).data;
    let decodedDiff = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== d[i]) decodedDiff++;
    // Read history: some kernels return another raster on the FIRST read of a canvas than on the later ones
    // (Chrome 158, installed Chrome as well). These compare like with like, after everything above, so the
    // three values above are what they always were. The gate reads them only for a major with a measured
    // first-read step (gate-rules.js canvasReadShift).
    let diffMax1b = 0;
    for (let i = 0; i < a.length; i++) diffMax1b = Math.max(diffMax1b, Math.abs(a[i] - b[i]));
    const later = ctx1.getImageData(0, 0, 200, 40).data;
    let settledDiff = 0;
    for (let i = 0; i < b.length; i++) if (b[i] !== later[i]) settledDiff++;
    // A twin of c1: same drawing, same two reads, then the same export.
    const t = document.createElement('canvas'); t.width = 200; t.height = 40;
    const ctxT = t.getContext('2d'); draw(ctxT);
    const ta = ctxT.getImageData(0, 0, 200, 40).data;
    const tb = ctxT.getImageData(0, 0, 200, 40).data;
    let twinDiff = 0;
    for (let i = 0; i < a.length; i++) { if (a[i] !== ta[i]) twinDiff++; if (b[i] !== tb[i]) twinDiff++; }
    const twinSameUrl = t.toDataURL() === url1;
    // Two canvases that were never read export the same picture.
    const f = document.createElement('canvas'); f.width = 200; f.height = 40;
    draw(f.getContext('2d'));
    const freshSameUrl = f.toDataURL() === c2.toDataURL();
    return { diff1b, sameUrl, decodedDiff, diffMax1b, settledDiff, twinDiff, twinSameUrl, freshSameUrl };
  });
  out.canvasDiff1b = canvas?.diff1b ?? null;
  out.canvasSameUrl = canvas?.sameUrl ?? null;
  out.canvasDecodedDiff = canvas?.decodedDiff ?? null;
  out.canvasDiffMax1b = canvas?.diffMax1b ?? null;
  out.canvasSettledDiff = canvas?.settledDiff ?? null;
  out.canvasTwinDiff = canvas?.twinDiff ?? null;
  out.canvasTwinSameUrl = canvas?.twinSameUrl ?? null;
  out.canvasFreshSameUrl = canvas?.freshSameUrl ?? null;
  out.canvasError = typeof canvas === 'string' ? canvas : null;

  // ---- audio determinism: the same offline render twice must give the same sum ---------------
  const runAudio = async () => {
    const oac = new OfflineAudioContext(1, 5000, 44100);
    const osc = oac.createOscillator(); osc.type = 'triangle'; osc.frequency.value = 10000;
    const comp = oac.createDynamicsCompressor();
    osc.connect(comp); comp.connect(oac.destination); osc.start(0);
    const buf = await oac.startRendering();
    const ch = buf.getChannelData(0);
    let sum = 0;
    for (let i = 4500; i < 5000; i++) sum += Math.abs(ch[i]);
    return sum;
  };
  const a1 = await safe(runAudio);
  const a2 = await safe(runAudio);
  out.audioA1 = typeof a1 === 'number' ? a1.toFixed(10) : String(a1);
  out.audioA2 = typeof a2 === 'number' ? a2.toFixed(10) : String(a2);
  out.audioDeterministic = typeof a1 === 'number' && a1 === a2;

  // ---- screen geometry: CSS media query vs JS, and the OS-reserved areas ----------------------
  out.screenW = screen.width;
  out.screenH = screen.height;
  out.availW = screen.availWidth;
  out.availH = screen.availHeight;
  out.availTop = screen.availTop ?? null;
  out.availLeft = screen.availLeft ?? null;
  out.isExtended = screen.isExtended ?? null;
  out.scrollbar = (() => {
    const box = document.createElement('div');
    box.style.cssText = 'width:100px;height:100px;overflow:scroll';
    (document.body || document.documentElement).appendChild(box);
    const width = box.offsetWidth - box.clientWidth;
    box.remove();
    return width;
  })();
  out.outerW = outerWidth;
  out.outerH = outerHeight;
  out.dpr = devicePixelRatio;
  out.cssDprMatch = window.matchMedia(`(resolution: ${devicePixelRatio}dppx)`).matches;
  out.colorDepth = screen.colorDepth;
  out.colorGamutP3 = window.matchMedia('(color-gamut: p3)').matches;
  out.uaFullVersion = await (async () => {
    try {
      return (await navigator.userAgentData.getHighEntropyValues(['uaFullVersion'])).uaFullVersion ?? null;
    } catch {
      return null;
    }
  })();
  out.cssScreenMatch =
    window.matchMedia(`(device-width: ${screen.width}px)`).matches &&
    window.matchMedia(`(device-height: ${screen.height}px)`).matches;

  // ---- WebGPU adapter vs the WebGL renderer ----------------------------------------------------
  const gpu = await safe(async () => {
    if (!navigator.gpu) return { present: false };
    const ad = await navigator.gpu.requestAdapter();
    if (!ad) return { present: true, adapter: false };
    const info = ad.info || (ad.requestAdapterInfo ? await ad.requestAdapterInfo() : null);
    const limits = {};
    for (const k in ad.limits) if (typeof ad.limits[k] !== 'function') limits[k] = ad.limits[k];
    return {
      present: true, adapter: true, vendor: info?.vendor ?? null, arch: info?.architecture ?? null,
      subgroupMin: info?.subgroupMinSize ?? null, subgroupMax: info?.subgroupMaxSize ?? null,
      features: [...ad.features].sort().join(','),
      limits: JSON.stringify(Object.fromEntries(Object.keys(limits).sort().map((k) => [k, limits[k]]))),
    };
  });
  const gpuOk = gpu !== null && typeof gpu === 'object';
  out.webgpuPresent = gpuOk ? Boolean(gpu.present) : null;
  out.webgpuAdapter = gpuOk ? Boolean(gpu.adapter) : null;
  out.webgpuVendor = gpuOk ? (gpu.vendor ?? null) : null;
  out.webgpuArch = gpuOk ? (gpu.arch ?? null) : null;
  // What the adapter can do, beyond its label (gpu-surface-probe.js measures the full surface). The gate checks the
  // subgroup sizes and the WebGL vertex-uniform maximum (gpuCaps); features, limits and extension lists are only kept in
  // the report: they were the same for every preset and the real Chrome on this host (2026-12-02).
  out.webgpuSubgroupMin = gpuOk ? (gpu.subgroupMin ?? null) : null;
  out.webgpuSubgroupMax = gpuOk ? (gpu.subgroupMax ?? null) : null;
  out.webgpuFeatures = gpuOk ? (gpu.features ?? null) : null;
  out.webgpuLimits = gpuOk ? (gpu.limits ?? null) : null;
  out.webgpuError = typeof gpu === 'string' ? gpu : null;
  out.webglMaxVertexUniformVectors = await safe(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    return gl ? gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS) : null;
  });
  out.webglExtensions = await safe(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    return gl ? (gl.getSupportedExtensions() || []).slice().sort().join(',') : null;
  });
  out.webgl2Extensions = await safe(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    return gl ? (gl.getSupportedExtensions() || []).slice().sort().join(',') : null;
  });
  out.webglVendorString = await safe(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
    return dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null;
  });

  // ---- SpeechVoices: count, how many are local, a sample of names ------------------------------
  const voices = await safe(async () => {
    let prev = -1;
    let v = speechSynthesis.getVoices();
    // The local voices can arrive after the network ones: the default voice is read once they are there.
    for (let i = 0; i < 12 && (v.length === 0 || v.length !== prev || !v.some((x) => x.localService)); i++) {
      prev = v.length;
      await new Promise((r) => setTimeout(r, 250));
      v = speechSynthesis.getVoices();
    }
    return {
      count: v.length,
      local: v.filter((x) => x.localService).length,
      sample: v.slice(0, 6).map((x) => x.name).join(' | '),
      first: (v.find((x) => x.default) ?? v[0])?.lang ?? null,
    };
  });
  out.voicesCount = voices?.count ?? null;
  out.voicesLocal = voices?.local ?? null;
  out.voicesSample = voices?.sample ?? null;
  // ---- the language of the browser itself (not navigator.languages): default voice, locale, form strings ----
  out.voiceDefaultLang = voices?.first ?? null;
  out.uiLocale = await safe(() => Intl.DateTimeFormat().resolvedOptions().locale);
  out.requiredMessage = await safe(() => {
    const input = document.createElement('input');
    input.required = true;
    return input.validationMessage;
  });

  // ---- media devices ---------------------------------------------------------------------------
  out.mediaDevices = await safe(async () => {
    const ds = await navigator.mediaDevices.enumerateDevices();
    const n = (k) => ds.filter((d) => d.kind === k).length;
    return `in=${n('audioinput')} out=${n('audiooutput')} video=${n('videoinput')}`;
  });

  // ---- OS marker fonts: a Windows profile must not show macOS-only fonts and vice versa ---------
  const fontsPresent = (list) => {
    const span = document.createElement('span');
    span.style.cssText = 'position:absolute;left:-9999px;top:0;font-size:72px';
    span.textContent = 'mmmmmmmmmmlli10';
    document.body.appendChild(span);
    const bases = ['monospace', 'serif', 'sans-serif'];
    const size = () => span.offsetWidth + 'x' + span.offsetHeight;
    const base = {};
    for (const b of bases) { span.style.fontFamily = b; base[b] = size(); }
    const present = list.filter((f) => bases.some((b) => { span.style.fontFamily = `'${f}',${b}`; return size() !== base[b]; }));
    span.remove();
    return present.join(',');
  };
  out.fontsWindowsOnly = await safe(() => fontsPresent(['Segoe UI', 'Calibri', 'Consolas', 'Cambria', 'MS Gothic']));
  out.fontsMacOnly = await safe(() => fontsPresent(['Menlo', 'Monaco', 'Helvetica Neue', 'PingFang SC', 'Apple Color Emoji']));

  // ---- OS identity strings, to cross-check against userAgentData -------------------------------
  out.navigatorPlatform = navigator.platform;
  out.uaOsToken = (navigator.userAgent.match(/\(([^)]+)\)/) || [])[1] ?? null;
  out.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // On the dates of timezones.js: the gate compares them with what the named zone really has.
  out.tzOffsets = [0, 6].map((m) => new Date(Date.UTC(2026, m, 15, 12)).getTimezoneOffset()).join('/');
  return out;
}

/** Expression for Runtime.evaluate. Resolves to a flat object of strings, numbers, booleans and nulls. */
export const GATE_PROBE = `(${gateProbe.toString()})()`;
