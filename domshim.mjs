// A very small DOM implementation - just enough to run hud.js against the real
// index.html under Node. It parses the actual markup, so a renamed id or a
// missing element fails here exactly like it would in a browser.

const VOID = new Set(['meta', 'link', 'br', 'hr', 'img', 'input', 'source', 'area', 'base', 'col']);

class ClassList {
  constructor(el) { this.el = el; this.set = new Set(); }
  add(...cs) { for (const c of cs) if (c) this.set.add(c); }
  remove(...cs) { for (const c of cs) this.set.delete(c); }
  contains(c) { return this.set.has(c); }
  toggle(c, force) {
    const want = force === undefined ? !this.set.has(c) : !!force;
    if (want) this.set.add(c); else this.set.delete(c);
    return want;
  }
  get value() { return [...this.set].join(' '); }
}

class TextNode {
  constructor(text) { this.nodeType = 3; this.text = text; this.parentNode = null; }
  get textContent() { return this.text; }
  set textContent(v) { this.text = String(v); }
  remove() {
    if (this.parentNode) {
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    }
  }
}

function ctx2d() {
  const target = {
    canvas: null, font: '', textAlign: '', fillStyle: '', strokeStyle: '',
    lineWidth: 1, lineCap: '', globalAlpha: 1, globalCompositeOperation: '',
    imageSmoothingEnabled: true,
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 10 }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    setTransform: () => {}
  };
  return new Proxy(target, {
    get(t, k) {
      if (k in t) return t[k];
      return () => {};
    },
    set(t, k, v) { t[k] = v; return true; }
  });
}

let uid = 1;

class Element {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.tag = String(tag).toLowerCase();
    this.nodeType = 1;
    this.doc = doc;
    this.uid = uid++;
    this.attrs = {};
    this.children = [];
    this.parentNode = null;
    this.classList = new ClassList(this);
    this.style = {};
    this.dataset = {};
    this._innerHTML = null;
    this._listeners = {};
    this.value = '';
    this.checked = false;
    this.width = 300;
    this.height = 150;
    this.clientWidth = 1280;
    this.clientHeight = 720;
    this.offsetWidth = 100;
    this._ctx = null;
  }

  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === 'id') { this.id = v; this.doc._byId.set(v, this); }
    if (k === 'class') { this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean)); }
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (m, c) => c.toUpperCase())] = String(v);
    if (k === 'value') this.value = String(v);
  }

  getAttribute(k) { return this.attrs[k]; }

  get className() { return this.classList.value; }
  set className(v) { this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean)); }

  get firstChild() { return this.children[0] || null; }
  get childNodes() { return this.children; }

  appendChild(node) {
    node.parentNode = this;
    this.children.push(node);
    this._innerHTML = null;
    return node;
  }

  remove() {
    if (this.parentNode) {
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      this.parentNode._innerHTML = null;
      this.parentNode = null;
    }
  }

  addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
  removeEventListener() {}
  dispatch(type, ev = {}) {
    for (const fn of this._listeners[type] || []) fn({ preventDefault() {}, ...ev });
  }
  click() { this.dispatch('click'); }
  focus() {}
  requestPointerLock() {}

  getContext(kind) {
    if (!this._ctx) {
      this._ctx = ctx2d();
      this._ctx.canvas = this;
      if (kind !== '2d') this._ctx.__gl = true;
    }
    return this._ctx;
  }

  get textContent() {
    let s = '';
    for (const c of this.children) s += c.textContent;
    return s;
  }

  set textContent(v) {
    this.children.length = 0;
    this._innerHTML = null;
    if (v !== '' && v !== null && v !== undefined) this.appendChild(new TextNode(String(v)));
  }

  get innerHTML() {
    if (this._innerHTML !== null) return this._innerHTML;
    return this.children.map(serialize).join('');
  }

  set innerHTML(html) {
    this.children.length = 0;
    parseInto(String(html), this, this.doc);
    this._innerHTML = String(html);
  }

  matches(sel) {
    const s = sel.trim();
    if (!s) return false;
    const m = /^([a-zA-Z][\w-]*)?((?:[.#][\w-]+)*)$/.exec(s);
    if (!m) return false;
    if (m[1] && this.tag !== m[1].toLowerCase()) return false;
    for (const part of m[2].match(/[.#][\w-]+/g) || []) {
      if (part[0] === '#') { if (this.id !== part.slice(1)) return false; }
      else if (!this.classList.contains(part.slice(1))) return false;
    }
    return true;
  }

  _walk(fn) {
    for (const c of this.children) {
      if (c.nodeType !== 1) continue;
      fn(c);
      c._walk(fn);
    }
  }

  querySelectorAll(sel) {
    const groups = sel.split(',').map((s) => s.trim()).filter(Boolean);
    const out = [];
    for (const g of groups) {
      const parts = g.split(/\s+/);
      const last = parts[parts.length - 1];
      this._walk((el) => {
        if (!el.matches(last)) return;
        // verify ancestors match the earlier parts, in order
        let idx = parts.length - 2;
        let node = el.parentNode;
        while (idx >= 0 && node) {
          if (node.nodeType === 1 && node.matches(parts[idx])) idx--;
          node = node.parentNode;
        }
        if (idx < 0 && !out.includes(el)) out.push(el);
      });
    }
    return out;
  }

  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function serialize(node) {
  if (node.nodeType === 3) return node.text;
  const attrs = Object.entries(node.attrs)
    .map(([k, v]) => ` ${k}="${v}"`).join('');
  const cls = node.classList.value;
  const clsAttr = cls && !node.attrs.class ? ` class="${cls}"` : '';
  const inner = node.children.map(serialize).join('');
  return `<${node.tag}${attrs}${clsAttr}>${inner}</${node.tag}>`;
}

const TOKEN = new RegExp([
  '<!--[\\s\\S]*?-->',
  '<!DOCTYPE[^>]*>',
  '<\\/([a-zA-Z][\\w-]*)\\s*>',
  '<([a-zA-Z][\\w-]*)((?:\\s+[^\\s=>/]+(?:\\s*=\\s*(?:"[^"]*"|\'[^\']*\'|[^\\s>]+))?)*)\\s*(\\/?)>',
  '[^<]+'
].join('|'), 'g');

const ATTR = /([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function parseInto(html, root, doc) {
  const stack = [root];
  TOKEN.lastIndex = 0;
  let m;
  while ((m = TOKEN.exec(html)) !== null) {
    const raw = m[0];
    if (raw.startsWith('<!--') || raw.startsWith('<!DOCTYPE')) continue;
    const parent = stack[stack.length - 1];
    if (m[1]) {
      // closing tag
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === m[1].toLowerCase()) { stack.length = i; break; }
      }
      continue;
    }
    if (m[2]) {
      const el = new Element(m[2], doc);
      if (m[3]) {
        ATTR.lastIndex = 0;
        let a;
        while ((a = ATTR.exec(m[3])) !== null) {
          if (!a[1]) continue;
          el.setAttribute(a[1], a[2] ?? a[3] ?? a[4] ?? '');
        }
      }
      parent.appendChild(el);
      const selfClose = m[4] === '/' || VOID.has(el.tag);
      if (!selfClose) stack.push(el);
      continue;
    }
    if (raw.trim()) parent.appendChild(new TextNode(raw));
  }
  return root;
}

export function installDomFromHtml(html) {
  const doc = { _byId: new Map() };
  const root = new Element('html', doc);
  parseInto(html, root, doc);
  const body = root.querySelector('body') || root;

  doc.documentElement = root;
  doc.body = body;
  doc.pointerLockElement = null;
  doc.getElementById = (id) => doc._byId.get(id) || null;
  doc.querySelector = (s) => root.querySelector(s);
  doc.querySelectorAll = (s) => root.querySelectorAll(s);
  doc.createElement = (tag) => new Element(tag, doc);
  doc.createTextNode = (t) => new TextNode(t);
  const docListeners = {};
  doc.addEventListener = (t, f) => { (docListeners[t] = docListeners[t] || []).push(f); };
  doc.removeEventListener = () => {};
  doc.dispatch = (type, ev = {}) => {
    for (const fn of docListeners[type] || []) fn({ preventDefault() {}, ...ev });
  };
  doc.exitPointerLock = () => {};
  body.classList = body.classList || new ClassList(body);

  const winListeners = {};
  const win = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: (t, f) => { (winListeners[t] = winListeners[t] || []).push(f); },
    removeEventListener: () => {},
    listeners: winListeners,
    /** Fires a synthetic window event, so tests can send real key presses. */
    dispatch: (type, ev = {}) => {
      for (const fn of winListeners[type] || []) fn({ preventDefault() {}, repeat: false, ...ev });
    },
    document: doc,
    AudioContext: undefined,
    webkitAudioContext: undefined,
    requestAnimationFrame: (fn) => setTimeout(() => fn(performance.now()), 0),
    localStorage: {
      _m: new Map(),
      getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
      setItem(k, v) { this._m.set(k, String(v)); },
      removeItem(k) { this._m.delete(k); }
    }
  };
  global.window = win;
  global.document = doc;
  global.localStorage = win.localStorage;
  global.requestAnimationFrame = win.requestAnimationFrame;
  return { doc, window: win, body };
}
