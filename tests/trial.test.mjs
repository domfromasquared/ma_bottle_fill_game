// Play whole trials through the same class the game uses. Run: node tests/trial.test.mjs
import assert from "node:assert/strict";
import { buildLevel, starsFor } from "../src/core/levels.js";
import { solve } from "../src/core/solver.js";
import { Trial } from "../src/game/trial.js";

const flat = (t) => t.board.bottles.flat().sort().join();
let won = 0;
for (const seed of [1, 777, 987654321]) for (let level = 1; level <= 45; level++) {
  const spec = buildLevel(seed, level), t = new Trial(spec), before = flat(t);
  const { moves } = solve(spec.board, { weight: spec.shape.colours <= 5 ? 1 : 1.6, maxNodes: 40000 });
  moves.forEach(([a, b], i) => {
    if (i === 3) { // rewinding and replaying lands in the same place
      const was = JSON.stringify([t.board, t.hidden, t.idle, t.pours]); const u = t.uses.rewind; assert(t.pour(a, b).ok); assert(t.rewind()); t.uses.rewind = u; assert.equal(JSON.stringify([t.board, t.hidden, t.idle, t.pours]), was);
    }
    if (i === 5) { const c = new Trial(spec); assert(c.load(JSON.parse(JSON.stringify(t.save())))); assert.deepEqual(c.board, t.board); assert.equal(c.pours, t.pours); }
    assert(t.pour(a, b).ok); t.board.bottles.forEach((x, k) => assert(x.length < spec.shape.cap || x.some((c) => c !== x[0]) || !t.hidden[k].some(Boolean), "a finished vessel hides nothing")); assert.equal(flat(t), before, "liquid is conserved"); t.board.bottles.forEach((x, k) => assert.equal(x.length, t.hidden[k].length));
  });
  assert.equal(t.over, "win", `seed ${seed} level ${level}: ${t.over}`); assert.equal(starsFor(spec.par, t.pours, false), 3); won++;
}
// Finishing a vessel uncovers the layers beneath the last pour, and a rewind covers them again.
{ const v = new Trial({ level: 1, elements: ["PA", "CL"], par: 1, reaction: null, instability: null, hidden: [[true, false, false], [false], [false, false, false]], board: { cap: 4, keystone: -1, locked: [false, false, false], bottles: [[0, 0, 0], [0], [1, 1, 1]] } });
  const old = v.save(), r = v.pour(1, 0); assert(r.completed && r.unveiled && !r.hidden[0].some(Boolean)); const s = v.save(); s.hidden[0][0] = true; assert(v.load(s) && !v.hidden[0][0], "old saves are uncovered too"); v.rewind(); assert.equal(v.hidden[0][0], true); assert(old.hidden[0][0]); }
// Relics survive a rewind; failures are reported.
const spec = buildLevel(777, 16), t = new Trial(spec); if (t.corked) { const m = solve(spec.board, { weight: 1.6, maxNodes: 40000 }).moves[0]; t.pour(...m); t.key(); t.vessel(); const n = t.board.bottles.length; t.rewind(); assert(!t.corked); assert.equal(t.board.bottles.length, n); }
const s = new Trial({ level: 1, elements: ["PA", "CL"], par: 1, reaction: null, instability: null, hidden: [[], [], []].map(() => [false, false, false, false]), board: { cap: 4, keystone: -1, locked: [false, false, false], bottles: [[1, 0, 1, 0], [0, 1, 0], [1, 1, 0, 0]] } }); s.hidden[1].pop();
assert.equal(s.pour(0, 1).over, "stuck"); assert(s.vessel()); assert.equal(s.over, null);
console.log(`PASS: ${won} trials played to three stars; rewind, resume, relics and dead ends behave`);
