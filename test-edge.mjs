// Edge cases: maximum and minimum lobby sizes, and the victory path.
import { installDom, makeHud, makeInput } from './glstub.mjs';

const canvas = installDom();
const { Game, GameState } = await import('../src/game.js');
const { MAX_HP } = await import('../src/entity.js');

const hud = makeHud();
const input = makeInput();
const game = new Game(canvas, hud, { fov: 78, quality: { dpr: 1, viewDistance: 300 }, sensitivity: 1 });
game.buildWorld(20240816);

let fails = 0;
const check = (c, m) => { if (!c) { fails++; console.log('  FAIL ' + m); } else console.log('  ok   ' + m); };
const DT = 1 / 30;

function play(opts, maxSeconds, hook) {
  hud.results = null;
  hud.feed.length = 0;
  game.startMatch(opts);
  let frames = 0, worst = 0, total = 0;
  while (game.time < maxSeconds && game.aliveCount > 1) {
    if (game.state === GameState.PLANE && game.time > 2) input.tap('jump');
    if (game.state === GameState.FREEFALL) { input.mx = 0; input.my = 1; }
    if (hook) hook(frames);
    const t0 = process.hrtime.bigint();
    game.update(DT, input);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    total += ms;
    if (ms > worst) worst = ms;
    if (frames % 6 === 0) game.render();
    input.endFrame();
    frames++;
  }
  return { frames, avg: total / Math.max(1, frames), worst };
}

console.log('full lobby (49 bots = 50 players):');
let r = play({ bots: 49, difficulty: 0.6, seed: 777 }, 600);
console.log(`  ${game.time.toFixed(0)}s, ${r.frames} frames, sim ${r.avg.toFixed(2)} ms/frame avg, ` +
  `worst ${r.worst.toFixed(1)} ms, ${game.aliveCount} alive`);
check(game.aliveCount <= 1, 'a 50-player match resolves');
check(r.avg < 4, `50 players stay under 4 ms/frame (got ${r.avg.toFixed(2)})`);
check(hud.results !== null, 'result produced');

console.log('\nminimum lobby (1 bot):');
r = play({ bots: 1, difficulty: 0.5, seed: 12 }, 600);
console.log(`  ${game.time.toFixed(0)}s, ${game.aliveCount} alive, state ${game.state}`);
check(game.aliveCount <= 1, 'a 2-player match resolves');

console.log('\nvictory path (player kills the only opponent):');
hud.results = null;
game.startMatch({ bots: 1, difficulty: 0.2, seed: 99, name: 'WINNER' });
// skip the drop and place both on the ground
game.state = GameState.PLAYING;
game.player.skydive = null;
game.player.pos.y = 0;
const foe = game.bots[0];
foe.skydive = null;
let guard = 0;
while (game.state !== GameState.RESULTS && guard++ < 4000) {
  if (foe.alive) {
    // walk the opponent into melee range and hit them
    foe.pos.x = game.player.pos.x + 1.2;
    foe.pos.z = game.player.pos.z;
    foe.pos.y = game.player.pos.y;
    game.player.yaw = Math.atan2(-(foe.pos.x - game.player.pos.x), -(foe.pos.z - game.player.pos.z));
    game.player.fireCooldown = 0;
    game.player.switchTime = 0;
    game.characterFire(game.player);
  }
  game.update(DT, input);
  input.endFrame();
}
console.log('  state:', game.state, '| results:', JSON.stringify(hud.results));
check(hud.results !== null && hud.results.won === true, 'victory result produced');
check(hud.results && hud.results.rank === 1, 'winner ranks #1');
check(game.player.kills === 1, 'the kill is credited to the player');
check(game.player.hp > 0 && game.player.hp <= MAX_HP, 'player finished alive');

console.log(fails === 0 ? '\nEDGE CASES OK' : `\n${fails} EDGE CASE PROBLEM(S)`);
process.exit(fails === 0 ? 0 : 1);
