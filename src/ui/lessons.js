// src/ui/lessons.js
// Teaching. One card per mechanic: a small looping demonstration, what it is, what to do.
// The same cards make up "How to play", so anything skipped can be read again.
import { el } from "./dom.js";
import { sheet } from "./sheets.js";
import { ELEMENTS } from "../../element_schema.js";
import { symbolOf } from "../game/voice.js";
import { getSave, patchSave } from "../game/save.js";
import { UNLOCK } from "../core/levels.js";

const EL = { E: "EM", T: "TI", P: "PR" }, CAP = 4;

/* Frames of a demonstration. v: vessels, bottom to top. at: where the finger is. up: lifted
   vessel. veil: layers still hidden, per vessel. cork, shake, broke: vessel index. n: count. */
export const CARDS = {
  basics: {
    title: "How it works", mood: "encouraging",
    rules: ["Tap a vessel to pick it up. Tap another to pour.", "A colour can land on the same colour, or in an empty vessel.", "You win when every vessel holds a single colour."],
    quip: "One vessel, one element. The rest is patience.",
    frames: [
      { v: ["EETT", "TTEE", ""], at: 0, up: 0, say: "Tap to pick up" }, { v: ["EETT", "TTEE", ""], at: 2, up: 0, say: "Tap to pour" }, { v: ["EE", "TTEE", "TT"], say: "The top colour moves" },
      { v: ["EE", "TTEE", "TT"], at: 1, up: 1, say: "Blue is on top here" }, { v: ["EE", "TTEE", "TT"], at: 0, up: 1, say: "Blue can land on blue" }, { v: ["EEEE", "TT", "TT"], say: "One vessel finished" },
      { v: ["EEEE", "TT", "TT"], at: 1, up: 1, say: "Orange on orange" }, { v: ["EEEE", "", "TTTT"], say: "All sorted. You win" }, { v: ["EEEE", "", "TTTT"], say: "All sorted. You win" },
    ],
  },
  veil: {
    title: "Veiled vessels", mood: "amused",
    rules: ["You can only see the top colour. A ? hides the rest.", "Pour the top colour off and the next one shows itself."],
    quip: "Assume whatever is under there disagrees with you.",
    frames: [
      { v: ["TPTE", "EEE", ""], veil: [3], say: "Only the top is showing" }, { v: ["TPTE", "EEE", ""], veil: [3], at: 0, up: 0, say: "Pour it off" }, { v: ["TPT", "EEEE", ""], veil: [2], say: "The next colour appears" },
      { v: ["TPT", "EEEE", ""], veil: [2], at: 0, up: 0, say: "And again" }, { v: ["TP", "EEEE", "T"], veil: [1], say: "One layer at a time" }, { v: ["TP", "EEEE", "T"], veil: [1], say: "One layer at a time" },
    ],
  },
  instability: {
    title: "Shaking vessels", mood: "encouraging",
    rules: ["Different elements don’t get along. Packed into one full vessel, they react and turn volatile.", "Leave that mix alone for too many pours and the vessel starts to shake.", "Pour some out to relieve the pressure, and it settles."],
    quip: "Incompatible things in a sealed room. I’ve sat in that meeting.",
    frames: [
      { v: ["TPET", "EEE", "TT"], say: "A full, incompatible mix" }, { v: ["TPET", "EEE", "TT"], shake: 0, say: "Left alone, it reacts" }, { v: ["TPET", "EEE", "TT"], shake: 0, at: 0, up: 0, say: "Pour some out" },
      { v: ["TPE", "EEE", "TTT"], say: "Pressure off. Stable" }, { v: ["TPE", "EEE", "TTT"], say: "Pressure off. Stable" },
    ],
  },
  collapse: {
    title: "Now they break", mood: "annoyed",
    rules: ["The mixes are more volatile now. If a shaking vessel keeps reacting, it bursts and the trial is lost.", "When one shakes, pour some out within the next few pours."],
    quip: "The courtesy has ended.",
    frames: [
      { v: ["TPET", "EEE", "TT"], shake: 0, say: "Volatile: act now" }, { v: ["TPET", "EEE", "TT"], shake: 0, at: 0, up: 0, say: "Pour some out" }, { v: ["TPE", "EEE", "TTT"], say: "Safe" }, { v: ["TPE", "EEE", "TTT"], say: "Safe" },
      { v: ["TPET", "EEE", "TT"], shake: 0, say: "Let it react…" }, { v: ["TPET", "EEE", "TT"], broke: 0, say: "…and it bursts" }, { v: ["TPET", "EEE", "TT"], broke: 0, say: "Trial lost" },
    ],
  },
  keystone: {
    title: "Corked vessels", mood: "impressed",
    rules: ["You can’t pour into or out of a corked vessel.", "Fill any vessel with the element shown on the seal, and every cork opens.", "Or use the Key. You get one per trial."],
    quip: "Look at the wax before you look at the liquid.",
    frames: [
      { v: ["PEPE", "TTT", "ET"], cork: 0, seal: "T", say: "Corked, marked Ti" }, { v: ["PEPE", "TTT", "ET"], cork: 0, seal: "T", at: 2, up: 2, say: "So finish Ti first" }, { v: ["PEPE", "TTTT", "E"], cork: 0, seal: "T", say: "Ti is finished" },
      { v: ["PEPE", "TTTT", "E"], say: "The cork opens" }, { v: ["PEP", "TTTT", "EE"], say: "Now you can use it" }, { v: ["PEP", "TTTT", "EE"], say: "Now you can use it" },
    ],
  },
  reaction: {
    title: "The countdown", mood: "frustrated",
    rules: ["One element on this table is about to turn. It’s named at the top, with the pours you have left.", "Fill a vessel with it before the count reaches zero, or the trial is lost.", "Once it’s finished, the count stops."],
    quip: "Do that one first. Admire the rest of the table later.",
    frames: [
      { v: ["ET", "TTT", "PPE"], n: 3, say: "Three pours left for Ti" }, { v: ["ETP", "TTT", "PPE"], n: 2, say: "Every pour counts down" }, { v: ["ET", "TTT", "PPEP"], n: 1, say: "One left…" },
      { v: ["ET", "TTT", "PPEP"], n: 1, at: 0, up: 0, say: "Finish Ti" }, { v: ["E", "TTTT", "PPEP"], n: 0, say: "The count stops" }, { v: ["E", "TTTT", "PPEP"], n: 0, say: "The count stops" },
    ],
  },
};
const TOOLS = [["rewind", "Rewind", "Takes back your last pour."], ["vessel", "Vessel", "Adds an empty vessel. Good when you run out of room."], ["key", "Key", "Opens every cork on the table."], ["counsel_ready", "Counsel", "He shows you the next pour. Ask as often as you like, but that trial can’t earn its third star."]];

/* ---------------- The demonstration ---------------- */
export function handIcon() {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"), p = document.createElementNS(s.namespaceURI, "path"); s.setAttribute("viewBox", "0 0 32 40"); s.setAttribute("aria-hidden", "true");
  p.setAttribute("d", "M12 3.5a3 3 0 016 0V16l1-.2a3 3 0 013.3 1.7 3 3 0 013.6 1.9 2.8 2.8 0 013.6 2.7V28c0 6-4 10-10 10h-2c-4 0-6.500-2-8.500-5.500L3.600 25.500c-1.500-2.700 1.700-5.300 4.200-3.200L12 26z"); s.append(p); return s;
}
export function demo(kind) {
  const { frames } = CARDS[kind], box = el("div.demo", { "aria-hidden": "true" }), row = el("div.vials"), say = el("p.say"), chip = el("b.count"), hand = el("i.finger", {}, handIcon());
  const vials = frames[0].v.map(() => { const slots = Array.from({ length: CAP }, () => el("span", {}, el("em"))), wax = el("u"), n = el("div.vial", {}, wax, el("div.glass", {}, slots)); row.append(n); return { n, slots, wax }; });
  row.append(hand); if (frames[0].n !== undefined) box.append(chip); box.append(row, say); let k = 0, timer = 0;
  const show = (f) => {
    f.v.forEach((str, i) => {
      const { n, slots, wax } = vials[i], hid = f.veil?.[i] || 0; n.classList.toggle("up", f.up === i); n.classList.toggle("shake", f.shake === i); n.classList.toggle("broke", f.broke === i); n.classList.toggle("corked", f.cork === i);
      n.classList.toggle("full", str.length === CAP && [...str].every((c) => c === str[0])); wax.textContent = f.cork === i ? symbolOf(EL[f.seal]) : "";
      slots.forEach((s, j) => { const c = str[j], veiled = c && j < hid; s.classList.toggle("on", !!c); s.classList.toggle("veiled", !!veiled); if (c) { s.style.setProperty("--c", ELEMENTS[EL[c]].color); s.firstChild.textContent = veiled ? "?" : symbolOf(EL[c]); } });
    });
    hand.classList.toggle("on", f.at !== undefined); if (f.at !== undefined) hand.style.setProperty("--i", f.at);
    say.textContent = f.say; if (f.n !== undefined) { chip.textContent = f.n ? `Finish Ti: ${f.n} left` : "Ti is safe"; chip.classList.toggle("safe", !f.n); }
  };
  row.style.setProperty("--n", vials.length); show(frames[0]);
  const tick = () => { if (!box.isConnected) return; k = (k + 1) % frames.length; show(frames[k]); timer = setTimeout(tick, 1500); };
  box.play = () => { clearTimeout(timer); k = 0; show(frames[0]); timer = setTimeout(tick, 1500); }; return box;
}
const rules = (c) => el("ul.rules", {}, c.rules.map((r) => el("li", { textContent: r })));

// Resolves when the card is closed, however it is closed.
export function openLesson(kind) {
  const c = CARDS[kind], show = demo(kind), ok = el("button.btn.primary", { textContent: "Got it", onclick: () => d.close() });
  const d = sheet(c.title, "lesson", [show, rules(c), el("p.quip", {}, el("i", { style: { "background-image": `url(./assets/ma/${c.mood}.webp)` } }), el("span", { textContent: c.quip })), ok]);
  show.play(); ok.focus({ preventScroll: true }); return new Promise((r) => d.addEventListener("close", r, { once: true }));
}

/* ---------------- How to play ---------------- */
export function openGuide() {
  const s = getSave(), top = s.progress.highestLevel || 1, met = (k) => s.seen[k] || top > { ...UNLOCK, collapse: UNLOCK.instability + 2 }[k];
  const topic = (title, body, play, open) => { const d = el("details.topic", { open }, el("summary", { textContent: title }), el("div", {}, body)); if (play) { d.addEventListener("toggle", () => d.open && play.play()); if (open) requestAnimationFrame(() => play.play()); } return d; };
  const card = (k, open) => { const x = demo(k); return topic(CARDS[k].title, [x, rules(CARDS[k])], x, open); }, laws = ["veil", "instability", "collapse", "keystone", "reaction"], known = laws.filter(met);
  const again = el("button.btn.quiet", { textContent: "Teach me again as I play", onclick: () => { patchSave((x) => { x.seen = { relearn: 1 }; }); again.textContent = "Done. Lessons will show again"; again.disabled = true; } });
  sheet("How to play", "guide", [
    card("basics", true),
    topic("Stars", el("ul.rules", {}, ["Fewer pours earn more stars. The number at the top is your pours, then the most you can use and keep the stars showing.", "You always pass, even with one star."].map((t) => el("li", { textContent: t })))),
    topic("The four tools", el("div.tools", {}, TOOLS.map(([img, name, what]) => el("div", {}, el("img", { src: `./assets/relics/${img}.webp`, alt: "" }), el("p", {}, el("b", { textContent: name }), what))))),
    ...known.map((k) => card(k)), known.length < laws.length && el("p.empty", { textContent: "More rules appear as you descend. Each one is explained when it does." }), again,
  ]);
}
