// ---------------------------------------------------------------------------
// Boot: settings, menu wiring, the frame loop, and the glue between input,
// game and HUD. Everything else is in its own module.
// ---------------------------------------------------------------------------

import { Game, GameState } from './game.js';
import { Hud } from './hud.js';
import { Input } from './input.js';
import { sfx } from './audio.js';
import { clamp } from './math.js';

const QUALITY = [
  { name: 'LOW', dpr: 0.72, viewDistance: 150 },
  { name: 'MEDIUM', dpr: 1.0, viewDistance: 215 },
  { name: 'HIGH', dpr: 1.5, viewDistance: 300 },
  { name: 'ULTRA', dpr: 2.0, viewDistance: 380 }
];

const DIFF_NAMES = ['ROOKIE', 'EASY', 'NORMAL', 'HARD', 'BRUTAL'];

const STORE_KEY = 'firestorm.settings.v1';

const defaults = {
  name: 'PLAYER',
  bots: 23,
  difficulty: 50,
  seed: '',
  sensitivity: 100,
  fovDeg: 78,
  qualityIndex: 2,
  volume: 70,
  invertY: false,
  showStats: false
};

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return { ...defaults };
    return { ...defaults, ...JSON.parse(raw) };
  } catch {
    return { ...defaults };
  }
}

function saveSettings(s) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch { /* private mode */ }
}

const stored = loadSettings();

// Live settings object consumed by the renderer / camera each frame.
const settings = {
  fov: stored.fovDeg,
  quality: QUALITY[clamp(stored.qualityIndex, 0, 3)],
  sensitivity: stored.sensitivity / 100
};

const canvas = document.getElementById('view');
const hud = new Hud();
let game = null;
let input = null;
let worldSeed = 0;
let paused = false;
let sbShown = false;

function bootError(err) {
  console.error(err);
  hud.fatal((err && err.message) || String(err));
}

function init() {
  try {
    game = new Game(canvas, hud, settings);
  } catch (err) {
    bootError(err);
    return;
  }
  input = new Input(canvas);
  input.sensitivity = settings.sensitivity;
  input.invertY = stored.invertY;
  input.onLockLost = () => {
    if (game.state === GameState.PLAYING && !paused && !input.touchMode) setPaused(true);
  };
  wireMenu();
  wireHudButtons();
  hud.showStats = stored.showStats;

  hud.loading(15, 'Generating island...');
  // let the loading frame paint before the (synchronous) world build
  requestAnimationFrame(() => requestAnimationFrame(() => {
    try {
      worldSeed = parseSeed(stored.seed);
      game.buildWorld(worldSeed);
      hud.attach(game);
      hud.loading(100, 'Ready');
      game.state = GameState.MENU;
      hud.setState(GameState.MENU);
      requestAnimationFrame(loop);
    } catch (err) {
      bootError(err);
    }
  }));
}

function parseSeed(text) {
  const t = String(text || '').trim();
  if (!t) return (Math.random() * 0x7fffffff) | 0;
  let h = 2166136261;
  for (let i = 0; i < t.length; i++) {
    h ^= t.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 1;
}

// --- menu -------------------------------------------------------------------

function wireMenu() {
  const el = (id) => document.getElementById(id);
  const nameIn = el('opt-name');
  const bots = el('opt-bots');
  const diff = el('opt-diff');
  const seed = el('opt-seed');
  const sens = el('opt-sens');
  const fov = el('opt-fov');
  const qual = el('opt-quality');
  const vol = el('opt-vol');
  const invert = el('opt-invert');
  const stats = el('opt-fps');

  nameIn.value = stored.name;
  bots.value = String(stored.bots);
  diff.value = String(stored.difficulty);
  seed.value = stored.seed;
  sens.value = String(stored.sensitivity);
  fov.value = String(stored.fovDeg);
  qual.value = String(stored.qualityIndex);
  vol.value = String(stored.volume);
  invert.checked = stored.invertY;
  stats.checked = stored.showStats;

  const refresh = () => {
    el('opt-bots-val').textContent = bots.value;
    el('opt-diff-val').textContent = DIFF_NAMES[Math.min(4, Math.floor(Number(diff.value) / 20.01))];
    el('opt-sens-val').textContent = (Number(sens.value) / 100).toFixed(2);
    el('opt-fov-val').textContent = fov.value;
    el('opt-quality-val').textContent = QUALITY[Number(qual.value)].name;
    el('opt-vol-val').textContent = vol.value;
  };

  const apply = () => {
    stored.name = nameIn.value.trim().slice(0, 12) || 'PLAYER';
    stored.bots = Number(bots.value);
    stored.difficulty = Number(diff.value);
    stored.seed = seed.value.trim();
    stored.sensitivity = Number(sens.value);
    stored.fovDeg = Number(fov.value);
    stored.qualityIndex = Number(qual.value);
    stored.volume = Number(vol.value);
    stored.invertY = invert.checked;
    stored.showStats = stats.checked;
    settings.fov = stored.fovDeg;
    settings.quality = QUALITY[stored.qualityIndex];
    settings.sensitivity = stored.sensitivity / 100;
    if (input) {
      input.sensitivity = settings.sensitivity;
      input.invertY = stored.invertY;
    }
    sfx.setVolume(stored.volume / 100);
    hud.showStats = stored.showStats;
    refresh();
    saveSettings(stored);
  };

  for (const node of [nameIn, bots, diff, seed, sens, fov, qual, vol, invert, stats]) {
    node.addEventListener('input', apply);
    node.addEventListener('change', apply);
  }
  refresh();
  sfx.setVolume(stored.volume / 100);

  el('btn-play').addEventListener('click', () => { apply(); startMatch(); });
  el('btn-again').addEventListener('click', () => { hud.reset(); startMatch(); });
  el('btn-menu').addEventListener('click', () => toMenu());
  el('btn-resume').addEventListener('click', () => setPaused(false));
  el('btn-quit').addEventListener('click', () => toMenu());
  el('mm-expand').addEventListener('click', () => { sfx.ui('click'); hud.toggleMap(); });
}

function startMatch() {
  sfx.resume();
  sfx.ui('confirm');
  const wanted = parseSeed(stored.seed);
  if (stored.seed && wanted !== worldSeed) {
    hud.loading(30, 'Generating island...');
    // rebuild on the next frame so the loading panel is visible
    requestAnimationFrame(() => {
      try {
        worldSeed = wanted;
        game.buildWorld(worldSeed);
        hud.attach(game);
        launch();
      } catch (err) { bootError(err); }
    });
    return;
  }
  launch();
}

function launch() {
  hud.reset();
  paused = false;
  game.startMatch({
    name: stored.name,
    bots: stored.bots,
    difficulty: stored.difficulty / 100,
    seed: (Math.random() * 0x7fffffff) | 0
  });
  hud.showPause(game, false);
  if (!input.touchMode) input.requestLock();
}

function toMenu() {
  sfx.ui('back');
  paused = false;
  input.releaseLock();
  hud.reset();
  hud.showPause(game, false);
  game.state = GameState.MENU;
  hud.setState(GameState.MENU);
}

function setPaused(on) {
  if (game.state !== GameState.PLAYING && on) return;
  paused = on;
  game.paused = on;
  hud.showPause(game, on);
  if (on) {
    input.releaseLock();
  } else {
    hud.toggleMap(false);
    hud.toggleScoreboard(false);
    if (!input.touchMode) input.requestLock();
  }
  sfx.ui(on ? 'back' : 'click');
}

// --- on-screen buttons ------------------------------------------------------

function wireHudButtons() {
  const map = [
    ['btn-fire', 'fire', {}],
    ['btn-ads', 'aim', {}],
    ['btn-reload', 'reload', { tap: true }],
    ['btn-jump', 'jump', { tap: true }],
    ['btn-crouch', 'crouch', { tap: true }],
    ['btn-prone', 'prone', { tap: true }],
    ['btn-grenade', 'grenade', { tap: true }],
    ['btn-gloo', 'gloo', { tap: true }],
    ['btn-heal', 'heal', { tap: true }],
    ['btn-use', 'use', { tap: true }]
  ];
  for (const [id, action, opts] of map) {
    input.bindButton(document.getElementById(id), action, opts);
  }
  // weapon slot rows are clickable too
  document.querySelectorAll('.wslot').forEach((row) => {
    row.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const i = Number(row.dataset.slot);
      if (game.player && game.state === GameState.PLAYING) {
        game.player.equip(i);
        sfx.ui('click');
      }
    });
  });
  // clicking the canvas re-captures the mouse
  canvas.addEventListener('mousedown', () => {
    sfx.resume();
    if (game.state === GameState.PLAYING && !paused && !input.locked && !input.touchMode) {
      input.requestLock();
    }
  });
  window.addEventListener('keydown', (e) => {
    // Enter starts a match from the menu / results screen
    if (e.code === 'Enter') {
      if (game.state === GameState.MENU) { document.getElementById('btn-play').click(); }
      else if (game.state === GameState.RESULTS) { document.getElementById('btn-again').click(); }
    }
  });
  window.addEventListener('contextmenu', (e) => {
    if (game.state !== GameState.MENU) e.preventDefault();
  });
}

// --- frame loop -------------------------------------------------------------

let last = 0;
const DRAIN = { yaw: 0, pitch: 0 };

function loop(now) {
  const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
  last = now;

  const playing = game.state !== GameState.MENU && game.state !== GameState.LOADING;
  input.enabled = playing;

  if (playing) {
    // overlay toggles are handled here so the game core stays UI-agnostic
    if (input.pressed('pause')) {
      // ESC closes the map first, and only pauses when nothing is open
      if (hud.mapOpen) hud.toggleMap(false);
      else setPaused(!paused);
    }
    if (input.pressed('map') && !paused) { sfx.ui('click'); hud.toggleMap(); }
    const wantSb = input.down('scoreboard');
    if (wantSb !== sbShown) {
      sbShown = wantSb;
      hud.toggleScoreboard(wantSb);
    }
    if (paused) {
      input.takeLook(DRAIN);
      input.takeWheel();
    }
    game.update(dt, input);
    game.render();
    hud.update(game, dt, input);
  }
  input.endFrame();
  requestAnimationFrame(loop);
}

window.addEventListener('resize', () => { hud.cache = {}; });
document.addEventListener('visibilitychange', () => {
  if (document.hidden && game && game.state === GameState.PLAYING) setPaused(true);
});
window.addEventListener('error', (e) => { if (e.error) bootError(e.error); });

init();
