// src/game/player.js
// Who is playing and how: name, run seed, play signature, BANK inference, MA's opinion.
import { getJSON, setJSON, setNum } from "../utils/storage.js";
import { makeRng, hashSeed, randInt } from "../utils/rng.js";
import { getSave, patchSave } from "./save.js";

export const NAME_MAX = 14;
export const getName = () => (localStorage.getItem("ma_playerName") || getSave().playerName || "").trim();
export function setName(n) { const c = String(n || "").trim().slice(0, NAME_MAX) || "Acolyte"; localStorage.setItem("ma_playerName", c); patchSave((s) => { s.playerName = c; }); return c; }

export const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
export const defaultApi = isLocal ? "http://localhost:8787" : "https://ma-bottle-fill-api.onrender.com";
export const apiBase = () => localStorage.getItem("ma_apiBase") ?? defaultApi;
export const setApiBase = (v) => localStorage.setItem("ma_apiBase", v.trim());

export function runSeed() {
  let s = Number(localStorage.getItem("ma_runSeed") || 0) || getSave().progress.runSeed;
  if (!s) s = 1 + Math.floor(Math.random() * 1e9);
  setNum("ma_runSeed", s); return s;
}

/* ---------------- Scheduled quest nodes: every 3–6 trials ---------------- */
const appearances = () => Number(localStorage.getItem("ma_dmAppearCount") || 0);
export function nextNode() {
  let n = Number(localStorage.getItem("ma_nextDMAtLevel") || 0);
  if (!n) { n = 1 + randInt(3, 6, hashSeed(runSeed(), 111, 222)); setNum("ma_nextDMAtLevel", n); }
  return n;
}
export function scheduleNode(level) { const c = appearances() + 1; setNum("ma_dmAppearCount", c); setNum("ma_nextDMAtLevel", level + randInt(3, 6, hashSeed(runSeed(), c * 97, level * 131))); return c; }
export const usedVoices = () => getJSON("ma_usedVoiceIds", []);
export const markVoices = (ids) => setJSON("ma_usedVoiceIds", [...new Set([...usedVoices(), ...ids])].slice(-60));

/* ---------------- Play signature → BANK ---------------- */
export const sig = { moves: 0, invalid: 0, undos: 0, resets: 0, times: [], last: 0 };
export function noteMove(ok) { const now = Date.now(); if (ok) { sig.moves++; if (sig.last && now - sig.last < 20000) sig.times.push(now - sig.last); sig.last = now; if (sig.times.length > 40) sig.times.shift(); } else sig.invalid++; }
export const breakRhythm = () => { sig.last = 0; };
const pace = () => { const a = sig.times.slice(-12); return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; };
export function inferBANK(level, used = { key: 0, rewind: 0, vessel: 0 }) {
  const p = pace(), inv = sig.moves ? sig.invalid / sig.moves : 0, res = sig.resets / Math.max(1, level), s = { B: 0, A: 0, N: 0, K: 0 };
  s.B += (p > 1400 ? 1.2 : 0) + (inv < 0.1 ? 1 : 0) + (used.rewind >= 2 ? 0.2 : 0);
  s.A += (p && p < 900 ? 1.2 : 0) + (inv < 0.22 ? 0.5 : 0) + (used.rewind ? 0.35 : 0);
  s.N += (res > 0.3 ? 1 : 0) + (inv > 0.18 ? 0.6 : 0) + (used.vessel ? 0.6 : 0);
  s.K += (inv > 0.12 ? 0.7 : 0) + (res < 0.25 ? 0.7 : 0) + (used.key ? 0.6 : 0);
  const [[bank, a], [, b]] = Object.entries(s).sort((x, y) => y[1] - x[1]);
  return { bank, confidence: Number(Math.max(0.25, Math.min(0.92, 0.35 + (a - b) * 0.55)).toFixed(2)) };
}
export function sinTags(level) {
  const q = getJSON("ma_sinQueue", []), t = q.length ? [q.shift()] : []; setJSON("ma_sinQueue", q);
  if (sig.resets >= 2 && sig.resets > level / 2) t.push("over_reset"); if (pace() > 1500) t.push("hesitation"); if (sig.moves && sig.invalid / sig.moves > 0.18) t.push("indecision");
  return [...new Set(t.length ? t : ["steady_hand"])].slice(0, 3);
}

/* ---------------- The mood he is wearing, earned from this trial ---------------- */
export const MOODS = ["amused", "annoyed", "disappointed", "encouraging", "frustrated", "furious", "impressed", "proud", "satisfied"];
export const normMood = (m) => (MOODS.includes(m) ? m : "encouraging");
export function judge(result, t, stars = 0) {
  const bad = t.pours ? t.invalid / t.pours : 0; let m;
  if (result !== "win") m = result === "collapse" ? "furious" : result === "reaction" ? "frustrated" : bad > 0.25 ? "disappointed" : "annoyed";
  else m = stars === 3 && !t.invalid && !t.undos && !t.hinted ? "proud" : stars === 3 || (bad <= 0.08 && t.undos <= 2 && stars === 2) ? "impressed" : bad <= 0.2 ? "satisfied" : "amused";
  patchSave((s) => { s.dm.mood = m; }); return m;
}
export const pickFrom = (arr, ...salt) => makeRng(hashSeed(...salt)).pick(arr);
