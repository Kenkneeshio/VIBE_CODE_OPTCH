import {readFileSync} from "node:fs";
import {cardClassification, coverage} from "../catalog-game.mjs";

// Use the same bootstrapped definitions and local overrides as live matches.
const catalog = JSON.parse(readFileSync(new URL("../data/cards.json", import.meta.url)));
const records = {};
for (const {id, errors} of coverage(Object.keys(catalog))) {
  const {effectSchema, keywords} = cardClassification(id);
  records[id] = {schema: effectSchema, keywords, errors};
}
process.stdout.write(JSON.stringify(records));
