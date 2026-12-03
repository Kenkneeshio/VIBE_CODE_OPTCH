const element = (tag, className, value) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value != null) node.textContent = value;
  return node;
};

const format = new Intl.NumberFormat("en-US");
const signed = (value) => (value > 0 ? "+" : "") + format.format(value);
const words = (value) => String(value || "").replaceAll("_", " ").trim().toLowerCase();
const titleCase = (value) => value ? value[0].toUpperCase() + value.slice(1) : "";
const keywordNames = { DOUBLE_ATTACK:"Double Attack", RUSH_CHARACTER:"Rush: Character" };

function describeEffect(raw) {
  if (raw === "GRANT_KEYWORD _DON_PHASE_GIVE_TO_LEADER") return "DON!! phase assignment to Leader";
  if (String(raw).startsWith("GRANT_KEYWORD _")) return titleCase(words(raw.slice("GRANT_KEYWORD _".length)));
  const label = words(raw);
  const stat = /^(?:modify|mod|add) (power|cost|counter) ([+-]?\d+)$/i.exec(label);
  if (stat) return titleCase(stat[1]) + " " + signed(Number(stat[2]));
  if (label.startsWith("grant keyword ")) return titleCase(label.slice("grant keyword ".length));
  return titleCase(label);
}

function statBadge(label, printed, current) {
  if (!Number.isFinite(printed)) return null;
  const now = Number.isFinite(current) ? current : printed;
  const value = format.format(now);
  const badge = element("span", "op-stat op-stat-" + label.toLowerCase());
  const metric = element("span", "op-stat-name", label === "Power" ? "PWR" : "COST");
  const digits = element("span", "op-stat-value", value);
  badge.append(metric, digits);
  let description = label + " " + value;
  if (now !== printed) {
    const delta = now - printed;
    const deltaLabel = signed(delta);
    badge.classList.add(delta > 0 ? "op-stat-up" : "op-stat-down");
    badge.append(element("span", "op-stat-change", deltaLabel));
    description += ", printed " + format.format(printed) + ", change " + deltaLabel;
  }
  badge.title = description;
  badge.setAttribute("aria-label", description);
  return badge;
}

export function cardFace(card, { thumbnail = false, role = "" } = {}) {
  const face = element("span", "op-card-face");
  const image = element("img", "op-card-image");
  image.src = (thumbnail ? "/thumbnails/" : "/art/") + encodeURIComponent(card.cardNumber) + ".webp";
  image.alt = card.name || card.cardNumber;
  image.loading = "lazy";
  face.append(image);
  const cost = role === "Leader" || card.kind === "LEADER" ? null : statBadge("Cost", card.printedCost, card.cost);
  const power = role === "Stage" || ["STAGE", "EVENT"].includes(card.kind) ? null :
    statBadge("Power", card.printedPower, card.battlePower ?? card.power);
  if (cost) face.append(cost);
  if (power) face.append(power);
  return face;
}

function donAttachment(amount) {
  const count = Math.max(0, Math.trunc(amount));
  const marker = element("span", "op-attached");
  const summary = "DON!! ×" + count;
  marker.setAttribute("aria-label", count + " attached DON!!");
  marker.title = count + " attached DON!!";
  const stack = element("span", "op-don-stack");
  stack.setAttribute("aria-hidden", "true");
  for (let i = 0; i < Math.min(3, count); i++) stack.append(element("i"));
  marker.append(stack, element("span", "", summary));
  return marker;
}

export function cardStatus(card, stateLabels = []) {
  const line = element("span", "op-card-status");
  if (typeof card.rested === "boolean") {
    line.append(element("span", card.rested ? "op-state op-rested" : "op-state op-active",
      card.rested ? "Rested" : "Active"));
  }
  if (card.enteredThisTurn || card.fresh) line.append(element("span", "op-tag", "Just played"));
  if (card.effectsNegated) line.append(element("span", "op-state op-negated", "Effects negated"));
  for (const id of card.usedEffectIds || [])
    line.append(element("span", "op-tag", "Used · " + titleCase(words(id))));
  if (card.used && !card.usedEffectIds?.length) line.append(element("span", "op-tag", "Ability used"));
  for (const keyword of card.effectiveKeywords || []) {
    if (keyword.startsWith("_")) continue;
    line.append(element("span", "op-keyword", keywordNames[keyword] || titleCase(words(keyword))));
  }
  if (card.canBlock) line.append(element("span", "op-tag", "Blocker ready"));
  for (const label of stateLabels) line.append(element("span", "op-action-state", label));
  const count = card.don ?? card.attachedDon?.length;
  if (Number.isFinite(count) && count > 0) line.append(donAttachment(count));
  return line;
}

export function effectStatus(card) {
  const list = element("span", "op-status-effects");
  if (Number.isFinite(card.battlePower) && Number.isFinite(card.power) && card.battlePower !== card.power) {
    list.append(element("span", "op-effect-tag", "Battle power " + signed(card.battlePower - card.power) + " · this battle"));
  }
  for (const status of card.statuses || []) {
    const effects = (status.effects || []).map(describeEffect).filter(Boolean);
    if (!effects.length) continue;
    const duration = words(status.duration);
    const description = [effects.join(", "), status.condition, duration, status.source ? "from " + status.source : ""]
      .filter(Boolean).join(" · ");
    list.append(element("span", "op-effect-tag", description));
  }
  return list;
}

export function fieldCard(c, role, options = {}) {
  const figure = element("figure", "field-card");
  figure.dataset.cueZone = role.toLowerCase();
  if (c.instanceId != null) figure.dataset.cueUnit = c.instanceId;
  const caption = element("figcaption", "op-card-caption");
  caption.append(element("strong", "op-board-name", role + " · " + c.name), cardStatus(c, options.stateLabels), effectStatus(c));
  const rules = element("div", "op-card-rules");
  rules.append(element("p", "", [c.cardNumber, c.effect, c.trigger].filter(Boolean).join(" · ")));
  figure.append(cardFace(c, { ...options, role }), caption, rules);
  return figure;
}

export function faceUpEntry(c, zone) {
  const entry = element("div", "zone-entry op-zone-entry");
  if (c.instanceId != null) entry.dataset.cueUnit = c.instanceId;
  const text = element("div", "op-zone-info");
  text.append(element("strong", "", c.name));
  const line = [c.cardNumber];
  if (Number.isInteger(c.position)) line.push("Position " + c.position);
  if (zone === "Hand" && Number.isFinite(c.counter) && c.counter > 0) line.push("Counter +" + format.format(c.counter));
  if (zone === "Hand" && Number.isFinite(c.playCost) && c.playCost !== c.cost)
    line.push("Play for " + c.playCost + " DON!! · Card cost " + c.cost);
  text.append(element("span", "op-zone-meta", line.join(" · ")));
  if (c.effect || c.trigger) text.append(element("span", "op-zone-rules", [c.effect, c.trigger].filter(Boolean).join(" · ")));
  text.append(effectStatus(c));
  entry.append(cardFace(c, { thumbnail: true }), text);
  return entry;
}
