// ---------------------------------------------------------------------------
// Ground loot: initial spawns from the map's loot spots, death drops, and
// air-drop crates. Each item shows a rarity-coloured beam so it reads at range.
// ---------------------------------------------------------------------------

import { v3, distXZ, clamp } from './math.js';
import { rollLoot, lootMesh, lootColor, lootLabel, weaponMesh, WEAPONS, AMMO } from './weapons.js';
import { MeshData } from './geometry.js';

let nextId = 1;

export class LootItem {
  constructor(item, x, y, z) {
    this.id = nextId++;
    this.item = item;
    this.pos = v3(x, y, z);
    this.alive = true;
    this.bob = Math.random() * 6.283;
    this.spin = Math.random() * 6.283;
    this.airdrop = false;
    this.color = lootColor(item);
    this.kind = item.type === 'weapon' ? 'weapon' : item.type;
  }
}

export class Loot {
  constructor(game) {
    this.game = game;
    this.items = [];
    this.gpu = new Map();
    this.beamColorCache = new Map();
  }

  _mesh(r, kind, id) {
    const key = kind === 'weapon' ? 'w:' + id : kind;
    let m = this.gpu.get(key);
    if (!m) {
      m = r.createMesh(kind === 'weapon' ? weaponGroundMesh(id) : lootMesh(kind));
      this.gpu.set(key, m);
    }
    return m;
  }

  spawnInitial() {
    const game = this.game;
    const world = game.world;
    const rng = game.rng;
    const probe = [];
    for (const spot of world.lootSpots) {
      // Skip spots that ended up inside geometry (a stacked crate, a wall).
      world.queryRegion(spot.x - 0.35, spot.z - 0.35, spot.x + 0.35, spot.z + 0.35, probe);
      let buried = false;
      for (const c of probe) {
        if (spot.x > c.minX && spot.x < c.maxX && spot.z > c.minZ && spot.z < c.maxZ &&
            spot.y + 0.3 > c.minY && spot.y < c.maxY - 0.05) { buried = true; break; }
      }
      if (buried) continue;
      const item = rollLoot(rng, spot.tier);
      this.add(item, spot.x, spot.y, spot.z);
    }
  }

  add(item, x, y, z) {
    const l = new LootItem(item, x, y, z);
    this.items.push(l);
    return l;
  }

  /** Scatters a dead character's gear on the ground. */
  dropFrom(char) {
    const rng = this.game.rng;
    const drops = [];
    for (let i = 0; i < 2; i++) {
      const s = char.slots[i];
      if (s) drops.push({ type: 'weapon', id: s.id });
    }
    for (const [type, count] of Object.entries(char.ammo)) {
      if (count > 8) drops.push({ type: 'ammo', ammo: type, count: Math.min(count, 60) });
    }
    if (char.armor) drops.push({ type: 'armor', level: char.armor });
    if (char.helmet) drops.push({ type: 'helmet', level: char.helmet });
    for (const key of ['medkit', 'bandage', 'mushroom', 'grenade', 'gloo']) {
      if (char.items[key] > 0) drops.push({ type: key, count: char.items[key] });
    }
    const n = drops.length;
    drops.forEach((d, i) => {
      const a = (i / Math.max(1, n)) * Math.PI * 2 + rng() * 0.6;
      const r = 0.5 + rng() * 1.1;
      this.add(d, char.pos.x + Math.cos(a) * r, Math.max(0.1, char.pos.y + 0.1), char.pos.z + Math.sin(a) * r);
    });
  }

  spawnAirdrop(x, z) {
    const rng = this.game.rng;
    const table = [
      { type: 'weapon', id: rng() < 0.5 ? 'awm' : 'm60' },
      { type: 'armor', level: 3 },
      { type: 'helmet', level: 3 },
      { type: 'medkit', count: 2 },
      { type: 'ammo', ammo: 'sniper', count: 40 },
      { type: 'grenade', count: 2 }
    ];
    const y = this.game.world.groundY(x, z);
    table.forEach((item, i) => {
      const a = (i / table.length) * Math.PI * 2;
      const l = this.add(item, x + Math.cos(a) * 1.5, y + 0.1, z + Math.sin(a) * 1.5);
      l.airdrop = true;
    });
    return { x, z };
  }

  /**
   * Nearest pickup to a point, optionally filtered to what a bot needs.
   * `weaponBonus` (metres) biases the search toward guns, which is how an
   * unarmed bot walks past a bandage to reach a rifle.
   */
  nearest(pos, maxDist, forChar, weaponBonus = 0) {
    let best = null, bestScore = maxDist;
    for (const l of this.items) {
      if (!l.alive) continue;
      const d = distXZ(pos, l.pos);
      if (d >= maxDist) continue;
      if (Math.abs(l.pos.y - pos.y) > 3.5) continue;
      if (forChar && !this.wants(forChar, l.item)) continue;
      const score = d - (weaponBonus && l.item.type === 'weapon' ? weaponBonus : 0);
      if (score >= bestScore) continue;
      bestScore = score;
      best = l;
    }
    return best;
  }

  /** Would this character benefit from the item? Keeps bots from ping-ponging. */
  wants(char, item) {
    switch (item.type) {
      case 'weapon': {
        if (!char.slots[0] || !char.slots[1]) return true;
        const held = Math.max(WEAPONS[char.slots[0].id].dps, WEAPONS[char.slots[1].id].dps);
        return WEAPONS[item.id].dps > held * 1.12;
      }
      case 'ammo': {
        if (char.ammo[item.ammo] >= AMMO[item.ammo].max) return false;
        for (let i = 0; i < 2; i++) {
          const s = char.slots[i];
          if (s && WEAPONS[s.id].ammo === item.ammo) return true;
        }
        return !char.hasGun;
      }
      case 'armor': return item.level > char.armor;
      case 'helmet': return item.level > char.helmet;
      case 'medkit': return char.items.medkit < 3;
      case 'bandage': return char.items.bandage < 4;
      case 'mushroom': return char.items.mushroom < 4;
      case 'grenade': return char.items.grenade < 3;
      case 'gloo': return char.items.gloo < 3;
      default: return false;
    }
  }

  /**
   * Applies an item to a character. Returns a text label on success, or null.
   * Weapons that replace a held gun drop the old one at the character's feet.
   */
  pickUp(char, loot) {
    if (!loot || !loot.alive) return null;
    const item = loot.item;
    let label = null;
    switch (item.type) {
      case 'weapon': {
        const dropped = char.giveWeapon(item.id);
        if (dropped && dropped !== true) {
          this.add({ type: 'weapon', id: dropped.id }, char.pos.x + 0.6, Math.max(0.1, char.pos.y + 0.1), char.pos.z);
        }
        label = WEAPONS[item.id].name;
        break;
      }
      case 'ammo': {
        const got = char.addAmmo(item.ammo, item.count);
        if (!got) return null;
        label = `${AMMO[item.ammo].name} Ammo +${got}`;
        break;
      }
      case 'armor':
        if (item.level <= char.armor) return null;
        char.armor = item.level;
        label = `Vest Lv.${item.level}`;
        break;
      case 'helmet':
        if (item.level <= char.helmet) return null;
        char.helmet = item.level;
        label = `Helmet Lv.${item.level}`;
        break;
      default: {
        const key = item.type;
        if (!(key in char.items)) return null;
        const cap = key === 'grenade' || key === 'gloo' ? 4 : 5;
        if (char.items[key] >= cap) return null;
        const n = Math.min(item.count || 1, cap - char.items[key]);
        char.items[key] += n;
        label = `${lootLabel(item)}`;
        break;
      }
    }
    loot.alive = false;
    return label;
  }

  update(dt) {
    const t = this.game.time;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const l = this.items[i];
      if (!l.alive) { this.items.splice(i, 1); continue; }
      l.bob = t * 2 + l.id;
      l.spin += dt * 0.9;
    }
  }

  draw(r, camPos, viewDist) {
    const dist2 = viewDist * viewDist;
    for (const l of this.items) {
      if (!l.alive) continue;
      const dx = l.pos.x - camPos.x, dz = l.pos.z - camPos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > dist2) continue;
      const y = l.pos.y + 0.06 + Math.sin(l.bob) * 0.05;
      if (!r.visible(l.pos.x, y + 0.4, l.pos.z, 1.4)) continue;
      const mesh = this._mesh(r, l.kind, l.item.id);
      const scale = l.kind === 'weapon' ? 1 : 1;
      r.drawAt(mesh, { x: l.pos.x, y, z: l.pos.z }, l.spin, scale, DRAW_OPTS);
    }
  }

  /** Rarity beams, drawn in the additive sprite pass. */
  drawBeams(r, camPos, viewDist) {
    for (const l of this.items) {
      if (!l.alive) continue;
      const dx = l.pos.x - camPos.x, dz = l.pos.z - camPos.z;
      const d = Math.hypot(dx, dz);
      if (d > viewDist) continue;
      const c = l.color;
      const col = [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
      const fade = clamp(1 - d / viewDist, 0.12, 1) * (l.airdrop ? 1 : 0.72);
      const h = l.airdrop ? 6 : 1.5;
      const steps = l.airdrop ? 7 : 3;
      for (let i = 0; i < steps; i++) {
        const t = i / steps;
        r.addSprite(l.pos.x, l.pos.y + 0.25 + t * h, l.pos.z,
          (l.airdrop ? 0.55 : 0.3) * (1 - t * 0.5), col, fade * (1 - t) * 0.6);
      }
    }
  }
}

const DRAW_OPTS = { emissive: 0.16 };

// A weapon lying on the ground is the held mesh tipped onto its side.
const groundCache = new Map();
function weaponGroundMesh(id) {
  let m = groundCache.get(id);
  if (m) return m;
  const src = weaponMesh(id);
  m = new MeshData();
  for (let i = 0; i < src.pos.length; i += 3) {
    // rotate -90 degrees about X: (x, y, z) -> (x, -z, y)
    m.pos.push(src.pos[i], -src.pos[i + 2] + 0.09, src.pos[i + 1]);
    m.nrm.push(src.nrm[i], -src.nrm[i + 2], src.nrm[i + 1]);
  }
  m.col = src.col.slice();
  m.idx = src.idx.slice();
  groundCache.set(id, m);
  return m;
}
