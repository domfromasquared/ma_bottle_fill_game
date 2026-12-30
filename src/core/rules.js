// src/core/rules.js
// The puzzle, and nothing but the puzzle. Pure functions over a plain board object:
//   { cap, bottles:[[colour…bottom→top]], locked:[bool], keystone:colour|-1 }
// Used by the game, the level generator, the solver worker and the tests, so the
// rules can only ever be defined in one place.

export const top = (b) => (b.length ? b[b.length - 1] : -1);

export function topRun(b) {
  if (!b.length) return 0;
  const c = b[b.length - 1];
  let n = 1;
  while (n < b.length && b[b.length - 1 - n] === c) n++;
  return n;
}

export function isComplete(b, cap) {
  if (b.length !== cap) return false;
  for (let i = 1; i < cap; i++) if (b[i] !== b[0]) return false;
  return true;
}

export const isMixed = (b) => b.some((c) => c !== b[0]);

// Why a pour is refused, or null if it is legal. Reasons keep the names telemetry uses.
export function pourBlock(board, from, to) {
  if (from === to) return "same";
  const { bottles, locked, cap } = board;
  if (locked[from] || locked[to]) return "cork";
  const a = bottles[from], b = bottles[to];
  if (!a.length) return "empty";
  if (isComplete(a, cap)) return "sealed";
  if (b.length >= cap) return "capacity";
  if (b.length && top(b) !== top(a)) return "rule";
  return null;
}
export const canPour = (board, from, to) => pourBlock(board, from, to) === null;

// Mutates the board. Returns how much moved and what it triggered.
export function applyPour(board, from, to) {
  const { bottles, cap, locked } = board;
  const a = bottles[from], b = bottles[to];
  const colour = top(a);
  const amount = Math.min(topRun(a), cap - b.length);
  for (let i = 0; i < amount; i++) b.push(a.pop());
  const completed = isComplete(b, cap);
  let released = [];
  if (completed && board.keystone === colour) {
    released = locked.flatMap((l, i) => (l ? [i] : []));
    for (const i of released) locked[i] = false;
  }
  return { colour, amount, completed, released };
}

export const isSolved = (board) =>
  board.bottles.every((b) => !b.length || isComplete(b, board.cap));

export function hasMove(board) {
  const n = board.bottles.length;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (canPour(board, i, j)) return true;
  return false;
}

export const cloneBoard = (b) => ({
  cap: b.cap,
  keystone: b.keystone ?? -1,
  bottles: b.bottles.map((x) => x.slice()),
  locked: b.locked.slice(),
});

/* ---------------- Instability: neglected full+mixed vessels ---------------- */
export const COLLAPSE_AFTER = 7; // pours past the first tremor
export function instabilityStage(idle, threshold) {
  const d = idle - threshold;
  return d < 0 ? 0 : d < 3 ? 1 : d < 5 ? 2 : d < COLLAPSE_AFTER ? 3 : 4;
}
export const canDestabilise = (board, i) =>
  !board.locked[i] && board.bottles[i].length === board.cap && isMixed(board.bottles[i]);

// Advance every vessel's neglect counter after a pour touched `from` and `to`.
export function tickIdle(board, idle, from, to) {
  for (let i = 0; i < board.bottles.length; i++) {
    idle[i] = i === from || i === to || !canDestabilise(board, i) ? 0 : (idle[i] || 0) + 1;
  }
  return idle;
}
