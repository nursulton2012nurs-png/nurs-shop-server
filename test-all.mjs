// Runs the whole test suite and prints a summary.  node tools/test-all.mjs
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));

const SUITE = [
  ['geometry  ', 'test-geometry.mjs', [], 'triangle winding for every generated mesh'],
  ['world     ', 'test-world.mjs', [], 'island build, ray casts, spawn and loot validity'],
  ['dom       ', 'test-dom.mjs', [], 'every id/selector the JS uses exists in the markup'],
  ['combat    ', 'test-combat.mjs', [], 'hit zones, armour, falloff, cover, zone burn'],
  ['hud       ', 'test-hud.mjs', [], 'HUD driven against the real markup for a full match'],
  ['app       ', 'test-app.mjs', [], 'boot, menu, keyboard/mouse, overlays, replay'],
  ['edge cases', 'test-edge.mjs', [], '50-player lobby, 2-player lobby, victory path'],
  ['simulation', 'test-sim.mjs', ['2', '23'], 'complete matches with the render path live'],
  ['balance   ', 'test-balance.mjs', ['8'], 'match pacing and whether skill matters']
];

const verbose = process.argv.includes('-v');
let failed = 0;
const t0 = Date.now();

for (const [name, file, args, desc] of SUITE) {
  const started = Date.now();
  const res = spawnSync(process.execPath, [path.join(dir, file), ...args], {
    encoding: 'utf8', stdio: verbose ? 'inherit' : 'pipe'
  });
  const ms = Date.now() - started;
  const ok = res.status === 0;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${String(ms).padStart(6)}ms   ${desc}`);
  if (!ok && !verbose) {
    const out = ((res.stdout || '') + (res.stderr || '')).trim().split('\n');
    for (const line of out.slice(-16)) console.log('        ' + line);
  }
}

console.log('-'.repeat(72));
console.log(failed === 0
  ? `all ${SUITE.length} suites passed in ${((Date.now() - t0) / 1000).toFixed(1)}s`
  : `${failed} of ${SUITE.length} suites FAILED`);
process.exit(failed === 0 ? 0 : 1);
