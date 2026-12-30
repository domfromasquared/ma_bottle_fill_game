// src/core/solver.js
// Weighted A* over canonical board states. Three jobs: prove a generated level can be
// won (and set its par), tell the player when a position is truly dead, and give hints.
//
// Heuristic = colour runs still to merge. One pour merges at most one run, so with
// weight 1 the answer is optimal; higher weights trade optimality for speed.

const enc = (b) => String.fromCharCode(...b.map((c) => 65 + c));
const complete = (s, cap) => {
  if (s.length !== cap) return false;
  for (let i = 1; i < cap; i++) if (s[i] !== s[0]) return false;
  return true;
};
function runs(s) {
  let n = s.length ? 1 : 0;
  for (let i = 1; i < s.length; i++) if (s[i] !== s[i - 1]) n++;
  return n;
}

class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(x) {
    const a = this.a; let i = a.push(x) - 1;
    while (i) { const p = (i - 1) >> 1; if (a[p].f <= x.f) break; a[i] = a[p]; i = p; }
    a[i] = x;
  }
  pop() {
    const a = this.a, r = a[0], x = a.pop();
    if (a.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1; if (c >= a.length) break;
        if (c + 1 < a.length && a[c + 1].f < a[c].f) c++;
        if (a[c].f >= x.f) break;
        a[i] = a[c]; i = c;
      }
      a[i] = x;
    }
    return r;
  }
}

// → { status:"solved", moves:[[from,to]…] } | { status:"dead" } | { status:"unknown" }
export function solve(board, { weight = 1, maxNodes = 40000 } = {}) {
  const cap = board.cap;
  const ks = board.keystone >= 0 ? String.fromCharCode(65 + board.keystone) : null;
  const start = board.bottles.map(enc);
  const locks = board.locked.slice();
  const colours = new Set(start.join("")).size;
  const anyLocked = locks.some(Boolean);

  const keyOf = (s, open) => {
    if (!anyLocked || open) return s.slice().sort().join("|");
    const free = [], shut = [];
    s.forEach((x, i) => (locks[i] ? shut : free).push(x));
    return free.sort().join("|") + "#" + shut.sort().join("|");
  };
  const h = (s) => s.reduce((n, x) => n + runs(x), 0) - colours;

  const open0 = !anyLocked;
  const heap = new Heap();
  const best = new Map([[keyOf(start, open0), 0]]);
  heap.push({ s: start, open: open0, g: 0, f: weight * h(start), prev: null, m: null });
  let expanded = 0;

  while (heap.size) {
    const n = heap.pop();
    if (n.s.every((x) => !x.length || complete(x, cap))) {
      const moves = [];
      for (let k = n; k.prev; k = k.prev) moves.push(k.m);
      return { status: "solved", moves: moves.reverse(), expanded };
    }
    if (best.get(keyOf(n.s, n.open)) < n.g) continue;
    if (++expanded > maxNodes) return { status: "unknown", expanded };

    for (let i = 0; i < n.s.length; i++) {
      const a = n.s[i];
      if (!a.length || (!n.open && locks[i]) || complete(a, cap)) continue;
      const c = a[a.length - 1];
      let run = 1;
      while (run < a.length && a[a.length - 1 - run] === c) run++;
      const pure = run === a.length;
      let triedEmpty = false;
      for (let j = 0; j < n.s.length; j++) {
        if (i === j || (!n.open && locks[j])) continue;
        const b = n.s[j];
        if (b.length >= cap) continue;
        if (!b.length) {
          if (pure || triedEmpty) continue; // moving a pure stack to an empty is a no-op
          triedEmpty = true;
        } else if (b[b.length - 1] !== c) continue;
        const k = Math.min(run, cap - b.length);
        const s = n.s.slice();
        s[i] = a.slice(0, a.length - k);
        s[j] = b + c.repeat(k);
        const open = n.open || (c === ks && complete(s[j], cap));
        const g = n.g + 1, key = keyOf(s, open), old = best.get(key);
        if (old !== undefined && old <= g) continue;
        best.set(key, g);
        heap.push({ s, open, g, f: g + weight * h(s), prev: n, m: [i, j] });
      }
    }
  }
  return { status: "dead", expanded };
}
