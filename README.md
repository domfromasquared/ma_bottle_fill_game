# The Marketing Alchemist: The Balance Protocol

A liquid-sorting puzzle hosted by a man who has seen your campaigns. Runs in any browser with WebGL 2. No build step, no runtime dependencies, and it plays fully offline.

## Run it

    python3 -m http.server 8765

Then open http://localhost:8765. Any static host works. The optional story server lives in `server/`; without it the Alchemist uses his own built-in lines.

## How it plays

Lift a vessel, then choose where it pours. Dragging works too. Like settles only on like. A trial ends when every vessel is empty or holds one complete element. Fewer pours earn more stars.

| From trial | New law |
|---|---|
| 1 | Pour and seal |
| 6 | Veiled vessels hide everything below the surface |
| 11 | Full vessels of incompatible elements turn volatile and shake if left alone; from 13 they shatter |
| 16 | Corked vessels open when the element on the wax is completed |
| 21 | Reactions: seal the thesis element before the count runs out |
| 31+ | The Deepening: endless, with taller vessels now and then |

Every board is solved by the machine before you see it, inside its own timers.

**Relics**, per trial: Decoherence Key (opens all corks), Temporal Retraction (3 rewinds), Equilibrium Vessel (one empty vessel). Counsel shows the next pour and caps the trial at two stars. Your BANK nature grants a small permanent bonus.

**Keys:** 1-9 vessels, arrows to move focus, Z rewind, H counsel, R restart, Esc settings.

## Where things live

| Path | What |
|---|---|
| `src/core/` | Rules, solver, level construction, worker. Pure, tested |
| `src/gfx/` | WebGL 2 renderer and shaders |
| `src/audio/` | Generative score and effects, all synthesised except the cork and hint samples |
| `src/game/app.js` | Conductor: flow, input, playback |
| `src/game/trial.js` | One attempt: board, relics, undo, endings |
| `src/game/voice.js` | Everything he says outside quest nodes |
| `src/game/lore.js` | What each element means in real marketing |
| `src/ui/` | Dialogue, map, codex, settings, lessons |
| `element_schema.js` | Canon: elements and theses |

## Tests

    node tests/core.test.mjs
    node tests/trial.test.mjs
    node tests/bank.test.mjs
    node tests/lore.test.mjs
    node tools/stamp.mjs --check

Run `node tools/stamp.mjs` before every push. It gives scripts and styles a new address per
release, so browsers never mix saved files from two releases.

## The BANK estimate

`src/game/bank.js` guesses a player's BANK order from habits: pace, planning, tidy play, spare
vessels, risk, Key or keystone, veils, Counsel, reading, replays, returning after a loss, regular
hours. It only watches and never changes a trial. The weights are informed guesses, checked only
against simulated players, so certainty is capped. Each trial's raw signals are kept in the save and
in the exported play log (`bank_signals`), so the weights can be refitted once real players have also
taken a BANK assessment. Then replace `SIGNALS` and `LEVEL`, and raise `CEILING`.

🧬 The Element Legend (Chemical Meaning)

Each color is an element with:

role (foundational / structural / catalyst / transmission / conversion / stabilizer / volatile)

teaches (what good play feels like)

punishes (common mistake it exposes)

sometimes: bonds_with, conflicts_with, requires, illegal_without

Element list (current)

Foundational

CL — Clarity (teaches: precision; punishes: vagueness) bonds: PA/PR/ME/FR; conflicts: HO

PA — Pain (teaches: relevance; punishes: exploitation) bonds: CL/PR; illegal_without: PR

PR — Promise (teaches: outcomes; punishes: ambiguity) bonds: CL/PA/ME

AU — Audience (teaches: constraints; punishes: genericism) bonds: PO/FR/DI

TR — Truth (teaches: trust; punishes: bullshit) bonds: EV/RI; conflicts: HO

Structural

PO — Positioning (teaches: context; punishes: substitution) bonds: AU/DI

FR — Framing (teaches: interpretation; punishes: misread) bonds: CL/PO

ME — Mechanism (teaches: causality; punishes: hand_waving) bonds: CL/PR

DI — Differentiation (teaches: contrast; punishes: commoditization) bonds: PO/AU

CO — Constraints (teaches: focus; punishes: scope_creep) bonds: AU/PO

Catalysts

UR — Urgency (teaches: timing; punishes: panic) requires: CL; illegal_without: CL

EM — Emotion (teaches: energy; punishes: melodrama) bonds: PA/TR

NO — Novelty (teaches: spark; punishes: dependency)

Transmission

CH — Channel (teaches: distribution; punishes: platform_worship) bonds: FO/TI

FO — Format (teaches: packaging; punishes: random_content) bonds: CH

TI — Timing (teaches: receptivity; punishes: bad_timing) bonds: UR

Conversion

CT — Call to Action (teaches: direction; punishes: soft_ask) bonds: JU/RI

JU — Justification (teaches: logic; punishes: because_i_said_so) bonds: EV/TR

RI — Risk Reversal (teaches: safety; punishes: unnecessary_risk) bonds: TR/EV

Stabilizers

CS — Consistency (teaches: repetition; punishes: randomness)

EV — Evidence (teaches: proof; punishes: claims) bonds: TR/JU/RI

RE — Retention (teaches: bonding; punishes: leaky_funnel)

ST — Stabilizers (teaches: durability; punishes: fragility)

Volatile

HO — Hype (teaches: fragility; punishes: overconfidence) conflicts: CL; illegal_without: TR

VI — Virality (teaches: scale_risk; punishes: premature_scaling) requires: ST; illegal_without: ST

🧪 Thesis Experiments (Current Set)

Theses describe the intent of a level (what’s missing, what’s being tested). Current templates include:

Pain Without Promise (PA_without_PR) → DESPAIR

Urgency Without Clarity (UR_without_CL) → PANIC

Traffic Without Mechanism (Traffic_without_ME) → INDIFFERENCE

Hype Without Truth (HO_without_TR) → DISTRUST

Virality Without Stabilizers (VI_without_ST) → COLLAPSE
