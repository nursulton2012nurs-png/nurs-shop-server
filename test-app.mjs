// End-to-end boot test: loads main.js exactly as the browser would (real
// index.html, real Input, real Hud), clicks through the menu with synthetic
// events, and plays a few thousand frames with synthetic key presses.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installDomFromHtml } from './domshim.mjs';
import { makeGl } from './glstub.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const { doc, window: win } = installDomFromHtml(html);

const view = doc.getElementById('view');
const gl = makeGl();
gl.canvas = view;
view.getContext = () => gl;

// drive requestAnimationFrame manually so the test controls the clock
const pending = [];
let vtime = 0;
global.requestAnimationFrame = (fn) => { pending.push(fn); return pending.length; };
win.requestAnimationFrame = global.requestAnimationFrame;

function step(ms = 16.7) {
  vtime += ms;
  const batch = pending.splice(0, pending.length);
  for (const fn of batch) fn(vtime);
  return batch.length;
}

let fails = 0;
const check = (cond, msg) => { if (!cond) { fails++; console.log('  FAIL ' + msg); } };

const errors = [];
process.on('uncaughtException', (e) => errors.push(e));

await import('../src/main.js');

// boot: two chained rAFs build the world, then the loop starts
let guard = 0;
while (doc.getElementById('menu').classList.contains('hidden') && guard++ < 10) step();
step();
step();

console.log('after boot:');
console.log('  menu visible   :', !doc.getElementById('menu').classList.contains('hidden'));
console.log('  loading hidden :', doc.getElementById('loading').classList.contains('hidden'));
console.log('  fatal hidden   :', doc.getElementById('fatal').classList.contains('hidden'));
console.log('  controls rows  :', doc.getElementById('ctrl-grid').children.length);
check(!doc.getElementById('menu').classList.contains('hidden'), 'menu not visible after boot');
check(doc.getElementById('fatal').classList.contains('hidden'), 'fatal overlay was shown: ' +
  doc.getElementById('fatal-text').textContent);

// change some settings through the real inputs
const botSlider = doc.getElementById('opt-bots');
botSlider.value = '12';
botSlider.dispatch('input');
const qual = doc.getElementById('opt-quality');
qual.value = '1';
qual.dispatch('input');
console.log('  bots label     :', doc.getElementById('opt-bots-val').textContent);
console.log('  quality label  :', doc.getElementById('opt-quality-val').textContent);
check(doc.getElementById('opt-bots-val').textContent === '12', 'bots label did not update');
check(doc.getElementById('opt-quality-val').textContent === 'MEDIUM', 'quality label did not update');

// start the match
doc.getElementById('btn-play').click();
step();
step();
console.log('\nafter START MATCH:');
console.log('  hud visible    :', !doc.getElementById('hud').classList.contains('hidden'));
console.log('  banner text    :', JSON.stringify(doc.getElementById('banner').textContent));
check(!doc.getElementById('hud').classList.contains('hidden'), 'HUD not shown after start');

// ride the plane for a while, then leave it with a real SPACE key event
let bannerDuringRide = '';
for (let i = 0; i < 200; i++) {
  if (i === 60) bannerDuringRide = doc.getElementById('banner').textContent;
  if (i === 90) win.dispatch('keydown', { code: 'Space' });
  if (i === 92) win.dispatch('keyup', { code: 'Space' });
  step();
}
console.log('  banner mid-ride:', JSON.stringify(bannerDuringRide));
check(/DEPLOY/.test(bannerDuringRide), 'player did not get to ride the plane');
win.dispatch('keydown', { code: 'KeyW' });
for (let i = 0; i < 1200; i++) step();

const alive = doc.getElementById('alive-count').textContent;
console.log('\nafter deploy + 1400 frames:');
console.log('  alive readout  :', alive);
console.log('  hp readout     :', doc.getElementById('hp-text').textContent);
console.log('  location       :', doc.getElementById('pc-loc').textContent);
console.log('  zone           :', doc.getElementById('zone-label').textContent,
  doc.getElementById('zone-timer').textContent);
check(Number(alive) >= 1 && Number(alive) <= 13, 'alive readout out of range: ' + alive);

// keyboard actions: crouch, prone, reload, weapon slots, map, scoreboard, pause
const keys = ['KeyC', 'KeyZ', 'KeyR', 'Digit1', 'Digit2', 'Digit3', 'KeyG', 'KeyV', 'KeyH', 'KeyF', 'KeyQ'];
for (const code of keys) {
  win.dispatch('keydown', { code });
  step();
  win.dispatch('keyup', { code });
  step();
}
win.dispatch('keydown', { code: 'Tab' });
step();
const sbOpen = !doc.getElementById('scoreboard').classList.contains('hidden');
win.dispatch('keyup', { code: 'Tab' });
step();
const sbClosed = doc.getElementById('scoreboard').classList.contains('hidden');
console.log('  TAB scoreboard : open=' + sbOpen + ' closed-after-release=' + sbClosed);
check(sbOpen && sbClosed, 'TAB did not show/hide the standings');

win.dispatch('keydown', { code: 'KeyM' });
step();
win.dispatch('keyup', { code: 'KeyM' });
step();
const mapOpen = !doc.getElementById('bigmap').classList.contains('hidden');
console.log('  M full map     : open=' + mapOpen);
check(mapOpen, 'M did not open the map');

win.dispatch('keydown', { code: 'Escape' });
step();
win.dispatch('keyup', { code: 'Escape' });
step();
console.log('  ESC closes map :', doc.getElementById('bigmap').classList.contains('hidden'));
check(doc.getElementById('bigmap').classList.contains('hidden'), 'ESC did not close the map');

win.dispatch('keydown', { code: 'Escape' });
step();
win.dispatch('keyup', { code: 'Escape' });
step();
const pausedNow = !doc.getElementById('pause').classList.contains('hidden');
console.log('  ESC pauses     :', pausedNow);
check(pausedNow, 'ESC did not pause');
doc.getElementById('btn-resume').click();
step();
check(doc.getElementById('pause').classList.contains('hidden'), 'RESUME did not close the pause panel');

// mouse: fire + aim through the canvas
view.dispatch('mousedown', { button: 0 });
for (let i = 0; i < 60; i++) step();
view.dispatch('mouseup', { button: 0 });
win.dispatch('mouseup', { button: 0 });
view.dispatch('mousedown', { button: 2 });
for (let i = 0; i < 30; i++) step();
win.dispatch('mouseup', { button: 2 });
for (let i = 0; i < 30; i++) step();

// on-screen buttons (touch path)
for (const id of ['btn-fire', 'btn-jump', 'btn-crouch', 'btn-reload', 'btn-heal', 'btn-use']) {
  const el = doc.getElementById(id);
  el.dispatch('pointerdown');
  step();
  el.dispatch('pointerup');
  step();
}
doc.querySelector('.wslot').dispatch('pointerdown');
step();

// run out the match so the results screen appears
let frames = 0;
while (doc.getElementById('results').classList.contains('hidden') && frames++ < 30000) step();
console.log('\nmatch resolution:');
console.log('  results shown  :', !doc.getElementById('results').classList.contains('hidden'),
  'after', frames, 'more frames');
console.log('  title / rank   :', doc.getElementById('res-title').textContent,
  doc.getElementById('res-rank').textContent, '-', doc.getElementById('res-sub').textContent);
console.log('  stats          : kills', doc.getElementById('res-kills').textContent,
  '| dmg', doc.getElementById('res-damage').textContent,
  '| time', doc.getElementById('res-time').textContent,
  '| acc', doc.getElementById('res-acc').textContent);
check(!doc.getElementById('results').classList.contains('hidden'), 'results never appeared');

// play again, then back to the menu
doc.getElementById('btn-again').click();
step();
step();
for (let i = 0; i < 300; i++) step();
console.log('\nreplay:');
console.log('  hud visible    :', !doc.getElementById('hud').classList.contains('hidden'));
console.log('  results hidden :', doc.getElementById('results').classList.contains('hidden'));
check(doc.getElementById('results').classList.contains('hidden'), 'results panel stuck after replay');

doc.getElementById('btn-quit').click();
step();
console.log('  quit to menu   :', !doc.getElementById('menu').classList.contains('hidden'));
check(!doc.getElementById('menu').classList.contains('hidden'), 'quit did not return to the menu');
check(doc.getElementById('fatal').classList.contains('hidden'), 'fatal overlay appeared: ' +
  doc.getElementById('fatal-text').textContent);

if (errors.length) {
  fails += errors.length;
  console.log('\nuncaught errors:');
  for (const e of errors.slice(0, 5)) console.log('  ' + (e.stack || e));
}

console.log(fails === 0 ? '\nAPP OK' : `\n${fails} APP PROBLEM(S)`);
process.exit(fails === 0 ? 0 : 1);
