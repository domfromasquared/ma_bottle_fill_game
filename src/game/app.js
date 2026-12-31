// src/game/app.js
// The conductor. Trial (rules) decides what happened, Renderer and Audio perform it, and
// this file keeps them in step and tells the story in between.

import { Renderer } from "../gfx/renderer.js";
import { Audio } from "../audio/audio.js";
import { requestLevel, analyse } from "../core/brain.js";
import { starsFor, starLimits, UNLOCK } from "../core/levels.js";
import { Trial } from "./trial.js";
import { Speech } from "../ui/speech.js";
import { $, el, star, wait } from "../ui/dom.js";
import { initSheets, sheetOpen, openMap, openCodex, openSettings, openThesis, openRelic, legend } from "../ui/sheets.js";
import { openLesson, openGuide, handIcon } from "../ui/lessons.js";
import { loadSave, getSave, patchSave, saveNow, resetSave } from "./save.js";
import { recordLevelEnd, logCollapse, getActiveTraits, getArchetype, selectMemoriesForDM, markMemoryReferenced, ARCHETYPES, chapterForLevel } from "./progression.js";
import { localQuestNode, localChapterMonologue, themeToLine } from "./narrative.js";
import { log } from "./telemetry.js";
import * as P from "./player.js";
import * as V from "./voice.js";
import { Watch, remember, visit, readSignal } from "./bank.js";
import { pickLoreLine } from "../../element_schema.js";
import { prefersReducedMotion, setReducedMotion, setHaptics, vibrate } from "./motion.js";
import { postJSON } from "../utils/http.js";

/* ---------------- Look and mood of each chapter ---------------- */
const PALETTES = [ // linear light: depths, nebula, accent
  { a: [0.07, 0.05, 0.24], b: [0.32, 0.12, 0.62], c: [0.25, 0.85, 0.95], ui: "#7fe3f2" },
  { a: [0.02, 0.09, 0.17], b: [0.04, 0.34, 0.44], c: [1.0, 0.66, 0.24], ui: "#ffce7a" },
  { a: [0.12, 0.03, 0.12], b: [0.52, 0.10, 0.32], c: [1.0, 0.42, 0.30], ui: "#ff9f86" },
  { a: [0.03, 0.05, 0.16], b: [0.10, 0.20, 0.55], c: [0.90, 0.70, 0.34], ui: "#ecc983" },
  { a: [0.03, 0.09, 0.06], b: [0.08, 0.38, 0.20], c: [0.62, 1.0, 0.30], ui: "#b9f27c" },
  { a: [0.08, 0.08, 0.20], b: [0.42, 0.34, 0.66], c: [1.0, 0.82, 0.56], ui: "#ffe0ad" },
  { a: [0.03, 0.02, 0.08], b: [0.16, 0.05, 0.42], c: [0.72, 0.30, 1.0], ui: "#c99bff" },
];
const chapterIndex = (lvl) => Math.min(6, Math.floor((lvl - 1) / 5));

let gfx, audio, speech, trial = null, scene = "boot", level = 1, seed = 0;
let picked = -1, queue = [], epoch = 0, idleTimer = 0, guide = null, aimed = null, bankNow = "K", mood = "encouraging", ending = false, failed = false, pending = null;
let watch = null, between = { reads: [] }, owed = 0; // what BANK is read from: this trial, the time since the last, and a pass that could be cleaner

/* ================= Boot ================= */
function boot() {
  loadSave({ playerName: P.getName(), runSeed: Number(localStorage.getItem("ma_runSeed") || 0) });
  seed = P.runSeed(); level = Math.max(1, getSave().progress.level || 1);
  patchSave((s) => { s.progress.runSeed = seed; s.progress.highestLevel = Math.max(s.progress.highestLevel || 1, level); });
  try { gfx = new Renderer($("gl")); } catch (e) {
    console.error(e); document.body.replaceChildren(el("p.fatal", { textContent: "This laboratory needs WebGL 2, and this browser will not provide it. Update the browser, or turn on hardware acceleration, and come back." })); return;
  }
  audio = Audio.guard(new Audio()); speech = new Speech(gfx, audio); speech.onRead = (words, ms) => { const v = readSignal(words, ms); if (v !== undefined) between.reads.push(v); }; initSheets(audio, gfx, () => { between.study = 1; watch?.pause(); }); applySettings();
  gfx.onStopper = (i) => { audio.stopper(); vibrate(12); void i; }; gfx.resize();
  const wake = () => audio.start(); for (const e of ["pointerdown", "keydown"]) addEventListener(e, wake, { capture: true });
  document.addEventListener("visibilitychange", () => { audio.suspend(document.hidden); last = 0; watch?.pause(); });
  addEventListener("resize", relayout); addEventListener("orientationchange", relayout);
  wireTitle(); wirePlay(); new ResizeObserver(relayout).observe($("stage")); requestAnimationFrame(frame); goTitle(true);
  if (P.isLocal) window.__ma = { get trial() { return trial; }, get gfx() { return gfx; }, get scene() { return scene; }, get audio() { return audio; }, get queue() { return queue.length; }, startLevel };
}
let last = 0;
function frame(t) {
  requestAnimationFrame(frame); if (document.hidden) return; const ms = last ? t - last : 16; last = t;
  gfx.haste = 1 + Math.min(2, queue.length) * 0.55; gfx.update(Math.min(0.05, ms / 1000)); gfx.draw(); gfx.measure(ms); if (aimed) placeHand();
}
function applySettings() {
  const s = getSave().settings; audio.setVolumes({ music: s.music, sfx: s.sfx }); setHaptics(s.haptics); gfx.glyphs = s.symbols ? 1 : 0;
  setReducedMotion(s.motion === "auto" ? null : s.motion === "reduced"); document.body.classList.toggle("still", prefersReducedMotion());
  const [max, auto] = { auto: [2, true], high: [3, false], low: [1, false] }[s.quality] || [2, true]; if (gfx.maxScale !== max || gfx.auto !== auto) { gfx.maxScale = max; gfx.auto = auto; gfx.adapt = 1; if (gfx.fb) gfx.resize(); }
}
function setScene(s) { scene = s; document.body.dataset.scene = s; relayout(); }
function relayout() {
  gfx.resize(); const b = $("stage").getBoundingClientRect(), panel = scene === "result" && !perched() && $("result").firstElementChild?.getBoundingClientRect();
  const h = panel && panel.x < b.x + b.width * 0.4 ? Math.max(120, innerHeight - $("result").firstElementChild.offsetHeight - 50 - b.y) : b.height; // let the finished vessels stand clear of the results
  if (b.width) gfx.setStage({ x: b.x, y: b.y, w: b.width, h });
  if (speech.open) speech.relayout(); else if (scene === "title") gfx.ma.rect = titleRect(); else if (perched()) gfx.ma.rect = perchRect();
  placeButtons();
}
function palette(lvl) { const p = PALETTES[chapterIndex(lvl)]; gfx.palTo = { a: p.a.slice(), b: p.b.slice(), c: p.c.slice() }; if (lvl > 30) gfx.palTo.b = p.b.map((v, i) => v * (1 + 0.5 * Math.sin(lvl * 0.7 + i * 2))); document.documentElement.style.setProperty("--acc", p.ui); audio.setMood(chapterIndex(lvl)); }

/* ================= Title ================= */
function titleRect() { const W = innerWidth, H = innerHeight, wide = W > H; if (wide && H < 520) { const h = H * 1.08, w = h * 0.703; return [W * 0.5 - w / 2, H - h * 0.95, w, h]; } const h = wide ? H * 1.04 : Math.min(H * 0.74, (W * 1.18) / 0.703), w = h * 0.703; return wide ? [W * 0.53 - (W < 1100 ? 40 : 0), H - h * 0.97, w, h] : [(W - w) / 2, H * 0.30, w, h]; }
function goTitle(first) {
  epoch++; stopIdle(); trial = null; queue = []; gfx.clear(); placeButtons(); gfx.dangerTo = 0; audio.setTension(0); gfx.parTo = [0, 0]; level = getSave().progress.level; palette(level);
  const fresh = localStorage.getItem("ma_introSeen") !== "1"; $("tPlay").textContent = fresh ? "Begin" : `Continue, trial ${level}`; $("tMap").hidden = fresh;
  setScene("title"); gfx.focusTo = 0; gfx.showMA(fresh ? "impressed" : P.normMood(getSave().dm.mood), titleRect()); if (!first) audio.whoosh();
}
function wireTitle() {
  $("tPlay").onclick = async () => { audio.start(); audio.ui(); gfx.hideMA(); if (localStorage.getItem("ma_introSeen") !== "1") await intro(); startLevel(level); };
  $("tMap").onclick = () => openMap(startLevel); $("tCodex").onclick = () => { between.study = 1; openCodex(); }; $("tSettings").onclick = () => openSettings({ apply: applySettings, guide: readGuide, reset: eraseAll });
}
const readGuide = () => { between.study = 1; openGuide(); };
async function intro() {
  setScene("story"); let r = await speech.say({ mood: "impressed", ...V.INTRO, input: { max: P.NAME_MAX, placeholder: "Your name" }, choices: [{ label: "Sign it", value: "ok" }, { label: "Skip", value: "skip" }], keep: true }), words = null;
  while (r.choice === "ok" && r.text) {
    let a = null; try { const x = await fromServer("/api/name-roast", { candidateName: r.text.slice(0, P.NAME_MAX) }, 3500); a = { roast: String(x.roast || V.roast(r.text)), blocked: !!x.blocked }; } catch { a = { roast: V.roast(r.text) }; }
    if (!a.blocked) { words = a.roast; break; }
    r = await speech.say({ mood: "disappointed", title: "No.", pages: [a.roast], input: { max: P.NAME_MAX, placeholder: "A different name" }, choices: [{ label: "Sign it", value: "ok" }, { label: "Skip", value: "skip" }], keep: true });
  }
  const name = P.setName(words ? r.text : ""); localStorage.setItem("ma_introSeen", "1"); localStorage.setItem("ma_namePrompted", "1");
  await speech.say({ mood: words ? "amused" : "annoyed", title: `${name}.`, pages: words ? [words, ...V.AFTER_NAME(name)] : [`No name, then. ${name} will do.`, V.AFTER_NAME(name)[1]], choices: [{ label: "Begin" }] });
}
async function eraseAll() {
  const yes = await speech.say({ mood: "disappointed", title: "Erase everything?", pages: [V.RESET.ask], choices: [{ label: "Keep it", value: false }, { label: "Erase", value: true, quiet: true }], keep: true }); if (!yes) { speech.close(); restoreCompanion(); return; }
  await speech.say({ mood: "satisfied", title: "Clean glass.", pages: V.RESET.done });
  resetSave(); for (const k of ["playerName", "introSeen", "namePrompted", "runSeed", "dmAppearCount", "nextDMAtLevel", "sinQueue", "speechTheme", "apiBase", "usedVoiceIds"]) localStorage.removeItem(`ma_${k}`); location.reload();
}

/* ================= Talking to the story server ================= */
async function fromServer(path, body, ms) {
  const base = P.apiBase(); if (!base) throw new Error("offline"); let t;
  const res = await Promise.race([postJSON(base, path, body), new Promise((_, no) => { t = setTimeout(() => no(new Error("slow")), ms); })]).finally(() => clearTimeout(t)); if (!res?.payload) throw new Error("empty"); return res.payload;
}
function questContext(lvl) {
  const { bank, confidence } = P.inferBANK(), a = getArchetype(), ch = chapterForLevel(lvl);
  return { act: Math.floor((lvl - 1) / 5) + 1, questId: getSave().progress.questId, level: lvl, playerName: P.getName() || "Acolyte", bankPrimary: bank, bankConfidence: confidence, sinTags: P.sinTags(lvl), seed, wantModifier: true, foreshadowOnly: lvl >= 6 && lvl < UNLOCK.keystone,
    archetype: a.identity ? { key: a.current, title: a.identity.title, essence: a.identity.essence, tier: a.tier, named: a.named } : null, memory: selectMemoriesForDM(bank), chapter: { id: ch.id, title: ch.title, theme: ch.theme }, used_voice_ids: P.usedVoices() };
}
// Asked for while the player reads the previous result, so nobody waits on it.
function prefetchNode(lvl) { if (lvl !== P.nextNode() || pending?.level === lvl) return; const ctx = questContext(lvl); pending = { level: lvl, ctx, reply: fromServer("/api/quest-node", ctx, 20000).catch(() => null) }; }
async function questNode(lvl) {
  prefetchNode(lvl); const p = pending; pending = null; const q = (await Promise.race([p.reply, wait(1800)])) || localQuestNode(p.ctx);
  if (q.used_voice_ids) P.markVoices(q.used_voice_ids); if (q.used_memory_id) markMemoryReferenced(q.used_memory_id); P.scheduleNode(lvl);
  const m = q.modifier; if (m && Object.entries(m).some(([k, v]) => k.endsWith("Delta") && v)) patchSave((s) => { s.nextMod = { level: lvl + 1, mod: m }; });
  await speech.say({ mood: P.normMood(q.dm_mood), title: q.quest_title || "The Vessel Speaks", pages: [...String(q.dm_intro || "").split(/\n\n+/), q.dm_midpoint, q.dm_verdict].map((x) => String(x || "").trim()).filter(Boolean) });
}

/* ================= Starting a trial ================= */
const modFor = (n) => { const m = getSave().nextMod; return m?.level === n ? m.mod : null; };
async function startLevel(n, { fresh = false } = {}) {
  const my = ++epoch, again = fresh || !!getSave().levels[n]; stopIdle(); if (owed) { if (n === owed) between.perfect = 1; else if (n > owed) between.perfect ??= -0.25; owed = 0; } else if (!fresh && getSave().levels[n]?.stars < 3) between.perfect = 1; watch = null; level = n; queue = []; picked = -1; ending = false; failed = false; guide = null; $("deadend").hidden = true; hush(); trial = null; $("result").replaceChildren();
  patchSave((s) => { s.progress.level = n; s.progress.questId = n; s.progress.act = Math.floor((n - 1) / 5) + 1; s.progress.highestLevel = Math.max(s.progress.highestLevel, n); });
  gfx.clear(); gfx.relax(); placeButtons(); gfx.dangerTo = 0; audio.setTension(0); gfx.focusTo = 0; palette(n); setScene("story"); gfx.hideMA();
  let spec; try { spec = await requestLevel(seed, n, modFor(n)); } catch (e) { console.error(e); patchSave((s) => { s.nextMod = null; }); spec = await requestLevel(seed, n, null); }
  if (my !== epoch) return; await before(n, spec, fresh); if (my !== epoch) return;

  trial = new Trial(spec, getActiveTraits()); const r = getSave().resume; if (!fresh && r?.seed === seed && r.level === n) trial.load(r); else patchSave((s) => { s.resume = null; });
  watch = new Watch({ par: spec.par, colours: spec.elements.length, corked: trial.corked, again, started: trial.pours > 0 }); bankNow = P.inferBANK().bank; patchSave((s) => visit(s.bank)); mood = P.normMood(getSave().dm.mood); P.breakRhythm(); buildVessels(); setScene("play");
  gfx.setBoard({ board: trial.board, hidden: trial.hidden, elements: spec.elements, reaction: spec.reaction }); hud(); relayout(); gfx.setStages(trial.stages); restoreCompanion();
  const { shape } = spec; log("level_start", { level: n, capacity: shape.cap, corkedCount: trial.board.locked.filter(Boolean).length, sealedUnknownCount: spec.hidden.filter((h) => h.some(Boolean)).length, keystoneElementSym: spec.elements[trial.board.keystone] ?? null, keystoneBottleIndex: null, instabilityEnabled: !!spec.instability });
  await teach(n, spec, my); if (my === epoch) watch.ready(Date.now());
}
// One story beat per trial, most important first; lessons always run when a new law appears.
async function before(n, spec, fresh) {
  if (fresh) return; const s = getSave(), unlock = s.pendingNaming; let told = false;
  if (unlock) { patchSave((x) => { delete x.pendingNaming; }); await speech.say(V.naming(unlock, ARCHETYPES[unlock.archetype])); told = true; }
  const ch = chapterForLevel(n);
  if (s.chapters.currentId !== ch.id && n >= s.progress.highestLevel) {
    patchSave((x) => { x.chapters.currentId = ch.id; if (!x.chapters.reached.includes(ch.id)) x.chapters.reached.push(ch.id); }); await chapterCard(ch);
    if (!told) { const a = getArchetype(), m = localChapterMonologue({ chapter: ch, archetypeTitle: a.named ? a.identity?.title : null, memory: selectMemoriesForDM(a.current) }); await speech.say({ mood: "encouraging", title: ch.title, pages: [themeToLine(ch.theme), ...m.body.split(/\n\n+/).filter((p) => p !== ch.epigraph && !p.startsWith("We cross into"))] }); told = true; }
  }
  if (newLaws(spec).length) return; // the lesson, on the board, is this trial's beat
  if (told) return; if (n === P.nextNode()) return questNode(n); if (n > P.nextNode()) P.scheduleNode(n);
  if (n > 1 && (n - 1) % 5 === 0 && s.levels[n - 1] && !s.levels[n]) { const m = P.normMood(s.dm.mood); await speech.say({ mood: m, ...(V.MILESTONE[m] || V.MILESTONE.satisfied) }); }
}
async function chapterCard(ch) {
  const c = $("card"); $("cId").textContent = ch.deepening ? "The Deepening" : `Chapter ${ch.id}`; $("cTitle").textContent = ch.deepening ? ch.title.split("— ")[1] : ch.title; $("cEpi").textContent = ch.epigraph || "Down and down. There is no summit, only how deep you can hold.";
  c.classList.add("on"); c.setAttribute("aria-hidden", "false"); audio.chapter(); vibrate([8, 30, 8]); gfx.pulse = 1.2;
  await new Promise((r) => { const t = setTimeout(r, 4200); setTimeout(() => { c.onclick = () => { clearTimeout(t); r(); }; }, 500); }); c.onclick = null; c.classList.remove("on"); c.setAttribute("aria-hidden", "true"); await wait(450);
}

/* ================= HUD ================= */
const perched = () => (scene === "play" || scene === "result") && getComputedStyle($("perch")).display !== "none";
function perchRect() { const b = $("perch").getBoundingClientRect(), h = Math.min(b.height * 0.98, (b.width * 1.12) / 0.703), w = h * 0.703; return [b.x + (b.width - w) / 2, b.bottom - h, w, h]; }
function restoreCompanion(m = mood) { mood = m; if (perched()) gfx.showMA(m, perchRect()); else if (scene === "play") gfx.hideMA(); else if (scene === "title") gfx.showMA(m, titleRect()); }
function hud() {
  if (!trial) return; const { spec } = trial, ch = chapterForLevel(level), best = getSave().levels[level]?.best;
  $("hLevel").textContent = `Trial ${level}`; $("hChapter").textContent = ch.deepening ? "The Deepening" : ch.title;
  const got = starsFor(spec.par, trial.pours, trial.hinted), [two, three] = starLimits(spec.par), goal = got === 3 ? three : got === 2 ? two : 0;
  $("hStars").replaceChildren(...[0, 1, 2].map((i) => star(i < got))); $("hPours").textContent = goal ? `${trial.pours} / ${goal}` : `${trial.pours}`;
  $("tally").title = `${trial.pours} pours${best ? `, best ${best}` : ""}`; $("tally").setAttribute("aria-label", `${trial.pours} pours. On course for ${got} stars.`);
  const r = V.ruleOf(spec.thesisKey), f = trial.fuse, fu = $("fuse"); $("thName").textContent = r.name; fu.hidden = !spec.reaction;
  if (spec.reaction) { const sym = V.symbolOf(r.element); fu.textContent = f === null ? `${sym} is safe` : `Finish ${sym}: ${Math.max(0, f)} left`; fu.className = f === null ? "safe" : f <= 5 ? "hot" : ""; }
  const read = P.readBANK(); [...$("bank").children].forEach((b) => b.classList.toggle("on", b.textContent === read.lead)); $("bank").setAttribute("aria-label", read.lead ? `Your nature, so far: ${read.order.join(", ")}` : "Your nature: not yet known"); relicBar();
  const danger = Math.max(0, ...trial.stages.map((s) => [0, 0.25, 0.6, 1, 1][s]), f !== null && f <= 6 ? (7 - f) / 6 : 0); gfx.dangerTo = danger; audio.setTension(danger);
  const done = trial.board.bottles.filter((b) => b.length === spec.shape.cap && b.every((c) => c === b[0])).length / spec.elements.length; gfx.parTo = [done * 0.5, 0];
  if (getComputedStyle($("table")).display !== "none") { const seen = new Set(spec.elements.filter((_, c) => trial.board.bottles.some((b, i) => b.some((x, k) => x === c && !trial.hidden[i][k])))); const key = [...seen].join() + level; if ($("table").dataset.k !== key) { $("table").dataset.k = key; $("table").replaceChildren(el("p.kick", { textContent: "On this table" }), legend(spec, seen)); } }
}
const COUNSEL = ["ready", "used"].map((x) => `./assets/relics/counsel_${x}.webp`); new Image().src = COUNSEL[1]; // his face on the counsel button: content until asked, then let down
function relicBar() {
  const left = trial.uses, bar = $("relics"); if (!bar.children.length) for (const k of ["key", "rewind", "vessel", "counsel"]) { const R = V.RELICS[k]; bar.append(el("button.relic", { "data-k": k, onclick: () => useRelic(k) }, el("img", { src: k === "counsel" ? COUNSEL[0] : `./assets/relics/${R.img}.webp`, alt: "", draggable: false }), el("i"), el("span"))); }
  for (const b of bar.children) { const k = b.dataset.k, n = left[k], can = k === "counsel" || (k === "key" ? trial.corked : k === "rewind" ? trial.history.length : true) && n > 0; b.classList.toggle("off", !can); b.querySelector("i").textContent = k === "counsel" ? "" : n; b.querySelector("span").textContent = { key: "Key", rewind: "Rewind", vessel: "Vessel", counsel: "Counsel" }[k]; if (k === "counsel") { const im = b.querySelector("img"), src = COUNSEL[+trial.hinted]; if (im.getAttribute("src") !== src) im.src = src; } b.setAttribute("aria-label", k === "counsel" ? `Counsel: show the next pour${trial.hinted ? ". Already asked on this trial" : ""}` : `${V.RELICS[k].name}, ${n} left`); }
}
let hushTimer = 0, lastWhisper = 0;
function whisper(text, m = mood, hold = 3200, quiet) { if (!text) return; aim(null); const w = $("whisper"); w.classList.remove("teach", "low"); w.querySelector("p").textContent = text; w.firstElementChild.style.backgroundImage = `url(./assets/ma/${m}.webp), radial-gradient(#4a3486, #17102f)`; w.classList.add("on"); clearTimeout(hushTimer); hushTimer = setTimeout(hush, hold); if (perched()) { gfx.showMA(m, perchRect()); gfx.talk(true); setTimeout(() => !speech.open && gfx.talk(false), 900); } if (!quiet && Date.now() - lastWhisper > 600) for (let i = 0; i < 4; i++) setTimeout(() => audio.blip(m), i * 85); lastWhisper = Date.now(); }
function hush() { $("whisper").classList.remove("on"); aim(null); }

/* ================= Vessels: input ================= */
function buildVessels() { $("vessels").replaceChildren(...trial.board.bottles.map((_, i) => vesselButton(i))); label(); gfx.onLayout = placeButtons; }
function vesselButton(i) { return el("button.vessel", { "data-i": i, onclick: (e) => { if (e.detail === 0) tap(i); }, onkeydown: vesselKeys }); }
function placeButtons() {
  const box = $("stage").getBoundingClientRect(); [...$("vessels").children].forEach((b, i) => { if (!gfx.vessels[i]) return; const r = gfx.hitRect(i); b.style.cssText = `left:${r.x - box.x}px;top:${r.y - box.y}px;width:${r.w}px;height:${r.h}px`; });
}
function label() {
  if (!trial) return; [...$("vessels").children].forEach((b, i) => { const a = trial.board.bottles[i], h = trial.hidden[i], parts = []; for (let k = a.length - 1; k >= 0; k--) { const n = h[k] ? "veiled" : V.elementName(trial.spec.elements[a[k]]), t = parts[parts.length - 1]; if (t && t.n === n) t.c++; else parts.push({ n, c: 1 }); }
    b.setAttribute("aria-label", `Vessel ${i + 1}${trial.board.locked[i] ? `, corked, opens with ${V.elementName(trial.spec.elements[trial.board.keystone])}` : ""}: ${parts.map((p) => `${p.n}${p.c > 1 ? ` ×${p.c}` : ""}`).join(", ") || "empty"}${trial.stages[i] > 1 ? ", unstable" : ""}`); b.setAttribute("aria-pressed", i === picked); });
}
function vesselKeys(e) {
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!d) return; e.preventDefault(); const i = Number(e.currentTarget.dataset.i), a = gfx.vessels[i]; let best = -1, bd = 1e9;
  gfx.vessels.forEach((v, k) => { const x = v.x - a.x, y = v.y - a.y, f = x * d[0] + y * d[1]; if (k === i || f < 8) return; const q = f + 2.5 * Math.abs(x * d[1] + y * d[0]); if (q < bd) { bd = q; best = k; } }); if (best >= 0) $("vessels").children[best].focus();
}
function wirePlay() {
  const at = (e) => { let hit = -1, bd = 1e9; if (trial) gfx.vessels.forEach((v, i) => { const r = gfx.hitRect(i), d = Math.abs(e.clientX - (r.x + r.w / 2)); if (e.clientX >= r.x && e.clientX <= r.x + r.w && e.clientY >= r.y && e.clientY <= r.y + r.h && d < bd) { bd = d; hit = i; } }); return hit; };
  let down = -1, was = -1; const st = $("stage");
  st.addEventListener("pointerdown", (e) => { if (e.button || !e.isPrimary) return; down = at(e); was = picked; if (down < 0) { if (picked >= 0) pick(-1); return; } if (down !== picked) tap(down); });
  st.addEventListener("pointerup", (e) => { if (down < 0) return; const up = at(e); if (up >= 0 && up !== down && picked === down) tap(up); else if (up === down && was === down && picked === down) pick(-1); down = -1; }); // drag to pour; second tap sets it back down
  st.addEventListener("pointercancel", () => { down = -1; });
  $("hMenu").onclick = () => { watch?.pause(); openMap(startLevel); }; $("hSettings").onclick = () => { watch?.pause(); openSettings({ apply: applySettings, guide: readGuide, restart, home: goTitle, reset: eraseAll }); };
  $("thesis").onclick = () => { if (!trial) return; between.study = 1; watch?.pause(); openThesis(trial); }; $("bank").onclick = () => { watch?.pause(); openCodex("Nature"); };
  addEventListener("keydown", (e) => {
    if (scene !== "play" || speech.open || sheetOpen() || e.metaKey || e.ctrlKey || e.altKey || /INPUT|SELECT/.test(e.target.tagName)) return; const k = e.key.toLowerCase();
    if (/^[1-9]$/.test(k)) tap(Number(k) - 1); else if (k === "z" || k === "u") useRelic("rewind"); else if (k === "h") useRelic("counsel"); else if (k === "r") restart(); else if (k === "escape") { if (picked >= 0) pick(-1); else $("hSettings").click(); }
  });
}
function pick(i) { const v = picked; picked = i; gfx.select(i); if (i >= 0) { const b = trial.board.bottles[i]; audio.select(b.length / trial.board.cap); vibrate(6); log("bottle_select", { level, moveIndex: trial.pours, idx: i, bottleType: kind(i) }); } else if (v >= 0) audio.deselect(); label(); if (guide?.on) guideShow(); }
const kind = (i) => { const b = trial.board.bottles[i]; return trial.board.locked[i] ? "corked" : trial.hidden[i].some(Boolean) ? "sealedUnknown" : !b.length ? "empty" : !trial.canLift(i) ? "solved" : "open"; };
function refuse(why, i, from = -1) {
  const { bottles, keystone } = trial.board, top = (k) => { const b = bottles[k] || []; return b.length ? V.elementName(trial.spec.elements[b[b.length - 1]]) : ""; }; gfx.refuse(i); audio.refuse(); vibrate([8, 30, 8]);
  if (guide) { guide.mute = Date.now() + 2600; guideSoon(2700); } note(V.refused(why, { from: top(from), onto: top(i), key: keystone >= 0 ? V.elementName(trial.spec.elements[keystone]) : "" }), "annoyed", 3000);
}
function tap(i) {
  if (scene !== "play" || !trial || trial.over || ending || speech.open || i >= trial.board.bottles.length) return; touchIdle();
  if (picked < 0) { if (trial.canLift(i)) pick(i); else refuse(trial.board.locked[i] ? "cork" : trial.board.bottles[i].length ? "sealed" : "empty", i); return; }
  if (i === picked) return pick(-1);
  const from = picked, tense = trial.stages.some((s) => s >= 2) || (trial.fuse !== null && trial.fuse <= 5), r = trial.pour(from, i); P.noteMove(r.ok); log("pour_attempt", { level, moveIndex: trial.pours, from, to: i, legal: r.ok, blockedBy: r.why || null, fromType: kind(from), toType: kind(i) });
  if (!r.ok) { watch?.refuse(); refuse(r.why, i, from); if (trial.canLift(i)) pick(i); return; }
  watch?.pour(Date.now(), { from, colour: r.colour, stages: r.stages, revealed: r.revealed, released: r.released.length > 0, empties: trial.board.bottles.filter((b) => !b.length).length, tense }); settleGrace();
  picked = -1; gfx.select(-1); gfx.hint(-1, -1); hush(); $("deadend").hidden = true; log("pour_execute", { level, moveIndex: trial.pours, from, to: i, segments: r.amount, isWin: r.over === "win" });
  if (guide) guide.on = false; if (r.over) ending = true; queue.push(r); pump(); label(); hud(); keep(); if (!r.over) checkDead();
}

/* ================= Playback: animation follows logic ================= */
function pump() {
  const src = new Set(), dst = new Set(), held = new Set(); for (const p of gfx.pours) { src.add(p.a.i); dst.add(p.b.i); }
  for (const q of queue.slice()) {
    if (src.has(q.from) || dst.has(q.from) || src.has(q.to) || held.has(q.from) || held.has(q.to)) { held.add(q.from); held.add(q.to); continue; }
    queue.splice(queue.indexOf(q), 1); src.add(q.from); dst.add(q.to); perform(q);
  }
}
function perform(q) {
  const my = epoch, t = trial, cap = t.board.cap, live = () => my === epoch && t === trial;
  const now = gfx._vol(gfx.vessels[q.to]) || 0; gfx.pour(q.from, q.to, q.colour, q.amount, {
    onFlow: (sec) => { if (live()) audio.pour(sec / (gfx.haste || 1), now, Math.min(1, now + q.amount / cap)); },
    onLand: () => { if (!live()) return; vibrate(8); if (q.revealed || q.unveiled) { gfx.reveal(q.hidden); audio.reveal(); } gfx.setStages(q.stages);
      if (q.completed) { gfx.complete(q.to, q.combo); audio.complete(q.combo); vibrate([10, 25, 18]); if (V.COMBOS[Math.min(q.combo, 5)] && !q.over) whisper(V.COMBOS[Math.min(q.combo, 5)], "impressed", 2200); }
      if (q.released.length) { log("keystone_solved", { level, moveIndex: t.pours }); log("cork_unlock", { level, moveIndex: t.pours, method: "keystone", count: q.released.length }); setTimeout(() => { if (live()) { gfx.release(q.released); audio.release(); } }, 420); }
      if (q.warn && !q.over) { audio.tremor(q.warn); const n = getSave().seen.shaken || 0, i = q.stages.indexOf(q.warn); patchSave((x) => { x.seen.shaken = n + 1; }); note(n < 4 ? V.TIPS.shaking(t.spec.instability.collapses) : V.warning(q.warn, bankNow), q.warn >= 3 ? "furious" : "annoyed", 6000, atVessel(i)); }
      const r = q.fuse !== null && t.spec.reaction && V.ruleOf(t.spec.thesisKey), line = r && V.FUSE(V.elementName(r.element), r.result, q.fuse); if (line && !q.over) { audio.tremor(2); whisper(line, "frustrated"); }
      if (q.over) return; if (guide) guideNext(); else lateTip(); },
    onDone: () => { if (!live()) return; setTimeout(() => { if (!live()) return; pump(); if (q.over) settle(q); }, 0); },
  });
}
async function settle(q) {
  const my = epoch; while (queue.length || !gfx.idle) { await wait(60); if (my !== epoch) return; }
  if (q.over === "win") { await wait(prefersReducedMotion() ? 200 : 520); if (my === epoch) win(); }
  else { if (q.over === "collapse") { gfx.collapse(q.broke); audio.shatter(); vibrate([40, 30, 90]); await wait(1150); } else { audio.fail(); await wait(500); } if (my === epoch) fail(q.over); }
}
function keep() { const t = trial; patchSave((s) => { s.resume = t.over ? null : { ...t.save(), seed }; }); }

/* ================= Teaching =================
   Three layers: a card with a demonstration when a rule is new, a hand that points at the real
   thing on the board, and a guided first trial. Everything here shows once per player. */
function aim(rect) { aimed = rect || null; const h = $("hand"); if (!h.firstChild) h.append(handIcon()); h.classList.toggle("on", !!aimed); for (const n of document.querySelectorAll(".nudge")) n.classList.remove("nudge"); if (aimed) placeHand(); }
function placeHand() { const r = aimed(), h = $("hand"); if (!r) return; const low = r.vessel ? r.y + r.h * 0.62 : r.y + r.h + 4, flip = !r.vessel && low + 60 > innerHeight; h.classList.toggle("flip", flip); h.style.left = `${Math.min(innerWidth - 24, r.x + r.w / 2)}px`; h.style.top = `${flip ? r.y - 56 : low}px`; }
const atVessel = (i) => () => (gfx.vessels[i] ? { ...gfx.hitRect(i), vessel: true } : null);
const atNode = (n) => () => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
function note(text, m, hold, target) { whisper(text, m, hold, true); $("whisper").classList.add("teach"); if (!target) return; if (target.id && innerHeight > 520) $("whisper").classList.add("low"); // pointing at the top bar: speak from the bottom
  if (target.nodeType) { aim(atNode(target)); target.classList.add("nudge"); } else aim(target); }
const relicNode = (k) => $("relics").querySelector(`[data-k=${k}]`);

function newLaws(spec) {
  const s = getSave(), c = spec.instability?.collapses;
  return [["veil", spec.hidden.some((h) => h.some(Boolean))], ["instability", spec.instability && !c], ["collapse", c], ["keystone", spec.board.locked.some(Boolean)], ["reaction", spec.reaction]].filter(([k, on]) => on && !s.seen[k]).map(([k]) => k);
}
const mark = (k) => patchSave((s) => { s.seen[k] = 1; });
const untaught = (k) => { const s = getSave(); return !s.seen[k] && (!s.levels[level] || s.seen.relearn); }; // veterans replaying old trials are left in peace
async function teach(n, spec, my) {
  const t = trial, first = n === 1 && untaught("guided");
  if (first && !t.pours && !getSave().seen.basics) { await openLesson("basics"); if (my !== epoch) return; mark("basics"); }
  const laws = newLaws(spec); for (const k of laws) { await wait(laws[0] === k ? 500 : 250); if (my !== epoch) return; await openLesson(k); if (my !== epoch) return; mark(k); }
  if (first) { guide = { n: t.pours, move: null, on: false, mute: 0 }; guideNext(); return; }
  startIdle(); const el0 = V.elementName(spec.elements[0]), k = laws[laws.length - 1], b = t.board;
  if (k === "veil") note(V.TIPS.veil, "amused", 12000, atVessel(t.hidden.findIndex((h) => h.some(Boolean))));
  else if (k === "keystone") note(V.TIPS.keystone(V.elementName(spec.elements[b.keystone])), "impressed", 12000, atVessel(b.locked.indexOf(true)));
  else if (k === "reaction") note(V.TIPS.reaction(el0), "frustrated", 12000, $("fuse"));
  else if (k) note(V.TIPS[k], "encouraging", 7000);
  else if (n === 2 && untaught("t_stars")) { mark("t_stars"); note(V.TIPS.stars(starLimits(spec.par)[1]), "encouraging", 12000, $("tally")); }
  else if (n === 4 && untaught("t_counsel")) { mark("t_counsel"); note(V.TIPS.counsel, "satisfied", 12000, relicNode("counsel")); }
  else if (n === 5 && untaught("t_vessel")) { mark("t_vessel"); note(V.TIPS.vessel, "encouraging", 12000, relicNode("vessel")); }
}
function lateTip() { if (level === 3 && trial.pours >= 2 && trial.uses.rewind && untaught("t_rewind")) { mark("t_rewind"); note(V.TIPS.rewind(trial.uses.rewind), "encouraging", 12000, relicNode("rewind")); } }

let guideTimer = 0;
function guideSoon(ms) { clearTimeout(guideTimer); const g = guide, my = epoch; guideTimer = setTimeout(() => { if (g && g === guide && my === epoch && !trial.over) { g.on = true; guideShow(); } }, ms); }
// Two pours are led by the hand. After that he only steps in when nothing has happened for a while.
async function guideNext() {
  const g = guide, t = trial; clearTimeout(guideTimer); g.on = false; g.move = null; const r = await analyse(t.board, 4000); if (g !== guide || t !== trial || t.over || !r.moves?.length) return; g.move = r.moves[0]; g.n = t.pours;
  if (g.n < 2) { g.on = true; guideShow(); } else { if (g.n === 2) note(V.GUIDE.goal, "satisfied", 6000); guideSoon(6000); }
}
function guideShow() {
  const g = guide; if (!g?.move || Date.now() < g.mute || queue.length) return; const [a, b] = g.move, B = trial.board.bottles, e = V.elementName(trial.spec.elements[B[a][B[a].length - 1]]), held = picked === a, L = V.GUIDE.lift[Math.min(g.n, 2)];
  gfx.hint(held ? b : a, -1); note(held ? V.GUIDE.pour(e, !B[b].length) : typeof L === "function" ? L(e) : L, "encouraging", 60000, atVessel(held ? b : a));
}

/* ---------------- Dead ends and silence ---------------- */
let deadCheck = 0;
function checkDead() {
  const my = epoch, t = trial, n = ++deadCheck; setTimeout(async () => { if (my !== epoch || n !== deadCheck || t.over) return; const r = await analyse(t.board, 30000); if (my !== epoch || n !== deadCheck || t.over || r.status !== "dead") return;
    const d = $("deadend"), acts = d.lastElementChild; d.firstElementChild.textContent = V.DEAD_END; acts.replaceChildren(...[t.uses.rewind && t.history.length && el("button.btn", { textContent: "Rewind", onclick: () => useRelic("rewind") }), t.uses.vessel && el("button.btn", { textContent: "Add a vessel", onclick: () => useRelic("vessel") }), el("button.btn.quiet", { textContent: "Start over", onclick: restart })].filter(Boolean)); hush(); d.hidden = false; }, 700);
}
function startIdle() { stopIdle(); if (guide) return; const t = trial, help = level <= 10 && t && !t.hinted && !t.nudged; idleTimer = setTimeout(() => { if (help) { if (scene === "play" && t === trial && !t.over && !speech.open && !sheetOpen() && !document.hidden && $("deadend").hidden) { t.nudged = true; note(V.TIPS.counsel, "encouraging", 8000, relicNode("counsel")); } startIdle(); return; } if (scene === "play" && trial && !trial.over && !speech.open && !sheetOpen() && !document.hidden) { whisper(pickLoreLine("intro", { f: Math.random }), "amused", 4200); } }, help ? 20000 : 45000); }
const touchIdle = () => { P.sig.last && startIdle(); }; function stopIdle() { clearTimeout(idleTimer); }

/* ================= Relics ================= */
function useRelic(k) {
  const t = trial, R = V.RELICS[k]; if (!t || ending || scene !== "play" || speech.open) return;
  const no = (m) => { audio.refuse(); whisper(m, "annoyed", 2400, true); };
  if (k !== "counsel") { if (!t.uses[k]) return no(R.spent); if ((k === "key" && !t.corked) || (k === "rewind" && !t.history.length) || (k === "vessel" && t.board.bottles.length >= 14)) return no(R.none); }
  const go = () => { if (t === trial) invoke(k, R); }; watch?.pause(); if (getSave().seen[`relic_${k}`]) return go(); openRelic(R, () => { patchSave((s) => { s.seen[`relic_${k}`] = 1; }); go(); });
}
function invoke(k, R) {
  const t = trial; picked = -1; gfx.select(-1); $("deadend").hidden = true; touchIdle();
  if (k === "counsel") return counsel(t);
  if (k === "rewind") { if (!t.rewind()) return; watch?.rewind(); P.sig.undos++; resync(); audio.rewind(); gfx.shock(innerWidth / 2, innerHeight / 2, 0.5); whisper(R.line, "amused", 2200, true); }
  if (k === "key") { resyncIfBusy(); const f = t.key(); if (!f) return; watch?.key(); gfx.release(f); audio.release(); log("deco_key_use", { level, moveIndex: t.pours, unlockedCount: f.length }); log("cork_unlock", { level, moveIndex: t.pours, method: "deco_key", count: f.length }); whisper(R.line, "satisfied", 2600, true); }
  if (k === "vessel") { resyncIfBusy(); if (!t.vessel()) return; gfx.addVessel(); $("vessels").append(vesselButton(t.board.bottles.length - 1)); placeButtons(); audio.stopper(); whisper(R.line, "encouraging", 2600, true); }
  ending = false; failed = false; label(); hud(); keep(); checkDead(); if (guide) guideNext();
}
function resync() { queue = []; ending = false; gfx.board = trial.board; gfx.syncBoard(trial.hidden); gfx.setStages(trial.stages); }
const resyncIfBusy = () => { if (queue.length || !gfx.idle) resync(); };
async function counsel(t) {
  const r = await analyse(t.board, 60000); if (t !== trial || t.over) return; if (r.status === "dead") { audio.refuse(); whisper("There is nothing left to advise. Rewind, or start over.", "disappointed"); checkDead(); return; } if (!r.moves?.length) { whisper("Even I need a moment with this one. Clear something and ask again.", "annoyed"); return; }
  t.hinted = true; watch?.pause(); keep(); gfx.hint(...r.moves[0]); audio.hint(); whisper(V.RELICS.counsel.line, "encouraging", 2600, true); hud();
}
async function restart() { if (!trial) return; if (!trial.over && trial.pours) { P.sig.resets++; if ($("deadend").hidden) between.perfect = 1; else patchSave((s) => { s.bank.lostAt = Date.now(); }); if (trial.pours > 3) record("deadlock"); } startLevel(level, { fresh: true }); }

/* ================= Endings ================= */
function record(result) {
  const t = trial; readTrial(result); bankNow = P.inferBANK().bank;
  log("level_end", { level, result, moves: t.pours, invalid: t.invalid, undos: t.undos, resets: P.sig.resets });
  return recordLevelEnd({ result, level, thesisKey: t.spec.thesisKey, elementsInPlay: t.spec.elements, pours: t.poured, bankVote: P.readBANK().lead, trapLive: !!t.spec.reaction, cleanLevel: t.invalid === 0, struggled: t.invalid >= 6, sig: { moves: t.pours, invalid: t.invalid, undos: t.undos, resets: P.sig.resets } }).unlocks || [];
}
// Guided pours are the hand's, not the player's, so the first trial says nothing.
function readTrial(result) {
  const t = trial, { reads, ...extra } = between, w = watch; between = { reads: [] }; watch = null; if (!w || guide) return;
  extra.help = t.hinted ? 1 : -0.15; extra.study ??= -0.2; if (reads.length) extra.story = reads.reduce((a, b) => a + b, 0) / reads.length;
  const signals = w.signals({ result, pours: t.pours, extra }); patchSave((s) => remember(s.bank, { level, result, at: Date.now(), signals }));
  const e = P.readBANK(); log("bank_signals", { level, result, signals, share: e.share, order: e.order, sure: e.sure });
}
// After a loss: do they come straight back? Judged on the fourth pour of the next attempt.
function settleGrace() { const at = getSave().bank.lostAt; if (!at || trial.pours < 4) return; const min = (Date.now() - at) / 60000; between.grace = min < 10 ? 0.4 : min > 60 ? -0.8 : 0; patchSave((s) => { s.bank.lostAt = 0; }); }
async function win() {
  const t = trial, my = epoch, stars = starsFor(t.spec.par, t.pours, t.hinted), old = getSave().levels[level], unlocks = record("win"), m = P.judge("win", t, stars), n = level + 1; mood = m; stopIdle(); hush(); if (guide) { guide = null; clearTimeout(guideTimer); mark("guided"); }
  patchSave((s) => { s.levels[level] = { stars: Math.max(stars, old?.stars || 0), best: Math.min(t.pours, old?.best ?? 1e9) }; s.resume = null; owed = Math.max(stars, old?.stars || 0) < 3 ? level : 0; s.progress.highestLevel = Math.max(s.progress.highestLevel, n); s.progress.level = s.progress.questId = n; const a = unlocks.find((u) => u.type.startsWith("archetype_")); if (a) s.pendingNaming = a; }); saveNow();
  gfx.victory(); audio.victory(); vibrate([12, 40, 12, 40, 30]); gfx.dangerTo = 0; audio.setTension(0); restoreCompanion(m); requestLevel(seed, n, modFor(n)).catch(() => {}); prefetchNode(n);
  await wait(prefersReducedMotion() ? 300 : 1250); if (my !== epoch) return;
  const [head, line] = V.VERDICT[m] || V.VERDICT.satisfied, rs = [0, 1, 2].map((i) => star(false, "big")), better = old?.best && t.pours < old.best, notes = unlocks.filter((u) => !u.type.startsWith("archetype_")).map((u) => (u.type === "mastery" ? `Mastered ${u.name}` : u.state === "survived" ? `Survived ${u.name}` : `Resolved ${u.name}`));
  const next = el("button.btn.primary", { textContent: "Next trial", onclick: () => { audio.ui(); startLevel(n); } });
  $("result").replaceChildren(el("div.panel", {}, el("div.trio", {}, rs), el("h2", { textContent: head }), el("p.line", { textContent: line }), el("dl", {}, el("div", {}, el("dt", { textContent: "Pours" }), el("dd", { textContent: t.pours })), el("div", {}, el("dt", { textContent: stars === 3 ? "Three stars at" : t.hinted && stars === 2 ? "Counselled" : "Three stars at" }), el("dd", { textContent: starLimits(t.spec.par)[1] })), el("div", {}, el("dt", { textContent: better ? "New best" : "Best" }), el("dd", { textContent: Math.min(t.pours, old?.best ?? 1e9) }))), notes.length > 0 && el("div.notes", {}, notes.slice(0, 4).map((x) => el("span.chip", { textContent: x }))), el("div.acts", {}, next, el("div.pair", {}, el("button.btn.quiet", { textContent: "Again", onclick: () => startLevel(level, { fresh: true }) }), el("button.btn.quiet", { textContent: "Map", onclick: () => openMap(startLevel) })))));
  setScene("result"); next.focus({ preventScroll: true });
  for (let i = 0; i < stars; i++) { await wait(prefersReducedMotion() ? 0 : 330); if (my !== epoch) return; rs[i].classList.add("on", "pop"); audio.star(i); vibrate(10); }
}
async function fail(why) {
  if (failed) return; failed = true; const t = trial, my = epoch; stopIdle(); hush(); if (why === "collapse") logCollapse({ level, bankVote: bankNow });
  const f = V.failure(why, bankNow, t.spec.thesisKey); mood = P.judge(why, t); const c = [];
  if (why !== "reaction" && t.uses.rewind && t.history.length) c.push({ label: "Rewind", value: "rewind" }); if (why === "stuck" && t.uses.vessel) c.push({ label: "Add a vessel", value: "vessel" }); c.push({ label: "Start over", value: "again" });
  const pickd = await speech.say({ ...f, mood: why === "stuck" ? f.mood : mood, choices: c }); if (my !== epoch) return;
  if (pickd === "again") { patchSave((s) => { s.bank.lostAt = Date.now(); }); record(why === "stuck" ? "deadlock" : why); P.sig.resets++; startLevel(level, { fresh: true }); return; }
  ending = false; invoke(pickd, V.RELICS[pickd]); restoreCompanion("annoyed"); startIdle();
}

boot();
