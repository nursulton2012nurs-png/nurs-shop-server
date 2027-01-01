# FIRESTORM — Battle Royale

A complete 3D battle-royale shooter that runs in the browser off a local server.
Mobile-shooter interface (stick bottom-left, fire cluster bottom-right, minimap
and kill feed top-right), 24 players, shrinking safe zone, loot, gloo walls,
air drops, plane deploy and skydive.

**Zero dependencies.** No engine, no npm packages, no CDN, no model or sound
files. The renderer, physics, AI, audio and UI are all in this repo, so it works
offline forever and cannot break because a package changed.

---

## Run it

```bash
npm start                 # http://localhost:8080
```

or without npm:

```bash
node server.js            # optional: node server.js 3000
python -m http.server 8080
```

Then open **http://localhost:8080** and press **START MATCH**.

The server also prints a LAN address — open that on your phone on the same
Wi-Fi and the game switches to touch controls automatically (virtual stick +
on-screen buttons).

Requires a browser with WebGL (any browser from the last decade) and Node 16+
for the server.

---

## Controls

| Keys | Action |
|---|---|
| `W` `A` `S` `D` | Move |
| `SHIFT` | Sprint |
| `SPACE` | Jump — also **jump out of the plane**, and stand up from crouch/prone |
| `C` | Crouch (tighter aim, lower profile) |
| `Z` | Prone |
| Mouse | Look (click the view once to capture the mouse) |
| `LMB` | Fire — hold for automatic weapons, and it auto-reloads when dry |
| `RMB` | Aim / scope (snipers and DMRs go to a scoped view) |
| `R` | Reload |
| `F` | Pick up the highlighted item |
| `1` `2` `3` | Primary / secondary / melee |
| `Q` or mouse wheel | Cycle weapon |
| `G` | Throw grenade |
| `V` | Deploy gloo wall |
| `H` | Heal (med kit, then bandage, then mushroom for EP) |
| `M` | Full map |
| `TAB` | Standings (hold) |
| `ESC` | Pause / close the map |

Every on-screen button works too, and shows its key, so the touch layout and the
keyboard drive exactly the same code.

---

## How a match plays

1. **Deploy** — a plane crosses the island. Press `SPACE` when you like your
   drop, steer the freefall with `WASD`, the chute opens automatically.
2. **Loot** — you land with a machete only. So does everyone else. Guns, ammo,
   vests, helmets, med kits, grenades and gloo walls are on the ground and
   inside buildings; rarity shows as a coloured beam.
3. **Fight** — 200 HP, EP that converts to health over time, armour that cuts
   damage by 10/20/30 %, head shots that multiply it. Nine named towns give
   different fights: the Clock Tower's four floors, Iron Factory's catwalk,
   Cape Port's container maze, Hangar 7's runway, Mill Rock's silo gantry.
4. **Zone** — nine phases, each waiting then contracting, burning anyone left
   outside for progressively more damage. Air drops land inside the new circle
   every other phase with tier-3 loot.
5. **Result** — last player standing wins. Your rank, kills, damage, accuracy,
   head shots and survival time are on the result screen.

Bots deploy with nothing, loot, rotate with the circle, take cover, strafe,
reload in cover, heal when hurt, gloo-wall to break contact, grenade you out of
cover, and fight each other whether or not you are watching. The difficulty
slider scales their reaction time, accuracy, view range and burst discipline.

---

## Settings

Callsign, number of opponents (5–49), difficulty, map seed, mouse sensitivity,
field of view, graphics preset (resolution scale + view distance), volume,
invert-Y, and a performance readout. Everything is saved to `localStorage`.

Type anything in the **map seed** box for a different island — the same seed
always regenerates exactly the same map. Leave it blank for a random one.

---

## Project layout

```
index.html          markup for the HUD, menu and overlays
styles/hud.css      all styling (scales from one root font-size)
server.js           dependency-free static server
src/
  main.js           boot, settings, menu wiring, frame loop
  game.js           match flow, camera, and the single shot-resolution path
  world.js          procedural island: towns, roads, colliders, loot spots
  geometry.js       mesh builders (every shape in the game)
  renderer.js       WebGL renderer: 3 shader programs, frustum culling
  entity.js         Character: movement, stances, collision, inventory, damage
  bot.js            bot AI (uses only the Character API the player uses)
  weapons.js        weapon/throwable/utility data + procedural weapon models
  loot.js           ground loot, death drops, air drops
  zone.js           shrinking safe zone
  hud.js            all DOM updates, minimap, scoreboard, results
  minimap.js        canvas-2D map rendering (shared by minimap and full map)
  input.js          keyboard, mouse, pointer lock, touch, action mapping
  audio.js          Web Audio synthesis for every sound effect
  math.js           vec3 / mat4 / ray casts / seeded RNG
tools/              the test suite (see below)
```

Some deliberate choices worth knowing:

- **Buildings only rotate in 90° steps**, so an axis-aligned box is always an
  exact fit for its collider. Bullets can never pass through a wall that looks
  solid.
- **Static geometry is bucketed into 64 m chunks** and frustum-culled, and
  colliders live in a uniform grid, so both rendering and ray casts stay cheap
  (a full island ray cast is ~3 µs).
- **Bots call the same `Character` methods the player does.** They cannot see
  through walls, shoot faster than the weapon allows, or heal for free.
- **One shot-resolution path** (`Game.characterFire`) for players and bots, so
  weapon behaviour cannot drift between them.

---

## Tests

There is no browser in the build loop, so the game is testable headlessly: a
stub WebGL context and a small DOM implementation let the real modules run under
Node — including the HUD, driven against the real `index.html`.

```bash
npm test              # all 8 suites, ~35s
npm run test:verbose  # with full output
npm run test:sim      # play complete matches and print the alive-count curve
npm run test:balance  # match pacing and whether bot skill matters
npm run test:diag     # how fast bots arm up, get stuck, or die to the zone
```

| Suite | What it protects |
|---|---|
| geometry | every generated triangle's winding matches its normal (a mesh wound the wrong way is invisible under back-face culling) |
| world | island builds deterministically, ray casts terminate, no spawn or loot inside geometry |
| dom | every id and selector the JS touches exists in the markup, every toggled class is styled |
| combat | hit zones, armour, range falloff, spread, cover, gloo walls, zone burn |
| hud | a full match of HUD updates against the real markup, with leak checks on the pools |
| app | boots `main.js`, clicks the menu, sends real key and mouse events, plays to the result screen and replays |
| simulation | complete matches with the render path live; checks pacing, stuck bots and non-finite state |
| balance | match length, and that bot skill actually changes combat output |

Bugs these caught during development, for the record: every cylinder and sphere
was wound backwards (all trees, heads, limbs and gun barrels would have been
invisible); bots stopped 2.2 m from loot but needed 1.9 m to pick it up, so 17
of 23 never found a weapon; the safe-zone burn rounded 0.016 damage up to 1 per
frame (60 dps instead of 1); shots were fired with the bloom they had not
created yet, costing snipers 10–20× their accuracy; the plane's bounds check
fired at take-off and force-jumped you instantly.

---

## About the original

This is an original game built from scratch, inspired by the layout and feel of
mobile battle royales like Free Fire. It contains none of their assets, code,
characters, maps or names — the art is generated by the code in `geometry.js`,
the sound by `audio.js`, and the map by `world.js`. Weapon names are generic
class names.
