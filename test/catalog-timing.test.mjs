import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createCatalogRulesFixture as createCatalogMatch, hydrate, coverage,cardClassification } from "../catalog-game.mjs";
import {onlyReadiesDonThenProhibits,alreadyProhibitsCharacterDon} from "../catalog-policy-menu.mjs";
const ids = JSON.parse(
  readFileSync(new URL("../data/catalog-expansion.json", import.meta.url)),
);
test("every expansion identity has a valid executable schema or empty printed text", () => {
  const checked = coverage(ids);
  assert.equal(checked.length, 619);
  assert.equal(checked.filter((c) => c.kind === "effect").length, 524);
  assert.deepEqual(
    checked.filter((c) => c.errors.length),
    [],
  );
});
const crew = { leader: "OP01-001", cards: { "OP01-012": 50 } };
test("Newgate adds the top Life card to hand at the end of his own turn", () => {
  const snap = main({ ...crew, leader: "OP02-001" }, crew);
  const p = snap.state.players[0];
  const top = p.life[0].cardId;
  const m = hydrate(snap);
  const endTurn = () =>
    m.command(m.observe().revision, { type: "ADVANCE_PHASE" });
  endTurn();
  const after = m.snapshot().state.players[0];
  assert.deepEqual(
    after.life.map((c) => c.instanceId),
    p.life.slice(1).map((c) => c.instanceId),
  );
  assert.equal(after.hand.length, p.hand.length + 1);
  assert.equal(after.hand.at(-1).cardId, top);
  endTurn();
  assert.equal(m.snapshot().state.players[0].life.length, after.life.length);
});
test("a face-down Life card stays hidden even from its owner", () => {
  const snap = main(crew, crew);
  const p = snap.state.players[1];
  p.life[1] = { ...p.life[1], face: "UP" };
  const o = hydrate(snap).observe();
  assert.deepEqual(o.self.faceUpLife, []);
  assert.deepEqual(o.opponent.faceUpLife, [
    { position: 2, cardNumber: p.life[1].cardId, name: o.self.hand[0].name },
  ]);
  assert.equal(o.opponent.hand, undefined);
  assert.equal(o.opponent.lifeCount, p.life.length);
});
test("OP01-073 lets the player reorder all five cards together at either end of the deck", () => {
  const snap = main({ leader: "OP01-060", cards: { "OP01-073": 50 } }, crew);
  const p = snap.state.players[0];
  p.donCostArea.push(...p.donDeck.splice(0, 3));
  const m = hydrate(snap);
  m.command(snap.revision, {
    type: "PLAY_CARD",
    cardInstanceId: p.hand[0].instanceId,
  });
  const o = m.observe();
  assert.equal(o.phase, "ARRANGE_TOP_CARDS");
  const ids = o.prompt.cards.map((c) => c.instanceId).reverse();
  assert.equal(ids.length, 5);
  assert.deepEqual(o.legalActions.map((a) => a.command.destination).sort(), [
    "bottom",
    "top",
  ]);
  const before = structuredClone(m.snapshot());
  const order = o.legalActions[0].command;
  for (const invalid of [
    {orderedInstanceIds: [...ids.slice(1), ids[1]]},
    {orderedInstanceIds: ids.slice(1)},
    {orderedInstanceIds: [...ids.slice(1), "outside-the-reveal"]},
    {keptCardInstanceId: ids[0], keptCardInstanceIds: [ids[0]], orderedInstanceIds: ids.slice(1)},
  ]) {
    assert.throws(() => m.command(o.revision, {...order, ...invalid}));
    assert.deepEqual(m.snapshot(), before);
  }
  for (const { command } of o.legalActions) {
    const copy = hydrate(structuredClone(m.snapshot()));
    copy.command(o.revision, { ...command, orderedInstanceIds: ids });
    const deck = copy.snapshot().state.players[0].deck;
    const placed =
      command.destination === "top" ? deck.slice(0, 5) : deck.slice(-5);
    assert.deepEqual(
      placed.map((c) => c.instanceId),
      ids,
    );
  }
});
test("P-118 Lilith's free play checks the Leader, cost, type and Trigger separately", () => {
  for (const leader of ["OP07-097", "ST01-001"]) {
    const cards = {
      "P-118": 10,
      "EB04-053": 10,
      "EB02-055": 10,
      "OP01-012": 10,
      "ST01-015": 10,
    };
    const snap = main({ leader, cards }, crew);
    const p = snap.state.players[0];
    // Build the same hand for both Leaders, retaining each card instance and zone size.
    const hand = [
      "P-118",
      "P-118",
      "EB04-053",
      "EB02-055",
      "OP01-012",
      "ST01-015",
    ];
    while (p.hand.length < hand.length)
      p.hand.push({ ...p.deck.shift(), zone: "HAND" });
    hand.forEach((id, i) => {
      if (p.hand[i].cardId === id) return;
      const j = p.deck.findIndex((c) => c.cardId === id);
      assert.notEqual(j, -1);
      const out = p.hand[i];
      p.hand[i] = { ...p.deck[j], zone: "HAND" };
      p.deck[j] = { ...out, zone: "DECK" };
    });
    p.donCostArea.push(...p.donDeck.splice(0));
    const m = hydrate(snap);
    m.command(snap.revision, {
      type: "PLAY_CARD",
      cardInstanceId: p.hand[0].instanceId,
    });
    const o = m.observe();
    if (leader === "ST01-001") {
      assert.equal(o.prompt, undefined);
      continue;
    }
    assert.equal(o.phase, "SELECT_TARGET");
    assert.deepEqual(
      new Set(o.prompt.validTargets),
      new Set([p.hand[2].instanceId, p.hand[3].instanceId]),
    );
    for (const id of o.prompt.validTargets) {
      const fork = hydrate(structuredClone(m.snapshot()));
      fork.command(o.revision, {
        type: "SELECT_TARGET",
        selectedInstanceIds: [id],
        promptId: o.promptId,
      });
      const printed = o.self.hand.find((c) => c.instanceId === id).cardNumber;
      assert.deepEqual(
        fork.observe().self.board.map((c) => c.cardNumber),
        ["P-118", printed],
      );
      assert.equal(fork.observe().self.activeDon, o.self.activeDon);
    }
  }
});
function main(a, b) {
  const m = createCatalogMatch(a, b, "timing-fixture");
  m.bot();
  m.bot();
  return m.snapshot();
}
function place(p, id, slot) {
  const n = p.deck.findIndex((c) => c.cardId === id);
  assert.notEqual(n, -1);
  p.characters[slot] = {
    ...p.deck.splice(n, 1)[0],
    zone: "CHARACTER",
    turnPlayed: 0,
  };
  return p.characters[slot];
}

test("only the complete costless Character DON!! lock is safe to filter",()=>{
  const bird=cardClassification("EB04-016").effectSchema.effects.find(e=>e.category==="activate");
  const smoker=cardClassification("OP10-030").effectSchema.effects.find(e=>e.category==="activate");
  assert.ok(onlyReadiesDonThenProhibits(bird));assert.ok(onlyReadiesDonThenProhibits(smoker));
  for(const alternate of [{...bird,costs:[{type:"REST_SELF"}]},{...bird,flags:{once_per_turn:true}},
    {...bird,actions:[...bird.actions,{type:"DRAW",params:{amount:1}}]},
    {...bird,actions:[bird.actions[0],{...bird.actions[1],target:{type:"PLAYER",controller:"OPPONENT"}}]}]) {
    assert.equal(onlyReadiesDonThenProhibits(alternate),false);
  }
  const lock={prohibitionType:"CANNOT_SET_DON_ACTIVE",controller:0,scope:{cause:"BY_CHARACTER_EFFECT"},
    duration:{type:"THIS_TURN"},sourceEffectBlockId:"",usesRemaining:null};
  assert.ok(alreadyProhibitsCharacterDon(lock,0));
  for(const other of [{...lock,controller:1},{...lock,usesRemaining:1},{...lock,conditions:{type:"ALWAYS"}},
    {...lock,conditionalOverride:{}},{...lock,duration:{type:"THIS_BATTLE"}}])
    assert.equal(alreadyProhibitsCharacterDon(other,0),false);
});

test("Bird Neptunian and Smoker share a Character-effect lock; Leader effects and raw legal moves remain available",()=>{
  for(const source of ["EB04-016","OP10-030"]) {
    const snap=main({leader:"OP10-001",cards:{"EB04-016":25,"OP10-030":25}},crew),p=snap.state.players[0];
    const cards=[place(p,"EB04-016",0),place(p,"OP10-030",1)];
    p.donCostArea.push(...p.donDeck.splice(0,4));
    for(const d of p.donCostArea)d.state="RESTED";
    const m=hydrate(snap),activation=(v,unit)=>v.legalActions.find(a=>a.command.type==="ACTIVATE_EFFECT"&&
      a.command.cardInstanceId===unit.instanceId);
    let v=m.observe();
    const use=a=>{assert.ok(a);v=m.act(v.revision,a.actionId);};
    const choose=n=>use(v.legalActions.find(a=>a.command.choiceId==="choose-value:"+n));
    use(activation(m.policyView(v,2),cards.find(c=>c.cardId===source)));choose(1);
    assert.equal(v.self.activeDon,1);
    for(const c of cards) {
      assert.ok(activation(v,c));
      assert.equal(activation(m.policyView(v,2),c),undefined);
    }
    // The previous menu deliberately reproduces the Bird loop in old archives.
    assert.ok(activation(m.policyView(v,1),cards[0]));
    use(activation(v,cards.find(c=>c.cardId!==source)));choose(1);
    assert.equal(v.self.activeDon,1);
    use(activation(m.policyView(v,2),p.leader));choose(2);
    assert.equal(v.self.activeDon,3);
  }
});
test("Smoker cannot ready more DON!! by repeating Character effects, while his Leader can still ready DON!!", () => {
  const snap=main({leader:"OP10-001",cards:{"OP10-030":50}},crew);
  const player=snap.state.players[0];
  const first=place(player,"OP10-030",0), second=place(player,"OP10-030",1);
  player.donCostArea.push(...player.donDeck.splice(0,4));
  for(const d of player.donCostArea)d.state="RESTED";
  const match=hydrate(snap);
  const activation=(view,id)=>view.legalActions.find(a=>a.command.type==="ACTIVATE_EFFECT" && a.command.cardInstanceId===id);
  const use=(a)=>{const v=match.observe();assert.ok(a);return match.act(v.revision,a.actionId);};
  const choose=(n)=>{const v=match.observe();return use(v.legalActions.find(a=>a.command.choiceId==="choose-value:"+n));};
  let view=match.observe();
  use(activation(match.policyView(view),first.instanceId));view=choose(1);
  assert.equal(view.self.activeDon,1);
  for(const id of [first.instanceId,second.instanceId]) {
    assert.ok(activation(view,id));
    assert.equal(activation(match.policyView(view),id),undefined);
  }
  use(activation(view,second.instanceId));view=choose(1);
  assert.equal(view.self.activeDon,1);
  use(activation(match.policyView(view),player.leader.instanceId));view=choose(2);
  assert.equal(view.self.activeDon,3);
  assert.equal(activation(view,player.leader.instanceId),undefined);
  for(let i=0;i<2;i++)use(match.observe().legalActions.find(a=>a.command.type==="ADVANCE_PHASE"));
  assert.ok(activation(match.policyView(match.observe()),first.instanceId));
});

test("Zoro buffs his Characters after DON!! attachment, only during his turn", () => {
  const s = main(crew, crew);
  const p = s.state.players[0];
  place(p, "OP01-012", 0);
  const m = hydrate(s),
    before = m.observe().self.board[0].power;
  m.command(m.observe().revision, {
    type: "ATTACH_DON",
    targetInstanceId: p.leader.instanceId,
    count: 1,
  });
  assert.equal(m.observe().self.board[0].power, before + 1000);
  const restored = hydrate(JSON.parse(JSON.stringify(m.snapshot())));
  assert.deepEqual(restored.observe(), m.observe());
  restored.command(restored.observe().revision, { type: "ADVANCE_PHASE" });
  assert.equal(restored.observe().opponent.board[0].power, before);
});
test("Izo opens a choice on play, filters cost, and rests only the selected target", () => {
  const me = { leader: "OP01-031", cards: { "OP01-033": 50 } };
  const them = {
    leader: "ST01-001",
    cards: { "OP01-012": 25, "ST01-012": 25 },
  };
  const s = main(me, them),
    [p, q] = s.state.players;
  const small = place(q, "OP01-012", 0),
    large = place(q, "ST01-012", 1);
  p.donCostArea.push(...p.donDeck.splice(0, 3));
  const m = hydrate(s),
    c = p.hand[0];
  assert.ok(!m.observe().prompt);
  m.command(s.revision, { type: "PLAY_CARD", cardInstanceId: c.instanceId });
  const choice = m.observe();
  assert.equal(choice.phase, "SELECT_TARGET");
  assert.ok(choice.prompt.validTargets.includes(small.instanceId));
  assert.ok(!choice.prompt.validTargets.includes(large.instanceId));
  const resumed = hydrate(JSON.parse(JSON.stringify(m.snapshot())));
  const cmd = {
    type: "SELECT_TARGET",
    selectedInstanceIds: [small.instanceId],
    promptId: resumed.snapshot().state.pendingPrompt.promptId,
  };
  assert.throws(() => resumed.command(choice.revision - 1, cmd), /Stale/);
  assert.throws(() =>
    resumed.command(choice.revision, {
      ...cmd,
      selectedInstanceIds: [large.instanceId],
    }),
  );
  assert.equal(resumed.observe().revision, choice.revision);
  resumed.command(choice.revision, cmd);
  assert.deepEqual(
    resumed.observe().opponent.board.map((c) => c.rested),
    [true, false],
  );
});
test("Jet Pistol can be declined from Life or trigger its Main effect without paying DON!!", () => {
  const snap = main({ leader: "ST01-001", cards: { "ST01-015": 50 } }, crew);
  const state = snap.state,
    [victim, attacker] = state.players;
  state.turn.activePlayerIndex = 1;
  state.turn.number = 4;
  const target = place(attacker, "OP01-012", 0);
  victim.donCostArea.forEach((d) => (d.state = "RESTED"));
  const m = hydrate(snap);
  m.command(snap.revision, {
    type: "DECLARE_ATTACK",
    attackerInstanceId: attacker.leader.instanceId,
    targetInstanceId: victim.leader.instanceId,
  });
  for (const phase of ["BLOCK_STEP", "COUNTER_STEP"]) {
    assert.equal(m.observe().phase, phase);
    m.command(m.observe().revision, { type: "PASS" });
  }
  const offered = m.observe();
  assert.equal(offered.phase, "REVEAL_TRIGGER");
  const copy = hydrate(JSON.parse(JSON.stringify(m.snapshot())));
  copy.command(offered.revision, {
    type: "REVEAL_TRIGGER",
    reveal: false,
    promptId: offered.promptId,
  });
  assert.equal(
    copy.snapshot().state.players[0].hand.length,
    victim.hand.length + 1,
  );
  assert.equal(
    copy.snapshot().state.players[1].characters[0].instanceId,
    target.instanceId,
  );
  m.command(offered.revision, {
    type: "REVEAL_TRIGGER",
    reveal: true,
    promptId: offered.promptId,
  });
  const choice = m.observe();
  assert.ok(choice.prompt.validTargets.includes(target.instanceId));
  m.command(choice.revision, {
    type: "SELECT_TARGET",
    selectedInstanceIds: [target.instanceId],
    promptId: choice.promptId,
  });
  assert.ok(
    m.snapshot().state.players[1].trash.some((c) => c.cardId === target.cardId),
  );
  assert.equal(m.snapshot().state.players[1].characters[0], null);
});
test("Nami wins as her last deck card is drawn; an ordinary leader loses at the same boundary", () => {
  for (const [leader, winner] of [
    ["OP03-040", "p1"],
    ["ST01-001", "p2"],
  ]) {
    const s = main({ ...crew, leader }, crew);
    const p = s.state.players[0];
    p.trash.push(...p.deck.splice(1).map((c) => ({ ...c, zone: "TRASH" })));
    s.state.turn.number = 3;
    s.state.turn.activePlayerIndex = 1;
    const m = hydrate(s);
    m.command(s.revision, { type: "ADVANCE_PHASE" });
    assert.equal(m.observe().phase, "finished");
    assert.equal(m.observe().winner, winner);
  }
});
test("Iceburg can keep two eligible Water Seven cards in one search", () => {
  const snap = main({leader: "OP18-021", cards: {"OP18-061": 50}}, crew);
  const p = snap.state.players[0];
  p.donCostArea.push(...p.donDeck.splice(0, 2));
  const m = hydrate(snap);
  m.command(snap.revision, {type: "PLAY_CARD", cardInstanceId: p.hand[0].instanceId});
  const o = m.observe();
  const late = o.prompt.validTargets.slice(-2);
  const pair = o.legalActions.find(a => JSON.stringify(a.command.keptCardInstanceIds) === JSON.stringify(late));
  assert.ok(pair, JSON.stringify(o.prompt));
  const before = o.self.handCount;
  m.act(o.revision, pair.actionId);
  assert.equal(m.observe().self.handCount, before + 2);
});
test("symbol Counter boosts only the selected friendly card until this battle ends", () => {
  const s = main({leader:"ST01-001", cards:{"OP01-012":50}}, crew);
  const [defender, attacker] = s.state.players;
  const ally = place(defender, "OP01-012", 0);
  s.state.turn.activePlayerIndex = 1;
  s.state.turn.number = 4;
  const m = hydrate(s);
  const act = cmd => m.command(m.observe().revision, cmd);
  act({type:"DECLARE_ATTACK", attackerInstanceId:attacker.leader.instanceId, targetInstanceId:defender.leader.instanceId});
  act({type:"PASS"});
  const before=m.observe();
  const choices=before.legalActions.filter(a=>a.command.type==="USE_COUNTER");
  assert.deepEqual(new Set(choices.map(a=>a.command.counterTargetInstanceId)),new Set([defender.leader.instanceId,ally.instanceId]));
  for(const target of [ally.instanceId,ally.instanceId]){
    act(m.observe().legalActions.find(a=>a.command.type==="USE_COUNTER" && a.command.counterTargetInstanceId===target).command);
  }
  const current=hydrate(JSON.parse(JSON.stringify(m.snapshot()))).observe();
  assert.equal(current.self.leader.power,before.self.leader.power);
  assert.equal(current.self.board[0].power,before.self.board[0].power+2*before.self.hand[0].counter);
  act({type:"PASS"});
  const after=m.observe();
  assert.equal(after.opponent.board[0].power,before.self.board[0].power);
  assert.equal(after.opponent.lifeCount,before.self.lifeCount-1);
});
