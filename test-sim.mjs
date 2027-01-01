// Full-match simulation test. Runs complete matches headlessly (including the
// render path against a stub GL context) and checks the outcomes are sane.
//
//   node tools/test-sim.mjs [matches] [bots]

import { installDom, makeHud, makeInput } from './glstub.mjs';

const canvas = installDom();
const { Game, GameState } = await import('../src/game.js');

const MATCHES = Number(process.argv[2] || 3);
const BOTS = Number(process.argv[3] || 23);
const DT = 1 / 30;
const MAX_SECONDS = 900;

const hud = makeHud();
const input = makeInput();
const settings = { fov: 78, quality: { dpr: 1, viewDistance: 300 }, sensitivity: 1 };

const game = new Game(canvas, hud, settings);
const t0 = Date.now();
game.buildWorld(20240816);
console.log(`world built in ${Date.now() - t0}ms, ${game.world.colliders.length} colliders\n`);

let failures = 0;
const check = (cond, msg) => {
  if (!cond) { failures++; console.log('  FAIL: ' + msg); }
  return cond;
};

for (let m = 0; m < MATCHES; m++) {
  hud.feed.length = 0;
  hud.toasts.length = 0;
  hud.results = null;
  const seed = 1000 + m * 7717;
  game.startMatch({ bots: BOTS, difficulty: 0.35 + m * 0.2, seed, name: 'TESTER' });

  const player = game.player;
  const startPos = { ...player.pos };
  let frames = 0;
  let renderFrames = 0;
  let simMs = 0;
  let renderMs = 0;
  let worstFrame = 0;
  let nanSeen = false;
  let stuckBots = 0;
  const botTravel = new Map();
  for (const b of game.bots) botTravel.set(b, { x: b.pos.x, z: b.pos.z, moved: 0 });

  const curve = [];
  let nextSample = 0;
  let playerDied = 0;
  let resultAt = 0;
  // keep simulating after the player is out so the whole field plays out
  while (game.time < MAX_SECONDS && game.aliveCount > 1) {
    if (game.time >= nextSample) {
      curve.push([Math.round(game.time), game.aliveCount]);
      nextSample += 20;
    }
    if (!playerDied && !game.player.alive) playerDied = game.time;
    if (!resultAt && hud.results) resultAt = game.time;
    // --- scripted player -------------------------------------------------
    if (game.state === GameState.PLANE && game.time > 2) input.tap('jump');
    if (game.state === GameState.FREEFALL) { input.mx = 0; input.my = 1; }
    if (game.state === GameState.PLAYING) {
      // wander, grab loot, and shoot at whatever is closest and visible
      const jitter = Math.sin(game.time * 0.7) * 0.9;
      input.mx = Math.cos(game.time * 0.31) * 0.6;
      input.my = 0.85;
      input.look.yaw = jitter * 0.01;
      if (game.hoverLoot) input.tap('use');
      if (frames % 90 === 0) input.tap('reload');
      let near = null, nearD = 60;
      for (const c of game.characters) {
        if (c === player || !c.alive) continue;
        const d = Math.hypot(c.pos.x - player.pos.x, c.pos.z - player.pos.z);
        if (d < nearD) { nearD = d; near = c; }
      }
      if (near) {
        // aim straight at them, then hold fire
        player.yaw = Math.atan2(-(near.pos.x - player.pos.x), -(near.pos.z - player.pos.z));
        const dy = (near.eyeY - 0.3) - player.eyeY;
        player.pitch = Math.atan2(dy, Math.max(0.5, nearD));
        input.press('fire');
        if (nearD < 25 && player.items.grenade > 0 && frames % 300 === 0) input.tap('grenade');
      } else {
        input.release('fire');
      }
    }

    const a = process.hrtime.bigint();
    game.update(DT, input);
    const b = process.hrtime.bigint();
    simMs += Number(b - a) / 1e6;
    const frameMs = Number(b - a) / 1e6;
    if (frameMs > worstFrame) worstFrame = frameMs;

    // exercise the render path regularly
    if (frames % 6 === 0) {
      const r0 = process.hrtime.bigint();
      game.render();
      renderMs += Number(process.hrtime.bigint() - r0) / 1e6;
      renderFrames++;
    }
    input.endFrame();
    frames++;

    for (const c of game.characters) {
      if (!Number.isFinite(c.pos.x) || !Number.isFinite(c.pos.y) || !Number.isFinite(c.pos.z) ||
          !Number.isFinite(c.hp)) nanSeen = true;
      if (c.pos.y < -6 || c.pos.y > 400) nanSeen = true;
    }
    if (frames % 30 === 0) {
      for (const [b2, rec] of botTravel) {
        rec.moved += Math.hypot(b2.pos.x - rec.x, b2.pos.z - rec.z);
        rec.x = b2.pos.x;
        rec.z = b2.pos.z;
      }
    }
  }

  for (const [b2, rec] of botTravel) { if (rec.moved < 25) stuckBots++; void b2; }

  const res = hud.results || {};
  const kills = game.characters.reduce((n, c) => n + c.kills, 0);
  const deaths = game.characters.filter((c) => !c.alive).length;
  const zoneKills = hud.feed.filter((f) => f.weapon === 'ZONE').length;
  const playerMoved = Math.hypot(player.pos.x - startPos.x, player.pos.z - startPos.z);

  console.log(`match ${m + 1} (difficulty ${(0.35 + m * 0.2).toFixed(2)}, ${BOTS} bots)`);
  console.log(`  ended        : ${game.state} after ${game.time.toFixed(0)}s / ${frames} frames`);
  console.log(`  player out   : ${playerDied ? playerDied.toFixed(0) + 's' : 'survived'}` +
    `   results shown at ${resultAt ? resultAt.toFixed(0) + 's' : '-'}`);
  console.log('  alive curve  : ' + curve.map(([t, n]) => `${t}s:${n}`).join('  '));
  console.log(`  result       : rank #${res.rank} of ${res.total}, ${res.kills} kills, ` +
    `${res.damage} dmg, acc ${res.accuracy}%`);
  console.log(`  deaths       : ${deaths}/${game.characters.length}  (kills credited ${kills}, zone ${zoneKills})`);
  console.log(`  sim perf     : ${(simMs / frames).toFixed(3)} ms/frame avg, worst ${worstFrame.toFixed(1)} ms`);
  console.log(`  render perf  : ${(renderMs / Math.max(1, renderFrames)).toFixed(3)} ms/frame (stub GL)`);
  console.log(`  bots stuck   : ${stuckBots}/${BOTS}   player travelled ${playerMoved.toFixed(0)}m`);
  console.log(`  loot left    : ${game.loot.items.length}, gloo ${game.glooWalls.length}, ` +
    `projectiles ${game.projectiles.length}, particles ${game.particles.length}`);

  check(hud.results !== null, 'no result was ever produced');
  check(game.aliveCount <= 1, `match never resolved: ${game.aliveCount} still alive`);
  check(game.time < MAX_SECONDS - 1, 'match hit the time limit');
  check(!nanSeen, 'a character position or hp went non-finite / out of bounds');
  check(stuckBots <= Math.ceil(BOTS * 0.15), `${stuckBots} bots barely moved`);
  check(res.rank >= 1 && res.rank <= res.total, 'player rank out of range');
  check(playerMoved > 20, 'scripted player never moved');
  check(zoneKills < game.characters.length * 0.7, 'almost everyone died to the zone, not combat');
  check(simMs / frames < 4, 'simulation slower than 4 ms/frame');
  console.log('');
}

console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
