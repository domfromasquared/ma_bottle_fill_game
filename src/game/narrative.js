// src/game/narrative.js
// Local, offline fallback for the Guide's voice (QUEST_SPEC.md §8). The LLM server
// is an enhancement; this makes quest nodes, chapter beats, and — crucially — memory
// callbacks work with no backend, so MA still feels omniscient without an API key.
//
// Pure functions. No game imports. Voice: watchful mentor with an edge — the guide
// who has seen your whole road (Gandalf/Dumbledore/DM), not a generic hint bot.

const MOODS = ["amused", "encouraging", "impressed", "annoyed", "satisfied"];

const OPENERS = {
  B: [
    "Blueprint-soul. You build before you move — good. This one rewards it.",
    "You, who plans in silence. Read the board before you touch a thing.",
  ],
  A: [
    "You move first and ask later. Fine. But not every vessel forgives speed.",
    "Momentum is a gift and a debt. Spend it well here.",
  ],
  N: [
    "You protect what's fragile. This board has something worth guarding.",
    "Steady hands. Keep them. The mixtures can feel a tremor.",
  ],
  K: [
    "You want to understand before you act. Then understand this: nothing here is random.",
    "You read the pattern others miss. Read it again — I've hidden something.",
  ],
};

const DIRECTIVES = [
  "Stabilize one vessel completely before you chase the rest.",
  "Empty glass is a tool, not a failure. Use the buffer.",
  "Don't bury the color you'll need under a mixed stack.",
  "The thing you're avoiding is the thing to solve first.",
];

const VERDICTS = {
  B: ["Structured. Predictable. I mean that as praise.", "You left nothing to chance. Rare."],
  A: ["Fast, and it held. This time.", "Reckless — and correct. Don't get comfortable."],
  N: ["Careful to the last pour. The glass thanks you.", "You lost nothing you meant to keep."],
  K: ["You saw it coming. Of course you did.", "Understanding made flesh. Continue."],
};

const TITLES = [
  "The Vessel Speaks", "A Quiet Reaction", "Order From Salt",
  "The Weight You Carry", "Read the Glass", "Nothing Is Random",
];

// kind -> how the Guide recalls a past deed. {label} is the deed phrase.
const MEMORY_CALLBACKS = {
  collapse: [
    "I have not forgotten — you {label}. Redeem it here.",
    "You {label} once. The glass remembers. So do I.",
  ],
  trap_survived: [
    "You {label}. Few do. Carry that.",
    "The reaction took others. You {label}. I was watching.",
  ],
  clean_streak: [
    "You {label}. I noticed. Keep them steady.",
    "You {label} — that was you at your truest.",
  ],
  first_thesis: [
    "You were the one who {label}. That still matters.",
    "I remember: you {label}. Begin as you did then.",
  ],
  rage: [
    "Last we met a wall like this, you {label}. Breathe. Try again.",
    "You {label} before. Anger is not a strategy. Precision is.",
  ],
  archetype_named: [
    "Since you {label}, you've not once wavered. Don't start now.",
    "You've carried it well since you {label}.",
  ],
  archetype_shift: [
    "You {label}. You are someone new. Move like it.",
  ],
};

function pick(arr, salt = 0) {
  if (!arr || !arr.length) return "";
  const i = Math.abs((Math.floor(salt) + arr.length * 7)) % arr.length;
  return arr[i];
}

export function localMemoryCallback(memory, salt = 0) {
  if (!memory) return null;
  const pool = MEMORY_CALLBACKS[memory.kind] || [];
  const line = pick(pool, salt);
  if (!line) return null;
  return { text: line.replace("{label}", memory.label || "walked this road"), id: memory.id };
}

// Build a full quest node locally. `memory` is an array of candidate deeds; we may
// weave ONE into the intro. Returns the same shape the server would.
export function localQuestNode(ctx = {}) {
  const bank = ctx.bankPrimary && OPENERS[ctx.bankPrimary] ? ctx.bankPrimary : "K";
  const salt = (ctx.level || 0) + (ctx.questId || 0);

  let intro = pick(OPENERS[bank], salt);
  let usedMemory = "";
  const mem = (ctx.memory || []).find((m) => m && !m.referenced);
  if (mem && (ctx.level || 0) % 2 === 0) {
    const cb = localMemoryCallback(mem, salt);
    if (cb) { intro = `${cb.text}\n\n${intro}`; usedMemory = cb.id; }
  }

  const midpoint = ctx.foreshadowOnly
    ? "Something in the later vessels is learning to bite. Not yet. But soon."
    : pick(DIRECTIVES, salt + 1);

  return {
    quest_title: pick(TITLES, salt),
    dm_intro: intro,
    dm_midpoint: midpoint,
    dm_verdict: pick(VERDICTS[bank], salt),
    dm_mood: pick(MOODS, salt),
    used_memory_id: usedMemory,
    local: true,
  };
}

// The chapter-threshold monologue (Phase E). Sets stakes, addresses the player's
// class, and — when possible — recalls a deed.
export function localChapterMonologue(ctx = {}) {
  const chapter = ctx.chapter || {};
  const archTitle = ctx.archetypeTitle || null;
  const salt = (chapter.from || 0) + (chapter.id ? chapter.id.length : 0);

  const you = archTitle ? archTitle.replace(/^The\s+/i, "") : "traveler";
  let body = `We cross into ${chapter.title}.\n\n${chapter.epigraph || themeToLine(chapter.theme)}`;

  const mem = (ctx.memory || [])[0];
  if (mem) {
    const cb = localMemoryCallback(mem, salt);
    if (cb) body += `\n\n${cb.text}`;
  }
  body += `\n\nWalk on, ${you}.`;

  return { title: `Chapter ${chapter.id} — ${chapter.title}`, body, local: true };
}

export function themeToLine(theme) {
  const map = {
    "learning the pour": "The vessels are simple here. They will not stay simple.",
    "elements gain meaning": "Color is not decoration. Each one teaches, each one punishes.",
    "the reactions awaken": "Neglect a mixture too long now and it turns on you.",
    "sealed vessels and keystones": "Some glass is sealed. Some doors need a keystone. Patience.",
    "illegal reactions in force": "The forbidden pairings are live now. Respect them or fail.",
    "the discipline of mastery": "No new tricks. Only whether you have truly learned.",
    "the descent has no floor": "Down and down. There is no summit — only how deep you can hold.",
  };
  return map[theme] || "The work continues.";
}
