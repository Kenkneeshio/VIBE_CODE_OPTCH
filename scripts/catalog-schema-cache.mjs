import { injectSchemasIntoCardDb as validateAndDerive } from "pinned-optcg-registry";

// Catalog inputs are immutable for the life of a server. A different object
// (including a caller's replacement schema) takes the original validation path.
const checked = new WeakMap();
export function primeCatalogDefinitions(definitions) {
  const prepared = new Map(definitions);
  validateAndDerive(prepared);
  for (const [id, original] of definitions)
    checked.set(original, prepared.get(id));
}
export function injectSchemasIntoCardDb(cards) {
  for (const [id, original] of cards)
    if (checked.get(original)?.id !== id) return validateAndDerive(cards);
  for (const [id, original] of cards) {
    const entry = checked.get(original);
    cards.set(id, { ...entry, keywords: { ...entry.keywords } });
  }
}
