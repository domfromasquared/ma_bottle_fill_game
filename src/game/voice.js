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

export const COACH = ["Lift the glowing vessel.", "Now the other one. Like settles only on like.", "Good. Keep going until every vessel holds one element."];

export const LESSONS = {
  veil: { title: "Veiled vessels.", mood: "amused", pages: ["Some of these keep secrets. You will see the surface and nothing beneath it.", "Pour the surface away and the next layer admits what it is. Assume it disagrees with you."] },
  instability: { title: "They tremble now.", mood: "encouraging", pages: ["A full vessel of mixed elements wants attention. Ignore it for long enough and it begins to shake.", "Pour from it, and it settles. For the moment, shaking is all it does. For the moment."] },
  collapse: { title: "The courtesy ends.", mood: "annoyed", pages: ["Until today a neglected vessel only complained.", "From here on, it breaks, and the trial breaks with it. When one trembles, deal with it."] },
  keystone: { title: "Cork and wax.", mood: "impressed", pages: ["A corked vessel gives nothing and takes nothing.", "The wax carries a symbol. Complete that element, in any vessel, and every cork on the table lets go."] },
  reaction: (key) => { const r = ruleOf(key); return { title: `${r.name}.`, mood: "frustrated", pages: [`One element on this table arrived without its partner. ${elementName(r.element)}, and no ${r.needs.join(" or ")} anywhere.`, `Left loose, it turns to ${r.result}. Seal ${elementName(r.element)} in a single vessel before the count at the top runs out.`] }; },
};

export const RELICS = {
  key: { name: "Decoherence Key", img: "key", verb: "Turn the key", what: "Opens every corked vessel on the table, keystone or no keystone.", line: "Use when you know the seal is the problem.", none: "Nothing here is corked.", spent: "The key has turned. It does not turn twice." },
  rewind: { name: "Temporal Retraction Vial", img: "rewind", verb: "Retract", what: "Takes back your last pour, including the time it cost you.", line: "Fixes impulsive moves without restarting.", none: "Nothing to take back yet.", spent: "The vial is dry. Live with your choices." },
  vessel: { name: "Equilibrium Vessel", img: "vessel", verb: "Set it down", what: "Adds one empty vessel to the table for the rest of this trial.", line: "Prevents deadlock. Does not solve the puzzle.", none: "The table is full.", spent: "There is no more glass to give you." },
  counsel: { name: "Counsel", verb: "Ask him", what: "He shows you the next pour. Ask as often as you like, but a counselled trial cannot earn its third star.", line: "Since you asked." },
};

const W2 = {
  A: ["You ignore a full mixed vessel and call it ‘momentum’? Adorable.", "Speed without attention breeds instability. Touch it. Now.", "Your pace is impressive. Your discipline is not."],
  B: ["Structure decays when you abandon it.", "Order is maintained, never assumed. Return to the neglected vessel.", "You left a mixed system unattended. Blueprint failure."],
  N: ["That vessel is shaking because it’s been neglected. Calm it down.", "Stability requires care. Don’t abandon a mixed vessel.", "You’re close. But you’re leaving chaos unattended."],
  K: ["A mixed vessel left untouched becomes unstable. Yes, it’s your fault.", "Predictable. Neglected systems degrade. Intervene.", "You can compute anything except consequences."],
};
const W3 = {
  A: ["Final warning. That vessel is about to blow your ‘strategy’ apart.", "This is not a race. It’s a ritual. Stabilize it."],
  B: ["Blueprints fail at the unattended step. Fix the unstable vessel.", "Your plan is leaking. Stabilize it, now."],
  N: ["One vessel is screaming for attention. Calm it down.", "Care first. Then elegance. Stabilize it."],
  K: ["You created a failure condition and then watched it shake. Genius.", "Stabilize it. Or enjoy the collapse."],
};
export const warning = (stage, bank) => { const a = (stage >= 3 ? W3 : W2)[bank]; return a[Math.floor(Math.random() * a.length)]; };
export const COMBOS = [null, null, "Two at once. Don’t get used to it.", "Three. Now you’re showing off.", "Four. I may have to write this down.", "I have run out of numbers I respect."];
export const REFUSED = { cork: "Corked. It gives nothing and takes nothing.", capacity: "That vessel is full.", rule: "Like settles only on like.", sealed: "That one is finished. Leave it be.", empty: "There is nothing in it to pour." };
export const FUSE = (el, res, n) => (n === 5 ? `${el} is turning. Five pours.` : n === 2 ? `Two pours before ${res}.` : null);

const STUCK = {
  A: { mood: "annoyed", title: "Out of moves.", pages: ["Action without aim. You brute-forced the ritual into a wall.", "Fewer pours. More intent."] },
  B: { mood: "disappointed", title: "Protocol failure.", pages: ["You tried to solve chaos without structure.", "Plan two pours ahead. Minimum."] },
  N: { mood: "encouraging", title: "No moves left.", pages: ["Breathe.", "You’re close, but you protected the wrong stacks. Calm hands. Clean pours."] },
  K: { mood: "amused", title: "No legal pours remain.", pages: ["Ah. Classic. You constructed a perfectly unsolvable state.", "Respect the constraints before you pour."] },
};
export function failure(kind, bank, thesisKey) {
  if (kind === "collapse") return { mood: "furious", title: "Collapse.", pages: ["You left a mixed vessel unattended long enough to destabilize the entire protocol.", "This time, touch the problem before it becomes the problem."] };
  if (kind === "reaction") { const r = ruleOf(thesisKey); return { mood: "frustrated", title: `${r.result}.`, pages: [`${r.name}. You left ${elementName(r.element)} loose until it stopped being ${elementName(r.element)}.`, "Seal it first. Admire the rest of the table later."] }; }
  return STUCK[bank] || STUCK.K;
}
export const DEAD_END = "This arrangement cannot be saved.";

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
