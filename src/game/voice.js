// src/game/voice.js
// Everything the Marketing Alchemist says that is not a quest node. Short, dry, useful.
import { ELEMENTS, THESES } from "../../element_schema.js";

export const elementName = (s) => ELEMENTS[s]?.name || s;
export const symbolOf = (s) => s[0] + s[1].toLowerCase();
const cap = (w) => w[0] + w.slice(1).toLowerCase();
export function ruleOf(thesisKey) {
  const t = THESES[thesisKey], r = t.illegal_rule, need = r.required ? [r.required] : r.required_any_of;
  return { name: t.name, element: r.element, needs: need.map(elementName), result: cap(r.result), lesson: String(t.default_teaching).replace(/_/g, " ") };
}

export const INTRO = {
  title: "At last.",
  pages: ["Welcome to The Balance Protocol.", "There is a flaw in the lab. The mixtures are unstable, and the last person I trusted with them went into consulting.", "You will restore order. One vessel, one element. No exceptions.", "Tell me… what do I call you?"],
};
export const roast = (n) => [`“${n}”? And you felt comfortable submitting that.`, `“${n}”… We’ll unpack that later.`, `“${n}”… We’ll compensate for this decision.`, `“${n}”… Yes. That tracks.`][Math.floor(Math.random() * 4)];
export const AFTER_NAME = (n) => [`Fine. ${n} it is.`, "The Balance Protocol doesn’t reward “busy.” It rewards alignment."];

// Plain instructions, spoken while a hand points at the thing itself.
export const GUIDE = {
  lift: ["Tap this vessel to pick it up.", (e) => `Now tap this one. ${e} is on top.`, "Pick this one up."],
  pour: (e, empty) => (empty ? "Now tap the empty one. The top colour pours across." : `Tap here. ${e} can land on ${e}.`),
  goal: "Good. Keep going until every vessel holds one colour.",
};
export const TIPS = {
  stars: (n) => `Fewer pours, more stars. Finish within ${n} to keep all three.`,
  rewind: (n) => `Poured the wrong one? Rewind takes it back. You have ${n}.`,
  counsel: "Stuck? Tap Counsel to see the next pour. It costs the third star.",
  vessel: "Out of room? This adds an empty vessel. One per trial.",
  veil: "This one is veiled. Pour off the top colour to see the next.",
  instability: "These elements don’t mix. Leave a full vessel of them too long and it turns volatile.",
  collapse: "A shaking vessel is a volatile mix. Pour some out before it bursts.",
  keystone: (e) => `Corked. Fill a vessel with ${e} to open it.`,
  reaction: (e) => `Fill a vessel with ${e} before this count runs out.`,
  shaking: (breaks) => `The elements in here are reacting. Pour some out ${breaks ? "before it bursts" : "to settle it"}.`,
};

export const RELICS = {
  key: { name: "Decoherence Key", img: "key", verb: "Turn the key", what: "Opens every corked vessel on the table, keystone or no keystone.", line: "Use when you know the seal is the problem.", none: "Nothing here is corked.", spent: "The key has turned. It does not turn twice." },
  rewind: { name: "Temporal Retraction Vial", img: "rewind", verb: "Retract", what: "Takes back your last pour, including the time it cost you.", line: "Fixes impulsive moves without restarting.", none: "Nothing to take back yet.", spent: "The vial is dry. Live with your choices." },
  vessel: { name: "Equilibrium Vessel", img: "vessel", verb: "Set it down", what: "Adds one empty vessel to the table for the rest of this trial.", line: "Prevents deadlock. Does not solve the puzzle.", none: "The table is full.", spent: "There is no more glass to give you." },
  counsel: { name: "Counsel", verb: "Ask him", what: "He shows you the next pour. Ask as often as you like, but a counselled trial cannot earn its third star.", line: "Since you asked." },
};

const W2 = {
  A: ["Those elements despise each other, and you call it ‘momentum’? Adorable.", "That mix is turning volatile. Pour some out. Now.", "Your pace is impressive. Your discipline is not."],
  B: ["Incompatible elements, one vessel. That was never a stable structure.", "That mix won’t hold itself together. Separate it.", "You left a volatile mix unattended. Blueprint failure."],
  N: ["Those elements can’t stand each other. Give them some room.", "It shakes because the mix is fighting itself. Pour some out.", "You’re close. But you’re leaving chaos unattended."],
  K: ["Incompatible elements react. Yes, it’s your fault.", "Predictable. A volatile mix, left to stew. Intervene.", "You can compute anything except consequences."],
};
const W3 = {
  A: ["Final warning. That vessel is about to blow your ‘strategy’ apart.", "That mix is about to burst. Pour some out."],
  B: ["Blueprints fail at the unattended step. Fix the unstable vessel.", "Your plan is leaking. Stabilize it, now."],
  N: ["That mix is tearing itself apart. Pour some out.", "Care first. Then elegance. Stabilize it."],
  K: ["You let a volatile mix build pressure and then watched it shake. Genius.", "Stabilize it. Or enjoy the collapse."],
};
export const warning = (stage, bank) => { const a = (stage >= 3 ? W3 : W2)[bank]; return a[Math.floor(Math.random() * a.length)]; };
export const COMBOS = [null, null, "Two at once. Don’t get used to it.", "Three. Now you’re showing off.", "Four. I may have to write this down.", "I have run out of numbers I respect."];
export const refused = (why, { from, onto, key }) => ({
  cork: `Corked. Fill a vessel with ${key} and it opens.`, capacity: "That vessel is full. Pour something out of it first.", sealed: "That one is finished. Leave it be.",
  rule: `${from} can’t land on ${onto}. Match the top colour, or use an empty vessel.`, empty: "That one is empty. Pick up a vessel with something in it, then pour it here.",
})[why];
export const FUSE = (el, res, n) => (n === 5 ? `Five pours left. Finish ${el}.` : n === 2 ? `Two pours left. Finish ${el} now, or it turns to ${res}.` : null);

const STUCK = {
  A: { mood: "annoyed", title: "Out of moves.", pages: ["Action without aim. You brute-forced the ritual into a wall.", "Keep one vessel empty and you always have a way out."] },
  B: { mood: "disappointed", title: "Protocol failure.", pages: ["You tried to solve chaos without structure.", "Empty one vessel early and guard it. Then plan two pours ahead. Minimum."] },
  N: { mood: "encouraging", title: "No moves left.", pages: ["Breathe.", "You’re close, but you ran out of room. Try to empty one vessel first, and keep it empty."] },
  K: { mood: "amused", title: "No legal pours remain.", pages: ["Ah. Classic. You constructed a perfectly unsolvable state.", "With no empty vessel there is nowhere to go. Free one early, and keep it."] },
};
export function failure(kind, bank, thesisKey) {
  if (kind === "collapse") return { mood: "furious", title: "Collapse.", pages: ["Those elements were never compatible. You left them packed together until the glass gave out.", "Shaking means the mix has turned volatile. Pour some out, any amount, and the pressure drops."] };
  if (kind === "reaction") { const r = ruleOf(thesisKey); return { mood: "frustrated", title: `${r.result}.`, pages: [`${r.name}. You left ${elementName(r.element)} loose until it stopped being ${elementName(r.element)}.`, `Fill one vessel with ${elementName(r.element)} before the count at the top runs out. Everything else can wait.`] }; }
  return STUCK[bank] || STUCK.K;
}
export const DEAD_END = "There is no way to win from here.";

export const VERDICT = { proud: ["Flawless.", "Not one wasted pour."], impressed: ["Clean work.", "You saw the shape of it before you touched it."], satisfied: ["Adequate.", "The method was… let us call it improvised. But balance is balance."], amused: ["You survived it.", "That was less a ritual than a brawl. And yet the glass holds."] };
export const MILESTONE = {
  proud: { title: "Flawless.", pages: ["Not one wasted pour.", "I’ve watched a hundred hands shake at that vessel. Yours didn’t."] },
  impressed: { title: "Clean work.", pages: ["You saw the shape of it before you touched it.", "That’s the difference between stirring and knowing."] },
  satisfied: { title: "Adequate.", pages: ["The vessels are balanced. The method was… let us call it improvised.", "But balance is balance."] },
  amused: { title: "You survived it.", pages: ["That was less a ritual than a brawl.", "And yet the glass holds. Somehow."] },
};
export function naming(u, arch) {
  if (u.type === "archetype_shift") return { mood: "amused", title: "You have changed.", pages: ["I have watched you become someone new.", `You are ${arch.title} now, one of ${arch.essence}.`, `${arch.trait.name}. ${arch.trait.blurb}`] };
  if (u.type === "archetype_ascended") return { mood: "proud", title: "You have ascended.", pages: ["You have walked this path far enough that it has become you.", `${arch.title}, ascended. ${arch.trait.name} runs deep now.`] };
  return { mood: "impressed", title: "I name you.", pages: ["I have watched your hands long enough to know what you are.", `You are ${arch.title}, one of ${arch.essence}.`, `Carry this: ${arch.trait.name}. ${arch.trait.blurb}`] };
}
export const RESET = { ask: "Erase everything? Name, progress, stars, the Codex. I will not remember you.", done: ["Good. Burn it down.", "We begin again. Clean glass, clean ritual. Try not to disappoint me twice."] };
