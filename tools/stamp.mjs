// node tools/stamp.mjs          write the release stamp into index.html (run before every push)
// node tools/stamp.mjs --check  fail if index.html carries an old stamp
// The stamp gives every script and the stylesheet a new address per release, so a browser can
// never run a saved copy of one file against a new copy of another.
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
const root = new URL("../", import.meta.url), read = (f) => readFileSync(new URL(f, root), "utf8");
const js = ["element_schema.js", ...readdirSync(new URL("src/", root), { recursive: true }).filter((f) => f.endsWith(".js")).map((f) => `src/${f}`).sort()];
const hash = createHash("sha256"); for (const f of [...js, "assets/styles.css"]) hash.update(f).update(read(f)); const v = hash.digest("hex").slice(0, 10);
const map = `<script type="importmap">${JSON.stringify({ imports: Object.fromEntries(js.map((f) => [`./${f}`, `./${f}?v=${v}`])) })}</script>`;
const was = read("index.html"), now = was.replace(/<script type="importmap">.*?<\/script>/s, () => map).replace(/(src\/game\/app\.js|assets\/styles\.css)(\?v=\w+)?(?=" ?(\/>|>))/g, `$1?v=${v}`);
if (process.argv.includes("--check")) { if (was !== now) { console.error("FAIL: index.html has an old release stamp. Run: node tools/stamp.mjs"); process.exit(1); } console.log("PASS: release stamp", v); }
else { writeFileSync(new URL("index.html", root), now); console.log("stamped", v); }
