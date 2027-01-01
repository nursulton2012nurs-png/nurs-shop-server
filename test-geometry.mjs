// Winding test. Back-face culling is on, so every triangle's winding normal
// must agree with the outward vertex normals the builders author. A primitive
// wound the wrong way is invisible in game, which is very hard to spot by
// reading code - so it gets checked here instead.

import {
  MeshData, addBox, addRoof, addPlane, addCylinder, addSphere,
  unitBox, unitCylinder, unitSphere, unitQuadXZ, treeMesh, rockMesh, crateMesh
} from '../src/geometry.js';
import { weaponMesh, lootMesh, WEAPONS } from '../src/weapons.js';
import { makeRng } from '../src/math.js';

function audit(name, m) {
  let bad = 0, total = 0, degenerate = 0;
  for (let i = 0; i < m.idx.length; i += 3) {
    const [a, b, c] = [m.idx[i], m.idx[i + 1], m.idx[i + 2]];
    const p = (k) => [m.pos[k * 3], m.pos[k * 3 + 1], m.pos[k * 3 + 2]];
    const n = (k) => [m.nrm[k * 3], m.nrm[k * 3 + 1], m.nrm[k * 3 + 2]];
    const [ax, ay, az] = p(a), [bx, by, bz] = p(b), [cx, cy, cz] = p(c);
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - bx, vy = cy - by, vz = cz - bz;
    // winding normal (right-hand rule => front face when counter-clockwise)
    const wx = uy * vz - uz * vy;
    const wy = uz * vx - ux * vz;
    const wz = ux * vy - uy * vx;
    const wl = Math.hypot(wx, wy, wz);
    total++;
    if (wl < 1e-9) { degenerate++; continue; }
    // averaged authored normal
    const na = n(a), nb = n(b), nc = n(c);
    const mx = (na[0] + nb[0] + nc[0]) / 3;
    const my = (na[1] + nb[1] + nc[1]) / 3;
    const mz = (na[2] + nb[2] + nc[2]) / 3;
    const ml = Math.hypot(mx, my, mz);
    if (ml < 1e-9) continue;
    const dot = (wx * mx + wy * my + wz * mz) / (wl * ml);
    if (dot < 0.02) bad++;
  }
  const ok = bad === 0;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name.padEnd(22)} tris ${String(total).padStart(6)}  ` +
    `wrong-winding ${bad}${degenerate ? `  degenerate ${degenerate}` : ''}`);
  return ok;
}

const rng = makeRng(7);
let pass = true;

pass = audit('unitBox', unitBox()) && pass;
pass = audit('unitCylinder', unitCylinder(12)) && pass;
pass = audit('unitSphere', unitSphere(8, 12)) && pass;
pass = audit('unitQuadXZ', unitQuadXZ()) && pass;

pass = audit('addBox yaw', addBox(new MeshData(), 1, 2, 3, 2, 3, 4, [1, 1, 1], 0.7, 0.2)) && pass;
pass = audit('addPlane', addPlane(new MeshData(), 0, 0, 0, 8, 8, [1, 1, 1])) && pass;
for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
  pass = audit(`addRoof yaw=${yaw.toFixed(2)}`,
    addRoof(new MeshData(), 0, 3, 0, 10, 2.5, 8, [1, 1, 1], yaw)) && pass;
}
pass = audit('addCylinder cone', addCylinder(new MeshData(), 0, 4, 0, 0.1, 3, 8, 9, [1, 1, 1])) && pass;
pass = audit('addSphere', addSphere(new MeshData(), 1, 2, 3, 2.5, 6, 9, [1, 1, 1])) && pass;

pass = audit('treeMesh pine', treeMesh(rng, 'pine')) && pass;
pass = audit('treeMesh round', treeMesh(rng, 'round')) && pass;
pass = audit('rockMesh', rockMesh(rng)) && pass;
pass = audit('crateMesh', crateMesh()) && pass;

for (const id of Object.keys(WEAPONS)) {
  pass = audit('weapon:' + id, weaponMesh(id)) && pass;
}
for (const kind of ['ammo', 'armor', 'helmet', 'medkit', 'bandage', 'mushroom', 'grenade', 'gloo']) {
  pass = audit('loot:' + kind, lootMesh(kind)) && pass;
}

// The generated island as a whole.
const { World } = await import('../src/world.js');
const w = new World(20240816);
let worldBad = 0;
for (const c of w.chunks) {
  const before = pass;
  if (!audit('chunk ' + c.cx + ',' + c.cz, c.data)) { worldBad++; pass = false; }
  else pass = before;
}
console.log(`\nworld chunks with bad winding: ${worldBad}/${w.chunks.length}`);
console.log(pass ? '\nALL GEOMETRY OK' : '\nGEOMETRY FAILURES FOUND');
process.exit(pass ? 0 : 1);
