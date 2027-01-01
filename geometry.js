// ---------------------------------------------------------------------------
// Procedural geometry builders. Everything in the game is generated here -
// there are no model files to download, which keeps the game fully offline.
//
// A MeshData holds interleaved-ready arrays; renderer.js uploads them to GL.
// ---------------------------------------------------------------------------

export function rgb(hex) {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

export function shade(color, k) {
  return [Math.min(1, color[0] * k), Math.min(1, color[1] * k), Math.min(1, color[2] * k)];
}

export function mixColor(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export class MeshData {
  constructor() {
    this.pos = [];
    this.nrm = [];
    this.col = [];
    this.idx = [];
  }

  get vertexCount() { return this.pos.length / 3; }
  get indexCount() { return this.idx.length; }

  vert(x, y, z, nx, ny, nz, c) {
    this.pos.push(x, y, z);
    this.nrm.push(nx, ny, nz);
    this.col.push(c[0], c[1], c[2]);
    return this.pos.length / 3 - 1;
  }

  tri(a, b, c) { this.idx.push(a, b, c); }

  /** Adds a quad from 4 corner positions (counter-clockwise) + a normal. */
  quad(p0, p1, p2, p3, n, c0, c1 = c0, c2 = c1, c3 = c2) {
    const a = this.vert(p0[0], p0[1], p0[2], n[0], n[1], n[2], c0);
    const b = this.vert(p1[0], p1[1], p1[2], n[0], n[1], n[2], c1);
    const c = this.vert(p2[0], p2[1], p2[2], n[0], n[1], n[2], c2);
    const d = this.vert(p3[0], p3[1], p3[2], n[0], n[1], n[2], c3);
    this.tri(a, b, c);
    this.tri(a, c, d);
  }

  /** Merge another MeshData, optionally offsetting positions. */
  merge(other, dx = 0, dy = 0, dz = 0) {
    const base = this.vertexCount;
    for (let i = 0; i < other.pos.length; i += 3) {
      this.pos.push(other.pos[i] + dx, other.pos[i + 1] + dy, other.pos[i + 2] + dz);
    }
    for (let i = 0; i < other.nrm.length; i++) this.nrm.push(other.nrm[i]);
    for (let i = 0; i < other.col.length; i++) this.col.push(other.col[i]);
    for (let i = 0; i < other.idx.length; i++) this.idx.push(other.idx[i] + base);
    return this;
  }
}

// --- primitives -------------------------------------------------------------

/**
 * Axis-aligned box by centre + size. Optional yaw rotates around its own
 * centre. `ao` bakes a soft darkening toward the box base so buildings read
 * as grounded without needing real shadow maps.
 */
export function addBox(m, cx, cy, cz, sx, sy, sz, color, yaw = 0, ao = 0) {
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const rot = (x, z) => [x * cs + z * sn, z * cs - x * sn];
  const P = (x, y, z) => {
    const [rx, rz] = rot(x, z);
    return [cx + rx, cy + y, cz + rz];
  };
  const N = (x, y, z) => {
    const [rx, rz] = rot(x, z);
    return [rx, y, rz];
  };
  const bot = ao > 0 ? shade(color, 1 - ao) : color;
  const top = color;
  // side faces get a vertical gradient (bottom darker)
  const faces = [
    [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz], [0, 0, 1]],     // +Z
    [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz], [0, 0, -1]], // -Z
    [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz], [1, 0, 0]],     // +X
    [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz], [-1, 0, 0]] // -X
  ];
  for (const f of faces) {
    m.quad(P(...f[0]), P(...f[1]), P(...f[2]), P(...f[3]), N(...f[4]), bot, bot, top, top);
  }
  // top
  m.quad(P(-hx, hy, hz), P(hx, hy, hz), P(hx, hy, -hz), P(-hx, hy, -hz), N(0, 1, 0), top);
  // bottom
  m.quad(P(-hx, -hy, -hz), P(hx, -hy, -hz), P(hx, -hy, hz), P(-hx, -hy, hz), N(0, -1, 0), bot);
  return m;
}

/** Vertical cylinder, centre at (cx, cy, cz), cy being its middle height. */
export function addCylinder(m, cx, cy, cz, rTop, rBot, h, segs, color, caps = true) {
  const hy = h / 2;
  const top = color, bot = shade(color, 0.86);
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);
    // Angles run clockwise when seen from +Y, so the ring is emitted a1 -> a0
    // to keep front faces counter-clockwise from outside the cylinder.
    m.quad(
      [cx + c1 * rBot, cy - hy, cz + s1 * rBot],
      [cx + c0 * rBot, cy - hy, cz + s0 * rBot],
      [cx + c0 * rTop, cy + hy, cz + s0 * rTop],
      [cx + c1 * rTop, cy + hy, cz + s1 * rTop],
      [(c0 + c1) / 2, 0, (s0 + s1) / 2],
      bot, bot, top, top
    );
    if (caps) {
      const t0 = m.vert(cx, cy + hy, cz, 0, 1, 0, top);
      const t1 = m.vert(cx + c0 * rTop, cy + hy, cz + s0 * rTop, 0, 1, 0, top);
      const t2 = m.vert(cx + c1 * rTop, cy + hy, cz + s1 * rTop, 0, 1, 0, top);
      m.tri(t0, t2, t1);
      const b0 = m.vert(cx, cy - hy, cz, 0, -1, 0, bot);
      const b1 = m.vert(cx + c1 * rBot, cy - hy, cz + s1 * rBot, 0, -1, 0, bot);
      const b2 = m.vert(cx + c0 * rBot, cy - hy, cz + s0 * rBot, 0, -1, 0, bot);
      m.tri(b0, b2, b1);
    }
  }
  return m;
}

export function addSphere(m, cx, cy, cz, r, rings, segs, color) {
  const start = m.vertexCount;
  for (let y = 0; y <= rings; y++) {
    const v = y / rings;
    const phi = v * Math.PI;
    const sp = Math.sin(phi), cp = Math.cos(phi);
    for (let x = 0; x <= segs; x++) {
      const u = x / segs;
      const th = u * Math.PI * 2;
      const nx = sp * Math.cos(th), ny = cp, nz = sp * Math.sin(th);
      m.vert(cx + nx * r, cy + ny * r, cz + nz * r, nx, ny, nz, color);
    }
  }
  const stride = segs + 1;
  for (let y = 0; y < rings; y++) {
    for (let x = 0; x < segs; x++) {
      const a = start + y * stride + x;
      const b = a + stride;
      // the pole rings collapse to a point, so skip the degenerate triangle
      if (y > 0) m.tri(a, a + 1, b);
      if (y < rings - 1) m.tri(a + 1, b + 1, b);
    }
  }
  return m;
}

/** Triangular prism used for pitched roofs. Ridge runs along local X. */
export function addRoof(m, cx, cy, cz, sx, sy, sz, color, yaw = 0) {
  const hx = sx / 2, hz = sz / 2;
  const y0 = cy, y1 = cy + sy;
  const dark = shade(color, 0.8);
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const P = (x, y, z) => [cx + x * cs + z * sn, y, cz + z * cs - x * sn];
  const N = (x, y, z) => [x * cs + z * sn, y, z * cs - x * sn];
  // two slopes
  m.quad(P(-hx, y0, hz), P(hx, y0, hz), P(hx, y1, 0), P(-hx, y1, 0),
    N(0, 0.7, 0.7), dark, dark, color, color);
  m.quad(P(hx, y0, -hz), P(-hx, y0, -hz), P(-hx, y1, 0), P(hx, y1, 0),
    N(0, 0.7, -0.7), dark, dark, color, color);
  // gable ends
  const gable = (px, sgn) => {
    const p0 = P(px, y0, hz * sgn), p1 = P(px, y0, -hz * sgn), p2 = P(px, y1, 0);
    const n = N(sgn, 0, 0);
    const a = m.vert(p0[0], p0[1], p0[2], n[0], n[1], n[2], dark);
    const b = m.vert(p1[0], p1[1], p1[2], n[0], n[1], n[2], dark);
    const c = m.vert(p2[0], p2[1], p2[2], n[0], n[1], n[2], color);
    m.tri(a, b, c);
  };
  gable(-hx, -1);
  gable(hx, 1);
  return m;
}

/** Flat horizontal quad (ground patch, water, platform top). */
export function addPlane(m, cx, cy, cz, sx, sz, color, colorEdge = color) {
  const hx = sx / 2, hz = sz / 2;
  m.quad(
    [cx - hx, cy, cz + hz], [cx + hx, cy, cz + hz],
    [cx + hx, cy, cz - hz], [cx - hx, cy, cz - hz],
    [0, 1, 0], colorEdge, colorEdge, color, color
  );
  return m;
}

// --- shared unit meshes used for every dynamic object -----------------------

/** 1x1x1 box centred on the origin. */
export function unitBox() {
  return addBox(new MeshData(), 0, 0, 0, 1, 1, 1, [1, 1, 1]);
}

/** Radius 0.5, height 1, centred on the origin. */
export function unitCylinder(segs = 12) {
  return addCylinder(new MeshData(), 0, 0, 0, 0.5, 0.5, 1, segs, [1, 1, 1], true);
}

export function unitSphere(rings = 10, segs = 14) {
  return addSphere(new MeshData(), 0, 0, 0, 0.5, rings, segs, [1, 1, 1]);
}

/** 1x1 quad on the XZ plane, centred on the origin, facing +Y. */
export function unitQuadXZ() {
  return addPlane(new MeshData(), 0, 0, 0, 1, 1, [1, 1, 1]);
}

/** Hollow ring wall: radius 1, height 1, base at y=0. Fades to black on top. */
export function ringWall(segs = 72) {
  const m = new MeshData();
  const base = [1, 1, 1];
  const tip = [0.03, 0.03, 0.03];
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);
    // outward-facing
    m.quad([c1, 0, s1], [c0, 0, s0], [c0, 1, s0], [c1, 1, s1],
      [(c0 + c1) / 2, 0, (s0 + s1) / 2], base, base, tip, tip);
    // inward-facing (so the wall is visible from inside the circle too)
    m.quad([c0, 0, s0], [c1, 0, s1], [c1, 1, s1], [c0, 1, s0],
      [-(c0 + c1) / 2, 0, -(s0 + s1) / 2], base, base, tip, tip);
  }
  return m;
}

// --- composite props --------------------------------------------------------

export function treeMesh(rng, kind = 'pine') {
  const m = new MeshData();
  const trunk = [0.29, 0.21, 0.15];
  if (kind === 'pine') {
    const h = rng.range(7, 11);
    addCylinder(m, 0, h * 0.25, 0, 0.22, 0.34, h * 0.5, 7, trunk);
    const leaf = [0.13 + rng.range(-0.02, 0.02), 0.33 + rng.range(-0.04, 0.04), 0.16];
    for (let i = 0; i < 3; i++) {
      const y = h * (0.42 + i * 0.2);
      const r = 2.6 - i * 0.7;
      addCylinder(m, 0, y, 0, 0.05, r, h * 0.28, 9, shade(leaf, 1 - i * 0.06));
    }
  } else {
    const h = rng.range(6, 9);
    addCylinder(m, 0, h * 0.3, 0, 0.28, 0.4, h * 0.6, 7, trunk);
    const leaf = [0.2 + rng.range(-0.03, 0.03), 0.42 + rng.range(-0.05, 0.05), 0.19];
    addSphere(m, 0, h * 0.75, 0, rng.range(2.4, 3.2), 6, 9, leaf);
    addSphere(m, rng.range(-1.2, 1.2), h * 0.62, rng.range(-1.2, 1.2), rng.range(1.4, 2.1), 5, 8, shade(leaf, 0.9));
  }
  return m;
}

export function rockMesh(rng) {
  const m = new MeshData();
  const c = [0.42, 0.43, 0.46];
  const n = rng.int(2, 4);
  for (let i = 0; i < n; i++) {
    const s = rng.range(0.9, 2.2);
    addBox(m, rng.range(-1, 1), s * 0.4, rng.range(-1, 1), s, s * 0.8, s * rng.range(0.8, 1.3),
      shade(c, rng.range(0.85, 1.1)), rng.range(0, 3));
  }
  return m;
}

/** Chest-high crate used as cover and as a loot marker. */
export function crateMesh(color = [0.55, 0.38, 0.2]) {
  const m = new MeshData();
  addBox(m, 0, 0.6, 0, 1.5, 1.2, 1.5, color, 0, 0.25);
  addBox(m, 0, 1.22, 0, 1.6, 0.08, 1.6, shade(color, 1.15));
  return m;
}
