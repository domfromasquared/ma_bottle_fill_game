// src/game/trial.js
// One attempt at one level. Holds the board and everything that can end it. No DOM, no
// rendering: the interface plays back what these methods return.

import { applyPour, pourBlock, isComplete, isSolved, hasMove, cloneBoard, tickIdle, instabilityStage } from "../core/rules.js";

export class Trial {
  constructor(spec, traits = new Set()) {
    this.spec = spec;
    this.board = cloneBoard(spec.board);
    this.hidden = spec.hidden.map((h) => h.slice());
    this.idle = this.board.bottles.map(() => 0);
    this.pours = 0; this.invalid = 0; this.undos = 0; this.combo = 0; this.lastSeal = -9; this.hinted = false; this.reactionSealed = false;
    this.poured = {}; this.history = []; this.over = null; // "win" | "stuck" | "collapse" | "reaction"
    this.uses = { key: 1 + traits.has("insight"), rewind: 3 + traits.has("momentum"), vessel: 1 + traits.has("steady_hand") };
    this.used = { key: 0, rewind: 0, vessel: 0 };
    this.threshold = spec.instability ? spec.instability.threshold + (traits.has("builders_patience") ? 3 : 0) : Infinity;
  }
  get stages() {
    const c = !this.spec.instability || this.spec.instability.collapses ? 4 : 2; // before collapses begin, vessels only tremble
    return this.idle.map((n) => Math.min(c, instabilityStage(n, this.threshold)));
  }
  get fuse() { return this.spec.reaction && !this.reactionSealed ? this.spec.reaction.limit - this.pours : null; }
  get corked() { return this.board.locked.some(Boolean); }
  block(from, to) { return pourBlock(this.board, from, to); }
  canLift(i) { const b = this.board.bottles[i]; return !this.board.locked[i] && b.length > 0 && !isComplete(b, this.board.cap); }

  _snap() { return { board: cloneBoard(this.board), hidden: this.hidden.map((h) => h.slice()), idle: this.idle.slice(), pours: this.pours, reactionSealed: this.reactionSealed, poured: { ...this.poured }, combo: this.combo, lastSeal: this.lastSeal }; }

  pour(from, to) {
    if (this.over) return null;
    const why = this.block(from, to);
    if (why) { this.invalid++; return { ok: false, why }; }
    this.history.push(this._snap()); if (this.history.length > 40) this.history.shift();
    const before = this.stages, r = applyPour(this.board, from, to), h = this.hidden[from];
    h.length = this.board.bottles[from].length; while (this.hidden[to].length < this.board.bottles[to].length) this.hidden[to].push(false);
    const revealed = h.length > 0 && h[h.length - 1]; if (revealed) h[h.length - 1] = false;
    const unveiled = r.completed && this.hidden[to].some(Boolean); if (unveiled) this.hidden[to].fill(false); // a finished vessel has nothing left to hide
    this.pours++; const sym = this.spec.elements[r.colour]; this.poured[sym] = (this.poured[sym] || 0) + r.amount;
    tickIdle(this.board, this.idle, from, to);
    if (r.completed) {
      this.combo = this.pours - this.lastSeal <= 3 ? this.combo + 1 : 1; this.lastSeal = this.pours;
      if (this.spec.reaction?.colour === r.colour) this.reactionSealed = true;
    }
    const stages = this.stages, warn = Math.max(0, ...stages.map((s, i) => (s > (before[i] || 0) && s >= 2 ? s : 0)));
    let broke = -1;
    if (isSolved(this.board)) this.over = "win";
    else if ((broke = stages.indexOf(4)) >= 0) this.over = "collapse";
    else if (this.fuse !== null && this.fuse <= 0) this.over = "reaction";
    else if (!hasMove(this.board)) this.over = "stuck";
    return { ok: true, from, to, ...r, combo: this.combo, revealed, unveiled, warn, stages, broke, over: this.over, fuse: this.fuse, hidden: this.hidden.map((x) => x.slice()) };
  }

  /* ---------------- Relics ---------------- */
  rewind() {
    if (!this.uses.rewind || !this.history.length) return false;
    const s = this.history.pop(); Object.assign(this, { board: s.board, hidden: s.hidden, idle: s.idle, pours: s.pours, reactionSealed: s.reactionSealed, poured: s.poured, combo: s.combo, lastSeal: s.lastSeal });
    this.uses.rewind--; this.used.rewind++; this.undos++; this.over = null; return true;
  }
  // Relics are spent for good: rewinding past one does not take its effect away.
  key() {
    if (!this.uses.key || !this.corked) return null;
    const freed = this.board.locked.flatMap((l, i) => (l ? [i] : []));
    for (const b of [this.board, ...this.history.map((h) => h.board)]) b.locked = b.locked.map(() => false);
    this.uses.key--; this.used.key++; if (this.over === "stuck") this.over = hasMove(this.board) ? null : "stuck"; return freed;
  }
  vessel() {
    if (!this.uses.vessel || this.board.bottles.length >= 14) return false;
    for (const s of [this, ...this.history]) { s.board.bottles.push([]); s.board.locked.push(false); s.hidden.push([]); s.idle.push(0); }
    this.uses.vessel--; this.used.vessel++; if (this.over === "stuck") this.over = null; return true;
  }

  save() { const { board, hidden, idle, pours, invalid, undos, combo, lastSeal, hinted, reactionSealed, poured, uses, used } = this; return structuredClone({ level: this.spec.level, board, hidden, idle, pours, invalid, undos, combo, lastSeal, hinted, reactionSealed, poured, uses, used, history: this.history.slice(-6) }); }
  load(s) { if (s?.level !== this.spec.level || s.board?.cap !== this.board.cap) return false; const { level, ...rest } = structuredClone(s); Object.assign(this, rest); for (const t of [this, ...this.history]) t.hidden.forEach((h, i) => { if (isComplete(t.board.bottles[i], t.board.cap)) h.fill(false); }); return true; }
}
