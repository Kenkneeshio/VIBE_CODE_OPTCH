import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { baseCode, readDeck, generateDeck } from "../deck-box.mjs";
const json = (file) =>
  JSON.parse(readFileSync(new URL("../data/" + file, import.meta.url), "utf8"));
const cards = json("cards.json"),
  prints = json("oppp-print-codes.json"),
  templates = json("decks.json");
const practice = new Set(
  Object.values(templates).flatMap((d) => [d.leader, ...Object.keys(d.cards)]),
);
const parse = (text) => readDeck(text, cards, prints, practice);
test("mixed numbered printings, DON!! variants and back layout round-trip in order", () => {
  const lines = [
    "1xST01-001AA1",
    "2xOP01-025AA2",
    "1xBACK-NONE",
    "2xOP01-025",
    "1xBACK-NONE",
    "10xDON-155AA",
  ];
  const d = parse(lines.join("\r\n"));
  assert.equal(d.text, lines.join("\n"));
  assert.deepEqual(d.mainCards, { "OP01-025AA2": 2, "OP01-025": 2 });
  assert.equal(d.don, 10);
  assert.equal(d.leaderPrint, "ST01-001AA1");
  assert.ok(
    parse(d.text + "\n1xOP01-025AA").issues.some((s) =>
      s.includes("exceeds four"),
    ),
  );
  assert.throws(() => parse("1xOP01-025AA999"), /printing/);
  assert.throws(() => parse("1xOP01-025_p1"), /OPPP code/);
});
test("each catalog leader generates a 50-card color-matched list with supported print labels", () => {
  for (const c of Object.values(cards).filter((c) => c.kind === "LEADER")) {
    const d = generateDeck(c.id, cards, prints, templates, practice, true);
    assert.equal(d.leader, c.id);
    assert.equal(d.main, 50);
    assert.equal(d.don, c.id === "OP15-058" ? 6 : 10);
    assert.equal(d.playable, Object.hasOwn(templates, c.id));
    for (const [code, n] of Object.entries(d.mainCards)) {
      assert.ok(n >= 1 && n <= 4);
      assert.ok(
        cards[baseCode(code)].color
          .split("/")
          .every((color) => c.color.split("/").includes(color)),
      );
      const record = cards[baseCode(code)];
      if (c.id === "OP12-001") assert.ok(record.cost < 5);
      if (c.id === "OP13-079" && record.kind === "EVENT")
        assert.ok(record.cost < 2);
      if (c.id === "P-117")
        assert.ok(record.traits.split("/").includes("East Blue"));
      if (baseCode(code) !== code) assert.ok(prints[code]);
    }
  }
});
