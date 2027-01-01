// ---------------------------------------------------------------------------
// Bot AI. Bots drive the exact same Character API the player does: they can
// only move, aim, shoot, reload, heal, throw and loot - no special powers.
//
// Steering instead of path finding: a goal direction plus three short probe
// rays for obstacle avoidance. Cheap enough for 50 bots, and on a mostly open
// island it reads as deliberate movement.
// ---------------------------------------------------------------------------

import { v3, clamp, dirFrom, rightFrom, yawTo, angleDelta, moveAngle, distXZ } from './math.js';
import { Character, STANCE } from './entity.js';
import { WEAPONS, damageAtRange } from './weapons.js';

const STATE = { LOOT: 0, ROTATE: 1, ENGAGE: 2, RECOVER: 3 };
const PICKUP_RANGE = 2.4;

const NAMES = [
  'RAVEN', 'BLAZE', 'KAIRO', 'NOVA', 'HAWK', 'ZEPH', 'ONYX', 'VIPER', 'ECHO',
  'TITAN', 'RUSH', 'GHOST', 'FALCO', 'DRAKO', 'SABER', 'JOLT', 'KILO', 'MIRA',
  'ORBIT', 'PIXEL', 'QUARTZ', 'ROGUE', 'STORM', 'TEMPO', 'UMBRA', 'VOLT',
  'WRAITH', 'XENO', 'YETI', 'ZENITH', 'ARC', 'BOLT', 'CINDER', 'DUSK', 'EMBER',
  'FROST', 'GRIT', 'HALO', 'IRON', 'JADE', 'KNOX', 'LYNX', 'MAKO', 'NYX',
  'OMEN', 'PYRE', 'QUILL', 'RIFT', 'SLATE', 'TALON'
];

export function botName(i, rng) {
  const base = NAMES[i % NAMES.length];
  const suffix = i >= NAMES.length ? String(1 + Math.floor(i / NAMES.length)) : '';
  return rng() < 0.35 ? base + suffix + (rng() < 0.5 ? '_X' : '77') : base + suffix;
}

export class Bot extends Character {
  constructor(game, opts) {
    super(game, opts);
    const rng = game.rng;
    this.skill = clamp(opts.skill === undefined ? rng() : opts.skill, 0.05, 1);
    this.state = STATE.LOOT;
    this.target = null;
    this.goal = v3(this.pos.x, 0, this.pos.z);
    this.goalKind = 'idle';
    this.lootTarget = null;
    this.thinkTimer = rng() * 0.4;
    this.losTimer = rng() * 0.3;
    this.hasLos = false;
    this.lastLosTime = -99;
    this.reactTimer = 0;
    this.burst = 0;
    this.burstRest = 0;
    this.strafeDir = rng() < 0.5 ? -1 : 1;
    this.strafeTimer = 0;
    this.probeTimer = 0;
    this.avoid = 0;              // -1 left, +1 right, 0 clear
    this.stuckTimer = 0;
    this.lastPos = v3(this.pos.x, this.pos.y, this.pos.z);
    this.jumpCooldown = 0;
    this.glooCooldown = 4;
    this.grenadeCooldown = 6 + rng() * 8;
    this.wantStance = STANCE.STAND;
    this.moveIn = { x: 0, y: 0, len: 0 };
    this.aimError = v3();
    this.aimErrorTimer = 0;
    this.heardAt = null;
    this.heardTime = -99;
    this.lootTimer = 0;
    this.ignoreLoot = null;

    // Skill-derived combat parameters.
    this.viewRange = 42 + this.skill * 58;
    this.reaction = 0.62 - this.skill * 0.36;     // seconds before opening fire
    this.aimSpeed = 2.6 + this.skill * 5.4;       // radians/second turn rate
    this.accuracy = 0.26 + this.skill * 0.56;     // 0..1, scales aim error
    this.burstLen = 3 + Math.floor(this.skill * 6);
    this.preferRange = 18 + this.skill * 34;
  }

  /** Called by the game when a shot is fired nearby, so bots can react. */
  hearShot(pos, loudness) {
    if (!this.alive) return;
    const d = distXZ(this.pos, pos);
    if (d > loudness) return;
    if (this.game.time - this.heardTime < 1.2) return;
    this.heardAt = { x: pos.x, y: pos.y, z: pos.z };
    this.heardTime = this.game.time;
  }

  update(dt) {
    super.update(dt);
    if (!this.alive) return;

    this.thinkTimer -= dt;
    this.losTimer -= dt;
    this.probeTimer -= dt;
    this.jumpCooldown -= dt;
    this.glooCooldown -= dt;
    this.grenadeCooldown -= dt;
    this.strafeTimer -= dt;
    this.aimErrorTimer -= dt;

    if (this.losTimer <= 0) {
      this.losTimer = 0.16 + this.game.rng() * 0.16;
      this._acquire();
    }
    if (this.thinkTimer <= 0) {
      this.thinkTimer = 0.28 + this.game.rng() * 0.35;
      this._plan();
    }

    this._act(dt);
    this._steer(dt);
    this._stuckCheck(dt);
  }

  // --- perception ----------------------------------------------------------

  _acquire() {
    const game = this.game;
    // brief grace period at match start: everyone is still landing
    if (game.time < game.combatStart) {
      this.hasLos = false;
      this.target = null;
      return;
    }
    let best = null, bestScore = -Infinity;
    const fwd = dirFrom(this.yaw, 0, TMP_A);
    for (const other of game.characters) {
      if (other === this || !other.alive) continue;
      const d = distXZ(this.pos, other.pos);
      if (d > this.viewRange) continue;
      // vision cone (wider when close, so bots are not blind at point blank)
      const dx = other.pos.x - this.pos.x, dz = other.pos.z - this.pos.z;
      const dot = (dx * fwd.x + dz * fwd.z) / (d || 1);
      const coneCos = d < 12 ? -0.5 : d < 30 ? 0.1 : 0.35;
      const recentlyHurtBy = this.lastHitBy === other && game.time - this.lastHitTime < 4;
      if (dot < coneCos && !recentlyHurtBy) continue;
      if (!game.world.hasLineOfSight(this.pos.x, this.eyeY, this.pos.z,
        other.pos.x, other.eyeY - 0.15, other.pos.z)) continue;
      if (game.glooBlocks(this.pos.x, this.eyeY, this.pos.z, other.pos.x, other.eyeY - 0.15, other.pos.z)) continue;
      const score = 400 - d + (other.isPlayer ? 30 : 0) + (recentlyHurtBy ? 120 : 0) +
        (other === this.target ? 60 : 0);
      if (score > bestScore) { bestScore = score; best = other; }
    }
    if (best) {
      if (best !== this.target) this.reactTimer = this.reaction * (0.7 + this.game.rng() * 0.6);
      this.target = best;
      this.hasLos = true;
      this.lastLosTime = this.game.time;
      this.lastSeenTime = this.game.time;
    } else {
      this.hasLos = false;
      if (this.game.time - this.lastLosTime > 4) this.target = null;
    }
  }

  // --- planning ------------------------------------------------------------

  _plan() {
    const game = this.game;
    const zone = game.zone;
    const rng = game.rng;
    const outside = zone.distanceOutside(this.pos) > 0;
    const lowHp = this.hp < 95;

    // The circle a bot should be standing in: the announced next one while the
    // zone is still waiting, otherwise the live one.
    const shrinking = zone.state === 'shrink';
    const tcx = shrinking ? zone.cx : zone.toCx;
    const tcz = shrinking ? zone.cz : zone.toCz;
    const trad = shrinking ? zone.radius : zone.toRadius;
    const distToTarget = Math.hypot(this.pos.x - tcx, this.pos.z - tcz);
    const rotateGoal = () => {
      const a = Math.atan2(this.pos.z - tcz, this.pos.x - tcx);
      const r = Math.max(4, trad * 0.5);
      this.goal.x = tcx + Math.cos(a) * r;
      this.goal.z = tcz + Math.sin(a) * r;
      this.goalKind = 'zone';
      this.state = STATE.ROTATE;
    };

    // 1. Already burning: get inside, and only stop for a fight in our face.
    if (outside) {
      rotateGoal();
      if (this.target && this.hasLos && distXZ(this.pos, this.target.pos) < 22) {
        this.state = STATE.ENGAGE;
      }
      return;
    }

    // 2. Unarmed is the bigger emergency early on - find a gun.
    if (!this.hasGun) {
      const gun = game.nearestLoot(this.pos, 120, this, 60);
      if (gun && gun !== this.ignoreLoot) {
        this.state = STATE.LOOT;
        this.lootTarget = gun;
        this.goal.x = gun.pos.x;
        this.goal.z = gun.pos.z;
        this.goalKind = 'loot';
        return;
      }
    }

    // 3. Move ahead of the wall, but only once it actually matters.
    const zoneUrgent = shrinking || zone.timeLeft < 26;
    if (zoneUrgent && distToTarget > trad * 0.85) {
      rotateGoal();
      if (this.target && this.hasLos && distXZ(this.pos, this.target.pos) < 40) {
        this.state = STATE.ENGAGE;
      }
      return;
    }

    // 4. Fight what we can see. Early on, bots are busy looting and only
    //    commit to a fight that is already on top of them - that gives the
    //    match the usual quiet opening instead of an instant blood bath.
    const engageRange = game.time < 80 ? 42 : 999;
    if (this.target && (this.hasLos || game.time - this.lastLosTime < 2.5) &&
        (!this.hasGun ? distXZ(this.pos, this.target.pos) < 8 : distXZ(this.pos, this.target.pos) < engageRange)) {
      this.state = STATE.ENGAGE;
      this.goalKind = 'engage';
      return;
    }

    // 5. Heal up when nobody is shooting at us.
    if (lowHp && (this.items.medkit || this.items.bandage || this.items.mushroom) &&
        game.time - this.lastHitTime > 3.5 && !this.healTime) {
      this.state = STATE.RECOVER;
      this.goalKind = 'heal';
      return;
    }

    // 6. Investigate gunfire we heard recently.
    if (this.heardAt && game.time - this.heardTime < 6 && this.hasGun && rng() < 0.3) {
      this.state = STATE.ROTATE;
      this.goal.x = this.heardAt.x + rng.range(-6, 6);
      this.goal.z = this.heardAt.z + rng.range(-6, 6);
      this.goalKind = 'sound';
      return;
    }

    // 7. Top up ammo, armour and utility.
    const needs = !this.hasGun || this.totalAmmo() < 20 || (!this.armor && rng() < 0.5);
    if (needs || rng() < 0.3) {
      const item = game.nearestLoot(this.pos, needs ? 110 : 45, this);
      if (item && item !== this.ignoreLoot) {
        this.state = STATE.LOOT;
        this.lootTarget = item;
        this.goal.x = item.pos.x;
        this.goal.z = item.pos.z;
        this.goalKind = 'loot';
        return;
      }
    }

    // 8. Otherwise reposition inside the circle.
    this.state = STATE.ROTATE;
    if (this.goalKind !== 'roam' || distXZ(this.pos, this.goal) < 8) {
      const a = rng() * Math.PI * 2;
      const rad = zone.radius * Math.sqrt(rng()) * 0.85;
      this.goal.x = zone.cx + Math.cos(a) * rad;
      this.goal.z = zone.cz + Math.sin(a) * rad;
      this.goalKind = 'roam';
    }
  }

  totalAmmo() {
    let n = 0;
    for (let i = 0; i < 2; i++) {
      const s = this.slots[i];
      if (s) n += s.mag + this.ammo[WEAPONS[s.id].ammo];
    }
    return n;
  }

  // --- acting --------------------------------------------------------------

  _act(dt) {
    const game = this.game;
    const rng = game.rng;

    // keep the best weapon in hand
    if (!this.busy) {
      const want = this.bestSlot();
      if (want !== this.slot && (this.state !== STATE.ENGAGE || this.fireCooldown <= 0)) this.equip(want);
    }
    // reload when it is safe to
    const s = this.slotData;
    if (s && this.slot !== 2 && !this.busy) {
      const w = WEAPONS[s.id];
      const empty = s.mag <= 0;
      const lull = !this.hasLos || (this.target && distXZ(this.pos, this.target.pos) > 45);
      if (empty || (lull && s.mag < w.mag * 0.45)) this.startReload();
    }

    if (this.state === STATE.RECOVER && !this.busy) {
      if (this.hp < 130 && this.items.medkit) this.startHeal('medkit');
      else if (this.hp < 170 && this.items.bandage) this.startHeal('bandage');
      else if (this.items.mushroom) this.startHeal('mushroom');
      else this.state = STATE.ROTATE;
    }

    // grab anything useful underfoot, whatever the current plan is
    if (!this.busy && this.state !== STATE.ENGAGE) {
      const under = game.nearestLoot(this.pos, PICKUP_RANGE, this, 0);
      if (under && Math.abs(under.pos.y - this.pos.y) < 2.4) {
        game.pickUp(this, under);
        if (under === this.lootTarget) { this.lootTarget = null; this.thinkTimer = 0; }
      }
    }

    if (this.state === STATE.LOOT && this.lootTarget) {
      this.lootTimer += dt;
      if (!this.lootTarget.alive) {
        this.lootTarget = null;
        this.thinkTimer = 0;
      } else if (distXZ(this.pos, this.lootTarget.pos) < PICKUP_RANGE &&
                 Math.abs(this.lootTarget.pos.y - this.pos.y) < 2.4) {
        game.pickUp(this, this.lootTarget);
        this.lootTarget = null;
        this.lootTimer = 0;
        this.thinkTimer = 0;
      } else if (this.lootTimer > 9) {
        // unreachable (on a roof, behind a wall) - forget it and move on
        this.ignoreLoot = this.lootTarget;
        this.lootTarget = null;
        this.lootTimer = 0;
        this.thinkTimer = 0;
      }
    } else {
      this.lootTimer = 0;
    }

    if (this.state !== STATE.ENGAGE || !this.target) {
      this.aiming = false;
      return;
    }

    // --- engaged -----------------------------------------------------------
    const target = this.target;
    const dist = Math.hypot(target.pos.x - this.pos.x, target.pos.z - this.pos.z);
    const w = this.weapon;

    // face the target, with skill-scaled error and a little lead
    const lead = Math.min(0.42, dist / (w.bulletSpeed || 500));
    const aimAt = TMP_C;
    aimAt.x = target.pos.x + target.vel.x * lead;
    aimAt.y = target.eyeY - 0.22 + target.vel.y * lead * 0.5;
    aimAt.z = target.pos.z + target.vel.z * lead;
    if (this.aimErrorTimer <= 0) {
      this.aimErrorTimer = 0.22 + rng() * 0.3;
      const mag = (1 - this.accuracy) * (0.55 + dist / 120) * (target.animSpeed > 3 ? 1.5 : 1);
      this.aimError.x = rng.range(-mag, mag);
      this.aimError.y = rng.range(-mag * 0.5, mag * 0.5);
      this.aimError.z = rng.range(-mag, mag);
    }
    aimAt.x += this.aimError.x;
    aimAt.y += this.aimError.y;
    aimAt.z += this.aimError.z;

    const wantYaw = yawTo(this.pos, aimAt);
    const dy = aimAt.y - this.eyeY;
    const flat = Math.hypot(aimAt.x - this.pos.x, aimAt.z - this.pos.z);
    const wantPitch = Math.atan2(dy, Math.max(flat, 0.001));
    const turn = this.aimSpeed * dt * (this.hasLos ? 1 : 0.5);
    this.yaw = moveAngle(this.yaw, wantYaw, turn);
    this.pitch = clamp(moveAngle(this.pitch, wantPitch, turn), -1.2, 1.2);

    const onTarget = Math.abs(angleDelta(this.yaw, wantYaw)) < (dist > 40 ? 0.035 : 0.12);
    this.aiming = this.hasLos && dist > 12 && w.cls !== 'SHOTGUN' && !this.busy;
    if (this.reactTimer > 0) this.reactTimer -= dt;

    // grenade a target hiding behind cover
    if (!this.hasLos && this.items.grenade > 0 && this.grenadeCooldown <= 0 &&
        dist > 10 && dist < 34 && game.time - this.lastLosTime < 3.5 && !this.busy) {
      this.grenadeCooldown = 9 + rng() * 8;
      game.startThrow(this, 'grenade', target.pos);
    }
    // gloo wall to break contact when hurt
    if (this.hp < 70 && this.items.gloo > 0 && this.glooCooldown <= 0 && this.hasLos && dist > 6) {
      this.glooCooldown = 8 + rng() * 6;
      game.startThrow(this, 'gloo', null);
      this.state = STATE.RECOVER;
      return;
    }

    // fire control
    const inRange = dist < w.maxRange * 0.85 && (w.cls !== 'MELEE' || dist < 2.4);
    if (this.hasLos && onTarget && inRange && this.reactTimer <= 0 && this.canFire()) {
      if (this.burstRest > 0) {
        this.burstRest -= dt;
      } else {
        const eff = damageAtRange(w, dist);
        if (eff > 4 || w.cls === 'MELEE') {
          game.characterFire(this);
          this.burst++;
          if (this.burst >= this.burstLen || !w.auto) {
            this.burst = 0;
            this.burstRest = w.auto ? 0.3 + (1 - this.skill) * 0.85 : 0.22 + (1 - this.skill) * 0.75;
          }
        }
      }
    } else if (!this.hasLos) {
      this.burst = 0;
    }

    // crouch to steady long shots
    if (dist > 55 && this.skill > 0.55 && this.hasLos && this.animSpeed < 1.5) {
      this.wantStance = STANCE.CROUCH;
    } else {
      this.wantStance = STANCE.STAND;
    }
    if (this.stance !== this.wantStance) this.setStance(this.wantStance);
  }

  // --- movement ------------------------------------------------------------

  _steer(dt) {
    const game = this.game;
    const rng = game.rng;
    let goalX = this.goal.x, goalZ = this.goal.z;
    let sprint = false;
    let strafe = 0;
    let approach = 1;

    if (this.state === STATE.ENGAGE && this.target) {
      const t = this.target;
      const dist = distXZ(this.pos, t.pos);
      goalX = t.pos.x;
      goalZ = t.pos.z;
      // hold a preferred range for the weapon in hand
      const w = this.weapon;
      const want = w.cls === 'SHOTGUN' || w.cls === 'MELEE' ? 5
        : w.cls === 'SNIPER' ? Math.max(35, this.preferRange * 1.6)
          : this.preferRange;
      approach = dist > want * 1.25 ? 1 : dist < want * 0.7 ? -0.7 : 0;
      if (this.strafeTimer <= 0) {
        this.strafeTimer = 0.7 + rng() * 1.1;
        this.strafeDir = rng() < 0.5 ? -1 : 1;
      }
      strafe = this.hasLos ? this.strafeDir * (0.5 + this.skill * 0.5) : 0;
      if (!this.hasLos && game.time - this.lastLosTime > 1.2) approach = 1;
      sprint = !this.hasLos && dist > 25;
    } else if (this.state === STATE.RECOVER) {
      approach = 0;
      strafe = 0;
    } else {
      const d = distXZ(this.pos, this.goal);
      sprint = d > 14 || this.goalKind === 'zone';
      // must be closer than PICKUP_RANGE, otherwise a looting bot parks just
      // out of reach and never picks anything up
      if (d < 1.0) approach = 0;
    }

    // desired heading
    const toGoalYaw = Math.atan2(-(goalX - this.pos.x), -(goalZ - this.pos.z));
    if (this.state !== STATE.ENGAGE) {
      // look where we are going when not fighting
      this.yaw = moveAngle(this.yaw, toGoalYaw, dt * 3.4);
      this.pitch = moveAngle(this.pitch, 0, dt * 2);
    }

    // obstacle probes
    if (this.probeTimer <= 0) {
      this.probeTimer = 0.12;
      this.avoid = 0;
      const world = game.world;
      const y = this.pos.y + 0.9;
      const probe = (yawOff) => {
        const d = dirFrom(toGoalYaw + yawOff, 0, TMP_A);
        const hit = world.raycast(this.pos.x, y, this.pos.z, d.x, 0, d.z, 3.2);
        return hit ? hit.t : 99;
      };
      const c = probe(0);
      if (c < 3.0) {
        const l = probe(-0.75), r = probe(0.75);
        this.avoid = l > r ? -1 : 1;
        if (Math.max(l, r) < 2.4) this.avoid = l > r ? -1 : 1;
        // low obstacle? hop it
        if (this.grounded && this.jumpCooldown <= 0 && c < 1.6) {
          const d = dirFrom(toGoalYaw, 0, TMP_A);
          const above = world.raycast(this.pos.x, this.pos.y + 1.5, this.pos.z, d.x, 0, d.z, 2.0);
          if (!above) { this.jump(); this.jumpCooldown = 1.2; }
        }
      }
    }

    // convert world heading into local move input
    const desiredYaw = toGoalYaw + (this.avoid ? this.avoid * 0.9 : 0);
    const dir = dirFrom(desiredYaw, 0, TMP_A);
    const fwd = dirFrom(this.yaw, 0, TMP_B);
    const right = rightFrom(this.yaw, TMP_C2);
    let mx = (dir.x * right.x + dir.z * right.z) * approach;
    let my = (dir.x * fwd.x + dir.z * fwd.z) * approach;
    mx += strafe;
    const len = Math.hypot(mx, my);
    if (len > 1) { mx /= len; my /= len; }
    this.moveIn.x = mx;
    this.moveIn.y = my;
    this.moveIn.len = Math.min(1, len);
    this.move(dt, this.moveIn, sprint && this.stance === STANCE.STAND);
  }

  _stuckCheck(dt) {
    const moved = Math.hypot(this.pos.x - this.lastPos.x, this.pos.z - this.lastPos.z);
    this.lastPos.x = this.pos.x;
    this.lastPos.z = this.pos.z;
    const trying = Math.abs(this.moveIn.x) + Math.abs(this.moveIn.y) > 0.25;
    if (trying && moved < 0.02) {
      this.stuckTimer += dt;
      if (this.stuckTimer > 0.7) {
        this.stuckTimer = 0;
        this.avoid = this.game.rng() < 0.5 ? -1 : 1;
        this.probeTimer = 0.6;
        if (this.grounded && this.jumpCooldown <= 0) { this.jump(); this.jumpCooldown = 1.4; }
        // if truly wedged, pick a fresh goal
        if (this.game.rng() < 0.4) {
          this.goalKind = 'idle';
          this.thinkTimer = 0;
        }
      }
    } else {
      this.stuckTimer = Math.max(0, this.stuckTimer - dt);
    }
  }
}

const TMP_A = v3();
const TMP_B = v3();
const TMP_C = v3();
const TMP_C2 = v3();
