// src/game/progression.js
// The quest brain (QUEST_SPEC.md §2-§6): consumes end-of-level context + the save,
// updates the Codex / Archetype / Chronicle / Chapters, and returns "unlock" events
// the UI celebrates. The puzzle engine never calls into rules here — this only reads.

import { getSave, patchSave } from "./save.js";
import { ELEMENTS, THESES } from "../../element_schema.js";

/* ============================ tunables ============================ */
const MASTER_POURS = 12;         // pours of an element before it's "mastered"
const NAME_MIN_VOTES = 6;        // level-ends before the Guide will name your class
const NAME_MARGIN = 1.4;         // leader must beat runner-up by this ratio to be named
const SENSE_MIN_VOTES = 3;       // level-ends before the Guide "senses" your nature
const ASCEND_MIN_COUNT = 12;     // leader votes for Ascended tier
const CHRONICLE_MAX = 24;

/* ============================ archetypes ============================ */
export const ARCHETYPES = {
  B: { key: "B", title: "The Architect", essence: "structure, patience, planning",
       trait: { id: "builders_patience", name: "Builder's Patience",
                blurb: "Unstable vessels hold longer — instability advances slower." } },
  A: { key: "A", title: "The Vanguard", essence: "speed, momentum, decisiveness",
       trait: { id: "momentum", name: "Momentum",
                blurb: "+1 Temporal Retraction each trial." } },
  N: { key: "N", title: "The Warden", essence: "protection, steadiness, care",
       trait: { id: "steady_hand", name: "Steady Hand",
                blurb: "+1 Equilibrium Vessel each trial." } },
  K: { key: "K", title: "The Seer", essence: "analysis, information, mastery",
       trait: { id: "insight", name: "Insight",
                blurb: "+1 Decoherence Key each trial." } },
};
const BANK_KEYS = ["B", "A", "N", "K"];

/* ============================ chapters ============================ */
export const CHAPTERS = [
  { id: "I",   from: 1,  to: 5,  title: "The First Vessels",   theme: "learning the pour",
    epigraph: "Every alchemist begins with an empty glass and a steady hand." },
  { id: "II",  from: 6,  to: 10, title: "The Weight of Color",  theme: "elements gain meaning",
    epigraph: "Color is not decoration. Each one teaches. Each one punishes." },
  { id: "III", from: 11, to: 15, title: "The Unstable Reaches", theme: "the reactions awaken",
    epigraph: "Here, what you neglect learns to turn on you." },
  { id: "IV",  from: 16, to: 20, title: "The Sealed Doors",     theme: "sealed vessels and keystones",
    epigraph: "Some doors do not open for force. Only for the right key." },
  { id: "V",   from: 21, to: 25, title: "The Reaction",         theme: "illegal reactions in force",
    epigraph: "The forbidden pairings are awake now. Respect them, or fail them." },
  { id: "VI",  from: 26, to: 30, title: "The Long Ascent",      theme: "the discipline of mastery",
    epigraph: "No new tricks remain. Only whether you have truly learned." },
];
const ROMAN = ["I","II","III","IV","V","VI","VII","VIII","IX","X","XI","XII"];

export function chapterForLevel(lvl) {
  const found = CHAPTERS.find((c) => lvl >= c.from && lvl <= c.to);
  if (found) return found;
  // Beyond the authored chapters: procedural "Deepening" strata, no summit.
  const stratum = Math.floor((lvl - 31) / 5) + 1;
  return {
    id: `D${stratum}`,
    title: `The Deepening — Stratum ${ROMAN[stratum - 1] || stratum}`,
    theme: "the descent has no floor",
    from: 31 + (stratum - 1) * 5, to: 30 + stratum * 5,
    deepening: true,
  };
}

/* ============================ helpers ============================ */
function ensureEl(cx, sym) {
  return cx.elements[sym] || (cx.elements[sym] = { seen: 0, poured: 0, mastered: false, masteredAtLevel: 0 });
}
function ensureThesis(cx, key) {
  return cx.theses[key] || (cx.theses[key] = { encountered: 0, solved: 0, trapSurvived: 0, state: "locked" });
}
function leader(counts) {
  const sorted = BANK_KEYS.map((k) => [k, counts[k] || 0]).sort((a, b) => b[1] - a[1]);
  const [topK, topV] = sorted[0];
  const second = sorted[1][1];
  const margin = second > 0 ? topV / second : (topV > 0 ? Infinity : 1);
  const total = BANK_KEYS.reduce((s, k) => s + (counts[k] || 0), 0);
  return { topK, topV, second, margin, total };
}

/* ============================ main: end of level ============================ */
// ctx: { result:"win"|"deadlock"|"soft_deadlock", level, thesisKey, elementsInPlay:[sym],
//        pours:{sym:count}, bankVote:"B"|"A"|"N"|"K", trapLive:bool, collapsed:bool, sig:{...} }
// returns { unlocks:[...], chronicle:[...] } for the caller to celebrate.
export function recordLevelEnd(ctx) {
  const unlocks = [];
  const newChronicle = [];

  patchSave((s) => {
    const cx = s.codex;

    /* ---- Codex: elements ---- */
    for (const sym of ctx.elementsInPlay || []) {
      if (!ELEMENTS[sym]) continue;
      ensureEl(cx, sym).seen += 1;
    }
    for (const [sym, n] of Object.entries(ctx.pours || {})) {
      if (!ELEMENTS[sym] || !n) continue;
      const e = ensureEl(cx, sym);
      e.poured += n;
      if (!e.mastered && e.poured >= MASTER_POURS) {
        e.mastered = true;
        e.masteredAtLevel = ctx.level;
        unlocks.push({ type: "mastery", sym, name: ELEMENTS[sym]?.name || sym });
      }
    }

    /* ---- Codex: trials (theses) + lessons ---- */
    if (ctx.thesisKey && THESES[ctx.thesisKey]) {
      const t = ensureThesis(cx, ctx.thesisKey);
      const def = THESES[ctx.thesisKey];
      t.encountered += 1;
      if (t.state === "locked") t.state = "encountered";
      if (ctx.result === "win") {
        const firstSolve = t.solved === 0;
        t.solved += 1;
        if (t.state !== "survived") t.state = "solved";
        if (def.default_teaching) cx.lessons[def.default_teaching] = (cx.lessons[def.default_teaching] || 0) + 1;
        if (firstSolve) {
          unlocks.push({ type: "thesis", key: ctx.thesisKey, state: "solved", name: def.name });
          newChronicle.push(mkDeed(s, ctx, "first_thesis", `resolved ${def.name} for the first time`));
        }
        if (ctx.trapLive) {
          const firstSurvive = t.trapSurvived === 0;
          t.trapSurvived += 1;
          t.state = "survived";
          if (firstSurvive) {
            unlocks.push({ type: "thesis", key: ctx.thesisKey, state: "survived", name: def.name });
            newChronicle.push(mkDeed(s, ctx, "trap_survived",
              `survived the ${def.illegal_rule?.result || "illegal"} reaction`));
          }
        }
      }
    }

    /* ---- Archetype accrual + reveal ladder ---- */
    if (ctx.bankVote && s.archetype.counts[ctx.bankVote] != null) {
      s.archetype.counts[ctx.bankVote] += 1;
    }
    const lead = leader(s.archetype.counts);
    const arch = s.archetype;
    const prevTier = arch.tier;
    const wasNamed = arch.named;    // gate on the NAMED flag, not `current` (Sensed sets `current` early)
    const prevKey = arch.current;

    if (lead.total >= NAME_MIN_VOTES && lead.margin >= NAME_MARGIN) {
      // Named (or re-named on a shift)
      const shifted = wasNamed && prevKey && prevKey !== lead.topK;
      arch.current = lead.topK;
      arch.confidence = Math.min(0.95, 0.4 + (lead.margin - 1) * 0.3);
      arch.named = true;
      arch.tier = lead.topV >= ASCEND_MIN_COUNT || (prevTier === 3 && !shifted) ? 3 : 2;
      const trait = ARCHETYPES[lead.topK].trait.id;
      if (!arch.traits.includes(trait)) arch.traits = [trait]; // one signature trait, follows your class
      if (!wasNamed || shifted) {
        unlocks.push({ type: shifted ? "archetype_shift" : "archetype_named", archetype: lead.topK, shiftedFrom: shifted ? prevKey : null });
        newChronicle.push(mkDeed(s, ctx, shifted ? "archetype_shift" : "archetype_named",
          shifted ? `became ${ARCHETYPES[lead.topK].title}` : `earned the name ${ARCHETYPES[lead.topK].title}`));
      } else if (arch.tier === 3 && prevTier < 3) {
        unlocks.push({ type: "archetype_ascended", archetype: lead.topK });
      }
    } else if (lead.total >= SENSE_MIN_VOTES && arch.tier < 1) {
      arch.tier = 1; // Sensed — the Guide begins to read you
      arch.current = lead.topK;
    }

    /* ---- Chronicle: clean streak & rage ---- */
    if (ctx.result === "win") {
      if (ctx.cleanLevel) {
        s.progress.cleanStreak = (s.progress.cleanStreak || 0) + 1;
        if (s.progress.cleanStreak === 3) {
          newChronicle.push(mkDeed(s, ctx, "clean_streak", "held three trials with steady hands"));
        }
      } else {
        s.progress.cleanStreak = 0;
      }
    } else {
      s.progress.cleanStreak = 0;
      if (ctx.struggled) {
        const ch = chapterForLevel(ctx.level);
        newChronicle.push(mkDeed(s, ctx, "rage", `wrestled ${ch.title} to a standstill`));
      }
    }

    /* ---- append chronicle (capped ring) ---- */
    for (const d of newChronicle) {
      s.chronicle.push(d);
      if (s.chronicle.length > CHRONICLE_MAX) s.chronicle.shift();
    }
  });

  return { unlocks, chronicle: newChronicle };
}

// Logged immediately at the moment a vessel collapses (the fail path doesn't
// route through recordLevelEnd).
export function logCollapse(ctx) {
  patchSave((s) => {
    const ch = chapterForLevel(ctx.level);
    const d = mkDeed(s, ctx, "collapse", `shattered a vessel in ${ch.title}`);
    s.chronicle.push(d);
    if (s.chronicle.length > CHRONICLE_MAX) s.chronicle.shift();
  });
}

let _deedSeq = 0;
function mkDeed(save, ctx, kind, label) {
  _deedSeq += 1;
  return {
    id: `d${(save.updatedAt || 0)}_${_deedSeq}_${kind}`,
    kind, label,
    level: ctx.level,
    act: chapterForLevel(ctx.level).id,
    bankAt: save.archetype.current || ctx.bankVote || null,
    ts: Date.now(),
    referenced: false,
  };
}

/* ============================ views for UI / DM ============================ */
export function getArchetype() {
  const a = getSave().archetype;
  const identity = a.current ? ARCHETYPES[a.current] : null;
  return { ...a, identity };
}

export function getActiveTraits() {
  return new Set(getSave().archetype.traits || []);
}

export function getCodexView() {
  const s = getSave();
  const elements = Object.keys(ELEMENTS).sort().map((sym) => {
    const e = s.codex.elements[sym] || { seen: 0, poured: 0, mastered: false };
    const status = e.mastered ? "mastered" : (e.seen > 0 ? "known" : "locked");
    return { sym, def: ELEMENTS[sym], poured: e.poured || 0, status };
  });
  const theses = Object.keys(THESES).map((key) => {
    const t = s.codex.theses[key] || { encountered: 0, solved: 0, trapSurvived: 0, state: "locked" };
    return { key, def: THESES[key], ...t };
  });
  const lessons = Object.entries(s.codex.lessons || {}).sort((a, b) => b[1] - a[1]);
  const mastered = elements.filter((e) => e.status === "mastered").length;
  return { elements, theses, lessons, mastered, totalElements: elements.length };
}

export function getChronicle() {
  return getSave().chronicle.slice().reverse(); // newest first
}

// Up to 3 salient deeds for the Guide to remember (most recent, an origin, one on-theme).
export function selectMemoriesForDM(bankPrimary) {
  const all = getSave().chronicle;
  if (!all.length) return [];
  const pick = new Map();
  const add = (d) => { if (d && !pick.has(d.id)) pick.set(d.id, d); };
  add(all[all.length - 1]);                              // most recent
  add(all.find((d) => d.kind === "archetype_named") || all[0]); // origin
  add([...all].reverse().find((d) => d.bankAt === bankPrimary)); // on-theme
  return [...pick.values()].slice(0, 3).map((d) => ({ id: d.id, kind: d.kind, label: d.label, level: d.level, referenced: !!d.referenced }));
}

export function markMemoryReferenced(id) {
  if (!id) return;
  patchSave((s) => {
    const d = s.chronicle.find((x) => x.id === id);
    if (d) d.referenced = true;
  });
}
