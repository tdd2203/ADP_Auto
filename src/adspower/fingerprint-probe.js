// JavaScript run inside a profile's page to read what a website would see.
// Values that AdsPower may add noise to (canvas, webgl image, audio, client rects) are hashed,
// so two profiles can be compared field by field.

async function probe() {
  // cyrb53 string hash (no crypto.subtle: about:blank is not always a secure context)
  const hash = (str) => {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
  };
  const safe = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      return 'ERR: ' + (e && e.message);
    }
  };

  const out = {};
  out.url = location.href;
  out.userAgent = navigator.userAgent;
  const he = await safe(async () => {
    if (!navigator.userAgentData) return null;
    return navigator.userAgentData.getHighEntropyValues([
      'platform', 'platformVersion', 'architecture', 'bitness', 'model', 'fullVersionList',
    ]);
  });
  // Keep uaData as the JSON string (existing consumers), and also break out the fields the Windows
  // verify gate checks: architecture ('x86' on a real Windows x64 box, bitness '64'), platformVersion,
  // and the Chrome full version. he may be null (about:blank: no secure context) or an 'ERR:' string.
  out.uaData = he && typeof he === 'object' ? JSON.stringify(he) : he;
  out.uaPlatform = he?.platform ?? null;
  out.uaPlatformVersion = he?.platformVersion ?? null;
  out.architecture = he?.architecture ?? null;
  out.bitness = he?.bitness ?? null;
  out.uaFullVersion = (he?.fullVersionList || []).find((e) => /chrom/i.test(e.brand))?.version ?? null;
  out.platform = navigator.platform;
  out.languages = (navigator.languages || []).join(',');
  out.secureContext = window.isSecureContext; // false on about:blank: uaData, deviceMemory, mediaDevices are then missing
  out.hardwareConcurrency = navigator.hardwareConcurrency;
  out.deviceMemory = navigator.deviceMemory ?? null;
  out.maxTouchPoints = navigator.maxTouchPoints;
  out.doNotTrack = navigator.doNotTrack;
  out.webdriver = navigator.webdriver;
  out.screen = [screen.width, screen.height, screen.availWidth, screen.availHeight, screen.colorDepth, devicePixelRatio].join(' ');
  out.window = [outerWidth, outerHeight, innerWidth, innerHeight].join(' '); // headless often shows outer = inner or 0
  // Screen-coherence fields (the Windows verify gate's shown-window checks read these directly):
  // CSS device-width/height (found by binary search on matchMedia) must equal screen.width/height,
  // outer must fit inside avail, and dpr must be 1 — see screenLaunchArgs / screenCoherenceFails.
  out.dpr = devicePixelRatio;
  out.availW = screen.availWidth;
  out.availH = screen.availHeight;
  out.outerW = outerWidth;
  out.outerH = outerHeight;
  out.cssDevice = (() => {
    const mm = (q) => window.matchMedia(q).matches;
    const find = (prop) => {
      let lo = 0;
      let hi = 10000;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (mm(`(min-${prop}: ${mid}px)`)) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };
    return [find('device-width'), find('device-height')];
  })();
  out.cssScreenMatch = out.cssDevice[0] === screen.width && out.cssDevice[1] === screen.height;
  out.plugins = navigator.plugins ? navigator.plugins.length : null;
  out.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  out.tzOffsetMin = new Date().getTimezoneOffset();

  out.canvas = await safe(() => {
    const c = document.createElement('canvas');
    c.width = 280;
    c.height = 60;
    const x = c.getContext('2d');
    x.textBaseline = 'top';
    x.font = '16px Arial';
    x.fillStyle = '#f60';
    x.fillRect(100, 1, 62, 20);
    x.fillStyle = '#069';
    x.fillText('AdsPower fp test \u{1F603} Ωμ', 2, 15);
    x.fillStyle = 'rgba(102,204,0,0.7)';
    x.fillText('AdsPower fp test \u{1F603} Ωμ', 4, 17);
    x.beginPath();
    x.arc(50, 50, 50, 0, Math.PI * 2, true);
    x.fill();
    return hash(c.toDataURL());
  });

  out.webgl = await safe(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return null;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const params = [gl.MAX_TEXTURE_SIZE, gl.MAX_VIEWPORT_DIMS, gl.MAX_RENDERBUFFER_SIZE, gl.ALIASED_LINE_WIDTH_RANGE, gl.MAX_VERTEX_ATTRIBS]
      .map((p) => String(gl.getParameter(p)))
      .join('|');
    return JSON.stringify({
      vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      params: hash(params + '|' + (gl.getSupportedExtensions() || []).join(',')),
    });
  });

  out.webglImage = await safe(() => {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const gl = c.getContext('webgl', { preserveDrawingBuffer: true });
    if (!gl) return null;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const pr = gl.createProgram();
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, 'attribute vec2 p;varying vec2 v;void main(){v=p;gl_Position=vec4(p,0,1);}'));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, 'precision mediump float;varying vec2 v;void main(){gl_FragColor=vec4(v*0.5+0.5,0.3,1);}'));
    gl.linkProgram(pr);
    gl.useProgram(pr);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 0, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const px = new Uint8Array(64 * 64 * 4);
    gl.readPixels(0, 0, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return hash(Array.from(px).join(',')) + ' / ' + hash(c.toDataURL());
  });

  out.audio = await safe(async () => {
    const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const ctx = new Ctx(1, 5000, 44100);
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = 10000;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -50;
    comp.knee.value = 40;
    comp.ratio.value = 12;
    comp.attack.value = 0;
    comp.release.value = 0.25;
    osc.connect(comp);
    comp.connect(ctx.destination);
    osc.start(0);
    const buf = await ctx.startRendering();
    const data = buf.getChannelData(0);
    let sum = 0;
    for (let i = 4500; i < 5000; i++) sum += Math.abs(data[i]);
    return String(sum);
  });

  out.fonts = await safe(() => {
    const list = ['Arial', 'Arial Black', 'Calibri', 'Cambria', 'Comic Sans MS', 'Consolas', 'Courier New', 'Georgia',
      'Impact', 'Lucida Console', 'Segoe UI', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana', 'Helvetica',
      'Menlo', 'Monaco', 'Roboto', 'Ubuntu', 'Noto Sans', 'Microsoft YaHei', 'SimSun', 'MS Gothic', 'Malgun Gothic',
      'Segoe UI Emoji', 'Franklin Gothic Medium', 'Gabriola', 'Palatino Linotype', 'Garamond'];
    const span = document.createElement('span');
    span.style.cssText = 'position:absolute;left:-9999px;top:0;font-size:72px';
    span.textContent = 'mmmmmmmmmmlli10';
    document.body.appendChild(span);
    const bases = ['monospace', 'serif', 'sans-serif'];
    const size = () => span.offsetWidth + 'x' + span.offsetHeight;
    const base = {};
    for (const b of bases) {
      span.style.fontFamily = b;
      base[b] = size();
    }
    const present = list.filter((f) =>
      bases.some((b) => {
        span.style.fontFamily = `'${f}',${b}`;
        return size() !== base[b];
      }),
    );
    span.remove();
    return present.length + ': ' + present.join(',');
  });

  out.clientRects = await safe(() => {
    const d = document.createElement('div');
    d.style.cssText = 'position:absolute;left:10.3px;top:20.7px;font:15.5px Arial;transform:rotate(3deg)';
    d.textContent = 'ClientRects test ÄÖÜ';
    document.body.appendChild(d);
    const r = d.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(d);
    const rects = Array.from(range.getClientRects()).map((x) => [x.x, x.y, x.width, x.height].join(',')).join(';');
    d.remove();
    return hash([r.x, r.y, r.width, r.height].join(',') + '|' + rects);
  });

  out.mediaDevices = await safe(async () => {
    const ds = await navigator.mediaDevices.enumerateDevices();
    return ds.map((d) => d.kind).sort().join(',');
  });

  out.voices = await safe(async () => {
    // Voices load asynchronously: wait until the count stops changing (max ~3 s), then hash the sorted list.
    const read = () => speechSynthesis.getVoices().map((v) => v.name + '/' + v.lang).sort();
    let prev = -1;
    let v = read();
    for (let i = 0; i < 12 && (v.length === 0 || v.length !== prev); i++) {
      prev = v.length;
      await new Promise((r) => setTimeout(r, 250));
      v = read();
    }
    return v.length ? v.length + ': ' + hash(v.join(',')) : 'none';
  });

  return out;
}

/** Expression for Runtime.evaluate / page.evaluate. Resolves to a flat object of strings and numbers. */
export const FINGERPRINT_PROBE = `(${probe.toString()})()`;
