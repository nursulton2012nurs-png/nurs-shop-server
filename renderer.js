// ---------------------------------------------------------------------------
// Hand-rolled WebGL renderer. Three programs only:
//   scene - lit, fogged triangles (world, characters, props)
//   sky   - vertical gradient backdrop
//   flat  - unlit coloured vertices with alpha (tracers, sprites, shadows)
// No external libraries, no textures: everything is vertex-coloured geometry,
// which is what keeps the frame time tiny and the download zero.
// ---------------------------------------------------------------------------

import {
  mat4, perspective, lookAt, multiply, compose, composeFull,
  frustumPlanes, sphereInFrustum, dirFrom, v3, clamp
} from './math.js';
import { MeshData } from './geometry.js';

const SCENE_VS = `
attribute vec3 aPos;
attribute vec3 aNrm;
attribute vec3 aCol;
uniform mat4 uProj, uView, uModel;
varying vec3 vNrm;
varying vec3 vCol;
varying float vDepth;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vec4 view = uView * world;
  vNrm = (uModel * vec4(aNrm, 0.0)).xyz;
  vCol = aCol;
  vDepth = -view.z;
  gl_Position = uProj * view;
}`;

const SCENE_FS = `
precision mediump float;
varying vec3 vNrm;
varying vec3 vCol;
varying float vDepth;
uniform vec3 uTint;
uniform float uAlpha;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uAmbient;
uniform vec3 uFogColor;
uniform vec2 uFogRange;
uniform float uFog;
uniform float uEmissive;
void main() {
  vec3 n = normalize(vNrm);
  float ndl = max(dot(n, uLightDir), 0.0);
  // soft wrap term so shadowed sides never go flat black
  float wrap = max(dot(n, uLightDir) * 0.5 + 0.5, 0.0);
  vec3 base = vCol * uTint;
  vec3 c = base * (uAmbient + uLightColor * (ndl * 0.78 + wrap * 0.22));
  c += base * uEmissive;
  float f = uFog * clamp((vDepth - uFogRange.x) / max(uFogRange.y - uFogRange.x, 1.0), 0.0, 1.0);
  c = mix(c, uFogColor, f);
  gl_FragColor = vec4(c, uAlpha);
}`;

const SKY_VS = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.999, 1.0);
}`;

const SKY_FS = `
precision mediump float;
varying vec2 vUv;
uniform vec3 uTop;
uniform vec3 uBottom;
uniform vec3 uSunColor;
uniform vec2 uSunPos;
void main() {
  float t = pow(clamp(vUv.y, 0.0, 1.0), 0.85);
  vec3 c = mix(uBottom, uTop, t);
  float d = distance(vUv * vec2(1.0, 1.0), uSunPos);
  c += uSunColor * exp(-d * 7.0) * 0.85;
  c += uSunColor * exp(-d * 1.8) * 0.10;
  gl_FragColor = vec4(c, 1.0);
}`;

const FLAT_VS = `
attribute vec3 aPos;
attribute vec4 aColor;
uniform mat4 uProj, uView;
varying vec4 vColor;
void main() {
  vColor = aColor;
  gl_Position = uProj * uView * vec4(aPos, 1.0);
}`;

const FLAT_FS = `
precision mediump float;
varying vec4 vColor;
void main() { gl_FragColor = vColor; }`;

function compile(gl, type, src, label) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`[gl] ${label} shader failed to compile: ${log}`);
  }
  return sh;
}

function makeProgram(gl, vsSrc, fsSrc, label) {
  const vs = compile(gl, gl.VERTEX_SHADER, vsSrc, label + ':vs');
  const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc, label + ':fs');
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(`[gl] ${label} program link failed: ${gl.getProgramInfoLog(p)}`);
  }
  const prog = { program: p, attr: {}, uni: {} };
  const na = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES);
  for (let i = 0; i < na; i++) {
    const info = gl.getActiveAttrib(p, i);
    prog.attr[info.name] = gl.getAttribLocation(p, info.name);
  }
  const nu = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < nu; i++) {
    const info = gl.getActiveUniform(p, i);
    const name = info.name.replace(/\[0\]$/, '');
    prog.uni[name] = gl.getUniformLocation(p, name);
  }
  return prog;
}

const STRIDE_FLOATS = 9; // pos3 + nrm3 + col3
const STRIDE_BYTES = STRIDE_FLOATS * 4;

/**
 * GPU-resident mesh. Splits into multiple parts automatically when a mesh
 * exceeds the 16-bit index limit and 32-bit indices are unavailable, so the
 * game still runs on old WebGL 1 drivers.
 */
export class GpuMesh {
  constructor(gl, data, allowUint32) {
    this.gl = gl;
    this.parts = [];
    const vertCount = data.vertexCount;
    if (allowUint32 || vertCount <= 65535) {
      this._upload(data.pos, data.nrm, data.col, data.idx, allowUint32 && vertCount > 65535);
    } else {
      for (const chunk of splitMeshData(data)) {
        this._upload(chunk.pos, chunk.nrm, chunk.col, chunk.idx, false);
      }
    }
  }

  _upload(pos, nrm, col, idx, useUint32) {
    const gl = this.gl;
    const n = pos.length / 3;
    const inter = new Float32Array(n * STRIDE_FLOATS);
    for (let i = 0; i < n; i++) {
      const o = i * STRIDE_FLOATS;
      inter[o] = pos[i * 3]; inter[o + 1] = pos[i * 3 + 1]; inter[o + 2] = pos[i * 3 + 2];
      inter[o + 3] = nrm[i * 3]; inter[o + 4] = nrm[i * 3 + 1]; inter[o + 5] = nrm[i * 3 + 2];
      inter[o + 6] = col[i * 3]; inter[o + 7] = col[i * 3 + 1]; inter[o + 8] = col[i * 3 + 2];
    }
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, inter, gl.STATIC_DRAW);
    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    const arr = useUint32 ? new Uint32Array(idx) : new Uint16Array(idx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, arr, gl.STATIC_DRAW);
    this.parts.push({
      vbo, ibo, count: idx.length,
      type: useUint32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT
    });
  }

  dispose() {
    const gl = this.gl;
    for (const p of this.parts) { gl.deleteBuffer(p.vbo); gl.deleteBuffer(p.ibo); }
    this.parts.length = 0;
  }
}

/** Splits a MeshData into <=65535-vertex chunks, remapping indices. */
function splitMeshData(data) {
  const out = [];
  let cur = null;
  let map = null;
  const push = () => { if (cur && cur.idx.length) out.push(cur); };
  const startNew = () => { push(); cur = new MeshData(); map = new Map(); };
  startNew();
  for (let t = 0; t < data.idx.length; t += 3) {
    if (cur.vertexCount + 3 > 65535) startNew();
    for (let k = 0; k < 3; k++) {
      const src = data.idx[t + k];
      let dst = map.get(src);
      if (dst === undefined) {
        dst = cur.vert(
          data.pos[src * 3], data.pos[src * 3 + 1], data.pos[src * 3 + 2],
          data.nrm[src * 3], data.nrm[src * 3 + 1], data.nrm[src * 3 + 2],
          [data.col[src * 3], data.col[src * 3 + 1], data.col[src * 3 + 2]]
        );
        map.set(src, dst);
      }
      cur.idx.push(dst);
    }
  }
  push();
  return out;
}

const MAX_FLAT_VERTS = 24000;

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const opts = {
      alpha: false, antialias: true, depth: true, stencil: false,
      powerPreference: 'high-performance', desynchronized: true,
      preserveDrawingBuffer: false, failIfMajorPerformanceCaveat: false
    };
    let gl = canvas.getContext('webgl2', opts);
    this.isGL2 = !!gl;
    if (!gl) gl = canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts);
    if (!gl) throw new Error('WebGL is not available in this browser.');
    this.gl = gl;
    this.allowUint32 = this.isGL2 || !!gl.getExtension('OES_element_index_uint');

    this.scene = makeProgram(gl, SCENE_VS, SCENE_FS, 'scene');
    this.sky = makeProgram(gl, SKY_VS, SKY_FS, 'sky');
    this.flat = makeProgram(gl, FLAT_VS, FLAT_FS, 'flat');

    this.skyQuad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.skyQuad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

    // dynamic buffers for tracers (lines) and sprites (triangles)
    this.lineData = new Float32Array(MAX_FLAT_VERTS * 7);
    this.lineCount = 0;
    this.lineBuf = gl.createBuffer();
    this.spriteData = new Float32Array(MAX_FLAT_VERTS * 7);
    this.spriteCount = 0;
    this.spriteBuf = gl.createBuffer();
    this.spriteBlend = 'add';

    this.proj = mat4();
    this.view = mat4();
    this.viewProj = mat4();
    this.model = mat4();
    this.planes = new Float32Array(24);
    this.camPos = v3();
    this.camDir = v3(0, 0, -1);
    this.camRight = v3(1, 0, 0);
    this.camUp = v3(0, 1, 0);

    this.dpr = 1;
    this.width = 1;
    this.height = 1;
    this.stats = { draws: 0, tris: 0 };

    this.light = {
      dir: (() => { const d = v3(-0.45, 0.8, -0.4); const l = Math.hypot(d.x, d.y, d.z); return v3(d.x / l, d.y / l, d.z / l); })(),
      color: [1.02, 0.98, 0.9],
      ambient: [0.44, 0.47, 0.55]
    };
    this.fog = { color: [0.66, 0.75, 0.86], near: 90, far: 340 };
    this.skyColors = { top: [0.24, 0.45, 0.78], bottom: [0.78, 0.85, 0.93], sun: [1.0, 0.92, 0.72], sunPos: [0.7, 0.86] };

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.depthFunc(gl.LEQUAL);
    gl.clearColor(0.66, 0.75, 0.86, 1);

    this.onContextLost = null;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      if (this.onContextLost) this.onContextLost();
    });
  }

  createMesh(data) { return new GpuMesh(this.gl, data, this.allowUint32); }

  /** Resizes the drawing buffer to the CSS size, honouring a DPR cap. */
  resize(maxDpr = 2) {
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (w !== this.canvas.width || h !== this.canvas.height) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.dpr = dpr;
    this.width = w;
    this.height = h;
    this.gl.viewport(0, 0, w, h);
    return w / h;
  }

  /** camera = {pos, yaw, pitch, fov (deg), near, far} */
  beginFrame(camera, maxDpr) {
    const gl = this.gl;
    const aspect = this.resize(maxDpr);
    perspective(this.proj, camera.fov * Math.PI / 180, aspect, camera.near || 0.1, camera.far || 600);
    dirFrom(camera.yaw, camera.pitch, this.camDir);
    const target = {
      x: camera.pos.x + this.camDir.x,
      y: camera.pos.y + this.camDir.y,
      z: camera.pos.z + this.camDir.z
    };
    lookAt(this.view, camera.pos, target, { x: 0, y: 1, z: 0 });
    multiply(this.viewProj, this.proj, this.view);
    frustumPlanes(this.planes, this.viewProj);
    this.camPos.x = camera.pos.x; this.camPos.y = camera.pos.y; this.camPos.z = camera.pos.z;
    // camera basis from the view matrix rows (for billboarding)
    this.camRight.x = this.view[0]; this.camRight.y = this.view[4]; this.camRight.z = this.view[8];
    this.camUp.x = this.view[1]; this.camUp.y = this.view[5]; this.camUp.z = this.view[9];
    this.stats.draws = 0;
    this.stats.tris = 0;
    this.lineCount = 0;
    this.spriteCount = 0;

    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this._drawSky();
    this._beginScene();
  }

  _drawSky() {
    const gl = this.gl;
    const p = this.sky;
    gl.useProgram(p.program);
    gl.disable(gl.DEPTH_TEST);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.skyQuad);
    gl.enableVertexAttribArray(p.attr.aPos);
    gl.vertexAttribPointer(p.attr.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.uniform3fv(p.uni.uTop, this.skyColors.top);
    gl.uniform3fv(p.uni.uBottom, this.skyColors.bottom);
    gl.uniform3fv(p.uni.uSunColor, this.skyColors.sun);
    gl.uniform2fv(p.uni.uSunPos, this.skyColors.sunPos);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disableVertexAttribArray(p.attr.aPos);
    gl.enable(gl.DEPTH_TEST);
  }

  _beginScene() {
    const gl = this.gl;
    const p = this.scene;
    gl.useProgram(p.program);
    gl.uniformMatrix4fv(p.uni.uProj, false, this.proj);
    gl.uniformMatrix4fv(p.uni.uView, false, this.view);
    gl.uniform3f(p.uni.uLightDir, this.light.dir.x, this.light.dir.y, this.light.dir.z);
    gl.uniform3fv(p.uni.uLightColor, this.light.color);
    gl.uniform3fv(p.uni.uAmbient, this.light.ambient);
    gl.uniform3fv(p.uni.uFogColor, this.fog.color);
    gl.uniform2f(p.uni.uFogRange, this.fog.near, this.fog.far);
    gl.uniform1f(p.uni.uFog, 1);
    gl.uniform1f(p.uni.uEmissive, 0);
    gl.uniform1f(p.uni.uAlpha, 1);
    gl.uniform3f(p.uni.uTint, 1, 1, 1);
    this._sceneBound = true;
    this._blend = false;
    gl.disable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
    gl.depthMask(true);
  }

  _bindSceneMesh(mesh) {
    const gl = this.gl;
    const p = this.scene;
    for (const part of mesh.parts) {
      gl.bindBuffer(gl.ARRAY_BUFFER, part.vbo);
      gl.enableVertexAttribArray(p.attr.aPos);
      gl.vertexAttribPointer(p.attr.aPos, 3, gl.FLOAT, false, STRIDE_BYTES, 0);
      gl.enableVertexAttribArray(p.attr.aNrm);
      gl.vertexAttribPointer(p.attr.aNrm, 3, gl.FLOAT, false, STRIDE_BYTES, 12);
      gl.enableVertexAttribArray(p.attr.aCol);
      gl.vertexAttribPointer(p.attr.aCol, 3, gl.FLOAT, false, STRIDE_BYTES, 24);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.ibo);
      gl.drawElements(gl.TRIANGLES, part.count, part.type, 0);
      this.stats.draws++;
      this.stats.tris += part.count / 3;
    }
  }

  /**
   * Draws a mesh with an explicit model matrix.
   * opts: {tint:[r,g,b], alpha, emissive, blend:boolean, cull:boolean, fog:0|1}
   */
  drawMesh(mesh, model, opts) {
    const gl = this.gl;
    const p = this.scene;
    if (!this._sceneBound) this._beginScene();
    const o = opts || EMPTY;
    gl.uniformMatrix4fv(p.uni.uModel, false, model);
    gl.uniform3fv(p.uni.uTint, o.tint || WHITE);
    gl.uniform1f(p.uni.uAlpha, o.alpha === undefined ? 1 : o.alpha);
    gl.uniform1f(p.uni.uEmissive, o.emissive || 0);
    gl.uniform1f(p.uni.uFog, o.fog === undefined ? 1 : o.fog);
    if (o.unlit) {
      gl.uniform3f(p.uni.uAmbient, 1, 1, 1);
      gl.uniform3f(p.uni.uLightColor, 0, 0, 0);
    }
    const wantBlend = !!o.blend;
    if (wantBlend !== this._blend) {
      this._blend = wantBlend;
      if (wantBlend) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, o.additive ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
      } else {
        gl.disable(gl.BLEND);
        gl.depthMask(true);
      }
    } else if (wantBlend) {
      gl.blendFunc(gl.SRC_ALPHA, o.additive ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
    }
    if (o.cull === false) gl.disable(gl.CULL_FACE);
    this._bindSceneMesh(mesh);
    if (o.cull === false) gl.enable(gl.CULL_FACE);
    if (o.unlit) {
      gl.uniform3fv(p.uni.uAmbient, this.light.ambient);
      gl.uniform3fv(p.uni.uLightColor, this.light.color);
    }
  }

  /** Convenience: mesh at pos/yaw/scale. */
  drawAt(mesh, pos, yaw, scale, opts) {
    compose(this.model, pos, yaw, scale);
    this.drawMesh(mesh, this.model, opts);
  }

  drawAtFull(mesh, pos, yaw, pitch, roll, scale, opts) {
    composeFull(this.model, pos, yaw, pitch, roll, scale);
    this.drawMesh(mesh, this.model, opts);
  }

  /** True when a bounding sphere is inside the view frustum. */
  visible(x, y, z, r) { return sphereInFrustum(this.planes, x, y, z, r); }

  // --- flat pass (tracers / sprites / blob shadows) ------------------------

  addLine(ax, ay, az, bx, by, bz, color, alpha) {
    if (this.lineCount + 2 > MAX_FLAT_VERTS) return;
    const d = this.lineData;
    let o = this.lineCount * 7;
    d[o] = ax; d[o + 1] = ay; d[o + 2] = az;
    d[o + 3] = color[0]; d[o + 4] = color[1]; d[o + 5] = color[2]; d[o + 6] = alpha;
    o += 7;
    d[o] = bx; d[o + 1] = by; d[o + 2] = bz;
    d[o + 3] = color[0]; d[o + 4] = color[1]; d[o + 5] = color[2]; d[o + 6] = alpha;
    this.lineCount += 2;
  }

  /** Camera-facing quad in world space (two triangles). */
  addSprite(x, y, z, size, color, alpha) {
    if (this.spriteCount + 6 > MAX_FLAT_VERTS) return;
    const r = this.camRight, u = this.camUp;
    const hx = r.x * size, hy = r.y * size, hz = r.z * size;
    const vx = u.x * size, vy = u.y * size, vz = u.z * size;
    const d = this.spriteData;
    const put = (px, py, pz) => {
      const o = this.spriteCount * 7;
      d[o] = px; d[o + 1] = py; d[o + 2] = pz;
      d[o + 3] = color[0]; d[o + 4] = color[1]; d[o + 5] = color[2]; d[o + 6] = alpha;
      this.spriteCount++;
    };
    const p00x = x - hx - vx, p00y = y - hy - vy, p00z = z - hz - vz;
    const p10x = x + hx - vx, p10y = y + hy - vy, p10z = z + hz - vz;
    const p11x = x + hx + vx, p11y = y + hy + vy, p11z = z + hz + vz;
    const p01x = x - hx + vx, p01y = y - hy + vy, p01z = z - hz + vz;
    put(p00x, p00y, p00z); put(p10x, p10y, p10z); put(p11x, p11y, p11z);
    put(p00x, p00y, p00z); put(p11x, p11y, p11z); put(p01x, p01y, p01z);
  }

  /** Flat quad on the ground - used for blob shadows and markers. */
  addGroundQuad(x, z, size, color, alpha, y = 0.03) {
    if (this.spriteCount + 6 > MAX_FLAT_VERTS) return;
    const d = this.spriteData;
    const put = (px, py, pz) => {
      const o = this.spriteCount * 7;
      d[o] = px; d[o + 1] = py; d[o + 2] = pz;
      d[o + 3] = color[0]; d[o + 4] = color[1]; d[o + 5] = color[2]; d[o + 6] = alpha;
      this.spriteCount++;
    };
    put(x - size, y, z + size); put(x + size, y, z + size); put(x + size, y, z - size);
    put(x - size, y, z + size); put(x + size, y, z - size); put(x - size, y, z - size);
  }

  _drawFlat(buffer, data, count, mode, additive) {
    if (!count) return;
    const gl = this.gl;
    const p = this.flat;
    gl.useProgram(p.program);
    gl.uniformMatrix4fv(p.uni.uProj, false, this.proj);
    gl.uniformMatrix4fv(p.uni.uView, false, this.view);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * 7), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(p.attr.aPos);
    gl.vertexAttribPointer(p.attr.aPos, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(p.attr.aColor);
    gl.vertexAttribPointer(p.attr.aColor, 4, gl.FLOAT, false, 28, 12);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, additive ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.drawArrays(mode, 0, count);
    gl.enable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    this.stats.draws++;
    this._sceneBound = false;
    this._blend = false;
  }

  /** Blob shadows and other alpha-blended ground quads. */
  flushShadows() {
    this._drawFlat(this.spriteBuf, this.spriteData, this.spriteCount, this.gl.TRIANGLES, false);
    this.spriteCount = 0;
  }

  endFrame() {
    this._drawFlat(this.spriteBuf, this.spriteData, this.spriteCount, this.gl.TRIANGLES, true);
    this.spriteCount = 0;
    this._drawFlat(this.lineBuf, this.lineData, this.lineCount, this.gl.LINES, true);
    this.lineCount = 0;
  }

  /** Projects a world point to CSS pixels. Returns null when behind camera. */
  project(p, out) {
    const m = this.viewProj;
    const x = p.x, y = p.y, z = p.z;
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 0.001) return null;
    const cx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / cw;
    const cy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw;
    if (cx < -1.6 || cx > 1.6 || cy < -1.6 || cy > 1.6) return null;
    out.x = (cx * 0.5 + 0.5) * (this.width / this.dpr);
    out.y = (0.5 - cy * 0.5) * (this.height / this.dpr);
    out.depth = cw;
    return out;
  }

  setEnvironment(preset) {
    if (preset.fog) Object.assign(this.fog, preset.fog);
    if (preset.sky) Object.assign(this.skyColors, preset.sky);
    if (preset.light) Object.assign(this.light, preset.light);
    const c = this.fog.color;
    this.gl.clearColor(c[0], c[1], c[2], 1);
  }
}

const WHITE = [1, 1, 1];
const EMPTY = {};

export { clamp };
