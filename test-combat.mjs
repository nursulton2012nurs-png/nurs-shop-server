// Combat maths: hit zones, armour, range falloff, cover and gloo walls.
// Both duellists are teleported to verified open ground so the only thing
// under test is the shot resolution itself.

import { installDom, makeHud, makeInput } from './glstub.mjs';

const canvas = installDom();
const { Game } = await import('../src/game.js');
const { WEAPONS, damageAtRange } = await import('../src/weapons.js');
const { MAX_HP } = await import('../src/entity.js');

const hud = makeHud();
const input = makeInput();
const settings = { fov: 78, quality: { dpr: 1, viewDistance: 300 }, sensitivity: 1 };
const game = new Game(canvas, hud, settings);
game.buildWorld(20240816);
game.startMatch({ bots: 1, difficulty: 0.5, seed: 31337, name: 'RANGE' });
game.state = 'playing';

const player = game.player;
const target = game.bots[0];
player.skydive = null;
target.skydive = null;

let fails = 0;
const check = (cond, msg) => { if (!cond) { fails++; console.log('  FAIL ' + msg); } else console.log('  ok   ' + msg); };

/** Finds open ground where two characters `dist` apart can see each other. */
function place(dist) {
  const w = game.world;
  for (let tries = 0; tries < 4000; tries++) {
    const a = (tries * 0.618) % 1 * Math.PI * 2;
    const r = 30 + (tries % 90) * 2;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const x2 = x + dist, z2 = z;
    if (!w.isClear(x, z, 2) || !w.isClear(x2, z2, 2)) continue;
    if (Math.abs(x2) > w.half - 10) continue;
    if (!w.hasLineOfSight(x, 1.5, z, x2, 1.5, z2)) continue;
    if (w.waterDepth(x, z) > 0 || w.waterDepth(x2, z2) > 0) continue;
    return [{ x, z }, { x: x2, z: z2 }];
  }
  return null;
}

/** Fires one deterministic shot at a point on the target. */
function shoot(weaponId, dist, aimAt, opts = {}) {
  const spots = place(dist);
  if (!spots) throw new Error('no open ground found for a ' + dist + 'm duel');
  player.pos.x = spots[0].x; player.pos.y = 0; player.pos.z = spots[0].z;
  target.pos.x = spots[1].x; target.pos.y = 0; target.pos.z = spots[1].z;
  player.vel.x = player.vel.y = player.vel.z = 0;
  target.vel.x = target.vel.y = target.vel.z = 0;
  player.stance = 0; target.stance = 0;
  player.slots[0] = { id: weaponId, mag: WEAPONS[weaponId].mag };
  player.slot = 0;
  player.switchTime = 0;
  player.reloadTime = 0;
  player.healTime = 0;
  player.fireCooldown = 0;
  player.bloom = 0;
  player.aiming = true;
  player.animSpeed = 0;
  player.grounded = true;
  target.hp = MAX_HP;
  target.alive = true;
  target.armor = opts.armor || 0;
  target.helmet = opts.helmet || 0;

  const boxes = target.hitboxes();
  const box = aimAt === 'head' ? boxes[0] : aimAt === 'legs' ? boxes[2] : boxes[1];
  game.aimPoint.x = (box.minX + box.maxX) / 2;
  game.aimPoint.y = (box.minY + box.maxY) / 2;
  game.aimPoint.z = (box.minZ + box.maxZ) / 2;
  // point the body the same way so the muzzle and tracer line up
  player.yaw = Math.atan2(-(target.pos.x - player.pos.x), -(target.pos.z - player.pos.z));
  player.pitch = Math.atan2(game.aimPoint.y - player.eyeY, dist);

  const before = target.hp;
  game.characterFire(player);
  return before - target.hp;
}

// The MK-4 is used for the multiplier checks because an AWM head shot exceeds
// the 200 hp pool, and a clamped kill cannot show the multiplier.
console.log(`hit zones with an MK-4 at 20m (${WEAPONS.mk4.dmg} base damage):`);
const body = shoot('mk4', 20, 'body');
const head = shoot('mk4', 20, 'head');
const legs = shoot('mk4', 20, 'legs');
console.log(`  body ${body}  head ${head}  legs ${legs}`);
check(body === WEAPONS.mk4.dmg, `body damage is base damage (got ${body})`);
check(head === Math.round(WEAPONS.mk4.dmg * WEAPONS.mk4.headMul),
  `head shot applies the ${WEAPONS.mk4.headMul}x multiplier (got ${head})`);
check(legs === Math.round(WEAPONS.mk4.dmg * WEAPONS.mk4.limbMul),
  `leg shot applies the ${WEAPONS.mk4.limbMul}x multiplier (got ${legs})`);
check(head > body && body > legs, 'head > body > legs');

console.log('\narmour:');
const vest3 = shoot('mk4', 20, 'body', { armor: 3 });
const helm3 = shoot('mk4', 20, 'head', { helmet: 3 });
const vestOnHead = shoot('mk4', 20, 'head', { armor: 3 });
console.log(`  body vs Lv3 vest ${vest3}   head vs Lv3 helmet ${helm3}   head vs vest only ${vestOnHead}`);
check(vest3 === Math.round(WEAPONS.mk4.dmg * 0.7), `Lv3 vest cuts body damage 30% (got ${vest3})`);
check(helm3 === Math.round(WEAPONS.mk4.dmg * WEAPONS.mk4.headMul * 0.7),
  `Lv3 helmet cuts head damage 30% (got ${helm3})`);
check(vestOnHead === head, 'a vest does not protect the head');

// A single long shot legitimately misses: past ~80m the aim cone is wider than
// a torso. So fire a burst and report the hit rate alongside the damage.
// At range the cone is also taller than the torso, so some rounds land in the
// legs box (0.82x) or the head box (1.9x). The modal damage is the body hit.
function volley(weaponId, dist, rounds) {
  let hits = 0;
  const hist = new Map();
  for (let i = 0; i < rounds; i++) {
    const d = shoot(weaponId, dist, 'body');
    if (d > 0) { hits++; hist.set(d, (hist.get(d) || 0) + 1); }
  }
  // A body hit is the largest damage that is not a head hit, so cap at the
  // weapon's base damage (head hits always exceed it).
  const base = WEAPONS[weaponId].dmg;
  let dmg = 0;
  for (const [d] of hist) if (d <= base && d > dmg) dmg = d;
  const spread = [...hist.entries()].sort((a, b) => b[1] - a[1])
    .map(([d, n]) => `${d}x${n}`).join(' ');
  return { hits, rounds, dmg, rate: hits / rounds, spread };
}

console.log('\nrange falloff and hit rate (MK-4, full damage to 66m):');
const near = volley('mk4', 20, 30);
const mid = volley('mk4', 120, 60);
const far = volley('mk4', 220, 60);
for (const [label, v] of [['20m', near], ['120m', mid], ['220m', far]]) {
  console.log(`  ${label.padEnd(5)} body damage ${v.dmg}   hit rate ${(v.rate * 100).toFixed(0)}% ` +
    `(${v.hits}/${v.rounds} aimed shots)   zones hit: ${v.spread}`);
}
check(near.dmg === WEAPONS.mk4.dmg, `point blank is base damage (got ${near.dmg})`);
check(mid.dmg < near.dmg && far.dmg < mid.dmg, 'damage falls off with distance');
check(Math.abs(mid.dmg - Math.round(damageAtRange(WEAPONS.mk4, 120))) <= 1,
  'falloff matches damageAtRange()');
check(near.rate > 0.9, 'aimed close-range shots almost always connect');
check(mid.rate > 0.1 && mid.rate < near.rate, 'spread makes distant shots harder, not hopeless');

console.log('\nlethality:');
const shots = [];
for (const id of ['ak', 'mk4', 'smg40', 'm1014', 'awm', 'kar98', 'p92']) {
  const d = shoot(id, id === 'm1014' ? 6 : 20, 'body');
  const n = Math.ceil(MAX_HP / Math.max(1, d));
  const ttk = ((n - 1) * WEAPONS[id].interval).toFixed(2);
  shots.push(`${WEAPONS[id].name}: ${d} dmg, ${n} shots, ${ttk}s`);
}
for (const s of shots) console.log('  ' + s);

console.log('\ncover:');
// put a gloo wall between the two and check the shot is stopped
const spots = place(14);
player.pos.x = spots[0].x; player.pos.z = spots[0].z; player.pos.y = 0;
target.pos.x = spots[1].x; target.pos.z = spots[1].z; target.pos.y = 0;
target.hp = MAX_HP;
target.armor = 0;
target.helmet = 0;
player.items.gloo = 1;
game.releaseThrow(player, { kind: 'gloo', aimAt: null });
const proj = game.projectiles[game.projectiles.length - 1];
proj.pos.x = (player.pos.x + target.pos.x) / 2;
proj.pos.z = (player.pos.z + target.pos.z) / 2;
proj.pos.y = 0.2;
proj.yaw = Math.PI / 2;           // panel across the line of fire
game._deployGloo(proj);
game.projectiles.length = 0;
const wall = game.glooWalls[game.glooWalls.length - 1];
wall.grow = 1;
check(!!wall, 'gloo wall deployed');
const hpBefore = target.hp;
const glooHpBefore = wall.hp;
const boxes = target.hitboxes();
game.aimPoint.x = (boxes[1].minX + boxes[1].maxX) / 2;
game.aimPoint.y = (boxes[1].minY + boxes[1].maxY) / 2;
game.aimPoint.z = (boxes[1].minZ + boxes[1].maxZ) / 2;
player.slots[0] = { id: 'ak', mag: 30 };
player.slot = 0;
player.fireCooldown = 0;
player.switchTime = 0;
player.aiming = true;
player.bloom = 0;
game.characterFire(player);
console.log(`  target hp ${hpBefore} -> ${target.hp}, wall hp ${glooHpBefore.toFixed(0)} -> ${wall.hp.toFixed(0)}`);
check(target.hp === hpBefore, 'gloo wall blocked the bullet');
check(wall.hp < glooHpBefore, 'gloo wall absorbed the damage');

// line of sight through the wall must fail for bots too
check(game.glooBlocks(player.pos.x, 1.5, player.pos.z, target.pos.x, 1.5, target.pos.z),
  'glooBlocks() reports the wall');

console.log('\nfriendly fire / self harm:');
const selfBefore = player.hp;
game.characterFire(player);
check(player.hp === selfBefore, 'shooter cannot hit themselves');

console.log('\nzone damage:');
game.glooWalls.length = 0;
target.hp = MAX_HP;
target.pos.x = game.zone.cx + game.zone.radius + 60;
target.pos.z = game.zone.cz;
game.zone.dps = 10;
for (let i = 0; i < 60; i++) game._zoneDamage(1 / 60);
const burned = MAX_HP - target.hp;
console.log(`  1 second outside at 10 dps removed ${burned} hp`);
check(burned >= 9 && burned <= 11, 'zone burn matches its damage-per-second');

console.log(fails === 0 ? '\nCOMBAT OK' : `\n${fails} COMBAT PROBLEM(S)`);
process.exit(fails === 0 ? 0 : 1);
