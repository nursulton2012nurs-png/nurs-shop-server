// Diagnostics: how quickly do bots arm up, how many get wedged, and why do
// they die? Run:  node tools/test-diag.mjs [seconds]
import { installDom, makeHud, makeInput } from './glstub.mjs';

const canvas = installDom();
const { Game } = await import('../src/game.js');

const hud = makeHud();
const input = makeInput();
const settings = { fov: 78, quality: { dpr: 1, viewDistance: 300 }, sensitivity: 1 };
const game = new Game(canvas, hud, settings);
game.buildWorld(20240816);

const DT = 1 / 30;
const LIMIT = Number(process.argv[2] || 400);

game.startMatch({ bots: 23, difficulty: 0.5, seed: 4242, name: 'DIAG' });
const track = new Map();
for (const b of game.bots) track.set(b, { x: b.pos.x, z: b.pos.z, moved: 0, states: {} });

const marks = [30, 60, 90, 150, 240];
let markIdx = 0;
let frames = 0;

while (game.time < LIMIT && game.aliveCount > 1) {
  if (game.state === 'plane' && game.time > 2) input.tap('jump');
  if (game.state === 'freefall') { input.mx = 0; input.my = 1; }
  game.update(DT, input);
  input.endFrame();
  frames++;

  if (frames % 15 === 0) {
    for (const [b, rec] of track) {
      rec.moved += Math.hypot(b.pos.x - rec.x, b.pos.z - rec.z);
      rec.x = b.pos.x;
      rec.z = b.pos.z;
      if (b.alive) rec.states[b.state] = (rec.states[b.state] || 0) + 1;
    }
  }
  if (markIdx < marks.length && game.time >= marks[markIdx]) {
    const alive = game.bots.filter((b) => b.alive);
    const armed = alive.filter((b) => b.hasGun).length;
    const armored = alive.filter((b) => b.armor > 0).length;
    const outside = alive.filter((b) => game.zone.distanceOutside(b.pos) > 0).length;
    const avgHp = alive.length ? alive.reduce((n, b) => n + b.hp, 0) / alive.length : 0;
    console.log(`t=${marks[markIdx]}s  alive ${alive.length}  armed ${armed}  ` +
      `armour ${armored}  outside-zone ${outside}  avgHP ${avgHp.toFixed(0)}  ` +
      `zoneR ${game.zone.radius.toFixed(0)}`);
    markIdx++;
  }
}

console.log(`\nmatch over at ${game.time.toFixed(0)}s, ${game.aliveCount} alive`);

// death causes
const causes = {};
for (const f of hud.feed) {
  if (!f.victim) continue;
  const key = f.weapon || 'UNKNOWN';
  causes[key] = (causes[key] || 0) + 1;
}
console.log('death causes  :', causes);

// stuck bots
const stuck = [];
for (const [b, rec] of track) {
  if (rec.moved < 40) {
    stuck.push({
      name: b.name, moved: rec.moved.toFixed(0),
      pos: `${b.pos.x.toFixed(0)},${b.pos.y.toFixed(1)},${b.pos.z.toFixed(0)}`,
      alive: b.alive, gun: !!b.hasGun,
      states: Object.entries(rec.states).map(([k, v]) => k + ':' + v).join(' ')
    });
  }
}
console.log(`\nbots that moved < 40m: ${stuck.length}`);
for (const s of stuck) console.log('  ', s);

const noGun = game.bots.filter((b) => !b.hasGun);
console.log(`\nbots that never found a gun: ${noGun.length}/${game.bots.length}`);
console.log('loot remaining:', game.loot.items.length);
