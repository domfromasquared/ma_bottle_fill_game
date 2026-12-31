// src/game/bank.js
// A BANK estimate from the way someone plays. It only watches: nothing here can change a trial.
//
//   Watch     follows one trial and turns it into signals, each -1 to 1, 0 being unremarkable.
//   estimate  adds up the signals of recent trials into four scores, an order and a certainty.
//
// EVERY NUMBER IN `SIGNALS` AND `Watch.signals` IS AN INFORMED GUESS, not a measured correlation.
// The raw signals of each trial are kept (save.bank.trials, and `bank_signals` in the play log),
// so once players have also taken a real assessment the weights can be refitted and old play rescored.
// A signal is left out, never guessed, when the trial gave no chance to show it.

export const KEYS = ["B", "A", "N", "K"];
const clamp = (v, a = -1, b = 1) => Math.max(a, Math.min(b, v));
const median = (a) => { const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

/* What a high value means, how it leans, and how he puts it (high, low). */
export const SIGNALS = {
  tempo:    { w: { B: -0.7, A: 1.0, N: -0.6, K: -0.3 }, say: ["You pour fast.", "You take your time between pours."] },
  plan:     { w: { B: 0.6, A: -0.7, N: 0, K: 0.9 }, say: ["You study the table before the first pour.", "You start pouring almost at once."] },
  rush:     { w: { B: -0.4, A: 0.5, N: -0.3, K: 0 }, say: ["Pressure speeds you up.", "Pressure slows you down."] },
  clean:    { w: { B: 0.6, A: -0.2, N: 0, K: 0.3 }, say: ["You rarely try a pour that can’t land.", "You try pours to see if they land."] },
  tidy:     { w: { B: 0.5, A: 0, N: 0, K: 0.6 }, say: ["You waste very few pours.", "You don’t count your pours."] },
  room:     { w: { B: 0.8, A: -0.3, N: 0, K: 0.2 }, say: ["You keep an empty vessel in reserve.", "You use every vessel you’re given."] },
  focus:    { w: { B: 0.7, A: 0, N: 0, K: 0 }, say: ["You finish one element before the next.", "You work on several elements at once."] },
  risk:     { w: { B: -0.9, A: 0.9, N: -0.3, K: 0 }, say: ["You let a shaking vessel shake.", "You settle a shaking vessel straight away."] },
  shortcut: { w: { B: -0.5, A: 0.7, N: 0, K: -0.8 }, say: ["You turn the Key and move on.", "You open corks the proper way."] },
  veil:     { w: { B: 0, A: 0, N: 0, K: 0.8 }, say: ["You uncover what is hidden early.", "You leave hidden layers for later."] },
  help:     { w: { B: 0, A: -0.4, N: 0.7, K: -0.6 }, say: ["You accept counsel.", "You work it out alone."] },
  study:    { w: { B: 0.3, A: -0.4, N: 0, K: 0.9 }, say: ["You read the Codex.", "You leave the books shut."] },
  story:    { w: { B: 0.1, A: -0.9, N: 0.8, K: 0.3 }, say: ["You hear me out.", "You cut me off mid-sentence."] },
  perfect:  { w: { B: 0.8, A: 0.2, N: -0.4, K: 0.3 }, say: ["You go back to do it properly.", "Once it’s passed, you move on."] },
  grace:    { w: { B: 0, A: 0, N: 0.8, K: -0.2 }, say: ["You lose, and you stay.", "A loss sends you away for a while."] },
  routine:  { w: { B: 0.7, A: -0.3, N: 0, K: 0 }, say: ["You keep regular hours.", "You turn up whenever you please."] },
};

const GAP = 30000; // longer than this between pours is an interruption, not a thought

export class Watch {
  // again: this board has been seen before, so planning and discovery say nothing.
  constructor({ par, colours, corked = false, again = false, started = false }) {
    Object.assign(this, { par, colours, corked, again }); this.first = null; this.fresh = !started; this.last = 0; this.n = 0; this.refused = 0; this.calm = []; this.tense = [];
    this.room = []; this.same = []; this.prev = -1; this.reveals = []; this.since = new Map(); this.waits = []; this.opened = null;
  }
  ready(now) { if (!this.n) this.last = now; }          // the table is theirs: thinking time starts
  pause() { this.last = 0; }               // a sheet, another tab, a hint: the next gap means nothing
  refuse() { this.refused++; }
  pour(now, { from, colour, stages, revealed, released, empties, tense }) {
    const gap = this.last ? now - this.last : 0; this.last = now;
    if (gap > 0 && gap < GAP) { if (this.n) (tense ? this.tense : this.calm).push(gap); else if (this.fresh) this.first = gap; } else if (!this.n && this.fresh && gap >= GAP) this.first = GAP;
    if (this.n < this.par * 0.6) this.room.push(empties > 0 ? 1 : 0); if (this.prev >= 0) this.same.push(colour === this.prev ? 1 : 0); this.prev = colour;
    this.n++; if (revealed) this.reveals.push(this.n / this.par); if (released) this.opened = "keystone";
    if (this.since.has(from)) { this.waits.push(this.n - this.since.get(from)); this.since.delete(from); }
    stages.forEach((s, i) => { if (s >= 2 && !this.since.has(i)) this.since.set(i, this.n); });
  }
  key() { this.opened = this.n < this.par * 0.4 ? "early" : "late"; }
  rewind() { this.since.clear(); this.prev = -1; this.pause(); }

  // extra: signals gathered between trials (help, study, story, perfect, grace)
  signals({ result, pours, extra = {} }) {
    const s = {}, all = [...this.calm, ...this.tense], enough = all.length >= 5;
    if (enough) {
      const m = median(all), usual = 1600 + 180 * this.colours; // more colours, more to look at
      if (!this.again) s.tempo = Math.log(usual / m) / Math.log(2.2);
      if (this.first && !this.again) s.plan = Math.log(this.first / m / 2.5) / Math.log(3);
      if (this.calm.length >= 4 && this.tense.length >= 3) s.rush = Math.log(median(this.calm) / median(this.tense)) / Math.log(1.8);
      s.clean = (0.07 - this.refused / (this.n + this.refused)) / 0.07;
      s.focus = (mean(this.same) - FOCUS[0]) / FOCUS[1];
      if (this.room.length >= 3) s.room = (mean(this.room) - ROOM[0]) / ROOM[1];
    }
    if (result === "win" && this.par >= 8) s.tidy = (1.18 - pours / this.par) / 0.2;
    const waits = [...this.waits]; for (const at of this.since.values()) if (result === "collapse") waits.push(4); else if (this.n - at >= 3) waits.push(this.n - at);
    if (waits.length) s.risk = mean(waits.map((w) => clamp((w - 1.8) / 1.8)));
    if (this.corked && this.opened) s.shortcut = { early: 1, late: 0.6, keystone: -0.8 }[this.opened];
    if (this.reveals.length >= 2 && !this.again) s.veil = (VEIL[0] - mean(this.reveals)) / VEIL[1];
    for (const [k, v] of Object.entries({ ...s, ...extra })) if (Number.isFinite(v)) s[k] = Math.round(clamp(v) * 100) / 100; else delete s[k];
    return s;
  }
}
// Middle and spread of these three, from simulated play of 200 generated trials (tests/bank.test.mjs --measure).
export const FOCUS = [0.18, 0.2], ROOM = [0.41, 0.3], VEIL = [0.52, 0.22];

/* Reading a page: how long it was up against how long it takes to read. */
export const readSignal = (words, ms) => (words < 6 || ms > 60000 ? undefined : clamp(Math.log(ms / (words * 250) / 0.75) / Math.log(2.2)));

/* Regular hours: how tightly the first visit of each day clusters around the clock. */
export function routineSignal(days) {
  const h = Object.values(days || {}); if (h.length < 5) return undefined;
  const a = h.map((x) => (x / 24) * 2 * Math.PI); return clamp((Math.hypot(mean(a.map(Math.cos)), mean(a.map(Math.sin))) - 0.75) / 0.25);
}

/* ---------------- The estimate ---------------- */
// Where a mixed crowd sits on each letter, [middle, spread], so none is easier to be than another.
// Also from the simulated crowd: replace with real players' numbers first.
export const LEVEL = { B: [0.01, 0.22], A: [0.09, 0.28], N: [0.03, 0.18], K: [0.09, 0.25] };
export const CEILING = 0.6; // never surer than this until the weights are fitted to real players
export const KEEP = 40, FADE = 0.96; // trials remembered; how fast old ones matter less
export function estimate(bank) {
  const trials = bank?.trials || [], sum = {}, heft = {};
  trials.forEach((t, i) => { const f = FADE ** (trials.length - 1 - i); for (const [k, v] of Object.entries(t.s || {})) if (SIGNALS[k]) { sum[k] = (sum[k] || 0) + v * f; heft[k] = (heft[k] || 0) + f; } });
  const r = routineSignal(bank?.days); if (r !== undefined) { heft.routine = Object.keys(bank.days).length / 3; sum.routine = r * heft.routine; }
  const scores = { B: 0, A: 0, N: 0, K: 0 }, size = { B: 0.5, A: 0.5, N: 0.5, K: 0.5 }, parts = []; let seen = 0;
  for (const [k, n] of Object.entries(heft)) {
    const v = sum[k] / n, e = n / (n + 2); seen += e; // one sighting is a hint; several are a habit
    for (const b of KEYS) { const w = SIGNALS[k].w[b] * e; scores[b] += w * v; size[b] += w * w; if (w * v > 0.04) parts.push({ k, b, high: v > 0, pull: w * v }); }
  }
  // Dividing by its own size keeps a letter with many signals from winning on quantity.
  for (const b of KEYS) scores[b] = (scores[b] / Math.sqrt(size[b]) - LEVEL[b][0] * Math.min(1, seen / 9)) / LEVEL[b][1];
  const ex = KEYS.map((b) => Math.exp(scores[b] * 0.4)), tot = ex.reduce((x, y) => x + y, 0), share = Object.fromEntries(KEYS.map((b, i) => [b, ex[i] / tot]));
  const order = KEYS.slice().sort((x, y) => share[y] - share[x]), ready = trials.length >= 2 && seen > 0;
  const sure = ready ? clamp(Math.sqrt(Math.min(1, trials.length / 20)) * (share[order[0]] - share[order[1]]) * 1.5, 0, CEILING) : 0;
  const lead = ready ? order[0] : null, why = parts.filter((p) => p.b === lead).sort((x, y) => y.pull - x.pull).slice(0, 3).map((p) => SIGNALS[p.k].say[p.high ? 0 : 1]);
  return { lead, order: ready ? order : [], share, scores, sure, why, trials: trials.length };
}
export function remember(bank, { level, result, at, signals }) {
  if (Object.keys(signals).length) { bank.trials.push({ l: level, r: result, t: at, s: signals }); if (bank.trials.length > KEEP) bank.trials.splice(0, bank.trials.length - KEEP); }
  return bank;
}
export function visit(bank, now = new Date()) {
  const d = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`; if (bank.days[d] === undefined) bank.days[d] = Math.round((now.getHours() + now.getMinutes() / 60) * 10) / 10;
  const k = Object.keys(bank.days); if (k.length > 14) delete bank.days[k[0]]; return bank;
}
