// server/index.js
// Marketing Alchemist Bottle Fill API (Voice-Locked + Minor/Major DM)
//
// Endpoints:
//   GET  /health
//   POST /api/quest-node
//   POST /api/level-recipe
//   POST /api/name-roast  ✅ (mounted from routes/nameRoast.js)

import express from "express";
import cors from "cors";
import OpenAI from "openai";
import fs from "fs";
import path from "path";

import nameRoastRoute from "./routes/nameRoast.js"; // ✅

const app = express();
app.use(express.json({ limit: "1mb" }));

const PORT = Number(process.env.PORT || 8787);
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";

const MODEL_QUEST = process.env.MODEL_QUEST || "gpt-4o-mini";
const MODEL_RECIPE = process.env.MODEL_RECIPE || "gpt-4o-mini";

const DM_SIGNATURE = "[SIG:MA_V1]";

/* ---------- Load voice canon ---------- */
const VOICE_DIR = path.join(process.cwd(), "voice");
const VOICE_LOCK_PATH = path.join(VOICE_DIR, "ma_voice_lock.v1.txt");
const FEWSHOTS_PATH = path.join(VOICE_DIR, "ma_fewshots.v1.json");

function readTextIfExists(p) {
  try { return fs.existsSync(p) ? fs.readFileSync(p, "utf-8") : ""; } catch { return ""; }
}
function readJsonIfExists(p) {
  try { return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf-8")) : []; } catch { return []; }
}

const MA_VOICE_LOCK = readTextIfExists(VOICE_LOCK_PATH);
const MA_FEWSHOTS = readJsonIfExists(FEWSHOTS_PATH);

/* ---------- CORS ---------- */
app.use(cors({
  origin: [
    "https://domfromasquared.github.io",
    "http://localhost:5500",
    "http://127.0.0.1:5500",
    "http://localhost:8787",
    "http://127.0.0.1:8787",
  ],
  methods: ["GET","POST","OPTIONS"],
  allowedHeaders: ["Content-Type","Authorization"],
}));

/* ✅ Mount name-roast route */
app.use("/api", nameRoastRoute);

/* ---------- Basic rate limit ---------- */
const RL = new Map();
app.use((req, res, next) => {
  const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").toString().split(",")[0].trim();
  const now = Date.now();
  const windowMs = 60_000;
  const max = Number(process.env.RL_MAX_PER_MIN || 18);

  const row = RL.get(ip) || { start: now, count: 0 };
  if (now - row.start > windowMs) { row.start = now; row.count = 0; }
  row.count += 1;
  RL.set(ip, row);

  if (row.count > max) {
    res.set("Retry-After", "60");
    return res.status(429).json({ ok:false, error:"Rate limited (server guard). Too many requests.", details:{max, windowMs} });
  }
  next();
});

/* ---------- Single-flight ---------- */
const INFLIGHT = new Map();
async function singleFlight(key, fn) {
  if (INFLIGHT.has(key)) return INFLIGHT.get(key);
  const p = (async () => { try { return await fn(); } finally { INFLIGHT.delete(key); } })();
  INFLIGHT.set(key, p);
  return p;
}

/* ---------- OpenAI ---------- */
const openai = new OpenAI({ apiKey: OPENAI_API_KEY });

/* ---------- Helpers ---------- */
function ok(res, data={}) { res.json({ ok:true, ...data }); }
function fail(res, status, error, details=null) { res.status(status).json({ ok:false, error, details }); }

function requireApiKey(res) {
  if (!OPENAI_API_KEY) {
    fail(res, 500, "OPENAI_API_KEY is missing on server", ["Set Render Environment → OPENAI_API_KEY and redeploy."]);
    return false;
  }
  return true;
}

function voiceLockOrFail(res) {
  if (!MA_VOICE_LOCK || !MA_VOICE_LOCK.trim()) {
    fail(res, 500, "Missing voice lock file", ["Expected: server/voice/ma_voice_lock.v1.txt"]);
    return null;
  }
  return MA_VOICE_LOCK;
}

function getOutputText(resp) {
  if (typeof resp?.output_text === "string") return resp.output_text;
  try {
    const out = resp?.output || [];
    for (const item of out) {
      const content = item?.content || [];
      for (const c of content) {
        if (typeof c?.text === "string") return c.text;
      }
    }
  } catch {}
  return "";
}

function safeJsonParse(s, label="json") {
  try { return { ok:true, value: JSON.parse(s) }; }
  // Keep the raw output for SERVER logs only — never send it to the client.
  catch (e) { return { ok:false, label, parseMessage: e?.message || String(e), raw: s }; }
}

function violatesVoice(text) {
  const t = String(text || "").toLowerCase();
  const forbidden = [
    "bank account","routing number","interest rate","apr","credit score",
    "roi","pipeline","lead gen","funnel","kpi","stakeholder","q4",
    "synergy","enterprise","salesforce","revops","mrr","arr"
  ];
  return forbidden.some(w => t.includes(w));
}

function fewshotsBlock() {
  if (!Array.isArray(MA_FEWSHOTS) || !MA_FEWSHOTS.length) return "";
  const lines = [];
  lines.push("FEWSHOTS:");
  for (const ex of MA_FEWSHOTS) {
    lines.push(`- Input: ${JSON.stringify(ex?.input || {})}`);
    lines.push(`  Output: ${JSON.stringify(ex?.output || {})}`);
  }
  return lines.join("\n");
}

/* ---------- Modifier defaults ---------- */
const ZERO_MOD = {
  lockedBottlesDelta: 0,
  corkedBottlesDelta: 0,
  emptyBottlesDelta: 0,
  capacityDelta: 0,
  wildcardSlotsDelta: 0,
  colorsDelta: 0,
  bottleCountDelta: 0,
  ruleTag: "none",
  bonusObjective: ""
};

const DM_MOODS = [
  "amused","annoyed","disappointed","encouraging","frustrated","furious","impressed","proud","satisfied",
];

const MODIFIER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    lockedBottlesDelta: { type: "integer", minimum: -1, maximum: 2 },
    corkedBottlesDelta: { type: "integer", minimum: -1, maximum: 2 },
    emptyBottlesDelta:  { type: "integer", minimum: -2, maximum: 3 },
    capacityDelta:      { type: "integer", minimum: -1, maximum: 2 },
    wildcardSlotsDelta: { type: "integer", minimum: -1, maximum: 2 },
    colorsDelta:        { type: "integer", minimum: -1, maximum: 2 },
    bottleCountDelta:   { type: "integer", minimum: -2, maximum: 3 },
    ruleTag:            { type: "string" },
    bonusObjective:     { type: "string" },
  },
  required: [
    "lockedBottlesDelta","corkedBottlesDelta","emptyBottlesDelta","capacityDelta","wildcardSlotsDelta",
    "colorsDelta","bottleCountDelta","ruleTag","bonusObjective"
  ],
};

const QUEST_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    quest_title: { type: "string" },
    dm_intro: { type: "string" },
    dm_midpoint: { type: "string" },
    dm_verdict: { type: "string" },

    dm_mood: { type: "string", enum: DM_MOODS },
    dm_frame: { type: "integer", minimum: 0, maximum: 5 },

    used_voice_ids: { type: "array", items: { type: "string" } },
    used_memory_id: { type: "string" },
    modifier: MODIFIER_SCHEMA,
  },
  required: ["quest_title","dm_intro","dm_midpoint","dm_verdict","dm_mood","dm_frame","used_voice_ids","used_memory_id","modifier"],
};

const RECIPE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    version: { type: "string" },
    title: { type: "string" },
    lore: { type: "string" },
    difficulty: { type: "integer", minimum: 1, maximum: 10 },

    colors: { type: "integer", minimum: 4, maximum: 10 },
    bottleCount: { type: "integer", minimum: 6, maximum: 14 },
    capacity: { type: "integer", minimum: 3, maximum: 6 },
    emptyBottles: { type: "integer", minimum: 1, maximum: 6 },
    lockedBottles: { type: "integer", minimum: 0, maximum: 3 },
    corkedBottles: { type: "integer", minimum: 0, maximum: 3 }, // ✅ alias
    wildcardSlots: { type: "integer", minimum: 0, maximum: 2 },

    elements: { type: "array", items: { type: "string" }, minItems: 4, maxItems: 12 },
    sinTags: { type: "array", items: { type: "string" }, maxItems: 8 },
    bonuses: { type: "array", items: { type: "string" }, maxItems: 10 },
    constraints: { type: "array", items: { type: "string" }, maxItems: 10 },

    appliedModifier: MODIFIER_SCHEMA,
  },
  required: [
    "version","title","lore","difficulty",
    "colors","bottleCount","capacity","emptyBottles","lockedBottles","wildcardSlots",
    "elements","sinTags","bonuses","constraints","appliedModifier"
  ],
};

function normalizeContext(body) {
  const c = { ...(body || {}) };
  c.bankPrimary = c.bankPrimary ?? c.bank_primary;
  c.bankConfidence = c.bankConfidence ?? c.bank_confidence;
  c.questId = c.questId ?? c.quest_id;
  c.sinTags = c.sinTags ?? c.sin_tags;
  c.wantModifier = c.wantModifier ?? c.want_modifier;
  c.modifier = c.modifier ?? c.modifier_delta;
  c.foreshadowOnly = c.foreshadowOnly ?? c.foreshadow_only;
  return c;
}

function normalizeModifier(mod) {
  const m = { ...ZERO_MOD, ...(mod || {}) };

  // Accept corked alias from client
  if ((m.lockedBottlesDelta === undefined || m.lockedBottlesDelta === null) &&
      (m.corkedBottlesDelta !== undefined && m.corkedBottlesDelta !== null)) {
    m.lockedBottlesDelta = m.corkedBottlesDelta;
  }

  // Keep both in sync (server canonical = locked)
  m.corkedBottlesDelta = m.lockedBottlesDelta;

  return m;
}

/* ---------- Routes ---------- */
app.get("/health", (_req, res) =>
  ok(res, { voiceLockLoaded: Boolean(MA_VOICE_LOCK), models:{ MODEL_QUEST, MODEL_RECIPE } })
);

app.post("/api/quest-node", async (req, res) => {
  try {
    if (!requireApiKey(res)) return;
    const voiceLock = voiceLockOrFail(res);
    if (!voiceLock) return;

    const context = normalizeContext(req.body);
    const required = ["act","questId","bankPrimary","bankConfidence","seed","level"];
    const missing = required.filter(k => context[k] === undefined || context[k] === null || context[k] === "");
    if (missing.length) return fail(res, 400, "Missing required fields", missing);

    const wantModifier = context.wantModifier !== false;

    // Quest-narrative context (archetype / memory / chapter) — the Guide who knows
    // who the player is, remembers their deeds, and marks the road (QUEST_SPEC §7).
    const arch = context.archetype;
    const archBlock = arch && arch.named
      ? `\nWHO THEY ARE:\n- The player is ${arch.title} — one of ${arch.essence}. Address them as ${arch.title} when it lands naturally; never break the voice lock.`
      : "";

    const mems = Array.isArray(context.memory) ? context.memory.filter(m => m && !m.referenced) : [];
    const memBlock = mems.length
      ? `\nTHE GUIDE REMEMBERS — you MAY reference AT MOST ONE, in-voice, only if it fits. NEVER invent a deed. Put its id in used_memory_id (else ""):\n${mems.map(m => `- [${m.id}] the player ${m.label} (level ${m.level})`).join("\n")}`
      : `\nMEMORY: none yet. Set used_memory_id to "".`;

    const chap = context.chapter;
    const chapBlock = chap ? `\nCHAPTER: "${chap.title}" — ${chap.theme}. Let the stakes color your tone.` : "";

    const instructions = `
${voiceLock}

${fewshotsBlock()}

CRITICAL OUTPUT RULES:
- Return ONLY JSON matching schema.
- MOBILE FIRST: ultra short.
- quest_title: 2–5 words max.
- dm_intro: 1 sentence max (roast OR lab metaphor, not both).
- dm_midpoint: 1 short sentence, tactical directive only.
- dm_verdict: 1 short sting + signature token: ${DM_SIGNATURE}
- Catchphrases are OPTIONAL and rare. Never spam them.
- used_memory_id: the id of the ONE remembered deed you referenced, else "".
- HARD BAN: finance/corporate jargon. BANK is personality framework only.

DM ART CONTROL (required):
- dm_mood MUST be one of: ${DM_MOODS.join(", ")}
- dm_frame MUST be an integer 0–5
${archBlock}${memBlock}${chapBlock}

MODIFIER RULE:
- If wantModifier=false, output modifier as ALL ZEROS with ruleTag "none".

FORESHADOW MODE:
- If foreshadowOnly=true: do not introduce new mechanics; warn metaphorically only.
`.trim();

    const input = `
Generate the next DM quest node for this player.
If wantModifier=false, deliver story + directive only (modifier zeros).
Player context JSON:
${JSON.stringify(context, null, 2)}

wantModifier = ${wantModifier}
`.trim();

    const key = `quest:${context.seed}:${context.questId}:${context.level}:${context.bankPrimary}:${wantModifier}`;
    const resp = await singleFlight(key, () =>
      openai.responses.create({
        model: MODEL_QUEST,
        instructions,
        input,
        text: { format: { type:"json_schema", name:"quest_node", strict:true, schema: QUEST_SCHEMA } },
        max_output_tokens: 240,
      })
    );

    const raw = getOutputText(resp);
    if (!raw) return fail(res, 502, "LLM returned empty output", {});

    const parsed = safeJsonParse(raw, "quest-node");
    if (!parsed.ok) {
      console.error("❌ quest-node JSON parse failed:", parsed.parseMessage, "| raw:", parsed.raw?.slice(0, 800));
      return fail(res, 502, "The lab returned an unreadable response.", null);
    }

    const payload = parsed.value;

    // --- Anti-repeat guard: normalize used_voice_ids and reduce catchphrase spam ---
if (!Array.isArray(payload.used_voice_ids)) payload.used_voice_ids = [];

const lower = (s) => String(s || "").toLowerCase();
const recent = new Set(payload.used_voice_ids.map(lower));

// If model used "listen, genius" too often, force it out by rewriting this node once.
const tooCommon = lower([payload.dm_intro, payload.dm_midpoint, payload.dm_verdict].join(" ")).includes("listen, genius");
if (tooCommon && recent.has("catch:listen_genius")) {
  // Remove the phrase without breaking the rest of the line.
  payload.dm_intro = String(payload.dm_intro || "").replace(/listen,\s*genius…?/ig, "").trim();
  payload.dm_midpoint = String(payload.dm_midpoint || "").replace(/listen,\s*genius…?/ig, "").trim();
  payload.dm_verdict = String(payload.dm_verdict || "").replace(/listen,\s*genius…?/ig, "").trim();
}

// Tag usage so the client can remember it
const full = lower([payload.dm_intro, payload.dm_midpoint, payload.dm_verdict].join(" "));
if (full.includes("listen, genius")) payload.used_voice_ids.push("catch:listen_genius");


    if (typeof payload.dm_verdict !== "string" || !payload.dm_verdict.includes(DM_SIGNATURE)) {
      return fail(res, 400, "LLM voice payload failed validation", ["dm_verdict: missing signature token (risk of tone drift)"]);
    }

if (!wantModifier) payload.modifier = normalizeModifier(ZERO_MOD);
else payload.modifier = normalizeModifier(payload.modifier);

    const fullText = [payload.quest_title, payload.dm_intro, payload.dm_midpoint, payload.dm_verdict].join(" ");
    if (violatesVoice(fullText)) {
      return fail(res, 400, "LLM voice drift: forbidden-topic detected", ["Detected finance/corporate language. Voice lock violation."]);
    }

    return ok(res, { payload });
  } catch (err) {
    console.error("❌ /api/quest-node error:", err); // full detail stays in server logs
    if (err?.status === 429) res.set("Retry-After", "20");
    const status = Number(err?.status) || 500;
    return fail(res, status, status === 429 ? "Rate limited. Try again shortly." : "The lab could not complete that request.", null);
  }
});

app.post("/api/level-recipe", async (req, res) => {
  try {
    if (!requireApiKey(res)) return;
    const voiceLock = voiceLockOrFail(res);
    if (!voiceLock) return;

    const context = normalizeContext(req.body);
    const required = ["act","questId","bankPrimary","bankConfidence","seed","level"];
    const missing = required.filter(k => context[k] === undefined || context[k] === null || context[k] === "");
    if (missing.length) return fail(res, 400, "Missing required fields", missing);

    const incomingMod = normalizeModifier(context.modifier);

    const instructions = `
${voiceLock}

${fewshotsBlock()}

You design a "bottle fill / water sort" puzzle level recipe.
Return ONLY JSON matching schema. Keep lore punchy and in-lab.
HARD BAN: finance/corporate language. BANK is personality framework only.

IMPORTANT:
- You MUST obey modifier deltas for THIS level.
- Make it solvable: include emptyBottles.
`.trim();

    const input = `
Generate the next level recipe.
Player context JSON:
${JSON.stringify({
  act: context.act,
  questId: context.questId,
  level: context.level,
  bankPrimary: context.bankPrimary,
  bankConfidence: context.bankConfidence,
  sinTags: context.sinTags || [],
  seed: context.seed
}, null, 2)}

Gameplay modifier deltas (apply to THIS recipe):
${JSON.stringify(incomingMod, null, 2)}

Return appliedModifier equal to these deltas (same object).
`.trim();

    const key = `recipe:${context.seed}:${context.questId}:${context.level}:${context.bankPrimary}`;
    const resp = await singleFlight(key, () =>
      openai.responses.create({
        model: MODEL_RECIPE,
        instructions,
        input,
        text: { format: { type:"json_schema", name:"level_recipe", strict:true, schema: RECIPE_SCHEMA } },
        max_output_tokens: 850,
      })
    );

    const raw = getOutputText(resp);
    if (!raw) return fail(res, 502, "LLM returned empty output", {});

    const parsed = safeJsonParse(raw, "level-recipe");
    if (!parsed.ok) {
      console.error("❌ level-recipe JSON parse failed:", parsed.parseMessage, "| raw:", parsed.raw?.slice(0, 800));
      return fail(res, 502, "The lab returned an unreadable response.", null);
    }

    const recipe = parsed.value;
    const checkText = [recipe.title, recipe.lore, ...(recipe.bonuses||[]), ...(recipe.constraints||[])].join(" ");
    if (violatesVoice(checkText)) {
      return fail(res, 400, "LLM voice drift: forbidden-topic detected", ["Detected finance/corporate language in recipe text."]);
    }

    return ok(res, { payload: recipe });
  } catch (err) {
    console.error("❌ /api/level-recipe error:", err); // full detail stays in server logs
    if (err?.status === 429) res.set("Retry-After", "20");
    const status = Number(err?.status) || 500;
    return fail(res, status, status === 429 ? "Rate limited. Try again shortly." : "The lab could not complete that request.", null);
  }
});

app.listen(PORT, () => {
  console.log(`✅ MA Bottle Fill API listening on :${PORT}`);
});
