// ---------------------------------------------------------------------------
// HUD controller. Owns every DOM node in index.html and updates only the ones
// whose value actually changed, so a 60 Hz HUD costs almost nothing.
// ---------------------------------------------------------------------------

import { clamp, v3, distXZ } from './math.js';
import { WEAPONS, AMMO } from './weapons.js';
import { STANCE, MAX_HP, MAX_EP } from './entity.js';
import { MapView } from './minimap.js';

const $ = (id) => document.getElementById(id);

const CONTROLS = [
  [['W', 'A', 'S', 'D'], 'Move'],
  [['SHIFT'], 'Sprint'],
  [['SPACE'], 'Jump / stand up'],
  [['C'], 'Crouch'],
  [['Z'], 'Prone'],
  [['LMB'], 'Fire'],
  [['RMB'], 'Aim / scope'],
  [['R'], 'Reload'],
  [['F'], 'Pick up item'],
  [['1', '2', '3'], 'Weapon slots'],
  [['Q', 'WHEEL'], 'Switch weapon'],
  [['G'], 'Throw grenade'],
  [['V'], 'Gloo wall'],
  [['H'], 'Heal (med kit / bandage)'],
  [['M'], 'Full map'],
  [['TAB'], 'Standings'],
  [['ESC'], 'Pause']
];

export class Hud {
  constructor() {
    this.el = {
      hud: $('hud'), menu: $('menu'), pause: $('pause'), results: $('results'),
      scoreboard: $('scoreboard'), bigmap: $('bigmap'), loading: $('loading'),
      fatal: $('fatal'), fatalText: $('fatal-text'),
      avatar: $('avatar'), pcName: $('pc-name'), pcLoc: $('pc-loc'), pcLevel: $('pc-level'),
      gearVest: $('gear-vest'), gearHelmet: $('gear-helmet'),
      gearMedkit: $('gear-medkit'), gearBandage: $('gear-bandage'),
      aliveCount: $('alive-count'), killCount: $('kill-count'),
      zonePill: $('zone-pill'), zoneLabel: $('zone-label'), zoneTimer: $('zone-timer'),
      minimap: $('minimap'), killfeed: $('killfeed'),
      reticle: $('reticle'), hitmarker: $('hitmarker'),
      scope: $('scope-overlay'), scopeZoom: $('scope-zoom'),
      dmgDirs: $('dmg-dirs'), hurt: $('hurt-vignette'), zoneVig: $('zone-vignette'),
      floaters: $('floaters'), nameplates: $('nameplates'),
      banner: $('banner'), prompt: $('prompt'), promptText: $('prompt-text'),
      promptKey: $('prompt-key'), toasts: $('toasts'),
      castBar: $('cast-bar'), castFill: document.querySelector('#cast-bar .cast-fill'),
      castLabel: $('cast-label'),
      hpFill: $('hp-fill'), hpText: $('hp-text'), hpBar: document.querySelector('.bar.hp'),
      epFill: $('ep-fill'), epText: $('ep-text'),
      stickKnob: $('stick-knob'),
      keyW: document.querySelector('.stick-w'), keyA: document.querySelector('.stick-a'),
      keyS: document.querySelector('.stick-s'), keyD: document.querySelector('.stick-d'),
      slots: Array.from(document.querySelectorAll('.wslot')),
      ammoMag: $('ammo-mag'), ammoReserve: $('ammo-reserve'), ammoType: $('ammo-type'),
      ammoMain: document.querySelector('.ammo-main'),
      btnFire: $('btn-fire'), btnAds: $('btn-ads'), btnReload: $('btn-reload'),
      btnJump: $('btn-jump'), btnCrouch: $('btn-crouch'), btnProne: $('btn-prone'),
      btnGrenade: $('btn-grenade'), btnGloo: $('btn-gloo'), btnHeal: $('btn-heal'),
      btnUse: $('btn-use'),
      ctGrenade: $('ct-grenade'), ctGloo: $('ct-gloo'), ctHeal: $('ct-heal'),
      debug: $('hud-debug'),
      sbRows: $('sb-rows'),
      bigmapCanvas: $('bigmap-canvas'), mapInfo: $('map-info'),
      resRank: $('res-rank'), resTitle: $('res-title'), resSub: $('res-sub'),
      resKills: $('res-kills'), resDamage: $('res-damage'), resTime: $('res-time'),
      resAcc: $('res-acc'), resHs: $('res-hs'), resLoot: $('res-loot'),
      loaderFill: $('loader-fill'), loaderText: $('loader-text'),
      pauseStats: $('pause-stats')
    };
    this.mm = this.el.minimap.getContext('2d');
    this.bigCtx = this.el.bigmapCanvas.getContext('2d');
    this.mapView = null;
    this.pings = [];
    this.cache = {};
    this.floaterPool = [];
    this.platePool = [];
    this.kfNodes = [];
    this.toastNodes = [];
    this.visTimer = 0;
    this.mmTimer = 0;
    this.state = 'loading';
    this.showStats = false;
    this._proj = { x: 0, y: 0, depth: 0 };
    this._eye = v3();
    this.buildControls($('ctrl-grid'));
    this.buildControls($('ctrl-grid-2'));
  }

  attach(game) {
    this.game = game;
    this.mapView = new MapView(game.world);
    // minimap canvas at device resolution
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const [cv, css] of [[this.el.minimap, 176], [this.el.bigmapCanvas, 720]]) {
      cv.width = Math.round(css * dpr);
      cv.height = Math.round(css * dpr);
    }
    this.mmDpr = dpr;
  }

  buildControls(host) {
    if (!host) return;
    host.innerHTML = '';
    for (const [keys, desc] of CONTROLS) {
      const k = document.createElement('div');
      k.className = 'k';
      k.innerHTML = keys.map((x) => `<kbd>${x}</kbd>`).join('');
      const d = document.createElement('div');
      d.className = 'd';
      d.textContent = desc;
      host.appendChild(k);
      host.appendChild(d);
    }
  }

  setState(state) {
    this.state = state;
    const playing = state === 'playing' || state === 'plane' || state === 'freefall' ||
      state === 'dead' || state === 'results';
    this.el.hud.classList.toggle('hidden', !playing);
    this.el.menu.classList.toggle('hidden', playing);
    this.el.loading.classList.add('hidden');
    if (state === 'plane') this.banner('DEPLOY - PRESS SPACE TO JUMP');
    if (state === 'freefall') this.banner('STEER WITH W A S D');
    if (state !== 'results') this.el.results.classList.add('hidden');
    if (state === 'dead') this.el.reticle.classList.add('hidden-ch');
    if (state === 'playing') this.el.reticle.classList.remove('hidden-ch');
  }

  loading(pct, text) {
    this.el.loading.classList.remove('hidden');
    this.el.loaderFill.style.width = clamp(pct, 0, 100) + '%';
    if (text) this.el.loaderText.textContent = text;
  }

  fatal(msg) {
    this.el.fatal.classList.remove('hidden');
    this.el.fatalText.textContent = msg;
  }

  // --- transient feedback --------------------------------------------------

  banner(text) {
    const b = this.el.banner;
    b.textContent = text;
    b.classList.remove('show');
    void b.offsetWidth;      // restart the animation
    b.classList.add('show');
  }

  toast(text, kind = '') {
    const n = document.createElement('div');
    n.className = 'toast ' + kind;
    n.textContent = text;
    this.el.toasts.appendChild(n);
    const entry = { n, t: performance.now() };
    this.toastNodes.push(entry);
    while (this.toastNodes.length > 5) {
      const old = this.toastNodes.shift();
      old.n.remove();
    }
  }

  hitMarker(crit) {
    const h = this.el.hitmarker;
    h.classList.toggle('crit', !!crit);
    h.classList.remove('show');
    void h.offsetWidth;
    h.classList.add('show');
  }

  /** relAngle: radians relative to the player's facing (0 = straight ahead). */
  damageFrom(relAngle, amount) {
    const n = document.createElement('div');
    n.className = 'dmg-dir';
    n.style.transform = `rotate(${-relAngle}rad)`;
    n.style.opacity = String(clamp(0.35 + amount / 60, 0.35, 1));
    this.el.dmgDirs.appendChild(n);
    setTimeout(() => n.remove(), 1150);
    this.el.hurt.style.opacity = String(clamp(amount / 55, 0.15, 0.9));
    setTimeout(() => { this.el.hurt.style.opacity = '0'; }, 220);
  }

  killFeed(entry) {
    const n = document.createElement('div');
    if (entry.text) {
      n.className = 'kf ' + (entry.kind || 'info');
      n.textContent = entry.text;
    } else {
      n.className = 'kf' + (entry.playerInvolved ? ' mine' : '');
      const killer = entry.killer ? `<span class="k">${esc(entry.killer)}</span>` : '<span class="w">THE ZONE</span>';
      const hs = entry.head ? '<span class="hs">HS</span>' : '';
      n.innerHTML = `${killer}<span class="w">${esc(entry.weapon || '')}</span>${hs}<span class="w">&#9656;</span><span class="v">${esc(entry.victim)}</span>`;
    }
    this.el.killfeed.appendChild(n);
    this.kfNodes.push({ n, t: performance.now() });
    while (this.kfNodes.length > 6) this.kfNodes.shift().n.remove();
  }

  ping(x, z, t) {
    this.pings.push({ x, z, t });
    if (this.pings.length > 24) this.pings.shift();
  }

  // --- per-frame -----------------------------------------------------------

  update(game, dt, input) {
    const p = game.player;
    if (!p) return;
    const c = this.cache;
    const now = performance.now();

    // expire toasts / feed
    for (let i = this.toastNodes.length - 1; i >= 0; i--) {
      if (now - this.toastNodes[i].t > 2600) this.toastNodes.splice(i, 1)[0].n.remove();
    }
    for (let i = this.kfNodes.length - 1; i >= 0; i--) {
      if (now - this.kfNodes[i].t > 8000) this.kfNodes.splice(i, 1)[0].n.remove();
    }

    // identity + location
    this.set('name', p.name, () => { this.el.pcName.textContent = p.name; this.el.avatar.textContent = p.name[0] || 'P'; });
    const loc = game.world.placeAt(p.pos.x, p.pos.z);
    this.set('loc', loc, () => { this.el.pcLoc.textContent = loc; });

    // vitals
    const hp = Math.ceil(p.hp);
    this.set('hp', hp, () => {
      this.el.hpFill.style.width = (p.hp / MAX_HP) * 100 + '%';
      this.el.hpText.textContent = String(hp);
      this.el.hpBar.classList.toggle('low', p.hp < MAX_HP * 0.3);
    });
    const ep = Math.ceil(p.ep);
    this.set('ep', ep, () => {
      this.el.epFill.style.width = (p.ep / MAX_EP) * 100 + '%';
      this.el.epText.textContent = ep > 0 ? 'EP ' + ep : 'EP';
    });

    // gear
    this.set('vest', p.armor, () => {
      this.el.gearVest.classList.toggle('on', p.armor > 0);
      this.el.gearVest.querySelector('b').textContent = p.armor ? String(p.armor) : '-';
    });
    this.set('helm', p.helmet, () => {
      this.el.gearHelmet.classList.toggle('on', p.helmet > 0);
      this.el.gearHelmet.querySelector('b').textContent = p.helmet ? String(p.helmet) : '-';
    });
    this.set('medkit', p.items.medkit, () => {
      this.el.gearMedkit.classList.toggle('on', p.items.medkit > 0);
      this.el.gearMedkit.querySelector('b').textContent = String(p.items.medkit);
    });
    this.set('bandage', p.items.bandage, () => {
      this.el.gearBandage.classList.toggle('on', p.items.bandage > 0);
      this.el.gearBandage.querySelector('b').textContent = String(p.items.bandage);
    });

    // counters
    const alive = game.aliveCount;
    this.set('alive', alive, () => { this.el.aliveCount.textContent = String(alive); });
    this.set('kills', p.kills, () => { this.el.killCount.textContent = String(p.kills); });

    // zone
    const z = game.zone;
    const t = Math.max(0, z.timeLeft);
    const timeStr = `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
    this.set('zoneT', timeStr, () => { this.el.zoneTimer.textContent = timeStr; });
    this.set('zoneL', z.label, () => { this.el.zoneLabel.textContent = z.label; });
    const outside = z.distanceOutside(p.pos) > 0;
    this.set('zoneWarn', outside, () => {
      this.el.zonePill.classList.toggle('warn', outside);
      this.el.zoneVig.style.opacity = outside ? '1' : '0';
    });

    // weapon slots + ammo
    for (let i = 0; i < 3; i++) {
      const el = this.el.slots[i];
      const s = p.slots[i];
      const key = `${i}:${s ? s.id + ':' + s.mag : 'none'}:${p.slot === i}`;
      this.set('slot' + i, key, () => {
        el.classList.toggle('active', p.slot === i);
        el.classList.toggle('filled', !!s);
        el.querySelector('.wname').textContent = s ? WEAPONS[s.id].name : '-';
        el.querySelector('.wammo').textContent = s && i < 2 ? `${s.mag}/${WEAPONS[s.id].mag}` : '';
      });
    }
    const w = p.weapon;
    const sd = p.slotData;
    const mag = p.slot === 2 ? '-' : String(sd ? sd.mag : 0);
    const reserve = p.slot === 2 ? '' : '/ ' + p.ammo[w.ammo];
    this.set('ammo', mag + reserve, () => {
      this.el.ammoMag.textContent = mag;
      this.el.ammoReserve.textContent = reserve;
      this.el.ammoMain.classList.toggle('empty', p.slot !== 2 && sd && sd.mag === 0);
    });
    const atype = p.slot === 2 ? 'MELEE' : `${AMMO[w.ammo].name.toUpperCase()} - ${w.cls}`;
    this.set('atype', atype, () => { this.el.ammoType.textContent = atype; });

    // throwables + heal counts
    this.set('gren', p.items.grenade, () => {
      this.el.ctGrenade.textContent = String(p.items.grenade);
      this.el.btnGrenade.classList.toggle('empty', !p.items.grenade);
    });
    this.set('gloo', p.items.gloo, () => {
      this.el.ctGloo.textContent = String(p.items.gloo);
      this.el.btnGloo.classList.toggle('empty', !p.items.gloo);
    });
    const heals = p.items.medkit + p.items.bandage;
    this.set('heals', heals, () => {
      this.el.ctHeal.textContent = String(heals);
      this.el.btnHeal.classList.toggle('empty', !heals);
    });

    // aim toggle highlight
    this.set('ads', p.aiming, () => { this.el.btnAds.classList.toggle('on', p.aiming); });
    this.set('stance', p.stance, () => {
      this.el.btnCrouch.classList.toggle('on', p.stance === STANCE.CROUCH);
      this.el.btnProne.classList.toggle('on', p.stance === STANCE.PRONE);
    });

    // WASD lamps + virtual stick knob
    if (input) {
      const mv = input.moveVector(MOVE);
      this.set('mv', `${mv.x.toFixed(1)},${mv.y.toFixed(1)}`, () => {
        this.el.stickKnob.style.transform = `translate(${mv.x * 1.6}rem, ${-mv.y * 1.6}rem)`;
        this.el.keyW.classList.toggle('on', mv.y > 0.2);
        this.el.keyS.classList.toggle('on', mv.y < -0.2);
        this.el.keyA.classList.toggle('on', mv.x < -0.2);
        this.el.keyD.classList.toggle('on', mv.x > 0.2);
      });
    }

    // crosshair spread
    const scoped = p.aiming && w.scoped && p.alive;
    this.set('scoped', scoped, () => {
      this.el.scope.classList.toggle('hidden', !scoped);
      this.el.reticle.classList.toggle('hidden-ch', scoped || this.state === 'dead');
      if (scoped) this.el.scopeZoom.textContent = Math.round(w.zoom) + 'x';
    });
    if (!scoped) {
      const px = this.spreadPixels(game, p);
      this.set('spread', Math.round(px), () => {
        const r = this.el.reticle;
        r.querySelector('.ch-top').style.transform = `translateY(${-px - 9}px)`;
        r.querySelector('.ch-bottom').style.transform = `translateY(${px}px)`;
        r.querySelector('.ch-left').style.transform = `translateX(${-px - 9}px)`;
        r.querySelector('.ch-right').style.transform = `translateX(${px}px)`;
      });
    }

    // interaction prompt
    const hover = game.hoverLoot;
    const promptKey = input ? input.label('use') : 'F';
    const promptText = hover ? lootText(hover.item) : '';
    this.set('prompt', promptText, () => {
      this.el.prompt.classList.toggle('hidden', !promptText);
      this.el.promptText.textContent = promptText;
      this.el.promptKey.textContent = promptKey;
    });

    // cast bar for reload / heal
    let castT = 0, castMax = 0, castLabel = '';
    if (p.reloadTime > 0) { castT = p.reloadTime; castMax = w.reload; castLabel = 'RELOADING'; }
    else if (p.healTime > 0) {
      castMax = p.healKind === 'medkit' ? 3 : p.healKind === 'bandage' ? 1.4 : 1;
      castT = p.healTime;
      castLabel = p.healKind === 'mushroom' ? 'USING MUSHROOM' : 'HEALING';
    }
    if (castMax > 0) {
      this.el.castBar.classList.remove('hidden');
      this.el.castFill.style.width = ((1 - castT / castMax) * 100) + '%';
      if (this.el.castLabel.textContent !== castLabel) this.el.castLabel.textContent = castLabel;
    } else if (!this.el.castBar.classList.contains('hidden')) {
      this.el.castBar.classList.add('hidden');
    }

    // low health vignette
    const lowPulse = p.hp < MAX_HP * 0.25 && p.alive ? 0.35 : 0;
    this.set('low', lowPulse, () => { this.el.hurt.style.opacity = String(lowPulse); });

    this.updateFloaters(game);
    this.visTimer -= dt;
    if (this.visTimer <= 0) {
      this.visTimer = 0.1;
      this.updateVisibility(game);
    }
    this.updateNameplates(game);

    this.mmTimer -= dt;
    if (this.mmTimer <= 0) {
      this.mmTimer = 1 / 18;
      this.drawMinimap(game);
      if (!this.el.bigmap.classList.contains('hidden')) this.drawBigMap(game);
      if (!this.el.scoreboard.classList.contains('hidden')) this.drawScoreboard(game);
    }

    if (this.showStats) {
      this.el.debug.classList.add('on');
      const r = game.renderer;
      this.el.debug.textContent =
        `${game.fps.toFixed(0)} fps  |  draws ${r.stats.draws}  tris ${(r.stats.tris / 1000).toFixed(0)}k\n` +
        `pos ${p.pos.x.toFixed(0)},${p.pos.y.toFixed(1)},${p.pos.z.toFixed(0)}  loot ${game.loot.items.length}  ` +
        `bots ${game.bots.filter((b) => b.alive).length}`;
    } else if (this.el.debug.classList.contains('on')) {
      this.el.debug.classList.remove('on');
    }
  }

  set(key, value, apply) {
    if (this.cache[key] === value) return;
    this.cache[key] = value;
    apply();
  }

  spreadPixels(game, p) {
    const spread = p.spread();
    const fov = game.camera.fov * Math.PI / 180;
    const h = game.renderer.height / game.renderer.dpr;
    return clamp(Math.tan(spread) / Math.tan(fov / 2) * (h / 2), 3, 220);
  }

  // --- world-anchored elements ---------------------------------------------

  updateFloaters(game) {
    const r = game.renderer;
    const list = game.floaters;
    for (let i = 0; i < Math.max(list.length, this.floaterPool.length); i++) {
      let node = this.floaterPool[i];
      const f = list[i];
      if (!f) { if (node) node.style.display = 'none'; continue; }
      if (!node) {
        node = document.createElement('div');
        node.className = 'floater';
        this.el.floaters.appendChild(node);
        this.floaterPool[i] = node;
      }
      const sp = r.project(f, this._proj);
      if (!sp) { node.style.display = 'none'; continue; }
      const a = clamp(f.life / f.max, 0, 1);
      node.style.display = 'block';
      node.style.left = sp.x + 'px';
      node.style.top = sp.y + 'px';
      node.style.opacity = String(a);
      const cls = 'floater ' + (f.kind === 'crit' ? 'crit' : f.kind === 'heal' ? 'heal' : '');
      if (node.className !== cls) node.className = cls;
      if (node.textContent !== f.text) node.textContent = f.text;
    }
  }

  /** Marks which enemies the player can actually see (used by plates + map). */
  updateVisibility(game) {
    const p = game.player;
    const world = game.world;
    this._eye.x = p.pos.x; this._eye.y = p.eyeY; this._eye.z = p.pos.z;
    for (const c of game.characters) {
      if (c === p) continue;
      if (!c.alive) { c.visibleToPlayer = false; continue; }
      const d = distXZ(p.pos, c.pos);
      if (d > 120) { c.visibleToPlayer = false; continue; }
      const vis = world.hasLineOfSight(this._eye.x, this._eye.y, this._eye.z,
        c.pos.x, c.eyeY - 0.2, c.pos.z) &&
        !game.glooBlocks(this._eye.x, this._eye.y, this._eye.z, c.pos.x, c.eyeY - 0.2, c.pos.z);
      c.visibleToPlayer = vis;
      if (vis) c.lastVisibleTime = game.time;
    }
  }

  updateNameplates(game) {
    const r = game.renderer;
    const p = game.player;
    let used = 0;
    for (const c of game.characters) {
      if (used >= 8) break;
      if (c === p || !c.alive || !c.visibleToPlayer) continue;
      const d = distXZ(p.pos, c.pos);
      if (d > 90) continue;
      NAMEPLATE_POS.x = c.pos.x;
      NAMEPLATE_POS.y = c.pos.y + c.height + 0.42;
      NAMEPLATE_POS.z = c.pos.z;
      const sp = r.project(NAMEPLATE_POS, this._proj);
      if (!sp) continue;
      let node = this.platePool[used];
      if (!node) {
        node = document.createElement('div');
        node.className = 'nameplate';
        node.innerHTML = '<span class="np-name"></span><span class="np-bar"><i></i></span><span class="np-dist"></span>';
        this.el.nameplates.appendChild(node);
        this.platePool[used] = node;
      }
      node.style.display = 'block';
      node.style.left = sp.x + 'px';
      node.style.top = sp.y + 'px';
      const nm = node.firstChild;
      if (nm.textContent !== c.name) nm.textContent = c.name;
      node.querySelector('.np-bar i').style.width = (c.hp / MAX_HP) * 100 + '%';
      node.querySelector('.np-dist').textContent = Math.round(d) + 'm';
      used++;
    }
    for (let i = used; i < this.platePool.length; i++) this.platePool[i].style.display = 'none';
  }

  // --- maps ----------------------------------------------------------------

  drawMinimap(game) {
    if (!this.mapView) return;
    const size = this.el.minimap.width;
    this.mm.setTransform(1, 0, 0, 1, 0, 0);
    this.mapView.draw(this.mm, {
      size,
      span: 190,
      centre: game.player.pos,
      game,
      bakeSize: BAKE_SIZE,
      labels: false
    });
  }

  drawBigMap(game) {
    const size = this.el.bigmapCanvas.width;
    this.bigCtx.setTransform(1, 0, 0, 1, 0, 0);
    this.mapView.draw(this.bigCtx, {
      size,
      span: game.world.half * 2.05,
      centre: { x: 0, z: 0 },
      game,
      bakeSize: BAKE_SIZE,
      labels: true
    });
    const p = game.player;
    this.el.mapInfo.textContent =
      `${game.world.placeAt(p.pos.x, p.pos.z)}  -  ${Math.round(p.pos.x)}, ${Math.round(p.pos.z)}  -  ` +
      `${game.aliveCount} alive`;
  }

  get mapOpen() { return !this.el.bigmap.classList.contains('hidden'); }

  toggleMap(force) {
    const el = this.el.bigmap;
    const show = force === undefined ? el.classList.contains('hidden') : force;
    el.classList.toggle('hidden', !show);
    if (show && this.game) this.drawBigMap(this.game);
    return show;
  }

  toggleScoreboard(force) {
    const el = this.el.scoreboard;
    const show = force === undefined ? el.classList.contains('hidden') : force;
    el.classList.toggle('hidden', !show);
    if (show && this.game) this.drawScoreboard(this.game);
    return show;
  }

  drawScoreboard(game) {
    const rows = game.characters.slice().sort((a, b) => {
      if (a.alive !== b.alive) return a.alive ? -1 : 1;
      if (b.kills !== a.kills) return b.kills - a.kills;
      return b.damageDone - a.damageDone;
    });
    const html = rows.map((c, i) => {
      const status = c.alive ? '<span class="alive">ALIVE</span>' : `<span class="dead">#${c.rank || '-'}</span>`;
      return `<div class="sb-row${c.isPlayer ? ' me' : ''}"><span>${i + 1}</span><span>${esc(c.name)}</span>` +
        `<span>${c.kills}</span><span>${Math.round(c.damageDone)}</span>${status}</div>`;
    }).join('');
    if (this.el.sbRows.innerHTML !== html) this.el.sbRows.innerHTML = html;
  }

  // --- end of match --------------------------------------------------------

  showResults(res) {
    const e = this.el;
    e.results.classList.remove('hidden');
    e.resRank.textContent = '#' + res.rank;
    e.resTitle.textContent = res.won ? 'VICTORY!' : 'ELIMINATED';
    e.resTitle.classList.toggle('win', res.won);
    e.resSub.textContent = res.won
      ? `Last survivor of ${res.total}`
      : `You placed ${ordinal(res.rank)} of ${res.total}`;
    e.resKills.textContent = String(res.kills);
    e.resDamage.textContent = String(res.damage);
    e.resTime.textContent = `${Math.floor(res.survived / 60)}:${String(res.survived % 60).padStart(2, '0')}`;
    e.resAcc.textContent = res.accuracy + '%';
    e.resHs.textContent = String(res.headshots);
    e.resLoot.textContent = String(res.pickups);
    if (res.won) this.banner('VICTORY');
  }

  showPause(game, show) {
    this.el.pause.classList.toggle('hidden', !show);
    if (show && game) {
      const p = game.player;
      this.el.pauseStats.innerHTML =
        `<span>KILLS <b>${p.kills}</b></span><span>ALIVE <b>${game.aliveCount}</b></span>` +
        `<span>DAMAGE <b>${Math.round(p.damageDone)}</b></span>`;
    }
  }

  reset() {
    this.cache = {};
    this.pings.length = 0;
    this.el.killfeed.innerHTML = '';
    this.el.toasts.innerHTML = '';
    this.el.dmgDirs.innerHTML = '';
    this.kfNodes.length = 0;
    this.toastNodes.length = 0;
    for (const n of this.floaterPool) n.remove();
    this.floaterPool.length = 0;
    for (const n of this.platePool) n.remove();
    this.platePool.length = 0;
    this.el.results.classList.add('hidden');
    this.el.pause.classList.add('hidden');
    this.el.scoreboard.classList.add('hidden');
    this.el.bigmap.classList.add('hidden');
  }
}

function lootText(item) {
  switch (item.type) {
    case 'weapon': return 'PICK UP  ' + WEAPONS[item.id].name;
    case 'ammo': return `PICK UP  ${AMMO[item.ammo].name.toUpperCase()} AMMO x${item.count}`;
    case 'armor': return `EQUIP  VEST Lv.${item.level}`;
    case 'helmet': return `EQUIP  HELMET Lv.${item.level}`;
    case 'medkit': return 'PICK UP  MED KIT';
    case 'bandage': return `PICK UP  BANDAGE x${item.count}`;
    case 'mushroom': return `PICK UP  MUSHROOM x${item.count}`;
    case 'grenade': return `PICK UP  GRENADE x${item.count}`;
    case 'gloo': return `PICK UP  GLOO WALL x${item.count}`;
    default: return 'PICK UP';
  }
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (m) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]
  ));
}

// Shared by the corner minimap and the full map so the island is only ever
// rasterised once.
const BAKE_SIZE = 900;
const MOVE = { x: 0, y: 0, len: 0 };
const NAMEPLATE_POS = { x: 0, y: 0, z: 0 };
