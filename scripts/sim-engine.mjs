import { readFileSync } from "node:fs";
import { initialize } from "../public/preload-engine.mjs";
export { game } from "../public/preload-engine.mjs";
const json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
export const { decks, audit } = initialize(
  json("../data/cards.json"),
  json("../public/preloaded-decks.json"),
);
