// Small DOM helpers. Text always goes in as text, never as markup.
export const $ = (id) => document.getElementById(id);
export function el(tag, props = {}, ...kids) {
  const [t, ...cls] = tag.split("."), n = document.createElement(t || "div"); if (cls.length) n.className = cls.join(" ");
  for (const [k, v] of Object.entries(props)) { if (v === undefined || v === null || v === false) continue; if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (k === "style") for (const [p, q] of Object.entries(v)) n.style.setProperty(p, q); else if (k in n && k !== "list") n[k] = v; else n.setAttribute(k, v === true ? "" : v); }
  n.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false)); return n;
}
export function svg(d, box = 24) { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", `0 0 ${box} ${box}`); s.setAttribute("aria-hidden", "true"); for (const q of [].concat(d)) { const p = document.createElementNS(s.namespaceURI, "path"); p.setAttribute("d", q); s.append(p); } return s; }
export const STAR = "M12 1.8l2.5 6.9 7.3.3-5.7 4.6 2 7.1L12 16.6l-6.1 4.1 2-7.1L2.2 9l7.3-.3z";
export const star = (on, cls = "") => { const s = svg(STAR); s.setAttribute("class", `star ${on ? "on" : ""} ${cls}`); return s; };
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
