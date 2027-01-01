// ---------------------------------------------------------------------------
// Canvas-2D map rendering, shared by the corner minimap and the full-screen
// map. The static island (roads, water, buildings, trees) is baked once into an
// offscreen canvas; each frame only draws the moving parts on top.
// ---------------------------------------------------------------------------

const BG = '#71915a';
const SAND = '#cdb884';
const WATER = '#2b5f86';
const LAKE = '#356f96';
const ROAD = '#d8cfa8';
const BUILDING = '#6b6257';
const BUILDING_HI = '#8d8477';
const TREE = '#3f6b34';

export class MapView {
  constructor(world) {
    this.world = world;
    this.baked = null;
    this.bakedSize = 0;
  }

  /** Bakes the static island at `size` pixels square. */
  bake(size) {
    if (this.baked && this.bakedSize === size) return this.baked;
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const g = cv.getContext('2d');
    const w = this.world;
    const half = w.half;
    const k = size / (half * 2);
    const tx = (x) => (x + half) * k;
    const tz = (z) => (z + half) * k;

    g.fillStyle = WATER;
    g.fillRect(0, 0, size, size);
    g.fillStyle = SAND;
    g.fillRect(0, 0, size, size);
    g.fillStyle = BG;
    const inset = 16 * k;
    g.fillRect(inset, inset, size - inset * 2, size - inset * 2);

    // lakes
    for (const wt of w.minimap.water) {
      if (!wt.lake) continue;
      g.fillStyle = LAKE;
      g.fillRect(tx(wt.x - wt.w / 2), tz(wt.z - wt.d / 2), wt.w * k, wt.d * k);
    }
    // trees as a soft texture
    g.fillStyle = TREE;
    g.globalAlpha = 0.5;
    for (const t of w.minimap.trees) {
      g.fillRect(tx(t.x) - 1, tz(t.z) - 1, Math.max(1.5, 2.4 * k), Math.max(1.5, 2.4 * k));
    }
    g.globalAlpha = 1;
    // roads
    g.strokeStyle = ROAD;
    g.lineCap = 'butt';
    for (const r of w.minimap.roads) {
      g.lineWidth = Math.max(1.5, r.width * k);
      g.beginPath();
      g.moveTo(tx(r.x1), tz(r.z1));
      g.lineTo(tx(r.x2), tz(r.z2));
      g.stroke();
    }
    // buildings
    for (const b of w.minimap.buildings) {
      g.fillStyle = b.floors > 1 ? BUILDING_HI : BUILDING;
      const bw = Math.max(2, b.w * k), bd = Math.max(2, b.d * k);
      g.fillRect(tx(b.x) - bw / 2, tz(b.z) - bd / 2, bw, bd);
    }
    this.baked = cv;
    this.bakedSize = size;
    return cv;
  }

  /**
   * Draws the map into a 2D context.
   * opts: {size, centre:{x,z}, span (world units across), rotate, game, labels}
   */
  draw(g, opts) {
    const world = this.world;
    const size = opts.size;
    const span = opts.span;
    const cx = opts.centre.x;
    const cz = opts.centre.z;
    const game = opts.game;
    const scale = size / span;                    // pixels per world unit
    const px = (x) => (x - cx) * scale + size / 2;
    const pz = (z) => (z - cz) * scale + size / 2;

    g.save();
    g.clearRect(0, 0, size, size);
    // static layer
    const baked = this.bake(opts.bakeSize || 512);
    const islandPx = world.half * 2 * scale;
    g.imageSmoothingEnabled = true;
    g.drawImage(baked, px(-world.half), pz(-world.half), islandPx, islandPx);

    // outside-the-island fill so the corners never show stale pixels
    g.globalCompositeOperation = 'destination-over';
    g.fillStyle = WATER;
    g.fillRect(0, 0, size, size);
    g.globalCompositeOperation = 'source-over';

    if (opts.labels) {
      g.font = `600 ${Math.max(9, size * 0.022)}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.fillStyle = 'rgba(255,255,255,0.82)';
      g.strokeStyle = 'rgba(0,0,0,0.55)';
      g.lineWidth = 2.5;
      for (const p of world.minimap.places) {
        g.strokeText(p.name, px(p.x), pz(p.z));
        g.fillText(p.name, px(p.x), pz(p.z));
      }
    }

    if (game) {
      const z = game.zone;
      // next circle
      if (z.state === 'wait' && z.toRadius < z.radius) {
        g.strokeStyle = 'rgba(120, 200, 255, 0.95)';
        g.lineWidth = 2;
        g.setLineDash([5, 4]);
        g.beginPath();
        g.arc(px(z.toCx), pz(z.toCz), z.toRadius * scale, 0, Math.PI * 2);
        g.stroke();
        g.setLineDash([]);
      }
      // danger area outside the current circle
      g.save();
      g.beginPath();
      g.rect(0, 0, size, size);
      g.arc(px(z.cx), pz(z.cz), Math.max(0, z.radius * scale), 0, Math.PI * 2, true);
      g.fillStyle = 'rgba(220, 60, 30, 0.20)';
      g.fill('evenodd');
      g.restore();
      g.strokeStyle = 'rgba(255,255,255,0.95)';
      g.lineWidth = 2;
      g.beginPath();
      g.arc(px(z.cx), pz(z.cz), Math.max(0, z.radius * scale), 0, Math.PI * 2);
      g.stroke();

      // air drops
      for (const a of game.airdrops) {
        g.fillStyle = a.landed ? '#ffd24a' : '#ff9a3c';
        g.beginPath();
        g.arc(px(a.x), pz(a.z), 4.5, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = 'rgba(0,0,0,0.6)';
        g.lineWidth = 1;
        g.stroke();
      }

      // recent gunfire pings
      for (const ping of game.hud.pings) {
        const age = game.time - ping.t;
        if (age > 3.5) continue;
        const a = 1 - age / 3.5;
        g.strokeStyle = `rgba(255, 210, 90, ${a})`;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(px(ping.x), pz(ping.z), 3 + age * 6, 0, Math.PI * 2);
        g.stroke();
      }

      // enemies the player can currently see
      for (const c of game.characters) {
        if (!c.alive || c === game.player) continue;
        if (!c.visibleToPlayer) continue;
        g.fillStyle = '#ff4d4d';
        g.beginPath();
        g.arc(px(c.pos.x), pz(c.pos.z), 3.4, 0, Math.PI * 2);
        g.fill();
      }

      // the player
      const p = game.player;
      const x = px(p.pos.x), y = pz(p.pos.z);
      g.save();
      g.translate(x, y);
      g.rotate(-p.yaw);
      g.fillStyle = '#ffffff';
      g.strokeStyle = 'rgba(0,0,0,0.7)';
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(0, -7);
      g.lineTo(5, 6);
      g.lineTo(0, 3);
      g.lineTo(-5, 6);
      g.closePath();
      g.fill();
      g.stroke();
      g.restore();
      // view cone
      g.save();
      g.translate(x, y);
      g.rotate(-p.yaw);
      const grad = g.createLinearGradient(0, 0, 0, -34);
      grad.addColorStop(0, 'rgba(255,255,255,0.28)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grad;
      g.beginPath();
      g.moveTo(0, 0);
      g.arc(0, 0, 34, -Math.PI / 2 - 0.55, -Math.PI / 2 + 0.55);
      g.closePath();
      g.fill();
      g.restore();
    }
    g.restore();
  }
}
