// Each registration pairs one original atlas drawing with a motion and accent.
// Atlas order is shared with scripts/build_move_icons.py.
const artwork = {
  ready:   ["settle", "mint"],
  coin:    ["flip", "gold"],
  first:   ["lift", "mint"],
  deal:    ["fan", "blue"],
  keep:    ["settle", "mint"],
  mulligan:["pivot", "blue"],
  draw:    ["lift", "blue"],
  shuffle: ["fan", "lilac"],
  refresh: ["pivot", "mint"],
  don:     ["charge", "gold"],
  attach:  ["slide", "gold"],
  play:    ["settle", "mint"],
  stage:   ["lift", "mint"],
  event:   ["spark", "lilac"],
  attack:  ["slash", "coral"],
  block:   ["brace", "blue"],
  counter: ["parry", "lilac"],
  damage:  ["impact", "coral"],
  life:    ["pulse", "coral"],
  trigger: ["spark", "gold"],
  ko:      ["impact", "coral"],
  trash:   ["drop", "blue"],
  rest:    ["pivot", "gold"],
  active:  ["lift", "mint"],
  power:   ["charge", "gold"],
  effect:  ["spark", "lilac"],
  choose:  ["focus", "mint"],
  reveal:  ["flip", "blue"],
  search:  ["sweep", "mint"],
  return:  ["parry", "mint"],
  pass:    ["slide", "blue"],
  turn:    ["pivot", "lilac"],
  forfeit: ["drop", "coral"],
  victory: ["lift", "gold"],
  rps: ["pivot", "lilac"],
  rock: ["impact", "gold"],
  paper: ["fan", "blue"],
  scissors: ["slash", "coral"],
};

export const visualFamilies = Object.freeze(Object.keys(artwork));

const accentColors = {
  mint: "#7de5c8",
  gold: "#ffd27d",
  blue: "#99cbff",
  lilac: "#ceb3fe",
  coral: "#ffa08c",
};

const activeVisuals = new WeakMap();

function make(document, tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

function accentZone(element, color, source, reduced) {
  if (!element?.isConnected || typeof element.animate !== "function") return;
  const inset = source ? 2 : 3;
  const glow = `inset 0 0 0 ${inset}px ${color}`;
  const clear = `inset 0 0 0 ${inset}px transparent`;
  return element.animate(
    reduced ? [{ boxShadow: glow }, { boxShadow: glow }] : [
      { boxShadow: clear },
      { boxShadow: glow, offset: source ? 0.18 : 0.3 },
      { boxShadow: glow, offset: 0.65 },
      { boxShadow: clear },
    ],
    { duration: reduced ? 580 : 670, easing: "ease-out" },
  );
}

export function clearMoveVisual(host = globalThis.document?.querySelector("[data-move-cues]")) {
  if (!host) return;
  const previous = activeVisuals.get(host);
  if (!previous) return;
  for (const animation of previous.animations) animation?.cancel();
  previous.strip.remove();
  activeVisuals.delete(host);
}

/** A cue describes public information only. The caller provides visible DOM anchors. */
export function showMoveVisual(cue, {
  host = globalThis.document?.querySelector("[data-move-cues]"),
  source,
  target,
} = {}) {
  if (!host || !cue) return;
  const family = Object.hasOwn(artwork, cue.family) ? cue.family : "effect";
  const [motion, tone] = artwork[family];
  const doc = host.ownerDocument;
  const strip = make(doc, "div", "move-cue");
  strip.dataset.motion = motion;
  strip.dataset.tone = tone;

  const mark = make(doc, "span", "move-cue-mark");
  mark.setAttribute("aria-hidden", "true");
  const glyph = make(doc, "span", "move-cue-glyph");
  glyph.dataset.family = family;
  mark.append(glyph);
  strip.append(mark);
  const text = make(doc, "span", "move-cue-copy");
  const label = cue.label || family;
  text.append(make(doc, "strong", "move-cue-label", label));
  if (cue.actor) text.append(make(doc, "span", "move-cue-actor", cue.actor));
  if (cue.detail) text.append(make(doc, "span", "move-cue-detail", cue.detail));
  strip.title = [cue.actor, label, cue.detail].filter(Boolean).join(" · ");
  strip.append(text);

  clearMoveVisual(host);
  host.classList.add("move-cue-host");
  host.append(strip);
  const reduced = doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const animations = [];
  if (source !== target) animations.push(accentZone(source, accentColors[tone], true, reduced));
  animations.push(accentZone(target, accentColors[tone], false, reduced));
  activeVisuals.set(host, { strip, animations });
  return strip;
}
