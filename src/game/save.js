// src/game/save.js
// The persistent quest save — single source of durable truth (QUEST_SPEC.md §1).
// Fixes the reload-resets-quest bug (level was in-memory only) and holds the
// archetype / codex / chronicle / chapter state for every quest system.
//
// No imports from app.js (avoid circular deps); app.js imports from here.

const SAVE_KEY = "ma_save_v1";
const SAVE_VERSION = 1;

export function defaultSave() {
  return {
    version: SAVE_VERSION,
    createdAt: 0,
    updatedAt: 0,
    playerName: "",
    progress: { level: 1, questId: 1, act: 1, highestLevel: 1, runSeed: 0 },
    archetype: {
      counts: { B: 0, A: 0, N: 0, K: 0 },
      current: null,      // "B"|"A"|"N"|"K"
      confidence: 0,
      tier: 0,            // 0 Unseen, 1 Sensed, 2 Named, 3 Ascended
      named: false,
      traits: [],         // persistent perk ids
    },
    bank: { trials: [], days: {}, lostAt: 0 }, // what BANK is estimated from: see bank.js
    chronicle: [],        // capped ring of deeds, newest last
    codex: { elements: {}, theses: {}, lessons: {} },
    chapters: { currentId: "I", reached: ["I"] },
    // The mood MA is *currently wearing*, earned from how you played. Updated in
    // the background after every level so his next appearance already reflects
    // your recent form (and so we can preload that exact portrait ahead of time).
    dm: { mood: "encouraging", frame: 0 },
    levels: {},           // level -> { stars, best }
    settings: { music: 0.6, sfx: 0.9, haptics: true, symbols: true, motion: "auto", quality: "auto" },
    seen: {},             // lessons and relic cards already shown
    nextMod: null,        // { level, mod } a quest node's alteration, for that one trial
    resume: null,         // a trial interrupted by closing the page
  };
}

let _save = null;
let _dirty = false;
let _timer = null;

function migrate(s) {
  const base = defaultSave();
  if (!s || typeof s !== "object") return base;
  // Votes from before 4.2 measured speed and mistakes. Set them aside; the name and its gift stay until new votes say otherwise.
  if (!s.bank && s.archetype?.counts) s = { ...s, archetype: { ...s.archetype, before: s.archetype.counts, counts: undefined } };
  // Deep-merge known sub-objects so new fields appear on old saves.
  return {
    ...base,
    ...s,
    version: SAVE_VERSION,
    progress: { ...base.progress, ...(s.progress || {}) },
    archetype: {
      ...base.archetype,
      ...(s.archetype || {}),
      counts: { ...base.archetype.counts, ...((s.archetype || {}).counts || {}) },
      traits: Array.isArray(s.archetype?.traits) ? s.archetype.traits : [],
    },
    bank: { ...base.bank, ...(s.bank || {}), trials: Array.isArray(s.bank?.trials) ? s.bank.trials : [], days: { ...(s.bank?.days || {}) } },
    chronicle: Array.isArray(s.chronicle) ? s.chronicle : [],
    codex: {
      elements: { ...(s.codex?.elements || {}) },
      theses: { ...(s.codex?.theses || {}) },
      lessons: { ...(s.codex?.lessons || {}) },
    },
    chapters: {
      ...base.chapters,
      ...(s.chapters || {}),
      reached: Array.isArray(s.chapters?.reached) ? s.chapters.reached : ["I"],
    },
    dm: { ...base.dm, ...(s.dm || {}) },
    levels: { ...(s.levels || {}) },
    settings: { ...base.settings, ...(s.settings || {}) },
    seen: { ...(s.seen || {}) },
  };
}

// legacy: { playerName, runSeed } used to seed a brand-new save for continuity.
export function loadSave(legacy = {}) {
  let raw = null;
  try { raw = localStorage.getItem(SAVE_KEY); } catch {}
  if (raw) {
    try { _save = migrate(JSON.parse(raw)); }
    catch { _save = defaultSave(); }
  } else {
    _save = defaultSave();
    if (legacy.playerName) _save.playerName = legacy.playerName;
    if (legacy.runSeed) _save.progress.runSeed = legacy.runSeed;
    _save.createdAt = Date.now();
    saveNow();
  }
  return _save;
}

export function getSave() { return _save || loadSave(); }

export function patchSave(fn) {
  const s = getSave();
  try { fn(s); } catch {}
  _dirty = true;
  scheduleWrite();
  return s;
}

function scheduleWrite() {
  if (_timer) return;
  _timer = setTimeout(() => { _timer = null; if (_dirty) saveNow(); }, 250);
}

export function saveNow() {
  const s = getSave();
  s.updatedAt = Date.now();
  _dirty = false;
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(s)); } catch {}
}

export function resetSave() {
  try { localStorage.removeItem(SAVE_KEY); } catch {}
  _save = null;
  if (_timer) { clearTimeout(_timer); _timer = null; }
  _dirty = false;
}

// Flush pending writes when the tab is backgrounded/closed.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && _dirty) saveNow();
  });
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => { if (_dirty) saveNow(); });
}
