// Level building, dead-end proofs and hints run here so the frame rate never pays for them.
import { buildLevel } from "./levels.js";
import { solve } from "./solver.js";

const jobs = {
  build: ({ runSeed, level, mod }) => buildLevel(runSeed, level, mod),
  // Greedy first: a hint wants any sound path quickly, and "dead" is exact at any weight.
  analyse: ({ board, maxNodes }) => solve(board, { weight: 2.2, maxNodes: maxNodes || 60000 }),
};
self.onmessage = ({ data: { id, job, args } }) => {
  try { self.postMessage({ id, ok: true, value: jobs[job](args) }); }
  catch (e) { self.postMessage({ id, ok: false, error: String(e?.message || e) }); }
};
