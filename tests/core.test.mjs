// node tests/core.test.mjs — rules, solver and level guarantees.
import assert from "node:assert/strict";
import { applyPour, canPour, cloneBoard, isSolved, pourBlock, tickIdle, instabilityStage, hasMove } from "../src/core/rules.js";
import { solve } from "../src/core/solver.js";
import { buildLevel, colourDistance, UNLOCK } from "../src/core/levels.js";
import { THESES } from "../element_schema.js";

const B = (bottles, o = {}) => ({ cap: 4, bottles, locked: o.locked || bottles.map(() => false), keystone: o.keystone ?? -1 });

// rules
{
  const b = B([[0, 1, 1], [1], [], [2, 2, 2, 2]]);
  assert.equal(pourBlock(b, 0, 3), "capacity");
  assert.equal(pourBlock(b, 3, 2), "sealed");
  assert.equal(pourBlock(b, 2, 0), "empty");
  const r = applyPour(b, 0, 1);
  assert.deepEqual([r.amount, r.colour, b.bottles[0], b.bottles[1]], [2, 1, [0], [1, 1, 1]]);
  assert.equal(pourBlock(b, 0, 1), "rule");
}
{ // completing the keystone releases the corks
  const b = B([[0], [0, 0, 0], [1, 1, 1, 2]], { locked: [false, false, true], keystone: 0 });
  assert.equal(canPour(b, 2, 0), false);
  assert.deepEqual(applyPour(b, 0, 1).released, [2]);
  assert.equal(b.locked[2], false);
}
// solver
assert.equal(solve(B([[0, 0, 0], [0]])).moves.length, 1);
assert.equal(solve(B([[0, 1, 0, 1], [1, 0, 1, 0]])).status, "dead");
assert.equal(hasMove(B([[0, 1, 0, 1], [1, 0, 1, 0]])), false);

// every level is winnable by replaying the solver, inside every timer it imposes
const seeds = process.argv[2] ? +process.argv[2] : 12, last = 45;
let slow = 0, slowAt = "", n = 0, minDist = 9;
for (let s = 0; s < seeds; s++) for (let lv = 1; lv <= last; lv++) {
  const t = performance.now();
  const L = buildLevel(s * 7919 + 13, lv);
  const ms = performance.now() - t; if (ms > slow) { slow = ms; slowAt = `L${lv}`; }
  n++;
  for (let i = 0; i < L.elements.length; i++) for (let j = 0; j < i; j++) minDist = Math.min(minDist, colourDistance(L.elements[i], L.elements[j]));
  for (const x of THESES[L.thesisKey].must_exclude) assert(!L.elements.includes(x));
  assert(L.elements.includes(THESES[L.thesisKey].must_include[0]));
  assert(!L.reaction || lv >= UNLOCK.reaction);
  L.board.locked.forEach((k, i) => k && assert(!L.board.bottles[i].includes(L.board.keystone)));
  const res = solve(L.board, { weight: L.shape.colours <= 5 ? 1 : 1.6, maxNodes: 30000 });
  assert.equal(res.moves.length, L.par);
  const b = cloneBoard(L.board), idle = b.bottles.map(() => 0);
  let sealed = 0;
  res.moves.forEach(([x, y], i) => {
    assert(canPour(b, x, y));
    const r = applyPour(b, x, y);
    if (r.completed && L.reaction && r.colour === L.reaction.colour) sealed = i + 1;
    tickIdle(b, idle, x, y);
    if (L.instability) for (const v of idle) assert(instabilityStage(v, L.instability.threshold) < 4, `L${lv} collapses on its own solution`);
  });
  assert(isSolved(b));
  if (L.reaction) assert(sealed > 0 && sealed < L.reaction.limit);
}
assert.deepEqual(buildLevel(5, 22), buildLevel(5, 22));
console.log(`ok — ${n} levels proven winnable; slowest build ${slow.toFixed(0)}ms (${slowAt}); closest colour pair ${minDist.toFixed(3)}`);
{ const p = []; for (let lv = 1; lv <= 35; lv++) p.push(buildLevel(99, lv).par); console.log("par curve:", p.join(" ")); }
