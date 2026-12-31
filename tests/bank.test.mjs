// The BANK estimate, tested on simulated players. Run: node tests/bank.test.mjs [--measure]
// This proves the arithmetic is fair and that a style is recognised. It cannot prove the style
// matches anyone's real BANK code: only players who have taken the assessment can.
import assert from "node:assert/strict";
import { buildLevel } from "../src/core/levels.js";
import { solve } from "../src/core/solver.js";
import { canPour } from "../src/core/rules.js";
import { makeRng } from "../src/utils/rng.js";
import { Trial } from "../src/game/trial.js";
import { Watch, estimate, remember, visit, routineSignal, readSignal, KEYS, KEEP, LEVEL, CEILING } from "../src/game/bank.js";

const cache = new Map(); // solver moves by board
const next = (b) => { const k = JSON.stringify(b); if (!cache.has(k)) { const r = solve(b, { weight: 2.2, maxNodes: 6000 }); cache.set(k, r.moves?.[0] || null); } return cache.get(k); };
const spec = (() => { const m = new Map(); return (seed, l) => { const k = seed + ":" + l; if (!m.has(k)) m.set(k, buildLevel(seed, l)); return m.get(k); }; })();
// style: pace (x usual), think (x pace), err, wander (chance of an unplanned pour), key, ride, room, focus, extras
function play(style, seed, level, rng) {
  const sp = spec(seed, level), t = new Trial(sp), w = new Watch({ par: sp.par, colours: sp.elements.length, corked: t.corked }); let now = 1000; w.ready(now);
  const usual = 1600 + 180 * sp.elements.length, noise = () => Math.exp((rng.f() + rng.f() + rng.f() - 1.5) * 0.9);
  if (t.corked && rng.f() < style.key) { t.key(); w.key(); }
  for (let k = 0; k < sp.par * 2.5 && !t.over; k++) {
    now += usual * style.pace * noise() * (k ? 1 : 2.5 * style.think); if (rng.f() < style.err) w.refuse();
    const B = t.board, n = B.bottles.length, legal = []; for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) if (a !== b && canPour(B, a, b) && t.canLift(a)) legal.push([a, b]);
    let m = next(B); if (!m && !legal.length) break; const hot = t.stages.findIndex((s) => s >= 2), out = legal.filter(([a]) => a === hot);
    if (hot >= 0 && out.length && rng.f() > style.ride) m = rng.pick(out);
    else if (!m || rng.f() < style.wander) { let c = legal; if (style.focus && rng.f() < style.focus) { const s = legal.filter(([a]) => B.bottles[a].at(-1) === w.prev); if (s.length) c = s; } if (style.room && rng.f() < style.room) { const s = c.filter(([, b]) => B.bottles[b].length); if (s.length) c = s; } m = rng.pick(c); }
    const tense = t.stages.some((s) => s >= 2) || (t.fuse !== null && t.fuse <= 5), r = t.pour(...m); if (!r?.ok) break;
    w.pour(now, { from: r.from, colour: r.colour, stages: r.stages, revealed: r.revealed, released: r.released.length > 0, empties: t.board.bottles.filter((x) => !x.length).length, tense });
  }
  const x = style.extra || {}, extra = { help: rng.f() < (x.help ?? 0.13) ? 1 : -0.15, study: rng.f() < (x.study ?? 0.17) ? 1 : -0.2 };
  if (rng.f() < 0.5) extra.story = Math.max(-1, Math.min(1, (x.story ?? 0) + (rng.f() - 0.5) * 1.2)); if (rng.f() < 0.5) extra.perfect = rng.f() < (x.perfect ?? 0.2) ? 1 : -0.25; if (t.over && t.over !== "win") extra.grace = x.grace ?? 0;
  return { level, result: t.over || "deadlock", at: 0, signals: w.signals({ result: t.over, pours: t.pours, extra }), watch: w };
}
const run = (style, id, trials = 22) => { const rng = makeRng(id * 7919 + 13), bank = { trials: [], days: {} }; for (let l = 2; l < 2 + trials; l++) remember(bank, play(style, 1 + (id % 5), l, rng)); return estimate(bank); };

const plain = { pace: 1, think: 1, err: 0.07, wander: 0.25, key: 0.4, ride: 0.4 };
const crowd = (i) => { const r = makeRng(i * 31 + 5), g = () => (r.f() + r.f() + r.f()) / 1.5 - 1; return { pace: Math.exp(g() * 0.6), think: Math.exp(g() * 0.8), err: 0.07 * Math.exp(g()), wander: 0.25 + g() * 0.2, key: r.f(), ride: r.f(), focus: r.f() * 0.6, room: r.f() * 0.6, extra: { story: g() * 0.7, help: 0.13 * Math.exp(g()), study: 0.17 * Math.exp(g()), perfect: 0.2 * Math.exp(g()), grace: 0.2 } }; };
if (process.argv.includes("--measure")) {
  const f = [], r = [], v = [], sd = (a) => { const m = a.reduce((x, y) => x + y, 0) / a.length; return [m, Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length)].map((x) => x.toFixed(2)); }, sig = {};
  for (let i = 0; i < 200; i++) { const p = play(crowd(i), 1 + (i % 5), 2 + (i % 40), makeRng(i + 1)), w = p.watch, m = (a) => a.reduce((x, y) => x + y, 0) / a.length; if (w.same.length > 4) f.push(m(w.same)); if (w.room.length > 2) r.push(m(w.room)); if (w.reveals.length > 1) v.push(m(w.reveals)); for (const [k, x] of Object.entries(p.signals)) (sig[k] ||= []).push(x); }
  console.log("focus", sd(f), "room", sd(r), "veil", sd(v)); for (const k in sig) console.log(k.padEnd(9), sig[k].length, ...sd(sig[k]))
  const by = { B: [], A: [], N: [], K: [] }; for (let i = 0; i < 600; i++) { const e = run(crowd(i + 5000), i + 5000); for (const k of KEYS) by[k].push(e.scores[k] * LEVEL[k][1] + LEVEL[k][0]); } for (const k of KEYS) console.log("LEVEL", k, ...sd(by[k]));
  process.exit();
}

/* ---- Each style, played by simulated people, is read as its own letter ---- */
const STYLES = {
  B: { ...plain, pace: 1.35, err: 0.01, wander: 0.12, key: 0.1, ride: 0, focus: 0.9, room: 0.9, extra: { perfect: 0.7, study: 0.2 } },
  A: { ...plain, pace: 0.5, think: 0.4, err: 0.12, wander: 0.35, key: 0.9, ride: 0.9, extra: { story: -0.8, help: 0.05, study: 0.02, perfect: 0.15 } },
  N: { ...plain, pace: 1.4, think: 0.9, err: 0.08, wander: 0.3, ride: 0.2, extra: { story: 0.7, help: 0.6, perfect: 0.05, grace: 0.4 } },
  K: { ...plain, pace: 1.1, think: 2.6, err: 0.04, wander: 0.08, key: 0.05, extra: { study: 0.7, help: 0, story: 0.2 } },
};
const PEOPLE = 40, line = [];
for (const k of KEYS) { const got = { B: 0, A: 0, N: 0, K: 0 }; for (let i = 0; i < PEOPLE; i++) got[run(STYLES[k], i + 1).lead]++; line.push(`${k} ${Math.round((got[k] / PEOPLE) * 100)}%`); assert(got[k] >= PEOPLE * 0.8, `${k} read as ${JSON.stringify(got)}`); }
/* ---- A mixed crowd, each habit drawn at random, is not pushed towards any letter ---- */
const PEOPLE2 = 400, nobody = { B: 0, A: 0, N: 0, K: 0 }, avg = { B: 0, A: 0, N: 0, K: 0 }; let sure = 0;
for (let i = 0; i < PEOPLE2; i++) { const e = run(crowd(i), i + 100); nobody[e.lead] += 100 / PEOPLE2; sure += e.sure / PEOPLE2; for (const k of KEYS) avg[k] += e.scores[k] / PEOPLE2; }
if (process.env.V) for (const k of KEYS) for (const t of [3, 6, 22]) { const e = Array.from({ length: 40 }, (_, i) => run(STYLES[k], i + 1, t)), q = (f) => (e.reduce((x, y) => x + f(y), 0) / 40).toFixed(2); console.log(k, t, "right", q((y) => y.lead === k), "sure", q((y) => y.sure), "share", q((y) => y.share[k])); }
if (process.env.V) console.log(line.join(", "), nobody, avg, sure);
for (const k of KEYS) assert(nobody[k] <= 40 && nobody[k] >= 12, `a mixed crowd skews: ${JSON.stringify(nobody)}`);

/* ---- Edges ---- */
assert.equal(estimate({ trials: [], days: {} }).lead, null); assert.equal(estimate(undefined).lead, null);
const b = { trials: [], days: {} }; for (let i = 0; i < 90; i++) remember(b, { level: i, result: "win", at: 0, signals: { tempo: 1 } }); assert.equal(b.trials.length, KEEP);
for (let i = 1; i <= 20; i++) visit(b, new Date(2027, 0, i, 20, i)); assert.equal(Object.keys(b.days).length, 14); assert(routineSignal(b.days) > 0.9); assert.equal(routineSignal({ a: 1 }), undefined);
assert(sure < 0.35, `too sure about a mixed crowd: ${sure}`); assert(run(STYLES.A, 1, 40).sure <= CEILING);
assert(readSignal(20, 700) < -0.8); assert(readSignal(20, 9000) > 0.5); assert.equal(readSignal(2, 900), undefined);
const w = new Watch({ par: 10, colours: 4 }); assert.deepEqual(w.signals({ result: "win", pours: 4 }), { tidy: 1 }); // too few pours to say anything about pace
console.log(`PASS: BANK styles recognised (${line.join(", ")}); a mixed crowd splits ${KEYS.map((k) => `${k} ${Math.round(nobody[k])}%`).join(" ")}`);
