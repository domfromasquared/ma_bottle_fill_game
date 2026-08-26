// src/game/app.js
// The heavyweight BANK profiler (bankInference.js) is dev-only and no longer
// eagerly parsed on load — call window.loadBankProfiler() to pull it in on demand.
import { ELEMENTS, THESES } from "../../element_schema.js";
import { getJSON, setJSON, setNum } from "../utils/storage.js";
import { makeRng, hashSeed, randInt } from "../utils/rng.js";
import { singleFlight } from "../utils/singleFlight.js";
import { postJSON } from "../utils/http.js";
import { makeToaster, qs } from "../utils/ui.js";
import {
  prefersReducedMotion,
  clamp01,
  lerp,
  easeOutQuart,
  easeInOutQuart,
  vibrate,
  Ticker,
  damp,
} from "./motion.js";
import { loadSave, getSave, patchSave, saveNow, resetSave } from "./save.js";
import {
  recordLevelEnd,
  logCollapse,
  getCodexView,
  getArchetype,
  getActiveTraits,
  getChronicle,
  selectMemoriesForDM,
  markMemoryReferenced,
  ARCHETYPES,
  CHAPTERS,
  chapterForLevel,
} from "./progression.js";
import { localQuestNode, localChapterMonologue } from "./narrative.js";
import { preloadMood, DM_FRAME_COUNT } from "./dmAssets.js";

/* ---------------- Constants ---------------- */
const FORESHADOW_START_LEVEL = 10;
const STABILIZER_UNLOCK_LEVEL = 15;
/* ========================= Telemetry (local, dev-first) =========================
   Stored in localStorage as a ring buffer. Export via maExportTelemetry().
   NOTE: BANK inference expects eventType + moveIndex + legal where applicable.
================================================================================== */
const TELEMETRY_KEY = "ma_telemetry_v1";
const TELEMETRY_MAX = 1000;

function telemetryIsOff() {
  return localStorage.getItem("maTelemetryOff") === "1";
}

// In-memory telemetry buffer (loaded once), persisted to localStorage on a
// debounce. Previously every gameplay event did a full read+parse+stringify+write
// of up to 1000 events synchronously on the interaction path — pure jank.
let _telemetryBuf = null;
let _telemetryDirty = false;
let _telemetryTimer = null;

function getTelemetry() {
  if (_telemetryBuf) return _telemetryBuf;
  try {
    const raw = localStorage.getItem(TELEMETRY_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    _telemetryBuf = Array.isArray(arr) ? arr : [];
  } catch {
    _telemetryBuf = [];
  }
  return _telemetryBuf;
}

function flushTelemetry() {
  if (_telemetryTimer) { clearTimeout(_telemetryTimer); _telemetryTimer = null; }
  if (!_telemetryDirty || !_telemetryBuf) return;
  _telemetryDirty = false;
  try {
    localStorage.setItem(TELEMETRY_KEY, JSON.stringify(_telemetryBuf));
  } catch {
    // ignore quota errors
  }
}

function pushTelemetry(evt) {
  if (telemetryIsOff()) return;
  const now = Date.now();
  const e = {
    // keep both for backward/forward compatibility
    t: now,
    ts: now,
    eventType: evt.eventType,
    ...evt,
  };
  const arr = getTelemetry();
  arr.push(e);
  if (arr.length > TELEMETRY_MAX) arr.splice(0, arr.length - TELEMETRY_MAX);
  _telemetryDirty = true;
  if (!_telemetryTimer) _telemetryTimer = setTimeout(flushTelemetry, 2000);
}

// Persist immediately when the tab is hidden/closed so buffered events aren't lost.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushTelemetry);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) flushTelemetry();
  });
}

window.maExportTelemetry = function maExportTelemetry() {
  const arr = getTelemetry();
  const blob = new Blob([JSON.stringify(arr, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `ma_telemetry_${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2500);
};

// Dev-only: lazily load the heavyweight BANK profiler when a console needs it
// (keeps ~16KB out of the initial parse). Usage: await window.loadBankProfiler().
window.loadBankProfiler = () => import("./bankInference.js");

function bottleTypeForTelemetry(i) {
  const b = state.bottles[i] || [];
  if (state.locked?.[i]) return "corked";
  if (state.sealedUnknown?.[i]) return "sealedUnknown";
  if (!b.length) return "empty";
  // solved bottle (full single color)
  if (b.length === state.capacity && b.every((x) => x === b[0])) return "solved";
  return "open";
}

function canPourInfo(from, to) {
  if (from === to) return { legal: false, blockedBy: "same" };
  if (state.locked[from] || state.locked[to]) return { legal: false, blockedBy: "cork" };
  const a = state.bottles[from], b = state.bottles[to];
  if (!a.length) return { legal: false, blockedBy: "empty" };
  if (b.length >= state.capacity) return { legal: false, blockedBy: "capacity" };
  const color = topColor(a), target = topColor(b);
  const ok = (target === null || target === color);
  return { legal: ok, blockedBy: ok ? null : "rule" };
}


const DEFAULT_PROD = "https://ma-bottle-fill-api.onrender.com";
const DEFAULT_LOCAL = "http://localhost:8787";
const isLocal =
  location.hostname === "localhost" || location.hostname === "127.0.0.1";

const INVALID_POUR_PUNISH_THRESHOLD = 3;

// Soft-deadlock detection ("no progressive moves")
// We treat back-and-forth cycling with no meaningful progress as a fail-state.
// This avoids "infinite legal pours" that can never lead to completion.
const SOFT_DEADLOCK_WINDOW = 18;          // recent valid pours to consider
const SOFT_DEADLOCK_REPEAT_MIN = 3;       // same exact state seen this many times inside the window
const SOFT_DEADLOCK_STALL_MOVES = 14;     // consecutive valid pours with no progress = fail

const SIN_QUEUE_KEY = "ma_sinQueue";

const PLAYER_NAME_KEY = "ma_playerName";
const PLAYER_NAME_MAX = 14;
const DEFAULT_PLAYER_NAME = "Acolyte";

const SPEECH_THEME_KEY = "ma_speechTheme";
const API_BASE_KEY = "ma_apiBase";

const RUN_SEED_KEY = "ma_runSeed";
const DM_COUNT_KEY = "ma_dmAppearCount";
const NEXT_DM_KEY = "ma_nextDMAtLevel";

const INTRO_SEEN_KEY = "ma_introSeen";
const NAME_PROMPTED_KEY = "ma_namePrompted";

/* ---------------- Anim constants ---------------- */
const INPUT_LOCK_PADDING_MS = 0;

/* Classic tilt-pour (see MOTION_SPEC.md §2.4) */
const POUR_TOTAL_MS = 820;   // full choreography: anticipate → lean → flow → return
const POUR_TILT_DEG = 60;    // lean angle of the pouring bottle
const POUR_FLOW_START = 0.34; // normalized time the liquid starts moving
const POUR_FLOW_END = 0.72;   // normalized time the liquid finishes / lands

/* ---------------- Instability system ---------------- */
/**
 * Untouched full+mixed bottles destabilize after a move-threshold.
 * - "Untouched" counts ONLY valid pours (applyPourState).
 * - Locked bottles are immune.
 * - Modifiers do NOT count as moves (we don't tick here).
 * - Early game: warnings exist, but no collapse (training mode).
 */
const INSTABILITY_ENABLE_LEVEL = 8; // warnings begin (training mode)
const INSTABILITY_COLLAPSE_LEVEL = 14; // collapse can fail the level

const INSTABILITY_STAGE_MAX = 3;
const INSTABILITY_COLLAPSE_STAGE = 4;

// stage thresholds: stage1 at X, stage2 at X+3, stage3 at X+5, collapse at X+7
const STAGE_OFFSETS = [0, 0, 3, 5, 7];

// mostly-solved mercy default (thesis may enable it)
const MOSTLY_SOLVED_ENABLED_DEFAULT = false;

// per-level tracking
let levelMoveIndex = 0;
let lastTouchedMove = [];
let untouchedMoves = [];
let instabilityStage = [];
let warnedStage2 = [];
let warnedStage3 = [];
let instabilityEnabledThisLevel = false;
let collapseEnabledThisLevel = false;
let mostlySolvedEnabledThisLevel = MOSTLY_SOLVED_ENABLED_DEFAULT;

// deterministic-ish random salt (no LLM)
let instabilityLineSalt = 0;

// mod overlay pause
let modOverlayOpen = false;

function setGamePaused(paused) {
  modOverlayOpen = !!paused;
  try {
    grid.inert = paused;
  } catch {}
}

/* ---------------- DM anti-repeat memory ---------------- */
const USED_VOICE_IDS_KEY = "ma_usedVoiceIds";
const USED_VOICE_IDS_MAX = 24;

function getUsedVoiceIds() {
  const v = getJSON(USED_VOICE_IDS_KEY, []);
  return Array.isArray(v) ? v.slice(0, USED_VOICE_IDS_MAX) : [];
}

function pushUsedVoiceIds(ids) {
  const cur = getUsedVoiceIds();
  const add = (Array.isArray(ids) ? ids : []).map(String).filter(Boolean);

  // newest-first, de-dupe
  const seen = new Set();
  const merged = [...add, ...cur].filter((x) => {
    const k = String(x);
    if (!k) return false;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  setJSON(USED_VOICE_IDS_KEY, merged.slice(0, USED_VOICE_IDS_MAX));
}

/* ---------------- Player Modifiers (3-slot system) ---------------- */
const MODIFIERS = {
  DECOHERENCE_KEY: {
    id: "DECOHERENCE_KEY",
    name: "Decoherence Key",
    icon: "assets/modifiers/decoherence_key_selector.png",
    perLevelUses: 1,
    tooltip: "Uncorks all corked bottles on this level.",
    maLine: "Use when you know the seal is the problem.",
    bankSignal: "Knowledge / Control",
  },
  TEMPORAL_RETRACTION: {
    id: "TEMPORAL_RETRACTION",
    name: "Temporal Retraction Vial",
    icon: "assets/modifiers/temporal_retraction_vial_selector.png",
    perLevelUses: 3,
    tooltip: "Rewinds to a previous valid state.",
    maLine: "Fixes impulsive moves without restarting.",
    bankSignal: "Action / Impulse Recovery",
  },
  EQUILIBRIUM_VESSEL: {
    id: "EQUILIBRIUM_VESSEL",
    name: "Equilibrium Vessel",
    icon: "assets/modifiers/equilibrium_vessel_selector.png",
    perLevelUses: 1,
    tooltip: "Adds a stabilizing empty bottle and auto-siphons if possible.",
    maLine: "Prevents deadlock. Does not solve the puzzle.",
    bankSignal: "Nurturing / Safety Net",
  },
};

const MOD_SLOTS = [
  MODIFIERS.DECOHERENCE_KEY,
  MODIFIERS.TEMPORAL_RETRACTION,
  MODIFIERS.EQUILIBRIUM_VESSEL,
];

const modState = {
  usesLeft: {
    DECOHERENCE_KEY: MODIFIERS.DECOHERENCE_KEY.perLevelUses,
    TEMPORAL_RETRACTION: MODIFIERS.TEMPORAL_RETRACTION.perLevelUses,
    EQUILIBRIUM_VESSEL: MODIFIERS.EQUILIBRIUM_VESSEL.perLevelUses,
  },
  targeting: null, // "DECOHERENCE_KEY" when armed
};

let undoStack = [];
const MAX_UNDO = 3;

function deepCloneBottles(bottles) {
  return bottles.map((b) => b.slice());
}

function pushUndoSnapshot() {
  undoStack.push({
    bottles: deepCloneBottles(state.bottles),
    locked: state.locked.slice(),
    hiddenSegs: state.hiddenSegs.slice(),
    sealedUnknown: state.sealedUnknown.slice(),
    revealDepthPct: state.revealDepthPct.slice(),
    selected: state.selected,
    levelInvalid,
    punishedThisLevel,
    sigMoves: sig.moves,
    sigInvalid: sig.invalid,
  });
  if (undoStack.length > MAX_UNDO) undoStack.shift();
}

function restoreUndoSnapshot() {
  const snap = undoStack.pop();
  if (!snap) return false;

  state.bottles = deepCloneBottles(snap.bottles);
  state.locked = snap.locked.slice();
  state.hiddenSegs = snap.hiddenSegs.slice();
  state.sealedUnknown = (snap.sealedUnknown || []).slice();
  state.revealDepthPct = (snap.revealDepthPct || []).slice();
  state.selected = snap.selected;

  levelInvalid = snap.levelInvalid;
  punishedThisLevel = snap.punishedThisLevel;

  sig.moves = snap.sigMoves;
  sig.invalid = snap.sigInvalid;
  sig.undos = snap.sigUndos ?? sig.undos;

  syncInfoPanel();
  render();
  redrawAllBottles();

  resetSoftDeadlock();
  recordSoftDeadlockStep();
  return true;
}

/* ---------------- SIN queue ---------------- */
function loadSinQueue() {
  return getJSON(SIN_QUEUE_KEY, []);
}
function saveSinQueue(q) {
  setJSON(SIN_QUEUE_KEY, q.slice(0, 12));
}
function pushSinTag(tag) {
  if (!tag) return;
  const q = loadSinQueue();
  q.push(String(tag));
  saveSinQueue(q);
}
function consumeSinTag() {
  const q = loadSinQueue();
  const next = q.shift() || null;
  saveSinQueue(q);
  return next;
}

/* ---------------- Player identity ---------------- */
function getPlayerName() {
  return (localStorage.getItem(PLAYER_NAME_KEY) || "").trim();
}
function setPlayerName(name) {
  const clean = String(name || "").trim().slice(0, PLAYER_NAME_MAX);
  localStorage.setItem(PLAYER_NAME_KEY, clean);
  return clean;
}
function ensurePlayerName() {
  const n = getPlayerName();
  if (n) return n;
  return setPlayerName(DEFAULT_PLAYER_NAME);
}

/* ---------------- DOM ---------------- */
const statusOut = qs("statusOut");
const grid = qs("grid");
const showToast = makeToaster(qs("toast"));

const settings = qs("settings");
const devBtn = qs("devBtn");
const apiBaseEl = qs("apiBase");
const genReportEl = qs("genReport");

const infoLevel = qs("infoLevel");
const infoMoves = qs("infoMoves");
const infoInvalid = qs("infoInvalid");
const infoThesis = qs("infoThesis");
const infoPlayer = qs("infoPlayer");
// Optional UI (new quest panels) — use getElementById so a missing element is a
// no-op instead of a hard throw (qs() throws by design for required elements).
const infoArchetype = document.getElementById("infoArchetype");
const archTitle = document.getElementById("archTitle");
const archTrait = document.getElementById("archTrait");
const archBar = document.getElementById("archBar");
const chapterCard = document.getElementById("chapterCard");
const chapterCardId = document.getElementById("chapterCardId");
const chapterCardTitle = document.getElementById("chapterCardTitle");
const chapterCardEpigraph = document.getElementById("chapterCardEpigraph");

const thesisLabel = qs("thesisLabel");
const thesisSub = qs("thesisSub");
const glossaryBtn = qs("glossaryBtn");

const glossary = qs("glossary");
const glossaryList = qs("glossaryList");
const chronicleEl = document.getElementById("chronicle");
const chronicleList = document.getElementById("chronicleList");
const chronicleBtn = document.getElementById("chronicleBtn");

const dmWrap = qs("dmWrap");
const dmAvatar = qs("dmAvatar");
const dmCharacter = qs("dmCharacter");
const dmClose = qs("dmClose");
const speech = qs("speech");
const questTitle = qs("questTitle");
const speechText = qs("speechText");
const speechSmall = qs("speechSmall");
const speechNext = qs("speechNext");

const bankRail = qs("bankRail");
const bankExpanded = qs("bankExpanded");

const modSlot1 = qs("modSlot1");
const modSlot2 = qs("modSlot2");
const modSlot3 = qs("modSlot3");

const modOverlay = qs("modOverlay");
const modOverlayImg = qs("modOverlayImg");
const modOverlayName = qs("modOverlayName");
const modOverlayDesc = qs("modOverlayDesc");
const modOverlayUse = qs("modOverlayUse");
const modOverlayCancel = qs("modOverlayCancel");
const modOverlayClose = qs("modOverlayClose");

const retryLevelBtn = qs("retryLevelBtn");
const factoryResetBtn = qs("factoryResetBtn");

/* ---------------- SFX ---------------- */
const SFX = {
  bottleOpened: new Audio("assets/sfx/bottle_opened.wav"),
  bottlePour: new Audio("assets/sfx/bottle_pour.wav"),
  invalidClink: new Audio("assets/sfx/invalid_clink.wav"),
  bankChange: new Audio("assets/sfx/bank_change.wav"),
};

// prevent overlap stacking
Object.values(SFX).forEach((a) => {
  a.preload = "auto";
  a.volume = 0.8;
});

function playSFX(a) {
  if (!a) return;
  try {
    a.currentTime = 0;
    a.play();
  } catch {}
}

/* ---------------- Speech theme ---------------- */
function getSpeechTheme() {
  const v = (localStorage.getItem(SPEECH_THEME_KEY) || "").toLowerCase();
  return v === "light" || v === "dark" ? v : "dark";
}
function setSpeechTheme(theme) {
  const t = String(theme || "").toLowerCase() === "light" ? "light" : "dark";
  speech.dataset.theme = t;
  localStorage.setItem(SPEECH_THEME_KEY, t);
}
function toggleSpeechTheme() {
  setSpeechTheme(getSpeechTheme() === "dark" ? "light" : "dark");
}

/* ---------------- API base ---------------- */
apiBaseEl.value =
  localStorage.getItem(API_BASE_KEY) || (isLocal ? DEFAULT_LOCAL : DEFAULT_PROD);
apiBaseEl.addEventListener("change", () => {
  localStorage.setItem(API_BASE_KEY, (apiBaseEl.value || "").trim());
});

/* ---------------- Run state ---------------- */
const DM_GAP_MIN = 3;
const DM_GAP_MAX = 6;
const DM_MAJOR_EVERY = 5;

function loadOrInitRunState() {
  let runSeed = Number(localStorage.getItem(RUN_SEED_KEY) || "0");
  if (!runSeed) {
    runSeed = Math.floor(Math.random() * 1e9);
    setNum(RUN_SEED_KEY, runSeed);
  }
  const dmAppearCount = Number(localStorage.getItem(DM_COUNT_KEY) || "0");
  let nextDMAtLevel = Number(localStorage.getItem(NEXT_DM_KEY) || "0");
  if (!nextDMAtLevel) {
    nextDMAtLevel =
      1 + randInt(DM_GAP_MIN, DM_GAP_MAX, hashSeed(runSeed, 111, 222));
    setNum(NEXT_DM_KEY, nextDMAtLevel);
  }
  return { runSeed, dmAppearCount, nextDMAtLevel };
}

let { runSeed, dmAppearCount, nextDMAtLevel } = loadOrInitRunState();
function isDMLevel(lvl) {
  return lvl === nextDMAtLevel;
}
function isMajorDM(upcomingCount) {
  return upcomingCount % DM_MAJOR_EVERY === 0;
}
function scheduleNextDM(currentLevel) {
  const gap = randInt(
    DM_GAP_MIN,
    DM_GAP_MAX,
    hashSeed(runSeed, dmAppearCount * 97, currentLevel * 131)
  );
  nextDMAtLevel = currentLevel + gap;
  setNum(NEXT_DM_KEY, nextDMAtLevel);
}

/* ---------------- DM sprite ---------------- */
const DM_MOODS = [
  "amused",
  "annoyed",
  "disappointed",
  "encouraging",
  "frustrated",
  "furious",
  "impressed",
  "proud",
  "satisfied",
];
function normMood(m) {
  const s = String(m || "").trim().toLowerCase();
  return DM_MOODS.includes(s) ? s : "encouraging";
}
function pad3(n) {
  return String(Math.max(0, Math.min(999, Number(n) || 0))).padStart(3, "0");
}

function ensureDMImg() {
  const host = dmAvatar || dmCharacter;

  let img = host.querySelector("img");
  if (!img) {
    img = document.createElement("img");
    img.alt = "Marketing Alchemist";
    img.decoding = "async";
    img.loading = "eager";
    img.draggable = false;

    // Fill the stage and CONTAIN the whole square portrait so the head is never
    // clipped, grounded to the bottom so the character "stands" in the card.
    // (Was width:120% bottom-aligned, which showed only the lower torso.)
    img.style.position = "absolute";
    img.style.inset = "0";
    img.style.width = "100%";
    img.style.height = "100%";
    img.style.objectFit = "contain";
    img.style.objectPosition = "center bottom";
    img.style.pointerEvents = "none";

    host.appendChild(img);
  }
  return img;
}

let level = 1;
let questId = 1;
let levelPours = {};      // sym -> segments poured this level (for Codex mastery)
let levelCollapsed = false; // did an instability collapse happen this level (for Chronicle)

function actForLevel(lvl) {
  return Math.max(1, Math.floor((lvl - 1) / 5) + 1);
}

// Hydrate persistent quest progress so the journey survives reloads
// (previously `level` was in-memory only → every reload restarted the quest).
{
  const save = loadSave({ playerName: getPlayerName(), runSeed });
  const p = save?.progress;
  if (p) {
    if (Number.isFinite(p.level) && p.level > 0) level = p.level;
    if (Number.isFinite(p.questId) && p.questId > 0) questId = p.questId;
  }
}

function persistProgress() {
  patchSave((s) => {
    s.progress.level = level;
    s.progress.questId = questId;
    s.progress.act = actForLevel(level);
    s.progress.highestLevel = Math.max(s.progress.highestLevel || 1, level);
    s.progress.runSeed = runSeed;
    s.playerName = getPlayerName();
  });
}

function setDMAvatar({ mood, frame, seedKey }) {
  const img = ensureDMImg();
  const m = normMood(mood);

  let f = Number.isInteger(frame) ? frame : null;
  if (f === null) {
    const r = makeRng(hashSeed(runSeed, level, questId, seedKey || 777));
    f = r.int(0, 5);
  } else {
    f = Math.max(0, Math.min(5, f));
  }
  img.src = `assets/dm/${m}/MA_${pad3(f)}.png`;
}

/* ---------------- Earned mood (background reaction to results) ----------------
   MA reacts to HOW you played, not just that you failed. After each level we
   compute the mood he's "wearing" and preload that exact portrait, so his next
   appearance is instant instead of fetching ~1.9MB at slide-in time.
   NOTE: preloading hides the latency; it doesn't shrink it. The asset pass
   (resize/WebP) is what actually reduces the bytes.                          */

// Decide the mood a level result earns. Positive range (proud/impressed/
// satisfied) was previously unreachable offline — proud was never selected at all.
function moodForResult(ctx) {
  const { result } = ctx;
  const moves = ctx.sig?.moves || 0;
  const invalid = ctx.sig?.invalid || 0;
  const undos = ctx.sig?.undos || 0;
  const resets = ctx.sig?.resets || 0;
  const invalidRate = moves ? invalid / moves : 0;

  if (result !== "win") {
    // Losses stay in the existing punishing range.
    if (result === "collapse") return "furious";
    if (resets >= 2 || invalidRate > 0.25) return "disappointed";
    return "annoyed";
  }

  // Wins: quality of the solve picks the reward face.
  const flawless = invalid === 0 && undos === 0 && resets === 0;
  if (flawless) return "proud";
  if (invalidRate <= 0.08 && undos <= 2 && resets === 0) return "impressed";
  if (invalidRate <= 0.2) return "satisfied";
  return "amused"; // scraped through — he's entertained, not impressed
}

// Update the persisted mood + frame and warm that one portrait.
function updateEarnedMood(ctx) {
  const mood = normMood(moodForResult(ctx));
  const r = makeRng(hashSeed(runSeed, level, questId, 4242));
  const frame = r.int(0, DM_FRAME_COUNT - 1);

  const save = getSave();
  const changed = save.dm?.mood !== mood || save.dm?.frame !== frame;
  patchSave((s) => { s.dm.mood = mood; s.dm.frame = frame; });

  // Warm the exact file setDMAvatar will request next time he appears.
  if (changed) preloadMood(mood, frame);
  return { mood, frame };
}

function getEarnedMood() {
  const dm = getSave().dm || {};
  return { mood: normMood(dm.mood), frame: Number.isInteger(dm.frame) ? dm.frame : 0 };
}

// Rail glow colour per mood (applied inline by setBankRail).
const DM_MOOD_TINT = {
  proud:        "rgba(255,210,74,.60)",
  impressed:    "rgba(255,210,74,.50)",
  satisfied:    "rgba(63,226,122,.50)",
  encouraging:  "rgba(63,226,122,.42)",
  amused:       "rgba(130,200,255,.50)",
  annoyed:      "rgba(255,150,90,.50)",
  disappointed: "rgba(255,150,90,.55)",
  frustrated:   "rgba(255,77,77,.55)",
  furious:      "rgba(255,77,77,.65)",
};

/* ---------------- BANK inference ---------------- */
const sig = { moves: 0, invalid: 0, undos: 0, resets: 0, moveTimes: [], lastMoveAt: 0 };
const avg = (arr) =>
  arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;

function inferBANK() {
  const pace = avg(sig.moveTimes.slice(-12));
  const invalidRate = sig.moves ? sig.invalid / sig.moves : 0;
  const resetRate = sig.resets ? sig.resets / Math.max(1, level) : 0;

  const score = { B: 0, A: 0, N: 0, K: 0 };
  score.B += pace > 1400 ? 1.2 : 0;
  score.B += invalidRate < 0.1 ? 1.0 : 0;

  score.A += pace && pace < 900 ? 1.2 : 0;
  score.A += invalidRate < 0.22 ? 0.5 : 0;

  score.N += resetRate > 0.3 ? 1.0 : 0;
  score.N += invalidRate > 0.18 ? 0.6 : 0;

  score.K += invalidRate > 0.12 ? 0.7 : 0;
  score.K += resetRate < 0.25 ? 0.7 : 0;

  const usedEqui =
    MODIFIERS.EQUILIBRIUM_VESSEL.perLevelUses -
    modState.usesLeft.EQUILIBRIUM_VESSEL;
  const usedDeco =
    MODIFIERS.DECOHERENCE_KEY.perLevelUses - modState.usesLeft.DECOHERENCE_KEY;
  const usedTemp =
    MODIFIERS.TEMPORAL_RETRACTION.perLevelUses -
    modState.usesLeft.TEMPORAL_RETRACTION;

  score.N += usedEqui ? 0.6 : 0;
  score.K += usedDeco ? 0.6 : 0;
  score.A += usedTemp ? 0.35 : 0;
  score.B += usedTemp >= 2 ? 0.2 : 0;

  const entries = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const [bankPrimary, top] = entries[0];
  const second = entries[1][1];
  const conf = Math.max(0.25, Math.min(0.92, 0.35 + (top - second) * 0.55));
  return { bankPrimary, bankConfidence: Number(conf.toFixed(2)) };
}

function inferSinTags() {
  const tags = [];
  const carry = consumeSinTag();
  if (carry) tags.push(carry);

  if (sig.resets >= 2 && sig.resets > level / 2) tags.push("over_reset");
  const pace = avg(sig.moveTimes.slice(-12));
  if (pace > 1500) tags.push("hesitation");
  if (sig.moves && sig.invalid / sig.moves > 0.18) tags.push("indecision");

  if (!tags.length) tags.push("steady_hand");
  return [...new Set(tags)].slice(0, 3);
}

let lastBankPrimary = null;

function setBankRail(bankPrimary) {
  if (bankPrimary !== lastBankPrimary) {
    playSFX(SFX.bankChange);
    lastBankPrimary = bankPrimary;
  }

  // Lightweight mood cue between appearances: the rail glows in MA's current
  // temper so he's "reacting" continuously without an overlay. Set inline rather
  // than via a stylesheet rule — the base .bankRail `border`/`box-shadow`
  // shorthands otherwise win the cascade and flatten the tint.
  try {
    const tint = DM_MOOD_TINT[getEarnedMood().mood] || DM_MOOD_TINT.encouraging;
    bankRail.dataset.dmMood = getEarnedMood().mood;
    bankRail.style.borderColor = tint;
    bankRail.style.boxShadow =
      `inset 0 0 0 1px rgba(255,255,255,.03), 0 10px 24px rgba(0,0,0,.18), 0 0 16px ${tint}`;
  } catch {}

  const spans = bankRail.querySelectorAll(".bankLetters span");
  spans.forEach((s) => s.classList.remove("on"));

  const on = bankRail.querySelector(
    `.bankLetters span[data-bank="${bankPrimary}"]`
  );
  if (on) on.classList.add("on");
}

/* ---------------- Thesis + palette ---------------- */
let currentElements = [];
let currentPalette = [];
let currentThesisKey = null;

function pickThesisKey(rng, sinTags = [], bankPrimary = "K") {
  const tags = new Set(sinTags || []);
  if (tags.has("hesitation")) return "UR_without_CL";
  if (tags.has("indecision")) return "Traffic_without_ME";
  if (tags.has("over_reset")) return "PA_without_PR";

  if (bankPrimary === "A") return "UR_without_CL";
  if (bankPrimary === "K") return "Traffic_without_ME";
  if (bankPrimary === "N") return "PA_without_PR";
  if (bankPrimary === "B") return "VI_without_ST";

  const keys = Object.keys(THESES);
  return rng.pick(keys);
}

function chooseElementsForThesis(thesisKey, colorsWanted, rng) {
  const thesis = THESES[thesisKey] || null;
  const all = Object.keys(ELEMENTS);

  const mustInclude = thesis?.must_include || [];
  const mustExclude = new Set(thesis?.must_exclude || []);
  const chosen = [];

  for (const sym of mustInclude) {
    if (ELEMENTS[sym] && !chosen.includes(sym)) chosen.push(sym);
  }

  const pool = all.filter(
    (sym) => ELEMENTS[sym] && !mustExclude.has(sym) && !chosen.includes(sym)
  );

  while (chosen.length < colorsWanted && pool.length) {
    const idx = Math.floor(rng.f() * pool.length);
    chosen.push(pool.splice(idx, 1)[0]);
  }
  while (chosen.length < colorsWanted) {
    chosen.push(all[chosen.length % all.length]);
  }
  return chosen.slice(0, colorsWanted);
}

function applyElementPalette(recipe) {
  const elems = (recipe.elements || []).slice(0, recipe.colors);
  currentElements = elems;
  currentPalette = elems.map((sym) => ELEMENTS[sym]?.color || "#ffffff");
}

/* ---------------- State ---------------- */
const state = {
  bottles: [],
  capacity: 4,
  selected: -1,
  locked: [],
  hiddenSegs: [],
  // Rule #3: Sealed Unknown bottles (partially revealed from the top only)
  sealedUnknown: [],
  // 0..1 percent of capacity revealed from the top (future-proof)
  revealDepthPct: [],
  stabilizer: null,
  // Rule #2: Keystone gate (solve a specified element bottle to uncork all corked bottles)
  keystone: null,
};

const topColor = (b) => (b.length ? b[b.length - 1] : null);
function topRunCount(b) {
  if (!b.length) return 0;
  const c = topColor(b);
  let n = 0;
  for (let i = b.length - 1; i >= 0; i--) {
    if (b[i] === c) n++;
    else break;
  }
  return n;
}

function isSolved() {
  return state.bottles.every((b) => {
    if (b.length === 0) return true;
    if (b.length !== state.capacity) return false;
    return b.every((x) => x === b[0]);
  });
}

function canPour(from, to) {
  if (from === to) return false;
  if (state.locked[from] || state.locked[to]) return false;
  const a = state.bottles[from],
    b = state.bottles[to];
  if (!a.length) return false;
  if (b.length >= state.capacity) return false;
  const color = topColor(a),
    target = topColor(b);
  return target === null || target === color;
}

function hasAnyPlayableMove() {
  for (let from = 0; from < state.bottles.length; from++) {
    if (state.locked[from]) continue;
    if (!state.bottles[from]?.length) continue;
    for (let to = 0; to < state.bottles.length; to++) {
      if (from === to) continue;
      if (canPour(from, to)) return true;
    }
  }
  return false;
}



/* ---------------- Soft-deadlock detection (progressless loops) ---------------- */
let softDeadlockStates = [];
let softDeadlockProgress = [];

function resetSoftDeadlock() {
  softDeadlockStates = [];
  softDeadlockProgress = [];
}

function stateHashForDeadlock() {
  // Hash bottles + corks + key gates. Deterministic string; fast enough for our window sizes.
  const bottlesSig = state.bottles
    .map((b) => (b && b.length ? b.join(',') : ''))
    .join('|');
  const lockedSig = (state.locked || []).map((x) => (x ? '1' : '0')).join('');
  const suSig = (state.sealedUnknown || []).map((x) => (x ? '1' : '0')).join('');
  const rdSig = (state.revealDepthPct || []).map((v) => {
    const n = Number.isFinite(v) ? v : 1;
    return String(Math.round(Math.max(0, Math.min(1, n)) * 100));
  }).join(',');
  const ks = state.keystone;
  const ksSig = ks ? `${ks.idx ?? 'n'}:${ks.bottleIndex ?? 'n'}:${ks.unlocked ? 1 : 0}` : 'none';
  const st = state.stabilizer;
  const stSig = st ? `${st.idx ?? 'n'}:${st.unlocked ? 1 : 0}` : 'none';
  return `${bottlesSig}#L${lockedSig}#SU${suSig}#RD${rdSig}#K${ksSig}#S${stSig}`;
}

function progressSignature() {
  // A tiny summary that should move when the player makes real progress.
  // If this signature doesn't change for long enough AND we see repeated states, we declare deadlock.
  const cap = state.capacity || 0;
  let solved = 0;
  let empty = 0;
  for (let i = 0; i < state.bottles.length; i++) {
    const b = state.bottles[i] || [];
    if (!b.length) {
      empty++;
      continue;
    }
    if (b.length === cap && b.every((x) => x === b[0])) solved++;
  }
  const corked = (state.locked || []).filter(Boolean).length;
  const ksUnlocked = state.keystone?.unlocked ? 1 : 0;
  return `${solved}/${state.bottles.length}|E${empty}|C${corked}|K${ksUnlocked}`;
}

function recordSoftDeadlockStep() {
  const h = stateHashForDeadlock();
  const p = progressSignature();

  softDeadlockStates.push(h);
  softDeadlockProgress.push(p);

  if (softDeadlockStates.length > SOFT_DEADLOCK_WINDOW) softDeadlockStates.shift();
  if (softDeadlockProgress.length > SOFT_DEADLOCK_WINDOW) softDeadlockProgress.shift();
}

function isSoftDeadlocked() {
  // Not enough history to be confident.
  if (softDeadlockStates.length < Math.min(8, SOFT_DEADLOCK_WINDOW)) return false;

  // If we are already solved or have no moves, let the standard logic handle it.
  try {
    if (isSolved()) return false;
    if (!hasAnyPlayableMove()) return false;
  } catch {}

  const windowStates = softDeadlockStates.slice(-SOFT_DEADLOCK_WINDOW);
  const windowProgress = softDeadlockProgress.slice(-SOFT_DEADLOCK_WINDOW);

  // (A) Exact state repetition: same state appears multiple times in the recent window.
  const freq = new Map();
  for (const s of windowStates) freq.set(s, (freq.get(s) || 0) + 1);
  const maxRepeat = Math.max(...freq.values());

  // (B) Stalled progress: progress signature unchanged for too many valid pours.
  const lastP = windowProgress[windowProgress.length - 1];
  let stall = 0;
  for (let i = windowProgress.length - 1; i >= 0; i--) {
    if (windowProgress[i] === lastP) stall++;
    else break;
  }

  return maxRepeat >= SOFT_DEADLOCK_REPEAT_MIN && stall >= SOFT_DEADLOCK_STALL_MOVES;
}

/* ---------------- Instability helpers ---------------- */
function countDistinctColors(b) {
  return new Set(b).size;
}
function isBottleSolvedOrEmpty(i) {
  const b = state.bottles[i] || [];
  if (!b.length) return true;
  if (b.length !== state.capacity) return false;
  return b.every((x) => x === b[0]);
}
function isBottleFullAndMixed(i) {
  if (state.locked[i]) return false; // immune
  const b = state.bottles[i] || [];
  if (b.length !== state.capacity) return false;
  return countDistinctColors(b) >= 2;
}
function isBottleMostlySolved(i) {
  const b = state.bottles[i] || [];
  if (b.length !== state.capacity) return false;
  const counts = new Map();
  for (const c of b) counts.set(c, (counts.get(c) || 0) + 1);
  let max = 0;
  for (const v of counts.values()) max = Math.max(max, v);
  return max >= state.capacity - 1;
}

let pendingModifier = null;

function computeLevelConfig(levelArg = level, rng = null) {
  // deterministic RNG for config decisions (corked/unknown ramps)
  if (!rng) rng = makeRng(hashSeed(runSeed, 4242, levelArg, 99001));
  const base = {
    colors: Math.min(6, 3 + Math.floor((levelArg - 1) / 6)),
    capacity: 4,
    bottleCount: null,
    emptyBottles: 2,
    lockedBottles: 0,
    sealedUnknownBottles: 0,
    wildcardSlots: 0,
  };
  const m = pendingModifier || null;
  if (m) {
    base.colors = Math.max(3, Math.min(8, base.colors + (m.colorsDelta || 0)));
    base.capacity = Math.max(
      3,
      Math.min(6, base.capacity + (m.capacityDelta || 0))
    );
    base.emptyBottles = Math.max(
      1,
      Math.min(4, base.emptyBottles + (m.emptyBottlesDelta || 0))
    );
    base.corkedBottles = Math.max(
      0,
      Math.min(2, (base.corkedBottles ?? base.lockedBottles ?? 0) + (m.corkedBottlesDelta ?? m.lockedBottlesDelta ?? 0))
    );
    base.lockedBottles = base.corkedBottles; // backward compat
    base.sealedUnknownBottles = Math.max(
      0,
      Math.min(3, (base.sealedUnknownBottles ?? 0) + (m.sealedUnknownBottlesDelta || 0))
    );
    base.wildcardSlots = Math.max(
      0,
      Math.min(2, base.wildcardSlots + (m.wildcardSlotsDelta || 0))
    );
    base.bottleCount =
      base.colors + base.emptyBottles + (m.bottleCountDelta || 0);
  }



// Corked bottle introduction ramp (Rule #2)
// If modifiers already set corkedBottles > 0, we respect it.
if ((base.corkedBottles ?? 0) <= 0) {
  if (levelArg >= 18 && levelArg < 28) {
    if (rng.f() < 0.25) base.corkedBottles = 1;
  } else if (levelArg >= 28 && levelArg < 45) {
    if (rng.f() < 0.40) base.corkedBottles = 1;
  } else if (levelArg >= 45) {
    if (rng.f() < 0.55) base.corkedBottles = 1;
    if (rng.f() < 0.15) base.corkedBottles = 2;
  }
}
// Always mirror for backward compat
base.lockedBottles = base.corkedBottles;
  // Sealed Unknown introduction ramp (Rule #3)
  // If modifiers already set sealedUnknownBottles > 0, we respect it.
  if ((base.sealedUnknownBottles ?? 0) <= 0) {
    if (levelArg >= 12 && levelArg < 20) {
      if (rng.f() < 0.25) base.sealedUnknownBottles = 1;
    } else if (levelArg >= 20 && levelArg < 35) {
      if (rng.f() < 0.40) base.sealedUnknownBottles = 1;
    } else if (levelArg >= 35) {
      if (rng.f() < 0.55) base.sealedUnknownBottles = 1;
      if (rng.f() < 0.15) base.sealedUnknownBottles = 2;
    }
  }
  if (!base.bottleCount) base.bottleCount = base.colors + base.emptyBottles;
  return base;
}

function thesisAdjust() {
  const cfg = computeLevelConfig(level, makeRng(hashSeed(runSeed, 4242, level, 99001)));
  const base = 10;
  let threshold = base + Math.floor(level / 2) + (cfg.bottleCount - cfg.colors);

  const hasHO = currentElements.includes("HO");
  const hasVI = currentElements.includes("VI");
  const hasCO = currentElements.includes("CO") || currentElements.includes("CN");
  const hasUR = currentElements.includes("UR") || currentElements.includes("CL");

  if (hasHO || hasVI || hasCO) threshold -= 2;
  if (hasUR) threshold += 1;

  // Archetype trait — The Architect's Builder's Patience buys unstable vessels more grace.
  if (getActiveTraits().has("builders_patience")) threshold += 3;

  threshold = Math.max(6, Math.min(28, threshold));

  const { bankPrimary } = inferBANK();
  const allowMercy = hasUR || bankPrimary === "B";
  return { threshold, allowMercy };
}

function computeStageForUntouched(movesUntouched, threshold) {
  if (movesUntouched < threshold + STAGE_OFFSETS[1]) return 0;
  if (movesUntouched < threshold + STAGE_OFFSETS[2]) return 1;
  if (movesUntouched < threshold + STAGE_OFFSETS[3]) return 2;
  if (movesUntouched < threshold + STAGE_OFFSETS[4]) return 3;
  return 4;
}

function initInstabilityForLevel() {
  levelMoveIndex = 0;
  instabilityLineSalt = 0;

  const n = state.bottles.length;
  lastTouchedMove = new Array(n).fill(0);
  untouchedMoves = new Array(n).fill(0);
  instabilityStage = new Array(n).fill(0);
  warnedStage2 = new Array(n).fill(false);
  warnedStage3 = new Array(n).fill(false);

  instabilityEnabledThisLevel = level >= INSTABILITY_ENABLE_LEVEL;
  collapseEnabledThisLevel = level >= INSTABILITY_COLLAPSE_LEVEL;

  const adj = thesisAdjust();
  mostlySolvedEnabledThisLevel = adj.allowMercy;
}

function markTouched(i) {
  if (i < 0) return;
  lastTouchedMove[i] = levelMoveIndex;
  untouchedMoves[i] = 0;
}

function pickLine(arr) {
  const r = makeRng(hashSeed(runSeed, level, 77771, instabilityLineSalt++));
  return arr[r.int(0, arr.length - 1)];
}

const MA_UNSTABLE_WARN_2 = {
  A: [
    "You ignore a full mixed bottle for ten moves and call it ‘momentum’? Adorable.",
    "Speed without attention breeds instability. Touch it—now.",
    "Your pace is impressive. Your discipline is not.",
  ],
  B: [
    "Structure decays when you abandon it. Stabilize the unattended bottle.",
    "Order is maintained—never assumed. Return to the neglected vial.",
    "You left a mixed system unattended. Blueprint failure.",
  ],
  N: [
    "That bottle is shaking because it’s been neglected. Calm it down.",
    "Stability requires care. Don’t abandon a mixed vial.",
    "You’re close. But you’re leaving chaos unattended.",
  ],
  K: [
    "A mixed full bottle left untouched becomes unstable. Yes, it’s your fault.",
    "Predictable. Neglected systems degrade. Intervene.",
    "You can compute anything except consequences.",
  ],
};

const MA_UNSTABLE_WARN_3 = {
  A: [
    "Final warning. That vial is about to blow your ‘strategy’ apart.",
    "You’ve got one job: stabilize the mixed bottle before it collapses.",
    "This is not a race. It’s a ritual. Stabilize it.",
  ],
  B: [
    "Critical instability. A neglected mixed vial will collapse the level.",
    "Blueprints fail at the unattended step. Fix the unstable bottle.",
    "Your plan is leaking. Stabilize the vial—now.",
  ],
  N: [
    "It’s critical. Please—stabilize the unstable bottle before it breaks the run.",
    "One vial is screaming for attention. Calm it down.",
    "Care first. Then elegance. Stabilize it.",
  ],
  K: [
    "Critical. The unattended mixture is about to collapse the level.",
    "You created a failure condition and then watched it shake. Genius.",
    "Stabilize it. Or enjoy the collapse.",
  ],
};

let dmToken = 0;

function showMAWarning(stage) {
  if (introIsActive() || deadlockActive) return;

  const { bankPrimary } = inferBANK();
  setBankRail(bankPrimary);

  const line =
    stage === 2
      ? pickLine(MA_UNSTABLE_WARN_2[bankPrimary] || MA_UNSTABLE_WARN_2.K)
      : pickLine(MA_UNSTABLE_WARN_3[bankPrimary] || MA_UNSTABLE_WARN_3.K);

  showToast(line);

  try {
    dmToken++;
    showDMOverlay();
    setSpeechTheme("dark");
    setDMAvatar({
      mood: stage === 2 ? "annoyed" : "furious",
      seedKey: 8800 + stage,
    });
    setDMSpeech({
      title: stage === 2 ? "Instability rising." : "Critical instability.",
      body: line,
      small: "Stabilize the untouched mixed vial: make it SOLID or EMPTY.",
    });

    const my = dmToken;
    setTimeout(() => {
      if (dmToken !== my) return;
      if (!introIsActive() && !deadlockActive) hideDMOverlay();
    }, stage === 2 ? 1600 : 2200);
  } catch {}
}

function makePrimaryBtn(label) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = label;
  btn.style.flex = "1";
  btn.style.borderRadius = "14px";
  btn.style.padding = "12px 14px";
  btn.style.border = "1px solid rgba(220,232,255,.18)";
  btn.style.background = "rgba(17,26,39,.80)";
  btn.style.color = "#e6edf3";
  btn.style.fontWeight = "1000";
  btn.style.cursor = "pointer";
  return btn;
}

/* ---------------- Speech paging (retro blocks) ---------------- */
let dmPages = [];
let dmPageIndex = 0;
let dmBodyCopyEl = null;

function splitIntoPagesPreserveNewlines(text, maxChars = 260) {
  const raw = String(text || "").trim();
  if (!raw) return [""];

  // Preserve newlines as tokens so pre-wrap keeps rhythm
  const tokens = raw.replace(/\n/g, " \n ").split(/\s+/).filter(Boolean);

  const pages = [];
  let buf = "";

  for (const t of tokens) {
    const next = buf
      ? t === "\n"
        ? `${buf}\n`
        : `${buf} ${t}`
      : t === "\n"
      ? "\n"
      : t;

    if (next.length > maxChars && buf) {
      pages.push(buf.trim());
      buf = t === "\n" ? "\n" : t;
    } else {
      buf = next;
    }
  }

  if (buf.trim()) pages.push(buf.trim());
  return pages.length ? pages : [""];
}

function renderDMPage() {
  if (!dmBodyCopyEl) return;

  dmBodyCopyEl.textContent = dmPages[dmPageIndex] ?? "";
  const hasMore = dmPageIndex < dmPages.length - 1;

  if (speechNext) speechNext.classList.toggle("show", hasMore);

  requestAnimationFrame(() => shrinkTextToFitBubble());
}

speechNext?.addEventListener("click", () => {
  if (dmPageIndex < dmPages.length - 1) {
    dmPageIndex++;
    renderDMPage();
  }
});

/* ---------------- Speech auto-fit (shrink to fit bubble) ---------------- */
function shrinkTextToFitBubble() {
  const bubble = speech;
  if (!bubble) return;
  if (!questTitle || !speechText || !speechSmall) return;

  const rect = bubble.getBoundingClientRect();
  if (rect.width > 0) {
    const targetH = Math.round(rect.width * 0.564);
    const currentH = parseFloat(getComputedStyle(bubble).height || "0");
    if (!currentH || Math.abs(currentH - targetH) > 2) {
      bubble.style.height = `${targetH}px`;
    }
  }

  questTitle.style.fontSize = "26px";
  speechText.style.fontSize = "16px";
  speechSmall.style.fontSize = "13px";

  const fits = () => bubble.scrollHeight <= bubble.clientHeight;
  if (fits()) return;

  let title = 26,
    body = 16,
    small = 13;

  const minTitle = 16,
    minBody = 12,
    minSmall = 10;

  for (let k = 0; k < 40; k++) {
    if (fits()) break;

    if (body > minBody) body -= 0.5;
    else if (title > minTitle) title -= 0.5;
    else if (small > minSmall) small -= 0.5;
    else break;

    questTitle.style.fontSize = `${title}px`;
    speechText.style.fontSize = `${body}px`;
    speechSmall.style.fontSize = `${small}px`;
  }
}

function formatDMForPlayer(raw) {
  if (!raw) return "";

  // strip server validation signature(s)
  let txt = String(raw).replace(/\[SIG:MA_V1\]/g, "").trim();

  // optional: normalize whitespace after stripping
  txt = txt.replace(/\n{3,}/g, "\n\n").trim();

  // add a player-facing signoff if not present
  if (!/(-\s*MA)\s*$/i.test(txt)) txt += "\n\n-MA";

  return txt;
}

function setDMSpeech({ title, body, small, paginate = true, maxChars = 260 }) {
  questTitle.textContent = title || "—";
  speechSmall.textContent = small || "";

  // Clear existing content; callers may append controls after
  speechText.innerHTML = "";

  // Copy element (paging updates this only)
  const copy = document.createElement("div");
  copy.style.whiteSpace = "pre-wrap";
  speechText.appendChild(copy);

  dmBodyCopyEl = copy;

  const full = formatDMForPlayer(body || "");
  if (paginate) {
    dmPages = splitIntoPagesPreserveNewlines(full, maxChars);
    dmPageIndex = 0;
  } else {
    dmPages = [full];
    dmPageIndex = 0;
  }

  renderDMPage();
  return { copy };
}

/* ---------------- DM overlay helpers (accessibility-safe) ---------------- */
function showDMOverlay() {
  // IMPORTANT: only lock body AFTER we successfully open the dialog
  try {
    if (!dmWrap.open) dmWrap.showModal();
  } catch {
    dmWrap.setAttribute("open", "open");
  }

  document.body.classList.add("dmOpen");

  speech.classList.add("show");

  dmWrap.removeAttribute("aria-hidden");
  speech.removeAttribute("aria-hidden");

  dmWrap.inert = false;
  speech.inert = false;

  try {
    dmClose?.focus?.();
  } catch {}
}

function hideDMOverlay() {
  const ae = document.activeElement;
  if (ae && dmWrap.contains(ae)) {
    try {
      ae.blur();
    } catch {}
  }

  speech.classList.remove("show");

  dmWrap.setAttribute("aria-hidden", "true");
  speech.setAttribute("aria-hidden", "true");

  dmWrap.inert = true;
  speech.inert = true;

  try {
    dmWrap.close();
  } catch {
    dmWrap.removeAttribute("open");
  }

  document.body.classList.remove("dmOpen");

  try {
    grid?.focus?.();
  } catch {}
}

/* ---------------- iOS dialog drag prevention + safe cancel ---------------- */
dmWrap.addEventListener(
  "touchmove",
  (e) => {
    if (dmWrap.open) e.preventDefault();
  },
  { passive: false }
);

dmWrap.addEventListener("cancel", (e) => {
  e.preventDefault();
  hideDMOverlay();
});

/* ---------------- Safety reset on refresh / bfcache ---------------- */
function resetDMFreeze() {
  // DO NOT nuke DM if intro or DM logic is about to run
  if (introIsActive()) return;

  try { dmWrap?.close?.(); } catch {}
  try { dmWrap?.removeAttribute?.("open"); } catch {}

  try { speech?.classList?.remove?.("show"); } catch {}

  try {
    dmWrap.inert = true;
    speech.inert = true;
  } catch {}

  document.body.classList.remove("dmOpen");
}

window.addEventListener("pageshow", resetDMFreeze);

/* ---------------- Intro/deadlock flags ---------------- */
let introStep = 0; // 0 none, 1 name entry, 2 ready start quest
let deadlockActive = false;
function introIsActive() {
  return introStep === 1 || introStep === 2;
}

/* ---------------- Fail-state modifier offering ---------------- */
function getFailModSuggestion() {
  if (
    (modState?.usesLeft?.TEMPORAL_RETRACTION ?? 0) > 0 &&
    (undoStack?.length ?? 0) > 0
  ) {
    return MODIFIERS.TEMPORAL_RETRACTION;
  }

  if ((modState?.usesLeft?.EQUILIBRIUM_VESSEL ?? 0) > 0) {
    return MODIFIERS.EQUILIBRIUM_VESSEL;
  }

  if (
    (modState?.usesLeft?.DECOHERENCE_KEY ?? 0) > 0 &&
    (state?.locked?.some(Boolean) ?? false)
  ) {
    return MODIFIERS.DECOHERENCE_KEY;
  }

  return null;
}

function useFailMod(mod) {
  if (!mod) return false;

  if (mod.id === "TEMPORAL_RETRACTION") {
    const ok = restoreUndoSnapshot();
    if (!ok) {
      showToast("No safe state to retract to.");
      return false;
    }
    sig.undos++;
    spendUse("TEMPORAL_RETRACTION");
    maOneLiner(MODIFIERS.TEMPORAL_RETRACTION.maLine);
    deadlockActive = false;
    return true;
  }

  if (mod.id === "EQUILIBRIUM_VESSEL") {
    if (!spendUse("EQUILIBRIUM_VESSEL")) return false;

    state.bottles.push([]);
    state.locked.push(false);

    resetSoftDeadlock();

    resetSoftDeadlock();
    state.hiddenSegs.push(false);
    state.sealedUnknown.push(false);
    state.revealDepthPct.push(1);

    const to = state.bottles.length - 1;
    let best = null;

    for (let from = 0; from < state.bottles.length; from++) {
      if (from === to) continue;

  // telemetry: pour attempt
  const _pourInfo = canPourInfo(from, to);
  pushTelemetry({
    eventType: "pour_attempt",
    level: level,
    moveIndex: levelMoveIndex,
    from,
    to,
    legal: _pourInfo.legal,
    blockedBy: _pourInfo.blockedBy,
    fromType: bottleTypeForTelemetry(from),
    toType: bottleTypeForTelemetry(to),
    lockedFrom: !!state.locked?.[from],
    lockedTo: !!state.locked?.[to],
  });
      if (!canPour(from, to)) continue;

      const run = topRunCount(state.bottles[from]);
      if (!best || run > best.run) best = { from, to, run };
    }

    render();
    redrawAllBottles();

    if (!best) {
      showToast("Equilibrium found no legal siphon.");
    } else {
      animateTransferThenPour(best.from, best.to);
    }

    maOneLiner(MODIFIERS.EQUILIBRIUM_VESSEL.maLine);
    deadlockActive = false;
    return true;
  }

  if (mod.id === "DECOHERENCE_KEY") {
    modState.targeting = "DECOHERENCE_KEY";
    renderModifiers();
    showToast("Decoherence armed. Tap a LOCKED bottle.");
    deadlockActive = false;
    return true;
  }

  return false;
}

function showInstabilityFailDM() {
  if (deadlockActive) return;
  deadlockActive = true;

  const { bankPrimary } = inferBANK();
  setBankRail(bankPrimary);

  showDMOverlay();
  setSpeechTheme("dark");
  setDMAvatar({ mood: "furious", seedKey: 9901 });

  const suggested = getFailModSuggestion();
  const hint = suggested
    ? `BANK: ${bankPrimary} · Use a Modifier or Retry Level (✕ to auto-retry).`
    : `BANK: ${bankPrimary} · Press Retry Level (or ✕ to auto-retry).`;

  setDMSpeech({
    title: "Collapse.",
    body: `You left a full mixed vial unattended long enough to destabilize the entire protocol.

Retry the level.

And this time—touch the problem before it becomes the problem.`,
    small: hint,
  });

  const row = document.createElement("div");
  row.style.display = "flex";
  row.style.gap = "10px";
  row.style.alignItems = "center";
  row.style.marginTop = "10px";

  if (suggested) {
    const modBtn = makePrimaryBtn(`Use ${suggested.name}`);
    modBtn.addEventListener("click", () => {
      openModOverlay(suggested, "Use", () => {
        hideDMOverlay();
        deadlockActive = false;
        useFailMod(suggested);
      });
    });
    row.appendChild(modBtn);
  }

  const retryBtn = makePrimaryBtn("Retry Level");
  retryBtn.addEventListener("click", () => {
    deadlockActive = false;
    sig.resets++;
    hideDMOverlay();
    startLevel();
  });

  row.appendChild(retryBtn);
  speechText.appendChild(row);

  requestAnimationFrame(() => shrinkTextToFitBubble());
}

function tickInstabilityAfterValidMove() {
  if (!instabilityEnabledThisLevel) return;

  const { threshold } = thesisAdjust();
  let collapseNow = false;

  for (let i = 0; i < state.bottles.length; i++) {
    if (state.locked[i]) {
      instabilityStage[i] = 0;
      untouchedMoves[i] = 0;
      continue;
    }
    if (isBottleSolvedOrEmpty(i)) {
      instabilityStage[i] = 0;
      untouchedMoves[i] = 0;
      continue;
    }
    if (mostlySolvedEnabledThisLevel && isBottleMostlySolved(i)) {
      instabilityStage[i] = 0;
      untouchedMoves[i] = 0;
      continue;
    }
    if (!isBottleFullAndMixed(i)) {
      instabilityStage[i] = 0;
      untouchedMoves[i] = 0;
      continue;
    }

    const untouched = levelMoveIndex - (lastTouchedMove[i] || 0);
    untouchedMoves[i] = untouched;

    const stage = computeStageForUntouched(untouched, threshold);
    const prev = instabilityStage[i] || 0;
    instabilityStage[i] = stage;

    if (stage >= 2 && prev < 2 && !warnedStage2[i]) {
      warnedStage2[i] = true;
      showMAWarning(2);
    }
    if (stage >= 3 && prev < 3 && !warnedStage3[i]) {
      warnedStage3[i] = true;
      showMAWarning(3);
    }
    if (stage >= INSTABILITY_COLLAPSE_STAGE && collapseEnabledThisLevel) {
      collapseNow = true;
    }
  }

  render();
  redrawAllBottles();

  if (collapseNow) {
    levelCollapsed = true;
    logCollapse({ level, bankVote: inferBANK().bankPrimary });
    // A collapse is a result too — update MA's earned mood (→ furious) and warm
    // that portrait, so the rail cue and his next appearance reflect it.
    updateEarnedMood({ result: "collapse", sig });
    showInstabilityFailDM();
  }
}

/* ---------------- UI ---------------- */

function renderGenReport() {
  if (!genReportEl) return;
  const r = state.genReport;
  if (!r) {
    genReportEl.textContent = "—";
    return;
  }

  const lines = [];
  lines.push(`attempts: ${r.attempts_used}/${r.max_attempts}`);
  if (r.keystone_active) {
    lines.push(`keystone: ${r.keystone_element || "—"} @ bottle ${r.keystone_bottle_index ?? "—"}`);
    if (typeof r.accessible_keystone === "number" && typeof r.capacity === "number") {
      lines.push(`keystone accessible: ${r.accessible_keystone}/${r.capacity}`);
    }
  } else {
    lines.push("keystone: (inactive)");
  }
  lines.push(`corked: ${r.corked_count ?? 0}`);
  if (r.last_errors && r.last_errors.length) {
    lines.push(`last_errors: ${r.last_errors.join(", ")}`);
  } else {
    lines.push("last_errors: none");
  }
  genReportEl.textContent = lines.join("\n");
}

const ARCH_TIER_WORD = ["unseen", "sensed", "named", "ascended"];
const BANK_KEYS_UI = ["B", "A", "N", "K"];

function renderArchetypePanel() {
  const a = getArchetype();
  const id = a.identity;
  if (infoArchetype) {
    infoArchetype.textContent = a.named && id ? id.title : (a.tier >= 1 && id ? `${id.title}?` : "—");
  }
  if (archTitle) {
    if (a.named && id) archTitle.textContent = `${id.title} · ${ARCH_TIER_WORD[a.tier]}`;
    else if (a.tier >= 1 && id) archTitle.textContent = `The Guide senses ${id.title} in you…`;
    else archTitle.textContent = "Your nature is not yet known.";
  }
  if (archTrait) {
    archTrait.textContent = a.named && id ? `${id.trait.name} — ${id.trait.blurb}` : "";
  }
  if (archBar) {
    const total = BANK_KEYS_UI.reduce((s, k) => s + (a.counts[k] || 0), 0) || 1;
    archBar.innerHTML = BANK_KEYS_UI.map((k) => {
      const pct = Math.round(((a.counts[k] || 0) / total) * 100);
      const on = a.current === k ? " archSeg-on" : "";
      return `<span class="archSeg${on}" style="width:${pct}%" title="${k}: ${a.counts[k] || 0}"></span>`;
    }).join("");
  }
}

function syncInfoPanel() {
  infoLevel.textContent = String(level);
  infoMoves.textContent = String(sig.moves);
  infoInvalid.textContent = String(sig.invalid);
  infoPlayer.textContent = getPlayerName() || "—";
  infoThesis.textContent = thesisLabel.textContent.replace("Thesis: ", "") || "—";
  renderArchetypePanel();
  renderGenReport();
}


function renderThesisBar(thesisKey) {
  const thesis = thesisKey ? THESES[thesisKey] : null;
  if (!thesis) {
    thesisLabel.textContent = "Thesis: —";
    thesisSub.textContent = "—";
    infoThesis.textContent = "—";
    return;
  }
  thesisLabel.textContent = `Thesis: ${thesis.name}`;
  thesisSub.textContent = `Must include: ${
    (thesis.must_include || []).join(", ") || "—"
  } · Must exclude: ${(thesis.must_exclude || []).join(", ") || "—"}`;
  infoThesis.textContent = thesis.name;
}

function sectionTitle(text) {
  const h = document.createElement("div");
  h.className = "codexSectionTitle";
  h.textContent = text;
  return h;
}

const CHRONICLE_ICON = {
  collapse: "✷", trap_survived: "◆", clean_streak: "✧", rage: "✵",
  first_thesis: "⚗", archetype_named: "✦", archetype_shift: "↻",
};
// The Chronicle — the Guide's ledger of your deeds, newest first.
function renderChronicle() {
  if (!chronicleList) return;
  const deeds = getChronicle();
  chronicleList.innerHTML = "";
  if (!deeds.length) {
    const empty = document.createElement("div");
    empty.className = "chronicleEmpty";
    empty.textContent = "No deeds yet. The Guide is watching.";
    chronicleList.appendChild(empty);
    return;
  }
  for (const d of deeds) {
    const ch = chapterForLevel(d.level);
    const item = document.createElement("div");
    item.className = "chronicleItem";
    item.innerHTML = `
      <div class="chronIcon">${CHRONICLE_ICON[d.kind] || "•"}</div>
      <div class="chronBody">
        <div class="chronLabel">You ${d.label}.</div>
        <div class="chronMeta">Level ${d.level} · Chapter ${ch.id}${
          d.referenced ? ' · <span class="chronRecalled">recalled by the Guide</span>' : ""
        }</div>
      </div>`;
    chronicleList.appendChild(item);
  }
}

// The Codex — a living grimoire: elements you've discovered/mastered, the trials
// you've faced/survived, and the lessons the Guide has taught you.
function renderGlossary() {
  const view = getCodexView();
  glossaryList.innerHTML = "";
  if (glossaryNote) {
    glossaryNote.textContent = `Your grimoire — ${view.mastered}/${view.totalElements} elements mastered.`;
  }

  glossaryList.appendChild(sectionTitle("Elements"));
  for (const e of view.elements) {
    const locked = e.status === "locked";
    const item = document.createElement("div");
    item.className = `gItem codex-${e.status}`;
    item.innerHTML = `
      <div class="gSwatch" style="background:${locked ? "#232c3a" : (e.def.color || "#fff")}"></div>
      <div style="flex:1">
        <div class="gTitle">${locked ? "— undiscovered —" : `${e.def.symbol} · ${e.def.name}`}${
          e.status === "mastered" ? ' <span class="codexSeal">✦ mastered</span>' : ""
        }</div>
        <div class="gSub">${
          locked
            ? "Pour it to reveal its nature."
            : `${e.def.role ? `role: ${e.def.role}` : ""}${e.def.teaches ? ` · teaches: ${e.def.teaches}` : ""} · <span class="codexCount">poured ${e.poured}</span>`
        }</div>
      </div>`;
    glossaryList.appendChild(item);
  }

  glossaryList.appendChild(sectionTitle("Trials"));
  const stateLabel = { locked: "unmet", encountered: "faced", solved: "resolved", survived: "reaction survived" };
  for (const t of view.theses) {
    const locked = t.state === "locked";
    const item = document.createElement("div");
    item.className = `codexTrial trial-${t.state}`;
    const consequence = t.def.illegal_rule?.result || "—";
    item.innerHTML = `
      <div class="trialName">${locked ? "A trial yet unmet" : t.def.name}</div>
      <div class="trialMeta">${
        locked ? "" : `consequence: <b>${consequence}</b> · <span class="trialState">${stateLabel[t.state] || t.state}</span>`
      }</div>`;
    glossaryList.appendChild(item);
  }

  if (view.lessons.length) {
    glossaryList.appendChild(sectionTitle("Lessons learned"));
    const row = document.createElement("div");
    row.className = "codexLessons";
    row.innerHTML = view.lessons
      .map(([k, n]) => `<span class="lessonCrest">${String(k).replace(/_/g, " ")} ×${n}</span>`)
      .join("");
    glossaryList.appendChild(row);
  }
}

/* ---------------- Input lock during animations ---------------- */
let inputLocked = false;
function lockInput(ms) {
  inputLocked = true;
  setTimeout(() => {
    inputLocked = false;
  }, Math.max(0, ms | 0));
}

/* ---------------- Modifier UI ---------------- */
function setModSlotButton(btn, mod) {
  if (!btn) return;

  btn.innerHTML = "";

  const img = document.createElement("img");
  img.src = mod.icon;
  img.alt = mod.name;
  img.draggable = false;
  img.className = "modIcon";

  const uses = modState.usesLeft[mod.id] ?? 0;

  if (uses <= 0) btn.classList.add("depleted");
  else btn.classList.remove("depleted");

  btn.title = `${mod.name}\n${mod.tooltip}\nUses left: ${uses}\nBANK: ${mod.bankSignal}`;

  const badge = document.createElement("div");
  badge.className = "modBadge";
  badge.textContent = String(uses);

  btn.appendChild(img);
  btn.appendChild(badge);
}

function renderModifiers() {
  setModSlotButton(modSlot1, MOD_SLOTS[0]);
  setModSlotButton(modSlot2, MOD_SLOTS[1]);
  setModSlotButton(modSlot3, MOD_SLOTS[2]);

  [modSlot1, modSlot2, modSlot3].forEach((b) => b?.classList.remove("armed"));
  if (modState.targeting === "DECOHERENCE_KEY") modSlot1?.classList.add("armed");
}

/* ---------- Decoherence toggle helpers (FIX) ---------- */
function isDecoArmed() {
  return modState.targeting === "DECOHERENCE_KEY";
}
function toggleDecoherence() {
  modState.targeting = isDecoArmed() ? null : "DECOHERENCE_KEY";
  renderModifiers();
  showToast(
    isDecoArmed()
      ? "Decoherence disarmed."
      : "Decoherence armed. Tap a locked bottle."
  );
}

function resetModifiersForLevel() {
  modState.usesLeft.DECOHERENCE_KEY = MODIFIERS.DECOHERENCE_KEY.perLevelUses;
  modState.usesLeft.TEMPORAL_RETRACTION =
    MODIFIERS.TEMPORAL_RETRACTION.perLevelUses;
  modState.usesLeft.EQUILIBRIUM_VESSEL =
    MODIFIERS.EQUILIBRIUM_VESSEL.perLevelUses;

  // Archetype signature traits — a persistent per-trial bonus that follows your class.
  const traits = getActiveTraits();
  if (traits.has("momentum")) modState.usesLeft.TEMPORAL_RETRACTION += 1;   // The Vanguard
  if (traits.has("steady_hand")) modState.usesLeft.EQUILIBRIUM_VESSEL += 1; // The Warden
  if (traits.has("insight")) modState.usesLeft.DECOHERENCE_KEY += 1;        // The Seer

  modState.targeting = null;
  undoStack = [];
  renderModifiers();
}

function spendUse(modId) {
  const left = modState.usesLeft[modId] ?? 0;
  if (left <= 0) return false;
  modState.usesLeft[modId] = left - 1;
  renderModifiers();
  return true;
}

function maOneLiner(text) {
  showToast(text);
}

/* ---------------- MOD OVERLAY (pause + use/cancel) ---------------- */
function closeModOverlay() {
  if (!modOverlay) return;
  try {
    modOverlay.close();
  } catch {
    modOverlay.removeAttribute("open");
  }
  setGamePaused(false);
}

function openModOverlay(mod, useLabel, onUse) {
  if (!modOverlay) return;

  setGamePaused(true);

  modOverlayImg.src = mod.icon;
  modOverlayImg.alt = mod.name;
  modOverlayName.textContent = mod.name;
  modOverlayDesc.textContent = mod.tooltip;

  modOverlayUse.textContent = useLabel || "Use";
  if (mod?.id === "DECOHERENCE_KEY") {
    modOverlayUse.textContent = isDecoArmed() ? "Disarm" : "Arm";
  }

  const cancel = () => closeModOverlay();

  modOverlayCancel.onclick = cancel;
  modOverlayClose.onclick = cancel;

  modOverlayUse.onclick = () => {
    closeModOverlay();
    if (typeof onUse === "function") onUse();
  };

  try {
    modOverlay.showModal();
  } catch {
    modOverlay.setAttribute("open", "open");
  }

  try {
    modOverlayUse?.focus?.();
  } catch {}
}

/* ---------------- Modifier input (UPDATED: uses overlay) ---------------- */
modSlot1?.addEventListener("click", () => {
  if (introIsActive() || deadlockActive || inputLocked || modOverlayOpen) return;

  const left = modState.usesLeft.DECOHERENCE_KEY;
  if (left <= 0) {
    showToast("Decoherence Key is spent for this level.");
    return;
  }

  openModOverlay(
    MODIFIERS.DECOHERENCE_KEY,
    isDecoArmed() ? "Disarm" : "Arm",
    () => toggleDecoherence()
  );
});

modSlot2?.addEventListener("click", () => {
  if (introIsActive() || deadlockActive || inputLocked || modOverlayOpen) return;

  const left = modState.usesLeft.TEMPORAL_RETRACTION;
  if (left <= 0) {
    showToast("Temporal Retraction is empty for this level.");
    return;
  }

  openModOverlay(MODIFIERS.TEMPORAL_RETRACTION, "Use", () => {
    const ok = restoreUndoSnapshot();
    if (!ok) {
      showToast("No safe state to retract to.");
      return;
    }
    sig.undos++;
    spendUse("TEMPORAL_RETRACTION");
    maOneLiner(MODIFIERS.TEMPORAL_RETRACTION.maLine);
  });
});

modSlot3?.addEventListener("click", () => {
  if (introIsActive() || deadlockActive || inputLocked || modOverlayOpen) return;

  const left = modState.usesLeft.EQUILIBRIUM_VESSEL;
  if (left <= 0) {
    showToast("Equilibrium Vessel is spent for this level.");
    return;
  }

  openModOverlay(MODIFIERS.EQUILIBRIUM_VESSEL, "Deploy", () => {
    state.bottles.push([]);
    state.locked.push(false);
    state.hiddenSegs.push(false);
    state.sealedUnknown.push(false);
    state.revealDepthPct.push(1);

    const to = state.bottles.length - 1;
    let best = null;

    for (let from = 0; from < state.bottles.length; from++) {
      if (from === to) continue;
      if (!canPour(from, to)) continue;

      const run = topRunCount(state.bottles[from]);
      if (!best || run > best.run) best = { from, to, run };
    }

    render();
    redrawAllBottles();

    if (!best) {
      showToast("Equilibrium found no legal siphon.");
    } else {
      animateTransferThenPour(best.from, best.to);
    }

    spendUse("EQUILIBRIUM_VESSEL");
    maOneLiner(MODIFIERS.EQUILIBRIUM_VESSEL.maLine);
  });
});

/* ---------------- Name roast (server) ---------------- */
async function getNameRoastFromServer(name) {
  const apiBase = (apiBaseEl?.value || "").trim();
  if (!apiBase) throw new Error("no api base");
  const res = await postJSON(apiBase, "/api/name-roast", {
    candidateName: String(name || "").trim().slice(0, PLAYER_NAME_MAX),
  });
  const roast = res?.payload?.roast;
  const blocked = !!res?.payload?.blocked;
  if (!roast) throw new Error("no roast returned");
  return { roast: String(roast), blocked };
}

function localNameRoast(name) {
  const n = String(name || "").trim();
  const refs = [
    `“${n}”? And you felt comfortable submitting that.`,
    `“${n}”… We’ll unpack that later.`,
    `“${n}”… We’ll compensate for this decision.`,
    `“${n}”… Yes. That tracks.`,
  ];
  return refs[Math.floor(Math.random() * refs.length)];
}

function makeInput(placeholder) {
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = placeholder;
  input.maxLength = PLAYER_NAME_MAX;
  input.style.flex = "1";
  input.style.minWidth = "0";
  input.style.borderRadius = "12px";
  input.style.padding = "10px 12px";
  input.style.border = "1px solid rgba(220,232,255,.18)";
  input.style.background = "rgba(17,26,39,.55)";
  input.style.color = "#e6edf3";
  input.style.outline = "none";
  input.style.fontWeight = "800";
  return input;
}

/* ---------------- Intro DM (first load) ---------------- */
function runFirstLoadIntro() {
  if (localStorage.getItem(INTRO_SEEN_KEY) === "1") return false;

  // Lock immediately so refresh/close never re-triggers intro or name ask
  localStorage.setItem(INTRO_SEEN_KEY, "1");
  localStorage.setItem(NAME_PROMPTED_KEY, "1");

  introStep = 1;
  dmToken++;

  showDMOverlay();
  setSpeechTheme("dark");
  setDMAvatar({ mood: "impressed", seedKey: 9001 });

  setDMSpeech({
    title: "At last.",
    body: `Welcome to The Balance Protocol.

There’s a flaw in the lab — the mixtures are unstable.
Your job is to restore order.

Tell me… what do I call you?`,
    small: "Enter a name (optional), then press Submit. Or skip.",
    paginate: true,
    maxChars: 240,
  });

  const row = document.createElement("div");
  row.style.display = "flex";
  row.style.gap = "10px";
  row.style.alignItems = "center";
  row.style.marginTop = "10px";

  const input = makeInput("Your name…");
  const submitBtn = makePrimaryBtn("Submit");
  const skipBtn = makePrimaryBtn("Skip");

  const finishIntroNoName = () => {
    setPlayerName(DEFAULT_PLAYER_NAME);
    syncInfoPanel();
    introStep = 0;
    hideDMOverlay();
  };

  const submit = async () => {
    const name = (input.value || "").trim();

    // Allow blank; never ask again later
    if (!name) {
      finishIntroNoName();
      return;
    }

    let roastRes;
    try {
      roastRes = await getNameRoastFromServer(name);
    } catch {
      roastRes = { roast: localNameRoast(name), blocked: false };
    }

    if (roastRes.blocked) {
      setDMSpeech({
        title: "No.",
        body: `${roastRes.roast}\n\nTry again.`,
        small: "Enter a different name.",
        paginate: true,
        maxChars: 240,
      });

      // Re-append the input row after paging reset
      speechText.appendChild(row);
      requestAnimationFrame(() => shrinkTextToFitBubble());
      return;
    }

    const saved = setPlayerName(name);
    syncInfoPanel();
    introStep = 2;

    setDMSpeech({
      title: `…${saved}.`,
      body: `${roastRes.roast}

Fine. ${saved} it is.

The Balance Protocol doesn’t reward “busy.”
It rewards alignment.

Ready?`,
      small: "Press Start Quest to begin. (✕ always cancels me.)",
      paginate: true,
      maxChars: 240,
    });

    const row2 = document.createElement("div");
    row2.style.display = "flex";
    row2.style.gap = "10px";
    row2.style.alignItems = "center";
    row2.style.marginTop = "10px";

    const startBtn = makePrimaryBtn("Start Quest");
    startBtn.addEventListener("click", () => {
      introStep = 0;
      hideDMOverlay();
    });

    row2.appendChild(startBtn);
    speechText.appendChild(row2);

    requestAnimationFrame(() => shrinkTextToFitBubble());
  };

  submitBtn.addEventListener("click", submit);
  skipBtn.addEventListener("click", finishIntroNoName);

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submit();
  });

  row.appendChild(input);
  row.appendChild(submitBtn);
  row.appendChild(skipBtn);
  speechText.appendChild(row);

  setTimeout(() => input.focus(), 200);

  requestAnimationFrame(() => shrinkTextToFitBubble());
  return true;
}

/* ---------------- Deadlock DM ---------------- */
function dmReactionForBANK(bankPrimary) {
  switch (bankPrimary) {
    case "A":
      return {
        mood: "annoyed",
        title: "Out of moves.",
        body:
          "Action without aim.\nYou brute-forced the ritual into a wall.\n\nRetry. Fewer clicks. More intent.",
      };
    case "B":
      return {
        mood: "disappointed",
        title: "Protocol failure.",
        body:
          "Blueprint ignored.\nYou tried to solve chaos without structure.\n\nRetry. Plan two pours ahead. Minimum.",
      };
    case "N":
      return {
        mood: "encouraging",
        title: "No moves left.",
        body:
          "Breathe.\n\nYou’re close — but you protected the wrong stacks.\n\nRetry. Calm hands. Clean pours.",
      };
    case "K":
    default:
      return {
        mood: "amused",
        title: "No legal pours remain.",
        body:
          "Ah. Classic.\n\nYou constructed a perfectly unsolvable state.\n\nRetry — and respect constraints before you pour.",
      };
  }
}

function showOutOfMovesDM() {
  if (deadlockActive) return;
  deadlockActive = true;

  const { bankPrimary } = inferBANK();
  setBankRail(bankPrimary);

  const react = dmReactionForBANK(bankPrimary);

  showDMOverlay();
  setSpeechTheme("dark");
  setDMAvatar({ mood: react.mood, seedKey: 5050 });

  const suggested = getFailModSuggestion();
  const hint = suggested
    ? `BANK: ${bankPrimary} · Use a Modifier or Retry Level (✕ to auto-retry).`
    : `BANK: ${bankPrimary} · Press Retry Level (or ✕ to auto-retry).`;

  setDMSpeech({
    title: react.title,
    body: react.body,
    small: hint,
  });

  const row = document.createElement("div");
  row.style.display = "flex";
  row.style.gap = "10px";
  row.style.alignItems = "center";
  row.style.marginTop = "10px";

  if (suggested) {
    const modBtn = makePrimaryBtn(`Use ${suggested.name}`);
    modBtn.addEventListener("click", () => {
      openModOverlay(suggested, "Use", () => {
        hideDMOverlay();
        deadlockActive = false;
        useFailMod(suggested);
      });
    });
    row.appendChild(modBtn);
  }

  const retryBtn = makePrimaryBtn("Retry Level");
  retryBtn.addEventListener("click", () => {
    deadlockActive = false;
    sig.resets++;
    hideDMOverlay();
    startLevel();
  });

  row.appendChild(retryBtn);
  speechText.appendChild(row);

  requestAnimationFrame(() => shrinkTextToFitBubble());
}

/* ---------------- Quest-node DM (LLM) ---------------- */
// Build the shared quest context: who you are (archetype), what the Guide remembers
// (memory), and where you stand (chapter).
function buildQuestContext() {
  const { bankPrimary, bankConfidence } = inferBANK();
  const arch = getArchetype();
  const chapter = chapterForLevel(level);
  const archetypePayload = arch.identity
    ? { key: arch.current, title: arch.identity.title, essence: arch.identity.essence, tier: arch.tier, named: arch.named }
    : null;
  return {
    bankPrimary, bankConfidence,
    archetype: archetypePayload,
    memory: selectMemoriesForDM(bankPrimary),
    chapter: { id: chapter.id, title: chapter.title, theme: chapter.theme },
  };
}

async function runDMIfAvailable() {
  if (!isDMLevel(level)) return;

  const myToken = ++dmToken;
  const qc = buildQuestContext();
  setBankRail(qc.bankPrimary);

  showDMOverlay();
  setSpeechTheme("dark");

  // Best-guess warm: the LLM's dm_mood isn't known until it answers, but it
  // usually tracks recent play — so the earned portrait covers the common case.
  // A surprising mood just falls back to a normal (cold) fetch.
  const guess = getEarnedMood();
  preloadMood(guess.mood, guess.frame);

  const sinTags = inferSinTags();
  const act = actForLevel(level);
  const wantModifier = true;
  const foreshadowOnly =
    level >= FORESHADOW_START_LEVEL && level < STABILIZER_UNLOCK_LEVEL;

  const apiBase = (apiBaseEl?.value || "").trim();
  let payload = null;

  if (apiBase) {
    try {
      const resp = await singleFlight(
        `quest:${runSeed}:${questId}:${level}:${qc.bankPrimary}:${wantModifier}`,
        () =>
          postJSON(apiBase, "/api/quest-node", {
            act, questId, level,
            playerName: ensurePlayerName(),
            bankPrimary: qc.bankPrimary,
            bankConfidence: qc.bankConfidence,
            sinTags, seed: runSeed, wantModifier, foreshadowOnly,
            archetype: qc.archetype, memory: qc.memory, chapter: qc.chapter,
            used_voice_ids: getUsedVoiceIds(),
          })
      );
      payload = resp?.payload || null;
      if (payload?.used_voice_ids) pushUsedVoiceIds(payload.used_voice_ids);
    } catch (e) {
      payload = null; // fall through to the local Guide
    }
  }

  if (myToken !== dmToken) return;

  // The Guide always speaks — with memory — even with no server.
  if (!payload) {
    payload = localQuestNode({
      bankPrimary: qc.bankPrimary, level, questId,
      chapter: qc.chapter, archetype: qc.archetype, memory: qc.memory, foreshadowOnly,
    });
  }

  if (payload.used_memory_id) markMemoryReferenced(payload.used_memory_id);

  setDMAvatar({ mood: payload.dm_mood || "encouraging", frame: payload.dm_frame, seedKey: 555 });
  if (payload.modifier) pendingModifier = payload.modifier;

  dmAppearCount++;
  setNum(DM_COUNT_KEY, dmAppearCount);
  scheduleNextDM(level);

  setDMSpeech({
    title: payload.quest_title || "Quest",
    body: `${payload.dm_intro || ""}\n\n${payload.dm_midpoint || ""}\n\n${payload.dm_verdict || ""}`,
    small: payload.local ? "The Guide speaks." : (isMajorDM(dmAppearCount) ? "Major node." : "Minor node."),
  });
}

/* ---------------- Level generation ---------------- */
function buildLocalRecipe() {
  const rng = makeRng(hashSeed(runSeed, 4242, level));
  const { bankPrimary } = inferBANK();
  const sinTags = inferSinTags();
  currentThesisKey = pickThesisKey(rng, sinTags, bankPrimary);

  const cfg = computeLevelConfig(level, makeRng(hashSeed(runSeed, 4242, level, 99001)));
  const elems = chooseElementsForThesis(currentThesisKey, cfg.colors, rng);

  return {
    title: `Level ${level}`,
    colors: cfg.colors,
    bottleCount: cfg.bottleCount,
    capacity: cfg.capacity,
    emptyBottles: cfg.emptyBottles,
    corkedBottles: (cfg.corkedBottles ?? cfg.lockedBottles ?? 0),
    lockedBottles: cfg.lockedBottles, // backward compat
    sealedUnknownBottles: 0,
    wildcardSlots: cfg.wildcardSlots,
    // Rule #2 (optional per-level): element symbol that acts as Keystone. Solving a full bottle of this element uncorks all corked bottles.
    keystoneElementSym: null,
    // Rule #2 (optional per-level): designated bottle index to solve as the Keystone collector.
    // If null, generator will select a safe non-corked empty bottle.
    keystoneBottleIndex: null,
    elements: elems,
    sinTags,
    appliedModifier: pendingModifier || null,
  };
}

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng.f() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}


/* ---------------- Keystone generation safety (Rule #2) ---------------- */
/**
 * When corked bottles exist AND a keystone element is active for the level:
 * 1) Corked bottles may NEVER contain the keystone element (soft-lock prevention).
 * 2) Keystone segments should be accessible pre-unlock. We guarantee this by
 *    moving keystone segments to TOP positions of non-corked, filled bottles.
 *
 * This is a generator-side safety pass (not gameplay logic).
 */
function enforceKeystoneGenerationSafety({ ksIdx, lockCount, filledBottles }) {
  // Preconditions: keystone active + at least one corked bottle
  if (ksIdx === null || ksIdx === undefined) return;
  const cap = state.capacity | 0;
  if (cap <= 0) return;
  const lc = lockCount | 0;
  const fb = filledBottles | 0;
  if (lc <= 0 || fb <= 0) return;

  // Collect non-corked, initially-filled bottle indices (exclude empties that come after filledBottles)
  const nonLockedFilled = [];
  for (let i = lc; i < fb; i++) nonLockedFilled.push(i);
  if (!nonLockedFilled.length) return;

  const swapSeg = (b1, s1, b2, s2) => {
    const tmp = state.bottles[b1][s1];
    state.bottles[b1][s1] = state.bottles[b2][s2];
    state.bottles[b2][s2] = tmp;
  };

  const findAnyKeystone = (avoidBottle, avoidSlot) => {
    for (let bi = 0; bi < fb; bi++) {
      const b = state.bottles[bi] || [];
      for (let si = 0; si < b.length; si++) {
        if (bi === avoidBottle && si === avoidSlot) continue;
        if (b[si] === ksIdx) return { bi, si };
      }
    }
    return null;
  };

  // (A) Accessibility guarantee: place up to `cap` keystone segments onto TOP slots of non-corked filled bottles.
  // This is the "gather the fragments" Mode B guarantee (no full solver required).
  for (let k = 0; k < cap; k++) {
    const destBottle = nonLockedFilled[k % nonLockedFilled.length];
    const dest = state.bottles[destBottle] || [];
    if (!dest.length) continue;

    const destSlot = dest.length - 1; // TOP slot
    if (dest[destSlot] === ksIdx) continue;

    const src = findAnyKeystone(destBottle, destSlot);
    if (!src) break;

    swapSeg(src.bi, src.si, destBottle, destSlot);
  }

  // (Collector Guarantee) Ensure there is at least one non-corked empty bottle that can collect keystone segments.
  // For keystone levels we require at least 1 empty bottle; by clamping lockCount to filledBottles, empties are never corked.
  // We also keep the collector visually "normal" (not sealed-unknown) to avoid confusing the player.
  const collectorIndex = fb; // first empty bottle index (after filled bottles)
  if (collectorIndex >= lc && collectorIndex < state.bottles.length) {
    state.keystoneCollectorIndex = collectorIndex;
    // Ensure collector is empty and readable
    state.bottles[collectorIndex] = [];
    if (state.sealedUnknown) state.sealedUnknown[collectorIndex] = false;
    if (state.revealDepthPct) state.revealDepthPct[collectorIndex] = 1;
  }

  // (B) Hard rule: corked bottles must contain ZERO keystone segments.
  // Swap out any remaining keystone segments in corked bottles into non-corked filled bottles.
  for (let bi = 0; bi < lc; bi++) {
    const b = state.bottles[bi] || [];
    for (let si = 0; si < b.length; si++) {
      if (b[si] !== ksIdx) continue;

      let swapped = false;
      for (let bj = lc; bj < fb && !swapped; bj++) {
        const bb = state.bottles[bj] || [];
        for (let sj = 0; sj < bb.length; sj++) {
          if (bb[sj] === ksIdx) continue;
          swapSeg(bi, si, bj, sj);
          swapped = true;
          break;
        }
      }
      // If we couldn't swap (edge case: palette is only keystone), leave it and let the validator catch it.
    }
  }
}

function validateKeystoneLevelSafety({ ksIdx, lockCount, filledBottles }) {
  const errors = [];
  if (ksIdx === null || ksIdx === undefined) return { ok: true, errors };
  const cap = state.capacity | 0;
  const lc = lockCount | 0;
  const fb = filledBottles | 0;

  if (cap <= 0) return { ok: true, errors };

  // 1) No keystone in corked bottles
  if (lc > 0) {
    for (let bi = 0; bi < lc; bi++) {
      const b = state.bottles[bi] || [];
      if (b.includes(ksIdx)) {
        errors.push("KEYSTONE_IN_CORKED");
        break;
      }
    }
  }

  // 2) Enough accessible keystone count pre-unlock (at least `cap` segments outside corked bottles)
  let accessibleKs = 0;
  for (let bi = lc; bi < state.bottles.length; bi++) {
    const b = state.bottles[bi] || [];
    for (const seg of b) if (seg === ksIdx) accessibleKs++;
  }
  if (accessibleKs < cap) errors.push("INSUFFICIENT_ACCESSIBLE_KEYSTONE");

  // 3) Optionality sanity: at least one empty bottle exists pre-unlock (recommended, but treat as error only if none)
  const empties = state.bottles.filter((b) => !b.length).length;
  if (empties < 1) errors.push("NO_EMPTY_BOTTLE");

  // 3b) Keystone collector: at least one NON-CORKED empty bottle must exist to collect fragments.
  // We prefer the first empty slot after filled bottles (index = fb), but accept any non-corked empty.
  let hasNonCorkedEmpty = false;
  for (let bi = lc; bi < state.bottles.length; bi++) {
    const b = state.bottles[bi] || [];
    if (!b.length) { hasNonCorkedEmpty = true; break; }
  }
  if (!hasNonCorkedEmpty) errors.push("NO_KEYSTONE_COLLECTOR");

  // 3c) Designated Keystone bottle must exist, be non-corked, and start empty.
  const designated = state.keystone?.bottleIndex;
  if (!Number.isInteger(designated) || designated < lc || designated >= state.bottles.length) {
    errors.push("NO_DESIGNATED_KEYSTONE_BOTTLE");
  } else {
    const db = state.bottles[designated] || [];
    if (db.length !== 0) errors.push("DESIGNATED_KEYSTONE_NOT_EMPTY");
    if (state.locked[designated]) errors.push("DESIGNATED_KEYSTONE_IS_CORKED");
  }

  // 4) Basic pre-unlock move exists (unless level is trivially solved)
  // Use existing helper if available
  try {
    if (!isSolved() && !hasAnyPlayableMove()) errors.push("NO_PRE_UNLOCK_MOVES");
  } catch {}

  return { ok: errors.length === 0, errors, accessibleKs };
}

function generateBottlesFromRecipe(recipe) {
  const colors = recipe.colors;
  const bottleCount = recipe.bottleCount;
  const empty = recipe.emptyBottles;

  state.capacity = recipe.capacity;
  state.selected = -1;

  const filledBottles = bottleCount - empty;
  const lockCount = Math.min((recipe.corkedBottles ?? recipe.lockedBottles ?? 0), filledBottles);

  // Rule #2: init keystone gate for this level
  const ksSym = recipe.keystoneElementSym;
  const ksIdx = ksSym ? currentElements.indexOf(String(ksSym)) : -1;
  state.keystone = {
    sym: ksSym ? String(ksSym) : null,
    idx: ksIdx >= 0 ? ksIdx : null,
    unlocked: false,
    bottleIndex: null,
  };

  // Retry generation a few times if keystone safety fails (prevents rare impossible boards).
  const MAX_ATTEMPTS = 8;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const rng = makeRng(hashSeed(runSeed, 9898, level, attempt));

    // Build and shuffle pool
    const pool = [];
    for (let c = 0; c < colors; c++) {
      for (let i = 0; i < state.capacity; i++) pool.push(c);
    }
    shuffle(pool, rng);

    // Build bottles
    state.bottles = [];
    let idx = 0;

    for (let b = 0; b < filledBottles; b++) {
      const bottle = [];
      for (let k = 0; k < state.capacity; k++) bottle.push(pool[idx++]);
      state.bottles.push(bottle);
    }
    for (let e = 0; e < empty; e++) state.bottles.push([]);

    // Base per-bottle flags
    state.locked = new Array(bottleCount).fill(false);
    state.hiddenSegs = new Array(bottleCount).fill(false);

    // Rule #3: Sealed Unknown bottles (partial reveal from top only)
    state.sealedUnknown = new Array(bottleCount).fill(false);
    state.revealDepthPct = new Array(bottleCount).fill(1);

    state.stabilizer = null;

    // Apply corks (Rule #2: contents visible)
    for (let i = 0; i < lockCount; i++) {
      state.locked[i] = true;
      state.hiddenSegs[i] = false;
    }

    // Assign Sealed Unknown bottles (never assign to locked bottles)
    const suCountRaw = recipe.sealedUnknownBottles || 0;
    const maxSU = Math.max(0, bottleCount - lockCount);
    const suCount = Math.max(0, Math.min(suCountRaw, maxSU));
    if (suCount > 0) {
      const cap2 = state.capacity;
      let assigned = 0;
      for (let i = bottleCount - 1; i >= 0 && assigned < suCount; i--) {
        if (state.locked[i]) continue;
        state.sealedUnknown[i] = true;
        state.revealDepthPct[i] = state.bottles[i]?.length ? 1 / cap2 : 1;
        assigned++;
      }
    }

    // Stabilizer (existing behavior)
    if (level >= STABILIZER_UNLOCK_LEVEL && lockCount > 0) {
      state.stabilizer = { unlock: "UR_full", idx: 0, unlocked: false };
    }

    // Keystone safety pass + validation
    if (state.keystone?.idx !== null && state.keystone?.idx !== undefined && lockCount > 0) {
      enforceKeystoneGenerationSafety({
        ksIdx: state.keystone.idx,
        lockCount,
        filledBottles,
      });

      // Keystone designated bottle: must be a NON-CORKED empty bottle the player fills with the keystone element.
      // Priority: recipe.keystoneBottleIndex -> generator-selected collector -> any non-corked empty.
      let designated = Number.isInteger(recipe.keystoneBottleIndex)
        ? recipe.keystoneBottleIndex
        : null;

      if (designated === null || designated === undefined) {
        if (Number.isInteger(state.keystoneCollectorIndex)) {
          designated = state.keystoneCollectorIndex;
        } else {
          for (let bi = lockCount; bi < state.bottles.length; bi++) {
            if ((state.bottles[bi] || []).length === 0) { designated = bi; break; }
          }
        }
      }

      // Normalize designated bottle if valid; otherwise leave null and let validator reject.
      if (Number.isInteger(designated) && designated >= lockCount && designated < state.bottles.length) {
        state.keystone.bottleIndex = designated;
        state.bottles[designated] = []; // must start empty (collector)
        if (state.sealedUnknown) state.sealedUnknown[designated] = false; // keep readable
        if (state.revealDepthPct) state.revealDepthPct[designated] = 1;
      } else {
        state.keystone.bottleIndex = null;
      }

      const v = validateKeystoneLevelSafety({
        ksIdx: state.keystone.idx,
        lockCount,
        filledBottles,
      });

      if (!v.ok) {
        // Try again with a different shuffle
        if (attempt === MAX_ATTEMPTS - 1) {
          console.warn("Keystone safety failed after retries:", v.errors);
        }
        continue;
      }
    }

    // Success
    return;
  }
}


function uncorkAllCorkedBottles(reason = "uncork") {
  let changed = false;
  for (let i = 0; i < state.bottles.length; i++) {
    if (state.locked[i]) {
      state.locked[i] = false;
      // Keep hiddenSegs off for corked bottles (visible contents)
      state.hiddenSegs[i] = false;
      changed = true;
    }
  }
  if (changed) {

    pushTelemetry({
      eventType: "cork_unlock",
      level: level,
      moveIndex: levelMoveIndex,
      method: reason === "keystone" ? "keystone" : (reason === "deco" ? "deco_key" : "other"),
      corkedCount: state.locked?.filter(Boolean)?.length ?? null,
    });

    playSFX(SFX.bottleOpened);
    if (reason === "keystone") showToast("Keystone solved. Corks released.");
    else if (reason === "deco") showToast("Decoherence applied. Corks released.");
    else showToast("Corks released.");
    render();
    redrawAllBottles();

    resetSoftDeadlock();
    recordSoftDeadlockStep();
  }
  return changed;
}

function checkKeystoneUnlock() {
  const ks = state.keystone;
  if (!ks || ks.unlocked || ks.idx === null) return false;

  // Designated bottle only: the Keystone bottle must be the one that becomes SOLVED.
  const bi = ks.bottleIndex;
  if (!Number.isInteger(bi) || bi < 0 || bi >= state.bottles.length) return false;

  const cap = state.capacity;
  const target = ks.idx;
  const b = state.bottles[bi] || [];

  const solved = b.length === cap && b.every((x) => x === target);
  if (!solved) return false;

  ks.unlocked = true;

    pushTelemetry({
      eventType: "keystone_solved",
      level: level,
      moveIndex: levelMoveIndex,
      bottleIndex: ks.bottleIndex,
      elementSym: ks.sym,
    });
  uncorkAllCorkedBottles("keystone");
  return true;
}


function checkStabilizerUnlock() {
  if (!state.stabilizer || state.stabilizer.unlocked) return;
  if (state.stabilizer.unlock !== "UR_full") return;

  const urIndex = currentElements.indexOf("UR");
  if (urIndex < 0) return;

  const cap = state.capacity;
  const hasFullUR = state.bottles.some(
    (b) => b.length === cap && b.every((x) => x === urIndex)
  );
  if (hasFullUR) {
    const idx = state.stabilizer.idx;
    state.locked[idx] = false;
    state.hiddenSegs[idx] = false;
    state.stabilizer.unlocked = true;
    playSFX(SFX.bottleOpened);
    showToast("Clarity unlocked. Now stop panicking.");
    render();
    redrawAllBottles();
  }
}

/* ---------------- Canvas liquid rendering ---------------- */
const bottleEls = [];
const bottleCanvases = [];
const bottleTiltRad = [];
let rafResize = 0;

function getRoleTextureUrl(role) {
  const r = String(role || "").toLowerCase();
  if (r.includes("volatile"))
    return "assets/elements/textures/pattern_ripples.svg";
  if (r.includes("catalyst"))
    return "assets/elements/textures/pattern_streaks.svg";
  if (r.includes("stabilizer"))
    return "assets/elements/textures/pattern_noise.svg";
  if (r.includes("foundational"))
    return "assets/elements/textures/pattern_grid.svg";
  if (r.includes("structural"))
    return "assets/elements/textures/pattern_hatch.svg";
  if (r.includes("transmission"))
    return "assets/elements/textures/pattern_chevrons.svg";
  if (r.includes("conversion"))
    return "assets/elements/textures/pattern_bubbles.svg";
  return "assets/elements/textures/pattern_grid.svg";
}

const patternImgCache = new Map();
function getPatternImage(url) {
  if (patternImgCache.has(url)) return patternImgCache.get(url);
  const img = new Image();
  img.decoding = "async";
  img.loading = "eager";
  img.src = url;
  patternImgCache.set(url, img);
  return img;
}

// Cache one CanvasPattern per texture URL. Patterns are context-independent (per
// spec), so we build them once from a shared offscreen context and reuse across
// every bottle canvas — instead of ctx.createPattern() for each cell each frame.
const _patternCache = new Map();
let _patternCtx = null;
function getCellPattern(img, url) {
  if (!img || !img.complete || !img.naturalWidth) return null;
  const cached = _patternCache.get(url);
  if (cached) return cached;
  if (!_patternCtx) _patternCtx = document.createElement("canvas").getContext("2d");
  const pat = _patternCtx.createPattern(img, "repeat");
  if (pat) _patternCache.set(url, pat);
  return pat;
}

/* ---------- Per-element material patterns (see the palette-legibility work) ----
   Each element gets a distinct surface "material" so two near-identical colours
   (e.g. Timing vs Virality orange, Hype vs Virality) are told apart by PATTERN,
   not by reading a label. Encoded as a hierarchy:
     • role  -> the base motif FAMILY (structural=hatch, volatile=rings, …)
     • element's index within its role -> a distinct VARIATION (angle/density/accent)
   So same-role elements share a family but differ; different-role elements differ
   outright. Generated procedurally (no art assets), deterministic, cached by symbol.
   Colours and textures-as-identity are unchanged — this only makes them legible. */
const _elemPatternCache = new Map();  // symbol -> CanvasPattern
let _elemVariantBySym = null;         // symbol -> index within its role

function _elemVariant(sym) {
  if (!_elemVariantBySym) {
    _elemVariantBySym = {};
    const roleSeen = {};
    for (const s of Object.keys(ELEMENTS || {})) {
      const r = String(ELEMENTS[s]?.role || "").toLowerCase();
      roleSeen[r] = roleSeen[r] || 0;
      _elemVariantBySym[s] = roleSeen[r]++;
    }
  }
  return _elemVariantBySym[sym] || 0;
}

function _lumOf(hex) {
  const h = String(hex || "#888").replace("#", "");
  const r = parseInt(h.substr(0, 2), 16) || 0,
        g = parseInt(h.substr(2, 2), 16) || 0,
        b = parseInt(h.substr(4, 2), 16) || 0;
  return 0.299 * r + 0.587 * g + 0.114 * b; // 0..255
}

// Draw the role's motif family (with element variation) onto a small tile.
function _drawMaterialFamily(t, S, role, v, ink, hi) {
  t.lineCap = "round"; t.lineJoin = "round";
  const A = 0.32, EA = 0.13, EO = 0.8;   // primary alpha, emboss alpha, emboss offset
  const strokeE = (build, lw) => {
    t.lineWidth = lw;
    t.save(); t.translate(EO, EO); t.strokeStyle = hi(EA); t.beginPath(); build(t); t.stroke(); t.restore();
    t.strokeStyle = ink(A); t.beginPath(); build(t); t.stroke();
  };
  const fillE = (build) => {
    t.save(); t.translate(EO, EO); t.fillStyle = hi(EA); t.beginPath(); build(t); t.fill(); t.restore();
    t.fillStyle = ink(A); t.beginPath(); build(t); t.fill();
  };
  const grid = (n, fn) => { const d = S / n; for (let iy = 0; iy < n; iy++) for (let ix = 0; ix < n; ix++) fn((ix + 0.5) * d, (iy + 0.5) * d, d); };
  const LW = Math.max(1.4, S * 0.045);
  const line = (x1, y1, x2, y2) => strokeE(c => { c.moveTo(x1, y1); c.lineTo(x2, y2); }, LW);
  const ring = (x, y, r) => strokeE(c => c.arc(x, y, r, 0, 7), Math.max(1.3, r * 0.42));
  const dot  = (x, y, r) => fillE(c => c.arc(x, y, r, 0, 7));
  const chev = (x, y, s, dir) => strokeE(c => {
    if (dir === "u") { c.moveTo(x - s, y + s * 0.5); c.lineTo(x, y - s * 0.5); c.lineTo(x + s, y + s * 0.5); }
    else if (dir === "d") { c.moveTo(x - s, y - s * 0.5); c.lineTo(x, y + s * 0.5); c.lineTo(x + s, y - s * 0.5); }
    else if (dir === "r") { c.moveTo(x - s * 0.5, y - s); c.lineTo(x + s * 0.5, y); c.lineTo(x - s * 0.5, y + s); }
    else { c.moveTo(x + s * 0.5, y - s); c.lineTo(x - s * 0.5, y); c.lineTo(x + s * 0.5, y + s); }
  }, Math.max(1.5, s * 0.34));

  switch (role) {
    case "structural": {                     // continuous hatch, corner-to-corner tiles seamlessly
      const opt = [["\\", 3], ["/", 3], ["|", 4], ["-", 3], ["\\", 5]][v % 5];
      const kind = opt[0], n = opt[1];
      grid(n, (x, y, d) => { const h = d / 2;
        if (kind === "\\") line(x - h, y - h, x + h, y + h);
        else if (kind === "/") line(x - h, y + h, x + h, y - h);
        else if (kind === "|") line(x, y - h, x, y + h);
        else line(x - h, y, x + h, y); });
      break; }
    case "stabilizer": {                      // weave / crosshatch
      const opt = [["x", 3], ["+", 3], ["x", 4]][v % 3];
      const kind = opt[0], n = opt[1];
      grid(n, (x, y, d) => { const h = d / 2;
        if (kind === "x") { line(x - h, y - h, x + h, y + h); line(x - h, y + h, x + h, y - h); }
        else { line(x, y - h, x, y + h); line(x - h, y, x + h, y); } });
      break; }
    case "catalyst": {                        // energetic short streaks / sparks
      const kind = ["/", "\\", "+"][v % 3], n = 3;
      grid(n, (x, y, d) => { const s = d * 0.30;
        if (kind === "/") line(x - s, y + s, x + s, y - s);
        else if (kind === "\\") line(x - s, y - s, x + s, y + s);
        else { line(x - s, y, x + s, y); line(x, y - s, x, y + s); } });
      break; }
    case "transmission": {                    // directional chevrons
      const dir = ["u", "r", "d", "l", "u"][v % 5], n = 3;
      grid(n, (x, y, d) => chev(x, y, d * 0.30, dir));
      break; }
    case "conversion": {                      // bubbles / circles
      const k = v % 3;
      if (k === 0) grid(3, (x, y, d) => ring(x, y, d * 0.28));
      else if (k === 1) grid(3, (x, y, d) => { ring(x, y, d * 0.30); dot(x, y, d * 0.10); });
      else grid(2, (x, y, d) => ring(x, y, d * 0.34));
      break; }
    case "volatile": {                        // concentric ripples (unstable energy)
      const k = v % 3;
      if (k === 0) grid(3, (x, y, d) => { ring(x, y, d * 0.30); ring(x, y, d * 0.16); });
      else if (k === 1) grid(2, (x, y, d) => { ring(x, y, d * 0.36); ring(x, y, d * 0.24); ring(x, y, d * 0.12); });
      else grid(3, (x, y, d) => { ring(x, y, d * 0.30); dot(x, y, d * 0.09); });
      break; }
    case "foundational":
    default: {                                // dots (the base substances)
      const k = v % 5;
      if (k === 0) grid(3, (x, y, d) => dot(x, y, d * 0.15));
      else if (k === 1) grid(3, (x, y, d) => { dot(x, y, d * 0.10); ring(x, y, d * 0.26); });
      else if (k === 2) grid(3, (x, y, d) => ring(x, y, d * 0.24));
      else if (k === 3) grid(4, (x, y, d) => dot(x, y, d * 0.16));
      else grid(3, (x, y, d) => { const o = d * 0.16, rr = d * 0.08; dot(x - o, y - o, rr); dot(x + o, y - o, rr); dot(x - o, y + o, rr); dot(x + o, y + o, rr); });
      break; }
  }
}

// Build (and cache) the CanvasPattern for the element at palette index `colorIdx`.
function getElementPattern(colorIdx) {
  const sym = currentElements[colorIdx];
  if (!sym) return null;
  if (_elemPatternCache.has(sym)) return _elemPatternCache.get(sym);
  const el = ELEMENTS?.[sym];
  const role = String(el?.role || "").toLowerCase();
  const colorHex = el?.color || currentPalette[colorIdx] || "#888";
  const dark = _lumOf(colorHex) > 150;      // contrasting ink so it reads on any liquid
  const ink = (a) => (dark ? `rgba(10,14,22,${a})` : `rgba(255,255,255,${a})`);
  const hi  = (a) => (dark ? `rgba(255,255,255,${a})` : `rgba(10,14,22,${a})`); // emboss

  const S = 48;
  const tile = document.createElement("canvas");
  tile.width = S; tile.height = S;
  _drawMaterialFamily(tile.getContext("2d"), S, role, _elemVariant(sym), ink, hi);

  if (!_patternCtx) _patternCtx = document.createElement("canvas").getContext("2d");
  const pat = _patternCtx.createPattern(tile, "repeat");
  if (pat) _elemPatternCache.set(sym, pat);
  return pat;
}

// Bumped on any resize/orientation change to invalidate cached canvas dimensions.
let _canvasSizeEpoch = 0;

function resizeCanvasToCSS(canvas) {
  // Cached measurement — bottle size is stable within a level, so avoid a
  // clientWidth/Height layout read on every per-frame redraw (pour/slosh).
  if (canvas._sizeEpoch === _canvasSizeEpoch && canvas._cssDims) return canvas._cssDims;

  const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  // Use layout size (clientWidth/Height), NOT getBoundingClientRect: the latter
  // includes ancestor CSS transforms, so during the pour (which rotates the bottle)
  // it would inflate the backing store and warp the liquid. Layout size is stable.
  let cw = canvas.clientWidth, ch = canvas.clientHeight;
  const laidOut = cw > 0 && ch > 0;
  if (!laidOut) { const r = canvas.getBoundingClientRect(); cw = r.width; ch = r.height; }
  const w = Math.max(1, Math.floor(cw * dpr));
  const h = Math.max(1, Math.floor(ch * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const dims = { w, h, dpr };
  // Only cache real measurements — if the element wasn't laid out yet, re-measure next call.
  if (laidOut) { canvas._cssDims = dims; canvas._sizeEpoch = _canvasSizeEpoch; }
  return dims;
}

/* ---------- Alpha mask: match bottle art "contain + center bottom" ---------- */

const VIAL_ALPHA_URL = "assets/chemset/vial/vial_alpha.png";
const vialAlphaImg = new Image();
vialAlphaImg.decoding = "async";
vialAlphaImg.loading = "eager";
vialAlphaImg.src = VIAL_ALPHA_URL;

function cssVarPx(el, name, fallback = 0) {
  const v = getComputedStyle(el).getPropertyValue(name).trim();
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

function computeContainBottomBox(canvasW, canvasH, imgW, imgH) {
  const scale = Math.min(canvasW / imgW, canvasH / imgH);
  const dw = imgW * scale;
  const dh = imgH * scale;
  const dx = (canvasW - dw) * 0.5; // center X
  const dy = canvasH - dh; // bottom align
  return { dx, dy, dw, dh, scale };
}

function applyAlphaMask(ctx, bottleEl, w, h, dpr) {
  if (!vialAlphaImg.complete || vialAlphaImg.naturalWidth <= 0) return;

  const imgW = vialAlphaImg.naturalWidth;
  const imgH = vialAlphaImg.naturalHeight;

  // chamber in canvas px
  const chTop = cssVarPx(bottleEl, "--ch-top", 0) * dpr;
  const chSide = cssVarPx(bottleEl, "--ch-side", 0) * dpr;
  const chBottom = cssVarPx(bottleEl, "--ch-bottom", 0) * dpr;

  const innerX = chSide;
  const innerY = chTop;
  const innerW = Math.max(1, w - chSide * 2);
  const innerH = Math.max(1, h - chTop - chBottom);

  // Fit alpha to chamber using "contain + bottom"
  const { dx, dy, dw, dh } = computeContainBottomBox(innerW, innerH, imgW, imgH);

  const padX = cssVarPx(bottleEl, "--alpha-pad-x", 0) * dpr;
  const padY = cssVarPx(bottleEl, "--alpha-pad-y", 0) * dpr;
  const offX = cssVarPx(bottleEl, "--alpha-off-x", 0) * dpr;
  const offY = cssVarPx(bottleEl, "--alpha-off-y", 0) * dpr;

  ctx.save();
  ctx.globalCompositeOperation = "destination-in";

  // translate so 0,0 is chamber top-left
  ctx.translate(innerX, innerY);

  ctx.drawImage(
    vialAlphaImg,
    0,
    0,
    imgW,
    imgH,
    dx + offX + padX,
    dy + offY + padY,
    Math.max(1, dw - padX * 2),
    Math.max(1, dh - padY * 2)
  );

  ctx.restore();
}

// Resolve a segment color index to its CSS color (same rule the renderer uses).
function colorForIdx(idx) {
  const sym = currentElements[idx];
  return ELEMENTS?.[sym]?.color || currentPalette[idx] || "#fff";
}

// While a pour animates, this drives fractional fills in drawBottleLiquid so the
// source drains and the destination rises in real time. null when idle.
// { from, to, colorIdx, amount, srcBase, dstBase, progress }
let pourVisual = null;

/* ---------- Full-screen FX canvas (pour stream, droplets, celebration) ---------- */
let _fx = null, _fxCtx = null;
function fxCtx() {
  if (!_fx) {
    _fx = document.createElement("canvas");
    _fx.id = "fxCanvas";
    _fx.setAttribute("aria-hidden", "true");
    Object.assign(_fx.style, {
      position: "fixed", inset: "0", width: "100%", height: "100%",
      pointerEvents: "none", zIndex: "45",
    });
    (document.getElementById("screen") || document.body).appendChild(_fx);
    _fxCtx = _fx.getContext("2d");
  }
  const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  const w = Math.floor(window.innerWidth * dpr);
  const h = Math.floor(window.innerHeight * dpr);
  if (_fx.width !== w || _fx.height !== h) { _fx.width = w; _fx.height = h; }
  _fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0); // draw in CSS pixels
  return _fxCtx;
}
function fxClear() {
  if (_fxCtx) _fxCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
}

// A tapered, slightly-curved liquid ribbon from a lip to a target mouth.
function drawStream(ctx, x0, y0, x1, y1, color, alpha) {
  const a = clamp01(alpha);
  if (a <= 0) return;
  const midx = (x0 + x1) / 2 + (x1 - x0) * 0.06;
  const midy = (y0 + y1) / 2;
  const wTop = 5.5, wBot = 3.5;
  ctx.save();
  ctx.globalAlpha = 0.92 * a;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x0 - wTop, y0);
  ctx.quadraticCurveTo(midx - wBot, midy, x1 - wBot, y1);
  ctx.lineTo(x1 + wBot, y1);
  ctx.quadraticCurveTo(midx + wBot, midy, x0 + wTop, y0);
  ctx.closePath();
  ctx.fill();
  // glossy highlight down the centre
  ctx.globalAlpha = 0.5 * a;
  ctx.strokeStyle = "rgba(255,255,255,.65)";
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.quadraticCurveTo(midx, midy, x1, y1);
  ctx.stroke();
  ctx.restore();
}

/* ---------- Living liquid: meniscus + slosh (see MOTION_SPEC.md §2.5) ---------- */
const MENISCUS_PX = 1.8;     // static curved surface (edges raised)
const SLOSH_LAND_PX = 3.6;   // wobble amplitude when liquid lands
const SLOSH_TAP_PX = 1.2;    // tiny jiggle on select
const WAVE_SPEED = 7.5;      // rad/s of the surface ripple
const bottleWave = [];       // per bottle { amp } — slosh amplitude, decays to 0
let wavePhase = 0;
let _lifeStop = null;

// Trace a filled region whose TOP edge is a meniscus curve + sine ripple.
function buildSurfacePath(ctx, x, w, yFlat, yBottom, amp, phase, men) {
  const steps = 16;
  ctx.beginPath();
  ctx.moveTo(x, yBottom);
  for (let s = 0; s <= steps; s++) {
    const n = s / steps;
    const edge = Math.pow(Math.abs(n - 0.5) * 2, 2); // 0 centre → 1 at glass
    const py = yFlat - Math.sin(n * Math.PI * 2 + phase) * amp - men * edge;
    ctx.lineTo(x + w * n, py);
  }
  ctx.lineTo(x + w, yBottom);
  ctx.closePath();
}

// Kick a bottle's surface so it sloshes, then settles. Runs the shared ticker
// only while something is moving (auto-stops when all settle). No-op if reduced.
function bumpSlosh(i, amp) {
  if (prefersReducedMotion()) return;
  const wv = bottleWave[i] || (bottleWave[i] = { amp: 0 });
  wv.amp = Math.max(wv.amp, amp);
  if (_lifeStop) return;
  _lifeStop = Ticker.add((dt) => {
    wavePhase += dt * WAVE_SPEED;
    let alive = false;
    for (let k = 0; k < state.bottles.length; k++) {
      const w2 = bottleWave[k];
      if (!w2 || w2.amp <= 0.12) { if (w2) w2.amp = 0; continue; }
      w2.amp = damp(w2.amp, 0, 6.5, dt);
      alive = true;
      if (pourVisual && (k === pourVisual.from || k === pourVisual.to)) continue;
      drawBottleLiquid(k);
    }
    if (!alive && _lifeStop) { _lifeStop(); _lifeStop = null; }
  });
}

/* ---------- Win feedback (see MOTION_SPEC.md §2.6) ---------- */
function isComplete(i) {
  const b = state.bottles[i] || [];
  return b.length === state.capacity && b.every((x) => x === b[0]);
}

// A finished bottle pops + flashes a sparkle ring (fires mid-level too).
function popBottle(i) {
  const el = bottleEls[i];
  if (!el || prefersReducedMotion()) return;
  el.animate(
    [
      { transform: "scale(1)" },
      { transform: "scale(1.13)" },
      { transform: "scale(0.97)" },
      { transform: "scale(1)" },
    ],
    { duration: 380, easing: "cubic-bezier(.34,1.56,.64,1)" }
  );
  const halo = el.querySelector(".bottleHalo");
  if (halo) {
    halo.animate(
      [
        { opacity: 0.85, transform: "scale(0.65)" },
        { opacity: 0, transform: "scale(1.5)" },
      ],
      { duration: 520, easing: "ease-out" }
    );
  }
  vibrate([6, 24, 6]);
}

// Level-complete: confetti burst from the solved bottles, then advance.
function celebrateWin(headline = "Solved!") {
  vibrate([12, 40, 12, 40, 18]);
  showToast(headline);

  let done = false;
  let stop = null;
  const advance = () => {
    if (done) return;
    done = true;
    if (stop) stop();
    fxClear();
    nextLevel();
  };

  if (prefersReducedMotion()) { setTimeout(advance, 450); return; }

  lockInput(1000);
  const parts = [];
  for (let i = 0; i < state.bottles.length; i++) {
    const b = state.bottles[i];
    const el = bottleEls[i];
    if (!b || !b.length || !el) continue;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height * 0.35;
    for (let k = 0; k < 14; k++) {
      const ang = -Math.PI / 2 + (Math.random() * 2 - 1) * 0.9;
      const sp = 3 + Math.random() * 6;
      parts.push({
        x: cx + (Math.random() * 2 - 1) * r.width * 0.3, y: cy,
        vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp - 2,
        r: 2 + Math.random() * 3, life: 46 + Math.random() * 24, max: 70,
        color: colorForIdx(b[(Math.random() * b.length) | 0]),
        rot: Math.random() * 6.28, vr: (Math.random() * 2 - 1) * 0.3,
      });
    }
  }

  const t0 = performance.now();
  stop = Ticker.add((dt, now) => {
    const ctx = fxCtx();
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (const p of parts) {
      p.vy += 0.22; p.x += p.vx; p.y += p.vy; p.life -= 1; p.rot += p.vr;
      ctx.globalAlpha = Math.max(0, p.life / p.max);
      ctx.save();
      ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.r, -p.r * 0.6, p.r * 2, p.r * 1.2);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    for (let k = parts.length - 1; k >= 0; k--) if (parts[k].life <= 0) parts.splice(k, 1);
    if (now - t0 > 780) advance();
  });
  // Safety net: guarantee advance even if rAF is throttled (tab backgrounded).
  setTimeout(advance, 1100);
}

function drawBottleLiquid(i) {
  const canvas = bottleCanvases[i];
  const bottleEl = bottleEls[i];
  if (!canvas || !bottleEl) return;

  const { w, h, dpr } = resizeCanvasToCSS(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.clearRect(0, 0, w, h);

  if (state.hiddenSegs[i]) return;

  const b = state.bottles[i] || [];
  const cap = state.capacity;

  // ---- Visual stack: integer cells (bottom→top) + an optional fractional top ----
  // Normally mirrors state; during a pour it interpolates so the source drains and
  // the destination rises smoothly. Sealed-unknown bottles always use the exact state.
  const isSU = !!state.sealedUnknown?.[i];
  let cells;
  let partialColor = null, partialFrac = 0;

  if (pourVisual && !isSU && i === pourVisual.from) {
    const visFill = Math.max(0, pourVisual.srcBase - pourVisual.amount * pourVisual.progress);
    const full = Math.floor(visFill + 1e-4);
    cells = b.slice(0, full);
    const f = visFill - full;
    if (f > 0.01 && full < b.length) { partialColor = b[full]; partialFrac = f; }
  } else if (pourVisual && !isSU && i === pourVisual.to) {
    const added = pourVisual.amount * pourVisual.progress;
    const full = Math.floor(added + 1e-4);
    cells = b.slice();
    for (let k = 0; k < full && cells.length < cap; k++) cells.push(pourVisual.colorIdx);
    const f = added - full;
    if (f > 0.01 && cells.length < cap) { partialColor = pourVisual.colorIdx; partialFrac = f; }
  } else {
    cells = b.slice(0, cap);
  }

  if (!cells.length && partialFrac <= 0) return;

  const chTop = cssVarPx(bottleEl, "--ch-top", 0) * dpr;
  const chSide = cssVarPx(bottleEl, "--ch-side", 0) * dpr;
  const chBottom = cssVarPx(bottleEl, "--ch-bottom", 0) * dpr;

  const innerX = chSide;
  const innerY = chTop;
  const innerW = Math.max(1, w - chSide * 2);
  const innerH = Math.max(1, h - chTop - chBottom);
  const cellH = innerH / cap;

  // Rule #3 (Sealed Unknown): revealDepthPct controls how many layers from the TOP are visible.
  const fillCount = b.length;
  const pct = Number.isFinite(state.revealDepthPct?.[i]) ? state.revealDepthPct[i] : 1;
  const visibleLayersFromTop = isSU
    ? Math.max(1, Math.min(cap, Math.ceil(Math.max(0, Math.min(1, pct)) * cap)))
    : cap;
  const visibleCount = Math.min(fillCount, visibleLayersFromTop);
  const hiddenBelow = isSU ? Math.max(0, fillCount - visibleCount) : 0;

  const surfAmp = (bottleWave[i]?.amp || 0) * dpr;
  const menPx = MENISCUS_PX * dpr;
  const phase = wavePhase + i * 0.7;

  // Draw a vertical RUN of liquid (heightCells tall, in cell units, starting at
  // stack index startS) as ONE fill. Coalescing same-colour cells into a single
  // run removes the antialiased seam that abutting per-cell fillRects leave, so
  // matching segments that touch read as one continuous body. Geometry is
  // unchanged — the run covers exactly the same pixels as its cells did.
  const drawRun = (startS, heightCells, idx, isTopMost) => {
    if (idx === null || idx === undefined) return;
    const isClouded = isSU && startS < hiddenBelow;
    let fill = colorForIdx(idx);
    if (isClouded) fill = "rgba(120,130,150,.55)";

    const runH = cellH * heightCells;
    const cellBottom = innerY + (innerH - startS * cellH);
    const yTop = cellBottom - runH;

    // Topmost run gets the meniscus curve + slosh; clip so fill/texture never
    // bleed above the (moving) liquid line.
    const wavy = isTopMost && !isClouded;
    const lift = wavy ? surfAmp + menPx + 2 : 0;

    ctx.save();
    if (wavy) {
      buildSurfacePath(ctx, innerX, innerW, yTop, cellBottom, surfAmp, phase, menPx);
      ctx.clip();
    }
    ctx.fillStyle = fill;
    ctx.fillRect(innerX, yTop - lift, innerW, runH + lift);

    if (isClouded) {
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = "rgba(10,14,22,.65)";
      ctx.fillRect(innerX, yTop, innerW, runH);
      ctx.globalAlpha = 1;
    }
    // Per-element material pattern (the disambiguator). Alpha is baked into the
    // tile, so draw at full alpha (fainter when clouded/sealed-unknown).
    const pat = getElementPattern(idx);
    if (pat) {
      ctx.globalAlpha = isClouded ? 0.12 : 1;
      ctx.fillStyle = pat;
      ctx.fillRect(innerX, yTop - lift, innerW, runH + lift);
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  };

  const nCells = cells.length;
  if (isSU) {
    // Sealed-unknown: clouding is decided per cell, so keep per-cell drawing.
    for (let s = 0; s < nCells; s++) {
      drawRun(s, 1, cells[s], partialFrac <= 0 && s === nCells - 1);
    }
    if (partialFrac > 0) drawRun(nCells, partialFrac, partialColor, true);
  } else {
    // Merge consecutive same-colour cells into one seamless run.
    let s = 0;
    while (s < nCells) {
      const runIdx = cells[s];
      let run = 1;
      while (s + run < nCells && cells[s + run] === runIdx) run++;
      const reachesTop = s + run === nCells;
      let heightCells = run;
      let isTopMost = reachesTop && partialFrac <= 0;
      // A rising fractional top of the same colour folds into this run seamlessly.
      if (reachesTop && partialFrac > 0 && partialColor === runIdx) {
        heightCells += partialFrac;
        isTopMost = true;
      }
      drawRun(s, heightCells, runIdx, isTopMost);
      s += run;
    }
    // Fractional top of a DIFFERENT colour than the cell below → its own run.
    if (partialFrac > 0 && (nCells === 0 || partialColor !== cells[nCells - 1])) {
      drawRun(nCells, partialFrac, partialColor, true);
    }
  }

  ctx.save();
  ctx.globalAlpha = 0.22;
  const g = ctx.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0, "rgba(255,255,255,.10)");
  g.addColorStop(0.5, "rgba(255,255,255,.02)");
  g.addColorStop(1, "rgba(0,0,0,.10)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();

  applyAlphaMask(ctx, bottleEl, w, h, dpr);
}

function redrawAllBottles() {
  for (let i = 0; i < state.bottles.length; i++) drawBottleLiquid(i);
}

function requestRedraw() {
  _canvasSizeEpoch++; // invalidate cached canvas dimensions — sizes may have changed
  if (rafResize) cancelAnimationFrame(rafResize);
  rafResize = requestAnimationFrame(() => {
    rafResize = 0;
    redrawAllBottles();
  });
}

window.addEventListener("resize", requestRedraw, { passive: true });
window.addEventListener("orientationchange", requestRedraw, { passive: true });
// ✅ iOS Safari: address bar / toolbar changes don't always trigger window.resize until interaction
if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", requestRedraw, { passive: true });
  window.visualViewport.addEventListener("scroll", requestRedraw, { passive: true });
}

// ✅ Force a redraw after first layout + after fonts settle
requestAnimationFrame(() => requestAnimationFrame(requestRedraw));
document.fonts?.ready?.then?.(() => requestRedraw());
setTimeout(requestRedraw, 80);

/* ---------------- Pour + win ---------------- */
let levelInvalid = 0;
let punishedThisLevel = false;

// Rule #2 telemetry: track keystone bottle fill progress (designated bottle only)
let lastKeystoneProgress = null;

/* ---------------- Quest progression: level-end + unlock beats ---------------- */
let pendingArchetypeReveal = null;

function levelEndContext(result) {
  const { bankPrimary } = inferBANK();
  return {
    result,
    level,
    thesisKey: currentThesisKey,
    elementsInPlay: [...new Set(currentElements)].filter(Boolean),
    pours: levelPours,
    bankVote: bankPrimary,
    trapLive: level >= STABILIZER_UNLOCK_LEVEL,
    cleanLevel: levelInvalid === 0,
    struggled: levelInvalid >= 6,
    sig: { moves: sig.moves, invalid: sig.invalid, undos: sig.undos, resets: sig.resets },
  };
}

// Records the level into the save; queues an archetype reveal only on a clean win.
// Returns the non-archetype unlocks (mastery / trial) for headline/toast.
function handleLevelEnd(result) {
  const ctx = levelEndContext(result);
  // Background: react to this result and warm the portrait he'll wear next.
  updateEarnedMood(ctx);
  const res = recordLevelEnd(ctx);
  const unlocks = res.unlocks || [];
  const arche = unlocks.find((u) => String(u.type).startsWith("archetype_"));
  if (arche && result === "win") pendingArchetypeReveal = arche;
  return unlocks.filter((u) => !String(u.type).startsWith("archetype_"));
}

function rankUnlock(u) {
  if (u.type === "thesis") return u.state === "survived" ? 5 : 4;
  if (u.type === "mastery") return 2;
  return 1;
}
function pickHeadlineUnlock(unlocks) {
  if (!unlocks || !unlocks.length) return null;
  return unlocks.slice().sort((a, b) => rankUnlock(b) - rankUnlock(a))[0];
}
function unlockLabel(u) {
  if (!u) return null;
  if (u.type === "mastery") return `Mastery — ${u.name}`;
  if (u.type === "thesis")
    return u.state === "survived" ? `Reaction survived — ${u.name}` : `Trial resolved — ${u.name}`;
  return null;
}

// The Naming Rite / archetype beat — the Guide names (or re-names, or exalts) your class.
function showArchetypeReveal(u) {
  const arch = ARCHETYPES[u.archetype];
  if (!arch) return;
  dmToken++;
  showDMOverlay();
  setSpeechTheme("dark");
  setDMAvatar({
    mood: u.type === "archetype_shift" ? "amused" : "impressed",
    seedKey: 4242,
  });
  const title =
    u.type === "archetype_shift" ? "You have changed."
    : u.type === "archetype_ascended" ? "You have ascended."
    : "I name you.";
  const body =
    u.type === "archetype_shift"
      ? `I have watched you become someone new.\n\nYou are ${arch.title} now — one of ${arch.essence}.\n\n${arch.trait.name}: ${arch.trait.blurb}`
      : u.type === "archetype_ascended"
      ? `You have walked this path far enough that it has become you.\n\n${arch.title}, ascended. ${arch.trait.name} runs deep now.`
      : `I have watched your hands long enough to know what you are.\n\nYou are ${arch.title} — one of ${arch.essence}.\n\nCarry this: ${arch.trait.name}. ${arch.trait.blurb}`;
  setDMSpeech({ title, body, small: "Your nature is set — though it can still change." });
  vibrate([10, 40, 10, 40, 20]);
}

function flushPendingArchetypeReveal() {
  if (!pendingArchetypeReveal) return;
  const reveal = pendingArchetypeReveal;
  pendingArchetypeReveal = null;
  setTimeout(() => showArchetypeReveal(reveal), 450);
  return true;
}

/* ---------------- Milestone win reaction ----------------
   Option (a): MA appears in person only on milestone wins, wearing the mood he
   earned from how you played. Between milestones his mood still updates in the
   background (see updateEarnedMood) and shows on the rail — so he's reacting
   continuously without interrupting every solve. */

const MILESTONE_WIN_EVERY = 5; // levels 5, 10, 15, … (chapter ends handle their own beat)

function isMilestoneWin(lvl) {
  return lvl > 0 && lvl % MILESTONE_WIN_EVERY === 0;
}

const MILESTONE_LINES = {
  proud:      { title: "Flawless.", body: "Not one wasted pour.\n\nI've watched a hundred hands shake at that vessel. Yours didn't.", small: "The Guide is proud." },
  impressed:  { title: "Clean work.", body: "You saw the shape of it before you touched it.\n\nThat's the difference between stirring and knowing.", small: "The Guide is impressed." },
  satisfied:  { title: "Adequate.", body: "The vessels are balanced. The method was… let us call it improvised.\n\nBut balance is balance.", small: "The Guide is satisfied." },
  amused:     { title: "You survived it.", body: "That was less a ritual than a brawl.\n\nAnd yet — the glass holds. Somehow.", small: "The Guide is amused." },
};

// Show MA reacting to a milestone win. Returns true if a beat was shown.
function showMilestoneWinBeat() {
  const { mood, frame } = getEarnedMood();
  const line = MILESTONE_LINES[mood] || MILESTONE_LINES.satisfied;

  dmToken++;
  showDMOverlay();
  setSpeechTheme("dark");
  // Portrait was preloaded when the mood was earned → instant, no pop-in.
  setDMAvatar({ mood, frame });
  setDMSpeech({ title: line.title, body: line.body, small: line.small });
  return true;
}

/* ---------------- Chapters (narrative beats) ---------------- */
// If this level crosses into a new chapter, update the save and return the
// chapter; else null. (Chapter I on level 1 matches the default, so no beat.)
function enteringNewChapter() {
  const ch = chapterForLevel(level);
  const save = getSave();
  if (save.chapters.currentId === ch.id) return null;
  patchSave((s) => {
    s.chapters.currentId = ch.id;
    if (!s.chapters.reached.includes(ch.id)) s.chapters.reached.push(ch.id);
  });
  return ch;
}

// Full-screen title card, then the Guide's monologue for the new chapter.
function showChapterBeat(ch) {
  const openMonologue = () => {
    const arch = getArchetype();
    const mono = localChapterMonologue({
      chapter: ch,
      archetypeTitle: arch.identity?.title || null,
      memory: selectMemoriesForDM(arch.current),
    });
    dmToken++;
    showDMOverlay();
    setSpeechTheme("dark");
    setDMAvatar({ mood: "encouraging", seedKey: 8080 });
    setDMSpeech({ title: mono.title, body: mono.body, small: "A new chapter." });
  };

  if (!chapterCard) { openMonologue(); return; }

  const reduced = prefersReducedMotion();
  chapterCardId.textContent = ch.id;
  chapterCardTitle.textContent = ch.title;
  chapterCardEpigraph.textContent = ch.epigraph || "";
  requestAnimationFrame(() => chapterCard.classList.add("show"));
  chapterCard.setAttribute("aria-hidden", "false");
  if (!reduced) vibrate([8, 30, 8]);

  setTimeout(() => {
    chapterCard.classList.remove("show");
    chapterCard.setAttribute("aria-hidden", "true");
    setTimeout(openMonologue, reduced ? 160 : 520);
  }, reduced ? 2200 : 5200);
}

function applyPourState(from, to) {
  pushUndoSnapshot();
  playSFX(SFX.bottlePour);

  const a = state.bottles[from],
    b = state.bottles[to];
  const run = topRunCount(a);
  const space = state.capacity - b.length;
  const amount = Math.min(run, space);

  // Codex: tally which element was poured, and how much, this level.
  const movedSym = currentElements[topColor(a)];
  if (movedSym && amount > 0) levelPours[movedSym] = (levelPours[movedSym] || 0) + amount;

  // telemetry: pour execute (movedCount known here)
  pushTelemetry({
    eventType: "pour_execute",
    level: level,
    moveIndex: levelMoveIndex,
    from,
    to,
    movedCount: amount,
    fromType: bottleTypeForTelemetry(from),
    toType: bottleTypeForTelemetry(to),
    lockedFrom: !!state.locked?.[from],
    lockedTo: !!state.locked?.[to],
  });


  for (let i = 0; i < amount; i++) b.push(a.pop());

  // Rule #3 (Sealed Unknown): each removed top segment reveals one deeper segment.
  if (amount > 0 && state.sealedUnknown?.[from]) {
    const step = 1 / Math.max(1, state.capacity);
    const cur = Number.isFinite(state.revealDepthPct?.[from])
      ? state.revealDepthPct[from]
      : 1;
    state.revealDepthPct[from] = Math.min(1, cur + step * amount);

    // telemetry: unknown reveal (Rule #3)
    const nextReveal = state.revealDepthPct[from];
    if (nextReveal > cur + 1e-6) {
    // If emptied, stop showing as partially revealed.
    if (!state.bottles[from]?.length) state.revealDepthPct[from] = 1;
  }

  }
  sig.moves++;
  syncInfoPanel();

  levelMoveIndex++;
  markTouched(from);
  markTouched(to);
  tickInstabilityAfterValidMove();

  checkStabilizerUnlock();

  // Rule #2: keystone unlock gate
  checkKeystoneUnlock();

  // Soft-deadlock tracking (after a valid move updates state)
  recordSoftDeadlockStep();

  // telemetry: keystone progress (designated bottle only)
  try {
    const ks = state.keystone;
    const bi = ks?.bottleIndex;
    const target = ks?.idx;
    if (bi !== null && bi !== undefined && Number.isInteger(bi) && target !== null && target !== undefined) {
      const b = state.bottles[bi] || [];
      const count = b.reduce((n,x)=> n + (x===target), 0);
      if (lastKeystoneProgress === null) lastKeystoneProgress = count;
      if (count !== lastKeystoneProgress) {
        pushTelemetry({
          eventType: "keystone_progress",
          level: level,
          moveIndex: levelMoveIndex,
          bottleIndex: bi,
          elementSym: ks.sym,
          countInBottle: count,
          delta: count - lastKeystoneProgress,
        });
        lastKeystoneProgress = count;
      }
    }
  } catch {}

  if (isSolved()) {

    pushTelemetry({
      eventType: "level_end",
      level: level,
      moveIndex: levelMoveIndex,
      result: "win",
      moves: sig.moves,
      invalid: sig.invalid,
      undos: sig.undos,
    });
    const winUnlocks = handleLevelEnd("win");
    const headline = unlockLabel(pickHeadlineUnlock(winUnlocks)) || "Solved!";
    celebrateWin(headline);
    return true;
  }

  render();
  redrawAllBottles();

  if (typeof to === "number" && isComplete(to)) popBottle(to);

  const softDead = isSoftDeadlocked();
  if (!isSolved() && (!hasAnyPlayableMove() || softDead)) {

    pushTelemetry({
      eventType: "level_end",
      level: level,
      moveIndex: levelMoveIndex,
      result: softDead ? "soft_deadlock" : "deadlock",
      moves: sig.moves,
      invalid: sig.invalid,
      undos: sig.undos,
    });
    const deadUnlocks = handleLevelEnd(softDead ? "soft_deadlock" : "deadlock");
    const topDead = pickHeadlineUnlock(deadUnlocks);
    if (topDead) showToast(unlockLabel(topDead));
    showOutOfMovesDM();
  }

  return true;
}

function invalidWiggle(i) {
  const el = bottleEls[i];
  if (!el) return;
  playSFX(SFX.invalidClink);
  el.classList.remove("wiggle");
  void el.offsetWidth;
  el.classList.add("wiggle");
  setTimeout(() => el.classList.remove("wiggle"), 380);
}

function mixPose(p, q, k) {
  return { x: lerp(p.x, q.x, k), y: lerp(p.y, q.y, k), r: lerp(p.r, q.r, k) };
}

// Classic tilt-pour: the source leans its lip over the target, a liquid stream
// arcs across while both levels move in real time, then it lands and settles.
async function animateTransferThenPour(from, to) {
  const aEl = bottleEls[from];
  const bEl = bottleEls[to];
  if (!aEl || !bEl) return applyPourState(from, to);

  // What moves + its colour, from logical state BEFORE we commit anything.
  const src = state.bottles[from];
  const amount = Math.min(topRunCount(src), state.capacity - state.bottles[to].length);
  if (amount <= 0) return applyPourState(from, to);
  const colorIdx = src[src.length - 1];
  const color = colorForIdx(colorIdx);

  if (prefersReducedMotion()) return applyPourState(from, to); // instant commit

  lockInput(POUR_TOTAL_MS + INPUT_LOCK_PADDING_MS);

  const a = aEl.getBoundingClientRect();
  const b = bEl.getBoundingClientRect();
  const cx = a.left + a.width * 0.5;
  const cy = a.top + a.height * 0.5;
  const dir = b.left + b.width * 0.5 >= cx ? 1 : -1;

  const REST = { x: 0, y: 0, r: 0 };
  const WIND = { x: 0, y: -a.height * 0.06, r: -dir * 5 }; // anticipation wind-up
  const POUR = {
    x: b.left + b.width * 0.5 - cx - dir * (a.width * 0.5),
    y: b.top - cy - a.height * 0.5,
    r: dir * POUR_TILT_DEG,
  };
  const mouthX = b.left + b.width * 0.5;
  // Destination liquid surface (screen CSS px). The stream targets THIS — not a
  // fixed point near the rim — so it reaches down into the bottle and shortens
  // as the rising level comes up to meet the falling liquid. This matches, to
  // the pixel, where drawBottleLiquid() paints the top of the liquid.
  const dstChTop = cssVarPx(bEl, "--ch-top", 0);
  const dstChBottom = cssVarPx(bEl, "--ch-bottom", 0);
  const dstChamberBottom = b.top + b.height - dstChBottom;
  const dstCellH = (b.height - dstChTop - dstChBottom) / state.capacity;
  const dstBaseFill = state.bottles[to].length;
  const surfaceYAt = (pr) => dstChamberBottom - (dstBaseFill + amount * pr) * dstCellH;

  pourVisual = {
    from, to, colorIdx, amount,
    srcBase: src.length, dstBase: state.bottles[to].length, progress: 0,
  };

  const prevZ = aEl.style.zIndex;
  aEl.style.transition = "none";
  aEl.style.zIndex = "44";
  aEl.style.willChange = "transform";

  const poseAt = (t) => {
    if (t < 0.12) return mixPose(REST, WIND, easeOutQuart(t / 0.12));
    if (t < POUR_FLOW_START)
      return mixPose(WIND, POUR, easeOutQuart((t - 0.12) / (POUR_FLOW_START - 0.12)));
    if (t < POUR_FLOW_END) return POUR;
    return mixPose(POUR, REST, easeInOutQuart((t - POUR_FLOW_END) / (1 - POUR_FLOW_END)));
  };

  const drops = [];
  let dropClock = 0, landed = false;

  await new Promise((resolve) => {
    let stopped = false;
    const done = () => { if (!stopped) { stopped = true; resolve(); } };
    const t0 = performance.now();
    const frame = (now) => {
      if (stopped) return;
      const t = clamp01((now - t0) / POUR_TOTAL_MS);

      const p = poseAt(t);
      aEl.style.transform = `translate(${p.x}px, ${p.y}px) rotate(${p.r}deg)`;

      let prog = 0;
      if (t >= POUR_FLOW_START && t < POUR_FLOW_END)
        prog = clamp01((t - POUR_FLOW_START) / (POUR_FLOW_END - POUR_FLOW_START));
      else if (t >= POUR_FLOW_END) prog = 1;
      pourVisual.progress = prog;
      drawBottleLiquid(from);
      drawBottleLiquid(to);

      // Where the falling liquid meets the rising pool inside the destination.
      const surfaceY = surfaceYAt(prog);

      // Lip = top-centre of the tilted source, in screen space.
      const rad = (p.r * Math.PI) / 180;
      const lipX = cx + p.x + a.height * 0.5 * Math.sin(rad);
      const lipY = cy + p.y - a.height * 0.5 * Math.cos(rad);

      const ctx = fxCtx();
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

      const flowing = t >= POUR_FLOW_START - 0.04 && t <= POUR_FLOW_END + 0.02;
      if (flowing) {
        const fade = Math.min(
          clamp01((t - (POUR_FLOW_START - 0.04)) / 0.06),
          clamp01((POUR_FLOW_END + 0.02 - t) / 0.06)
        );
        drawStream(ctx, lipX, lipY, mouthX, surfaceY, color, fade);
        if (prog > 0.02 && prog < 0.98 && ++dropClock % 3 === 0) {
          drops.push({
            x: mouthX + (Math.random() * 2 - 1) * b.width * 0.16, y: surfaceY,
            vx: (Math.random() * 2 - 1) * 0.8, vy: -(1 + Math.random() * 1.4),
            r: 1.4 + Math.random() * 1.8, life: 26 + Math.random() * 12, max: 38,
          });
        }
      }

      if (!landed && t >= POUR_FLOW_END) {
        landed = true;
        for (let k = 0; k < 6; k++) {
          const sp = 1.4 + Math.random() * 2.2;
          drops.push({
            x: mouthX + (Math.random() * 2 - 1) * b.width * 0.2, y: surfaceY,
            vx: (Math.random() * 2 - 1) * sp, vy: -(1 + Math.random() * 2),
            r: 1.4 + Math.random() * 2, life: 22 + Math.random() * 12, max: 34,
          });
        }
        bEl.style.transformOrigin = "50% 100%";
        bEl.animate(
          [
            { transform: "scaleY(1) scaleX(1)" },
            { transform: "scaleY(1.08) scaleX(0.97)" },
            { transform: "scaleY(0.96) scaleX(1.02)" },
            { transform: "scaleY(1) scaleX(1)" },
          ],
          { duration: 300, easing: "ease-out" }
        );
        vibrate(9);
      }

      for (const d of drops) {
        d.vy += 0.35; d.x += d.vx; d.y += d.vy; d.life -= 1;
        ctx.globalAlpha = Math.max(0, d.life / d.max);
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      for (let k = drops.length - 1; k >= 0; k--) if (drops[k].life <= 0) drops.splice(k, 1);

      if (t < 1) requestAnimationFrame(frame);
      else done();
    };
    requestAnimationFrame(frame);
    setTimeout(done, POUR_TOTAL_MS + 500); // safety net if rAF is throttled (tab hidden)
  });

  pourVisual = null;
  fxClear();
  aEl.style.transform = "";
  aEl.style.transition = "";
  aEl.style.zIndex = prevZ || "";
  aEl.style.willChange = "";

  applyPourState(from, to);
  bumpSlosh(to, SLOSH_LAND_PX); // destination liquid settles with a wobble
}

/* ---------------- Render bottles ---------------- */

// Toggle per-bottle state classes. Used both when building fresh elements and
// when syncing existing ones (so CSS lift/glow transitions can actually run).
function setBottleStateClasses(el, i) {
  if (!el) return;
  el.classList.toggle("selected", state.selected === i);
  el.classList.toggle("locked", !!state.locked[i]);
  el.classList.toggle("hiddenSegs", !!state.hiddenSegs[i]);
  el.classList.toggle("sealedUnknown", !!state.sealedUnknown?.[i]);
  el.classList.toggle("partiallyRevealed", (state.revealDepthPct?.[i] ?? 1) < 1);
  el.classList.toggle(
    "keystoneTarget",
    state.keystone?.bottleIndex === i && !state.keystone?.unlocked
  );
  const stg = instabilityStage[i] || 0;
  el.classList.toggle("unstable1", stg === 1);
  el.classList.toggle("unstable2", stg === 2);
  el.classList.toggle("unstable3", stg >= 3);
}

// Re-sync state classes on the EXISTING bottle elements without a DOM teardown,
// so selection lift/glow animates instead of snapping. Cheaper than render() too.
function syncBottleClasses() {
  for (let i = 0; i < bottleEls.length; i++) setBottleStateClasses(bottleEls[i], i);
}

// Set by startLevel so the staggered entrance only plays on a fresh level load,
// not on every mid-level re-render (pour result, undo, modifier apply, …).
let pendingEntrance = false;

function render() {
  grid.innerHTML = "";
  bottleEls.length = 0;
  bottleCanvases.length = 0;
  bottleTiltRad.length = 0;

  for (let i = 0; i < state.bottles.length; i++) {
    const bottle = document.createElement("button");
    bottle.className = "bottle";
    bottle.type = "button";

    bottleEls[i] = bottle;
    bottleTiltRad[i] = 0;

    setBottleStateClasses(bottle, i);

    bottle.addEventListener("pointerdown", () => bottle.classList.add("pressed"));
    const clearPressed = () => bottle.classList.remove("pressed");
    bottle.addEventListener("pointerup", clearPressed);
    bottle.addEventListener("pointercancel", clearPressed);
    bottle.addEventListener("pointerleave", clearPressed);

    bottle.addEventListener("pointerup", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      handleBottleTap(i);
    });

    const canvas = document.createElement("canvas");
    canvas.className = "liquidCanvas";
    canvas.setAttribute("aria-hidden", "true");
    bottleCanvases[i] = canvas;

    const halo = document.createElement("div");
    halo.className = "bottleHalo";
    halo.setAttribute("aria-hidden", "true");

    bottle.appendChild(canvas);
    bottle.appendChild(halo);

    grid.appendChild(bottle);
  }

  // Staggered pop-in on a fresh level (WAAPI so it never fights the liquid canvas).
  if (pendingEntrance && !prefersReducedMotion()) {
    for (let i = 0; i < bottleEls.length; i++) {
      bottleEls[i].animate(
        [
          { opacity: 0, transform: "translateY(16px) scale(.9)" },
          { opacity: 1, transform: "translateY(0) scale(1)" },
        ],
        {
          duration: 420,
          delay: i * 45,
          easing: "cubic-bezier(.34, 1.56, .64, 1)",
          fill: "backwards",
        }
      );
    }
  }
  pendingEntrance = false;
  // No redraw here: every render() caller calls redrawAllBottles() synchronously
  // right after, so a second rAF pass would just draw every bottle twice.
}

/* ---------------- Input ---------------- */
function handleBottleTap(i) {
  if (modOverlayOpen) return;
  if (introIsActive()) return;
  if (deadlockActive) return;
  if (inputLocked) return;


  // telemetry: bottle select
  pushTelemetry({
    eventType: "bottle_select",
    level: level,
    moveIndex: levelMoveIndex,
    bottleIndex: i,
    bottleType: bottleTypeForTelemetry(i),
    revealDepthPct: Number.isFinite(state.revealDepthPct?.[i]) ? state.revealDepthPct[i] : 1,
    isKeystone: state.keystone?.bottleIndex === i && !state.keystone?.unlocked,
  });

  if (modState.targeting === "DECOHERENCE_KEY") {
    if (!state.locked[i]) {
      showToast("Tap a LOCKED bottle to revoke its seal.");
      invalidWiggle(i);
      return;
    }
    if (!spendUse("DECOHERENCE_KEY")) {
      modState.targeting = null;
      renderModifiers();
      showToast("Decoherence Key is spent.");
      return;
    }
    // Rule #2: Decoherence uncorks ALL corked bottles on this level
    
    pushTelemetry({
      eventType: "deco_key_use",
      level: level,
      moveIndex: levelMoveIndex,
    });
uncorkAllCorkedBottles("deco");
    modState.targeting = null;
    renderModifiers();
    maOneLiner(MODIFIERS.DECOHERENCE_KEY.maLine);
    return;
  }

  const now = performance.now();
  if (sig.lastMoveAt) sig.moveTimes.push(now - sig.lastMoveAt);
  sig.lastMoveAt = now;

  if (state.selected < 0) {
    state.selected = i;
    syncBottleClasses();
    bumpSlosh(i, SLOSH_TAP_PX);
    return;
  }

  if (state.selected === i) {
    state.selected = -1;
    syncBottleClasses();
    return;
  }

  const from = state.selected;
  const to = i;

  state.selected = -1;
  syncBottleClasses();

  // telemetry: pour attempt (player)
  const _pourInfo = canPourInfo(from, to);
  pushTelemetry({
    eventType: "pour_attempt",
    level: level,
    moveIndex: levelMoveIndex,
    from,
    to,
    legal: _pourInfo.legal,
    blockedBy: _pourInfo.blockedBy,
    fromType: bottleTypeForTelemetry(from),
    toType: bottleTypeForTelemetry(to),
    lockedFrom: !!state.locked?.[from],
    lockedTo: !!state.locked?.[to],
  });

  if (!canPour(from, to)) {
    sig.invalid++;
    levelInvalid++;
    syncInfoPanel();

    invalidWiggle(from);
    invalidWiggle(to);

    if (!punishedThisLevel && levelInvalid >= INVALID_POUR_PUNISH_THRESHOLD) {
      punishedThisLevel = true;
      const a = state.bottles[from] || [];
      const ci = a.length ? topColor(a) : null;
      const sym = ci !== null && ci !== undefined ? currentElements[ci] : null;
      const el = sym ? ELEMENTS[sym] : null;
      const punishTag = el?.punishes || "sloppiness";
      showToast(`${el?.symbol || sym || "??"} punishes: ${punishTag}`);
      pushSinTag(punishTag);
    } else {
      showToast("Invalid pour");
    }
    return;
  }

  animateTransferThenPour(from, to);
}

/* ---------------- Level flow ---------------- */
function startLevel() {
  deadlockActive = false;
  punishedThisLevel = false;
  levelInvalid = 0;
  lastKeystoneProgress = null;
  levelPours = {};
  levelCollapsed = false;

  resetModifiersForLevel();

  const recipe = buildLocalRecipe();
  applyElementPalette(recipe);
  renderThesisBar(currentThesisKey);

  generateBottlesFromRecipe(recipe);

  resetSoftDeadlock();
  recordSoftDeadlockStep();


  // telemetry: level start
  pushTelemetry({
    eventType: "level_start",
    level: level,
    capacity: state.capacity,
    corkedCount: (recipe.corkedBottles ?? recipe.lockedBottles ?? 0),
    sealedUnknownCount: (recipe.sealedUnknownBottles ?? 0),
    keystoneElementSym: recipe.keystoneElementSym ?? null,
    keystoneBottleIndex: recipe.keystoneBottleIndex ?? null,
  });


  initInstabilityForLevel();

  pendingEntrance = true;
  render();
  syncInfoPanel();
  redrawAllBottles();

  // Refresh the rail every level so the BANK letter and MA's mood cue stay
  // current between his appearances (previously only updated on DM/fail events).
  setBankRail(inferBANK().bankPrimary);

  // One beat per level transition, in priority order:
  // Naming Rite → Chapter → scheduled DM → milestone win reaction.
  // enteringNewChapter() updates the save even when its card is preempted.
  const newChapter = enteringNewChapter();
  const milestone = isMilestoneWin(level - 1); // the level we just cleared
  if (flushPendingArchetypeReveal()) {
    // Naming Rite is showing this level.
  } else if (newChapter) {
    showChapterBeat(newChapter);
  } else if (isDMLevel(level)) {
    runDMIfAvailable();
  } else if (milestone) {
    showMilestoneWinBeat();
  }
}

function nextLevel() {
  level++;
  questId++;
  persistProgress();
  startLevel();
}

/* ---------------- Settings / Glossary / BANK ---------------- */
devBtn.addEventListener("click", () => {
  syncInfoPanel();
  settings.showModal();
});
glossaryBtn.addEventListener("click", () => {
  renderGlossary();
  glossary.showModal();
});

chronicleBtn?.addEventListener("click", (e) => {
  e.preventDefault();
  try { settings?.close?.(); } catch {}
  renderChronicle();
  chronicleEl?.showModal();
});

bankRail.addEventListener("click", () => {
  const expanded = bankRail.classList.toggle("expanded");
  bankExpanded.setAttribute("aria-hidden", expanded ? "false" : "true");
});

/* ---------------- DM close: ALWAYS WORKS ---------------- */
dmClose.addEventListener("click", () => {
  dmToken++;
  hideDMOverlay();

  if (introIsActive()) {
    localStorage.setItem(INTRO_SEEN_KEY, "1");
    localStorage.setItem(NAME_PROMPTED_KEY, "1");
    setPlayerName(DEFAULT_PLAYER_NAME);
    introStep = 0;
    syncInfoPanel();
    return;
  }

  if (deadlockActive) {
    deadlockActive = false;
    sig.resets++;
    startLevel();
  }
});

/* ---------------- Factory reset (Settings) ---------------- */
function factoryResetGame() {
  const ok = confirm(
    "Factory Reset will erase ALL progress, name, and history.\n\nProceed?"
  );
  if (!ok) return;

  try {
    dmToken++;
    showDMOverlay();
    setSpeechTheme("dark");
    setDMAvatar({ mood: "satisfied", seedKey: 7777 });
    setDMSpeech({
      title: "Factory Reset",
      body: `Good.

Burn it down.
We begin again — clean glass, clean ritual.

Try not to disappoint me twice.`,
      small: "Resetting…",
    });
  } catch {}

  setTimeout(() => {
    localStorage.removeItem(PLAYER_NAME_KEY);
    localStorage.removeItem(INTRO_SEEN_KEY);
    localStorage.removeItem(NAME_PROMPTED_KEY);
    localStorage.removeItem(RUN_SEED_KEY);
    localStorage.removeItem(DM_COUNT_KEY);
    localStorage.removeItem(NEXT_DM_KEY);
    localStorage.removeItem(SIN_QUEUE_KEY);
    localStorage.removeItem(SPEECH_THEME_KEY);
    localStorage.removeItem(API_BASE_KEY);
    resetSave(); // wipe the persistent quest save (progress, archetype, codex, chronicle, chapters)
    location.reload();
  }, 650);
}

factoryResetBtn?.addEventListener("click", factoryResetGame);

retryLevelBtn?.addEventListener("click", () => {
  try {
    settings?.close?.();
  } catch {}
  sig.resets++;
  deadlockActive = false;
  introStep = 0;
  startLevel();
});

/* ---------------- Boot ---------------- */
function boot() {
  setSpeechTheme(getSpeechTheme());
  persistProgress();
  syncInfoPanel();

  startLevel();

  setTimeout(() => {
    const seen = localStorage.getItem(INTRO_SEEN_KEY) === "1";
    if (!seen) runFirstLoadIntro();
  }, 0);
}

boot();