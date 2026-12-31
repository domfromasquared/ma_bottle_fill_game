// Every element has a complete, readable entry. Run: node tests/lore.test.mjs
import assert from "node:assert/strict";
import { ELEMENTS } from "../element_schema.js";
import { LORE, ROLES } from "../src/game/lore.js";
const parts = { is: 110, how: 330, weak: 90, strong: 110, wrong: 220, ask: 170, quip: 110 };
assert.deepEqual(Object.keys(LORE).sort(), Object.keys(ELEMENTS).sort());
for (const [k, e] of Object.entries(LORE)) { assert.deepEqual(Object.keys(e), Object.keys(parts), k); for (const [p, max] of Object.entries(parts)) assert(e[p].length > 8 && e[p].length <= max && !/[—"']/.test(e[p]), `${k}.${p}: ${e[p].length} characters, or straight quotes`); assert(ROLES[ELEMENTS[k].role], k); }
console.log(`PASS: ${Object.keys(LORE).length} elements explained`);
