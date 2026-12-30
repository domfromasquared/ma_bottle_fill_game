// src/gfx/renderer.js
// The stage: one WebGL2 canvas that draws the laboratory, the vessels, the liquid and the
// Alchemist. It owns only *appearance*. The game tells it what happened; it never decides
// what is legal. All positions are CSS pixels, y down.

import * as S from "./shaders.js";
import { ELEMENTS } from "../../element_schema.js";
import { prefersReducedMotion, damp, clamp01, lerp } from "../game/motion.js";

const SYMS = Object.keys(ELEMENTS);
const ROLES = ["foundational", "structural", "catalyst", "transmission", "conversion", "stabilizer", "volatile"];
const MAXL = 7, MAXP = 1400;
const srgb = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export function linearColour(hex) {
  const n = parseInt(hex.slice(1), 16);
  const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => srgb(v / 255));
  // Very dark canon colours (Pain, Positioning) need a floor to stay readable as liquid.
  const l = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2], k = l < 0.09 ? Math.sqrt(0.09 / Math.max(l, 0.012)) : 1;
  const g = l > 0.45 ? lerp(1, 0.62, clamp01((l - 0.45) / 0.5)) : 1; // and near-whites a ceiling, or they bloom to nothing
  return c.map((v) => Math.min(1, v * k + 0.004) * g);
}

/* ---------------- Vessel geometry shared with the shader ---------------- */
const C0 = 0.4; // projections are measured from here, matching the shader
const LIP = { x: 0.066, y: 0.985 };
function rbox(x, y, cx, cy, bx, by, r) {
  const dx = Math.abs(x - cx) - bx + r, dy = Math.abs(y - cy) - by + r;
  return Math.min(Math.max(dx, dy), 0) + Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) - r;
}
function inner(x, y) {
  const n = rbox(x, y, 0, 0.9, 0.066, 0.14, 0.004), b = rbox(x, y, 0, 0.405, 0.126, 0.385, 0.05), k = 0.075;
  const h = clamp01(0.5 + (0.5 * (b - n)) / k);
  return lerp(b, n, h) - k * h * (1 - h);
}
// Quasi-random points filling the chamber: volume under any tilted surface = a quantile.
const PTS = (() => {
  const p = []; let i = 0;
  while (p.length < 3000) { i++; const x = ((i * 0.7548776662) % 1) * 0.28 - 0.14, y = (i * 0.5698402910) % 1; if (y < 0.985 && inner(x, y) < 0) p.push(x, y); }
  return new Float32Array(p);
})();
const NP = PTS.length / 2;
const FULL = (() => { let n = 0; for (let i = 0; i < NP; i++) if (PTS[i * 2 + 1] < 0.765) n++; return n / NP; })();
function project(out, ang) {
  const ux = -Math.sin(ang), uy = Math.cos(ang);
  for (let i = 0; i < NP; i++) out[i] = PTS[i * 2] * ux + (PTS[i * 2 + 1] - C0) * uy;
  return out.sort();
}
const UPRIGHT = project(new Float32Array(NP), 0);
// How far a vessel must lean before a given volume reaches the lip.
const TILT = (() => {
  const t = [];
  for (let d = 0; d <= 112; d += 2) {
    const a = (d * Math.PI) / 180, h = -Math.sin(a) * LIP.x + Math.cos(a) * (LIP.y - C0);
    let n = 0; const ux = -Math.sin(a), uy = Math.cos(a);
    for (let i = 0; i < NP; i++) if (PTS[i * 2] * ux + (PTS[i * 2 + 1] - C0) * uy < h) n++;
    t.push([a, n / NP]);
  }
  return t;
})();
function tiltFor(vol) {
  for (let i = 1; i < TILT.length; i++) if (TILT[i][1] <= vol) {
    const [a0, v0] = TILT[i - 1], [a1, v1] = TILT[i];
    return lerp(a0, a1, v0 === v1 ? 1 : (v0 - vol) / (v0 - v1));
  }
  return TILT[TILT.length - 1][0];
}

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const easeOut = (t) => 1 - (1 - t) ** 3;
const rand = (a = 1, b) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a));

/* ---------------- Procedural textures ---------------- */
function noiseTexture() {
  const N = 256, d = new Uint8Array(N * N * 4);
  for (let ch = 0; ch < 4; ch++) {
    const f = new Float32Array(N * N);
    for (let o = 0, amp = 1; o < 4; o++, amp *= 0.5) {
      const G = 8 << o, g = Float32Array.from({ length: G * G }, Math.random), k = G / N;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const fx = x * k, fy = y * k, x0 = fx | 0, y0 = fy | 0, sx = fx - x0, sy = fy - y0;
        const u = sx * sx * (3 - 2 * sx), v = sy * sy * (3 - 2 * sy), x1 = (x0 + 1) % G, y1 = (y0 + 1) % G;
        f[y * N + x] += amp * lerp(lerp(g[y0 * G + x0], g[y0 * G + x1], u), lerp(g[y1 * G + x0], g[y1 * G + x1], u), v);
      }
    }
    let lo = 9, hi = -9; for (const v of f) { if (v < lo) lo = v; if (v > hi) hi = v; }
    for (let i = 0; i < f.length; i++) d[i * 4 + ch] = (255 * (f[i] - lo)) / (hi - lo);
  }
  return { N, d };
}
function glyphAtlas() {
  const c = document.createElement("canvas"); c.width = 1024; c.height = 512;
  const x = c.getContext("2d"); x.textAlign = "center"; x.textBaseline = "middle"; x.fillStyle = "#fff";
  const put = (i, t, font) => { x.font = font; x.fillText(t, (i % 8) * 128 + 64, ((i / 8) | 0) * 128 + 68); };
  SYMS.forEach((s, i) => put(i, s[0] + s[1].toLowerCase(), "700 84px 'Avenir Next','Futura','Trebuchet MS',sans-serif"));
  put(30, "?", "700 104px 'Iowan Old Style','Palatino',Georgia,serif");
  return c;
}
// The Great Seal: the periodic table of marketing, inscribed around the lab's circle.
function sigil() {
  const c = document.createElement("canvas"); c.width = c.height = 1024; const x = c.getContext("2d");
  x.fillStyle = "#000"; x.fillRect(0, 0, 1024, 1024); x.translate(512, 512); x.globalCompositeOperation = "lighter";
  const ring = (r, w, col) => { x.strokeStyle = col; x.lineWidth = w; x.beginPath(); x.arc(0, 0, r, 0, 7); x.stroke(); };
  const poly = (n, r, a, w, col, skip = 1) => { x.strokeStyle = col; x.lineWidth = w; for (let g = 0; g < (skip > 1 && n % skip === 0 ? skip : 1); g++) { x.beginPath(); for (let i = 0; i <= n; i++) { const t = a + (6.28318 * (i * skip + g)) / n; x[i ? "lineTo" : "moveTo"](Math.cos(t) * r, Math.sin(t) * r); } x.stroke(); } };
  const R = "#f00", Gc = "#0f0";
  ring(500, 3, R); ring(488, 1.5, R); ring(412, 2, R); ring(300, 1.5, R);
  for (let i = 0; i < 150; i++) { const a = (i * 6.28318) / 150, l = i % 6 ? 6 : 15; x.strokeStyle = R; x.lineWidth = i % 6 ? 1 : 2.4; x.beginPath(); x.moveTo(Math.cos(a) * 412, Math.sin(a) * 412); x.lineTo(Math.cos(a) * (412 - l), Math.sin(a) * (412 - l)); x.stroke(); }
  x.fillStyle = R; x.font = "600 42px 'Iowan Old Style',Palatino,Georgia,serif"; x.textAlign = "center"; x.textBaseline = "middle";
  SYMS.forEach((s, i) => { x.save(); x.rotate((i * 6.28318) / SYMS.length); x.fillText(s[0] + s[1].toLowerCase(), 0, -450); x.restore(); });
  poly(6, 412, 0.5236, 2, R, 2); poly(4, 300, 0, 1.4, R);
  for (let i = 0; i < 6; i++) { const a = 0.5236 + (i * 6.28318) / 6; x.save(); x.translate(Math.cos(a) * 240, Math.sin(a) * 240); x.strokeStyle = R; x.lineWidth = 1.6; x.beginPath(); x.arc(0, 0, 30, 0, 7); x.stroke(); x.beginPath(); const up = i % 2 ? 1 : -1; x.moveTo(0, up * 18); x.lineTo(16, -up * 10); x.lineTo(-16, -up * 10); x.closePath(); x.stroke(); if (i > 2) { x.beginPath(); x.moveTo(-12, 0); x.lineTo(12, 0); x.stroke(); } x.restore(); }
  ring(480, 2, Gc); ring(455, 1, Gc); poly(7, 455, -1.5708, 2, Gc, 3); ring(190, 2, Gc); for (let i = 0; i < 49; i++) { const a = (i * 6.28318) / 49; x.fillStyle = Gc; x.beginPath(); x.arc(Math.cos(a) * 467, Math.sin(a) * 467, i % 7 ? 1.6 : 5, 0, 7); x.fill(); }
  return c;
}

/* ================= Renderer ================= */
export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = (this.gl = canvas.getContext("webgl2", { alpha: false, antialias: false, powerPreference: "high-performance" }));
    if (!gl) throw new Error("webgl2");
    this.hdr = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
    this.time = 0; this.scale = 1; this.maxScale = 2; this.auto = true; this.frameMs = []; this.fps = 60;
    this.vessels = []; this.pours = []; this.parts = []; this.shelves = [];
    this.pal = { a: [0.05, 0.07, 0.2], b: [0.1, 0.3, 0.5], c: [0.3, 0.8, 0.9] }; this.palTo = structuredClone(this.pal);
    this.danger = 0; this.dangerTo = 0; this.pulse = 0; this.focus = 0; this.focusTo = 0; this.fade = 0; this.fadeTo = 1;
    this.wave = { x: 0, y: 0, r: 0, a: 0 }; this.shake = 0; this.glyphs = 1; this.par = [0, 0]; this.parTo = [0, 0]; this.stage = { x: 0, y: 0, w: 1, h: 1 };
    this.ma = { on: 0, to: 0, mix: 1, mood: null, prev: null, talk: 0, rect: [0, 0, 1, 1], lean: 0, temper: 0 }; this.maTex = {};
    this._init();
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener("webglcontextrestored", () => { this.lost = false; this.maTex = {}; this.fb = null; this._init(); this.resize(); if (this.ma.mood) this.loadMA(this.ma.mood); });
  }

  _init() {
    const gl = this.gl;
    const prog = (vs, fs, attribs = { a: 0 }) => {
      const p = gl.createProgram();
      for (const [t, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error("shader: " + gl.getShaderInfoLog(s));
        gl.attachShader(p, s);
      }
      for (const [n, i] of Object.entries(attribs)) gl.bindAttribLocation(p, i, n);
      gl.linkProgram(p);
      const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
      for (let i = 0; i < n; i++) { const nm = gl.getActiveUniform(p, i).name.replace("[0]", ""); u[nm] = gl.getUniformLocation(p, nm); }
      return { p, u };
    };
    this.P = {
      bg: prog(S.QUAD_VS, S.BG_FS), copy: prog(S.QUAD_VS, S.COPY_FS), shelf: prog(S.RECT_VS, S.SHELF_FS),
      vessel: prog(S.VESSEL_VS, S.VESSEL_FS), stopper: prog(S.VESSEL_VS, S.STOPPER_FS), stream: prog(S.STREAM_VS, S.STREAM_FS),
      part: prog(S.PART_VS, S.PART_FS, { a: 0, i0: 1, i1: 2, i2: 3 }), down: prog(S.QUAD_VS, S.DOWN_FS), up: prog(S.QUAD_VS, S.UP_FS),
      final: prog(S.QUAD_VS, S.FINAL_FS), ma: prog(S.MA_VS, S.MA_FS),
    };
    const buf = (d) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, d, gl.DYNAMIC_DRAW); return b; };
    this.quad = gl.createVertexArray(); gl.bindVertexArray(this.quad);
    const qb = buf(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.partData = new Float32Array(MAXP * 10);
    this.partVao = gl.createVertexArray(); gl.bindVertexArray(this.partVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, qb); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.partBuf = buf(this.partData);
    for (const [i, n, o] of [[1, 4, 0], [2, 4, 16], [3, 2, 32]]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 40, o); gl.vertexAttribDivisor(i, 1); }
    this.streamData = new Float32Array(26 * 3 * 2);
    this.streamVao = gl.createVertexArray(); gl.bindVertexArray(this.streamVao); this.streamBuf = buf(this.streamData);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    const nt = noiseTexture();
    this.noise = this._tex(nt.N, nt.N, nt.d, true);
    this.atlas = this._tex(0, 0, glyphAtlas(), false); this.sig = this._tex(0, 0, sigil(), false);
    this.blank = this._tex(1, 1, new Uint8Array(4), false);
  }
  _tex(w, h, src, repeat, premul) {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !!premul);
    if (ArrayBuffer.isView(src)) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const m = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE; gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, m); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, m);
    return t;
  }
  _fbo(w, h) {
    const gl = this.gl, tex = gl.createTexture(); w = Math.max(1, w | 0); h = Math.max(1, h | 0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (this.hdr) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { f, tex, w, h };
  }

  resize() {
    const gl = this.gl; this.W = window.innerWidth; this.H = window.innerHeight;
    this.scale = Math.min(this.maxScale, window.devicePixelRatio || 1) * (this.adapt ?? 1);
    const w = Math.round(this.W * this.scale), h = Math.round(this.H * this.scale);
    if (this.fb && this.canvas.width === w && this.canvas.height === h) return;
    this.canvas.width = w; this.canvas.height = h;
    if (this.fb) for (const t of [this.fb.scene, this.fb.refr, this.fb.bg, ...this.fb.bloom, ...this.fb.blur]) { gl.deleteFramebuffer(t.f); gl.deleteTexture(t.tex); }
    const chain = (n, s) => Array.from({ length: n }, (_, i) => this._fbo(w / (s << i), h / (s << i)));
    const bs = Math.min(0.62, 900 / Math.max(w, h));
    this.fb = { scene: this._fbo(w, h), refr: this._fbo(w, h), bg: this._fbo(w * bs, h * bs), bloom: chain(6, 2), blur: chain(4, 4) };
  }

  /* ---------------- Board ---------------- */
  setBoard({ board, hidden, elements, reaction }) {
    this.board = board; this.elements = elements; this.hot = reaction ? reaction.colour : -1;
    this.colours = elements.map((s) => linearColour(ELEMENTS[s].color));
    this.roles = elements.map((s) => ROLES.indexOf(ELEMENTS[s].role)); this.symIdx = elements.map((s) => SYMS.indexOf(s));
    this.pours = [];
    this.vessels = board.bottles.map((_, i) => this._vessel(i));
    this.syncBoard(hidden); this.layout();
  }
  _vessel(i) {
    return { i, x: 0, y: 0, dx: 0, dy: 0, ang: 0, lift: 0, sel: 0, selTo: 0, done: 0, flash: 0, stage: 0, lock: 0, hint: 0, hintTo: 0, wave: 0, slosh: 0, sv: 0, layers: [], seed: rand(), px: null, buf: new Float32Array(NP), bufAng: null, lev: [], enter: -0.05 * i - 0.1, drop: null, busy: 0, wob: 0, jolt: 0, dead: 0 };
  }
  // Hard sync of appearance to logic (level start, undo). Pours animate instead.
  syncBoard(hidden) {
    const { bottles, cap, locked } = this.board;
    this.vessels.forEach((v, i) => {
      v.layers = []; v.busy = 0; v.dead = 0; v.hop = 0; v.ang = 0; v.flash = 0; delete v.lockTo;
      bottles[i].forEach((c, s) => {
        const hid = !!hidden[i][s], t = v.layers[v.layers.length - 1];
        if (t && t.c === c && !hid && !t.hidTo) t.v++; else v.layers.push({ c, v: 1, hid: hid ? 1 : 0, hidTo: hid ? 1 : 0 });
      });
      const full = bottles[i].length === cap && bottles[i].every((c) => c === bottles[i][0]);
      v.done = full ? 1 : 0; v.drop = full ? { t: 1, kind: 0 } : locked[i] ? { t: 1, kind: 1 } : null; v.lock = locked[i] ? 1 : 0; v.stage = 0; v.selTo = 0; v.hintTo = 0;
    });
    this.pours = [];
  }
  reveal(hidden) {
    this.vessels.forEach((v, i) => { let s = 0; for (const l of v.layers) { if (l.hidTo && !hidden[i][s]) { l.hidTo = 0; const p = this.at(v, 0, 0.6); this.puff(p.x, p.y, [0.35, 0.3, 0.6], 10); } s += Math.max(1, Math.round(l.v)); } });
  }
  addVessel() { const v = this._vessel(this.vessels.length); v.enter = -0.05; this.vessels.push(v); this.layout(true); }

  setStage(r) { this.stage = r; this.layout(true); }
  clear() { this.vessels = []; this.pours = []; this.shelves = []; }
  layout(glide) {
    const n = this.vessels.length, { x, y, w, h } = this.stage; if (!n) return;
    let best = null;
    for (let r = 1; r <= Math.min(4, n); r++) {
      const per = Math.ceil(n / r), H = Math.min(w / per / 0.395, h / r / 1.27, 400);
      if (!best || H > best.H * 1.02) best = { r, per, H };
    }
    const { r, H } = best, rowH = Math.min(h / r, H * 1.36), top = y + (h - rowH * r) / 2;
    const cell = Math.min(H * 0.56, w / best.per); this.vhTo = H; if (!glide || !this.vh) this.vh = H; this.shelves = [];
    let k = 0;
    for (let q = 0; q < r; q++) {
      const cnt = Math.floor(n / r) + (q < n % r ? 1 : 0), by = top + rowH * (q + 1) - Math.max(26, rowH * 0.05), row = [];
      for (let c = 0; c < cnt; c++, k++) { const v = this.vessels[k], nx = x + w / 2 + (c - (cnt - 1) / 2) * cell; if (glide && v.x) { v.dx += v.x - nx; v.dy += v.y - by; } v.x = nx; v.y = by; row.push(k); }
      const sw = Math.min(w + 20, best.per * cell + 70); this.shelves.push({ x: x + w / 2 - sw / 2, y: by - 9, w: sw, row, cell });
    }
    this.onLayout?.();
  }
  // Local vessel coordinates → screen.
  at(v, lx, ly) { const c = Math.cos(v.ang), s = Math.sin(v.ang), H = this.vh; return { x: v.x + v.dx + (lx * c + ly * s) * H, y: v.y + v.dy - v.lift * H - (ly * c - lx * s) * H }; }
  surfaceY(v) { const l = v.lev[v.layers.length - 1]; return v.y + v.dy - v.lift * this.vh - ((l ?? -C0 + 0.02) + C0) * this.vh; }
  hitRect(i) { const v = this.vessels[i], H = this.vh; return { x: v.x - H * 0.2, y: v.y - H * 1.08, w: H * 0.4, h: H * 1.16 }; }

  select(i) { this.vessels.forEach((v, k) => { const on = k === i; if (on && !v.selTo) { v.wave = Math.max(v.wave, 0.7); v.sv += rand(-1, 1) * 1.2; } v.selTo = on ? 1 : 0; }); }
  hint(a, b) { this.vessels.forEach((v, k) => (v.hintTo = k === a || k === b ? 1 : 0)); }
  refuse(...is) { for (const i of is) { const v = this.vessels[i]; if (v) { v.jolt = 1; v.wave = Math.max(v.wave, 0.8); } } }
  setStages(st) { this.vessels.forEach((v, i) => (v.stage = st[i] || 0)); }

  /* ---------------- Pouring ---------------- */
  pour(from, to, colour, amount, { onFlow, onLand, onDone } = {}) {
    const a = this.vessels[from], b = this.vessels[to];
    a.busy++; b.busy++; a.selTo = 0;
    if (prefersReducedMotion()) { this._move(a, b, colour, amount); a.busy--; b.busy--; onFlow?.(0.1); onLand?.(); onDone?.(); return; }
    const flow = 0.13 + 0.125 * amount;
    this.pours.push({ a, b, colour, amount, left: amount, t: 0, phase: 0, flow, dir: this._side(a, b), from: { dx: a.dx, dy: a.dy }, onFlow, onLand, onDone, spd: 0 });
  }
  // Lean in from wherever the screen has room for a tilted vessel; prefer the side it came from.
  _side(a, b) {
    const room = this.vh * 0.92, near = Math.sign(b.x - a.x) || (b.x > this.W / 2 ? 1 : -1), l = b.x, r = this.W - b.x;
    if ((near > 0 ? l : r) >= room) return near;
    return (near > 0 ? r : l) > (near > 0 ? l : r) + 4 ? -near : near;
  }
  _take(v, amt) { // drain from the top; hidden layers of the same colour reveal as they flow
    while (amt > 1e-6 && v.layers.length) { const l = v.layers[v.layers.length - 1], d = Math.min(l.v, amt); l.v -= d; l.hidTo = 0; amt -= d; if (l.v < 1e-4) v.layers.pop(); }
  }
  _give(v, c, amt) { let l = v.layers[v.layers.length - 1]; if (!l || l.c !== c) v.layers.push((l = { c, v: 0, hid: 0, hidTo: 0 })); l.v += amt; }
  _move(a, b, c, amt) { this._take(a, amt); this._give(b, c, amt); }
  _vol(v) { let s = 0; for (const l of v.layers) s += l.v; return (s / this.board.cap) * FULL; }

  _pourStep(p, dt) {
    const { a, b, dir } = p, H = this.vh; p.t += dt;
    const lip = { x: dir * 0.098, y: 0.972 };
    const anchor = () => ({ x: b.x + b.dx - dir * 0.052 * H, y: b.y + b.dy - H * 1.10 });
    const place = (ang) => { const c = Math.cos(ang), s = Math.sin(ang), q = anchor(); return { x: q.x - (lip.x * c + lip.y * s) * H - a.x, y: q.y + (lip.y * c - lip.x * s) * H - a.y + a.lift * H }; };
    const need = () => dir * Math.min(1.93, tiltFor(this._vol(a)) + 0.035);
    if (p.phase === 0) {
      const T = 0.27, k = ease(clamp01(p.t / T)); p.goal ??= need();
      a.ang = p.goal * k ** 1.6; const q = place(a.ang);
      a.dx = lerp(p.from.dx, q.x, k); a.dy = lerp(p.from.dy, q.y, k) - Math.sin(k * Math.PI) * H * 0.05;
      if (p.t >= T) { p.phase = 1; p.t = 0; p.onFlow?.(p.flow); }
    } else if (p.phase === 1) {
      const d = Math.min(p.left, (p.amount / p.flow) * dt); this._move(a, b, p.colour, d); p.left -= d;
      a.ang = damp(a.ang, need(), 26, dt); const q = place(a.ang); a.dx = q.x; a.dy = q.y;
      b.wave = Math.max(b.wave, 0.85); p.spd = Math.min(1, p.spd + dt * 14);
      if (Math.random() < dt * 46) { const y = this.surfaceY(b); this.emit({ x: b.x + b.dx + rand(-1, 1) * H * 0.05, y, vx: rand(-34, 34), vy: rand(-120, -40), size: rand(1.2, 2.8) * H / 220, col: this.colours[p.colour], a: 0.95, kind: 1, grav: 620, life: 0.34 }); }
      if (p.left <= 1e-6) { p.phase = 2; p.t = 0; p.a0 = a.ang; p.x0 = a.dx; p.y0 = a.dy; b.wave = 1.35; b.sv += dir * 1.6; b.wob = 1; p.onLand?.(); this._settle(a); this._settle(b); }
    } else {
      const T = 0.27, k = ease(clamp01(p.t / T)); a.ang = p.a0 * (1 - easeOut(clamp01(p.t / T))); a.dx = p.x0 * (1 - k); a.dy = p.y0 * (1 - k); p.spd = Math.max(0, p.spd - dt * 9);
      if (p.t >= T) { a.ang = a.dx = a.dy = 0; a.wave = Math.max(a.wave, 0.6); a.busy--; b.busy--; p.done = true; p.onDone?.(); }
    }
  }
  _settle(v) { for (const l of v.layers) if (Math.abs(l.v - Math.round(l.v)) < 0.02) l.v = Math.round(l.v); }
  isBusy(i) { return this.vessels[i]?.busy > 0; }
  get idle() { return !this.pours.length; }

  /* ---------------- Moments ---------------- */
  complete(i, combo = 1) {
    const v = this.vessels[i]; if (!v) return; const c = this.colours[v.layers[0]?.c ?? 0], m = this.at(v, 0, 0.98), H = this.vh;
    v.drop = { t: 0, kind: 0 }; v.flash = 1; v.done = 0.001; v.stage = 0; this.pulse = Math.min(1, this.pulse + 0.4 + combo * 0.12);
    for (let k = 0; k < 26 + combo * 8; k++) { const a = rand(-2.7, -0.44), s = rand(90, 330); this.emit({ x: m.x + rand(-6, 6), y: m.y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, size: rand(2, 5) * H / 220, col: k % 3 ? c.map((q) => q * 1.6 + 0.1) : [1.8, 1.25, 0.5], a: 1, kind: k % 4 ? 0 : 4, grav: 170, drag: 1.7, life: rand(0.6, 1.3) }); }
    this.emit({ x: m.x, y: v.y - H * 0.45, size: H * 0.16, grow: H * 1.5, col: c.map((q) => q * 0.8 + 0.12), a: 0.6, kind: 2, life: 0.6 });
  }
  release(is) { for (const i of is) { const v = this.vessels[i]; v.drop = null; v.lock = 0.99; v.lockTo = 0; const m = this.at(v, 0, 1); v.wob = 1; for (let k = 0; k < 22; k++) this.emit({ x: m.x, y: m.y, vx: rand(-190, 190), vy: rand(-330, -60), size: rand(2, 6) * this.vh / 220, col: [0.5, 0.04, 0.05], a: 1, kind: 3, grav: 760, rot: rand(6), vr: rand(-9, 9), life: rand(0.6, 1.1) }); this.puff(m.x, m.y, [0.9, 0.7, 0.35], 14); } }
  collapse(i) {
    const v = this.vessels[i]; if (!v) return; const H = this.vh; v.dead = 1; this.shake = 1; this.shock(v.x, v.y - H * 0.4, 1.5);
    for (let k = 0; k < 90; k++) { const p = this.at(v, rand(-0.13, 0.13), rand(0.02, 0.95)), l = v.layers[(rand(v.layers.length)) | 0]; const s = rand(60, 460), a = rand(6.28); this.emit({ x: p.x, y: p.y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 130, size: rand(2, 9) * H / 220, col: k % 2 ? this.colours[l?.c ?? 0] : [0.7, 0.85, 1], a: 1, kind: k % 2 ? 1 : 3, grav: 820, rot: rand(6), vr: rand(-12, 12), life: rand(0.7, 1.6) }); }
  }
  victory() {
    this.pulse = 1.5; const c = this.stage; this.shock(c.x + c.w / 2, c.y + c.h / 2, 1);
    this.vessels.forEach((v, n) => { if (!v.layers.length) return; const col = this.colours[v.layers[0].c]; setTimeout(() => { if (!this.vessels.includes(v)) return; v.flash = 0.8; v.hop = 1; const m = this.at(v, 0, 1.05); for (let k = 0; k < 20; k++) this.emit({ x: m.x, y: m.y, vx: rand(-60, 60), vy: rand(-460, -160), size: rand(2, 5.5) * this.vh / 220, col: k % 3 ? col.map((q) => q * 1.7 + 0.1) : [1.9, 1.4, 0.6], a: 1, kind: k % 3 ? 0 : 4, grav: 210, drag: 1.1, life: rand(0.9, 1.9) }); }, n * 70); });
  }
  puff(x, y, col, n = 12) { for (let k = 0; k < n; k++) { const a = rand(6.28), s = rand(20, 90); this.emit({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, size: rand(6, 16) * this.vh / 220, col, a: 0.35, kind: 0, drag: 2.5, life: rand(0.4, 0.9) }); } }
  shock(x, y, a = 1) { if (!prefersReducedMotion()) this.wave = { x, y, r: 0.01, a }; }
  emit(p) { if (this.parts.length >= MAXP || (prefersReducedMotion() && p.kind !== 2)) return; this.parts.push({ vx: 0, vy: 0, grav: 0, drag: 0, rot: 0, vr: 0, grow: 0, st: 1, t: 0, ...p }); }

  /* ---------------- The Alchemist ---------------- */
  loadMA(mood) {
    if (this.maTex[mood]) return this.maTex[mood];
    const e = (this.maTex[mood] = { tex: null }); const im = new Image(); im.decoding = "async";
    e.ready = new Promise((r) => { im.onload = () => { if (!this.gl.isContextLost()) e.tex = this._tex(0, 0, im, false, true); r(); }; im.onerror = r; });
    im.src = new URL(`../../assets/ma/${mood}.webp`, import.meta.url).href; return e;
  }
  showMA(mood, rect) {
    const m = this.ma; if (rect) m.rect = rect; const e = this.loadMA(mood);
    e.ready.then(() => { if (m.mood !== mood) { m.prev = m.on > 0.05 ? m.mood : mood; m.mood = mood; m.mix = m.prev === mood ? 1 : 0; m.lean += 0.03; } m.to = 1; });
  }
  hideMA() { this.ma.to = 0; }
  talk(on) { this.ma.talkTo = on ? 1 : 0; }

  /* ---------------- Simulation ---------------- */
  update(dt) {
    this.time += dt; const T = this.time, rm = prefersReducedMotion();
    for (const k of ["a", "b", "c"]) for (let i = 0; i < 3; i++) this.pal[k][i] = damp(this.pal[k][i], this.palTo[k][i], 1.4, dt);
    this.danger = damp(this.danger, this.dangerTo, 2.5, dt); this.pulse = damp(this.pulse, 0, 1.8, dt); this.focus = damp(this.focus, this.focusTo, 7, dt); this.fade = damp(this.fade, this.fadeTo, 5, dt);
    this.shake = damp(this.shake, 0, 5, dt); for (let i = 0; i < 2; i++) this.par[i] = damp(this.par[i], this.parTo[i], 3, dt);
    if (this.wave.a > 0.01) { this.wave.r += dt * 1.5; this.wave.a = damp(this.wave.a, 0, 2.6, dt); } else this.wave.a = 0;
    if (this.vhTo && Math.abs(this.vh - this.vhTo) > 0.05) { this.vh = damp(this.vh, this.vhTo, 9, dt); if (Math.abs(this.vh - this.vhTo) < 0.3) this.vh = this.vhTo; this.onLayout?.(); }
    for (const p of this.pours) this._pourStep(p, dt * (this.haste || 1));
    this.pours = this.pours.filter((p) => !p.done);

    for (const v of this.vessels) {
      const pouring = this.pours.some((p) => p.a === v);
      v.enter = Math.min(1, v.enter + dt * (rm ? 9 : 1.9));
      v.lift = damp(v.lift, v.selTo * 0.085, 16, dt); v.sel = damp(v.sel, v.selTo, 12, dt); v.hint = damp(v.hint, v.hintTo, 8, dt);
      if (!pouring) { v.dx = damp(v.dx, 0, 11, dt); v.dy = damp(v.dy, 0, 11, dt); }
      v.jolt = damp(v.jolt, 0, 7, dt); v.wob = damp(v.wob, 0, 6, dt); v.flash = damp(v.flash, 0, 3.6, dt); v.wave = damp(v.wave, rm ? 0 : v.selTo * 0.16 + (v.stage > 1 ? v.stage * 0.3 : 0), 2.7, dt);
      if (v.hop) { v.hop -= dt * 2.6; if (v.hop < 0) v.hop = 0; }
      if (v.lockTo === 0) v.lock = damp(v.lock, 0, 5, dt);
      if (v.done > 0) v.done = Math.min(1, v.done + dt * 2);
      if (v.drop && v.drop.t < 1) { v.drop.t = Math.min(1, v.drop.t + dt * 3.4); if (v.drop.t === 1) { v.wob = 0.8; v.flash = Math.max(v.flash, 0.45); this.onStopper?.(v.i); } }
      for (const l of v.layers) l.hid = damp(l.hid, l.hidTo, 5, dt);
      if (!pouring && v.jolt < 0.02 && v.stage < 3) v.ang = damp(v.ang, 0, 14, dt); else if (!pouring) v.ang = Math.sin(T * 46) * 0.055 * v.jolt + (v.stage >= 3 ? Math.sin(T * 39) * 0.012 : 0);
      // slosh: a damped pendulum driven by how the vessel is being thrown about
      const wx = v.x + v.dx, vel = v.px === null ? 0 : (wx - v.px) / Math.max(dt, 1e-3); const acc = (vel - (v.vx || 0)) / Math.max(dt, 1e-3); v.vx = vel; v.px = wx;
      if (!rm) { v.sv += (-190 * v.slosh - 5.2 * v.sv - Math.max(-60, Math.min(60, (acc / this.vh) * 0.55))) * dt; v.slosh = Math.max(-0.38, Math.min(0.38, v.slosh + v.sv * dt)); }
      this._levels(v);
      if (v.done === 1 && !rm && Math.random() < dt * 0.7) { const p = this.at(v, rand(-0.15, 0.15), rand(0.1, 1)); this.emit({ x: p.x, y: p.y, vy: -14, size: rand(2, 5), col: this.colours[v.layers[0].c].map((q) => q + 0.25), a: 0.8, kind: 4, life: 1 }); }
      if (v.stage >= 2 && Math.random() < dt * 9 * v.stage) { const p = this.at(v, rand(-0.07, 0.07), 1); this.emit({ x: p.x, y: p.y, vx: rand(-14, 14), vy: rand(-90, -30), size: rand(5, 12), col: [0.7, 0.2, 0.06], a: 0.3, kind: 0, life: 0.9 }); }
    }
    if (!rm && Math.random() < dt * 7) this.emit({ x: rand(this.W), y: this.H * rand(0.3, 1.02), vx: rand(-6, 6), vy: rand(-22, -6), size: rand(1.2, 3.4), col: this.pal.c.map((q) => q * 1.2 + 0.1), a: rand(0.25, 0.8), kind: 0, life: rand(4, 8), amb: 1 });
    for (const p of this.parts) { p.t += dt; const k = Math.exp(-p.drag * dt); p.vx *= k; p.vy = p.vy * k + p.grav * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt; p.size += p.grow * dt; }
    this.parts = this.parts.filter((p) => p.t < p.life);
    const m = this.ma; m.on = damp(m.on, m.to, m.to ? 8 : 11, dt); m.mix = Math.min(1, m.mix + dt * 7); m.talk = damp(m.talk, m.talkTo || 0, 10, dt); m.lean = damp(m.lean, 0, 7, dt);
    m.temper = damp(m.temper, m.mood === "furious" || m.mood === "frustrated" ? 1 : 0, 6, dt);
  }
  _levels(v) {
    if (!v.layers.length) { v.lev = []; return; }
    const ang = v.ang + v.slosh; let src = UPRIGHT;
    if (Math.abs(ang) > 0.0012) { if (v.bufAng === null || Math.abs(ang - v.bufAng) > 0.0012) { project(v.buf, ang); v.bufAng = ang; } src = v.buf; }
    let sum = 0; v.bot = src[0] - 0.012; v.up = ang;
    v.lev = v.layers.map((l) => { sum += l.v; const q = clamp01((sum / this.board.cap) * FULL) * (NP - 1), i = q | 0; return lerp(src[i], src[Math.min(NP - 1, i + 1)], q - i); });
  }

  /* ---------------- Drawing ---------------- */
  _use(P, tex = {}) { const gl = this.gl; gl.useProgram(P.p); let n = 0; for (const [k, t] of Object.entries(tex)) { gl.activeTexture(gl.TEXTURE0 + n); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(P.u[k] ?? null, n++); } return P.u; }
  _to(t) { const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.f : null); gl.viewport(0, 0, t ? t.w : this.canvas.width, t ? t.h : this.canvas.height); }
  _q() { this.gl.drawArrays(this.gl.TRIANGLE_STRIP, 0, 4); }
  _grab() { const gl = this.gl, f = this.fb; gl.bindFramebuffer(gl.READ_FRAMEBUFFER, f.scene.f); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, f.refr.f); gl.blitFramebuffer(0, 0, f.scene.w, f.scene.h, 0, 0, f.scene.w, f.scene.h, gl.COLOR_BUFFER_BIT, gl.NEAREST); this._to(f.scene); }

  _drawVessel(v) {
    if (v.dead) return; const gl = this.gl, f = this.fb, H = this.vh, e = v.enter <= 0 ? 0 : 1 - (1 - v.enter) ** 4; if (e <= 0) return;
    const over = v.enter < 1 ? Math.sin(v.enter * Math.PI) * 0.03 : 0;
    let u = this._use(this.P.vessel, { uNoise: this.noise, uScene: f.refr.tex, uAtlas: this.atlas });
    const hop = v.hop ? Math.sin(v.hop * Math.PI) * 0.09 : 0, bx = v.x + v.dx, by = v.y + v.dy - (v.lift + hop) * H - (1 - e) * H * 0.55;
    const sq = Math.sin(this.time * 24) * v.wob * 0.028, sc = (0.86 + 0.14 * e) + over;
    const common = (u) => { gl.uniform2f(u.uBase, bx, by); gl.uniform2f(u.uView, this.W, this.H); gl.uniform1f(u.uH, H); gl.uniform1f(u.uAng, v.ang); gl.uniform1f(u.uFlip, 1); gl.uniform2f(u.uScale, sc * (1 - sq), sc * (1 + sq)); gl.uniform1f(u.uT, this.time); gl.uniform1f(u.uDpr, this.scale); gl.uniform1f(u.uSeed, v.seed); gl.uniform1f(u.uFlash, v.flash); };
    common(u); const n = Math.min(MAXL, v.layers.length), lev = new Float32Array(MAXL), col = new Float32Array(MAXL * 3), role = new Float32Array(MAXL), sym = new Float32Array(MAXL), hid = new Float32Array(MAXL);
    for (let i = 0; i < n; i++) { const l = v.layers[i]; lev[i] = v.lev[i]; col.set(this.colours[l.c], i * 3); role[i] = this.roles[l.c]; sym[i] = this.symIdx[l.c]; hid[i] = l.hid > 0.01 ? l.hid : l.c === this.hot && !v.done ? -1 : 0; }
    gl.uniform2f(u.uRes, f.scene.w, f.scene.h); gl.uniform1i(u.uN, n); gl.uniform1fv(u.uLev, lev); gl.uniform3fv(u.uCol, col); gl.uniform1fv(u.uRole, role); gl.uniform1fv(u.uSym, sym); gl.uniform1fv(u.uHid, hid);
    gl.uniform1f(u.uBot, v.bot ?? -0.4); gl.uniform2f(u.uUp, -Math.sin(v.up || 0), Math.cos(v.up || 0)); gl.uniform1f(u.uWave, v.wave); gl.uniform1f(u.uSel, v.sel); gl.uniform1f(u.uDone, v.done); gl.uniform1f(u.uLock, v.lock); gl.uniform1f(u.uStage, v.stage); gl.uniform1f(u.uGlyph, this.glyphs); gl.uniform1f(u.uHint, v.hint); gl.uniform3fv(u.uAccent, this.pal.c);
    this._q();
    if (v.drop) { u = this._use(this.P.stopper, { uNoise: this.noise, uAtlas: this.atlas }); common(u); const t = v.drop.t; gl.uniform1f(u.uKind, v.drop.kind); gl.uniform1f(u.uDrop, (1 - t * t) * 0.16); const kc = v.drop.kind ? this.board.keystone : v.layers[0]?.c ?? 0; gl.uniform3fv(u.uTint, this.colours[Math.max(0, kc)] || [1, 1, 1]); gl.uniform1f(u.uSym, this.symIdx[Math.max(0, kc)] ?? 31); this._q(); }
  }
  _drawStream(p) {
    if (p.phase === 0 || p.spd <= 0.02) return; const gl = this.gl, { a, b, dir } = p, H = this.vh;
    const s = this.at(a, dir * 0.088, 0.975), x1 = b.x + b.dx, yb = this.surfaceY(b), y0 = p.phase === 2 ? lerp(s.y, yb, clamp01(p.t * 7)) : s.y, y1 = p.phase === 1 ? lerp(s.y, yb, clamp01(p.t * 13)) : yb;
    const w = H * 0.0215 * (0.8 + 0.2 * p.spd), D = this.streamData, N = 26;
    for (let i = 0; i < N; i++) { const k = i / (N - 1), y = lerp(y0, y1, k), g = clamp01((y - s.y) / (H * 0.34)), x = lerp(s.x, x1, 1 - (1 - g) ** 2.2) + Math.sin(this.time * 21 + k * 9) * k * H * 0.0035, ww = w * (1.15 - 0.4 * Math.min(1, k * 2)) * (k > 0.93 ? 1 + (k - 0.93) * 9 : 1); D.set([x - ww, y, -1, x + ww, y, 1], i * 6); }
    const u = this._use(this.P.stream, { uNoise: this.noise }); gl.uniform2f(u.uView, this.W, this.H); gl.uniform1f(u.uT, this.time); gl.uniform3fv(u.uCol, this.colours[p.colour]);
    gl.bindVertexArray(this.streamVao); gl.bindBuffer(gl.ARRAY_BUFFER, this.streamBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, D); gl.drawArrays(gl.TRIANGLE_STRIP, 0, N * 2); gl.bindVertexArray(this.quad);
  }
  draw() {
    const gl = this.gl, f = this.fb, P = this.P; if (!f || this.lost) return;
    gl.disable(gl.BLEND); gl.bindVertexArray(this.quad);
    this._to(f.bg); let u = this._use(P.bg, { uNoise: this.noise, uSigil: this.sig });
    gl.uniform2f(u.uRes, f.bg.w, f.bg.h); gl.uniform1f(u.uT, this.time); gl.uniform3fv(u.uA, this.pal.a); gl.uniform3fv(u.uB, this.pal.b); gl.uniform3fv(u.uC, this.pal.c); gl.uniform1f(u.uDanger, this.danger); gl.uniform1f(u.uPulse, this.pulse); gl.uniform2f(u.uPar, ...this.par); this._q();
    this._to(f.scene); this._use(P.copy, { uTex: f.bg.tex }); this._q();
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (this.vessels.length) {
      for (const s of this.shelves) {
        u = this._use(P.shelf, { uNoise: this.noise }); gl.uniform4f(u.uRect, s.x, s.y, s.w, 50); gl.uniform2f(u.uView, this.W, this.H); gl.uniform3fv(u.uC, this.pal.c); gl.uniform1f(u.uCell, s.cell); gl.uniform1f(u.uT, this.time);
        const row = s.row.slice(0, 14), g = new Float32Array(56), gx = new Float32Array(14); row.forEach((k, i) => { const v = this.vessels[k], l = v.layers[0]; if (l && !v.dead) { const c = l.hid > 0.5 ? [0.1, 0.1, 0.2] : this.colours[l.c]; g.set([c[0], c[1], c[2], (0.3 + v.done * 0.35 + v.flash) * clamp01(1 - v.lift * 4 - Math.abs(v.dy) / 90)], i * 4); } gx[i] = v.x + v.dx - s.x; });
        gl.uniform1f(u.uN, row.length); gl.uniform4fv(u.uGlow, g); gl.uniform1fv(u.uGX, gx); this._q();
      }
      this._grab();
      const act = new Set(); for (const p of this.pours) { act.add(p.a); act.add(p.b); }
      for (const v of this.vessels) if (!act.has(v)) this._drawVessel(v);
      if (act.size) { for (const p of this.pours) this._drawStream(p); this._grab(); for (const p of this.pours) if (act.delete(p.b)) this._drawVessel(p.b); this._grab(); for (const p of this.pours) if (act.delete(p.a)) this._drawVessel(p.a); }
    }
    if (this.parts.length) {
      const D = this.partData; this.parts.forEach((p, i) => { const k = p.t / p.life, a = p.a * (p.amb ? Math.sin(k * Math.PI) : p.kind === 2 ? (1 - k) ** 2 : Math.min(1, (1 - k) * 1.8)); D.set([p.x, p.y, p.size, p.rot, p.col[0], p.col[1], p.col[2], a, p.kind, p.st], i * 10); });
      u = this._use(P.part); gl.uniform2f(u.uView, this.W, this.H); gl.bindVertexArray(this.partVao); gl.bindBuffer(gl.ARRAY_BUFFER, this.partBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, D.subarray(0, this.parts.length * 10)); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.parts.length); gl.bindVertexArray(this.quad);
    }
    gl.disable(gl.BLEND);
    const chain = (src, c, thr) => { let s = src; c.forEach((t, i) => { this._to(t); const u = this._use(P.down, { uTex: s.tex }); gl.uniform2f(u.uPx, 1 / s.w, 1 / s.h); gl.uniform1f(u.uFirst, thr && !i ? 1 : 0); this._q(); s = t; }); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, thr ? gl.ONE : gl.ZERO); for (let i = c.length - 1; i > 0; i--) { this._to(c[i - 1]); const u = this._use(P.up, { uTex: c[i].tex }); gl.uniform2f(u.uPx, 1 / c[i].w, 1 / c[i].h); this._q(); } gl.disable(gl.BLEND); };
    chain(f.scene, f.bloom, true); if (this.focus > 0.01) chain(f.scene, f.blur, false);
    this._to(null); u = this._use(P.final, { uNoise: this.noise, uScene: f.scene.tex, uBloom: f.bloom[0].tex, uBlur: f.blur[0].tex });
    gl.uniform2f(u.uRes, this.canvas.width, this.canvas.height); gl.uniform1f(u.uT, this.time); gl.uniform1f(u.uFocus, this.focus); gl.uniform1f(u.uFade, this.fade); gl.uniform4f(u.uWave, this.wave.x / this.W, 1 - this.wave.y / this.H, this.wave.a ? this.wave.r : 0, this.wave.a);
    const sh = prefersReducedMotion() ? 0 : this.shake * this.shake * 0.012; gl.uniform2f(u.uShake, rand(-sh, sh), rand(-sh, sh)); this._q();
    this._drawMA();
  }
  _drawMA() {
    const m = this.ma, e = this.maTex[m.mood], pr = this.maTex[m.prev]; if (m.on < 0.01 || !e?.tex) return; const gl = this.gl, [x, y, w, h] = m.rect;
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); const u = this._use(this.P.ma, { uTex: e.tex, uPrev: pr?.tex || e.tex });
    const k = m.on, rm = prefersReducedMotion(); gl.uniform4f(u.uRect, x + (rm ? 0 : (1 - k) * -w * 0.22), y + (rm ? 0 : (1 - k) * h * 0.1), w, h); gl.uniform2f(u.uView, this.W, this.H); gl.uniform1f(u.uLean, m.lean + (rm ? 0 : Math.sin(this.time * 0.6) * 0.006 - (1 - k) * 0.05)); gl.uniform1f(u.uMix, m.mix); gl.uniform1f(u.uT, rm ? 0 : this.time); gl.uniform1f(u.uTalk, m.talk); gl.uniform1f(u.uAlpha, clamp01(k * 1.3)); gl.uniform1f(u.uTemper, rm ? 0 : m.temper); gl.uniform3f(u.uRim, ...this.pal.c.map((v) => Math.min(1, v * 1.1 + 0.15))); this._q(); gl.disable(gl.BLEND);
  }

  // Resolution follows the device: drop quietly if frames run long.
  measure(ms) {
    if (ms > 250) return; this.frameMs.push(ms); if (this.frameMs.length < 70) return;
    const s = this.frameMs.sort((a, b) => a - b), med = s[35]; this.fps = 1000 / med; this.frameMs = [];
    if (this.auto && med > 21 && this.scale > 0.8) { this.adapt = Math.max(0.5, (this.adapt ?? 1) * 0.82); this.resize(); }
  }
  // Between trials, try one step sharper again: slow patches are usually temporary.
  relax() { this.frameMs = []; if (this.auto && this.fps > 55 && (this.adapt ?? 1) < 1) { this.adapt = Math.min(1, this.adapt / 0.82); this.resize(); } }
}
