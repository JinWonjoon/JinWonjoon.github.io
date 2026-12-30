/*
 * 3D portrait — two-layer depth parallax that follows the cursor.
 *
 * Depth comes from Apple Depth Pro (single image). The layers are baked offline:
 *   fg   the photo itself (foreground colour: person + balustrade)
 *   bg   the photo with the foreground inpainted (revealed when the foreground shifts)
 *   data R = foreground alpha, G = foreground disparity (dilated outward), B = background disparity
 *        disparity is normalised: 0 = far background, 1 = nearest balustrade
 * A virtual camera moves with the cursor; every pixel shifts by (disparity - focus), so the person stays put while
 * the background and the balustrade slide past each other. Without WebGL the static <img> simply stays.
 */
(() => {
  const root = document.getElementById('photo3d');
  if (!root) return;
  const canvas = root.querySelector('canvas');
  const cfg = JSON.parse(root.dataset.cfg);
  const opts = {alpha: false, antialias: false, premultipliedAlpha: false};
  const gl = canvas.getContext('webgl2', opts) || canvas.getContext('webgl', opts);
  if (!gl) return;
  const isGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;

  const VS = `attribute vec2 aPos; varying vec2 vUv;
    void main(){ vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5); gl_Position = vec4(aPos, 0.0, 1.0); }`;
  const FS = `precision highp float;
    uniform sampler2D uFg, uBg, uData;
    uniform vec4 uWin;     // visible window inside the textures (x, y, w, h) in uv
    uniform vec2 uShift;   // camera offset * strength, in uv
    uniform float uFocus;  // disparity that stays still (the person)
    varying vec2 vUv;
    void main(){
      vec2 p = uWin.xy + vUv * uWin.zw;
      // foreground: inverse warp, solve q - uShift * (d(q) - focus) = p by fixed-point iteration
      vec2 q = p;
      for (int i = 0; i < 6; i++) q = p + uShift * (texture2D(uData, q).g - uFocus);
      float a = texture2D(uData, q).r;
      // background: smooth disparity, converges in a few steps
      vec2 r = p;
      for (int i = 0; i < 3; i++) r = p + uShift * (texture2D(uData, r).b - uFocus);
      gl_FragColor = vec4(mix(texture2D(uBg, r).rgb, texture2D(uFg, q).rgb, a), 1.0);
    }`;

  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  try {
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  } catch (e) {
    console.warn('3D photo disabled:', e);
    return;
  }
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  const U = (n) => gl.getUniformLocation(prog, n);
  const uShift = U('uShift');
  gl.uniform4fv(U('uWin'), cfg.win);
  gl.uniform1f(U('uFocus'), cfg.focus);
  ['uFg', 'uBg', 'uData'].forEach((n, i) => gl.uniform1i(U(n), i));

  const load = (src) => new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = rej;
    im.src = src;
  });
  const upload = (unit, im) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);   // the data texture holds numbers, not colours
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, im);
    if (isGL2) gl.generateMipmap(gl.TEXTURE_2D);                      // textures are larger than the canvas
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, isGL2 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };

  // Mouse tracks the viewport. Touch and pen use the photo itself as the full range.
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let tx = 0, ty = 0, cx = 0, cy = 0, px = 1, py = 1;
  let mouse = false, last = performance.now(), ready = false, visible = true, W = 0, H = 0;
  let activePointer = null;

  // -1 .. 1 on each side of the photo centre, scaled by the room up to that window edge (the photo is off-centre)
  const norm = (v, c, size) => Math.max(-1, Math.min(1, (v - c) / Math.max(1, v < c ? c : size - c)));
  addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || activePointer !== null) return;
    const r = root.getBoundingClientRect();
    tx = norm(e.clientX, r.left + r.width / 2, innerWidth);
    ty = norm(e.clientY, r.top + r.height / 2, innerHeight);
    mouse = true;
  }, {passive: true});
  document.documentElement.addEventListener('mouseleave', () => {
    if (mouse) tx = ty = 0;
  });
  const trackPhoto = (e) => {
    if (e.pointerId !== activePointer) return;
    const r = root.getBoundingClientRect();
    tx = norm(e.clientX - r.left, r.width / 2, r.width);
    ty = norm(e.clientY - r.top, r.height / 2, r.height);
  };
  root.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.pointerType === 'mouse' || activePointer !== null) return;
    activePointer = e.pointerId;
    mouse = false;
    root.setPointerCapture(activePointer);
    trackPhoto(e);
  });
  root.addEventListener('pointermove', trackPhoto);
  root.addEventListener('lostpointercapture', (e) => {
    // Capture ends on lift or when the browser takes over for scrolling or zooming.
    if (e.pointerId === activePointer) activePointer = null;
  });
  new IntersectionObserver((es) => { visible = es[0].isIntersecting; }).observe(root);

  const resize = () => {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.round(root.clientWidth * dpr), h = Math.round(root.clientHeight * dpr);
    if (w !== W || h !== H) {
      W = canvas.width = w;
      H = canvas.height = h;
      gl.viewport(0, 0, w, h);
      px = py = 1e9;   // force a redraw
    }
  };

  const frame = (now) => {
    requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!ready || !visible) return;
    resize();
    let gx = tx, gy = ty;
    if (!mouse && activePointer === null) {
      const t = now / 1000;
      gx = reduceMotion ? 0 : 0.6 * Math.sin(t * 0.6);
      gy = reduceMotion ? 0 : 0.25 * Math.sin(t * 0.85 + 1.2);
    }
    const k = 1 - Math.exp(-dt * (activePointer === null ? 4.5 : 16));
    cx += (gx - cx) * k;
    cy += (gy - cy) * k;
    if (Math.abs(cx - px) + Math.abs(cy - py) < 2e-5) return;
    px = cx;
    py = cy;
    // equal pixel shift in x and y (texture is 4:5), vertical swing a bit smaller
    gl.uniform2f(uShift, cx * cfg.amount, cy * cfg.amount * cfg.aspect * 0.7);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  Promise.all([load(cfg.fg), load(cfg.bg), load(cfg.data)]).then(([fg, bg, data]) => {
    upload(0, fg);
    upload(1, bg);
    upload(2, data);
    root.style.touchAction = 'pan-y pinch-zoom';
    ready = true;
    requestAnimationFrame(frame);
    setTimeout(() => root.classList.add('is-3d'), 60);   // fade the canvas in over the static photo
  }).catch((e) => console.warn('3D photo disabled:', e));

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    ready = false;
    root.classList.remove('is-3d');
  });
})();
