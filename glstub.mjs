// Minimal WebGL + DOM stubs so the whole game can run headless under Node.
// Every GL call is a no-op; the point is to exercise the game logic and the
// render path for exceptions, not to produce pixels.

let nextConst = 1;
const C = {};
for (const name of [
  'DEPTH_TEST', 'CULL_FACE', 'BACK', 'LEQUAL', 'COLOR_BUFFER_BIT', 'DEPTH_BUFFER_BIT',
  'ARRAY_BUFFER', 'ELEMENT_ARRAY_BUFFER', 'STATIC_DRAW', 'DYNAMIC_DRAW', 'FLOAT',
  'TRIANGLES', 'LINES', 'UNSIGNED_INT', 'UNSIGNED_SHORT', 'VERTEX_SHADER',
  'FRAGMENT_SHADER', 'COMPILE_STATUS', 'LINK_STATUS', 'ACTIVE_ATTRIBUTES',
  'ACTIVE_UNIFORMS', 'BLEND', 'SRC_ALPHA', 'ONE', 'ONE_MINUS_SRC_ALPHA'
]) C[name] = nextConst++;

export function makeGl() {
  const stats = { draws: 0, buffers: 0, bufferBytes: 0 };
  const base = {
    ...C,
    canvas: null,
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramInfoLog: () => '',
    getProgramParameter: (p, param) => {
      if (param === C.LINK_STATUS) return true;
      return 0;                      // no active attributes / uniforms
    },
    getActiveAttrib: () => ({ name: 'a' }),
    getActiveUniform: () => ({ name: 'u' }),
    getAttribLocation: () => 0,
    getUniformLocation: () => ({}),
    createBuffer: () => { stats.buffers++; return {}; },
    bufferData: (target, data) => {
      if (data && data.byteLength) stats.bufferBytes += data.byteLength;
    },
    drawElements: () => { stats.draws++; },
    drawArrays: () => { stats.draws++; },
    getExtension: () => ({}),
    stats
  };
  return new Proxy(base, {
    get(t, k) {
      if (k in t) return t[k];
      return () => {};               // any other GL call is a no-op
    }
  });
}

export function installDom() {
  const listeners = [];
  const canvas = {
    width: 1280, height: 720, clientWidth: 1280, clientHeight: 720,
    style: {},
    addEventListener: (t, f) => listeners.push([t, f]),
    removeEventListener: () => {},
    requestPointerLock: () => {},
    getContext: () => makeGl()
  };
  const gl = canvas.getContext();
  gl.canvas = canvas;
  canvas.getContext = () => gl;

  global.window = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: () => {},
    removeEventListener: () => {},
    AudioContext: undefined,
    webkitAudioContext: undefined
  };
  global.document = {
    pointerLockElement: null,
    addEventListener: () => {},
    body: { classList: { add: () => {}, remove: () => {}, toggle: () => {} } },
    createElement: () => ({ ...canvas, getContext: () => makeGl() }),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => []
  };
  return canvas;
}

/** Stub HUD: records what the game asked the UI to show. */
export function makeHud() {
  return {
    log: [], feed: [], toasts: [], pings: [], results: null, state: 'loading',
    setState(s) { this.state = s; this.log.push('state:' + s); },
    toast(t, k) { this.toasts.push([t, k]); },
    killFeed(e) { this.feed.push(e); },
    hitMarker() {},
    damageFrom() {},
    ping(x, z, t) { this.pings.push({ x, z, t }); },
    showResults(r) { this.results = r; },
    fatal(m) { throw new Error('HUD fatal: ' + m); }
  };
}

/** Scriptable input stub matching the Input public surface used by Game. */
export function makeInput() {
  return {
    enabled: true, locked: true, touchMode: false, sensitivity: 1,
    _down: new Set(), _pressed: new Set(),
    look: { yaw: 0, pitch: 0 },
    press(a) { this._down.add(a); this._pressed.add(a); },
    release(a) { this._down.delete(a); },
    tap(a) { this._pressed.add(a); this._down.add(a); this._tapped = a; },
    down(a) { return this._down.has(a); },
    pressed(a) { return this._pressed.has(a); },
    takeLook(out) { out.yaw = this.look.yaw; out.pitch = this.look.pitch; this.look.yaw = 0; this.look.pitch = 0; return out; },
    takeWheel() { return 0; },
    moveVector(out) {
      out.x = this.mx || 0;
      out.y = this.my || 0;
      out.len = Math.min(1, Math.hypot(out.x, out.y));
      return out;
    },
    label() { return 'F'; },
    endFrame() {
      this._pressed.clear();
      if (this._tapped) { this._down.delete(this._tapped); this._tapped = null; }
    }
  };
}
