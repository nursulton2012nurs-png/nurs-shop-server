// Runs the real Hud against the real index.html markup for a whole match, so
// every readout, kill-feed entry, floater, nameplate and map redraw is actually
// executed. Any missing element or bad property access fails here.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installDomFromHtml } from './domshim.mjs';
import { makeGl, makeInput } from './glstub.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const { doc } = installDomFromHtml(html);

// the game canvas needs a GL context, everything else is 2d
const view = doc.getElementById('view');
const gl = makeGl();
gl.canvas = view;
view.getContext = () => gl;

const { Game } = await import('../src/game.js');
const { Hud } = await import('../src/hud.js');

const hud = new Hud();
const input = makeInput();
const settings = { fov: 78, quality: { dpr: 1, viewDistance: 300 }, sensitivity: 1 };
const game = new Game(view, hud, settings);
game.buildWorld(20240816);
hud.attach(game);
hud.showStats = true;

let fails = 0;
const check = (cond, msg) => { if (!cond) { fails++; console.log('  FAIL ' + msg); } };

// sanity: the elements the HUD cached must all exist
let missing = 0;
for (const [key, el] of Object.entries(hud.el)) {
  if (el === null || el === undefined) { console.log('  FAIL hud.el.' + key + ' is null'); missing++; }
}
check(missing === 0, `${missing} HUD elements missing`);
check(hud.el.slots.length === 3, 'expected 3 weapon slot rows, got ' + hud.el.slots.length);
check(doc.getElementById('ctrl-grid').children.length > 20, 'controls list was not built');

hud.setState('menu');
check(hud.el.menu.classList.contains('hidden') === false, 'menu hidden in menu state');
check(hud.el.hud.classList.contains('hidden') === true, 'HUD visible in menu state');

game.startMatch({ bots: 15, difficulty: 0.5, seed: 987, name: 'HUDTEST' });
check(hud.el.hud.classList.contains('hidden') === false, 'HUD hidden after match start');

const DT = 1 / 60;
let frames = 0;
let hudMs = 0;
let mapDraws = 0;
const origDrawMini = hud.drawMinimap.bind(hud);
hud.drawMinimap = (g) => { mapDraws++; origDrawMini(g); };

while (game.time < 260 && frames < 16000) {
  if (game.state === 'plane' && game.time > 2) input.tap('jump');
  if (game.state === 'freefall') { input.mx = 0; input.my = 1; }
  if (game.state === 'playing') {
    input.mx = Math.cos(game.time) * 0.5;
    input.my = 1;
    if (game.hoverLoot) input.tap('use');
    if (frames % 40 === 0) input.press('fire');
    if (frames % 40 === 20) input.release('fire');
    if (frames % 200 === 0) input.tap('reload');
    if (frames % 260 === 0) input.tap('crouch');
    if (frames % 300 === 0) input.tap('prone');
    if (frames % 340 === 0) input.tap('heal');
    if (frames % 380 === 0) input.tap('grenade');
    if (frames % 420 === 0) input.tap('gloo');
    if (frames % 500 === 0) input.press('aim');
    if (frames % 500 === 60) input.release('aim');
  }
  game.update(DT, input);
  game.render();
  const t0 = process.hrtime.bigint();
  hud.update(game, DT, input);
  hudMs += Number(process.hrtime.bigint() - t0) / 1e6;

  // exercise the overlays periodically
  if (frames % 900 === 0) { hud.toggleScoreboard(true); hud.toggleMap(true); }
  if (frames % 900 === 300) { hud.toggleScoreboard(false); hud.toggleMap(false); }
  if (frames % 1500 === 0) hud.showPause(game, true);
  if (frames % 1500 === 120) hud.showPause(game, false);

  input.endFrame();
  frames++;
}

console.log(`frames simulated : ${frames} (${game.time.toFixed(0)}s of match)`);
console.log(`hud update cost  : ${(hudMs / frames).toFixed(3)} ms/frame`);
console.log(`minimap redraws  : ${mapDraws}`);
console.log(`kill feed nodes  : ${hud.el.killfeed.children.length} (live) / ${hud.kfNodes.length} tracked`);
console.log(`floater pool     : ${hud.floaterPool.length}, nameplate pool ${hud.platePool.length}`);
console.log(`hp readout       : "${hud.el.hpText.textContent}"  ammo "${hud.el.ammoMag.textContent}${hud.el.ammoReserve.textContent}"`);
console.log(`slot 1 shows     : "${hud.el.slots[0].querySelector('.wname').textContent}" ` +
  `${hud.el.slots[0].querySelector('.wammo').textContent}`);
console.log(`location readout : "${hud.el.pcLoc.textContent}"  zone "${hud.el.zoneLabel.textContent} ${hud.el.zoneTimer.textContent}"`);
console.log(`alive / kills    : ${hud.el.aliveCount.textContent} / ${hud.el.killCount.textContent}`);
console.log(`debug line       : ${hud.el.debug.textContent.split('\n')[0]}`);

// results screen
game._finish(false);
console.log(`results          : ${hud.el.resTitle.textContent} ${hud.el.resRank.textContent} - ` +
  `${hud.el.resSub.textContent}`);
check(!hud.el.results.classList.contains('hidden'), 'results panel not shown');

// scoreboard content
hud.toggleScoreboard(true);
const rows = hud.el.sbRows.querySelectorAll('.sb-row');
console.log(`scoreboard rows  : ${rows.length}`);
check(rows.length === game.characters.length, 'scoreboard row count mismatch');
check(hud.el.sbRows.querySelectorAll('.me').length === 1, 'player row not highlighted');

// leak check: pools and feed must not grow without bound
check(hud.kfNodes.length <= 6, 'kill feed leaked nodes: ' + hud.kfNodes.length);
check(hud.el.toasts.children.length <= 6, 'toasts leaked: ' + hud.el.toasts.children.length);
check(hud.floaterPool.length <= 45, 'floater pool too large: ' + hud.floaterPool.length);
check(hud.platePool.length <= 10, 'nameplate pool too large: ' + hud.platePool.length);
check(hud.pings.length <= 24, 'ping list unbounded');

hud.reset();
check(hud.el.killfeed.children.length === 0, 'reset did not clear the kill feed');

console.log(fails === 0 ? '\nHUD OK' : `\n${fails} HUD PROBLEM(S)`);
process.exit(fails === 0 ? 0 : 1);
