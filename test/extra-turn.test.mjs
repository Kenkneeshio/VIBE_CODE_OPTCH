import assert from "node:assert/strict";
import test from "node:test";
import {createCatalogRulesFixture as createCatalogMatch, hydrate} from "../catalog-game.mjs";

const luffy = "OP05-119";
const deck = {leader:"ST10-002", cards:{[luffy]:18, "OP01-012":16, "ST01-006":16}};
function choose(match, predicate) {
  const view = match.observe(true);
  const offered = view.legalActions.find(a => predicate(a.command));
  assert.ok(offered, "Expected a legal action during " + view.phase);
  match.act(view.revision, offered.actionId);
}
const end = match => choose(match, cmd => cmd.type === "ADVANCE_PHASE");
const accept = match => choose(match, cmd => cmd.choiceId === "accept");
function open(first = "p1", list = deck) {
  const match = createCatalogMatch(list, list, "Luffy", first);
  choose(match, cmd => cmd.choiceId === "KEEP");
  choose(match, cmd => cmd.choiceId === "KEEP");
  return match;
}
// Move fixture cards between game zones to set up the Play window, then use
// the same legal commands, effect resolver and snapshots as the live table.
function onPlay(first, otherCharacters = []) {
  const snap = open(first).snapshot();
  const index = snap.state.turn.activePlayerIndex;
  const player = snap.state.players[index];
  const hand = player.hand;
  if (!hand.some(c => c.cardId === luffy)) {
    const at = player.deck.findIndex(c => c.cardId === luffy);
    [player.deck[at].cardId, hand[0].cardId] = [hand[0].cardId, player.deck[at].cardId];
  }
  for (const [i,id] of otherCharacters.entries()) {
    const at = player.deck.findIndex(c => c.cardId === id);
    const card = player.deck.splice(at, 1)[0];
    player.characters[i] = {...card, zone:"CHARACTER", turnPlayed:null};
  }
  player.donCostArea.push(...player.donDeck.splice(0));
  const match = hydrate(snap);
  const id = hand.find(c => c.cardId === luffy).instanceId;
  choose(match, cmd => cmd.type === "PLAY_CARD" && cmd.cardInstanceId === id);
  assert.equal(match.observe().phase, "OPTIONAL_EFFECT");
  return match;
}

// https://en.onepiece-cardgame.com/cardlist/?series=569105 (OP05-119)
// Comprehensive Rules 4-10-2 allows the "then" even with no other Characters.
test("paying DON!! −10 grants one complete extra turn; declining grants none", () => {
  for (const first of ["p1","p2"]) {
    const other = first === "p1" ? "p2" : "p1";
    const match = onPlay(first);
    const decline = hydrate(structuredClone(match.snapshot()));
    choose(decline, cmd => cmd.type === "PASS");
    end(decline);
    assert.equal(decline.observe().turnPlayer, other);

    accept(match);
    const before = match.observe(true);
    assert.deepEqual(before.extraTurnSeats, [first]);
    assert.equal(before.extraTurnActive,false);
    assert.equal(before.self.donDeckCount, 10);
    const resumed = hydrate(structuredClone(match.snapshot()));
    end(resumed);
    const extra = resumed.observe(true);
    assert.equal(extra.turnPlayer, first);
    assert.equal(extra.extraTurnActive,true);
    assert.deepEqual(extra.extraTurnSeats, []);
    assert.equal(extra.turn, 2);
    assert.equal(extra.self.handCount, before.self.handCount + 1);
    assert.equal(extra.self.activeDon, 2);
    assert.ok(extra.legalActions.some(a => a.command.attackerInstanceId === extra.self.board[0].instanceId));
    end(resumed);
    const normal = resumed.observe(true);
    assert.equal(normal.turnPlayer, other);
    assert.ok(!normal.extraTurnActive);
    assert.equal(normal.turn, 1);
    assert.equal(normal.self.activeDon, 2);
    assert.equal(normal.legalActions.some(a => a.command.type === "DECLARE_ATTACK"), false);
    end(resumed);
    assert.equal(resumed.observe().turnPlayer, first);
  }
});

test("OP05-119 lets its controller order the other Characters before the extra turn", () => {
  const match = onPlay("p1", ["OP01-012","ST01-006"]);
  accept(match);
  const order = match.observe();
  assert.equal(order.phase, "ARRANGE_TOP_CARDS");
  const cards = [...order.prompt.cards].reverse();
  match.command(order.revision, {...order.legalActions[0].command, orderedInstanceIds:cards.map(c => c.instanceId)});
  const after = match.snapshot();
  assert.deepEqual(after.state.players[0].deck.slice(-2).map(c=>c.cardId), cards.map(c=>c.cardId));
  assert.deepEqual(match.observe().self.board.map(c=>c.cardNumber), [luffy]);
  end(match);
  assert.equal(match.observe().turnPlayer,"p1");
});

test("an off-turn grant goes to the effect controller and preserves their ordinary turn, including recovery", () => {
  const pending = onPlay("p1").snapshot();
  // Resume the actual On Play window with the opposing seat as the turn
  // player, isolating effect control from the method that put Luffy in play.
  pending.state.turn.activePlayerIndex = 1;
  pending.state.turn.number = 5;
  const match = hydrate(pending);
  accept(match);
  const state = match.snapshot();
  const grant = state.state.eventLog.findLast(e => e.type === "EXTRA_TURN_GRANTED");
  assert.equal(grant.playerIndex, 0);
  const legacy = structuredClone(state);
  delete legacy.state.turn.nextTurnQueue;
  legacy.state.turn.extraTurnsPending = 1;
  legacy.state.eventLog.findLast(e => e.type === "EXTRA_TURN_GRANTED").playerIndex = 1;
  for (const saved of [state, legacy]) {
    let m = hydrate(saved);
    assert.deepEqual(m.observe().extraTurnSeats, ["p1"]);
    for (const seat of ["p1","p1","p2"]) {
      end(m);
      assert.equal(m.observe().turnPlayer, seat);
      m = hydrate(structuredClone(m.snapshot()));
    }
  }
});

test("until the opponent's next end phase survives the intervening extra turn, then expires", () => {
  const grant = onPlay("p1");
  accept(grant);
  const snap = grant.snapshot();
  const source = snap.state.players[0].leader.instanceId;
  snap.state.activeEffects.push({id:"next-opponent-end", sourceCardInstanceId:source, sourceEffectBlockId:"fixture",
    controller:0, category:"auto", appliesTo:[source], timestamp:0,
    modifiers:[{type:"MODIFY_POWER",params:{amount:1000}}], duration:{type:"UNTIL_END_OF_OPPONENT_NEXT_END_PHASE"},
    expiresAt:{wave:"END_OF_END_PHASE",turn:1,player:1}});
  const match = hydrate(snap);
  const hasEffect = () => match.snapshot().state.activeEffects.some(e => e.id === "next-opponent-end");
  end(match);
  assert.ok(hasEffect());
  end(match);
  assert.ok(hasEffect());
  end(match);
  assert.equal(hasEffect(),false);
});

test("OP15-058 unlocks on each Leader's own second turn regardless of which seat starts", () => {
  for (const first of ["p1","p2"]) {
    const match = open(first, {...deck, leader:"OP15-058"});
    for (const ready of [false,false,true,true]) {
      assert.equal(match.observe().legalActions.some(a=>a.command.effectId==="OP15-058_activate"), ready);
      end(match);
    }
  }
});

test("a consumed granted replacement resets when the second seat starts in the same numbered round", () => {
  const snap = open().snapshot();
  const leader = snap.state.players[0].leader.instanceId;
  snap.state.activeEffects.push({id:"granted-replacement", sourceCardInstanceId:leader, sourceEffectBlockId:"fixture",
    category:"auto", controller:0, appliesTo:[leader], duration:{type:"PERMANENT"}, expiresAt:{wave:"SOURCE_LEAVES_ZONE"},
    modifiers:[{type:"REPLACEMENT_EFFECT", params:{trigger:"WOULD_BE_KO", once_per_turn:true, optional:true,
      replacement_actions:[], usedOnTurn:1}}], timestamp:0});
  const m = hydrate(snap);
  end(m);
  assert.equal(m.observe().turn,1);
  const retained = m.snapshot().state.activeEffects.find(e=>e.id==="granted-replacement");
  assert.ok(retained);
  assert.equal(retained.modifiers[0].params.usedOnTurn,undefined);
});
