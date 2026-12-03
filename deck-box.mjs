import { randomInt } from "node:crypto";

export const baseCode = (code) => code.replace(/AA\d*$/, "");
const leaderFilters = {
  "OP12-001": (card) => card.cost < 5,
  "OP13-079": (card) => card.kind !== "EVENT" || card.cost < 2,
  "P-117": (card) => card.traits.split("/").includes("East Blue"),
};
export function eligibleForLeader(leader, card, catalog) {
  return card.kind !== "LEADER" && (!leaderFilters[leader] || leaderFilters[leader](card)) &&
    card.color.split("/").every(color => catalog[leader].color.split("/").includes(color));
}
export const copyLimit = card => card.effect.includes("you may have any number of this card in your deck") ? Infinity : 4;
const cardLine =
  /^(\d+)\s*x\s*([A-Z0-9]+-(?:\d{3}(?:AA\d*)?|DON|LEAD|CARD|NONE))$/i;
const backs = new Set(["BACK-LEAD", "BACK-CARD", "BACK-DON", "BACK-NONE"]);
const linesFor = (counts) =>
  Array.from(counts, ([code, count]) => count + "x" + code).join("\n");

export function readDeck(text, catalog, prints, practice) {
  if (typeof text !== "string" || !text.trim() || text.length > 7000)
    throw Error("Enter an OPPP deck list.");
  const counts = new Map(),
    totals = new Map(),
    leaders = [],
    ordered = [];
  let main = 0,
    don = 0;
  for (const [i, raw] of text.trim().split(/\r?\n/).entries()) {
    if (!raw.trim()) continue;
    const match = raw.trim().match(cardLine);
    if (!match)
      throw Error(
        "Line " +
          (i + 1) +
          " needs a quantity and OPPP code, such as 2xOP01-025AA1.",
      );
    const code = match[2].toUpperCase(),
      id = baseCode(code),
      count = Number(match[1]);
    if (count < 1 || count > 999 || count + (counts.get(code) || 0) > 999)
      throw Error("Invalid quantity for " + code + ".");
    if (
      !(
        Object.hasOwn(catalog, id) ||
        backs.has(code) ||
        (id.startsWith("DON-") && Object.hasOwn(prints, code))
      )
    )
      throw Error(
        "Unknown card or print accessory on line " + (i + 1) + ": " + code,
      );
    if (code !== id && !Object.hasOwn(prints, code))
      throw Error("OPPP has no indexed printing " + code + ".");
    counts.set(code, (counts.get(code) || 0) + count);
    ordered.push(count + "x" + code);
    if (backs.has(code)) continue;
    if (id.startsWith("DON-")) {
      don += count;
      continue;
    }
    totals.set(id, (totals.get(id) || 0) + count);
    if (catalog[id].kind === "LEADER") leaders.push({ code, id, count });
    else main += count;
  }
  const issues = [];
  const leader =
    leaders.length === 1 && leaders[0].count === 1 ? leaders[0] : null;
  if (!leader) issues.push("Choose exactly one Leader.");
  if (main !== 50) issues.push("The main deck has " + main + " of 50 cards.");
  if (don > 10) issues.push("Use at most ten DON!! cards for practice.");
  for (const [id, n] of totals) {
    if (leader && id !== leader.id) {
      const card = catalog[id];
      const colors = catalog[leader.id].color.split("/");
      if (!card.color.split("/").every(color => colors.includes(color)))
        issues.push(id + " is outside the Leader's colors.");
      if (leaderFilters[leader.id] && !leaderFilters[leader.id](card))
        issues.push(id + " does not meet this Leader's deck-building restriction.");
    }
    if (n > copyLimit(catalog[id]))
      issues.push(id + " exceeds four copies across its printings.");
  }
  const unsupported = [...totals.keys()].filter((id) => !practice.has(id));
  if (unsupported.length)
    issues.push(
      "Effects outside the practice pool: " + unsupported.join(", ") + ".",
    );
  const mainCards = Object.fromEntries(
    [...counts].filter(
      ([code]) =>
        catalog[baseCode(code)] && catalog[baseCode(code)].kind !== "LEADER",
    ),
  );
  return {
    text: ordered.join("\n"),
    leader: leader?.id ?? null,
    leaderPrint: leader?.code ?? null,
    main,
    don,
    mainCards,
    issues,
    playable: issues.length === 0,
  };
}

export function generateDeck(
  leader,
  catalog,
  prints,
  templates,
  practice,
  alternate,
) {
  if (!Object.hasOwn(catalog, leader) || catalog[leader].kind !== "LEADER")
    throw Error("Choose a catalog Leader.");
  const pool = Object.values(catalog).filter(
    (c) =>
      eligibleForLeader(leader,c,catalog) &&
      Object.hasOwn(prints, c.id) &&
      (!Object.hasOwn(templates, leader) || practice.has(c.id)),
  );
  // Draw from cost bands so each list has early plays and larger characters.
  const copies = new Map();
  for (let slot = 0; slot < 50; slot++) {
    const available = pool.filter((c) => (copies.get(c.id) || 0) < 4);
    if (!available.length)
      throw Error("Too few eligible cards to generate 50.");
    const kind =
      !Object.hasOwn(templates, leader) && slot >= 42
        ? slot < 48
          ? "EVENT"
          : "STAGE"
        : "CHARACTER";
    const matching = available.filter((c) => c.kind === kind);
    const bucket = slot % 10 < 4 ? 0 : slot % 10 < 8 ? 1 : 2;
    const curve = matching.filter(
      (c) => (c.cost <= 2 ? 0 : c.cost <= 5 ? 1 : 2) === bucket,
    );
    const choices = curve.length
      ? curve
      : matching.length
        ? matching
        : available;
    const id = choices[randomInt(choices.length)].id;
    copies.set(id, (copies.get(id) || 0) + 1);
  }
  const list = new Map();
  const variants = new Map();
  if (alternate)
    for (const code of Object.keys(prints)) {
      const id = baseCode(code);
      if (code === id || (id !== leader && !copies.has(id))) continue;
      if (!variants.has(id)) variants.set(id, []);
      variants.get(id).push(code);
    }
  const add = (id, n) => {
    const alternatives = variants.get(id) || [];
    const code = alternatives.length
      ? alternatives[randomInt(alternatives.length)]
      : id;
    list.set(code, n);
  };
  add(leader, 1);
  for (const [id, n] of copies) add(id, n);
  list.set("DON-001", leader === "OP15-058" ? 6 : 10);
  return readDeck(linesFor(list), catalog, prints, practice);
}
