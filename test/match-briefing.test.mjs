import test from "node:test";
import assert from "node:assert/strict";
import { lobbyFor, briefing } from "../match-lobby.mjs";

test("both controllers see the same classified cards and their own plan", () => {
  const lobby = lobbyFor([
    {leader:"OP07-097", cards:{"P-118":4}},
    {leader:"OP18-021", cards:{"OP18-075":4}},
  ]);
  lobby.plans.p1 = "First seat strategy";
  const first = briefing(lobby,"p1"), second = briefing(lobby,"p2");
  assert.deepEqual(first.cards,second.cards);
  assert.equal(second.plan,"");
  const lilith = first.cards["P-118"].classification;
  assert.equal(lilith.cardType,"Character");
  assert.equal(lilith.printed.cost,6);
  const effect=lilith.effectSchema.effects[0];
  assert.equal(effect.trigger.keyword,"ON_PLAY");
  assert.equal(effect.actions[0].target.filter.cost_max,5);
  assert.equal(effect.actions[0].target.count.up_to,1);
});
