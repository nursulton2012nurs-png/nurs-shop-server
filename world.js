// ---------------------------------------------------------------------------
// Procedural island map: towns, warehouses, docks, a clock tower, roads,
// props and cover. Everything is generated from a single integer seed, so the
// same seed always produces the exact same island.
//
// Two outputs matter to the rest of the game:
//   world.chunks    - static geometry, one bucket per 64x64 area (frustum culled)
//   world.colliders - axis-aligned boxes for physics + bullet ray casts
//
// Buildings are only ever rotated in 90 degree steps, which means an AABB is
// always an exact fit. That is deliberate: it removes any chance of bullets
// visually passing through a wall they should have hit.
// ---------------------------------------------------------------------------

import {
  MeshData, addBox, addRoof, addPlane, addCylinder, addSphere,
  rgb, shade, mixColor, treeMesh, rockMesh
} from './geometry.js';
import { makeRng, clamp, rayBox } from './math.js';

const CHUNK = 64;
const GRID_CELL = 12;

export const MAT = {
  DIRT: 0, WOOD: 1, CONCRETE: 2, METAL: 3, STONE: 4, GLASS: 5
};

const PALETTE = {
  grassA: rgb(0x5c8a3f), grassB: rgb(0x6e9c48), grassC: rgb(0x4e7a37),
  dirt: rgb(0x8a7247), sand: rgb(0xd8c48c), road: rgb(0x51524f),
  roadLine: rgb(0xc9c2a4), water: rgb(0x2b5f86), waterDeep: rgb(0x1d4360),
  wall: rgb(0xd8cfbb), wall2: rgb(0xc4b79c), wall3: rgb(0xa8b6b8),
  roofA: rgb(0xa5462f), roofB: rgb(0x6d5647), roofC: rgb(0x4d6b7a),
  concrete: rgb(0x9a9a95), metal: rgb(0x8d979c), rust: rgb(0x8a5a3c),
  wood: rgb(0x8a6a42), crate: rgb(0x9c7440), container: rgb(0x2f6f5c),
  glass: rgb(0x9fd0e0), tarmac: rgb(0x45474a)
};

// --- deterministic value noise ----------------------------------------------

// Kept strictly inside 32-bit integer math (Math.imul + unsigned shifts) so
// the distribution stays uniform for any seed.
function hash2(ix, iz, seed) {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function vnoise(x, z, seed) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed);
  return (a + (b - a) * sx) * (1 - sz) + (c + (d - c) * sx) * sz;
}

// --- local frame: places a structure at (x,z) with a 90-degree rotation -----

class Frame {
  constructor(world, x, z, quarter) {
    this.w = world;
    this.x = x;
    this.z = z;
    this.q = ((quarter % 4) + 4) % 4;
    this.swap = this.q % 2 === 1;
  }

  /** local (lx,lz) -> world [wx,wz] */
  pt(lx, lz) {
    switch (this.q) {
      case 0: return [this.x + lx, this.z + lz];
      case 1: return [this.x - lz, this.z + lx];
      case 2: return [this.x - lx, this.z - lz];
      default: return [this.x + lz, this.z - lx];
    }
  }

  /** Solid, visible box. Local sizes are swapped automatically when rotated. */
  box(lx, cy, lz, sx, sy, sz, color, mat = MAT.CONCRETE, opts) {
    const [wx, wz] = this.pt(lx, lz);
    const w = this.swap ? sz : sx;
    const d = this.swap ? sx : sz;
    this.w.box(wx, cy, wz, w, sy, d, color, mat, opts);
    return this;
  }

  /** Visual-only box (no collider) - trim, signs, railings you can shoot past. */
  deco(lx, cy, lz, sx, sy, sz, color) {
    const [wx, wz] = this.pt(lx, lz);
    const w = this.swap ? sz : sx;
    const d = this.swap ? sx : sz;
    addBox(this.w.mesh(wx, wz), wx, cy, wz, w, sy, d, color);
    return this;
  }

  roof(lx, cy, lz, sx, sy, sz, color, solid = true) {
    const [wx, wz] = this.pt(lx, lz);
    addRoof(this.w.mesh(wx, wz), wx, cy, wz, sx, sy, sz, color, this.q * Math.PI / 2);
    if (solid) {
      const w = this.swap ? sz : sx;
      const d = this.swap ? sx : sz;
      // walkable slab in the lower part of the prism
      this.w.collider(wx, cy + sy * 0.22, wz, w, sy * 0.44, d);
    }
    return this;
  }

  cylinder(lx, cy, lz, r, h, color, mat = MAT.METAL, segs = 14) {
    const [wx, wz] = this.pt(lx, lz);
    addCylinder(this.w.mesh(wx, wz), wx, cy, wz, r, r, h, segs, color);
    this.w.collider(wx, cy, wz, r * 1.7, h, r * 1.7);
    return this;
  }

  loot(lx, lz, tier = 1, y = 0.2) {
    const [wx, wz] = this.pt(lx, lz);
    this.w.lootSpots.push({ x: wx, y, z: wz, tier });
    return this;
  }

  /**
   * Wall along a local axis with door / window openings punched out.
   * gaps: [{pos, width, bottom, top}] measured from the wall centre.
   */
  wall(lx, lz, length, axis, height, color, mat, gaps = [], thick = 0.36, baseY = 0.16) {
    const sorted = gaps.slice().sort((a, b) => a.pos - b.pos);
    const spans = [];
    let cursor = -length / 2;
    for (const g of sorted) {
      const a = clamp(g.pos - g.width / 2, -length / 2, length / 2);
      const b = clamp(g.pos + g.width / 2, -length / 2, length / 2);
      if (a > cursor) spans.push([cursor, a]);
      cursor = Math.max(cursor, b);
      const bottom = g.bottom || 0;
      const top = g.top === undefined ? height : g.top;
      if (bottom > 0.02) this._piece(lx, lz, a, b, axis, baseY, baseY + bottom, thick, color, mat);
      if (top < height - 0.02) this._piece(lx, lz, a, b, axis, baseY + top, baseY + height, thick, color, mat);
    }
    if (cursor < length / 2) spans.push([cursor, length / 2]);
    for (const s of spans) this._piece(lx, lz, s[0], s[1], axis, baseY, baseY + height, thick, color, mat);
    return this;
  }

  _piece(lx, lz, a, b, axis, y0, y1, thick, color, mat) {
    const len = b - a;
    const h = y1 - y0;
    if (len <= 0.02 || h <= 0.02) return;
    const mid = (a + b) / 2;
    if (axis === 'x') this.box(lx + mid, (y0 + y1) / 2, lz, len, h, thick, color, mat);
    else this.box(lx, (y0 + y1) / 2, lz + mid, thick, h, len, color, mat);
  }

  /**
   * Step-up staircase. dir 'x'|'z', sign +1/-1 is the direction of travel.
   * Each step is a block resting on `fromY` only, so a staircase on the first
   * floor never becomes a solid pillar through the ground floor.
   */
  stairs(lx, lz, dir, sign, fromY, toY, width = 1.8, run = 0.42) {
    const steps = Math.max(2, Math.ceil((toY - fromY) / 0.34));
    const rise = (toY - fromY) / steps;
    for (let i = 0; i < steps; i++) {
      const top = fromY + rise * (i + 1);
      const h = top - fromY + 0.32;
      const cy = top - h / 2;
      const off = sign * (run * (i + 0.5));
      if (dir === 'x') this.box(lx + off, cy, lz, run, h, width, PALETTE.concrete, MAT.CONCRETE);
      else this.box(lx, cy, lz + off, width, h, run, PALETTE.concrete, MAT.CONCRETE);
    }
    return this;
  }

  /** Even spread of building plots inside a town radius. */
  spots(radius, spacing, jitter = 4) {
    const out = [];
    const n = Math.floor((radius * 2) / spacing);
    const start = -((n - 1) * spacing) / 2;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const lx = start + i * spacing + this.w.rng.range(-jitter, jitter);
        const lz = start + j * spacing + this.w.rng.range(-jitter, jitter);
        if (Math.hypot(lx, lz) > radius) continue;
        const [wx, wz] = this.pt(lx, lz);
        out.push({ x: wx, z: wz });
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------------------

export class World {
  constructor(seed = 20240816) {
    this.seed = seed >>> 0;
    this.rng = makeRng(this.seed);
    this.half = 236;
    this.colliders = [];
    this.chunkMap = new Map();
    this.chunks = [];
    this.lootSpots = [];
    this.spawnPoints = [];
    this.places = [];
    this.waterRects = [];
    this.minimap = { roads: [], buildings: [], water: [], places: [], trees: [] };
    this._build();
    this._buildGrid();
    this._finalizeChunks();
    this._stamp = new Int32Array(this.colliders.length);
    this._stampId = 1;
    this._scratch = [];
  }

  // --- geometry sinks -------------------------------------------------------

  mesh(x, z) {
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
    const key = cx * 1000 + cz;
    let c = this.chunkMap.get(key);
    if (!c) {
      c = { data: new MeshData(), cx, cz, x: (cx + 0.5) * CHUNK, z: (cz + 0.5) * CHUNK, y: 0, r: CHUNK };
      this.chunkMap.set(key, c);
      this.chunks.push(c);
    }
    return c.data;
  }

  collider(cx, cy, cz, sx, sy, sz, mat = MAT.CONCRETE) {
    this.colliders.push({
      minX: cx - sx / 2, maxX: cx + sx / 2,
      minY: cy - sy / 2, maxY: cy + sy / 2,
      minZ: cz - sz / 2, maxZ: cz + sz / 2,
      mat
    });
    return this.colliders.length - 1;
  }

  box(cx, cy, cz, sx, sy, sz, color, mat = MAT.CONCRETE, opts) {
    addBox(this.mesh(cx, cz), cx, cy, cz, sx, sy, sz, color, 0, (opts && opts.ao) || 0.18);
    if (!opts || opts.solid !== false) this.collider(cx, cy, cz, sx, sy, sz, mat);
    return this;
  }

  // --- build ---------------------------------------------------------------

  _build() {
    const rng = this.rng;
    this._terrain();
    this._roads();

    // Named locations. Layout is fixed so the map is learnable, contents vary.
    const towns = [
      { name: 'CLOCK TOWER', x: 0, z: 0, r: 46, kind: 'plaza' },
      { name: 'IRON FACTORY', x: 108, z: -104, r: 46, kind: 'factory' },
      { name: 'PEAK', x: -12, z: -150, r: 40, kind: 'town' },
      { name: 'VOLTAGE', x: 156, z: 18, r: 38, kind: 'power' },
      { name: 'CAPE PORT', x: 130, z: 136, r: 46, kind: 'port' },
      { name: 'RIM NAM', x: -6, z: 152, r: 40, kind: 'village' },
      { name: 'SENTOSA', x: -150, z: 44, r: 42, kind: 'town' },
      { name: 'MILL ROCK', x: -136, z: -118, r: 38, kind: 'mill' },
      { name: 'HANGAR 7', x: -158, z: 158, r: 44, kind: 'airfield' },
      { name: 'OUTPOST', x: 176, z: -170, r: 30, kind: 'camp' },
      { name: 'QUARRY', x: -80, z: -40, r: 28, kind: 'camp' },
      { name: 'MARINA', x: 60, z: 200, r: 26, kind: 'camp' }
    ];

    for (const t of towns) {
      this.places.push(t);
      this.minimap.places.push({ name: t.name, x: t.x, z: t.z });
      switch (t.kind) {
        case 'plaza': this._plaza(t); break;
        case 'factory': this._factory(t); break;
        case 'port': this._port(t); break;
        case 'power': this._power(t); break;
        case 'mill': this._mill(t); break;
        case 'airfield': this._airfield(t); break;
        case 'village': this._village(t); break;
        case 'camp': this._camp(t); break;
        default: this._town(t); break;
      }
    }

    this._scatter();
    this._boundary();

    // Deploy positions: spread around the island, never inside a structure.
    for (let i = 0; i < 220; i++) {
      const a = rng() * Math.PI * 2;
      const d = Math.sqrt(rng()) * (this.half - 26);
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      if (this.isClear(x, z, 2.2)) this.spawnPoints.push({ x, z });
    }
    if (!this.spawnPoints.length) this.spawnPoints.push({ x: 0, z: 60 });
  }

  _terrain() {
    const step = 8;
    const n = Math.ceil((this.half * 2) / step);
    const beach = this.half - 16;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const x = -this.half + i * step + step / 2;
        const z = -this.half + j * step + step / 2;
        const edge = Math.max(Math.abs(x), Math.abs(z));
        const nv = vnoise(x * 0.035, z * 0.035, this.seed);
        const nv2 = vnoise(x * 0.11, z * 0.11, this.seed + 7);
        let c;
        if (edge > beach) {
          c = mixColor(PALETTE.sand, PALETTE.grassC, clamp((beach + 16 - edge) / 16, 0, 1) * 0.35);
        } else {
          c = mixColor(PALETTE.grassC, PALETTE.grassB, nv);
          if (nv2 > 0.72) c = mixColor(c, PALETTE.dirt, (nv2 - 0.72) * 2.2);
          if (nv < 0.22) c = mixColor(c, PALETTE.grassA, 0.5);
        }
        addPlane(this.mesh(x, z), x, 0, z, step, step, c, shade(c, 0.94));
      }
    }
    // Surrounding sea: four large quads beyond the island edge. Parked in its
    // own chunk (it is always visible, so it must not drag town geometry along).
    const h = this.half, far = 900;
    const water = this.mesh(5000, 5000);
    const seaColor = PALETTE.water, deep = PALETTE.waterDeep;
    addPlane(water, 0, -1.1, (h + far) / 2 + h / 2, far * 2, far, deep, seaColor);
    addPlane(water, 0, -1.1, -((h + far) / 2 + h / 2), far * 2, far, deep, seaColor);
    addPlane(water, (h + far) / 2 + h / 2, -1.1, 0, far, far * 2, deep, seaColor);
    addPlane(water, -((h + far) / 2 + h / 2), -1.1, 0, far, far * 2, deep, seaColor);
    this.minimap.water.push({ x: 0, z: 0, half: h });

    // A wadeable lake, useful cover-free ground that slows you down.
    this._lake(-72, 96, 34, 24);
    this._lake(84, -34, 26, 20);
  }

  _lake(cx, cz, w, d) {
    this.waterRects.push({ minX: cx - w / 2, maxX: cx + w / 2, minZ: cz - d / 2, maxZ: cz + d / 2, depth: 0.75 });
    const step = 6;
    for (let x = -w / 2; x < w / 2; x += step) {
      for (let z = -d / 2; z < d / 2; z += step) {
        const wx = cx + x + step / 2, wz = cz + z + step / 2;
        const t = vnoise(wx * 0.2, wz * 0.2, this.seed + 3);
        addPlane(this.mesh(wx, wz), wx, -0.72, wz, step, step,
          mixColor(PALETTE.water, PALETTE.waterDeep, t), PALETTE.water);
      }
    }
    this.minimap.water.push({ x: cx, z: cz, w, d, lake: true });
  }

  _roads() {
    const paint = (x1, z1, x2, z2, width) => {
      const dx = x2 - x1, dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      const ux = dx / len, uz = dz / len;
      const step = 8;
      for (let t = 0; t < len; t += step) {
        const seg = Math.min(step, len - t);
        const cx = x1 + ux * (t + seg / 2), cz = z1 + uz * (t + seg / 2);
        const sx = Math.abs(ux) > 0.7 ? seg : width;
        const sz = Math.abs(ux) > 0.7 ? width : seg;
        const c = vnoise(cx * 0.3, cz * 0.3, this.seed + 11) > 0.6
          ? shade(PALETTE.road, 1.08) : PALETTE.road;
        addPlane(this.mesh(cx, cz), cx, 0.03, cz, sx, sz, c, shade(c, 0.9));
      }
      this.minimap.roads.push({ x1, z1, x2, z2, width });
    };
    // ring road + spokes, all axis aligned so it reads clearly on the minimap
    paint(-190, -60, 190, -60, 9);
    paint(-190, 70, 190, 70, 9);
    paint(-120, -200, -120, 200, 9);
    paint(120, -200, 120, 200, 9);
    paint(0, -200, 0, 200, 7);
    paint(-190, 0, 190, 0, 7);
    paint(120, -104, 190, -104, 6);
    paint(-158, 100, -158, 200, 6);
  }

  // --- location builders ---------------------------------------------------

  _town(t) {
    const rng = this.rng;
    const spots = this._gridSpots(t.x, t.z, t.r, 20, 3);
    for (const s of spots) {
      const roll = rng();
      if (roll < 0.5) this._house(s.x, s.z, rng.int(0, 3), 2);
      else if (roll < 0.82) this._house(s.x, s.z, rng.int(0, 3), 1);
      else this._shack(s.x, s.z, rng.int(0, 3));
    }
    for (let i = 0; i < 5; i++) {
      const a = rng() * 6.283, d = t.r * rng.range(0.4, 1);
      this._car(t.x + Math.cos(a) * d, t.z + Math.sin(a) * d, rng.int(0, 3));
    }
    for (let i = 0; i < 6; i++) {
      const a = rng() * 6.283, d = t.r * rng.range(0.3, 1);
      this._crate(t.x + Math.cos(a) * d, t.z + Math.sin(a) * d);
    }
  }

  _village(t) {
    const rng = this.rng;
    const spots = this._gridSpots(t.x, t.z, t.r, 16, 3);
    for (const s of spots) {
      if (rng() < 0.7) this._shack(s.x, s.z, rng.int(0, 3));
      else this._house(s.x, s.z, rng.int(0, 3), 1);
    }
    // a few raised platforms on stilts, fun to fight around
    for (let i = 0; i < 3; i++) {
      const f = new Frame(this, t.x + rng.range(-t.r, t.r), t.z + rng.range(-t.r, t.r), rng.int(0, 3));
      for (const [sx, sz] of [[-3, -3], [3, -3], [-3, 3], [3, 3]]) {
        f.box(sx, 1.4, sz, 0.5, 2.8, 0.5, PALETTE.wood, MAT.WOOD);
      }
      f.box(0, 2.95, 0, 8, 0.3, 8, PALETTE.wood, MAT.WOOD);
      f.roof(0, 4.6, 0, 8.6, 1.8, 8.6, PALETTE.roofB, false);
      f.stairs(0, -5.4, 'z', 1, 0, 3.1, 1.6);
      f.loot(0, 0, 1, 3.2);
      f.loot(2, 2, 2, 3.2);
    }
    for (let i = 0; i < 8; i++) {
      const a = rng() * 6.283, d = t.r * rng.range(0.2, 1.05);
      this._crate(t.x + Math.cos(a) * d, t.z + Math.sin(a) * d);
    }
  }

  _plaza(t) {
    const f = new Frame(this, t.x, t.z, 0);
    // paved plaza
    for (let i = -3; i <= 3; i++) {
      for (let j = -3; j <= 3; j++) {
        const x = t.x + i * 9, z = t.z + j * 9;
        addPlane(this.mesh(x, z), x, 0.04, z, 9, 9,
          shade(PALETTE.concrete, 0.92 + ((i + j) & 1) * 0.1), PALETTE.concrete);
      }
    }
    // the tower: four floors, exterior stairs, sniper roof
    const W = 13;
    for (let floor = 0; floor < 4; floor++) {
      const y = floor * 4.2;
      const wallH = 4.0;
      const gapsSide = [{ pos: 0, width: 4, bottom: 1.0, top: 2.6 }];
      const gapsFront = floor === 0
        ? [{ pos: 0, width: 2.4, bottom: 0, top: 3.0 }]
        : [{ pos: 0, width: 4, bottom: 1.0, top: 2.6 }];
      const c = floor % 2 ? PALETTE.wall2 : PALETTE.wall;
      f.wall(0, -W / 2, W, 'x', wallH, c, MAT.CONCRETE, gapsFront, 0.4, y + 0.16);
      f.wall(0, W / 2, W, 'x', wallH, c, MAT.CONCRETE, gapsSide, 0.4, y + 0.16);
      f.wall(-W / 2, 0, W, 'z', wallH, c, MAT.CONCRETE, gapsSide, 0.4, y + 0.16);
      f.wall(W / 2, 0, W, 'z', wallH, c, MAT.CONCRETE, gapsSide, 0.4, y + 0.16);
      // floor slab with a stair opening on one side
      f.box(-2.5, y + 0.05, 0, W - 8, 0.3, W, PALETTE.concrete, MAT.CONCRETE);
      f.box(4.2, y + 0.05, -4.2, 4.6, 0.3, W - 8.4, PALETTE.concrete, MAT.CONCRETE);
      f.stairs(4.2, 3.4, 'z', -1, y, y + 4.2, 3.6, 0.5);
      f.loot(-3, (floor % 2 ? 3 : -3), floor >= 2 ? 3 : 2, y + 0.3);
      f.loot(2, 4, floor >= 2 ? 2 : 1, y + 0.3);
    }
    const top = 4 * 4.2;
    f.box(0, top + 0.05, 0, W, 0.3, W, PALETTE.concrete, MAT.CONCRETE);
    for (const [dx, dz, sx, sz] of [[0, -W / 2, W, 0.4], [0, W / 2, W, 0.4], [-W / 2, 0, 0.4, W], [W / 2, 0, 0.4, W]]) {
      f.box(dx, top + 0.7, dz, sx, 1.1, sz, PALETTE.wall3, MAT.CONCRETE);
    }
    // clock faces + spire
    f.box(0, top + 4.4, 0, 6.4, 6.4, 6.4, PALETTE.wall, MAT.CONCRETE);
    for (const q of [0, 1, 2, 3]) {
      const ff = new Frame(this, t.x, t.z, q);
      ff.deco(0, top + 4.6, 3.3, 4.2, 4.2, 0.3, rgb(0xf2efe2));
      ff.deco(0, top + 4.6, 3.5, 0.35, 3.2, 0.2, rgb(0x2a2a2a));
      ff.deco(0.9, top + 4.6, 3.5, 2.2, 0.3, 0.2, rgb(0x2a2a2a));
    }
    addCylinder(this.mesh(t.x, t.z), t.x, top + 10, t.z, 0.1, 2.6, 5, 8, PALETTE.roofA);
    f.loot(0, 0, 3, top + 0.4);
    f.loot(3, 3, 3, top + 0.4);

    // surrounding shops
    for (const [dx, dz, q] of [[-30, -22, 0], [30, -22, 2], [-30, 24, 0], [30, 24, 2], [0, -34, 1], [0, 34, 3]]) {
      this._house(t.x + dx, t.z + dz, q, 2);
    }
    for (let i = 0; i < 8; i++) {
      const a = this.rng() * 6.283, d = this.rng.range(16, t.r);
      this._crate(t.x + Math.cos(a) * d, t.z + Math.sin(a) * d);
    }
    for (const [dx, dz] of [[-20, 0], [20, 0], [0, -20], [0, 20]]) this._sandbags(t.x + dx, t.z + dz, this.rng.int(0, 3));
  }

  _factory(t) {
    const f = new Frame(this, t.x, t.z, 0);
    const W = 44, D = 30, H = 9;
    // shell with two big roll-up doors
    f.wall(0, -D / 2, W, 'x', H, PALETTE.metal, MAT.METAL,
      [{ pos: -10, width: 7, bottom: 0, top: 6 }, { pos: 12, width: 7, bottom: 0, top: 6 }], 0.5);
    f.wall(0, D / 2, W, 'x', H, PALETTE.metal, MAT.METAL,
      [{ pos: 0, width: 8, bottom: 0, top: 6 }, { pos: -16, width: 4, bottom: 2, top: 5 }], 0.5);
    f.wall(-W / 2, 0, D, 'z', H, PALETTE.metal, MAT.METAL, [{ pos: 0, width: 6, bottom: 0, top: 5 }], 0.5);
    f.wall(W / 2, 0, D, 'z', H, PALETTE.metal, MAT.METAL, [{ pos: 4, width: 5, bottom: 2, top: 5.5 }], 0.5);
    // roof + catwalk
    f.box(0, H + 0.4, 0, W + 1, 0.5, D + 1, shade(PALETTE.metal, 0.9), MAT.METAL);
    f.box(0, 5.2, -8, W - 6, 0.3, 3.4, PALETTE.rust, MAT.METAL);
    f.deco(0, 5.9, -6.4, W - 6, 1.1, 0.16, PALETTE.rust);
    f.stairs(-W / 2 + 3, -8, 'x', 1, 0, 5.1, 3, 0.52);
    // interior cover: machinery + crate stacks
    for (let i = 0; i < 6; i++) {
      const x = -18 + i * 7.2;
      f.box(x, 1.5, 6, 4.4, 3, 5, i % 2 ? PALETTE.rust : shade(PALETTE.metal, 0.8), MAT.METAL);
      f.loot(x, 2.6, 2);
    }
    for (let i = 0; i < 4; i++) f.box(-14 + i * 9, 1.1, -2, 2.4, 2.2, 2.4, PALETTE.crate, MAT.WOOD);
    f.loot(0, 0, 3); f.loot(-16, 0, 2); f.loot(16, 2, 3); f.loot(6, 5.6, 3, 5.5);
    // silos + yard
    f.cylinder(-W / 2 - 9, 7, -6, 4.2, 14, shade(PALETTE.metal, 1.05));
    f.cylinder(-W / 2 - 9, 7, 6, 4.2, 14, shade(PALETTE.metal, 1.05));
    this._containers(t.x + 30, t.z + 24, 1);
    this._containers(t.x - 26, t.z + 26, 0);
    for (let i = 0; i < 6; i++) {
      const a = this.rng() * 6.283, d = this.rng.range(24, t.r + 6);
      this._crate(t.x + Math.cos(a) * d, t.z + Math.sin(a) * d);
    }
  }

  _port(t) {
    const rng = this.rng;
    // concrete quay
    for (let i = -2; i <= 2; i++) {
      for (let j = -1; j <= 2; j++) {
        const x = t.x + i * 14, z = t.z + j * 14;
        addPlane(this.mesh(x, z), x, 0.05, z, 14, 14, shade(PALETTE.tarmac, 1.1 + ((i + j) & 1) * 0.06), PALETTE.tarmac);
      }
    }
    for (let i = 0; i < 7; i++) {
      this._containers(t.x + rng.range(-32, 32), t.z + rng.range(-24, 28), rng.int(0, 3));
    }
    // warehouse
    const f = new Frame(this, t.x - 26, t.z - 20, 1);
    const W = 26, D = 18, H = 7;
    f.wall(0, -D / 2, W, 'x', H, PALETTE.wall3, MAT.METAL, [{ pos: 0, width: 6, bottom: 0, top: 5 }], 0.44);
    f.wall(0, D / 2, W, 'x', H, PALETTE.wall3, MAT.METAL, [{ pos: 6, width: 5, bottom: 0, top: 5 }], 0.44);
    f.wall(-W / 2, 0, D, 'z', H, PALETTE.wall3, MAT.METAL, [{ pos: 0, width: 4, bottom: 2, top: 5 }], 0.44);
    f.wall(W / 2, 0, D, 'z', H, PALETTE.wall3, MAT.METAL, [], 0.44);
    f.box(0, H + 0.3, 0, W + 1, 0.5, D + 1, shade(PALETTE.wall3, 0.86), MAT.METAL);
    for (let i = 0; i < 5; i++) f.box(-9 + i * 4.6, 1.2, rng.range(-5, 5), 2.6, 2.4, 2.6, PALETTE.crate, MAT.WOOD);
    f.loot(0, 0, 3); f.loot(-8, 4, 2); f.loot(8, -4, 2);
    // pier out over the sea
    const pier = new Frame(this, t.x + 20, t.z + 46, 0);
    for (let i = 0; i < 8; i++) {
      pier.box(0, 0.9, i * 7, 10, 0.4, 7, PALETTE.wood, MAT.WOOD);
      if (i % 2 === 0) {
        pier.box(-4.6, 0.4, i * 7, 0.5, 1.4, 0.5, PALETTE.wood, MAT.WOOD);
        pier.box(4.6, 0.4, i * 7, 0.5, 1.4, 0.5, PALETTE.wood, MAT.WOOD);
      }
      if (i === 5) { pier.loot(0, i * 7, 3, 1.2); }
    }
    pier.box(0, 2.4, 30, 6, 2.6, 8, PALETTE.rust, MAT.METAL);
    pier.loot(0, 20, 2, 1.2);
    // cranes
    for (const [dx, dz] of [[-14, 34], [30, 20]]) {
      const c = new Frame(this, t.x + dx, t.z + dz, 0);
      c.box(-3, 6, 0, 1.2, 12, 1.2, PALETTE.rust, MAT.METAL);
      c.box(3, 6, 0, 1.2, 12, 1.2, PALETTE.rust, MAT.METAL);
      c.box(0, 12.4, 0, 9, 1.2, 2.4, PALETTE.rust, MAT.METAL);
      c.box(0, 12.4, 9, 2, 1, 18, PALETTE.rust, MAT.METAL);
    }
    for (let i = 0; i < 8; i++) {
      const a = rng() * 6.283, d = rng.range(10, t.r);
      this._crate(t.x + Math.cos(a) * d, t.z + Math.sin(a) * d);
    }
  }

  _power(t) {
    const f = new Frame(this, t.x, t.z, 0);
    // control building
    const W = 22, D = 16, H = 6.4;
    f.wall(0, -D / 2, W, 'x', H, PALETTE.wall3, MAT.CONCRETE, [{ pos: -4, width: 2.6, bottom: 0, top: 3 }, { pos: 6, width: 3, bottom: 1.1, top: 2.6 }]);
    f.wall(0, D / 2, W, 'x', H, PALETTE.wall3, MAT.CONCRETE, [{ pos: 0, width: 3, bottom: 1.1, top: 2.6 }]);
    f.wall(-W / 2, 0, D, 'z', H, PALETTE.wall3, MAT.CONCRETE, [{ pos: 0, width: 2.6, bottom: 0, top: 3 }]);
    f.wall(W / 2, 0, D, 'z', H, PALETTE.wall3, MAT.CONCRETE, [{ pos: 0, width: 3, bottom: 1.1, top: 2.6 }]);
    f.box(0, H + 0.25, 0, W + 0.8, 0.4, D + 0.8, PALETTE.concrete, MAT.CONCRETE);
    f.box(2, 0.05, 0, 10, 0.3, D - 2, PALETTE.concrete, MAT.CONCRETE);
    f.stairs(W / 2 + 2, 0, 'x', -1, 0, H + 0.5, 3, 0.5);
    f.loot(0, 0, 3, 0.3); f.loot(-6, 4, 2, 0.3); f.loot(6, -4, 2, 0.3); f.loot(0, 0, 3, H + 0.7);
    // transformer yard
    for (let i = 0; i < 8; i++) {
      const x = -20 + (i % 4) * 12, z = 18 + Math.floor(i / 4) * 12;
      f.box(x, 1.7, z, 5, 3.4, 5, shade(PALETTE.metal, 0.85), MAT.METAL);
      f.deco(x, 3.8, z, 3, 0.9, 3, PALETTE.rust);
      if (i % 3 === 0) f.loot(x, z, 2);
    }
    // pylons marching off to the horizon
    for (let i = -3; i <= 3; i++) this._pylon(t.x - 40 + i * 30, t.z - 30);
    for (let i = 0; i < 5; i++) {
      const a = this.rng() * 6.283, d = this.rng.range(14, t.r);
      this._crate(t.x + Math.cos(a) * d, t.z + Math.sin(a) * d);
    }
  }

  _mill(t) {
    const f = new Frame(this, t.x, t.z, 0);
    f.cylinder(-10, 9, 0, 5.5, 18, shade(PALETTE.wall2, 1.02), MAT.CONCRETE, 16);
    f.cylinder(2, 8, 0, 5.5, 16, shade(PALETTE.wall2, 0.96), MAT.CONCRETE, 16);
    f.cylinder(14, 7, 0, 5.5, 14, shade(PALETTE.wall2, 1.05), MAT.CONCRETE, 16);
    // connecting gantry the player can climb for a height advantage
    f.box(2, 18.4, 0, 30, 0.6, 3.4, PALETTE.rust, MAT.METAL);
    f.stairs(-22, 0, 'x', 1, 0, 18.2, 3, 0.55);
    f.loot(2, 0, 3, 18.9); f.loot(8, 1, 3, 18.9);
    this._house(t.x + 22, t.z + 18, 2, 2);
    this._house(t.x - 18, t.z + 24, 0, 1);
    this._shack(t.x + 26, t.z - 16, 1);
    for (let i = 0; i < 7; i++) {
      const a = this.rng() * 6.283, d = this.rng.range(12, t.r);
      this._crate(t.x + Math.cos(a) * d, t.z + Math.sin(a) * d);
    }
  }

  _airfield(t) {
    // runway
    for (let i = 0; i < 14; i++) {
      const x = t.x - 40 + i * 12;
      addPlane(this.mesh(x, t.z), x, 0.05, t.z, 12, 26, PALETTE.tarmac, shade(PALETTE.tarmac, 1.15));
      if (i % 2 === 0) addPlane(this.mesh(x, t.z), x, 0.07, t.z, 5, 1.1, PALETTE.roadLine);
    }
    // two open hangars
    for (const [dx, dz, q] of [[-30, -26, 0], [26, -26, 0]]) {
      const f = new Frame(this, t.x + dx, t.z + dz, q);
      const W = 30, D = 20, H = 10;
      f.wall(0, -D / 2, W, 'x', H, PALETTE.metal, MAT.METAL, [], 0.5);
      f.wall(-W / 2, 0, D, 'z', H, PALETTE.metal, MAT.METAL, [{ pos: 0, width: 5, bottom: 0, top: 4.5 }], 0.5);
      f.wall(W / 2, 0, D, 'z', H, PALETTE.metal, MAT.METAL, [{ pos: 0, width: 5, bottom: 0, top: 4.5 }], 0.5);
      // open front (that is the point of a hangar) with a header beam
      f.box(0, H - 0.9, D / 2, W, 1.6, 0.5, shade(PALETTE.metal, 0.9), MAT.METAL);
      f.box(0, H + 0.5, 0, W + 1, 0.6, D + 1, shade(PALETTE.metal, 0.86), MAT.METAL);
      f.box(-8, 1.3, 2, 5, 2.6, 5, PALETTE.crate, MAT.WOOD);
      f.box(8, 1.3, -2, 4, 2.6, 4, PALETTE.crate, MAT.WOOD);
      f.loot(0, 0, 3); f.loot(-10, -5, 2); f.loot(10, 5, 3);
    }
    // control tower
    const c = new Frame(this, t.x + 2, t.z + 30, 0);
    c.box(0, 4, 0, 8, 8, 8, PALETTE.wall3, MAT.CONCRETE);
    c.box(0, 9.2, 0, 12, 2.6, 12, shade(PALETTE.wall, 1.02), MAT.CONCRETE);
    c.deco(0, 9.4, 6.1, 11, 1.8, 0.2, PALETTE.glass);
    c.box(0, 10.8, 0, 12.6, 0.5, 12.6, PALETTE.concrete, MAT.CONCRETE);
    c.stairs(-7.5, 0, 'x', 1, 0, 10.6, 2.6, 0.5);
    c.loot(0, 0, 3, 11.2); c.loot(3, 3, 3, 11.2);
    this._containers(t.x - 4, t.z - 4, 1);
    for (let i = 0; i < 6; i++) {
      const a = this.rng() * 6.283, d = this.rng.range(16, t.r);
      this._crate(t.x + Math.cos(a) * d, t.z + Math.sin(a) * d);
    }
  }

  _camp(t) {
    const rng = this.rng;
    this._shack(t.x, t.z, rng.int(0, 3));
    this._shack(t.x + rng.range(-18, 18), t.z + rng.range(-18, 18), rng.int(0, 3));
    for (let i = 0; i < 3; i++) this._sandbags(t.x + rng.range(-16, 16), t.z + rng.range(-16, 16), rng.int(0, 3));
    this._containers(t.x + rng.range(-20, 20), t.z + rng.range(-20, 20), rng.int(0, 3));
    for (let i = 0; i < 5; i++) {
      const a = rng() * 6.283, d = rng.range(4, t.r);
      this._crate(t.x + Math.cos(a) * d, t.z + Math.sin(a) * d);
    }
  }

  /** Jittered grid of building plots inside a circular town area. */
  _gridSpots(cx, cz, radius, spacing, jitter) {
    const out = [];
    const n = Math.max(2, Math.floor((radius * 2) / spacing));
    const start = -((n - 1) * spacing) / 2;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const x = cx + start + i * spacing + this.rng.range(-jitter, jitter);
        const z = cz + start + j * spacing + this.rng.range(-jitter, jitter);
        if (Math.hypot(x - cx, z - cz) > radius) continue;
        if (Math.abs(x) > this.half - 14 || Math.abs(z) > this.half - 14) continue;
        out.push({ x, z });
      }
    }
    return out;
  }

  // --- individual structures ----------------------------------------------

  _house(x, z, q, floors) {
    if (!this.isClear(x, z, 8.5)) return;
    const rng = this.rng;
    const f = new Frame(this, x, z, q);
    const W = rng.int(10, 13), D = rng.int(8, 11);
    const wallColor = rng.pick([PALETTE.wall, PALETTE.wall2, PALETTE.wall3]);
    const roofColor = rng.pick([PALETTE.roofA, PALETTE.roofB, PALETTE.roofC]);
    const H = 3.4;
    for (let fl = 0; fl < floors; fl++) {
      const y = fl * (H + 0.3);
      const door = fl === 0
        ? [{ pos: rng.range(-2, 2), width: 2.2, bottom: 0, top: 2.6 }]
        : [{ pos: 0, width: 3.2, bottom: 1.0, top: 2.4 }];
      const win = [{ pos: rng.range(-2, 2), width: 2.6, bottom: 1.0, top: 2.4 }];
      const win2 = [{ pos: rng.range(-2, 2), width: 2.6, bottom: 1.0, top: 2.4 }];
      f.wall(0, -D / 2, W, 'x', H, wallColor, MAT.CONCRETE, door, 0.36, y + 0.16);
      f.wall(0, D / 2, W, 'x', H, wallColor, MAT.CONCRETE, win, 0.36, y + 0.16);
      f.wall(-W / 2, 0, D, 'z', H, wallColor, MAT.CONCRETE, win2, 0.36, y + 0.16);
      f.wall(W / 2, 0, D, 'z', H, wallColor, MAT.CONCRETE,
        fl === 0 ? [] : [{ pos: 0, width: 2.6, bottom: 1.0, top: 2.4 }], 0.36, y + 0.16);
      // slab (ground floor slab is the whole footprint; upper floors leave a stair well)
      if (fl === 0) {
        f.box(0, 0.05, 0, W, 0.3, D, PALETTE.concrete, MAT.CONCRETE);
      } else {
        f.box(-1.6, y + 0.05, 0, W - 3.2, 0.3, D, shade(PALETTE.wood, 1.05), MAT.WOOD);
        f.box(W / 2 - 1.6, y + 0.05, -D / 4, 3.2, 0.3, D / 2, shade(PALETTE.wood, 1.05), MAT.WOOD);
      }
      if (fl < floors - 1) f.stairs(W / 2 - 1.6, D / 2 - 1.5, 'z', -1, y + 0.2, y + H + 0.5, 2.6, 0.46);
      // interior partition for room-to-room fights
      f.box(rng.range(-2, 2), y + H / 2 + 0.2, 0, 0.3, H, D - 4, shade(wallColor, 0.94), MAT.CONCRETE);
      f.loot(rng.range(-W / 2 + 2, W / 2 - 2), rng.range(-D / 2 + 2, D / 2 - 2), floors > 1 ? 2 : 1, y + 0.3);
      if (rng() < 0.6) f.loot(rng.range(-W / 2 + 2, W / 2 - 2), rng.range(-D / 2 + 2, D / 2 - 2), 1, y + 0.3);
    }
    const top = floors * (H + 0.3);
    if (this.rng() < 0.55) {
      f.roof(0, top + 0.16, 0, W + 1, 2.6, D + 1, roofColor);
      f.deco(0, top + 0.3, 0, W + 1.2, 0.3, D + 1.2, shade(roofColor, 0.8));
    } else {
      f.box(0, top + 0.3, 0, W + 0.6, 0.4, D + 0.6, shade(roofColor, 1.05), MAT.CONCRETE);
      for (const [dx, dz, sx, sz] of [[0, -D / 2, W, 0.3], [0, D / 2, W, 0.3], [-W / 2, 0, 0.3, D], [W / 2, 0, 0.3, D]]) {
        f.box(dx, top + 0.9, dz, sx, 0.9, sz, shade(roofColor, 0.9), MAT.CONCRETE);
      }
      f.loot(0, 0, 2, top + 0.6);
    }
    this.minimap.buildings.push({ x, z, w: q % 2 ? D : W, d: q % 2 ? W : D, floors });
  }

  _shack(x, z, q) {
    if (!this.isClear(x, z, 6.2)) return;
    const f = new Frame(this, x, z, q);
    const W = 8, D = 7, H = 2.9;
    const c = this.rng.pick([PALETTE.wood, shade(PALETTE.wood, 1.15), PALETTE.wall2]);
    f.wall(0, -D / 2, W, 'x', H, c, MAT.WOOD, [{ pos: 0, width: 2, bottom: 0, top: 2.3 }], 0.3);
    f.wall(0, D / 2, W, 'x', H, c, MAT.WOOD, [{ pos: 1, width: 2, bottom: 1, top: 2.2 }], 0.3);
    f.wall(-W / 2, 0, D, 'z', H, c, MAT.WOOD, [], 0.3);
    f.wall(W / 2, 0, D, 'z', H, c, MAT.WOOD, [{ pos: 0, width: 1.8, bottom: 1, top: 2.2 }], 0.3);
    f.box(0, 0.05, 0, W, 0.3, D, shade(PALETTE.wood, 0.9), MAT.WOOD);
    f.roof(0, H + 0.2, 0, W + 0.8, 1.6, D + 0.8, PALETTE.rust);
    f.loot(this.rng.range(-2, 2), this.rng.range(-2, 2), 1, 0.3);
    if (this.rng() < 0.4) f.loot(0, 1.5, 2, 0.3);
    this.minimap.buildings.push({ x, z, w: q % 2 ? D : W, d: q % 2 ? W : D, floors: 1 });
  }

  _containers(x, z, q) {
    if (!this.isClear(x, z, 9)) return;
    const f = new Frame(this, x, z, q);
    const colors = [PALETTE.container, rgb(0xa8482f), rgb(0x35618f), rgb(0xb08a2e)];
    const n = this.rng.int(1, 3);
    for (let i = 0; i < n; i++) {
      const c = this.rng.pick(colors);
      const dx = i === 2 ? this.rng.range(-1.5, 1.5) : 0;
      f.box(dx, 1.4 + i * 2.9, 0, 12, 2.8, 5, c, MAT.METAL);
      f.deco(dx, 1.4 + i * 2.9, 2.6, 12.1, 2.5, 0.15, shade(c, 0.85));
    }
    // ramp of stacked crates so the top is reachable
    f.box(-7.4, 0.7, 0, 2.4, 1.4, 2.4, PALETTE.crate, MAT.WOOD);
    f.box(-7.4, 2.1, -2.6, 2.4, 1.4, 2.4, PALETTE.crate, MAT.WOOD);
    f.loot(0, 0, 2, 2.9 * n + 0.1);
    f.loot(this.rng.range(-4, 4), 4, 2, 0.2);
    this.minimap.buildings.push({ x, z, w: q % 2 ? 5 : 12, d: q % 2 ? 12 : 5, floors: 1 });
  }

  _sandbags(x, z, q) {
    const f = new Frame(this, x, z, q);
    f.box(0, 0.55, 0, 5.5, 1.1, 1.2, rgb(0x8f8261), MAT.DIRT);
    f.box(-3.1, 0.45, 1.6, 1.2, 0.9, 3.2, rgb(0x8f8261), MAT.DIRT);
    f.loot(0, 2.2, 1, 0.2);
  }

  _crate(x, z) {
    if (!this.isClear(x, z, 2.4)) return;
    const f = new Frame(this, x, z, this.rng.int(0, 3));
    const h = this.rng() < 0.5 ? 1.2 : 1.8;
    f.box(0, h / 2, 0, 1.8, h, 1.8, this.rng.pick([PALETTE.crate, PALETTE.wood, shade(PALETTE.crate, 0.85)]), MAT.WOOD);
    if (this.rng() < 0.5) this.lootSpots.push({ x: x + 1.6, y: 0.2, z: z + 1.2, tier: 1 });
  }

  _car(x, z, q) {
    if (!this.isClear(x, z, 4)) return;
    const f = new Frame(this, x, z, q);
    const body = this.rng.pick([rgb(0x9c3b34), rgb(0x2f5a86), rgb(0xd6d2c4), rgb(0x3f4a3c), rgb(0x8a8f94)]);
    f.box(0, 0.75, 0, 4.6, 1.0, 2.1, body, MAT.METAL);
    f.box(-0.2, 1.5, 0, 2.4, 0.9, 2.0, shade(body, 0.8), MAT.METAL);
    f.deco(0.95, 1.5, 0, 0.2, 0.7, 1.8, PALETTE.glass);
    for (const [dx, dz] of [[1.5, 1.05], [1.5, -1.05], [-1.5, 1.05], [-1.5, -1.05]]) {
      f.deco(dx, 0.42, dz, 0.9, 0.84, 0.34, rgb(0x1c1c1e));
    }
    if (this.rng() < 0.5) this.lootSpots.push({ x: x + 2.6, y: 0.2, z, tier: 1 });
  }

  _pylon(x, z) {
    const f = new Frame(this, x, z, 0);
    for (const [dx, dz] of [[-2, -2], [2, -2], [-2, 2], [2, 2]]) {
      f.box(dx, 9, dz, 0.5, 18, 0.5, PALETTE.metal, MAT.METAL);
    }
    f.deco(0, 12, 0, 12, 0.5, 0.5, PALETTE.metal);
    f.deco(0, 15, 0, 9, 0.4, 0.4, PALETTE.metal);
    f.box(0, 18.3, 0, 5, 0.6, 5, PALETTE.metal, MAT.METAL);
  }

  _scatter() {
    const rng = this.rng;
    // trees
    for (let i = 0; i < 1100; i++) {
      const x = rng.range(-this.half + 6, this.half - 6);
      const z = rng.range(-this.half + 6, this.half - 6);
      const density = vnoise(x * 0.022, z * 0.022, this.seed + 21);
      if (density < 0.38) continue;
      if (!this.isClear(x, z, 3.4)) continue;
      if (this.waterDepth(x, z) > 0) continue;
      const kind = rng() < 0.55 ? 'pine' : 'round';
      const m = treeMesh(rng, kind);
      this.mesh(x, z).merge(m, x, 0, z);
      this.collider(x, 4, z, 1.0, 8, 1.0, MAT.WOOD);
      this.minimap.trees.push({ x, z });
    }
    // rocks + bushes
    for (let i = 0; i < 200; i++) {
      const x = rng.range(-this.half + 4, this.half - 4);
      const z = rng.range(-this.half + 4, this.half - 4);
      if (!this.isClear(x, z, 3)) continue;
      if (this.waterDepth(x, z) > 0) continue;
      const m = rockMesh(rng);
      this.mesh(x, z).merge(m, x, 0, z);
      this.collider(x, 0.9, z, 3.2, 1.8, 3.2, MAT.STONE);
    }
    for (let i = 0; i < 320; i++) {
      const x = rng.range(-this.half + 4, this.half - 4);
      const z = rng.range(-this.half + 4, this.half - 4);
      if (!this.isClear(x, z, 2)) continue;
      if (this.waterDepth(x, z) > 0) continue;
      const c = mixColor(PALETTE.grassA, PALETTE.grassC, rng());
      addSphere(this.mesh(x, z), x, rng.range(0.5, 0.9), z, rng.range(0.9, 1.6), 5, 7, c);
    }
    // loose loot in the open so early fights are not only in towns
    for (let i = 0; i < 90; i++) {
      const x = rng.range(-this.half + 20, this.half - 20);
      const z = rng.range(-this.half + 20, this.half - 20);
      if (this.waterDepth(x, z) > 0) continue;
      if (!this.isClear(x, z, 2)) continue;
      this.lootSpots.push({ x, y: 0.2, z, tier: rng() < 0.2 ? 2 : 1 });
    }
  }

  _boundary() {
    // Invisible-but-solid island edge, dressed with rocks so it reads as terrain.
    const h = this.half;
    const t = 6;
    this.collider(0, 8, h + t / 2, h * 2 + t * 2, 16, t, MAT.STONE);
    this.collider(0, 8, -h - t / 2, h * 2 + t * 2, 16, t, MAT.STONE);
    this.collider(h + t / 2, 8, 0, t, 16, h * 2 + t * 2, MAT.STONE);
    this.collider(-h - t / 2, 8, 0, t, 16, h * 2 + t * 2, MAT.STONE);
    for (let i = -h; i <= h; i += 11) {
      for (const [x, z] of [[i, h - 1], [i, -h + 1], [h - 1, i], [-h + 1, i]]) {
        const m = rockMesh(this.rng);
        this.mesh(x, z).merge(m, x, 0, z);
      }
    }
    // Sand skirt so the shoreline meets the sea instead of showing a gap.
    const skirt = rgb(0xcdb884);
    for (let i = -h; i < h; i += 32) {
      addBox(this.mesh(i + 16, h), i + 16, -0.7, h, 32, 1.4, 2.6, skirt);
      addBox(this.mesh(i + 16, -h), i + 16, -0.7, -h, 32, 1.4, 2.6, skirt);
      addBox(this.mesh(h, i + 16), h, -0.7, i + 16, 2.6, 1.4, 32, skirt);
      addBox(this.mesh(-h, i + 16), -h, -0.7, i + 16, 2.6, 1.4, 32, skirt);
    }
  }

  // --- queries -------------------------------------------------------------

  /** True when no existing collider overlaps the footprint (used at build time). */
  isClear(x, z, radius) {
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      if (c.minY > 6) continue;
      if (x + radius > c.minX && x - radius < c.maxX && z + radius > c.minZ && z - radius < c.maxZ) return false;
    }
    return true;
  }

  waterDepth(x, z) {
    for (const r of this.waterRects) {
      if (x > r.minX && x < r.maxX && z > r.minZ && z < r.maxZ) return r.depth;
    }
    return 0;
  }

  /** Terrain height under a point (lake beds sit below zero). */
  groundY(x, z) {
    const d = this.waterDepth(x, z);
    return d > 0 ? -d : 0;
  }

  _buildGrid() {
    const span = this.half + 40;
    const cols = Math.ceil((span * 2) / GRID_CELL);
    const buckets = new Array(cols * cols);
    const grid = { cols, span, cell: GRID_CELL, buckets };
    const idxOf = (v) => clamp(Math.floor((v + span) / GRID_CELL), 0, cols - 1);
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      const x0 = idxOf(c.minX), x1 = idxOf(c.maxX);
      const z0 = idxOf(c.minZ), z1 = idxOf(c.maxZ);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gz = z0; gz <= z1; gz++) {
          const k = gx * cols + gz;
          let b = buckets[k];
          if (!b) { b = []; buckets[k] = b; }
          b.push(i);
        }
      }
    }
    grid.idxOf = idxOf;
    this.grid = grid;
  }

  _finalizeChunks() {
    for (const c of this.chunks) {
      const p = c.data.pos;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < p.length; i += 3) {
        if (p[i] < minX) minX = p[i];
        if (p[i] > maxX) maxX = p[i];
        if (p[i + 1] < minY) minY = p[i + 1];
        if (p[i + 1] > maxY) maxY = p[i + 1];
        if (p[i + 2] < minZ) minZ = p[i + 2];
        if (p[i + 2] > maxZ) maxZ = p[i + 2];
      }
      if (!p.length) { minX = maxX = c.x; minY = maxY = 0; minZ = maxZ = c.z; }
      c.x = (minX + maxX) / 2;
      c.y = (minY + maxY) / 2;
      c.z = (minZ + maxZ) / 2;
      c.r = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2 + 1;
    }
    // Biggest chunks first: the sea quad chunk is huge and cheap to reject.
    this.chunks.sort((a, b) => a.r - b.r);
  }

  /** Collects colliders overlapping an XZ region into `out` (reused array). */
  queryRegion(minX, minZ, maxX, maxZ, out) {
    out.length = 0;
    const g = this.grid;
    const x0 = g.idxOf(minX), x1 = g.idxOf(maxX);
    const z0 = g.idxOf(minZ), z1 = g.idxOf(maxZ);
    const stamp = this._stamp;
    const id = ++this._stampId;
    for (let gx = x0; gx <= x1; gx++) {
      for (let gz = z0; gz <= z1; gz++) {
        const b = g.buckets[gx * g.cols + gz];
        if (!b) continue;
        for (let i = 0; i < b.length; i++) {
          const ci = b[i];
          if (stamp[ci] === id) continue;
          stamp[ci] = id;
          out.push(this.colliders[ci]);
        }
      }
    }
    return out;
  }

  /**
   * Ray cast against the world (colliders + ground plane).
   * Returns {t, box, mat} or null. Uses a 2D DDA so long shots stay cheap.
   */
  raycast(ox, oy, oz, dx, dy, dz, maxDist) {
    let bestT = maxDist;
    let bestBox = null;
    let bestMat = -1;

    if (dy < -1e-6) {
      const t = -oy / dy;
      if (t >= 0 && t < bestT) {
        const hx = ox + dx * t, hz = oz + dz * t;
        if (Math.abs(hx) < this.half + 4 && Math.abs(hz) < this.half + 4) {
          bestT = t; bestBox = null; bestMat = MAT.DIRT;
        }
      }
    }

    const g = this.grid;
    const cell = g.cell;
    const stamp = this._stamp;
    const id = ++this._stampId;
    let gx = g.idxOf(ox), gz = g.idxOf(oz);
    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
    const invDx = dx !== 0 ? 1 / dx : 0;
    const invDz = dz !== 0 ? 1 / dz : 0;
    const cellMinX = -g.span + gx * cell, cellMinZ = -g.span + gz * cell;
    let tMaxX = stepX === 0 ? Infinity
      : ((stepX > 0 ? cellMinX + cell : cellMinX) - ox) * invDx;
    let tMaxZ = stepZ === 0 ? Infinity
      : ((stepZ > 0 ? cellMinZ + cell : cellMinZ) - oz) * invDz;
    const tDeltaX = stepX === 0 ? Infinity : Math.abs(cell * invDx);
    const tDeltaZ = stepZ === 0 ? Infinity : Math.abs(cell * invDz);
    let travelled = 0;
    let guard = 0;

    while (travelled <= bestT && guard++ < 4096) {
      const b = g.buckets[gx * g.cols + gz];
      if (b) {
        for (let i = 0; i < b.length; i++) {
          const ci = b[i];
          if (stamp[ci] === id) continue;
          stamp[ci] = id;
          const box = this.colliders[ci];
          const t = rayBox(ox, oy, oz, dx, dy, dz, box, bestT);
          if (t >= 0 && t < bestT) { bestT = t; bestBox = box; bestMat = box.mat; }
        }
      }
      // advance to the next cell
      if (tMaxX < tMaxZ) {
        travelled = tMaxX;
        gx += stepX;
        tMaxX += tDeltaX;
      } else {
        travelled = tMaxZ;
        gz += stepZ;
        tMaxZ += tDeltaZ;
      }
      if (gx < 0 || gz < 0 || gx >= g.cols || gz >= g.cols) break;
    }
    if (bestT >= maxDist && bestMat === -1) return null;
    return { t: bestT, box: bestBox, mat: bestMat };
  }

  /** Fast boolean line of sight between two points. */
  hasLineOfSight(ax, ay, az, bx, by, bz) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const d = Math.hypot(dx, dy, dz);
    if (d < 0.001) return true;
    const hit = this.raycast(ax, ay, az, dx / d, dy / d, dz / d, d - 0.35);
    return !hit;
  }

  /** Nearest named place to a point, for the HUD location readout. */
  placeAt(x, z) {
    let best = null, bestD = Infinity;
    for (const p of this.places) {
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < bestD) { bestD = d; best = p; }
    }
    return bestD < 70 ? best.name : 'WILDERNESS';
  }
}
