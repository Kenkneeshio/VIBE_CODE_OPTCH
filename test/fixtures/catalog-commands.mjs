import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createCatalogMatch} from "../../catalog-game.mjs";

const cards = JSON.parse(readFileSync(new URL("../../data/cards.json", import.meta.url)));
function deck(leader, required=[]) {
  const fill = Object.values(cards).filter(c => c.kind === "CHARACTER" &&
    cards[leader].color.split("/").includes(c.color) && !c.effect && !c.trigger).map(c => c.id);
  const ids = [...new Set([...required, ...fill])].slice(0, 13);
  assert.equal(ids.length, 13);
  return {leader, cards: Object.fromEntries(ids.map((id, i) => [id, i === 12 ? 2 : 4]))};
}
const act = (m, cmd) => m.command(m.observe().revision, cmd);
const pass = m => act(m, {type:"PASS"});
const target = (m, ids) => act(m, {type:"SELECT_TARGET", selectedInstanceIds:ids});
function start(left, right, first="p1") {
  const m = createCatalogMatch(left, right, "printed-errata", first);
  while (m.observe().phase !== "MAIN") act(m, {type:"PLAYER_CHOICE", choiceId:"KEEP"});
  return m.snapshot();
}
function take(p, id) {
  for (const zone of [p.deck, p.hand, p.life]) {
    const index = zone.findIndex(c => c.cardId === id);
    if (index >= 0) return zone.splice(index, 1)[0];
  }
  throw Error("Missing fixture " + id);
}
function hand(p, id) {
  const c = take(p, id);
  c.zone = "HAND";
  p.hand.push(c);
  return c.instanceId;
}
function field(p, id, rested=false) {
  const c = take(p, id);
  c.zone = "CHARACTER";
  c.state = rested ? "RESTED" : "ACTIVE";
  p.characters[p.characters.indexOf(null)] = c;
  return c.instanceId;
}
function giveAvailableDon(p) {
  p.donCostArea.push(...p.donDeck.splice(0));
}
function attack(m, from, to) {
  act(m, {type:"DECLARE_ATTACK", attackerInstanceId:from, targetInstanceId:to});
  pass(m);
  assert.equal(m.observe().phase, "COUNTER_STEP");
}

export {cards, deck, act, pass, target, start, take, hand, field, giveAvailableDon, attack};
