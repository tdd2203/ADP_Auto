// What a page can read about the GPU through WebGPU and WebGL, beyond the vendor / renderer label: adapter info,
// limits, features, preferred canvas format, WGSL language features (in the page AND in a worker, for the default,
// 'high-performance' and 'low-power' requests), and for WebGL1 / WebGL2 the unmasked strings, extension lists,
// implementation maxima, shader precision formats and line / point ranges.
//
// Measurement only: not part of FINGERPRINT_PROBE (whose keys are compared field-by-field between a source and a
// rebuilt profile) nor of GATE_PROBE. The gate uses the small summary gpuCapabilityOf() takes from this output.
// Needs a secure context (http://localhost, see probe-server.js); makes no request.

async function gpuSurfaceProbe() {
  const safe = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      return 'ERR: ' + (e && e.message);
    }
  };

  // ---- WebGPU, as a function that also runs inside a worker (no closure over page variables) -------
  async function webgpuSurface() {
    const g = (typeof navigator !== 'undefined' && navigator.gpu) || null;
    if (!g) return { present: false };
    const out = { present: true };
    try { out.preferredCanvasFormat = g.getPreferredCanvasFormat(); } catch (e) { out.preferredCanvasFormat = 'ERR: ' + e.message; }
    try { out.wgslLanguageFeatures = g.wgslLanguageFeatures ? [...g.wgslLanguageFeatures].sort() : null; } catch (e) { out.wgslLanguageFeatures = 'ERR: ' + e.message; }
    const INFO_KEYS = ['vendor', 'architecture', 'device', 'description', 'subgroupMinSize', 'subgroupMaxSize', 'isFallbackAdapter'];
    const requests = { default: undefined, highPerformance: { powerPreference: 'high-performance' }, lowPower: { powerPreference: 'low-power' } };
    out.adapters = {};
    for (const [name, opts] of Object.entries(requests)) {
      try {
        const ad = await g.requestAdapter(opts);
        if (!ad) { out.adapters[name] = { adapter: false }; continue; }
        const info = ad.info || (ad.requestAdapterInfo ? await ad.requestAdapterInfo() : {});
        const infoOut = {};
        for (const k of INFO_KEYS) if (info && info[k] !== undefined) infoOut[k] = info[k];
        // Any other field this Chrome exposes (getters on the prototype are found by for..in).
        for (const k in info) if (!(k in infoOut) && typeof info[k] !== 'function') infoOut[k] = info[k];
        const limits = {};
        for (const k in ad.limits) if (typeof ad.limits[k] !== 'function') limits[k] = ad.limits[k];
        const sortedLimits = Object.fromEntries(Object.keys(limits).sort().map((k) => [k, limits[k]]));
        out.adapters[name] = {
          adapter: true,
          info: infoOut,
          isFallbackAdapter: ad.isFallbackAdapter ?? info?.isFallbackAdapter ?? null,
          limits: sortedLimits,
          features: [...ad.features].sort(),
        };
      } catch (e) {
        out.adapters[name] = 'ERR: ' + e.message;
      }
    }
    return out;
  }

  const result = {};
  result.webgpuPage = await safe(webgpuSurface);
  result.webgpuWorker = await safe(() => new Promise((resolve) => {
    const src = `${webgpuSurface.toString()}\nwebgpuSurface().then((r) => postMessage(r), (e) => postMessage('ERR: ' + e.message));`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const w = new Worker(url);
    const t = setTimeout(() => { w.terminate(); URL.revokeObjectURL(url); resolve('ERR: worker timeout'); }, 20000);
    w.onmessage = (ev) => { clearTimeout(t); w.terminate(); URL.revokeObjectURL(url); resolve(ev.data); };
    w.onerror = (ev) => { clearTimeout(t); w.terminate(); URL.revokeObjectURL(url); resolve('ERR: ' + (ev.message || 'worker error')); };
  }));

  // ---- WebGL1 / WebGL2 ---------------------------------------------------------------------------
  const COMMON = [
    'MAX_TEXTURE_SIZE', 'MAX_CUBE_MAP_TEXTURE_SIZE', 'MAX_RENDERBUFFER_SIZE', 'MAX_VIEWPORT_DIMS',
    'MAX_TEXTURE_IMAGE_UNITS', 'MAX_VERTEX_TEXTURE_IMAGE_UNITS', 'MAX_COMBINED_TEXTURE_IMAGE_UNITS',
    'MAX_VERTEX_ATTRIBS', 'MAX_VERTEX_UNIFORM_VECTORS', 'MAX_FRAGMENT_UNIFORM_VECTORS', 'MAX_VARYING_VECTORS',
    'ALIASED_LINE_WIDTH_RANGE', 'ALIASED_POINT_SIZE_RANGE', 'SUBPIXEL_BITS',
    'RED_BITS', 'GREEN_BITS', 'BLUE_BITS', 'ALPHA_BITS', 'DEPTH_BITS', 'STENCIL_BITS', 'SAMPLES', 'SAMPLE_BUFFERS',
    'VERSION', 'SHADING_LANGUAGE_VERSION', 'VENDOR', 'RENDERER',
  ];
  const GL2 = [
    'MAX_3D_TEXTURE_SIZE', 'MAX_ARRAY_TEXTURE_LAYERS', 'MAX_SAMPLES', 'MAX_COLOR_ATTACHMENTS', 'MAX_DRAW_BUFFERS',
    'MAX_ELEMENT_INDEX', 'MAX_ELEMENTS_INDICES', 'MAX_ELEMENTS_VERTICES', 'MAX_SERVER_WAIT_TIMEOUT', 'MAX_TEXTURE_LOD_BIAS',
    'MAX_FRAGMENT_INPUT_COMPONENTS', 'MAX_VERTEX_OUTPUT_COMPONENTS', 'MAX_VARYING_COMPONENTS',
    'MAX_VERTEX_UNIFORM_COMPONENTS', 'MAX_FRAGMENT_UNIFORM_COMPONENTS',
    'MAX_VERTEX_UNIFORM_BLOCKS', 'MAX_FRAGMENT_UNIFORM_BLOCKS', 'MAX_COMBINED_UNIFORM_BLOCKS',
    'MAX_UNIFORM_BUFFER_BINDINGS', 'MAX_UNIFORM_BLOCK_SIZE', 'UNIFORM_BUFFER_OFFSET_ALIGNMENT',
    'MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS', 'MAX_COMBINED_FRAGMENT_UNIFORM_COMPONENTS',
    'MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS', 'MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS',
    'MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS', 'MIN_PROGRAM_TEXEL_OFFSET', 'MAX_PROGRAM_TEXEL_OFFSET',
  ];
  const plain = (v) => {
    if (v === null || v === undefined) return v ?? null;
    if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
    if (ArrayBuffer.isView(v)) return [...v];
    return String(v);
  };
  const webgl = (kind) => {
    const c = document.createElement('canvas');
    const gl = c.getContext(kind);
    if (!gl) return { context: false };
    const params = {};
    for (const n of kind === 'webgl2' ? [...COMMON, ...GL2] : COMMON) {
      params[n] = gl[n] === undefined ? 'no-enum' : plain(gl.getParameter(gl[n]));
    }
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    const precision = {};
    for (const shader of ['VERTEX_SHADER', 'FRAGMENT_SHADER']) {
      for (const type of ['LOW_FLOAT', 'MEDIUM_FLOAT', 'HIGH_FLOAT', 'LOW_INT', 'MEDIUM_INT', 'HIGH_INT']) {
        const f = gl.getShaderPrecisionFormat(gl[shader], gl[type]);
        precision[`${shader}.${type}`] = f ? `${f.rangeMin},${f.rangeMax},${f.precision}` : null;
      }
    }
    const db = gl.getExtension('WEBGL_draw_buffers');
    return {
      context: true,
      unmaskedVendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
      unmaskedRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
      extensions: (gl.getSupportedExtensions() || []).slice().sort(),
      params,
      maxAnisotropy: aniso ? gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : null,
      maxDrawBuffersExt: db ? gl.getParameter(db.MAX_DRAW_BUFFERS_WEBGL) : null,
      precision,
      contextAttributes: gl.getContextAttributes(),
    };
  };
  result.webgl1 = await safe(() => webgl('webgl'));
  result.webgl2 = await safe(() => webgl('webgl2'));
  result.userAgent = navigator.userAgent;
  return result;
}

/** Expression for Runtime.evaluate; resolves to a JSON-serialisable object. */
export const GPU_SURFACE_PROBE = `(${gpuSurfaceProbe.toString()})()`;

/**
 * Flatten a probe result to path -> value strings, arrays joined with ',' (for tables and comparison). Pure.
 * @returns {Record<string,string>}
 */
export function flattenSurface(obj, prefix = '', out = {}) {
  if (Array.isArray(obj)) {
    out[prefix] = obj.every((x) => typeof x !== 'object' || x === null) ? obj.join(',') : JSON.stringify(obj);
  } else if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) flattenSurface(v, prefix ? `${prefix}.${k}` : k, out);
  } else {
    out[prefix] = obj === null || obj === undefined ? 'null' : String(obj);
  }
  return out;
}
