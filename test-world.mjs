// Headless smoke test for the map generator + ray casts (no WebGL involved).
import { World } from '../src/world.js';

const t0 = Date.now();
const w = new World(20240816);
const t1 = Date.now();

let verts = 0, tris = 0;
for (const c of w.chunks) { verts += c.data.vertexCount; tris += c.data.indexCount / 3; }

console.log('build ms      :', t1 - t0);
console.log('chunks        :', w.chunks.length);
console.log('vertices      :', verts.toLocaleString());
console.log('triangles     :', tris.toLocaleString());
console.log('colliders     :', w.colliders.length.toLocaleString());
console.log('loot spots    :', w.lootSpots.length);
console.log('spawn points  :', w.spawnPoints.length);
console.log('places        :', w.places.length);
console.log('max chunk vert:', Math.max(...w.chunks.map((c) => c.data.vertexCount)).toLocaleString());

// Determinism
const w2 = new World(20240816);
console.log('deterministic :', w2.colliders.length === w.colliders.length &&
  w2.lootSpots.length === w.lootSpots.length &&
  Math.abs(w2.spawnPoints[0].x - w.spawnPoints[0].x) < 1e-9);

// Ray casts: straight down from high up should always hit something (ground).
let hits = 0, misses = 0;
for (let i = 0; i < 2000; i++) {
  const x = -200 + Math.random() * 400;
  const z = -200 + Math.random() * 400;
  const r = w.raycast(x, 60, z, 0, -1, 0, 200);
  if (r) hits++; else misses++;
}
console.log('down rays     :', hits, 'hit /', misses, 'missed (expect 0 missed)');

// Horizontal rays must terminate and be cheap.
const tr0 = Date.now();
let blocked = 0;
for (let i = 0; i < 20000; i++) {
  const a = Math.random() * Math.PI * 2;
  const r = w.raycast(0, 1.5, 0, Math.cos(a), 0, Math.sin(a), 300);
  if (r) blocked++;
}
const tr1 = Date.now();
console.log('20k rays ms   :', tr1 - tr0, '| blocked:', blocked);

// No spawn point may start inside a collider.
let bad = 0;
const out = [];
for (const s of w.spawnPoints) {
  w.queryRegion(s.x - 0.6, s.z - 0.6, s.x + 0.6, s.z + 0.6, out);
  for (const c of out) {
    if (c.minY < 1.6 && c.maxY > 0.2 &&
        s.x + 0.5 > c.minX && s.x - 0.5 < c.maxX &&
        s.z + 0.5 > c.minZ && s.z - 0.5 < c.maxZ) { bad++; break; }
  }
}
console.log('bad spawns    :', bad, '(expect 0)');

// Loot spots should not be buried in geometry either.
let buried = 0;
for (const l of w.lootSpots) {
  w.queryRegion(l.x - 0.4, l.z - 0.4, l.x + 0.4, l.z + 0.4, out);
  for (const c of out) {
    if (l.y + 0.35 > c.minY && l.y < c.maxY - 0.02 &&
        l.x > c.minX && l.x < c.maxX && l.z > c.minZ && l.z < c.maxZ) { buried++; break; }
  }
}
console.log('buried loot   :', buried, '/', w.lootSpots.length);

console.log('place lookup  :', w.placeAt(0, 0), '|', w.placeAt(130, 136), '|', w.placeAt(-220, -220));
console.log('water depth   :', w.waterDepth(-72, 96).toFixed(2), '(lake) /', w.waterDepth(0, 0), '(land)');
