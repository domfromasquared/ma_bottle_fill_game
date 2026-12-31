// src/ui/sheets.js
// The books on the shelf: map, codex, chronicle, settings. Each is one <dialog>.
import { $, el, star, svg } from "./dom.js";
import { getSave, patchSave } from "../game/save.js";
import { getCodexView, getChronicle, getArchetype, ARCHETYPES, chapterForLevel } from "../game/progression.js";
import { getName, setName, NAME_MAX, apiBase, setApiBase, defaultApi, readBANK } from "../game/player.js";
import { exportTelemetry, telemetryOff } from "../game/telemetry.js";
import { elementName, symbolOf, ruleOf } from "../game/voice.js";

let audio = null, gfx = null, current = null;
export function initSheets(a, g) { audio = a; gfx = g; }
export const sheetOpen = () => !!current;
export function sheet(title, cls, body, note) {
  current?.close(); const d = el(`dialog.sheet.${cls}`, { "aria-label": title });
  d.append(el("header", {}, el("h2", { textContent: title }), note && el("span.note", { textContent: note }), el("button.round", { "aria-label": "Close", onclick: () => d.close() }, svg("M6 6l12 12M18 6L6 18"))), el("div.body", {}, body));
  d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
  d.addEventListener("close", () => { if (current === d) current = null; gfx.focusTo = document.body.classList.contains("speaking") ? 1 : 0; audio.ui(); d.remove(); });
  document.body.append(d); current = d; gfx.focusTo = 1; audio.whoosh(); d.showModal(); return d;
}

/* ---------------- The Descent (map) ---------------- */
export function openMap(play) {
  const s = getSave(), top = Math.max(1, s.progress.highestLevel || 1), body = [], end = chapterForLevel(top).to; let now = null, sum = 0;
  for (const l of Object.values(s.levels)) sum += l.stars || 0;
  for (let from = 1; from <= end + 1; from += 5) {
    const ch = chapterForLevel(from), sealed = from > top, row = el("div.nodes");
    for (let n = from; n < from + 5; n++) {
      const rec = s.levels[n], state = n === top ? "now" : n < top ? "done" : "locked";
      const b = el(`button.node.${state}`, { disabled: n > top, "aria-label": `Trial ${n}, ${state === "locked" ? "sealed" : state === "now" ? "next" : `${rec?.stars || 0} of 3 stars`}`, onclick: () => { current.close(); play(n); } }, el("b", { textContent: n }), el("span.stars", {}, state === "done" ? [0, 1, 2].map((i) => star(i < (rec?.stars || 0))) : []));
      if (n % 5 === 0) b.classList.add("boss"); if (state === "now") now = b; row.append(b);
    }
    body.push(el(`section.chapter${sealed ? ".sealed" : ""}`, {}, el("p.kick", { textContent: ch.deepening ? "The Deepening" : `Chapter ${ch.id}` }), el("h3", { textContent: sealed ? "Not yet." : ch.deepening ? ch.title.split("— ")[1] : ch.title }), row));
  }
  const d = sheet("The Descent", "map", body, `${sum} ★`); (now || d.querySelector(".node")).scrollIntoView({ block: "center" }); now?.focus({ preventScroll: true });
}

/* ---------------- Codex + Chronicle ---------------- */
const STATE = { locked: "unmet", encountered: "faced", solved: "resolved", survived: "reaction survived" };
const DEED = { collapse: "✷", trap_survived: "◆", clean_streak: "✧", rage: "✵", first_thesis: "✶", archetype_named: "✦", archetype_shift: "↻" };
const BANK = { B: ["Blueprint", "structure, steps"], A: ["Action", "speed, results"], N: ["Nurturing", "support, trust"], K: ["Knowledge", "data, logic"] };
export function openCodex(tab = "Elements") {
  const v = getCodexView(), pages = {
    Elements: () => el("div.elements", {}, v.elements.slice().sort((a, b) => (a.status === "locked") - (b.status === "locked")).map((e) => { const lock = e.status === "locked"; return el(`div.elem.${e.status}`, { style: lock ? {} : { "--c": e.def.color } }, el("b.sym", { textContent: lock ? "?" : symbolOf(e.sym) }), el("div", {}, el("strong", { textContent: lock ? "Undiscovered" : e.def.name }), el("span", { textContent: lock ? "Pour it to learn its nature." : `Teaches ${e.def.teaches.replace(/_/g, " ")}. Punishes ${e.def.punishes.replace(/_/g, " ")}.` }), !lock && el("i.meter", { style: { "--p": Math.min(1, e.poured / 12) }, title: `${Math.min(12, e.poured)} of 12 poured` })), e.status === "mastered" && star(true)); })),
    Trials: () => el("div.trials", {}, v.theses.map((t) => { const lock = t.state === "locked", r = ruleOf(t.key); return el(`div.trial.${t.state}`, {}, el("strong", { textContent: lock ? "An argument yet unmet" : t.def.name }), !lock && el("span", { textContent: `${elementName(r.element)} without ${r.needs.join(" or ")} becomes ${r.result}.` }), el("em", { textContent: STATE[t.state] })); }), v.lessons.length > 0 && el("div.lessons", {}, el("p.kick", { textContent: "Lessons learned" }), v.lessons.map(([k, n]) => el("span.chip", { textContent: `${k.replace(/_/g, " ")} ×${n}` })))),
    Nature: () => { const a = getArchetype(), id = a.identity, r = readBANK(), most = Math.max(...Object.values(r.share)); return el("div.nature", {}, el("h3", { textContent: a.named && id ? id.title : a.tier && id ? `${id.title}?` : "Not yet known" }), el("p", { textContent: a.named && id ? `One of ${id.essence}.` : a.tier && id ? "He senses something in you. He is not ready to say it." : "Keep pouring. He is watching how you do it." }), a.named && id && el("p.trait", {}, el("b", { textContent: id.trait.name }), ` ${id.trait.blurb}`), r.lead && el("div.reading", {}, el("p.kick", { textContent: r.sure < 0.12 ? "Too close to call" : r.sure < 0.3 ? "A lean, so far" : "A clear lean" }), el("p.code", { textContent: r.order.join(" "), "aria-label": `Your order: ${r.order.map((k) => BANK[k][0]).join(", ")}` }), r.why.length > 0 && el("ul.rules", {}, r.why.map((t) => el("li", { textContent: t })))), (r.lead ? r.order : Object.keys(BANK)).map((k) => el(`div.bank${r.lead === k ? ".on" : ""}`, {}, el("b", { textContent: k }), el("div", {}, el("strong", { textContent: BANK[k][0] }), el("span", { textContent: BANK[k][1] }), el("i.meter", { style: { "--p": r.lead ? r.share[k] / most : 0 } })), el("em", { textContent: ARCHETYPES[k].title }))), el("p.fine", { textContent: "Guessed from how you pour, not from a BANK assessment." })); },
    Chronicle: () => { const c = getChronicle(); return el("div.deeds", {}, c.length ? c.map((d) => el("div.deed", {}, el("b", { textContent: DEED[d.kind] || "•" }), el("div", {}, el("strong", { textContent: `You ${d.label}.` }), el("span", { textContent: `Trial ${d.level}, chapter ${chapterForLevel(d.level).id.replace("D", "deepening ")}${d.referenced ? ". He has mentioned it." : ""}` })))) : el("p.empty", { textContent: "No deeds yet. He is watching." })); },
  };
  const tabs = el("div.tabs", { role: "tablist" }), page = el("div.page", { role: "tabpanel" });
  const show = (k) => { for (const b of tabs.children) b.setAttribute("aria-selected", b.textContent === k); page.replaceChildren(pages[k]()); page.scrollTop = 0; };
  for (const k of Object.keys(pages)) tabs.append(el("button", { role: "tab", textContent: k, onclick: () => { audio.ui(); show(k); } }));
  sheet("Codex", "codex", [tabs, page], `${v.mastered} of ${v.totalElements} mastered`); show(tab);
}

/* ---------------- Settings ---------------- */
export function openSettings({ apply, restart, home, reset, guide }) {
  const s = getSave().settings, set = (k, v) => { patchSave((x) => { x.settings[k] = v; }); apply(); };
  const row = (label, ctl, hint) => el("label.row", {}, el("span", {}, label, hint && el("small", { textContent: hint })), ctl);
  const range = (k) => el("input", { type: "range", min: 0, max: 1, step: 0.05, value: s[k], oninput: (e) => { e.target.style.setProperty("--v", e.target.value); set(k, Number(e.target.value)); }, onchange: () => audio.select(0.5), style: { "--v": s[k] } });
  const toggle = (get, put) => el("input", { type: "checkbox", role: "switch", checked: get, onchange: (e) => { audio.ui(); put(e.target.checked); } });
  const pick = (k, opts) => el("select", { onchange: (e) => set(k, e.target.value) }, opts.map(([v, t]) => el("option", { value: v, textContent: t, selected: s[k] === v })));
  const go = (f) => () => { current.close(); f(); };
  const name = el("input", { type: "text", maxLength: NAME_MAX, value: getName(), placeholder: "Acolyte", autocomplete: "off", spellcheck: false, onchange: (e) => { e.target.value = setName(e.target.value); } });
  const api = el("input", { type: "url", value: apiBase(), placeholder: defaultApi, spellcheck: false, onchange: (e) => setApiBase(e.target.value) });
  sheet("Settings", "settings", [
    el("div.acts", {}, el("button.btn.wide", { textContent: "How to play", onclick: go(guide) }), restart && el("button.btn", { textContent: "Restart trial", onclick: go(restart) }), home && el("button.btn.quiet", { textContent: "Leave to title", onclick: go(home) })),
    row("Music", range("music")), row("Effects", range("sfx")),
    row("Element symbols", toggle(s.symbols, (v) => set("symbols", v)), "Printed on the liquid. Helps when colours are close."),
    row("Vibration", toggle(s.haptics, (v) => set("haptics", v))),
    row("Motion", pick("motion", [["auto", "Follow device"], ["full", "Full"], ["reduced", "Reduced"]])),
    row("Graphics", pick("quality", [["auto", "Automatic"], ["high", "High"], ["low", "Battery saver"]])),
    row("Your name", name),
    el("details", {}, el("summary", { textContent: "Advanced" }), row("Story server", api, "Leave it empty to play fully offline."), row("Keep a local play log", toggle(!telemetryOff(), (v) => localStorage.setItem("maTelemetryOff", v ? "0" : "1")), "Stays on this device."), el("div.acts", {}, el("button.btn.quiet", { textContent: "Export play log", onclick: exportTelemetry }), el("button.btn.danger", { textContent: "Erase everything", onclick: go(reset) }))),
  ]);
}

/* ---------------- This trial's argument ---------------- */
export function openThesis(trial) {
  const { spec } = trial, r = ruleOf(spec.thesisKey), seen = new Set(spec.elements.filter((_, c) => trial.board.bottles.some((b, i) => b.some((x, k) => x === c && !trial.hidden[i][k]))));
  sheet(r.name, "thesis", [el("p.lead", { textContent: `${elementName(r.element)} without ${r.needs.join(" or ")} becomes ${r.result}.` }), spec.reaction && el("p", { textContent: trial.reactionSealed ? `${elementName(r.element)} is finished. The count has stopped.` : `Fill a vessel with ${elementName(r.element)} within ${trial.fuse} pours, or the trial is lost.` }), el("p.kick", { textContent: "On this table" }), legend(spec, seen)]);
}
export const legend = (spec, seen) => el("div.elements", {}, spec.elements.map((s) => { const e = getCodexView().elements.find((x) => x.sym === s), hid = seen && !seen.has(s); return el(`div.elem${hid ? ".locked" : ""}`, { style: hid ? {} : { "--c": e.def.color }, "data-sym": s }, el("b.sym", { textContent: hid ? "?" : symbolOf(s) }), el("div", {}, el("strong", { textContent: hid ? "Veiled" : e.def.name }), el("span", { textContent: hid ? "Somewhere beneath the surface." : `Teaches ${e.def.teaches.replace(/_/g, " ")}.` }))); }));

export function openRelic(relic, use) {
  const d = sheet(relic.name, "relicard", [relic.img ? el("img", { src: `./assets/relics/${relic.img}.webp`, alt: "" }) : null, el("p", { textContent: relic.what }), el("button.btn.primary", { textContent: relic.verb, onclick: () => { d.close(); use(); } })]); d.querySelector(".primary").focus();
}
export { $ };
