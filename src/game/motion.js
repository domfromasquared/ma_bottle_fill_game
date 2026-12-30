// src/game/motion.js
// Zero-dependency motion foundation for premium/fluid feel. See MOTION_SPEC.md.
// Pure helpers + one shared rAF ticker. No game logic here.

/* ---------------- Reduced motion ---------------- */
const _rm =
  typeof matchMedia === "function"
    ? matchMedia("(prefers-reduced-motion: reduce)")
    : null;

export let REDUCED = !!(_rm && _rm.matches);
if (_rm) {
  const onChange = (e) => { REDUCED = !!e.matches; };
  if (_rm.addEventListener) _rm.addEventListener("change", onChange);
  else if (_rm.addListener) _rm.addListener(onChange); // Safari < 14
}
// Players can force it either way in Settings; null follows the system.
let _force = null, _haptics = true;
export function setReducedMotion(v) { _force = v; }
export function setHaptics(v) { _haptics = v; }
export function prefersReducedMotion() { return _force ?? REDUCED; }

/* ---------------- Scalar math ---------------- */
export const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;

export const easeOutQuart = (t) => 1 - Math.pow(1 - clamp01(t), 4);
export const easeInOutQuart = (t) => {
  t = clamp01(t);
  return t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2;
};
// Overshoot then settle. s controls overshoot amount (1.70158 ≈ +10%).
export const backOut = (t, s = 1.70158) => {
  t = clamp01(t) - 1;
  return t * t * ((s + 1) * t + s) + 1;
};

/* ---------------- Springs / smoothing ---------------- */
// Semi-implicit Euler spring for canvas-driven values (levels, slosh).
// Returns the next {value, velocity}. Call every frame with real dt (seconds).
export function springStep(cur, vel, target, opts = {}) {
  const stiffness = opts.stiffness ?? 180;
  const damping = opts.damping ?? 20;
  const mass = opts.mass ?? 1;
  const dt = Math.min(opts.dt ?? 1 / 60, 1 / 30); // clamp big frames
  const f = -stiffness * (cur - target);
  const d = -damping * vel;
  const a = (f + d) / mass;
  const nv = vel + a * dt;
  const nx = cur + nv * dt;
  return { value: nx, velocity: nv };
}

// Frame-rate independent exponential smoothing. lambda ~ higher = snappier.
export function damp(cur, target, lambda, dt) {
  return lerp(cur, target, 1 - Math.exp(-lambda * dt));
}

/* ---------------- Shared rAF ticker ---------------- */
// One loop for ALL continuous animation. Auto-stops when empty or tab hidden.
const _fns = new Set();
let _raf = 0;
let _last = 0;

function _loop(now) {
  const dt = _last ? Math.min((now - _last) / 1000, 1 / 30) : 1 / 60;
  _last = now;
  for (const fn of _fns) {
    try { fn(dt, now); } catch (e) { /* keep the loop alive */ }
  }
  _raf = _fns.size ? requestAnimationFrame(_loop) : 0;
  if (!_raf) _last = 0;
}

export const Ticker = {
  add(fn) {
    _fns.add(fn);
    if (!_raf && !(typeof document !== "undefined" && document.hidden)) {
      _last = 0;
      _raf = requestAnimationFrame(_loop);
    }
    return () => Ticker.remove(fn);
  },
  remove(fn) {
    _fns.delete(fn);
    if (!_fns.size && _raf) { cancelAnimationFrame(_raf); _raf = 0; _last = 0; }
  },
  get size() { return _fns.size; },
};

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (_raf) { cancelAnimationFrame(_raf); _raf = 0; _last = 0; }
    } else if (_fns.size && !_raf) {
      _last = 0;
      _raf = requestAnimationFrame(_loop);
    }
  });
}

/* ---------------- Misc ---------------- */
export function raf2() {
  return new Promise((res) =>
    requestAnimationFrame(() => requestAnimationFrame(res))
  );
}

// Guarded haptics — no-op when unsupported or reduced-motion.
export function vibrate(pattern) {
  if (!_haptics || prefersReducedMotion()) return;
  try {
    if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(pattern);
  } catch {}
}
