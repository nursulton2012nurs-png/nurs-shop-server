// ---------------------------------------------------------------------------
// Small, allocation-conscious math library (mat4 + vec3 helpers).
// Matrices are column-major Float32Array(16), the layout WebGL expects.
// ---------------------------------------------------------------------------

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (t) => t * t * (3 - 2 * t);

/** Frame-rate independent exponential approach: moves a toward b. */
export function damp(a, b, rate, dt) {
  return b + (a - b) * Math.exp(-rate * dt);
}

/** Shortest signed angular difference from a to b, in (-PI, PI]. */
export function angleDelta(a, b) {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
}

export function moveAngle(from, to, maxStep) {
  const d = angleDelta(from, to);
  if (Math.abs(d) <= maxStep) return to;
  return from + Math.sign(d) * maxStep;
}

// --- vec3 as plain objects {x,y,z} -----------------------------------------

export const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z });
export const v3copy = (a) => ({ x: a.x, y: a.y, z: a.z });
export const v3set = (o, x, y, z) => { o.x = x; o.y = y; o.z = z; return o; };
export const v3add = (o, a, b) => v3set(o, a.x + b.x, a.y + b.y, a.z + b.z);
export const v3sub = (o, a, b) => v3set(o, a.x - b.x, a.y - b.y, a.z - b.z);
export const v3scale = (o, a, s) => v3set(o, a.x * s, a.y * s, a.z * s);
export const v3dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
export const v3len = (a) => Math.hypot(a.x, a.y, a.z);
export const v3dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const distXZ = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export const v3dist2 = (a, b) => {
  const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
};

export function v3norm(o, a) {
  const l = Math.hypot(a.x, a.y, a.z) || 1;
  return v3set(o, a.x / l, a.y / l, a.z / l);
}

export function v3cross(o, a, b) {
  const x = a.y * b.z - a.z * b.y;
  const y = a.z * b.x - a.x * b.z;
  const z = a.x * b.y - a.y * b.x;
  return v3set(o, x, y, z);
}

/** Yaw/pitch to unit direction. yaw=0,pitch=0 faces -Z (OpenGL forward). */
export function dirFrom(yaw, pitch, out = v3()) {
  const cp = Math.cos(pitch);
  return v3set(out, -Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
}

/** Right-hand vector for a yaw (perpendicular, on the XZ plane). */
export function rightFrom(yaw, out = v3()) {
  return v3set(out, Math.cos(yaw), 0, -Math.sin(yaw));
}

/** Yaw angle pointing from a toward b (matches the dirFrom convention). */
export function yawTo(a, b) {
  return Math.atan2(-(b.x - a.x), -(b.z - a.z));
}

// --- mat4 -------------------------------------------------------------------

export function mat4() {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

export function identity(m) {
  m.fill(0);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

export function perspective(out, fovyRad, aspect, near, far) {
  const f = 1 / Math.tan(fovyRad / 2);
  const nf = 1 / (near - far);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

export function ortho(out, l, r, b, t, n, f) {
  out.fill(0);
  out[0] = 2 / (r - l);
  out[5] = 2 / (t - b);
  out[10] = -2 / (f - n);
  out[12] = -(r + l) / (r - l);
  out[13] = -(t + b) / (t - b);
  out[14] = -(f + n) / (f - n);
  out[15] = 1;
  return out;
}

export function lookAt(out, eye, center, up) {
  let zx = eye.x - center.x, zy = eye.y - center.y, zz = eye.z - center.z;
  let zl = Math.hypot(zx, zy, zz);
  if (zl < 1e-6) { zx = 0; zy = 0; zz = 1; zl = 1; }
  zx /= zl; zy /= zl; zz /= zl;
  let xx = up.y * zz - up.z * zy;
  let xy = up.z * zx - up.x * zz;
  let xz = up.x * zy - up.y * zx;
  const xl = Math.hypot(xx, xy, xz);
  if (xl < 1e-6) { xx = 1; xy = 0; xz = 0; }
  else { xx /= xl; xy /= xl; xz /= xl; }
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
  out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
  out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
  out[12] = -(xx * eye.x + xy * eye.y + xz * eye.z);
  out[13] = -(yx * eye.x + yy * eye.y + yz * eye.z);
  out[14] = -(zx * eye.x + zy * eye.y + zz * eye.z);
  out[15] = 1;
  return out;
}

export function multiply(out, a, b) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
  for (let i = 0; i < 4; i++) {
    const b0 = b[i * 4], b1 = b[i * 4 + 1], b2 = b[i * 4 + 2], b3 = b[i * 4 + 3];
    out[i * 4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    out[i * 4 + 1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    out[i * 4 + 2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    out[i * 4 + 3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
  }
  return out;
}

/** model = T(pos) * Ry(yaw) * S(scale). scale may be a number or {x,y,z}. */
export function compose(out, pos, yaw, scale) {
  const sx = typeof scale === 'number' ? scale : scale.x;
  const sy = typeof scale === 'number' ? scale : scale.y;
  const sz = typeof scale === 'number' ? scale : scale.z;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  out[0] = c * sx; out[1] = 0; out[2] = -s * sx; out[3] = 0;
  out[4] = 0; out[5] = sy; out[6] = 0; out[7] = 0;
  out[8] = s * sz; out[9] = 0; out[10] = c * sz; out[11] = 0;
  out[12] = pos.x; out[13] = pos.y; out[14] = pos.z; out[15] = 1;
  return out;
}

/** model = T(pos) * Ry(yaw) * Rx(pitch) * Rz(roll) * S(scale) */
export function composeFull(out, pos, yaw, pitch, roll, scale) {
  const sx = typeof scale === 'number' ? scale : scale.x;
  const sy = typeof scale === 'number' ? scale : scale.y;
  const sz = typeof scale === 'number' ? scale : scale.z;
  const cy = Math.cos(yaw), sy2 = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  const m00 = cy * cr + sy2 * sp * sr;
  const m01 = cp * sr;
  const m02 = -sy2 * cr + cy * sp * sr;
  const m10 = -cy * sr + sy2 * sp * cr;
  const m11 = cp * cr;
  const m12 = sy2 * sr + cy * sp * cr;
  const m20 = sy2 * cp;
  const m21 = -sp;
  const m22 = cy * cp;
  out[0] = m00 * sx; out[1] = m01 * sx; out[2] = m02 * sx; out[3] = 0;
  out[4] = m10 * sy; out[5] = m11 * sy; out[6] = m12 * sy; out[7] = 0;
  out[8] = m20 * sz; out[9] = m21 * sz; out[10] = m22 * sz; out[11] = 0;
  out[12] = pos.x; out[13] = pos.y; out[14] = pos.z; out[15] = 1;
  return out;
}

/** Transform a point by a mat4 (w assumed 1, result de-homogenised). */
export function transformPoint(out, m, p) {
  const x = p.x, y = p.y, z = p.z;
  const w = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
  return v3set(out,
    (m[0] * x + m[4] * y + m[8] * z + m[12]) / w,
    (m[1] * x + m[5] * y + m[9] * z + m[13]) / w,
    (m[2] * x + m[6] * y + m[10] * z + m[14]) / w);
}

/**
 * Extract the 6 frustum planes (ax+by+cz+d=0, normals facing inward) from a
 * view-projection matrix. `out` must be a Float32Array(24).
 */
export function frustumPlanes(out, m) {
  const rows = [
    [m[0], m[4], m[8], m[12]],
    [m[1], m[5], m[9], m[13]],
    [m[2], m[6], m[10], m[14]],
    [m[3], m[7], m[11], m[15]]
  ];
  const set = (i, row, s) => {
    const x = rows[3][0] + s * rows[row][0];
    const y = rows[3][1] + s * rows[row][1];
    const z = rows[3][2] + s * rows[row][2];
    const w = rows[3][3] + s * rows[row][3];
    const l = Math.hypot(x, y, z) || 1;
    out[i * 4] = x / l; out[i * 4 + 1] = y / l;
    out[i * 4 + 2] = z / l; out[i * 4 + 3] = w / l;
  };
  set(0, 0, 1);   // left
  set(1, 0, -1);  // right
  set(2, 1, 1);   // bottom
  set(3, 1, -1);  // top
  set(4, 2, 1);   // near
  set(5, 2, -1);  // far
  return out;
}

/** Sphere-vs-frustum test. planes = Float32Array(24) from frustumPlanes. */
export function sphereInFrustum(planes, x, y, z, r) {
  for (let i = 0; i < 6; i++) {
    const d = planes[i * 4] * x + planes[i * 4 + 1] * y +
              planes[i * 4 + 2] * z + planes[i * 4 + 3];
    if (d < -r) return false;
  }
  return true;
}

/**
 * Ray vs axis-aligned box (slab method).
 * box = {minX,minY,minZ,maxX,maxY,maxZ}. Returns hit distance, or -1 on miss.
 */
export function rayBox(ox, oy, oz, dx, dy, dz, box, maxT) {
  const invx = 1 / (dx === 0 ? 1e-9 : dx);
  const invy = 1 / (dy === 0 ? 1e-9 : dy);
  const invz = 1 / (dz === 0 ? 1e-9 : dz);
  let t1 = (box.minX - ox) * invx, t2 = (box.maxX - ox) * invx;
  let tmin = Math.min(t1, t2), tmax = Math.max(t1, t2);
  t1 = (box.minY - oy) * invy; t2 = (box.maxY - oy) * invy;
  tmin = Math.max(tmin, Math.min(t1, t2));
  tmax = Math.min(tmax, Math.max(t1, t2));
  t1 = (box.minZ - oz) * invz; t2 = (box.maxZ - oz) * invz;
  tmin = Math.max(tmin, Math.min(t1, t2));
  tmax = Math.min(tmax, Math.max(t1, t2));
  if (tmax < 0 || tmin > tmax || tmin > maxT) return -1;
  return tmin < 0 ? 0 : tmin;
}

/** Squared distance from a point to an AABB (0 when inside). */
export function pointBoxDist2(px, py, pz, b) {
  const dx = px < b.minX ? b.minX - px : px > b.maxX ? px - b.maxX : 0;
  const dy = py < b.minY ? b.minY - py : py > b.maxY ? py - b.maxY : 0;
  const dz = pz < b.minZ ? b.minZ - pz : pz > b.maxZ ? pz - b.maxZ : 0;
  return dx * dx + dy * dy + dz * dz;
}

/** Deterministic PRNG (mulberry32) - same seed always yields the same map. */
export function makeRng(seed) {
  let a = seed >>> 0;
  const rng = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  rng.range = (lo, hi) => lo + rng() * (hi - lo);
  rng.int = (lo, hi) => Math.floor(lo + rng() * (hi - lo + 1));
  rng.pick = (arr) => arr[Math.floor(rng() * arr.length) % arr.length];
  rng.chance = (p) => rng() < p;
  return rng;
}
