// ---------------------------------------------------------------------------
// Character: shared by the player and every bot. Movement, stances, collision,
// animation, inventory and damage all live here, which means bots obey exactly
// the same rules the player does.
// ---------------------------------------------------------------------------

import {
  v3, clamp, damp, angleDelta, moveAngle, dirFrom, rightFrom, mat4
} from './math.js';
import { WEAPONS, AMMO, ARMOR, damageAtRange, weaponMesh } from './weapons.js';

export const STANCE = { STAND: 0, CROUCH: 1, PRONE: 2 };

export const STANCE_INFO = [
  { height: 1.80, eye: 1.62, speed: 1.0, spread: 1.0, name: 'STAND' },
  { height: 1.25, eye: 1.08, speed: 0.55, spread: 0.65, name: 'CROUCH' },
  { height: 0.66, eye: 0.52, speed: 0.24, spread: 0.4, name: 'PRONE' }
];

export const MAX_HP = 200;
export const MAX_EP = 100;

const GRAVITY = 23;
const JUMP_V = 7.0;
const STEP_HEIGHT = 0.62;
const RADIUS = 0.36;

const SKINS = [
  { shirt: 0x2f6fb5, pants: 0x2b3138, skin: 0xd9a06b, hair: 0x2a1f1a },
  { shirt: 0xb5432f, pants: 0x3a3f45, skin: 0xf0c39a, hair: 0x40291c },
  { shirt: 0x3f8f5c, pants: 0x22262b, skin: 0x8d5a34, hair: 0x1b1512 },
  { shirt: 0xd0a02c, pants: 0x33383d, skin: 0xe8b483, hair: 0x5c3b23 },
  { shirt: 0x7b4fb5, pants: 0x2a2f36, skin: 0xa9713f, hair: 0x241a14 },
  { shirt: 0xd8d3c6, pants: 0x4a4f56, skin: 0xf2cfae, hair: 0x8a6a3c },
  { shirt: 0x1f2a35, pants: 0x1a1f25, skin: 0xc98d5e, hair: 0x14100d },
  { shirt: 0xe0663f, pants: 0x2f3a2c, skin: 0xdba474, hair: 0x33241a }
];

const c3 = (hex) => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];

export class Character {
  constructor(game, opts = {}) {
    this.game = game;
    this.world = game.world;
    this.id = opts.id || 0;
    this.name = opts.name || 'PLAYER';
    this.isPlayer = !!opts.isPlayer;
    this.isBot = !this.isPlayer;

    this.pos = v3(opts.x || 0, opts.y || 0, opts.z || 0);
    this.vel = v3();
    this.yaw = opts.yaw || 0;         // aim yaw
    this.pitch = 0;
    this.bodyYaw = this.yaw;          // legs follow the aim with a lag
    this.stance = STANCE.STAND;
    this.grounded = false;
    this.inWater = 0;

    this.hp = MAX_HP;
    this.ep = 0;
    this.armor = 0;
    this.helmet = 0;
    this.alive = true;
    this.deathTime = 0;
    this.rank = 0;

    const skinIdx = opts.skin === undefined
      ? Math.floor(game.rng() * SKINS.length) : opts.skin % SKINS.length;
    this.skin = SKINS[skinIdx];
    this.colors = {
      shirt: c3(this.skin.shirt), pants: c3(this.skin.pants),
      skin: c3(this.skin.skin), hair: c3(this.skin.hair),
      vest: c3(0x3d5c78), helmet: c3(0x4a6f8f), boot: c3(0x1f2226)
    };

    // inventory: two gun slots + melee
    this.slots = [null, null, { id: 'machete', mag: 0 }];
    this.slot = 2;
    this.ammo = { light: 0, heavy: 0, sniper: 0, shell: 0 };
    this.items = { medkit: 0, bandage: 0, mushroom: 0, grenade: 0, gloo: 0, smoke: 0 };

    // weapon state
    this.fireCooldown = 0;
    this.reloadTime = 0;
    this.switchTime = 0;
    this.healTime = 0;
    this.healKind = null;
    this.throwTime = 0;
    this.pendingThrow = null;
    this.bloom = 0;
    this.aiming = false;
    this.wantFire = false;
    this.recoilKick = 0;
    this.shotFlash = 0;

    // animation
    this.animPhase = 0;
    this.animSpeed = 0;
    this.leanRoll = 0;
    this.recoilAnim = 0;
    this.deathRoll = 0;
    this.stepTimer = 0;
    this.muzzle = v3();

    // stats
    this.kills = 0;
    this.damageDone = 0;
    this.lastHitBy = null;
    this.lastHitTime = -99;
    this.lastFireTime = -99;
    this.lastSeenTime = -99;
    this.hitFlash = 0;

    this._mtx = mat4();
    this._scratch = [];
    this._scratch2 = [];
    this._hitboxes = [
      { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, zone: 'head' },
      { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, zone: 'body' },
      { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, zone: 'legs' }
    ];
  }

  // --- accessors -----------------------------------------------------------

  get info() { return STANCE_INFO[this.stance]; }
  get height() { return this.info.height; }
  get eyeY() { return this.pos.y + this.info.eye; }
  get weapon() {
    const s = this.slots[this.slot];
    return s ? WEAPONS[s.id] : WEAPONS.fist;
  }
  get slotData() { return this.slots[this.slot]; }
  get busy() { return this.reloadTime > 0 || this.switchTime > 0 || this.healTime > 0; }
  get hasGun() { return !!(this.slots[0] || this.slots[1]); }

  aabb(out, x = this.pos.x, y = this.pos.y, z = this.pos.z, h = this.height) {
    out.minX = x - RADIUS; out.maxX = x + RADIUS;
    out.minY = y; out.maxY = y + h;
    out.minZ = z - RADIUS; out.maxZ = z + RADIUS;
    return out;
  }

  /** Hit boxes in world space, ordered head -> body -> legs. */
  hitboxes() {
    const h = this.height;
    const b = this._hitboxes;
    const x = this.pos.x, y = this.pos.y, z = this.pos.z;
    const prone = this.stance === STANCE.PRONE;
    const w = prone ? 0.5 : 0.34;
    // head
    const hy = y + h - (prone ? 0.16 : 0.24);
    b[0].minX = x - 0.22; b[0].maxX = x + 0.22;
    b[0].minY = hy - 0.2; b[0].maxY = hy + 0.24;
    b[0].minZ = z - 0.22; b[0].maxZ = z + 0.22;
    // body (prone bodies lie along the facing direction, so widen the box to
    // cover what is actually drawn instead of a narrow standing column)
    const bw = prone ? 0.78 : RADIUS + 0.04;
    b[1].minX = x - bw; b[1].maxX = x + bw;
    b[1].minY = y + h * (prone ? 0.02 : 0.46); b[1].maxY = hy - (prone ? 0.06 : 0.18);
    b[1].minZ = z - bw; b[1].maxZ = z + bw;
    // legs
    b[2].minX = x - w; b[2].maxX = x + w;
    b[2].minY = y; b[2].maxY = y + h * (prone ? 0.1 : 0.46);
    b[2].minZ = z - w; b[2].maxZ = z + w;
    return b;
  }

  zoneMultiplier(zone) {
    const w = this.weapon;
    if (zone === 'head') return w.headMul;
    if (zone === 'legs') return w.limbMul;
    return 1;
  }

  // --- inventory -----------------------------------------------------------

  giveWeapon(id, fill = true) {
    const w = WEAPONS[id];
    if (!w) return false;
    const entry = { id, mag: fill ? w.mag : 0 };
    if (!this.slots[0]) { this.slots[0] = entry; this.equip(0); return true; }
    if (!this.slots[1]) { this.slots[1] = entry; this.equip(1); return true; }
    // both full: swap whatever is held (melee slot never gets a gun)
    const target = this.slot === 1 ? 1 : 0;
    const dropped = this.slots[target];
    this.slots[target] = entry;
    this.equip(target);
    return dropped;
  }

  addAmmo(type, count) {
    const cap = AMMO[type].max;
    const before = this.ammo[type];
    this.ammo[type] = Math.min(cap, before + count);
    return this.ammo[type] - before;
  }

  equip(i) {
    if (i === this.slot) return;
    if (i < 2 && !this.slots[i]) return;
    this.slot = i;
    this.reloadTime = 0;
    this.switchTime = this.weapon.switchTime;
    this.bloom = 0;
    this.aiming = false;
  }

  cycleWeapon(dir = 1) {
    const order = [0, 1, 2].filter((i) => i === 2 || this.slots[i]);
    if (!order.length) return;
    const cur = order.indexOf(this.slot);
    const next = order[(cur + dir + order.length) % order.length];
    this.equip(next);
  }

  bestSlot() {
    // Bots use this to pick the highest-DPS loaded gun they own.
    let best = -1, bestScore = -1;
    for (let i = 0; i < 2; i++) {
      const s = this.slots[i];
      if (!s) continue;
      const w = WEAPONS[s.id];
      const score = w.dps * (s.mag > 0 ? 1 : 0.35);
      if (score > bestScore) { bestScore = score; best = i; }
    }
    return best < 0 ? 2 : best;
  }

  canReload() {
    const s = this.slotData;
    if (!s || this.slot === 2) return false;
    const w = WEAPONS[s.id];
    return s.mag < w.mag && this.ammo[w.ammo] > 0;
  }

  startReload() {
    if (!this.canReload() || this.busy) return false;
    this.reloadTime = this.weapon.reload;
    this.aiming = false;
    return true;
  }

  finishReload() {
    const s = this.slotData;
    if (!s) return;
    const w = WEAPONS[s.id];
    const need = w.mag - s.mag;
    const take = Math.min(need, this.ammo[w.ammo]);
    s.mag += take;
    this.ammo[w.ammo] -= take;
  }

  startHeal(kind) {
    if (this.busy || !this.items[kind]) return false;
    if (kind === 'mushroom') {
      if (this.ep >= MAX_EP) return false;
    } else if (this.hp >= MAX_HP) return false;
    this.healKind = kind;
    this.healTime = kind === 'medkit' ? 3.0 : kind === 'bandage' ? 1.4 : 1.0;
    this.aiming = false;
    return true;
  }

  finishHeal() {
    const kind = this.healKind;
    if (!kind || !this.items[kind]) { this.healKind = null; return; }
    this.items[kind]--;
    if (kind === 'medkit') this.hp = Math.min(MAX_HP, this.hp + 75);
    else if (kind === 'bandage') this.hp = Math.min(MAX_HP, this.hp + 25);
    else this.ep = Math.min(MAX_EP, this.ep + 50);
    this.healKind = null;
  }

  // --- damage --------------------------------------------------------------

  /** Returns the damage actually applied. */
  takeDamage(amount, zone, attacker, weaponId) {
    if (!this.alive) return 0;
    let dmg = amount;
    // armour does not help against the zone burn or a bad landing
    const ignoresArmor = weaponId === 'zone' || weaponId === 'fall';
    if (ignoresArmor) { /* full damage */ }
    else if (zone === 'head' && this.helmet) dmg *= 1 - ARMOR[this.helmet].dr;
    else if (zone !== 'head' && this.armor) dmg *= 1 - ARMOR[this.armor].dr;
    dmg = Math.max(1, Math.round(dmg));
    this.hp -= dmg;
    this.hitFlash = 1;
    this.lastHitBy = attacker || null;
    this.lastHitTime = this.game.time;
    if (attacker && attacker !== this) {
      attacker.damageDone += Math.min(dmg, this.hp + dmg);
    }
    if (this.hp <= 0) {
      this.hp = 0;
      this.game.killCharacter(this, attacker, weaponId, zone);
    }
    return dmg;
  }

  // --- movement ------------------------------------------------------------

  setStance(s) {
    if (s === this.stance) return;
    if (s < this.stance) {
      // standing up needs head room
      const info = STANCE_INFO[s];
      if (!this._clearAt(this.pos.x, this.pos.y, this.pos.z, info.height)) return;
    }
    this.stance = s;
  }

  toggleStance(s) {
    this.setStance(this.stance === s ? STANCE.STAND : s);
  }

  jump() {
    if (!this.grounded || this.stance !== STANCE.STAND) {
      if (this.grounded) this.setStance(STANCE.STAND);
      return false;
    }
    this.vel.y = JUMP_V;
    this.grounded = false;
    return true;
  }

  _clearAt(x, y, z, h) {
    const list = this.world.queryRegion(x - RADIUS - 0.1, z - RADIUS - 0.1, x + RADIUS + 0.1, z + RADIUS + 0.1, this._scratch2);
    const minX = x - RADIUS, maxX = x + RADIUS, minZ = z - RADIUS, maxZ = z + RADIUS;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (maxX > c.minX && minX < c.maxX && maxZ > c.minZ && minZ < c.maxZ &&
          y + h > c.minY + 0.02 && y < c.maxY - 0.02) return false;
    }
    for (const g of this.game.glooWalls) {
      if (!g.alive) continue;
      if (maxX > g.box.minX && minX < g.box.maxX && maxZ > g.box.minZ && minZ < g.box.maxZ &&
          y + h > g.box.minY + 0.02 && y < g.box.maxY - 0.02) return false;
    }
    return true;
  }

  /** Solid boxes near the character: world colliders + live gloo walls. */
  _solidsNear(pad, into = this._scratch) {
    const list = this.world.queryRegion(
      this.pos.x - RADIUS - pad, this.pos.z - RADIUS - pad,
      this.pos.x + RADIUS + pad, this.pos.z + RADIUS + pad, into);
    for (const g of this.game.glooWalls) {
      if (!g.alive) continue;
      if (Math.abs(g.box.minX - this.pos.x) < 12 && Math.abs(g.box.minZ - this.pos.z) < 12) list.push(g.box);
    }
    return list;
  }

  _moveAxis(axis, delta) {
    if (delta === 0) return;
    if (axis === 'x') this.pos.x += delta; else this.pos.z += delta;
    const h = this.height;
    const list = this._solidsNear(1.2);
    const minY = this.pos.y, maxY = this.pos.y + h;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (maxY <= c.minY + 0.02 || minY >= c.maxY - 0.02) continue;
      const minX = this.pos.x - RADIUS, maxX = this.pos.x + RADIUS;
      const minZ = this.pos.z - RADIUS, maxZ = this.pos.z + RADIUS;
      if (maxX <= c.minX || minX >= c.maxX || maxZ <= c.minZ || minZ >= c.maxZ) continue;
      // low obstacle we can walk up (kerbs, stairs, crates)
      const step = c.maxY - this.pos.y;
      if (step > 0 && step <= STEP_HEIGHT && this.vel.y <= 0.2 &&
          this._clearAtIgnoring(this.pos.x, c.maxY + 0.02, this.pos.z, h, c)) {
        this.pos.y = c.maxY + 0.02;
        this.grounded = true;
        this.vel.y = 0;
        continue;
      }
      if (axis === 'x') {
        this.pos.x = delta > 0 ? c.minX - RADIUS - 0.001 : c.maxX + RADIUS + 0.001;
        this.vel.x = 0;
      } else {
        this.pos.z = delta > 0 ? c.minZ - RADIUS - 0.001 : c.maxZ + RADIUS + 0.001;
        this.vel.z = 0;
      }
    }
  }

  _clearAtIgnoring(x, y, z, h, ignore) {
    const list = this._solidsNear(1.2, this._scratch2);
    const minX = x - RADIUS, maxX = x + RADIUS, minZ = z - RADIUS, maxZ = z + RADIUS;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (c === ignore) continue;
      if (maxX > c.minX && minX < c.maxX && maxZ > c.minZ && minZ < c.maxZ &&
          y + h > c.minY + 0.02 && y < c.maxY - 0.02) return false;
    }
    return true;
  }

  _moveVertical(dt) {
    const h = this.height;
    const prevFeet = this.pos.y;
    this.vel.y -= GRAVITY * dt;
    if (this.vel.y < -55) this.vel.y = -55;
    this.pos.y += this.vel.y * dt;
    const list = this._solidsNear(0.6);
    let landY = this.world.groundY(this.pos.x, this.pos.z);
    const minX = this.pos.x - RADIUS, maxX = this.pos.x + RADIUS;
    const minZ = this.pos.z - RADIUS, maxZ = this.pos.z + RADIUS;
    if (this.vel.y <= 0) {
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (maxX <= c.minX || minX >= c.maxX || maxZ <= c.minZ || minZ >= c.maxZ) continue;
        if (c.maxY <= prevFeet + 0.35 && c.maxY > landY) landY = c.maxY;
      }
      if (this.pos.y <= landY) {
        const fell = -this.vel.y;
        this.pos.y = landY;
        this.vel.y = 0;
        if (!this.grounded && fell > 16) {
          // fall damage, same curve as the shrinking-zone burn
          this.takeDamage(Math.round((fell - 16) * 5.5), 'legs', null, 'fall');
        }
        this.grounded = true;
      } else {
        this.grounded = false;
      }
    } else {
      const head = this.pos.y + h;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (maxX <= c.minX || minX >= c.maxX || maxZ <= c.minZ || minZ >= c.maxZ) continue;
        if (c.minY >= prevFeet + h - 0.1 && head > c.minY) {
          this.pos.y = c.minY - h - 0.001;
          this.vel.y = 0;
        }
      }
      this.grounded = false;
    }
  }

  /**
   * moveInput: {x, y} in local space (x = strafe, y = forward), magnitude <=1.
   * Returns the horizontal speed actually used.
   */
  move(dt, moveInput, sprinting) {
    const info = this.info;
    const w = this.weapon;
    let base = 6.6;
    let mul = info.speed * w.moveMul;
    if (this.aiming) mul *= w.adsMoveMul;
    if (this.reloadTime > 0) mul *= 0.86;
    if (this.healTime > 0) mul *= 0.5;
    const canSprint = sprinting && this.stance === STANCE.STAND && !this.aiming &&
      moveInput.y > 0.35 && this.healTime <= 0;
    if (!canSprint) base = 4.3;
    this.inWater = this.world.waterDepth(this.pos.x, this.pos.z);
    if (this.inWater > 0) mul *= 0.62;
    const speed = base * mul;

    const fwd = dirFrom(this.yaw, 0, TMP_A);
    const right = rightFrom(this.yaw, TMP_B);
    const vx = (fwd.x * moveInput.y + right.x * moveInput.x) * speed;
    const vz = (fwd.z * moveInput.y + right.z * moveInput.x) * speed;
    // ground friction vs air control
    const rate = this.grounded ? 18 : 3.2;   // little air control, like the original
    this.vel.x = damp(this.vel.x, vx, rate, dt);
    this.vel.z = damp(this.vel.z, vz, rate, dt);

    this._moveAxis('x', this.vel.x * dt);
    this._moveAxis('z', this.vel.z * dt);
    this._moveVertical(dt);

    // island bounds safety net
    const lim = this.world.half - 1.2;
    this.pos.x = clamp(this.pos.x, -lim, lim);
    this.pos.z = clamp(this.pos.z, -lim, lim);

    const horiz = Math.hypot(this.vel.x, this.vel.z);
    this.animSpeed = horiz;
    if (this.grounded && horiz > 0.6) {
      this.animPhase += dt * (horiz * (this.stance === STANCE.PRONE ? 1.6 : 2.4));
      this.stepTimer -= dt;
      if (this.stepTimer <= 0) {
        this.stepTimer = clamp(2.6 / Math.max(horiz, 0.5), 0.26, 0.72);
        this.game.onFootstep(this);
      }
    } else if (!this.grounded) {
      this.animPhase += dt * 3;
    }
    // legs turn toward the aim direction, with a little lag
    const maxTurn = (horiz > 0.5 ? 9 : 4.5) * dt;
    this.bodyYaw = moveAngle(this.bodyYaw, this.yaw, maxTurn);
    if (Math.abs(angleDelta(this.bodyYaw, this.yaw)) > 1.25) {
      this.bodyYaw = this.yaw - Math.sign(angleDelta(this.bodyYaw, this.yaw)) * 1.25;
    }
    return horiz;
  }

  // --- combat --------------------------------------------------------------

  /** Current cone half-angle in radians, including bloom and stance. */
  spread() {
    const w = this.weapon;
    const basis = this.aiming ? w.adsSpread : w.spread;
    const moveFactor = 1 + clamp(this.animSpeed / 7, 0, 1) * (this.aiming ? 0.7 : 1.1);
    const air = this.grounded ? 1 : 1.9;
    return (basis * this.info.spread * moveFactor * air + this.bloom) * Math.PI / 180;
  }

  /** Muzzle position, used for tracers and the flash sprite. */
  muzzlePoint(out) {
    const w = this.weapon;
    const fwd = dirFrom(this.yaw, this.pitch, TMP_A);
    const right = rightFrom(this.yaw, TMP_B);
    const len = w.size.len * 0.9 + 0.25;
    out.x = this.pos.x + right.x * 0.22 + fwd.x * len;
    out.y = this.eyeY - 0.12 + fwd.y * len;
    out.z = this.pos.z + right.z * 0.22 + fwd.z * len;
    return out;
  }

  canFire() {
    if (!this.alive || this.busy || this.fireCooldown > 0) return false;
    const s = this.slotData;
    if (this.slot === 2) return true;              // melee
    return !!s && s.mag > 0;
  }

  /** Consumes a round and returns the weapon that fired, or null. */
  consumeShot() {
    const w = this.weapon;
    this.fireCooldown = w.interval;
    this.lastFireTime = this.game.time;
    this.shotFlash = 0.055;
    this.recoilAnim = 1;
    if (this.slot !== 2) {
      const s = this.slotData;
      s.mag--;
      this.bloom = Math.min(w.bloomMax, this.bloom + w.bloom);
      this.recoilKick += w.recoil * (this.aiming ? 0.7 : 1);
    }
    return w;
  }

  update(dt) {
    if (this.fireCooldown > 0) this.fireCooldown -= dt;
    if (this.switchTime > 0) this.switchTime -= dt;
    if (this.reloadTime > 0) {
      this.reloadTime -= dt;
      if (this.reloadTime <= 0) this.finishReload();
    }
    if (this.healTime > 0) {
      this.healTime -= dt;
      if (this.healTime <= 0) this.finishHeal();
    }
    if (this.throwTime > 0) {
      this.throwTime -= dt;
      if (this.throwTime <= 0 && this.pendingThrow) {
        this.game.releaseThrow(this, this.pendingThrow);
        this.pendingThrow = null;
      }
    }
    // bloom + recoil recovery
    const decay = this.fireCooldown > 0 ? 0 : 1;
    this.bloom = Math.max(0, this.bloom - dt * (this.aiming ? 4.5 : 3.4) * decay);
    this.recoilKick = damp(this.recoilKick, 0, 9, dt);
    this.recoilAnim = damp(this.recoilAnim, 0, 13, dt);
    if (this.shotFlash > 0) this.shotFlash -= dt;
    if (this.hitFlash > 0) this.hitFlash = Math.max(0, this.hitFlash - dt * 3.2);

    // EP slowly converts into HP, like the energy bar in the original
    if (this.ep > 0 && this.hp < MAX_HP) {
      const conv = Math.min(this.ep, dt * 6);
      this.ep -= conv;
      this.hp = Math.min(MAX_HP, this.hp + conv);
    }
    if (this.aiming && (this.busy || this.slot === 2)) this.aiming = false;
  }

  // --- rendering -----------------------------------------------------------

  /**
   * Draws the character. gfx = {box, cyl, sphere} unit meshes.
   * `hideBody` skips everything but the weapon (used for the scoped camera).
   */
  draw(r, gfx, opts = {}) {
    const dead = !this.alive;
    const t = this.animPhase;
    const stance = this.stance;
    const info = this.info;
    const h = info.height;
    const swing = Math.sin(t) * clamp(this.animSpeed / 5, 0, 1);
    const swing2 = Math.cos(t) * clamp(this.animSpeed / 5, 0, 1);
    const bob = this.grounded ? Math.abs(Math.sin(t)) * 0.035 * clamp(this.animSpeed / 5, 0, 1) : 0;
    const proneLay = stance === STANCE.PRONE;
    const tint = opts.tint;
    const alpha = opts.alpha === undefined ? 1 : opts.alpha;
    const hitTint = this.hitFlash > 0.01
      ? [1 + this.hitFlash * 1.4, 1 - this.hitFlash * 0.5, 1 - this.hitFlash * 0.5] : null;
    const mul = (c) => {
      const base = tint || hitTint;
      if (!base) return c;
      return [c[0] * base[0], c[1] * base[1], c[2] * base[2]];
    };
    const mo = { alpha, blend: alpha < 1 };

    const px = this.pos.x, pz = this.pos.z;
    const py = this.pos.y + bob;
    const roll = dead ? this.deathRoll : 0;
    const bodyYaw = this.bodyYaw;
    const aimYaw = this.yaw;

    // proportions
    const legH = h * (proneLay ? 0.2 : 0.44);
    const torsoH = h * (proneLay ? 0.3 : 0.34);
    const headR = 0.22;
    const legY = py + legH / 2;
    const torsoY = py + legH + torsoH / 2;
    const headY = py + legH + torsoH + headR * (proneLay ? 0.4 : 0.9);

    if (proneLay) {
      // lying flat: draw the body stretched along the facing direction
      const f = dirFrom(bodyYaw, 0, TMP_A);
      const cx = px + f.x * 0.1, cz = pz + f.z * 0.1;
      r.drawAtFull(gfx.box, { x: cx, y: py + 0.18, z: cz }, bodyYaw, 0, 0,
        { x: 0.62, y: 0.34, z: 1.35 }, Object.assign({ tint: mul(this.colors.shirt) }, mo));
      r.drawAtFull(gfx.box, { x: cx - f.x * 0.85, y: py + 0.16, z: cz - f.z * 0.85 }, bodyYaw, 0, 0,
        { x: 0.5, y: 0.3, z: 0.9 }, Object.assign({ tint: mul(this.colors.pants) }, mo));
      r.drawAt(gfx.sphere, { x: cx + f.x * 0.85, y: py + 0.3, z: cz + f.z * 0.85 }, bodyYaw,
        headR * 2, Object.assign({ tint: mul(this.colors.skin) }, mo));
      if (this.helmet) {
        r.drawAt(gfx.sphere, { x: cx + f.x * 0.85, y: py + 0.36, z: cz + f.z * 0.85 }, bodyYaw,
          { x: 0.5, y: 0.34, z: 0.5 }, Object.assign({ tint: mul(this.colors.helmet) }, mo));
      }
    } else {
      // legs
      const legSwing = dead ? 0 : swing * 0.6;
      for (const side of [-1, 1]) {
        const sw = side > 0 ? legSwing : -legSwing;
        const lx = Math.cos(bodyYaw) * 0.14 * side;
        const lz = -Math.sin(bodyYaw) * 0.14 * side;
        r.drawAtFull(gfx.cyl, { x: px + lx, y: legY, z: pz + lz }, bodyYaw, sw, roll * 0.4,
          { x: 0.24, y: legH, z: 0.24 }, Object.assign({ tint: mul(this.colors.pants) }, mo));
        r.drawAtFull(gfx.box, { x: px + lx, y: py + 0.06, z: pz + lz }, bodyYaw, 0, 0,
          { x: 0.24, y: 0.12, z: 0.34 }, Object.assign({ tint: mul(this.colors.boot) }, mo));
      }
      // torso (leans with the aim)
      r.drawAtFull(gfx.box, { x: px, y: torsoY, z: pz }, aimYaw, dead ? 0.2 : this.pitch * 0.18, roll,
        { x: 0.6, y: torsoH, z: 0.34 }, Object.assign({ tint: mul(this.colors.shirt) }, mo));
      if (this.armor) {
        r.drawAtFull(gfx.box, { x: px, y: torsoY + 0.04, z: pz }, aimYaw, dead ? 0.2 : this.pitch * 0.18, roll,
          { x: 0.66, y: torsoH * 0.7, z: 0.4 }, Object.assign({ tint: mul(this.colors.vest) }, mo));
      }
      // arms: front arm holds the gun, back arm swings
      const fwd = dirFrom(aimYaw, 0, TMP_A);
      const right = rightFrom(aimYaw, TMP_B);
      const gripY = torsoY + torsoH * 0.22 - this.recoilAnim * 0.03;
      const armPitch = clamp(this.pitch, -1.2, 1.2);
      for (const side of [-1, 1]) {
        const ax = px + right.x * 0.34 * side;
        const az = pz + right.z * 0.34 * side;
        if (side > 0) {
          // right arm points along the weapon
          r.drawAtFull(gfx.cyl, {
            x: ax + fwd.x * 0.22, y: gripY - 0.02 + armPitch * 0.12, z: az + fwd.z * 0.22
          }, aimYaw, Math.PI / 2 + armPitch, 0, { x: 0.2, y: 0.52, z: 0.2 },
            Object.assign({ tint: mul(this.colors.skin) }, mo));
        } else {
          const sw = -swing2 * 0.7;
          r.drawAtFull(gfx.cyl, { x: ax, y: gripY - 0.06, z: az }, aimYaw,
            0.9 + sw, 0, { x: 0.2, y: 0.5, z: 0.2 },
            Object.assign({ tint: mul(this.colors.skin) }, mo));
        }
      }
      // head + hair + helmet
      r.drawAt(gfx.sphere, { x: px, y: headY, z: pz }, aimYaw, headR * 2,
        Object.assign({ tint: mul(this.colors.skin) }, mo));
      r.drawAtFull(gfx.sphere, { x: px, y: headY + 0.06, z: pz }, aimYaw, 0, 0,
        { x: headR * 2.05, y: headR * 1.3, z: headR * 2.05 },
        Object.assign({ tint: mul(this.colors.hair) }, mo));
      if (this.helmet) {
        r.drawAtFull(gfx.sphere, { x: px, y: headY + 0.08, z: pz }, aimYaw, 0, 0,
          { x: 0.52, y: 0.4, z: 0.52 }, Object.assign({ tint: mul(this.colors.helmet) }, mo));
        r.drawAtFull(gfx.box, { x: px, y: headY + 0.02, z: pz }, aimYaw, 0, 0,
          { x: 0.54, y: 0.07, z: 0.62 }, Object.assign({ tint: mul(this.colors.helmet) }, mo));
      }
    }

    // weapon in hand
    if (!dead && !opts.hideWeapon) {
      const wDef = this.weapon;
      const fwd = dirFrom(this.yaw, 0, TMP_A);
      const right = rightFrom(this.yaw, TMP_B);
      const gy = proneLay ? py + 0.3 : py + legH + torsoH * 0.75;
      const gx = px + right.x * 0.26 + fwd.x * 0.2;
      const gz = pz + right.z * 0.26 + fwd.z * 0.2;
      const kick = this.recoilAnim * 0.09;
      r.drawAtFull(weaponGpu(r, wDef.id), { x: gx - fwd.x * kick, y: gy, z: gz - fwd.z * kick },
        this.yaw, clamp(this.pitch, -1.2, 1.2), 0, 1, mo);
    }

    // muzzle flash
    if (this.shotFlash > 0) {
      this.muzzlePoint(this.muzzle);
      const s = 0.22 + this.shotFlash * 4;
      r.addSprite(this.muzzle.x, this.muzzle.y, this.muzzle.z, s, [1, 0.86, 0.45], 0.9);
      r.addSprite(this.muzzle.x, this.muzzle.y, this.muzzle.z, s * 0.5, [1, 1, 0.9], 1);
    }
  }
}

// Weapon meshes are uploaded lazily and cached on the renderer instance.
function weaponGpu(r, id) {
  if (!r._weaponMeshes) r._weaponMeshes = new Map();
  let m = r._weaponMeshes.get(id);
  if (!m) {
    m = r.createMesh(weaponMesh(id));
    r._weaponMeshes.set(id, m);
  }
  return m;
}

export { weaponGpu, RADIUS, damageAtRange };

const TMP_A = v3();
const TMP_B = v3();
