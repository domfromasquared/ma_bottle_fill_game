# The Quest System — Implementation Spec

Turns the game from an endless level-counter into a **persistent, narrative-driven quest**
where the player is the hero and the Marketing Alchemist (MA) is the all-knowing Guide —
Gandalf to your Frodo, Dumbledore to your Harry, the DM to your table.

Covers four interlocking systems, all hanging off one persistent save:

- **The Codex** (#4) — a mastery log / grimoire of elements, trials, and lessons.
- **The Archetype** (#2) — your BANK type becomes a *class the Guide bestows on you*, with a persistent trait.
- **The Chronicle + the Guide's Memory** (#3) — your deeds are recorded, and MA references them.
- **Chapters** (#5, reframed) — acts become named chapters of an ascent with **no ending** (yet), punctuated by Guide beats.

> **The unifying finding:** the game persists *nothing* today — `level` is in-memory, so every reload restarts
> the quest at level 1. Fix that first; the quest is impossible without it. Everything below hangs off one save object.

---

## 0. The narrative frame (what everything serves)

The player is an **Adept** in the Great Work. Each level is a **Trial** (a vessel-working). Acts are **Chapters** of
the ascent. MA is the **Guide** who *watches how you work, names what you are, remembers what you've done, and marks the path*.

Three RPG pillars, all already half-built in the code:

| Pillar | Quest metaphor | Feeds off | Built today? |
|---|---|---|---|
| **Archetype** | your revealed class/nature | `inferBANK()` votes | engine exists, invisible to player |
| **Chronicle** | the Guide's ledger of your deeds | telemetry events | telemetry exists, never recalled |
| **Codex** | your grimoire of understanding | `ELEMENTS` + `THESES` | data exists, shown flat & static |

The quest *feeling* comes from **continuity** (persist the journey) + **authored punctuation** (chapter beats, the
naming rite, memory callbacks). Those beats are the macro dopamine loop the game is missing.

---

## 1. The persistent save — the spine (build FIRST)

New file **`src/game/save.js`**. Single source of durable truth. localStorage key `ma_save_v1`.

```js
// ma_save_v1
{
  version: 1,
  createdAt, updatedAt,
  playerName,                       // mirrors existing PLAYER_NAME_KEY
  progress: { level, act, highestLevel, runSeed },   // level is NEW to persist (fixes the reset bug)
  archetype: {
    counts: { B:0, A:0, N:0, K:0 }, // cumulative per-level dominance votes
    current: null,                  // "B"|"A"|"N"|"K"
    confidence: 0,
    tier: 0,                        // 0 Unseen, 1 Sensed, 2 Named, 3 Ascended
    named: false,
    traits: [],                     // persistent perk ids, e.g. ["builders_patience"]
  },
  chronicle: [                      // capped ring, ~24 entries, newest last
    // { id, kind, level, act, label, bankAt, ts, referenced:false }
  ],
  codex: {
    elements: {},                   // sym -> { seen, poured, mastered, masteredAtLevel }
    theses: {},                     // key -> { encountered, solved, trapSurvived, state }
    lessons: {},                    // teaching -> count   (from THESES.default_teaching)
  },
  chapters: { currentId: "I", reached: ["I"] },
}
```

**API (all pure except the debounced writer):**
- `loadSave()` — read + migrate + **hydrate from legacy keys** on first run (playerName, runSeed, DM counters). Coexists with existing keys; does not delete them.
- `getSave()` — in-memory copy.
- `patchSave(mutatorFn)` — mutate + mark dirty.
- `saveNow()` — debounced localStorage write (~250ms), also on `visibilitychange`/`pagehide`.
- `resetSave()` — wired into the existing Factory Reset button.

**Wiring:** `boot()` (~app.js:3670) calls `loadSave()` and hydrates `level`/`act`/`runSeed` from the save before
`startLevel()`. `nextLevel()` (~3580) writes `progress.level`. This one change makes the quest continuous.

---

## 2. Files touched

| File | Change |
|---|---|
| `src/game/save.js` | **new** — persistence spine (§1) |
| `src/game/progression.js` | **new** — quest brain: archetype ladder, codex, chronicle, chapters, trait hooks |
| `src/game/narrative.js` | **new** — offline fallback lines (naming rites, chapter monologues, memory callbacks) |
| `src/game/app.js` | wire `recordLevelEnd`, new UI (Codex/Chronicle/Archetype/Naming/Chapter), trait hooks, quest-node payload |
| `server/index.js` | quest-node instructions: ARCHETYPE + MEMORY + CHAPTER blocks; `used_memory_id` in schema |
| `element_schema.js` | additive narrative fields (`consequence`, `lore`) on THESES/ELEMENTS |
| `index.html` | new dialogs: Codex (upgrade glossary), Chronicle, Naming Rite, Chapter title-card |
| `assets/styles.css` | styles for the above (reuse tokens + confetti from motion work) |

**Central design choice — one brain, one call.** `progression.recordLevelEnd(result)` is invoked at level end and
**reads the telemetry slice for the just-finished level** (events since the last `level_start` in `ma_telemetry_v1`)
to update codex, chronicle, and archetype counts in one place. This avoids scattering hooks across the pour/instability
code and keeps the puzzle engine untouched.

```js
// progression.js
recordLevelEnd({ result, level, act, thesisKey, bankPrimary, sig }) -> {
  unlocks: [ {type:"mastery", sym} | {type:"thesis", key, state} |
             {type:"archetype_named", archetype} | {type:"archetype_ascended"} |
             {type:"chronicle", entry} ],
}  // app.js celebrates each unlock (toast + Phase-4 pop/confetti), respecting reduced-motion
```

---

## 3. System A — The Codex (#4)  *(ship first after the spine: pure win, low risk)*

Replaces the flat, always-revealed `renderGlossary()` (~app.js:1567) with a living grimoire.

**Tracking** (in `recordLevelEnd`, from telemetry + level config):
- `codex.elements[sym].seen++` for each element present at `level_start`; `.poured += movedCount` from `pour_execute`
  events; `.mastered=true` when `poured >= MASTER_POURS` (≈12) **or** the player solves a level featuring it.
- `codex.theses[key]`: `.encountered++` on start; `.solved++` on win; `.trapSurvived++` when the win happened with the
  thesis's illegal-reaction live and avoided. `state` = locked → encountered → solved → **survived**.
- `codex.lessons[THESES[key].default_teaching]++` on solve (precision, restraint, risk_management, sequencing…).

**UI — the Codex dialog** (upgrade the glossary):
- **Elements** grid: `locked` (silhouette) until seen → `known` (full color) once poured → `mastered` (sealed + glow ring).
  Shows pour count. The flat list becomes a fill-in collection.
- **Trials** (new section): each thesis as a "case file" — name, its **consequence** (`DESPAIR`/`PANIC`/`INDIFFERENCE`/
  `DISTRUST`/`COLLAPSE`), and your state. *Surviving the reaction* is the prestige badge — the collection's endgame.
- **Lessons**: the virtues you've been taught, as a small crest row.

**Dopamine:** first mastery of an element or first solve/survival of a thesis fires a toast + the Phase-4
`popBottle`/confetti burst — "New mastery: Clarity." MA may remark (§5/§6).

---

## 4. System B — The Archetype (#2)  *(BANK becomes a build)*

Today `inferBANK()` (app.js:~520-576) computes a dominant letter per call and lights a rail letter; nothing accrues,
the player never learns what it *means*. Make it a **class the Guide reveals from how you actually play.**

**Accrual:** at each `level_end`, add the level's dominant BANK to `archetype.counts`. (v1 uses the live `inferBANK()`
vote — cheap, already wired. *Later upgrade:* promote the rigorous `computeBankProfile` from `bankInference.js`, which
already reads the telemetry, as the "true reading.")

**The four classes:**

| BANK | Class | Essence | Signature trait | Concrete hook |
|---|---|---|---|---|
| **B** | **The Architect** | structure, patience, planning | *Builder's Patience* | +1 undo/level; instability advances 1 tick slower |
| **A** | **The Vanguard** | speed, momentum, decisiveness | *Momentum* | +1 Temporal Retraction use/level |
| **N** | **The Warden** | protection, steadiness, care | *Steady Hand* | +1 Equilibrium use; instability warns one stage earlier |
| **K** | **The Seer** | analysis, information, mastery | *Insight* | first sealed-unknown reveal each level is free |

Trait hooks are applied in `resetModifiersForLevel()` (modifier `perLevelUses`) and `initInstabilityForLevel()`
(thresholds) via `progression.getActiveTraits()`. The build materializes **mechanically**, not just cosmetically.

**Reveal ladder** (Guide bestows your nature progressively — the macro beat):

| Tier | Gate | Guide behavior |
|---|---|---|
| 0 Unseen | levels 1–2 | rail faint; no claim |
| 1 Sensed | ≥3 level-ends | MA *hints*: "I'm beginning to see how your hands move." rail letter pulses |
| 2 **Named** | leader ≥1.4× runner-up **and** ≥6 votes | **The Naming Rite** — full modal + confetti; trait unlocks; class shown everywhere; `named=true` |
| 3 Ascended | leader ≥12 votes, high confidence | trait upgrades / seal cosmetic; MA acknowledges your ascension |

**Archetype shift:** if a different class later leads by the margin, MA *acknowledges the change* ("You've changed,
{oldtitle}…"), re-names, logs a `archetype_shift` chronicle entry. Your build can evolve with your play.

**UI:** an **Archetype panel** (in Settings' info area, plus a compact badge on the BANK rail) showing class name, tier,
a counts bar, and your trait. The Naming Rite is its own celebration modal.

---

## 5. System C — The Chronicle & the Guide's Memory (#3)

The Guide remembers your journey and calls back to it — the "Gandalf remembers Moria" effect. The LLM pipeline already
exists; this is mostly plumbing + a local fallback.

**Flag deeds** into `chronicle` (capped ring ~24) inside `recordLevelEnd`, reusing existing detection:

| kind | trigger (existing signal) | label template |
|---|---|---|
| `collapse` | `instability_collapse` telemetry | "shattered a vessel in {chapter}" |
| `trap_survived` | win with illegal-reaction live & avoided | "survived the {consequence} reaction" |
| `clean_streak` | N consecutive solves, invalid <5% | "{n} trials, steady hands" |
| `rage` | resets≥3 + high undos on one level | "wrestled {chapter} to a standstill" |
| `first_thesis` | first solve of a thesis key | "first to resolve {thesisName}" |
| `archetype_named` / `_shift` | naming rite | "named {title} by the Guide" |

**Feed to MA:** `progression.selectMemoriesForDM()` returns up to 3 compact entries — {most-recent salient, one "origin"
(first named / earliest), one matching the current bank/thesis}. Added to the `/api/quest-node` POST (§7). The server
references **at most one**, in-voice, and returns `used_memory_id`; the client marks it `referenced` so callbacks vary
(mirrors the existing `used_voice_ids` anti-repeat pattern at app.js:2107-2112).

**Offline fallback (critical):** the server needs an OpenAI key the player may not have. `narrative.js` provides a local
memory-callback generator (like the existing `localNameRoast`) so the Chronicle feels alive with no LLM — MA picks a
memory and speaks a templated in-voice callback.

**Chronicle UI:** a "Ledger" dialog listing your deeds newest-first — the visible record of the journey (reuse glossary
dialog styling).

---

## 6. System D — Chapters (narrative, **no ending**)

`act = floor((level-1)/5)+1` is a bare label today. Make each act a **named chapter** with a **threshold beat** every
5 levels — the quest's recurring heartbeat.

**`CHAPTERS` table** (`progression.js`):

| id | levels | title | theme |
|---|---|---|---|
| I | 1–5 | The First Vessels | learning the pour |
| II | 6–10 | The Weight of Color | elements gain meaning; foreshadow begins (lvl 10) |
| III | 11–15 | The Unstable Reaches | instability; reactions awaken (lvl 15) |
| IV | 16–20 | The Sealed Doors | sealed-unknown / keystone |
| V | 21–25 | The Reaction | illegal-reaction traps in force |
| VI | 26–30 | The Long Ascent | mastery |
| Beyond | 31+ | *The Deepening — Stratum N* | procedural, escalating — **no summit** |

Named waypoints, no visible ceiling (the code already names an `"infinite"` band past level 35).

**The threshold beat** — when `act` increments (in `startLevel`/`nextLevel`):
1. Full-screen **title card** (new component): "Chapter III — The Unstable Reaches" + epigraph.
2. **Guide monologue** — via quest-node with `nodeKind:"chapter"` (longer, stakes-setting), else `narrative.js` local
   fallback keyed by `archetype × chapter`. **References your archetype and a chronicle deed** ("You've come far,
   {title}. I've not forgotten the {consequence} you outran.").
3. Ties the existing foreshadow (10–14) and reaction-unlock (15+) to chapter language so escalation feels *authored*,
   not a silent rule flip.

Persist `chapters.currentId`/`reached` so returning players resume mid-quest.

---

## 7. Server changes (`server/index.js`)

`normalizeContext` already spreads unknown body fields, so new inputs pass through. Add to the quest-node POST:
`archetype:{title,essence,tier}`, `memory:[{id,kind,label,level}]`, `chapter:{id,title,theme}`, `nodeKind`.

Add three blocks to the quest-node `instructions`:
- **ARCHETYPE** — "The player is {title} ({essence}). Address them as {title} when it lands. Never break voice-lock."
- **MEMORY** — "Deeds you remember: […]. You MAY reference **at most one**, in-voice, only if it fits. **Never invent a
  deed.** Put the id in `used_memory_id` (else \"\")."
- **CHAPTER** — "Current chapter: {title} — {theme}. If nodeKind=chapter, deliver a short stakes-setting monologue."

`QUEST_SCHEMA`: add `used_memory_id` (string, required, "" when unused). Keep one endpoint (reuse quest-node with
`nodeKind`) rather than adding routes. All additive; existing behavior unchanged when the new fields are absent.

---

## 8. Offline & reduced-motion (must-haves)

- **Everything works with no server.** `narrative.js` supplies naming rites, chapter monologues, and memory callbacks
  locally. The LLM is an *enhancement*, never a dependency (matches the game's current local-recipe design).
- **Reduced-motion:** naming-rite and chapter-card celebrations degrade to a quick glow + text (reuse the Phase-5
  reduced-motion path); confetti/particles suppressed. Persistence and text beats still fire.

---

## 9. Implementation phases (each shippable & verifiable)

| Phase | Scope | Acceptance |
|---|---|---|
| **A — Spine** | `save.js`; persist level/act/runSeed; hydrate on boot; wire Factory Reset | Reload keeps your level & seed (quest no longer restarts) |
| **B — Codex** (#4) | codex tracking in `recordLevelEnd`; glossary→Codex UI; mastery toasts | Pouring/solving fills the Codex; first mastery celebrates; state persists |
| **C — Archetype** (#2) | accrual, reveal ladder, Naming Rite modal, class UI, trait hooks | Dominant play gets *named* with a celebration; a trait provably changes a modifier/instability value |
| **D — Chronicle** (#3) | chronicle logging, Ledger UI, quest-node memory payload + server blocks + local fallback | MA references a real past deed (verify the **offline** fallback path) |
| **E — Chapters** | `CHAPTERS`, threshold title-card + monologue, foreshadow language | Crossing lvl 5/10/15 fires a chapter beat that names your archetype + a deed |

Recommended order = A → B → C → D → E. **A is non-negotiable and first** (nothing is a quest without it). B is the
fastest visible payoff. C is the headline ("your class emerges from play"). D+E make MA feel omniscient.

---

## 10. Non-goals / guardrails

- No backend DB, accounts, or cross-device sync — **localStorage only** (single device), like everything today.
- No monetization, dailies, gacha, or ad-gated currency. This is *finishing systems already started*, not bolting on
  generic mobile meta.
- **Do not touch the puzzle engine, pour, or telemetry schema.** Progression *reads* telemetry; it never changes rules.
- LLM stays optional. Keep the voice-lock intact — archetype/memory blocks must not let MA drift into finance jargon.
- Additive schema only (`element_schema.js`, `QUEST_SCHEMA`) so existing saves/levels keep working.

---

## 11. Decisions to confirm before building

1. **BANK source for the persistent archetype:** simple per-level `inferBANK()` votes (v1, recommended) vs. promoting
   `computeBankProfile` now (richer, more work).
2. **Trait strength:** the §4 hooks are deliberately mild (one extra use, one tick). Confirm you want traits to matter
   mechanically (recommended) vs. cosmetic-only for v1.
3. **Naming Rite timing:** gate on ≥6 level-ends + 1.4× margin (≈ chapter II). Sooner = faster hook but noisier reads.
4. **Codex home:** upgrade the existing Glossary dialog in place vs. a new dedicated Codex screen.
