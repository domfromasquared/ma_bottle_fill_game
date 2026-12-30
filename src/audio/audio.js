// src/audio/audio.js
// Everything you hear is synthesised here: a generative score that follows the chapter and
// the danger, and effects tuned to the same scale so play is always in key.

const NOTE = (m) => 440 * 2 ** ((m - 69) / 12);
// One mood per chapter: root, scale, and a slow four-chord cycle (scale degrees).
const MOODS = [
  { root: 50, scale: [0, 2, 3, 5, 7, 9, 10], chords: [[0, 2, 4, 6], [3, 5, 7, 9], [5, 7, 9, 11], [4, 6, 8, 10]] }, // dorian: curiosity
  { root: 53, scale: [0, 2, 4, 6, 7, 9, 11], chords: [[0, 2, 4, 6], [1, 3, 5, 7], [4, 6, 8, 9], [2, 4, 6, 8]] },  // lydian: wonder
  { root: 48, scale: [0, 2, 3, 5, 7, 8, 10], chords: [[0, 2, 4, 6], [5, 7, 9, 11], [3, 5, 7, 9], [6, 8, 10, 11]] }, // aeolian: unease
  { root: 52, scale: [0, 1, 3, 5, 7, 8, 10], chords: [[0, 2, 4, 7], [1, 3, 5, 7], [3, 5, 7, 9], [1, 3, 6, 8]] },  // phrygian: sealed doors
  { root: 49, scale: [0, 2, 3, 5, 7, 8, 11], chords: [[0, 2, 4, 6], [3, 5, 7, 9], [5, 7, 9, 11], [4, 6, 8, 10]] }, // harmonic minor: reaction
  { root: 55, scale: [0, 2, 4, 5, 7, 9, 10], chords: [[0, 2, 4, 6], [6, 8, 10, 12], [3, 5, 7, 9], [4, 6, 8, 10]] }, // mixolydian: ascent
  { root: 46, scale: [0, 2, 3, 6, 7, 8, 11], chords: [[0, 2, 4, 6], [1, 3, 5, 7], [5, 7, 9, 11], [4, 6, 8, 10]] }, // the deepening
];

export class Audio {
  constructor(Ctx = window.AudioContext || window.webkitAudioContext) { this.Ctx = Ctx; this.vol = { music: 0.6, sfx: 0.9 }; this.mood = MOODS[0]; this.tension = 0; this.bar = 0; this.wavs = {}; }

  // Browsers only allow sound after a gesture; call this from the first tap.
  start(ctx) {
    if (this.ctx) { if (this.ctx.state === "suspended") this.ctx.resume?.(); return; }
    if (!ctx && !this.Ctx) return;
    const c = (this.ctx = ctx || new this.Ctx());
    this.master = c.createDynamicsCompressor(); this.master.threshold.value = -14; this.master.ratio.value = 5; this.master.attack.value = 0.004; this.master.release.value = 0.2;
    this.out = c.createGain(); this.out.gain.value = 1.7; this.master.connect(this.out).connect(c.destination);
    this.music = c.createGain(); this.music.gain.value = 0; this.sfx = c.createGain(); this.sfx.gain.value = this.vol.sfx;
    this.duck = c.createGain(); this.music.connect(this.duck).connect(this.master); this.sfx.connect(this.master);
    // hall: synthetic impulse, bright then dark
    const len = c.sampleRate * 3.2, ir = c.createBuffer(2, len, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); let lp = 0; for (let i = 0; i < len; i++) { const t = i / len; lp += ((Math.random() * 2 - 1) - lp) * (0.75 - 0.65 * t); d[i] = lp * (1 - t) ** 3.2; } }
    this.hall = c.createConvolver(); this.hall.buffer = ir; const hg = c.createGain(); hg.gain.value = 0.55; this.hall.connect(hg).connect(this.master);
    this.echo = c.createDelay(1); this.echo.delayTime.value = 0.42; const fb = c.createGain(); fb.gain.value = 0.36; const el = c.createBiquadFilter(); el.type = "lowpass"; el.frequency.value = 2400;
    this.echo.connect(el).connect(fb).connect(this.echo); el.connect(this.hall); el.connect(this.music);
    this.padF = c.createBiquadFilter(); this.padF.type = "lowpass"; this.padF.frequency.value = 700; this.padF.Q.value = 0.6; this.padF.connect(this.music); const ps = c.createGain(); ps.gain.value = 0.5; this.padF.connect(ps).connect(this.hall);
    const nb = (this.noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate)); const nd = nb.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    this.music.gain.setTargetAtTime(this.vol.music, c.currentTime, 1.6);
    this.next = c.currentTime + 0.1;
    if (!ctx) {
      this.timer = setInterval(() => this._schedule(), 400); this._schedule();
      for (const [k, f] of Object.entries({ cork: "bottle_opened", hint: "Hint Appear 02" })) fetch(new URL(`../../assets/sfx/${f}.wav`, import.meta.url)).then((r) => r.arrayBuffer()).then((b) => c.decodeAudioData(b)).then((b) => (this.wavs[k] = b)).catch(() => {});
    }
  }
  setVolumes(v) { Object.assign(this.vol, v); if (!this.ctx) return; const t = this.ctx.currentTime; this.music.gain.setTargetAtTime(this.vol.music, t, 0.1); this.sfx.gain.setTargetAtTime(this.vol.sfx, t, 0.05); }
  setMood(i) { this.mood = MOODS[Math.min(i, MOODS.length - 1)]; }
  setTension(v) { this.tension = v; if (this.ctx) this.padF.frequency.setTargetAtTime(700 + v * 1500, this.ctx.currentTime, 1.2); }
  suspend(on) { if (this.ctx) on ? this.ctx.suspend() : this.ctx.resume(); }
  deg(d, oct = 0) { d = Math.round(d); const s = this.mood.scale; return this.mood.root + 12 * oct + s[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7); }

  /* ---------------- Score ---------------- */
  _schedule() { if (this.ctx.state !== "running") { this.next = Math.max(this.next, this.ctx.currentTime + 0.1); return; } while (this.next < this.ctx.currentTime + 1.4) { this._barAt(this.next); this.next += this.barLen(); this.bar++; } }
  barLen() { return 6.4 - this.tension * 1.6; }
  _barAt(t) {
    const c = this.ctx, L = this.barLen(), ch = this.mood.chords[this.bar % 4], T = this.tension;
    ch.forEach((d, i) => { // pad: detuned pairs, slow swell
      for (const det of [-6, 7]) { const o = c.createOscillator(), g = c.createGain(), p = c.createStereoPanner(); o.type = i % 2 ? "triangle" : "sawtooth"; o.frequency.value = NOTE(this.deg(d, 0)); o.detune.value = det + (Math.random() * 4 - 2); p.pan.value = (i - 1.5) * 0.35 * Math.sign(det); const a = i % 2 ? 0.05 : 0.021; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + L * 0.42); g.gain.linearRampToValueAtTime(0, t + L * 1.28); o.connect(g).connect(p).connect(this.padF); o.start(t); o.stop(t + L * 1.3); }
    });
    const b = c.createOscillator(), bg = c.createGain(); b.frequency.value = NOTE(this.deg(ch[0], -1)); bg.gain.setValueAtTime(0, t); bg.gain.linearRampToValueAtTime(0.13, t + 0.5); bg.gain.linearRampToValueAtTime(0, t + L * 1.05); b.connect(bg).connect(this.music); b.start(t); b.stop(t + L * 1.1);
    const steps = 16; let last = -9; // celesta: sparse, never the same twice
    for (let s = 0; s < steps; s++) { if (Math.random() > (s % 4 === 0 ? 0.42 : 0.17) + T * 0.2) continue; let d = ch[(Math.random() * 4) | 0] + (Math.random() < 0.35 ? 7 : 0); if (d === last) d += 2; last = d; this._bell(t + (s * L) / steps + Math.random() * 0.02, NOTE(this.deg(d, 1)), 0.032 + Math.random() * 0.028, 1.7, this.echo, Math.random() * 1.2 - 0.6); }
    if (T > 0.25) for (let s = 0; s < 8; s++) { const o = c.createOscillator(), g = c.createGain(), w = t + (s * L) / 8; o.type = "triangle"; o.frequency.setValueAtTime(NOTE(this.deg(ch[0], -1)) * 1.5, w); o.frequency.exponentialRampToValueAtTime(NOTE(this.deg(ch[0], -1)), w + 0.06); g.gain.setValueAtTime(0.16 * T * (s % 2 ? 0.55 : 1), w); g.gain.exponentialRampToValueAtTime(0.001, w + 0.34); o.connect(g).connect(this.music); o.start(w); o.stop(w + 0.36); }
  }

  /* ---------------- Voices ---------------- */
  _bell(t, f, a, dur, dest, pan = 0) {
    const c = this.ctx, g = c.createGain(), p = c.createStereoPanner(), o = c.createOscillator(), m = c.createOscillator(), mg = c.createGain(); o.frequency.value = f; m.frequency.value = f * 3.01; mg.gain.setValueAtTime(f * 1.5, t); mg.gain.exponentialRampToValueAtTime(f * 0.02, t + dur * 0.4);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0004, t + dur); p.pan.value = pan; m.connect(mg).connect(o.frequency); o.connect(g).connect(p); p.connect(dest || this.sfx); if (dest === this.echo) p.connect(this.music); else p.connect(this.hall); o.start(t); m.start(t); o.stop(t + dur); m.stop(t + dur);
  }
  _glass(t, f, a, dur = 0.5) { [1, 2.76, 5.4, 8.9].forEach((k, i) => { const c = this.ctx, o = c.createOscillator(), g = c.createGain(); if (f * k > 15000) return; o.frequency.value = f * k * (1 + Math.random() * 0.004); g.gain.setValueAtTime(1.5 * a / (i * 1.4 + 1), t); g.gain.exponentialRampToValueAtTime(0.0003, t + dur / (i * 0.8 + 1)); o.connect(g); g.connect(this.sfx); g.connect(this.hall); o.start(t); o.stop(t + dur); }); }
  _hiss(t, dur, a, f0, f1, q = 1, type = "bandpass") { const c = this.ctx, s = c.createBufferSource(), fl = c.createBiquadFilter(), g = c.createGain(); s.buffer = this.noise; s.loop = true; fl.type = type; fl.Q.value = q; fl.frequency.setValueAtTime(f0, t); fl.frequency.exponentialRampToValueAtTime(f1, t + dur); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + Math.min(0.05, dur * 0.2)); g.gain.setValueAtTime(a, t + dur * 0.75); g.gain.linearRampToValueAtTime(0, t + dur); s.connect(fl).connect(g).connect(this.sfx); s.start(t, Math.random()); s.stop(t + dur + 0.02); return g; }
  _wav(k, a = 0.5) { const b = this.wavs[k]; if (!b) return; const s = this.ctx.createBufferSource(), g = this.ctx.createGain(); s.buffer = b; g.gain.value = a; s.connect(g).connect(this.sfx); s.start(); }
  // Sound is garnish: a failure here must never interrupt a move.
  static guard(a) { for (const k of ["select", "deselect", "pour", "refuse", "complete", "stopper", "release", "reveal", "tremor", "shatter", "victory", "star", "fail", "rewind", "hint", "ui", "whoosh", "chapter", "blip", "start", "setTension", "setVolumes"]) { const f = a[k].bind(a); a[k] = (...x) => { try { return f(...x); } catch (e) { console.warn("audio", k, e); } }; } return a; }
  get ok() { return this.ctx && (this.ctx.state === "running" || this.offline); }
  get t() { return this.at ?? this.ctx.currentTime + 0.005; }

  /* ---------------- Effects ---------------- */
  select(fill = 0) { if (this.ok) this._glass(this.t, NOTE(this.deg(4 - fill * 2, 2)), 0.055, 0.45); }
  deselect() { if (this.ok) this._glass(this.t, NOTE(this.deg(0, 2)), 0.03, 0.25); }
  // The pitch of a filling bottle rises because the air column above it shrinks. So does this.
  pour(dur, f0, f1) {
    if (!this.ok) return; const t = this.t, c = this.ctx, p0 = 300 / (1.18 - f0), p1 = 300 / (1.18 - f1); this._hiss(t, dur + 0.12, 0.15, p0 * 2.2, p1 * 2.4, 1.4); this._hiss(t, dur + 0.1, 0.21, p0, p1, 13);
    for (let k = 0; k < dur * 26; k++) { const w = t + 0.03 + Math.random() * dur, q = (w - t) / dur, f = (p0 + (p1 - p0) * q) * (1 + Math.random() * 1.1), o = c.createOscillator(), g = c.createGain(); o.frequency.setValueAtTime(f, w); o.frequency.exponentialRampToValueAtTime(f * 1.7, w + 0.045); g.gain.setValueAtTime(0, w); g.gain.linearRampToValueAtTime(0.03 + Math.random() * 0.045, w + 0.004); g.gain.exponentialRampToValueAtTime(0.0005, w + 0.05); o.connect(g).connect(this.sfx); o.start(w); o.stop(w + 0.06); }
  }
  refuse() { if (!this.ok) return; const t = this.t; this._glass(t, 1510, 0.10, 0.16); this._glass(t + 0.06, 1240, 0.09, 0.2); }
  complete(combo = 1) { if (!this.ok) return; const t = this.t + 0.02, b = Math.min(7, (combo - 1) * 2); [0, 2, 4, 7].forEach((d, i) => this._bell(t + i * 0.065, NOTE(this.deg(d + b, 1)), 0.15, 1.3, null, i * 0.3 - 0.45)); this._hiss(t, 0.5, 0.03, 3000, 9000, 0.6); }
  stopper() { if (!this.ok) return; const t = this.t, c = this.ctx, o = c.createOscillator(), g = c.createGain(); o.frequency.setValueAtTime(240, t); o.frequency.exponentialRampToValueAtTime(90, t + 0.08); g.gain.setValueAtTime(0.26, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.12); o.connect(g).connect(this.sfx); o.start(t); o.stop(t + 0.13); this._glass(t, 2100, 0.06, 0.35); }
  release() { if (!this.ok) return; this._wav("cork", 0.7); [0, 4, 7, 9, 11].forEach((d, i) => this._bell(this.t + 0.1 + i * 0.05, NOTE(this.deg(d, 1)), 0.09, 1.6)); }
  reveal() { if (this.ok) { this._hiss(this.t, 0.45, 0.05, 900, 4200, 2); this._bell(this.t + 0.08, NOTE(this.deg(9, 1)), 0.055, 0.9); } }
  tremor(stage) { if (!this.ok) return; const t = this.t; for (let i = 0; i < 3 + stage * 2; i++) this._glass(t + i * 0.055 + Math.random() * 0.02, 900 + Math.random() * 900, 0.03 + stage * 0.016, 0.14); this._bell(t, NOTE(this.deg(1, 0)), 0.05 * stage, 0.9); }
  shatter() { if (!this.ok) return; const t = this.t, c = this.ctx; this._hiss(t, 0.5, 0.4, 5200, 1800, 0.5); for (let i = 0; i < 26; i++) this._glass(t + Math.random() ** 2 * 0.8, 1700 + Math.random() * 4200, 0.075, 0.2 + Math.random() * 0.4); const o = c.createOscillator(), g = c.createGain(); o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(28, t + 0.9); g.gain.setValueAtTime(0.6, t); g.gain.exponentialRampToValueAtTime(0.001, t + 1); o.connect(g).connect(this.sfx); o.start(t); o.stop(t + 1); this._dip(0.15, 1.4); }
  victory() { if (!this.ok) return; const t = this.t; this._dip(0.35, 2.6); [0, 2, 4, 7, 9, 11, 14].forEach((d, i) => this._bell(t + i * 0.085, NOTE(this.deg(d, 1)), 0.13, 2.4, null, (i % 3) * 0.5 - 0.5)); [0, 4, 7, 9].forEach((d) => { const c = this.ctx, o = c.createOscillator(), g = c.createGain(), f = c.createBiquadFilter(); o.type = "sawtooth"; f.type = "lowpass"; f.frequency.setValueAtTime(300, t); f.frequency.linearRampToValueAtTime(2600, t + 0.7); o.frequency.value = NOTE(this.deg(d, 0)); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.05, t + 0.5); g.gain.linearRampToValueAtTime(0, t + 2.6); o.connect(f).connect(g); g.connect(this.sfx); g.connect(this.hall); o.start(t); o.stop(t + 2.7); }); }
  star(n) { if (!this.ok) return; const t = this.t; this._bell(t, NOTE(this.deg([4, 7, 11][n], 1)), 0.2, 1.8); this._glass(t, NOTE(this.deg([4, 7, 11][n], 3)), 0.06, 0.6); }
  fail() { if (!this.ok) return; const t = this.t; [4, 3, 1, 0].forEach((d, i) => this._bell(t + i * 0.2, NOTE(this.deg(d, 0)), 0.13, 1.5)); this._dip(0.4, 2); }
  rewind() { if (!this.ok) return; const t = this.t; this._hiss(t, 0.5, 0.10, 4200, 420, 3); for (let i = 0; i < 6; i++) this._bell(t + i * 0.05, NOTE(this.deg(11 - i * 2, 1)), 0.05, 0.4); }
  hint() { if (this.ok) { if (this.wavs.hint) this._wav("hint", 0.45); else this._bell(this.t, NOTE(this.deg(9, 1)), 0.1, 1.4); } }
  ui() { if (this.ok) this._glass(this.t, 2350, 0.028, 0.09); }
  whoosh() { if (this.ok) this._hiss(this.t, 0.55, 0.075, 320, 2200, 0.8); }
  chapter() { if (!this.ok) return; const t = this.t; this._dip(0.5, 3); [0, 4, 7].forEach((d, i) => this._bell(t + i * 0.03, NOTE(this.deg(d, -1)), 0.22, 4.5)); this._hiss(t, 2.4, 0.05, 180, 1500, 0.7); }
  blip(mood) { if (!this.ok) return; const t = this.t, c = this.ctx, o = c.createOscillator(), g = c.createGain(), f = c.createBiquadFilter(), hot = mood === "furious" || mood === "frustrated"; o.type = "sawtooth"; f.type = "bandpass"; f.Q.value = 3; f.frequency.value = 520 + Math.random() * 700; const h = (hot ? 150 : 108) * (1 + Math.random() * 0.28); o.frequency.setValueAtTime(h * 1.12, t); o.frequency.exponentialRampToValueAtTime(h, t + 0.05); g.gain.setValueAtTime(hot ? 0.5 : 0.36, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.065); o.connect(f).connect(g).connect(this.sfx); o.start(t); o.stop(t + 0.07); }
  _dip(to, dur) { const g = this.duck.gain, t = this.t; g.cancelScheduledValues(t); g.setTargetAtTime(to, t, 0.05); g.setTargetAtTime(1, t + dur * 0.6, dur * 0.35); }
}
