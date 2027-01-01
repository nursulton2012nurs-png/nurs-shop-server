// ---------------------------------------------------------------------------
// Input layer: keyboard + mouse (pointer lock) + touch (virtual stick and
// on-screen buttons). Everything the game reads goes through named actions,
// so the HUD buttons and the keyboard drive exactly the same code paths.
// ---------------------------------------------------------------------------

export const DEFAULT_BINDINGS = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  jump: ['Space'],
  crouch: ['KeyC', 'ControlLeft'],
  prone: ['KeyZ'],
  fire: ['Mouse0'],
  aim: ['Mouse2'],
  reload: ['KeyR'],
  use: ['KeyF'],
  grenade: ['KeyG'],
  gloo: ['KeyV'],
  heal: ['KeyH'],
  slot1: ['Digit1'],
  slot2: ['Digit2'],
  slot3: ['Digit3'],
  slot4: ['Digit4'],
  nextWeapon: ['KeyQ'],
  map: ['KeyM'],
  scoreboard: ['Tab'],
  ping: ['KeyT'],
  pause: ['Escape'],
  fpp: ['KeyP']
};

/** Keys we never want the browser to act on while the match is live. */
const SWALLOW = new Set([
  'Space', 'Tab', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown',
  'ArrowLeft', 'ArrowRight', 'Digit1', 'Digit2', 'Digit3', 'Digit4',
  'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'KeyG', 'KeyV', 'KeyH', 'KeyC', 'KeyZ',
  'KeyM', 'KeyT', 'KeyP', 'Slash', 'Quote'
]);

export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.bindings = JSON.parse(JSON.stringify(DEFAULT_BINDINGS));
    this._codeToActions = new Map();
    this._rebuildMap();

    this.held = new Set();        // action names currently down
    this._pressed = new Set();    // went down since last endFrame()
    this._released = new Set();
    this.uiHeld = new Set();      // driven by on-screen buttons

    this.lookX = 0;               // accumulated look delta (pixels)
    this.lookY = 0;
    this.wheel = 0;
    this.locked = false;
    this.enabled = true;
    this.sensitivity = 1.0;
    this.invertY = false;
    this.touchMode = false;

    this.stick = { x: 0, y: 0, active: false };
    this._stickId = null;
    this._stickOrigin = { x: 0, y: 0 };
    this._lookId = null;
    this._lastLook = { x: 0, y: 0 };
    this._dragLook = false;

    this._onKeyDown = (e) => {
      if (!this.enabled) return;
      if (e.repeat) { if (SWALLOW.has(e.code)) e.preventDefault(); return; }
      const acts = this._codeToActions.get(e.code);
      if (acts) for (const a of acts) this._press(a);
      if (SWALLOW.has(e.code)) e.preventDefault();
    };
    this._onKeyUp = (e) => {
      const acts = this._codeToActions.get(e.code);
      if (acts) for (const a of acts) this._release(a);
      if (SWALLOW.has(e.code)) e.preventDefault();
    };
    this._onBlur = () => {
      for (const a of Array.from(this.held)) this._release(a);
      this.stick.x = this.stick.y = 0;
      this.stick.active = false;
    };
    this._onMouseDown = (e) => {
      if (!this.enabled) return;
      const acts = this._codeToActions.get('Mouse' + e.button);
      if (acts) for (const a of acts) this._press(a);
      if (e.button === 2) e.preventDefault();
      if (!this.locked && !this.touchMode) this._dragLook = true;
    };
    this._onMouseUp = (e) => {
      const acts = this._codeToActions.get('Mouse' + e.button);
      if (acts) for (const a of acts) this._release(a);
      this._dragLook = false;
    };
    this._onMouseMove = (e) => {
      if (!this.enabled) return;
      if (this.locked) {
        this.lookX += e.movementX || 0;
        this.lookY += e.movementY || 0;
      } else if (this._dragLook) {
        this.lookX += e.movementX || 0;
        this.lookY += e.movementY || 0;
      }
    };
    this._onWheel = (e) => {
      if (!this.enabled) return;
      this.wheel += Math.sign(e.deltaY);
      e.preventDefault();
    };
    this._onContext = (e) => e.preventDefault();
    this._onLockChange = () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (!this.locked && this.onLockLost) this.onLockLost();
    };

    window.addEventListener('keydown', this._onKeyDown, { passive: false });
    window.addEventListener('keyup', this._onKeyUp, { passive: false });
    window.addEventListener('blur', this._onBlur);
    canvas.addEventListener('mousedown', this._onMouseDown);
    window.addEventListener('mouseup', this._onMouseUp);
    window.addEventListener('mousemove', this._onMouseMove);
    canvas.addEventListener('wheel', this._onWheel, { passive: false });
    canvas.addEventListener('contextmenu', this._onContext);
    document.addEventListener('pointerlockchange', this._onLockChange);

    this._initTouch();
  }

  _rebuildMap() {
    this._codeToActions.clear();
    for (const [action, codes] of Object.entries(this.bindings)) {
      for (const c of codes) {
        let list = this._codeToActions.get(c);
        if (!list) { list = []; this._codeToActions.set(c, list); }
        list.push(action);
      }
    }
  }

  setBinding(action, code) {
    this.bindings[action] = [code];
    this._rebuildMap();
  }

  resetBindings() {
    this.bindings = JSON.parse(JSON.stringify(DEFAULT_BINDINGS));
    this._rebuildMap();
  }

  /** Human-readable key label for the HUD. */
  label(action) {
    const c = (this.bindings[action] || [])[0] || '';
    return c
      .replace('Key', '')
      .replace('Digit', '')
      .replace('Arrow', '')
      .replace('Mouse0', 'LMB')
      .replace('Mouse2', 'RMB')
      .replace('ShiftLeft', 'SHIFT')
      .replace('ShiftRight', 'SHIFT')
      .replace('ControlLeft', 'CTRL')
      .replace('Space', 'SPACE')
      .replace('Escape', 'ESC')
      .toUpperCase();
  }

  _press(a) { if (!this.held.has(a)) { this.held.add(a); this._pressed.add(a); } }
  _release(a) { if (this.held.delete(a)) this._released.add(a); }

  /** Called by on-screen buttons. */
  setUi(action, on) {
    if (on) {
      if (!this.uiHeld.has(action)) { this.uiHeld.add(action); this._pressed.add(action); }
    } else if (this.uiHeld.delete(action)) {
      this._released.add(action);
    }
  }

  down(a) { return this.held.has(a) || this.uiHeld.has(a); }
  pressed(a) { return this._pressed.has(a); }
  released(a) { return this._released.has(a); }

  /** Movement vector from WASD or the virtual stick, magnitude <= 1. */
  moveVector(out) {
    let x = 0, y = 0;
    if (this.down('right')) x += 1;
    if (this.down('left')) x -= 1;
    if (this.down('forward')) y += 1;
    if (this.down('back')) y -= 1;
    if (this.stick.active) { x += this.stick.x; y += this.stick.y; }
    const len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; }
    out.x = x;
    out.y = y;
    out.len = Math.min(1, len);
    return out;
  }

  /** Consumes accumulated look delta, returns radians. */
  takeLook(out) {
    const k = 0.0022 * this.sensitivity;
    out.yaw = -this.lookX * k;
    out.pitch = (this.invertY ? this.lookY : -this.lookY) * k;
    this.lookX = 0;
    this.lookY = 0;
    return out;
  }

  takeWheel() {
    const w = this.wheel;
    this.wheel = 0;
    return w;
  }

  endFrame() {
    this._pressed.clear();
    this._released.clear();
  }

  requestLock() {
    if (this.touchMode) return;
    if (document.pointerLockElement === this.canvas || !this.canvas.requestPointerLock) return;
    // Older browsers take no argument here, and some reject the promise when
    // the call is not tied to a gesture - neither case should break the game.
    try {
      const p = this.canvas.requestPointerLock({ unadjustedMovement: true });
      if (p && typeof p.catch === 'function') {
        p.catch(() => { try { this.canvas.requestPointerLock(); } catch { /* ignore */ } });
      }
    } catch {
      try { this.canvas.requestPointerLock(); } catch { /* pointer lock unavailable */ }
    }
  }

  releaseLock() {
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  // --- touch --------------------------------------------------------------

  _initTouch() {
    const canvas = this.canvas;
    const radius = 62;
    const onStart = (e) => {
      if (!this.enabled) return;
      this.touchMode = true;
      document.body.classList.add('touch');
      for (const t of e.changedTouches) {
        const leftHalf = t.clientX < window.innerWidth * 0.42;
        if (leftHalf && this._stickId === null) {
          this._stickId = t.identifier;
          this._stickOrigin.x = t.clientX;
          this._stickOrigin.y = t.clientY;
          this.stick.active = true;
          if (this.onStickStart) this.onStickStart(t.clientX, t.clientY);
        } else if (!leftHalf && this._lookId === null) {
          this._lookId = t.identifier;
          this._lastLook.x = t.clientX;
          this._lastLook.y = t.clientY;
        }
      }
      e.preventDefault();
    };
    const onMove = (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier === this._stickId) {
          let dx = t.clientX - this._stickOrigin.x;
          let dy = t.clientY - this._stickOrigin.y;
          const len = Math.hypot(dx, dy);
          if (len > radius) { dx = (dx / len) * radius; dy = (dy / len) * radius; }
          this.stick.x = dx / radius;
          this.stick.y = -dy / radius;
          if (this.onStickMove) this.onStickMove(dx, dy);
        } else if (t.identifier === this._lookId) {
          this.lookX += (t.clientX - this._lastLook.x) * 1.35;
          this.lookY += (t.clientY - this._lastLook.y) * 1.35;
          this._lastLook.x = t.clientX;
          this._lastLook.y = t.clientY;
        }
      }
      e.preventDefault();
    };
    const onEnd = (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier === this._stickId) {
          this._stickId = null;
          this.stick.active = false;
          this.stick.x = this.stick.y = 0;
          if (this.onStickEnd) this.onStickEnd();
        } else if (t.identifier === this._lookId) {
          this._lookId = null;
        }
      }
    };
    canvas.addEventListener('touchstart', onStart, { passive: false });
    canvas.addEventListener('touchmove', onMove, { passive: false });
    canvas.addEventListener('touchend', onEnd);
    canvas.addEventListener('touchcancel', onEnd);
  }

  /** Wires an on-screen button element to an action. */
  bindButton(el, action, opts = {}) {
    if (!el) return;
    const press = (e) => {
      e.preventDefault();
      this.setUi(action, true);
      el.classList.add('pressed');
      if (opts.tap) setTimeout(() => { this.setUi(action, false); el.classList.remove('pressed'); }, 60);
    };
    const release = (e) => {
      if (e) e.preventDefault();
      if (!opts.tap) { this.setUi(action, false); el.classList.remove('pressed'); }
    };
    el.addEventListener('pointerdown', press);
    el.addEventListener('pointerup', release);
    el.addEventListener('pointerleave', release);
    el.addEventListener('pointercancel', release);
  }
}
