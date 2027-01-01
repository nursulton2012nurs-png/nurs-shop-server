// Verifies every DOM id and CSS selector the JS reaches for actually exists in
// index.html, and that every class the JS toggles is styled somewhere. Cheap
// insurance against a silent "null.textContent" in the browser.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'styles', 'hud.css'), 'utf8');

const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const classes = new Set();
for (const m of html.matchAll(/\bclass="([^"]+)"/g)) {
  for (const c of m[1].split(/\s+/)) if (c) classes.add(c);
}
const cssClasses = new Set([...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]));
// skip hex colours, which also start with '#'
const cssIds = new Set([...css.matchAll(/#([a-zA-Z][\w-]*)/g)]
  .map((m) => m[1])
  .filter((s) => !/^[0-9a-fA-F]{3,8}$/.test(s)));

let fails = 0;
const fail = (msg) => { fails++; console.log('  FAIL ' + msg); };

const sources = ['src/hud.js', 'src/main.js'].map((f) => ({
  file: f, text: fs.readFileSync(path.join(root, f), 'utf8')
}));

console.log(`index.html: ${ids.size} ids, ${classes.size} classes`);

// --- ids referenced from JS -------------------------------------------------
for (const { file, text } of sources) {
  const refs = new Set();
  for (const m of text.matchAll(/\$\('([^']+)'\)/g)) refs.add(m[1]);
  for (const m of text.matchAll(/getElementById\('([^']+)'\)/g)) refs.add(m[1]);
  for (const m of text.matchAll(/(?<![\w.])el\('([^']+)'\)/g)) refs.add(m[1]);
  for (const id of refs) {
    if (!ids.has(id)) fail(`${file}: getElementById('${id}') - no such id in index.html`);
  }
  console.log(`${file}: ${refs.size} id lookups checked`);

  // --- querySelector selectors ---------------------------------------------
  const sels = new Set();
  for (const m of text.matchAll(/querySelectorAll?\('([^']+)'\)/g)) sels.add(m[1]);
  for (const sel of sels) {
    for (const part of sel.split(/[\s,>]+/)) {
      if (!part) continue;
      // strip attribute selectors and pseudo classes
      const clean = part.replace(/\[[^\]]*\]/g, '').replace(/:[\w-]+(\([^)]*\))?/g, '');
      if (!clean) continue;
      if (clean.startsWith('#')) {
        const id = clean.slice(1).split('.')[0];
        if (!ids.has(id)) fail(`${file}: selector '${sel}' - unknown id #${id}`);
        for (const c of clean.split('.').slice(1)) {
          if (!classes.has(c)) fail(`${file}: selector '${sel}' - unknown class .${c}`);
        }
      } else if (clean.startsWith('.')) {
        for (const c of clean.slice(1).split('.')) {
          if (c && !classes.has(c)) fail(`${file}: selector '${sel}' - unknown class .${c}`);
        }
      }
    }
  }
  console.log(`${file}: ${sels.size} selectors checked`);
}

// --- classes the JS toggles should exist in the stylesheet -------------------
const toggled = new Set();
for (const { text } of sources) {
  for (const m of text.matchAll(/classList\.(?:add|toggle|remove)\('([^']+)'/g)) toggled.add(m[1]);
}
for (const c of toggled) {
  if (!cssClasses.has(c)) fail(`classList uses '.${c}' but hud.css never styles it`);
}
console.log(`${toggled.size} toggled classes checked against the stylesheet`);

// --- every id styled in css should exist (catches renames) -------------------
const ignoredCssIds = new Set(['loader-fill']);
for (const id of cssIds) {
  if (!ids.has(id) && !ignoredCssIds.has(id)) {
    console.log(`  note: hud.css styles #${id} which is not in index.html`);
  }
}

// --- the button map in main.js must line up with the HTML -------------------
const mainText = sources.find((s) => s.file === 'src/main.js').text;
for (const m of mainText.matchAll(/\['(btn-[\w-]+)',\s*'(\w+)'/g)) {
  if (!ids.has(m[1])) fail(`main.js binds '${m[1]}' which is not in index.html`);
}

// --- css must not reference undefined variables -----------------------------
const declaredVars = new Set([...css.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]));
for (const m of css.matchAll(/var\(--([\w-]+)/g)) {
  if (!declaredVars.has(m[1])) fail(`hud.css uses var(--${m[1]}) which is never declared`);
}
console.log(`${declaredVars.size} css variables declared`);

// --- module graph: every import must resolve --------------------------------
const srcDir = path.join(root, 'src');
for (const f of fs.readdirSync(srcDir)) {
  if (!f.endsWith('.js')) continue;
  const text = fs.readFileSync(path.join(srcDir, f), 'utf8');
  for (const m of text.matchAll(/from\s+'(\.\/[^']+)'/g)) {
    const target = path.join(srcDir, m[1]);
    if (!fs.existsSync(target)) fail(`src/${f} imports '${m[1]}' which does not exist`);
  }
}
// index.html script tag
for (const m of html.matchAll(/src="([^"]+\.js)"/g)) {
  if (!fs.existsSync(path.join(root, m[1]))) fail(`index.html loads '${m[1]}' which does not exist`);
}
for (const m of html.matchAll(/href="([^"]+\.css)"/g)) {
  if (!fs.existsSync(path.join(root, m[1]))) fail(`index.html loads '${m[1]}' which does not exist`);
}

console.log(fails === 0 ? '\nDOM WIRING OK' : `\n${fails} DOM PROBLEM(S)`);
process.exit(fails === 0 ? 0 : 1);
