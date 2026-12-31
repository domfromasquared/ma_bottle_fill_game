// src/ui/speech.js
// The Alchemist on stage: portrait in the canvas, words in the DOM. say() resolves with the
// value of whichever choice the player made.
import { $, el } from "./dom.js";
import { prefersReducedMotion } from "../game/motion.js";

export class Speech {
  constructor(gfx, audio) { this.gfx = gfx; this.audio = audio; this.open = false; $("say").addEventListener("pointerdown", (e) => { if (!e.target.closest("button,input")) this._advance?.(); }); }

  frame() { // where he stands, for this window shape
    const W = innerWidth, H = innerHeight, wide = W > H * 1.05 && W > 760;
    if (wide) { const h = Math.min(H * 0.98, 1000), w = h * 0.703; return [Math.max(W * 0.02, W * 0.5 - w * 1.02), H - h * 0.985, w, h]; }
    const h = Math.min(H * 0.74, (W * 1.12) / 0.703), w = h * 0.703; return [(W - w) / 2, Math.max(H * 0.03, H * 0.66 - h * 0.86), w, h];
  }
  async say({ mood = "encouraging", title, pages, choices = [{ label: "Continue" }], input, onSubmit, keep }) {
    const box = $("say"), text = $("sText"), acts = $("sActs"), extra = $("sExtra"), g = this.gfx, back = document.activeElement;
    this.open = true; this.mood = mood; document.body.classList.add("speaking"); box.hidden = false; requestAnimationFrame(() => box.classList.add("on"));
    g.focusTo = 1; g.showMA(mood, this.frame()); this.audio.whoosh(); $("sTitle").textContent = title; acts.replaceChildren(); extra.replaceChildren();
    let result;
    for (let p = 0; p < pages.length; p++) {
      const last = p === pages.length - 1; acts.replaceChildren(); const since = Date.now(), read = () => this.onRead?.(pages[p].split(/\s+/).length, Date.now() - since); await this._type(text, pages[p], mood);
      if (!last) { const next = el("button.more", { "aria-label": "Next", textContent: "▸" }); acts.append(next); next.focus({ preventScroll: true }); await new Promise((r) => { this._advance = r; next.onclick = r; }); this._advance = null; read(); this.audio.ui(); continue; }
      result = await new Promise((done) => {
        let field;
        if (input) { field = el("input", { type: "text", maxLength: input.max, placeholder: input.placeholder, "aria-label": input.placeholder, autocomplete: "off", spellcheck: false, enterKeyHint: "done" }); extra.append(field); field.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); acts.querySelector("button")?.click(); } }; }
        choices.forEach((c, i) => acts.append(el(`button.btn${i || c.quiet ? ".quiet" : ".primary"}`, { textContent: c.label, onclick: () => { this.audio.ui(); done(input ? { choice: c.value, text: field.value.trim() } : c.value); } })));
        (field || acts.querySelector("button"))?.focus({ preventScroll: true });
        if (choices.length === 1 && !input) this._advance = () => acts.querySelector("button")?.click();
      });
      this._advance = null; if (choices.length === 1 && !input) read();
    }
    extra.replaceChildren(); if (!keep) this.close(back); return result;
  }
  close(back) { const box = $("say"); this.open = false; box.classList.remove("on"); document.body.classList.remove("speaking"); this.gfx.focusTo = 0; this.gfx.hideMA(); this.gfx.talk(false); this.onClose?.(); setTimeout(() => { if (!this.open) box.hidden = true; }, 260); back?.isConnected && back.focus?.({ preventScroll: true }); }
  relayout() { if (this.open) this.gfx.ma.rect = this.frame(); }

  _type(node, str, mood) {
    node.replaceChildren(); $("sFull").textContent = str; node.setAttribute("aria-hidden", "true");
    if (prefersReducedMotion()) { node.textContent = str; return Promise.resolve(); }
    // The whole line is laid out up front and revealed, so words never jump between lines.
    const shown = document.createTextNode(""), rest = el("span.ghost", { textContent: str }); node.append(shown, rest); this.gfx.talk(true);
    return new Promise((res) => {
      let i = 0, t; const end = () => { clearTimeout(t); shown.data = str; rest.textContent = ""; this.gfx.talk(false); this._advance = null; res(); };
      const step = () => { const ch = str[i++]; shown.data = str.slice(0, i); rest.textContent = str.slice(i); if (i >= str.length) return end(); if (i % 3 === 1 && /\w/.test(ch)) this.audio.blip(mood); t = setTimeout(step, /[.!?…]/.test(ch) ? 210 : /[,;:]/.test(ch) ? 110 : 19); };
      this._advance = end; t = setTimeout(step, 160);
    });
  }
}
