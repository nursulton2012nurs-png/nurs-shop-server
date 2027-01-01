// Does skill decide matches? Runs several matches and reports the winner's
// skill rating plus where each skill band tends to place. If combat were
// random, the average winner skill would sit near 0.5.

import { installDom, makeHud, makeInput } from './glstub.mjs';

const canvas = installDom();
const { Game } = await import('../src/game.js');

const hud = makeHud();
const input = makeInput();
const settings = { fov: 78, quality: { dpr: 1, viewDistance: 300 }, sensitivity: 1 };
const game = new Game(canvas, hud, settings);
game.buildWorld(20240816);

const DT = 1 / 30;
const MATCHES = Number(process.argv[2] || 8);
const winners = [];
const bands = [[], [], [], []];   // finishing place by skill quartile
const combat = [[], [], [], []];  // damage + kills by skill quartile
const lengths = [];
const killsByWinner = [];

for (let m = 0; m < MATCHES; m++) {
  game.startMatch({ bots: 23, difficulty: 0.5, seed: 5000 + m * 977, name: 'IDLE' });
  // the human player is left idle in the plane path; the bots decide the match
  while (game.time < 800 && game.aliveCount > 1) {
    if (game.state === 'plane' && game.time > 3) input.tap('jump');
    if (game.state === 'freefall') { input.mx = 0; input.my = 0.3; }
    game.update(DT, input);
    input.endFrame();
  }
  const alive = game.characters.filter((c) => c.alive);
  const winner = alive[0] || game.characters.slice().sort((a, b) => a.rank - b.rank)[0];
  if (winner && winner.skill !== undefined) {
    winners.push(winner.skill);
    killsByWinner.push(winner.kills);
  }
  lengths.push(game.time);
  for (const b of game.bots) {
    const q = Math.min(3, Math.floor(b.skill * 4));
    bands[q].push(b.alive ? 1 : b.rank || 24);
    combat[q].push({ dmg: b.damageDone, kills: b.kills });
  }
  process.stdout.write(`match ${m + 1}: ${game.time.toFixed(0)}s  winner ` +
    `${winner ? winner.name : '?'} skill ${winner && winner.skill !== undefined ? winner.skill.toFixed(2) : 'player'} ` +
    `kills ${winner ? winner.kills : '-'}\n`);
}

const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
console.log('\naverage winner skill :', avg(winners).toFixed(3), '(0.5 = skill is irrelevant)');
console.log('average winner kills :', avg(killsByWinner).toFixed(1));
console.log('average match length :', avg(lengths).toFixed(0) + 's');
console.log('\nmean finishing place by skill band:');
const labels = ['0.00-0.25', '0.25-0.50', '0.50-0.75', '0.75-1.00'];
bands.forEach((list, i) => {
  console.log(`  skill ${labels[i]}: place ${avg(list).toFixed(1)}   (n=${list.length})`);
});

// Combat competence is the metric the difficulty slider actually drives.
// Finishing place is noisy in a battle royale: a timid bot that never fights
// can outlast a good one purely by hiding, which is true of the real game too.
console.log('\ncombat output by skill band (damage / kills per match):');
const bandDmg = [];
combat.forEach((list, i) => {
  if (!list.length) return;
  const d = avg(list.map((x) => x.dmg));
  const k = avg(list.map((x) => x.kills));
  bandDmg.push({ i, d });
  console.log(`  skill ${labels[i]}: ${d.toFixed(0)} damage, ${k.toFixed(2)} kills   (n=${list.length})`);
});

let fails = 0;
if (avg(lengths) < 90 || avg(lengths) > 600) { fails++; console.log('\nFAIL: match length off target'); }
const populated = bandDmg.filter((x) => combat[x.i].length >= 15);
if (populated.length >= 2) {
  const low = populated[0].d;
  const high = populated[populated.length - 1].d;
  console.log(`\nlowest band deals ${low.toFixed(0)} damage, highest deals ${high.toFixed(0)} ` +
    `(${(high / Math.max(1, low)).toFixed(2)}x)`);
  if (high < low * 1.15) {
    fails++;
    console.log('FAIL: skill barely changes combat output - the difficulty slider would do nothing');
  }
} else {
  console.log('(not enough spread in the skill bands to compare)');
}
console.log(fails ? `\n${fails} BALANCE PROBLEM(S)` : '\nBALANCE OK');
process.exit(fails ? 1 : 0);
