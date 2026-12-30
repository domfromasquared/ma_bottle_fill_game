// Promise facade over the worker, with a main-thread fallback where module workers are missing.
import { buildLevel } from "./levels.js";
import { solve } from "./solver.js";

let worker = null, seq = 0;
const waiting = new Map();
const local = {
  build: (a) => buildLevel(a.runSeed, a.level, a.mod),
  analyse: (a) => solve(a.board, { weight: 2.2, maxNodes: 8000 }),
};
function fail() {
  worker = null;
  for (const w of waiting.values()) { try { w.res(local[w.job](w.args)); } catch (e) { w.rej(e); } }
  waiting.clear();
}
try {
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  worker.onerror = fail;
  worker.onmessage = ({ data }) => {
    const w = waiting.get(data.id); if (!w) return;
    waiting.delete(data.id);
    data.ok ? w.res(data.value) : w.rej(new Error(data.error));
  };
} catch { worker = null; }

function call(job, args) {
  if (!worker) return new Promise((r) => r(local[job](args)));
  return new Promise((res, rej) => {
    const id = ++seq;
    waiting.set(id, { res, rej, job, args });
    worker.postMessage({ id, job, args });
  });
}
export const requestLevel = (runSeed, level, mod) => call("build", { runSeed, level, mod });
export const analyse = (board, maxNodes) => call("analyse", { board, maxNodes });
