// src/core/levels.js
// Deterministic level construction: (runSeed, level) → a fully specified trial that has
// been solved by the machine before the player ever sees it. Same inputs, same board,
// so replays from the map are honest.

import { ELEMENTS, THESES } from "../../element_schema.js";
import { makeRng, hashSeed } from "../utils/rng.js";
import { applyPour, cloneBoard, tickIdle, isComplete, COLLAPSE_AFTER } from "./rules.js";
import { solve } from "./solver.js";

// When each law of the lab wakes up. Chapter openings line up with these.
export const UNLOCK = { veil: 6, instability: 11, keystone: 16, reaction: 21 };

/* ---------------- Colour separation ----------------
   The canon table has four oranges and four greens. Colours stay canon; what we control
   is which ones share a board, so we pick elements by perceptual (OKLab) distance. */
const _lab = {};
function oklab(sym) {
  if (_lab[sym]) return _lab[sym];
  const n = parseInt(ELEMENTS[sym].color.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
    v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0515 * b);
  const m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * b);
  const s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.6300 * b);
  return (_lab[sym] = [
    0.2105 * l + 0.7936 * m - 0.0041 * s,
    1.978 * l - 2.4286 * m + 0.4506 * s,
    0.0259 * l + 0.7828 * m - 0.8087 * s,
  ]);
}
export function colourDistance(a, b) {
  const p = oklab(a), q = oklab(b);
  return Math.hypot((p[0] - q[0]) * 0.8, (p[1] - q[1]) * 1.6, (p[2] - q[2]) * 1.6);
}

export function chooseElements(thesisKey, count, rng) {
  const t = THESES[thesisKey];
  const banned = new Set(t?.must_exclude || []);
  const chosen = (t?.must_include || []).slice(0, count);
  while (chosen.length < count) {
    const pool = Object.keys(ELEMENTS)
      .filter((s) => !banned.has(s) && !chosen.includes(s))
      .map((s) => ({ s, d: Math.min(9, ...chosen.map((c) => colourDistance(s, c))) }))
      .sort((a, b) => b.d - a.d);
    // Anything comfortably distinct is fair game; otherwise take the most distinct left.
    const clear = pool.filter((p) => p.d > 0.3);
    chosen.push((clear.length ? rng.pick(clear) : pool[0]).s);
  }
  return chosen;
}

/* ---------------- Difficulty curve ---------------- */
// A sawtooth: each chapter climbs to a peak on its fifth trial, then the next opens softer.
const COLOURS = [2, 3, 3, 4, 4, 4, 4, 5, 5, 6, 5, 5, 6, 6, 7, 6, 6, 6, 7, 7, 6, 7, 7, 7, 8, 7, 7, 8, 8, 9];
export function levelShape(level, rng) {
  const i = level - 1;
  const deep = level > 30;
  const step = i % 5;
  const colours = deep ? 7 + Math.min(2, Math.floor(step / 2)) : COLOURS[i];
  const chance = (p) => rng.f() < p;
  const s = { colours, cap: 4, empties: level === 1 ? 1 : 2, veiled: 0, corked: 0, reaction: false, instability: level >= UNLOCK.instability, boss: step === 4 };
  if (deep && chance(0.25)) { s.cap = 5; s.colours = Math.min(s.colours, 7); }
  if (level >= UNLOCK.veil) {
    if (level < 11) s.veiled = [1, 0, 2, 1, 2][step];
    else if (chance(0.5) || s.boss) s.veiled = 1 + rng.int(0, Math.min(3, Math.floor(level / 10)));
  }
  if (level >= UNLOCK.keystone) {
    if (level < 21) s.corked = [1, 1, 0, 1, 2][step];
    else if (chance(0.45) || s.boss) s.corked = 1 + (chance(0.35) ? 1 : 0);
  }
  if (level >= UNLOCK.reaction) s.reaction = level < 26 ? step !== 2 : chance(0.5) || s.boss;
  return s;
}

const THESIS_KEYS = Object.keys(THESES);
export function thesisFor(runSeed, level) {
  // A seeded rotation: you meet all five arguments before any repeats.
  const block = Math.floor((level - 1) / THESIS_KEYS.length);
  const rng = makeRng(hashSeed(runSeed, 3131, block));
  const order = THESIS_KEYS.slice();
  for (let i = order.length - 1; i > 0; i--) { const j = rng.int(0, i); [order[i], order[j]] = [order[j], order[i]]; }
  return order[(level - 1) % order.length];
}

const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, v | 0));

/* ---------------- Construction ---------------- */
export function buildLevel(runSeed, level, mod = null) {
  const shapeRng = makeRng(hashSeed(runSeed, 4242, level));
  const shape = levelShape(level, shapeRng);
  if (mod) {
    shape.colours = clampInt(shape.colours + (mod.colorsDelta || 0), 2, 9);
    shape.cap = clampInt(shape.cap + (mod.capacityDelta || 0), 4, 5);
    shape.empties = clampInt(shape.empties + (mod.emptyBottlesDelta || 0), 1, 3);
    shape.corked = clampInt(shape.corked + (mod.corkedBottlesDelta ?? mod.lockedBottlesDelta ?? 0), 0, 2);
    shape.veiled = clampInt(shape.veiled + (mod.sealedUnknownBottlesDelta || 0), 0, 4);
  }
  const thesisKey = thesisFor(runSeed, level);
  const elements = chooseElements(thesisKey, shape.colours, shapeRng);

  for (let attempt = 0; attempt < 60; attempt++) {
    // If a shape keeps refusing to yield a winnable board, ease it rather than ship it.
    if (attempt === 24) shape.corked = 0;
    if (attempt === 40) shape.empties = Math.max(2, shape.empties + 1);
    const spec = tryBoard(runSeed, level, attempt, shape, elements);
    if (spec) return { level, thesisKey, elements, shape, ...spec };
  }
  throw new Error(`No winnable board for level ${level}`);
}

function tryBoard(runSeed, level, attempt, shape, elements) {
  const rng = makeRng(hashSeed(runSeed, 9898, level, attempt));
  const { colours, cap, empties } = shape;
  const pool = [];
  for (let c = 0; c < colours; c++) for (let i = 0; i < cap; i++) pool.push(c);
  for (let i = pool.length - 1; i > 0; i--) { const j = rng.int(0, i); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const bottles = [];
  for (let b = 0; b < colours; b++) bottles.push(pool.slice(b * cap, b * cap + cap));
  if (bottles.some((b) => isComplete(b, cap))) return null; // nothing pre-solved
  for (let e = 0; e < empties; e++) bottles.push([]);

  const locked = bottles.map(() => false);
  let keystone = -1;
  if (shape.corked > 0) {
    // The key can never be locked inside the room it opens.
    const options = [];
    for (let k = 0; k < colours; k++) {
      const free = [];
      for (let b = 0; b < colours; b++) if (!bottles[b].includes(k)) free.push(b);
      if (free.length >= shape.corked) options.push({ k, free });
    }
    if (!options.length) return null;
    const o = rng.pick(options);
    keystone = o.k;
    for (let n = 0; n < shape.corked; n++) locked[o.free.splice(rng.int(0, o.free.length - 1), 1)[0]] = true;
  }

  const board = { cap, bottles, locked, keystone };
  const res = solve(board, { weight: colours <= 5 ? 1 : 1.6, maxNodes: colours <= 5 ? 30000 : 9000 });
  if (res.status !== "solved") return null;
  const par = res.moves.length;

  // Replay the proof to learn what the timers must allow.
  const sim = cloneBoard(board), idle = bottles.map(() => 0), sealedAt = {};
  let maxIdle = 0;
  res.moves.forEach(([a, b], i) => {
    const r = applyPour(sim, a, b);
    if (r.completed) sealedAt[r.colour] = i + 1;
    tickIdle(sim, idle, a, b);
    maxIdle = Math.max(maxIdle, ...idle);
  });

  // Reaction: the thesis element must be sealed before the mixture turns.
  const reaction = shape.reaction
    ? { colour: 0, limit: Math.ceil(sealedAt[0] * 1.35) + 5 }
    : null;

  // Veiled vessels hide everything but their top layer.
  const hidden = bottles.map((b) => b.map(() => false));
  let veils = shape.veiled;
  const order = bottles.map((_, i) => i).filter((i) => bottles[i].length && !locked[i]);
  while (veils-- > 0 && order.length > 2) {
    const i = order.splice(rng.int(0, order.length - 1), 1)[0];
    for (let s = 0; s < cap - 1; s++) hidden[i][s] = true;
  }

  return {
    board, hidden, par, reaction,
    instability: shape.instability
      ? { threshold: Math.max(8, maxIdle + 6 - COLLAPSE_AFTER), collapses: level >= UNLOCK.instability + 2 }
      : null,
  };
}

export function starsFor(par, pours, usedHint) {
  const s = pours <= par + Math.max(1, Math.round(par * 0.12)) ? 3 : pours <= Math.ceil(par * 1.5) ? 2 : 1;
  return usedHint ? Math.min(2, s) : s;
}
export const starLimits = (par) => [Math.ceil(par * 1.5), par + Math.max(1, Math.round(par * 0.12))];
