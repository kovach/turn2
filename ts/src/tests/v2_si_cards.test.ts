import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { powerCards } from "../si-cards.js";

const src = readFileSync(
  new URL("../../../si/game/si-game.t", import.meta.url),
  "utf8",
);
const cards = powerCards(src);
assert.equal(cards.length, 8);
for (const c of cards) {
  assert.equal(c.rules[0], src.split("\n")[c.line - 1]);
  assert(c.rules[0]!.includes(` ${c.id} `));
  assert(c.elements.length && c.target && c.effect);
}
const bounty = cards.find((c) => c.id === "rivers-bounty")!;
assert.equal(bounty.name, "River's Bounty");
assert.equal(bounty.cost, "0");
assert.equal(bounty.range, "0");
assert.deepEqual(bounty.elements, ["sun", "water", "animal"]);
assert(bounty.rules.some((l) => l.startsWith("bounty-check ")));
assert(!bounty.rules.some((l) => l.includes("uncanny-melting")));
assert.equal(cards.find((c) => c.id === "devouring-ants")!.rules.length, 8);
console.log(
  "PASS: Spirit Island card browser includes card-specific helper rules",
);
