# Premium Motion Spec — The Marketing Alchemist

Goal: make the game feel like a **high-end mobile game** — fluid, tactile, alive — without
rewriting the engine. All work stays inside the existing **canvas liquid renderer + CSS**,
**zero new dependencies**, hand-rolled spring math.

The north star of premium game motion: **spring physics with overshoot + settle**,
**anticipation & follow-through** (squash/stretch), a **physically visible pour**, and a
**real win celebration** — all driven by one shared motion system, not per-element magic numbers.

---

## 0. Motion design tokens

Single source of truth. CSS custom props live in `:root` (`assets/styles.css`); JS mirrors in
`src/game/motion.js` so canvas code can read the same values.

### Durations
| Token | ms | Use |
|---|---|---|
| `--dur-instant` | 90 | press / tap-down feedback |
| `--dur-fast` | 180 | select ramp, hover, glow |
| `--dur-base` | 320 | most UI transitions |
| `--dur-slow` | 460 | panel / DM entrance |
| pour choreography | ~760 | full pour sequence (JS-timed) |

### Easings
| Token | Curve | Feel |
|---|---|---|
| `--ease-out-quart` | `cubic-bezier(.25,1,.5,1)` | decel; elements arriving |
| `--ease-in-out-quart` | `cubic-bezier(.76,0,.24,1)` | symmetric moves |
| `--ease-back-out` | `cubic-bezier(.34,1.56,.64,1)` | **overshoot + settle — the "juice" curve** |
| `--ease-back-in-out` | `cubic-bezier(.68,-0.55,.27,1.55)` | anticipation + overshoot |

Rule: anything that **appears, selects, lands, or completes** uses `--ease-back-out`.
Continuous/looping motion (idle wave) uses raw sine, not CSS easing.

---

## 1. `src/game/motion.js` (new module)

Zero-dep helpers, all pure:

- `REDUCED` — live boolean from `matchMedia('(prefers-reduced-motion: reduce)')` (updates on change).
- `prefersReducedMotion()` → boolean.
- `springStep(cur, vel, target, {stiffness=180, damping=20, mass=1, dt})` → `{value, velocity}`
  semi-implicit Euler integrator; used for canvas-driven values (liquid level settle, slosh).
- `damp(cur, target, lambda, dt)` → exponential smoothing (cheap follow).
- `clamp01`, `lerp`, `easeOutQuart(t)`, `easeInOutQuart(t)`, `backOut(t, s=1.70158)` — scalar easings for canvas tweens.
- `Ticker` — one shared rAF loop. `Ticker.add(fn)` / `Ticker.remove(fn)`; auto-stops when empty
  and on `document.hidden`. **All continuous animation shares this one loop.**
- `raf2()` → `requestAnimationFrame(()=>requestAnimationFrame(...))` promise helper.
- `vibrate(pattern)` — guarded `navigator.vibrate` (no-op if unsupported or REDUCED).

---

## 2. Interaction specs

### 2.1 Bottle select — **lift** (`Selection & press`)
- Trigger: bottle becomes `state.selected`.
- `.bottle` gets `transition: transform var(--dur-fast) var(--ease-back-out), box-shadow …`.
- `.bottle.selected`: `transform: translateY(-10px) scale(1.03)` + existing glow (glow now ramps, not snaps).
- Idle bob while selected: `animation: idleBob 2.4s ease-in-out infinite` — ±3px translateY, ultra-subtle.
- **Conflict guard:** the pour animates `transform` via WAAPI on the same element. Before a pour starts,
  the source bottle's `.selected` class (and its transform/bob) **must be removed** so CSS and WAAPI don't fight.

### 2.2 Bottle press — **squash** (`Selection & press`)
- `.bottle.pressed`: `transform: scale(.96)`, `transition-duration: var(--dur-instant)`; springs back on release.

### 2.3 Level entrance — **staggered pop-in** (`Selection & press`)
- In `render()`, each bottle starts `opacity:0; transform: translateY(14px) scale(.9)` and animates to rest
  with `--ease-back-out`, **staggered ~40ms per bottle** (WAAPI, so it never conflicts with the canvas).
- REDUCED: appear instantly.

### 2.4 The pour — **hero interaction** (`The pour`)
Replaces the current "fling whole bottle over + teleport liquid" (`animateTransferThenPour` +
post-hoc `applyPourState` snap). New choreography, ~760ms, driven by `Ticker`:

1. **Anticipation (0–110ms):** source lifts ~8px, rotates a few degrees *away* from target (wind-up),
   subtle vertical stretch.
2. **Lean (110–300ms):** source translates toward the destination lip and tilts to pour angle
   (`--ease-out-quart`); liquid tilts via existing `bottleTiltRad`.
3. **Flow (300–640ms):** a **liquid stream/arc** is drawn in the `#pourFX` canvas from source lip → destination,
   colored by the moved element. Simultaneously `pourProgress` 0→1 drives:
   - source visible fill = `len − amount·progress`
   - destination visible fill = `len₀ + amount·progress`
   `drawBottleLiquid` renders **fractional** top cells (see §3). Droplets spawn along the stream.
4. **Landing:** at the destination surface, spawn a splash ripple + 2–4 droplet particles; the destination
   liquid **overshoots ~6px and settles** (spring). Haptic tick.
5. **Return (640–760ms):** source un-tilts / returns to rest with slight overshoot.
6. **Commit:** real state mutates (`b.push(a.pop())`), then solve/deadlock checks run.

REDUCED: skip fling/stream/particles; crossfade levels over ~160ms, then commit.

### 2.5 Living liquid — **idle life** (`Living liquid & UI`)
- **Meniscus:** topmost segment surface draws a shallow curved top (quadratic), not a flat `fillRect`.
- **Idle wave:** shared-`Ticker` sine on surface y; per-bottle phase offset; low amplitude at rest,
  **boosted right after a pour/land**, decaying via `damp`. Bottles settle to static and drop out of the redraw set.
- **Tilt slosh:** surface angle lags bottle tilt (spring), so liquid feels weighty.
- Only "alive" bottles (selected, sloshing, pouring) redraw per frame — dirty-flag set.

### 2.6 Win celebration (`Win celebration`)
- **Per-bottle completion (mid-level too):** when any bottle first becomes full + single-color, it does a
  **pop** (scale bounce, WAAPI) + **sparkle ring** via `.bottleHalo` + a cork/seal settle. Haptic tick.
- **Level solved:** hold the immediate `nextLevel()`; instead run ~800ms celebration —
  **particle burst** from solved bottles in `#pourFX` (colored by palette, gravity + fade), a screen shimmer,
  DM reaction beat — **then** advance. Success haptic pattern.
- REDUCED: single quick glow + toast, then advance.

### 2.7 Feedback polish (`Living liquid & UI`)
- **Toast:** slide-up + scale + fade in with `--ease-back-out` (~260ms), auto-out. (Currently opacity-only.)
- **DM panel:** `--dm-slide-ms` 1650ms → **460ms**, easing to `--ease-back-out`, add scale+fade combo.
- **Invalid wiggle:** keep, but retime to the shared token system.

---

## 3. `drawBottleLiquid` changes (fractional fill)

Add support for a **float visible-fill count** per bottle so levels can interpolate:
- New module arrays: `bottleFillFx[i]` (float, default = `b.length`) and `bottleWave[i]` `{amp, phase}`.
- Render integer cells up to `floor(fill)`, then the fractional top cell at partial height.
- Surface of the top cell = meniscus curve + idle/slosh wave offset.
- At rest, `bottleFillFx[i] === b.length` and amp≈0 → identical to today's output (safe no-op default).

---

## 4. Phases & file touchpoints

| Phase | What | Files |
|---|---|---|
| 0 | Motion tokens + `motion.js` (`Ticker`, spring, easings, reduced-motion, vibrate) | `motion.js` (new), `styles.css` `:root` |
| 1 | Tactile bottles: select-lift, press-squash, idle bob, staggered entrance | `styles.css`, `app.js` `render()` |
| 2 | Hero pour: stream, real-time levels, splash, settle, commit-after | `app.js` (`animateTransferThenPour`, `applyPourState`, `drawBottleLiquid`) |
| 3 | Living liquid: meniscus, idle wave, tilt slosh, shared ticker | `app.js` (`drawBottleLiquid`, new tick) |
| 4 | Win: per-bottle pop + sparkle, level-complete particle burst, DM beat, haptics | `app.js`, `styles.css` |
| 5 | Toast/DM/menu polish + full reduced-motion + perf pass (60fps mid-mobile) | `styles.css`, `app.js` |

---

## 5. Acceptance criteria
- Selecting a bottle **lifts** it with overshoot; pressing **squashes**; both ramp (no hard cuts).
- The pour shows a **visible stream** and the source/destination **levels move in real time**; liquid **settles** on landing.
- Bottles have **subtle idle life** at rest; motion never looks frozen.
- Solving a level triggers a **celebration** before advancing; completing a bottle mid-level **pops**.
- `prefers-reduced-motion: reduce` disables sloshing/particles/fling and keeps the game fully playable.
- Sustained **60fps** on mid-tier mobile; no `node --check` errors; no console errors in the preview.
- Existing gameplay logic, telemetry, and solve/deadlock behavior unchanged.

---

## 6. Non-goals (targeted-juice guardrails)
- No real fluid/SPH simulation, no WebGL, no physics engine, no animation library.
- Don't touch game rules, level generation, BANK inference, or server code.
- Keep the canvas-per-bottle architecture; enhance, don't replace.
