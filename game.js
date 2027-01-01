// ---------------------------------------------------------------------------
// Match orchestration: deploy -> fight -> results. Owns the world, the camera,
// every character, and the single code path that resolves a shot.
// ---------------------------------------------------------------------------

import {
  v3, clamp, lerp, damp, mat4, identity, dirFrom, rightFrom, yawTo,
  angleDelta, rayBox, distXZ, makeRng, TAU
} from './math.js';
import { World, MAT } from './world.js';
import { Renderer } from './renderer.js';
import { unitBox, unitCylinder, unitSphere, unitQuadXZ, ringWall, MeshData, addBox, rgb } from './geometry.js';
import { Character, STANCE, MAX_HP, MAX_EP, RADIUS } from './entity.js';
import { Bot, botName } from './bot.js';
import { Zone } from './zone.js';
import { Loot } from './loot.js';
import { WEAPONS, THROWABLES, damageAtRange } from './weapons.js';
import { sfx } from './audio.js';

export const GameState = {
  LOADING: 'loading',
  MENU: 'menu',
  PLANE: 'plane',
  FREEFALL: 'freefall',
  PLAYING: 'playing',
  DEAD: 'dead',
  RESULTS: 'results'
};

const IDENTITY = identity(mat4());
const TMP_A = v3();
const TMP_B = v3();
const TMP_C = v3();
const TMP_HIT = { t: 0, char: null, zone: null, gloo: null, mat: -1 };

export class Game {
  constructor(canvas, hud, settings) {
    this.canvas = canvas;
    this.hud = hud;
    this.settings = settings;
    this.renderer = new Renderer(canvas);
    this.state = GameState.LOADING;
    this.time = 0;
    this.frame = 0;
    this.paused = false;
    this.matchSeed = 0;
    this.rng = makeRng(1);

    this.world = null;
    this.zone = null;
    this.loot = null;
    this.characters = [];
    this.bots = [];
    this.player = null;

    this.glooWalls = [];
    this.projectiles = [];
    this.tracers = [];
    this.particles = [];
    this.smokes = [];
    this.floaters = [];
    this.killFeed = [];
    this.airdrops = [];

    this.camera = { pos: v3(0, 2, 8), yaw: 0, pitch: -0.1, fov: 78, near: 0.08, far: 620 };
    this.camDist = 4.2;
    this.shake = 0;
    this.viewKick = { pitch: 0, yaw: 0 };
    this.aimPoint = v3();
    this.hoverLoot = null;
    this.combatStart = 7;
    this.spectateTarget = null;
    this.results = null;
    this.resultTimer = 0;
    this.stats = { shots: 0, hits: 0, headshots: 0, damage: 0, pickups: 0 };

    this.gfx = null;
    this.zoneMesh = null;
    this.glooMesh = null;
    this.planeMesh = null;
    this.chuteMesh = null;
    this._scratch = [];
    this._chunkGpu = 0;
    this.plane = { x: 0, z: 0, y: 150, yaw: 0, speed: 46, t: 0, len: 620 };
    this.fps = 60;
    this._fpsAcc = 0;
    this._fpsCount = 0;

    this.renderer.onContextLost = () => {
      this.paused = true;
      this.hud.fatal('Graphics context was lost. Reload the page to continue.');
    };
  }

  // --- setup ---------------------------------------------------------------

  buildWorld(seed) {
    this.world = new World(seed);
    this._uploadWorld();
  }

  _uploadWorld() {
    const r = this.renderer;
    for (const c of this.world.chunks) {
      if (c.gpu) continue;
      c.gpu = r.createMesh(c.data);
      c.data = null;          // drop the CPU copy, it is a few MB per island
    }
    this.gfx = {
      box: r.createMesh(unitBox()),
      cyl: r.createMesh(unitCylinder(12)),
      sphere: r.createMesh(unitSphere(8, 12)),
      quad: r.createMesh(unitQuadXZ())
    };
    this.zoneMesh = r.createMesh(ringWall(84));
    this.glooMesh = r.createMesh(glooGeometry());
    this.planeMesh = r.createMesh(planeGeometry());
    this.chuteMesh = r.createMesh(chuteGeometry());
    this.crateMesh = r.createMesh(airdropGeometry());
  }

  /** Starts a fresh match. */
  startMatch(opts = {}) {
    const seed = opts.seed || (Date.now() & 0x7fffffff);
    this.matchSeed = seed;
    this.rng = makeRng(seed);
    this.time = 0;
    this.paused = false;
    this.results = null;
    this.stats = { shots: 0, hits: 0, headshots: 0, damage: 0, pickups: 0 };
    this.characters.length = 0;
    this.bots.length = 0;
    this.glooWalls.length = 0;
    this.projectiles.length = 0;
    this.tracers.length = 0;
    this.particles.length = 0;
    this.smokes.length = 0;
    this.floaters.length = 0;
    this.killFeed.length = 0;
    this.airdrops.length = 0;
    this.shake = 0;
    this.hoverLoot = null;

    this.zone = new Zone(this.world, this.rng, this.world.half * 0.99);
    this.zone.onPhase = (kind, phase) => this._onZonePhase(kind, phase);
    this.loot = new Loot(this);
    // GPU buffers for pickup models are shared across matches
    if (!this._lootGpu) this._lootGpu = new Map();
    this.loot.gpu = this._lootGpu;
    this.loot.spawnInitial();

    const botCount = clamp(opts.bots === undefined ? 23 : opts.bots, 1, 49);
    const difficulty = opts.difficulty === undefined ? 0.5 : opts.difficulty;

    // player
    const spawn = this._pickSpawn([]);
    this.player = new Character(this, {
      id: 0, name: opts.name || 'YOU', isPlayer: true, skin: 0,
      x: spawn.x, y: 0, z: spawn.z
    });
    this.characters.push(this.player);

    // bots
    const used = [spawn];
    for (let i = 0; i < botCount; i++) {
      const s = this._pickSpawn(used);
      used.push(s);
      const skill = clamp(difficulty * 0.75 + this.rng() * 0.5 - 0.1, 0.05, 1);
      const b = new Bot(this, {
        id: i + 1, name: botName(i, this.rng), x: s.x, y: 0, z: s.z,
        yaw: this.rng() * TAU, skill
      });
      this._equipBot(b, skill);
      this.characters.push(b);
      this.bots.push(b);
    }

    this.totalPlayers = this.characters.length;
    // Bots are on the ground from the first frame while the player is still
    // riding the plane, so hold their fire until roughly when a player lands.
    this.combatStart = 15;

    // deploy run: a flight line across the island
    const a = this.rng() * TAU;
    this.plane.yaw = a;
    this.plane.t = 0;
    this.plane.y = 150;
    const half = this.world.half;
    this.plane.x = -Math.sin(a) * -half * 1.25;
    this.plane.z = -Math.cos(a) * -half * 1.25;
    this.player.pos.x = this.plane.x;
    this.player.pos.z = this.plane.z;
    this.player.pos.y = this.plane.y;
    this.player.yaw = a;
    this.player.skydive = 'plane';
    this.state = GameState.PLANE;
    this.camera.yaw = a;
    this.camera.pitch = -0.25;
    sfx.plane();
    this.hud.setState(this.state);
    this.pushFeed({ text: `${this.totalPlayers} PLAYERS IN MATCH`, kind: 'info' });
  }

  _pickSpawn(used) {
    const pts = this.world.spawnPoints;
    // Aim for a wide spread, relaxing the constraint only when the island runs
    // out of room. Landing on top of each other is what made early fights a
    // scramble rather than a loot phase.
    for (let minGap = 78; minGap > 12; minGap *= 0.82) {
      for (let tries = 0; tries < 40; tries++) {
        const p = pts[Math.floor(this.rng() * pts.length) % pts.length];
        let ok = true;
        for (const u of used) {
          if (Math.hypot(u.x - p.x, u.z - p.z) < minGap) { ok = false; break; }
        }
        if (ok) return p;
      }
    }
    return pts[Math.floor(this.rng() * pts.length) % pts.length];
  }

  /**
   * Bots deploy the same way the player does: melee only, no armour, and a
   * little starting ammo so the first gun they find is usable. Everything
   * else has to be looted, which is what paces the opening minute.
   */
  _equipBot(b, skill) {
    const rng = this.rng;
    // a lucky few land straight onto a side-arm
    if (rng() < 0.12 + skill * 0.1) b.giveWeapon(rng() < 0.6 ? 'p92' : 'smg40');
    b.ammo.light = 24 + Math.floor(rng() * 24);
    b.ammo.heavy = Math.floor(rng() * 20);
    b.items.bandage = rng() < 0.3 ? 1 : 0;
    b.equip(b.bestSlot());
    b.switchTime = 0;
  }

  get aliveCount() {
    let n = 0;
    for (const c of this.characters) if (c.alive) n++;
    return n;
  }

  // --- main loop -----------------------------------------------------------

  update(dt, input) {
    this.frame++;
    this._fpsAcc += dt;
    this._fpsCount++;
    if (this._fpsAcc > 0.4) {
      this.fps = this._fpsCount / this._fpsAcc;
      this._fpsAcc = 0;
      this._fpsCount = 0;
    }
    if (this.paused) { this._updateCamera(dt, input); return; }
    this.time += dt;

    switch (this.state) {
      case GameState.PLANE: this._updatePlane(dt, input); break;
      case GameState.FREEFALL: this._updateFreefall(dt, input); break;
      case GameState.PLAYING: this._updatePlayer(dt, input); break;
      case GameState.DEAD:
        this._updateSpectate(dt, input);
        this.resultTimer -= dt;
        if (this.resultTimer <= 0) this._finish(false);
        break;
      case GameState.RESULTS: this._updateSpectate(dt, input); break;
      default: break;
    }

    // world simulation runs from the moment the match starts, so the island is
    // already alive by the time the player touches the ground
    this.zone.update(dt);
    for (const b of this.bots) if (b.alive) b.update(dt);
    if (this.player.alive && this.state === GameState.PLAYING) this.player.update(dt);
    this._zoneDamage(dt);
    this._updateProjectiles(dt);
    this._updateGloo(dt);
    this._updateEffects(dt);
    this.loot.update(dt);
    this._updateCamera(dt, input);

    if (this.state === GameState.PLAYING && this.aliveCount === 1 && this.player.alive) {
      this._finish(true);
    }
  }

  _updatePlane(dt, input) {
    const p = this.plane;
    p.t += p.speed * dt;
    const dir = dirFrom(p.yaw, 0, TMP_A);
    p.x += dir.x * p.speed * dt;
    p.z += dir.z * p.speed * dt;
    this.player.pos.x = p.x;
    this.player.pos.y = p.y;
    this.player.pos.z = p.z;
    this.player.yaw = p.yaw;
    const look = input.takeLook(LOOK);
    this.camera.yaw += look.yaw;
    this.camera.pitch = clamp(this.camera.pitch + look.pitch, -1.2, 0.6);
    // The plane starts beyond the shoreline and flies over the island, so the
    // "last chance to jump" test is about leaving on the far side - not simply
    // being outside the island bounds (which is true at take-off).
    const fromCentre = Math.hypot(p.x, p.z);
    const pastMiddle = p.t > p.len * 0.5;
    const forced = pastMiddle && fromCentre > this.world.half * 0.72;
    if (input.pressed('jump') || input.pressed('use') || forced) {
      this.state = GameState.FREEFALL;
      this.player.skydive = 'fall';
      this.player.vel.y = -14;
      this.player.vel.x = dir.x * 22;
      this.player.vel.z = dir.z * 22;
      this.hud.setState(this.state);
      sfx.ui('confirm');
    }
  }

  _updateFreefall(dt, input) {
    const p = this.player;
    const look = input.takeLook(LOOK);
    p.yaw += look.yaw;
    this.camera.yaw = p.yaw;
    this.camera.pitch = clamp(this.camera.pitch + look.pitch, -1.4, 0.4);
    const mv = input.moveVector(MOVE);
    const chute = p.pos.y < 46;
    p.skydive = chute ? 'chute' : 'fall';
    const fwd = dirFrom(p.yaw, 0, TMP_A);
    const right = rightFrom(p.yaw, TMP_B);
    const maxH = chute ? 13 : 26;
    const wantX = (fwd.x * mv.y + right.x * mv.x) * maxH;
    const wantZ = (fwd.z * mv.y + right.z * mv.x) * maxH;
    p.vel.x = damp(p.vel.x, wantX, chute ? 3 : 1.6, dt);
    p.vel.z = damp(p.vel.z, wantZ, chute ? 3 : 1.6, dt);
    const termY = chute ? -8.5 : -58;
    p.vel.y = damp(p.vel.y, termY, chute ? 4 : 1.1, dt);
    p.pos.x = clamp(p.pos.x + p.vel.x * dt, -this.world.half + 3, this.world.half - 3);
    p.pos.z = clamp(p.pos.z + p.vel.z * dt, -this.world.half + 3, this.world.half - 3);
    p.pos.y += p.vel.y * dt;
    // land on rooftops as well as the ground
    const feet = this._groundBelow(p.pos.x, p.pos.z, p.pos.y);
    if (p.pos.y <= feet) {
      p.pos.y = feet;
      p.vel.x *= 0.2;
      p.vel.z *= 0.2;
      p.vel.y = 0;
      p.skydive = null;
      p.grounded = true;
      this.state = GameState.PLAYING;
      this.hud.setState(this.state);
      this.pushFeed({ text: 'YOU HAVE LANDED - LOOT UP', kind: 'info' });
      sfx.step(0);
    }
  }

  _groundBelow(x, z, y) {
    let top = this.world.groundY(x, z);
    const list = this.world.queryRegion(x - RADIUS, z - RADIUS, x + RADIUS, z + RADIUS, this._scratch);
    for (const c of list) {
      if (x + RADIUS <= c.minX || x - RADIUS >= c.maxX || z + RADIUS <= c.minZ || z - RADIUS >= c.maxZ) continue;
      if (c.maxY <= y + 0.2 && c.maxY > top) top = c.maxY;
    }
    return top;
  }

  // --- player control ------------------------------------------------------

  _updatePlayer(dt, input) {
    const p = this.player;
    if (!p.alive) return;

    // look
    const look = input.takeLook(LOOK);
    const sens = p.aiming ? 1 / Math.sqrt(p.weapon.zoom) : 1;
    p.yaw += look.yaw * sens;
    p.pitch = clamp(p.pitch + look.pitch * sens, -1.35, 1.35);
    if (p.yaw > Math.PI) p.yaw -= TAU;
    if (p.yaw < -Math.PI) p.yaw += TAU;

    // recoil recovery: pull back the kick that characterFire() added
    if (this.viewKick.pitch > 0.00001) {
      const back = this.viewKick.pitch * (1 - Math.exp(-9 * dt));
      this.viewKick.pitch -= back;
      p.pitch = clamp(p.pitch - back, -1.35, 1.35);
    }

    // stances
    if (input.pressed('crouch')) p.toggleStance(STANCE.CROUCH);
    if (input.pressed('prone')) p.toggleStance(STANCE.PRONE);
    if (input.pressed('jump')) {
      if (p.stance !== STANCE.STAND) p.setStance(STANCE.STAND);
      else p.jump();
    }

    // weapon selection
    if (input.pressed('slot1')) p.equip(0);
    if (input.pressed('slot2')) p.equip(1);
    if (input.pressed('slot3')) p.equip(2);
    if (input.pressed('nextWeapon')) p.cycleWeapon(1);
    const wheel = input.takeWheel();
    if (wheel) p.cycleWeapon(wheel > 0 ? 1 : -1);

    // aim
    const wantAim = input.down('aim') && p.weapon.cls !== 'MELEE' && !p.busy;
    if (wantAim !== p.aiming) p.aiming = wantAim;

    // reload
    if (input.pressed('reload')) p.startReload();

    // heal: prefers the item that is actually useful
    if (input.pressed('heal')) {
      if (p.hp < MAX_HP && p.items.medkit && p.hp <= MAX_HP - 60) p.startHeal('medkit');
      else if (p.hp < MAX_HP && p.items.bandage) p.startHeal('bandage');
      else if (p.hp < MAX_HP && p.items.medkit) p.startHeal('medkit');
      else if (p.ep < MAX_EP && p.items.mushroom) p.startHeal('mushroom');
      else this.hud.toast('No healing items', 'warn');
    }

    // throwables
    if (input.pressed('grenade')) {
      if (p.items.grenade > 0 && !p.busy && !p.pendingThrow) this.startThrow(p, 'grenade', null);
      else if (!p.items.grenade) this.hud.toast('No grenades', 'warn');
    }
    if (input.pressed('gloo')) {
      if (p.items.gloo > 0 && !p.busy && !p.pendingThrow) this.startThrow(p, 'gloo', null);
      else if (!p.items.gloo) this.hud.toast('No gloo walls', 'warn');
    }

    // pick up
    this.hoverLoot = this.loot.nearest(p.pos, 2.6, null);
    if (this.hoverLoot && Math.abs(this.hoverLoot.pos.y - p.pos.y) > 2.4) this.hoverLoot = null;
    if (input.pressed('use') && this.hoverLoot) this.pickUp(p, this.hoverLoot);

    // fire
    const w = p.weapon;
    const wantFire = w.auto ? input.down('fire') : input.pressed('fire');
    if (wantFire) {
      if (p.canFire()) {
        this.characterFire(p);
      } else if (!p.busy && p.slot !== 2 && p.slotData && p.slotData.mag <= 0) {
        // dry fire: reload automatically, or say so when there is nothing left
        if (p.canReload()) p.startReload();
        else if (input.pressed('fire')) { sfx.pin(); this.hud.toast('No ammo', 'warn'); }
      }
    }

    // movement
    const mv = input.moveVector(MOVE);
    p.move(dt, mv, input.down('sprint'));
  }

  _updateSpectate(dt, input) {
    const look = input.takeLook(LOOK);
    this.camera.yaw += look.yaw;
    this.camera.pitch = clamp(this.camera.pitch + look.pitch, -1.2, 0.5);
    if (!this.spectateTarget || !this.spectateTarget.alive) {
      let best = null, bestScore = -1;
      for (const c of this.characters) {
        if (!c.alive) continue;
        const score = c.kills * 10 + this.rng();
        if (score > bestScore) { bestScore = score; best = c; }
      }
      this.spectateTarget = best;
    }
  }

  // --- camera --------------------------------------------------------------

  _updateCamera(dt, input) {
    const cam = this.camera;
    const p = this.player;
    const scoped = this.state === GameState.PLAYING && p.alive && p.aiming && p.weapon.scoped;
    const baseFov = this.settings.fov;
    let targetFov = baseFov;

    if (this.state === GameState.PLANE) {
      const dir = dirFrom(cam.yaw, cam.pitch, TMP_A);
      cam.pos.x = this.plane.x - dir.x * 14;
      cam.pos.y = this.plane.y - dir.y * 14 + 2;
      cam.pos.z = this.plane.z - dir.z * 14;
      cam.fov = damp(cam.fov, baseFov + 6, 6, dt);
      return;
    }

    let focus = p;
    if (this.state === GameState.DEAD || this.state === GameState.RESULTS) {
      focus = this.spectateTarget || p;
    }

    if (scoped) {
      // scoped view sits at the eye, like the original's scope mode
      const fwd = dirFrom(p.yaw, p.pitch, TMP_A);
      const right = rightFrom(p.yaw, TMP_B);
      cam.pos.x = p.pos.x + fwd.x * 0.18 + right.x * 0.05;
      cam.pos.y = p.eyeY + 0.06;
      cam.pos.z = p.pos.z + fwd.z * 0.18 + right.z * 0.05;
      cam.yaw = p.yaw;
      cam.pitch = p.pitch;
      targetFov = baseFov / p.weapon.zoom;
      this.camDist = 0;
    } else {
      const aiming = focus.alive && focus.aiming;
      const wantDist = this.state === GameState.FREEFALL ? 7.5 : aiming ? 2.35 : 4.3;
      const shoulder = this.state === GameState.FREEFALL ? 0 : aiming ? 0.85 : 0.6;
      const height = focus.pos.y + (focus.info ? focus.info.eye : 1.6) + (aiming ? 0.06 : 0.1);
      if (this.state === GameState.PLAYING || this.state === GameState.FREEFALL) {
        cam.yaw = focus.yaw;
        cam.pitch = clamp(focus.pitch, -1.35, 1.35);
      }
      const fwd = dirFrom(cam.yaw, cam.pitch, TMP_A);
      const right = rightFrom(cam.yaw, TMP_B);
      const pivotX = focus.pos.x + right.x * shoulder;
      const pivotY = height;
      const pivotZ = focus.pos.z + right.z * shoulder;
      // pull the camera in when a wall is behind the shoulder
      let dist = wantDist;
      const hit = this.world.raycast(pivotX, pivotY, pivotZ, -fwd.x, -fwd.y, -fwd.z, wantDist + 0.45);
      if (hit) dist = Math.max(0.55, hit.t - 0.42);
      this.camDist = damp(this.camDist, dist, 16, dt);
      cam.pos.x = pivotX - fwd.x * this.camDist;
      cam.pos.y = pivotY - fwd.y * this.camDist;
      cam.pos.z = pivotZ - fwd.z * this.camDist;
      if (focus.alive && focus.aiming) targetFov = baseFov / focus.weapon.zoom;
    }

    // shake
    if (this.shake > 0.001) {
      const s = this.shake;
      cam.pos.x += (this.rng() - 0.5) * s * 0.5;
      cam.pos.y += (this.rng() - 0.5) * s * 0.5;
      cam.pos.z += (this.rng() - 0.5) * s * 0.5;
      cam.yaw += (this.rng() - 0.5) * s * 0.02;
      cam.pitch += (this.rng() - 0.5) * s * 0.02;
      this.shake = damp(this.shake, 0, 6, dt);
    }
    cam.fov = damp(cam.fov, targetFov, 14, dt);

    // where the crosshair actually points
    const dir = dirFrom(cam.yaw, cam.pitch, TMP_A);
    const range = 500;
    const hit = this.world.raycast(cam.pos.x, cam.pos.y, cam.pos.z, dir.x, dir.y, dir.z, range);
    const t = hit ? hit.t : range;
    this.aimPoint.x = cam.pos.x + dir.x * t;
    this.aimPoint.y = cam.pos.y + dir.y * t;
    this.aimPoint.z = cam.pos.z + dir.z * t;
    void input;
  }

  // --- combat --------------------------------------------------------------

  /** Fires the character's current weapon. Single entry point for all shots. */
  characterFire(char) {
    if (!char.canFire()) return;
    // Measure the cone BEFORE the shot is consumed: consumeShot() adds this
    // shot's bloom, and that must only widen the *next* one. Otherwise a
    // rested, scoped first shot fires with recoil it has not made yet.
    const spread = char.spread();
    const w = char.consumeShot();
    const distToPlayer = char === this.player ? 0 : distXZ(char.pos, this.player.pos);
    sfx.gunshot(w.cls, distToPlayer);
    if (char === this.player) {
      this.stats.shots += w.pellets;
      this.shake = Math.min(1.4, this.shake + w.recoil * 0.12);
      // muzzle climb: one kick per shot, recovered smoothly in _updatePlayer
      const kick = w.recoil * 1.05 * (Math.PI / 180) * (char.aiming ? 0.72 : 1);
      char.pitch = clamp(char.pitch + kick, -1.35, 1.35);
      this.viewKick.pitch += kick;
    }
    // bots react to the noise, and the player sees a minimap ping
    const loud = w.cls === 'SNIPER' ? 130 : w.cls === 'SHOTGUN' ? 80 : 95;
    for (const b of this.bots) if (b !== char) b.hearShot(char.pos, loud);
    if (char !== this.player && distToPlayer < 170) {
      this.hud.ping(char.pos.x, char.pos.z, this.time);
    }

    if (w.cls === 'MELEE') { this._meleeSwing(char, w); return; }

    const origin = TMP_C;
    origin.x = char.pos.x;
    origin.y = char.eyeY - 0.08;
    origin.z = char.pos.z;

    // Aim direction: the player aims through the crosshair, bots aim from the
    // eye at whatever they are tracking.
    let aimX, aimY, aimZ;
    if (char === this.player) {
      aimX = this.aimPoint.x; aimY = this.aimPoint.y; aimZ = this.aimPoint.z;
    } else {
      const d = dirFrom(char.yaw, char.pitch, TMP_A);
      aimX = origin.x + d.x * 200; aimY = origin.y + d.y * 200; aimZ = origin.z + d.z * 200;
    }
    let dx = aimX - origin.x, dy = aimY - origin.y, dz = aimZ - origin.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;

    const muzzle = char.muzzlePoint(char.muzzle);
    for (let i = 0; i < w.pellets; i++) {
      const j = this._jitter(dx, dy, dz, spread, w.pellets > 1 ? 1 : 0.85);
      this._castBullet(char, origin, j, w, muzzle);
    }
  }

  /** Random direction inside a cone around (dx,dy,dz). */
  _jitter(dx, dy, dz, spread, scale) {
    if (spread <= 0.00001) return { x: dx, y: dy, z: dz };
    const a = this.rng() * TAU;
    const r = Math.sqrt(this.rng()) * spread * scale;
    // build a basis around the direction
    let ux = -dz, uy = 0, uz = dx;
    let ul = Math.hypot(ux, uy, uz);
    if (ul < 1e-5) { ux = 1; uy = 0; uz = 0; ul = 1; }
    ux /= ul; uy /= ul; uz /= ul;
    const vx = dy * uz - dz * uy;
    const vy = dz * ux - dx * uz;
    const vz = dx * uy - dy * ux;
    const sr = Math.sin(r), cr = Math.cos(r);
    const ox = (ux * Math.cos(a) + vx * Math.sin(a)) * sr;
    const oy = (uy * Math.cos(a) + vy * Math.sin(a)) * sr;
    const oz = (uz * Math.cos(a) + vz * Math.sin(a)) * sr;
    const nx = dx * cr + ox, ny = dy * cr + oy, nz = dz * cr + oz;
    const nl = Math.hypot(nx, ny, nz) || 1;
    return { x: nx / nl, y: ny / nl, z: nz / nl };
  }

  _castBullet(shooter, origin, dir, w, muzzle) {
    const maxDist = w.maxRange;
    const hit = this._traceHit(shooter, origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, maxDist);
    const endX = origin.x + dir.x * hit.t;
    const endY = origin.y + dir.y * hit.t;
    const endZ = origin.z + dir.z * hit.t;

    this.tracers.push({
      ax: muzzle.x, ay: muzzle.y, az: muzzle.z,
      bx: endX, by: endY, bz: endZ,
      life: 0.055, color: w.tracer
    });

    if (hit.char) {
      const dist = hit.t;
      const zone = hit.zone;
      const raw = damageAtRange(w, dist) * (zone === 'head' ? w.headMul : zone === 'legs' ? w.limbMul : 1);
      const applied = hit.char.takeDamage(raw, zone, shooter, w.id);
      this._blood(endX, endY, endZ, zone === 'head');
      if (shooter === this.player) {
        this.stats.hits++;
        this.stats.damage += applied;
        if (zone === 'head') this.stats.headshots++;
        this.hud.hitMarker(zone === 'head');
        sfx.hitmark(zone === 'head');
        this.addFloater(endX, endY + 0.2, endZ, String(applied), zone === 'head' ? 'crit' : 'dmg');
      }
      if (hit.char === this.player) {
        sfx.hurt(applied);
        this.hud.damageFrom(this._relativeAngle(shooter ? shooter.pos : origin), applied);
        this.shake = Math.min(1.2, this.shake + applied * 0.006);
      }
    } else if (hit.gloo) {
      hit.gloo.hp -= damageAtRange(w, hit.t) * 0.85;
      if (hit.gloo.hp <= 0) this._breakGloo(hit.gloo);
      this._impact(endX, endY, endZ, dir, 5, hit.t);
    } else {
      this._impact(endX, endY, endZ, dir, hit.mat, hit.t);
    }
  }

  /**
   * Nearest hit along a ray: world geometry, characters, gloo walls.
   * Returns the shared TMP_HIT record.
   */
  _traceHit(shooter, ox, oy, oz, dx, dy, dz, maxDist) {
    const world = this.world;
    const wallHit = world.raycast(ox, oy, oz, dx, dy, dz, maxDist);
    let best = wallHit ? wallHit.t : maxDist;
    let bestChar = null, bestZone = null, bestGloo = null;
    let bestMat = wallHit ? wallHit.mat : -1;

    for (const c of this.characters) {
      if (c === shooter || !c.alive || c.skydive) continue;
      // cheap reject: is the character anywhere near the ray?
      const px = c.pos.x - ox, py = c.pos.y + 0.9 - oy, pz = c.pos.z - oz;
      const along = px * dx + py * dy + pz * dz;
      if (along < -1.5 || along > best + 1.5) continue;
      const perp2 = (px * px + py * py + pz * pz) - along * along;
      if (perp2 > 4.2) continue;
      const boxes = c.hitboxes();
      for (let i = 0; i < 3; i++) {
        const t = rayBox(ox, oy, oz, dx, dy, dz, boxes[i], best);
        if (t >= 0 && t < best) {
          best = t;
          bestChar = c;
          bestZone = boxes[i].zone;
          bestGloo = null;
          bestMat = -1;
        }
      }
    }

    for (const g of this.glooWalls) {
      if (!g.alive) continue;
      const t = rayBox(ox, oy, oz, dx, dy, dz, g.box, best);
      if (t >= 0 && t < best) {
        best = t;
        bestGloo = g;
        bestChar = null;
        bestZone = null;
        bestMat = -1;
      }
    }

    TMP_HIT.t = best;
    TMP_HIT.char = bestChar;
    TMP_HIT.zone = bestZone;
    TMP_HIT.gloo = bestGloo;
    TMP_HIT.mat = bestMat;
    return TMP_HIT;
  }

  _meleeSwing(char, w) {
    const fwd = dirFrom(char.yaw, char.pitch, TMP_A);
    let best = null, bestD = w.range;
    for (const c of this.characters) {
      if (c === char || !c.alive) continue;
      const d = Math.hypot(c.pos.x - char.pos.x, c.pos.z - char.pos.z);
      if (d > bestD) continue;
      const dot = ((c.pos.x - char.pos.x) * fwd.x + (c.pos.z - char.pos.z) * fwd.z) / (d || 1);
      if (dot < 0.5) continue;
      bestD = d;
      best = c;
    }
    if (best) {
      const applied = best.takeDamage(w.dmg, 'body', char, w.id);
      this._blood(best.pos.x, best.eyeY - 0.3, best.pos.z, false);
      if (char === this.player) {
        this.stats.hits++;
        this.stats.damage += applied;
        this.hud.hitMarker(false);
        sfx.hitmark(false);
        this.addFloater(best.pos.x, best.eyeY, best.pos.z, String(applied), 'dmg');
      }
      if (best === this.player) {
        sfx.hurt(applied);
        this.hud.damageFrom(this._relativeAngle(char.pos), applied);
      }
    }
    for (const g of this.glooWalls) {
      if (!g.alive) continue;
      if (Math.abs(g.x - char.pos.x) < 2.6 && Math.abs(g.z - char.pos.z) < 2.6) {
        g.hp -= w.dmg * 2;
        if (g.hp <= 0) this._breakGloo(g);
      }
    }
  }

  // --- throwables ----------------------------------------------------------

  startThrow(char, kind, aimAt) {
    if (char.pendingThrow || char.busy) return;
    char.pendingThrow = { kind, aimAt: aimAt ? { x: aimAt.x, y: aimAt.y, z: aimAt.z } : null };
    char.throwTime = 0.42;
    char.aiming = false;
  }

  releaseThrow(char, pending) {
    const def = THROWABLES[pending.kind];
    if (!def || char.items[pending.kind] <= 0) return;
    char.items[pending.kind]--;
    const origin = v3(char.pos.x, char.eyeY - 0.1, char.pos.z);
    let dx, dy, dz;
    if (char === this.player) {
      dx = this.aimPoint.x - origin.x;
      dy = this.aimPoint.y - origin.y;
      dz = this.aimPoint.z - origin.z;
      const l = Math.hypot(dx, dy, dz) || 1;
      dx /= l; dy /= l; dz /= l;
      dy += 0.22;             // lob it
    } else if (pending.aimAt) {
      dx = pending.aimAt.x - origin.x;
      dy = pending.aimAt.y - origin.y;
      dz = pending.aimAt.z - origin.z;
      const flat = Math.hypot(dx, dz) || 1;
      const l = Math.hypot(dx, dy, dz) || 1;
      dx /= l; dz /= l;
      dy = 0.32 + flat / 90;
    } else {
      const d = dirFrom(char.yaw, char.pitch, TMP_A);
      dx = d.x; dy = d.y + 0.24; dz = d.z;
    }
    const nl = Math.hypot(dx, dy, dz) || 1;
    const speed = def.throwSpeed;
    const proj = {
      kind: pending.kind,
      owner: char,
      pos: origin,
      vel: v3((dx / nl) * speed, (dy / nl) * speed, (dz / nl) * speed),
      fuse: def.fuse,
      life: 8,
      spin: 0,
      def,
      yaw: char.yaw,
      bounces: 0
    };
    this.projectiles.push(proj);
    sfx.pin();
  }

  _updateProjectiles(dt) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const pr = this.projectiles[i];
      pr.fuse -= dt;
      pr.life -= dt;
      pr.spin += dt * 6;
      pr.vel.y -= 22 * dt;
      const nx = pr.pos.x + pr.vel.x * dt;
      const ny = pr.pos.y + pr.vel.y * dt;
      const nz = pr.pos.z + pr.vel.z * dt;
      // sphere-ish collision: cast from old to new position
      const dx = nx - pr.pos.x, dy = ny - pr.pos.y, dz = nz - pr.pos.z;
      const d = Math.hypot(dx, dy, dz);
      let landed = false;
      if (d > 0.0001) {
        const hit = this.world.raycast(pr.pos.x, pr.pos.y, pr.pos.z, dx / d, dy / d, dz / d, d + 0.12);
        if (hit) {
          // move to just before the surface and bounce
          const t = Math.max(0, hit.t - 0.1);
          pr.pos.x += (dx / d) * t;
          pr.pos.y += (dy / d) * t;
          pr.pos.z += (dz / d) * t;
          pr.bounces++;
          if (pr.kind === 'gloo') {
            landed = true;
          } else {
            // crude reflection: kill most of the energy
            pr.vel.x *= -0.28;
            pr.vel.y *= -0.34;
            pr.vel.z *= -0.28;
            if (Math.abs(pr.vel.y) < 1.2 && pr.pos.y - this.world.groundY(pr.pos.x, pr.pos.z) < 0.4) {
              pr.vel.y = 0;
              pr.vel.x *= 0.5;
              pr.vel.z *= 0.5;
            }
            sfx.impact(MAT.CONCRETE, distXZ(pr.pos, this.player.pos));
          }
        } else {
          pr.pos.x = nx; pr.pos.y = ny; pr.pos.z = nz;
        }
      }
      const gy = this.world.groundY(pr.pos.x, pr.pos.z);
      if (pr.pos.y < gy + 0.1) {
        pr.pos.y = gy + 0.1;
        if (pr.kind === 'gloo') landed = true;
        else { pr.vel.y = Math.abs(pr.vel.y) * 0.25; pr.vel.x *= 0.6; pr.vel.z *= 0.6; }
      }

      if (pr.kind === 'gloo' && (landed || pr.fuse <= 0)) {
        this._deployGloo(pr);
        this.projectiles.splice(i, 1);
        continue;
      }
      if (pr.fuse <= 0 || pr.life <= 0) {
        if (pr.kind === 'grenade') this._explode(pr);
        else if (pr.kind === 'smoke') this._smoke(pr);
        this.projectiles.splice(i, 1);
      }
    }
  }

  _explode(pr) {
    const def = pr.def;
    const dist = distXZ(pr.pos, this.player.pos);
    sfx.explosion(dist);
    this.shake = Math.min(2.2, this.shake + clamp(20 / (1 + dist), 0, 1.6));
    for (let i = 0; i < 26; i++) {
      const a = this.rng() * TAU, sp = 3 + this.rng() * 12;
      this.particles.push({
        x: pr.pos.x, y: pr.pos.y + 0.2, z: pr.pos.z,
        vx: Math.cos(a) * sp, vy: 2 + this.rng() * 9, vz: Math.sin(a) * sp,
        life: 0.5 + this.rng() * 0.7, max: 1.2, size: 0.5 + this.rng() * 0.9,
        color: i % 3 === 0 ? [1, 0.8, 0.35] : [0.42, 0.4, 0.38], drag: 2.4, kind: 'boom'
      });
    }
    for (const c of this.characters) {
      if (!c.alive) continue;
      const d = Math.hypot(c.pos.x - pr.pos.x, (c.eyeY - 0.5) - pr.pos.y, c.pos.z - pr.pos.z);
      if (d > def.radius) continue;
      if (!this.world.hasLineOfSight(pr.pos.x, pr.pos.y + 0.2, pr.pos.z, c.pos.x, c.pos.y + 0.6, c.pos.z)) continue;
      const falloff = Math.pow(1 - d / def.radius, 1.35);
      const applied = c.takeDamage(def.dmg * falloff, 'body', pr.owner, 'grenade');
      if (c === this.player) {
        sfx.hurt(applied);
        this.hud.damageFrom(this._relativeAngle(pr.pos), applied);
      } else if (pr.owner === this.player) {
        this.stats.damage += applied;
        this.addFloater(c.pos.x, c.eyeY, c.pos.z, String(applied), 'dmg');
      }
    }
    for (const g of this.glooWalls) {
      if (!g.alive) continue;
      const d = Math.hypot(g.x - pr.pos.x, g.z - pr.pos.z);
      if (d < def.radius) { g.hp -= def.dmg * (1 - d / def.radius); if (g.hp <= 0) this._breakGloo(g); }
    }
  }

  _smoke(pr) {
    this.smokes.push({ x: pr.pos.x, y: pr.pos.y, z: pr.pos.z, r: pr.def.radius, life: pr.def.smokeTime });
  }

  _deployGloo(pr) {
    const def = THROWABLES.gloo;
    // snap the panel to the nearest 90 degrees so its box is an exact fit
    const q = Math.round(pr.yaw / (Math.PI / 2)) % 4;
    const along = q % 2 === 0;
    const w = def.width, th = def.thickness, h = def.height;
    const gy = this._groundBelow(pr.pos.x, pr.pos.z, pr.pos.y + 1.2);
    const g = {
      alive: true,
      hp: def.hp,
      maxHp: def.hp,
      life: def.life,
      x: pr.pos.x,
      y: gy,
      z: pr.pos.z,
      sx: along ? w : th,
      sz: along ? th : w,
      sy: h,
      grow: 0,
      box: {
        minX: pr.pos.x - (along ? w : th) / 2, maxX: pr.pos.x + (along ? w : th) / 2,
        minY: gy, maxY: gy + h,
        minZ: pr.pos.z - (along ? th : w) / 2, maxZ: pr.pos.z + (along ? th : w) / 2,
        mat: MAT.CONCRETE
      },
      owner: pr.owner
    };
    this.glooWalls.push(g);
    sfx.gloo();
    for (let i = 0; i < 10; i++) {
      const a = this.rng() * TAU;
      this.particles.push({
        x: g.x, y: gy + this.rng() * h, z: g.z,
        vx: Math.cos(a) * 2, vy: 1 + this.rng() * 2, vz: Math.sin(a) * 2,
        life: 0.4, max: 0.4, size: 0.35, color: [0.6, 0.9, 1], drag: 3, kind: 'gloo'
      });
    }
  }

  _breakGloo(g) {
    g.alive = false;
    for (let i = 0; i < 14; i++) {
      const a = this.rng() * TAU;
      this.particles.push({
        x: g.x, y: g.y + this.rng() * g.sy, z: g.z,
        vx: Math.cos(a) * 4, vy: 1 + this.rng() * 4, vz: Math.sin(a) * 4,
        life: 0.5, max: 0.5, size: 0.3, color: [0.65, 0.92, 1], drag: 2.6, kind: 'gloo'
      });
    }
    sfx.impact(MAT.GLASS, distXZ(g, this.player.pos));
  }

  _updateGloo(dt) {
    for (let i = this.glooWalls.length - 1; i >= 0; i--) {
      const g = this.glooWalls[i];
      g.grow = Math.min(1, g.grow + dt * 5);
      g.life -= dt;
      if (g.life <= 0) g.alive = false;
      if (!g.alive) this.glooWalls.splice(i, 1);
    }
    for (let i = this.smokes.length - 1; i >= 0; i--) {
      const s = this.smokes[i];
      s.life -= dt;
      if (s.life <= 0) this.smokes.splice(i, 1);
    }
  }

  /** True when a gloo wall or smoke cloud blocks the segment a->b. */
  glooBlocks(ax, ay, az, bx, by, bz) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const d = Math.hypot(dx, dy, dz);
    if (d < 0.001) return false;
    const ux = dx / d, uy = dy / d, uz = dz / d;
    for (const g of this.glooWalls) {
      if (!g.alive) continue;
      const t = rayBox(ax, ay, az, ux, uy, uz, g.box, d);
      if (t >= 0 && t < d) return true;
    }
    for (const s of this.smokes) {
      // distance from the smoke centre to the segment
      const px = s.x - ax, py = s.y + 1.2 - ay, pz = s.z - az;
      const along = clamp(px * ux + py * uy + pz * uz, 0, d);
      const cx = ax + ux * along, cy = ay + uy * along, cz = az + uz * along;
      if (Math.hypot(s.x - cx, s.y + 1.2 - cy, s.z - cz) < s.r * 0.8) return true;
    }
    return false;
  }

  // --- world events --------------------------------------------------------

  _zoneDamage(dt) {
    const dps = this.zone.dps;
    if (dps <= 0) return;
    this._zoneTick = (this._zoneTick || 0) + dt;
    const tick = this._zoneTick >= 1;
    if (tick) this._zoneTick = 0;
    for (const c of this.characters) {
      if (!c.alive || c.skydive) continue;
      if (this.zone.distanceOutside(c.pos) <= 0) { c._zoneAcc = 0; continue; }
      c._zoneAcc = (c._zoneAcc || 0) + dps * dt;
      if (c._zoneAcc >= 1) {
        const whole = Math.floor(c._zoneAcc);
        c._zoneAcc -= whole;
        c.takeDamage(whole, 'body', null, 'zone');
      }
      if (c === this.player && tick) {
        sfx.zoneBurn();
        this.hud.toast('OUTSIDE THE SAFE ZONE', 'danger');
      }
    }
  }

  _onZonePhase(kind, phase) {
    if (kind === 'shrink') {
      if (this.player.alive) sfx.zoneWarn();
      this.pushFeed({ text: `ZONE ${phase + 1} IS CLOSING`, kind: 'zone' });
    } else if (phase % 2 === 1) {
      // airdrop every other phase, inside the new circle
      const a = this.rng() * TAU;
      const r = this.zone.radius * 0.55 * Math.sqrt(this.rng());
      const x = clamp(this.zone.cx + Math.cos(a) * r, -this.world.half + 12, this.world.half - 12);
      const z = clamp(this.zone.cz + Math.sin(a) * r, -this.world.half + 12, this.world.half - 12);
      this.airdrops.push({ x, z, y: 120, landed: false });
      this.pushFeed({ text: 'AIRDROP INCOMING', kind: 'drop' });
    }
  }

  onFootstep(char) {
    const d = char === this.player ? 0 : distXZ(char.pos, this.player.pos);
    if (d < 34) sfx.step(d, char.inWater > 0);
  }

  nearestLoot(pos, dist, char, weaponBonus) { return this.loot.nearest(pos, dist, char, weaponBonus); }

  /** Bearing of a world point relative to where the player is facing. */
  _relativeAngle(src) {
    return angleDelta(this.player.yaw, yawTo(this.player.pos, src));
  }

  pickUp(char, lootItem) {
    const label = this.loot.pickUp(char, lootItem);
    if (label && char === this.player) {
      sfx.pickup();
      this.hud.toast('+ ' + label, 'pickup');
      this.stats.pickups++;
    }
    return label;
  }

  killCharacter(victim, attacker, weaponId, zone) {
    if (!victim.alive) return;
    victim.alive = false;
    victim.deathTime = this.time;
    victim.rank = this.aliveCount + 1;   // includes the character just downed
    victim.deathRoll = 1.2;
    this.loot.dropFrom(victim);
    if (attacker && attacker !== victim) {
      attacker.kills++;
      if (attacker === this.player) {
        sfx.kill();
        this.hud.toast(`ELIMINATED ${victim.name}`, 'kill');
      }
    }
    const wName = weaponId === 'zone' ? 'ZONE'
      : weaponId === 'fall' ? 'FALL'
        : weaponId === 'grenade' ? 'GRENADE'
          : WEAPONS[weaponId] ? WEAPONS[weaponId].name : '';
    this.pushFeed({
      killer: attacker ? attacker.name : null,
      victim: victim.name,
      weapon: wName,
      head: zone === 'head',
      playerInvolved: attacker === this.player || victim === this.player
    });
    for (let i = 0; i < 14; i++) {
      const a = this.rng() * TAU;
      this.particles.push({
        x: victim.pos.x, y: victim.pos.y + 0.8, z: victim.pos.z,
        vx: Math.cos(a) * 2.4, vy: 1 + this.rng() * 2.5, vz: Math.sin(a) * 2.4,
        life: 0.55, max: 0.55, size: 0.24, color: [0.75, 0.1, 0.1], drag: 2.6, kind: 'blood'
      });
    }
    if (victim === this.player) {
      sfx.death();
      this.state = GameState.DEAD;
      this.spectateTarget = attacker && attacker.alive ? attacker : null;
      this.resultTimer = 2.6;      // game-time, so pausing does not skip it
      this.hud.setState(this.state);
    } else if (this.aliveCount === 1 && this.player.alive) {
      this._finish(true);
    }
  }

  _finish(won) {
    if (this.state === GameState.RESULTS) return;
    this.state = GameState.RESULTS;
    const p = this.player;
    const rank = won ? 1 : (p.rank || this.aliveCount + 1);
    this.results = {
      won,
      rank,
      total: this.totalPlayers,
      kills: p.kills,
      damage: Math.round(p.damageDone),
      survived: Math.round(this.time),
      accuracy: this.stats.shots ? Math.round((this.stats.hits / this.stats.shots) * 100) : 0,
      headshots: this.stats.headshots,
      pickups: this.stats.pickups
    };
    if (won) sfx.victory();
    this.hud.showResults(this.results);
    this.hud.setState(this.state);
  }

  pushFeed(entry) {
    entry.time = this.time;
    this.killFeed.push(entry);
    if (this.killFeed.length > 24) this.killFeed.shift();
    this.hud.killFeed(entry);
  }

  addFloater(x, y, z, text, kind) {
    if (this.floaters.length > 40) this.floaters.shift();
    this.floaters.push({ x, y, z, text, kind, life: 1.0, max: 1.0 });
  }

  _blood(x, y, z, head) {
    const n = head ? 10 : 6;
    for (let i = 0; i < n; i++) {
      const a = this.rng() * TAU;
      this.particles.push({
        x, y, z,
        vx: Math.cos(a) * 2, vy: 0.6 + this.rng() * 2.2, vz: Math.sin(a) * 2,
        life: 0.32, max: 0.32, size: head ? 0.2 : 0.14,
        color: [0.8, 0.08, 0.08], drag: 3.2, kind: 'blood'
      });
    }
  }

  _impact(x, y, z, dir, mat, dist) {
    sfx.impact(mat, dist);
    const col = mat === MAT.METAL ? [1, 0.9, 0.55]
      : mat === MAT.WOOD ? [0.7, 0.5, 0.3]
        : mat === MAT.GLASS ? [0.7, 0.95, 1]
          : [0.72, 0.7, 0.66];
    for (let i = 0; i < 5; i++) {
      this.particles.push({
        x, y, z,
        vx: -dir.x * 2 + (this.rng() - 0.5) * 3,
        vy: 1.2 + this.rng() * 2.4,
        vz: -dir.z * 2 + (this.rng() - 0.5) * 3,
        life: 0.26, max: 0.26, size: 0.1, color: col, drag: 3.4, kind: 'spark'
      });
    }
    this.particles.push({
      x, y, z, vx: 0, vy: 0.6, vz: 0,
      life: 0.5, max: 0.5, size: 0.3, color: [0.6, 0.58, 0.55], drag: 2, kind: 'dust'
    });
  }

  _updateEffects(dt) {
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const t = this.tracers[i];
      t.life -= dt;
      if (t.life <= 0) this.tracers.splice(i, 1);
    }
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) { this.particles.splice(i, 1); continue; }
      p.vy -= 9 * dt;
      const drag = 1 - Math.min(0.9, p.drag * dt);
      p.vx *= drag; p.vz *= drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.y < 0.02) { p.y = 0.02; p.vy *= -0.2; p.vx *= 0.6; p.vz *= 0.6; }
    }
    for (let i = this.floaters.length - 1; i >= 0; i--) {
      const f = this.floaters[i];
      f.life -= dt;
      f.y += dt * 0.9;
      if (f.life <= 0) this.floaters.splice(i, 1);
    }
    for (let i = this.airdrops.length - 1; i >= 0; i--) {
      const a = this.airdrops[i];
      if (a.landed) continue;
      a.y -= 14 * dt;
      const gy = this.world.groundY(a.x, a.z);
      if (a.y <= gy) {
        a.y = gy;
        a.landed = true;
        this.loot.spawnAirdrop(a.x, a.z);
        sfx.impact(MAT.METAL, distXZ(a, this.player.pos));
      }
    }
    // dead bodies settle then fade
    for (const c of this.characters) {
      if (c.alive) continue;
      c.deathRoll = damp(c.deathRoll, 1.45, 4, dt);
    }
  }

  // --- rendering -----------------------------------------------------------

  render() {
    const r = this.renderer;
    const q = this.settings.quality;
    // uniforms are uploaded by beginFrame, so configure the frame first
    r.fog.near = q.viewDistance * 0.42;
    r.fog.far = q.viewDistance;
    this.camera.far = q.viewDistance + 260;
    r.beginFrame(this.camera, q.dpr);

    // static world
    for (const c of this.world.chunks) {
      if (!c.gpu) continue;
      if (!r.visible(c.x, c.y, c.z, c.r)) continue;
      r.drawMesh(c.gpu, IDENTITY, null);
    }

    // blob shadows (one alpha-blended batch)
    const camPos = r.camPos;
    for (const c of this.characters) {
      if (c.skydive) continue;
      const d = distXZ(c.pos, camPos);
      if (d > 90) continue;
      const gy = this._groundBelow(c.pos.x, c.pos.z, c.pos.y + 0.2);
      const lift = clamp(1 - (c.pos.y - gy) / 3, 0.15, 1);
      // 0.08 clears the painted roads and plaza (0.03 - 0.05) without floating
      r.addGroundQuad(c.pos.x, c.pos.z, 0.52 * lift, [0, 0, 0], 0.34 * lift * (c.alive ? 1 : 0.5), gy + 0.08);
    }
    r.flushShadows();

    // characters
    const drawSelf = !(this.state === GameState.PLAYING && this.player.aiming && this.player.weapon.scoped);
    for (const c of this.characters) {
      if (c === this.player && !drawSelf) continue;
      const fade = c.alive ? 1 : clamp(1 - (this.time - c.deathTime - 6) / 3, 0, 1);
      if (fade <= 0.01) continue;
      const d = distXZ(c.pos, camPos);
      if (d > this.settings.quality.viewDistance) continue;
      if (!r.visible(c.pos.x, c.pos.y + 0.9, c.pos.z, 1.6)) continue;
      c.draw(r, this.gfx, { alpha: fade });
      if (c.skydive === 'chute') {
        r.drawAt(this.chuteMesh, { x: c.pos.x, y: c.pos.y + 3.4, z: c.pos.z }, c.yaw, 1, null);
      }
    }

    // loot
    this.loot.draw(r, camPos, Math.min(110, this.settings.quality.viewDistance));

    // gloo walls
    for (const g of this.glooWalls) {
      const s = { x: g.sx, y: g.sy * g.grow, z: g.sz };
      const dmg = clamp(g.hp / g.maxHp, 0, 1);
      r.drawAt(this.glooMesh, { x: g.x, y: g.y + (g.sy * g.grow) / 2, z: g.z }, 0, s, {
        tint: [0.55 + dmg * 0.45, 0.85, 1], alpha: 0.82, blend: true, emissive: 0.12, cull: false
      });
    }

    // thrown objects
    for (const pr of this.projectiles) {
      const mesh = pr.kind === 'gloo' ? this.gfx.box : this.gfx.sphere;
      const size = pr.kind === 'gloo' ? 0.3 : 0.22;
      r.drawAt(mesh, pr.pos, pr.spin, size, { tint: pr.def.color, emissive: 0.2 });
      if (pr.kind === 'grenade' && pr.fuse < 1.2) {
        r.addSprite(pr.pos.x, pr.pos.y + 0.2, pr.pos.z, 0.3 + (1.2 - pr.fuse) * 0.2, [1, 0.4, 0.2],
          (Math.sin(this.time * 30) * 0.5 + 0.5) * 0.8);
      }
    }

    // falling airdrop crates
    for (const a of this.airdrops) {
      r.drawAt(this.crateMesh, { x: a.x, y: a.y, z: a.z }, this.time * 0.4, 1, null);
      if (!a.landed) {
        r.drawAt(this.chuteMesh, { x: a.x, y: a.y + 3.2, z: a.z }, this.time * 0.4, 1.3, null);
      }
      for (let i = 0; i < 6; i++) {
        r.addSprite(a.x, a.y + 0.4 + i * 1.6, a.z, 0.5 - i * 0.05, [1, 0.55, 0.2], 0.45 * (1 - i / 7));
      }
    }

    // the plane you jump from
    if (this.state === GameState.PLANE) {
      r.drawAt(this.planeMesh, { x: this.plane.x, y: this.plane.y, z: this.plane.z }, this.plane.yaw, 1, null);
    }

    // safe zone wall
    const z = this.zone;
    r.drawAt(this.zoneMesh, { x: z.cx, y: 0, z: z.cz }, 0,
      { x: z.radius, y: 70, z: z.radius },
      { tint: [1.0, 0.5, 0.16], alpha: 0.5, blend: true, additive: true, cull: false, unlit: true, fog: 0 });

    // smoke clouds
    for (const s of this.smokes) {
      const fade = clamp(s.life / 3, 0, 1) * clamp((THROWABLES.smoke.smokeTime - s.life) * 2, 0, 1);
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * TAU + this.time * 0.2;
        const rr = s.r * (0.35 + (i % 3) * 0.22);
        r.addSprite(s.x + Math.cos(a) * rr, s.y + 1 + (i % 4) * 0.8, s.z + Math.sin(a) * rr,
          2.4, [0.8, 0.82, 0.85], 0.16 * fade);
      }
    }

    // particles + tracers
    for (const p of this.particles) {
      const a = clamp(p.life / p.max, 0, 1);
      r.addSprite(p.x, p.y, p.z, p.size * (0.6 + a * 0.6), p.color, a * (p.kind === 'dust' ? 0.35 : 0.9));
    }
    for (const t of this.tracers) {
      const c = t.color;
      const col = [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
      r.addLine(t.ax, t.ay, t.az, t.bx, t.by, t.bz, col, clamp(t.life / 0.055, 0, 1) * 0.9);
    }
    this.loot.drawBeams(r, camPos, Math.min(120, this.settings.quality.viewDistance));

    r.endFrame();
  }
}

// --- small prop meshes used only by the game layer --------------------------

function glooGeometry() {
  const m = new MeshData();
  addBox(m, 0, 0, 0, 1, 1, 1, [0.72, 0.94, 1]);
  return m;
}

function planeGeometry() {
  const m = new MeshData();
  const body = rgb(0xd8d8d2), wing = rgb(0xb9c0c6), dark = rgb(0x33373c);
  addBox(m, 0, 0, 0, 3.2, 3.0, 16, body);
  addBox(m, 0, 0.4, -9.4, 2.2, 2.2, 3.4, body);
  addBox(m, 0, 0, 12, 14, 0.5, 3.2, wing);
  addBox(m, 0, 1.6, 7.6, 5.6, 0.4, 2.2, wing);
  addBox(m, 0, 2.4, 7.6, 0.4, 2.4, 2.0, wing);
  addBox(m, -4.4, -0.9, 12, 1.6, 1.6, 4.4, dark);
  addBox(m, 4.4, -0.9, 12, 1.6, 1.6, 4.4, dark);
  return m;
}

function chuteGeometry() {
  const m = new MeshData();
  const c = rgb(0xe8552f), c2 = rgb(0xf2ede4);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const x = Math.cos(a) * 1.5, z = Math.sin(a) * 1.5;
    addBox(m, x, 0, z, 1.5, 0.3, 1.5, i % 2 ? c : c2);
  }
  addBox(m, 0, 0.35, 0, 2.2, 0.4, 2.2, c);
  return m;
}

function airdropGeometry() {
  const m = new MeshData();
  addBox(m, 0, 0.7, 0, 1.9, 1.4, 1.9, rgb(0xb54a2f), 0, 0.2);
  addBox(m, 0, 1.45, 0, 2.1, 0.2, 2.1, rgb(0x2f3338));
  addBox(m, 0, 0.7, 0, 2.0, 0.3, 0.5, rgb(0xe8c34a));
  return m;
}

const LOOK = { yaw: 0, pitch: 0 };
const MOVE = { x: 0, y: 0, len: 0 };
