import {generalDecision,reviewGeneralPlay} from "./public/general-play.mjs";
import {positionValue,searchChoices,searchBudget} from "./opai-search.mjs";
import {learningPosition} from "./opai-roger-learning.mjs";
import {rogerMirrorMove,rogerResourceMove,rogerTempoMove} from "./opai-roger-mirror.mjs";
import {deckOrderMove} from "./opai-deck-order.mjs";
import {openHandMove,profileFor,lifeCounterplay} from "./opai-open-hand.mjs";
import {turnOrder,possibleCounterCards} from "./opai-open-list.mjs";
import {savedPolicy} from "./opai-policy-archive.mjs";
import {compareBattleReplies} from "./opai-battle-replies.mjs";
import {chooseResourceTarget} from "./opai-resource-choice.mjs";
import {terminalDraws} from "./opai-terminal.mjs";
import {battleCounterBoost,surviveLeaderAttack,reserveDefense} from "./opai-survival.mjs";
import {planNextDraw} from "./opai-next-draw.mjs";
import {deckDestinations} from "./public/deck-destinations.mjs";
import {checkPlayerCommand} from "./player-command-rules.mjs";
import {copyLimit, eligibleForLeader} from "./deck-box.mjs";
import {applyCatalogErrata, applyOptionalDonCosts, catalogErrataVersion, restoreCatalogErrata} from "./catalog-errata.mjs";
import {applyAttackFixes} from "./catalog-attack-fixes.mjs";
import {applyChoiceFixes} from "./catalog-choice-fixes.mjs";
import {applyTargetFixes} from "./catalog-target-fixes.mjs";
import {onlyReadiesDonThenProhibits,alreadyProhibitsCharacterDon} from "./catalog-policy-menu.mjs";
import {attackBeforeReplacement,planPressure} from "./opai-pressure-plan.mjs";
import {planCounters} from "./opai-counter-plan.mjs";
import {promptPreference} from "./opai-prompt-policy.mjs";
import {expandSearchOrders,expandTargets,subsets,slotSelections} from "./opai-prompt-options.mjs";
import {attackBudget} from "./opai-attack-budget.mjs";
import {cardGoalMove,planOpening,leaderPartners,waterSevenLine} from "./opai-card-goals.mjs";
import {strategicMove} from "./opai-strategy.mjs";
import { chooseMain } from "./local-main-policy.mjs";
import { tacticalChoice } from "./local-tactics.mjs";
import {rankedChoice, preferDon, conserveCounter} from "./local-action-ranker.mjs";
import {defenseKey} from "./local-defense.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  getEffectivePower,
  getEffectiveCostForRead,
  getEffectiveCost,
  hasEffectiveKeyword,
  hasRemovedKeyword,
  isCardNegated,
  modifierAppliesToCard,
  isModifierConditionMet,
  isProhibitionConditionMet,
  isProhibitionOverridden,
  isProhibitedForCard,
  upcomingTurns,
  getEffectiveCounterValue,
  filterPromptOptionsForPlayer,
  prepareDecksAndLeaders,
  createDeterministicExecutionContext,
  startPregame,
  advancePregame,
  SessionCoordinator,
  resumePromptLifecycle,
  getEffectSchema,
  validateEffectSchema,
  validate,
  checkProhibitions,
  attackHandPayments,
  GameActionSchema,
  primeCatalogDefinitions,
  injectSchemasIntoCardDb,
} from "./.cache/catalog-engine-a12178c22e9a93ccd4e05727ea241f2ba457249c-v12.mjs";

const shippedRanker = JSON.parse(readFileSync(new URL("./data/local-action-policy.json", import.meta.url), "utf8"));
export const localAIVersion = shippedRanker?.version ?? "unversioned";
const cards = JSON.parse(
  readFileSync(new URL("./data/cards.json", import.meta.url)),
);
const defenseExamples = JSON.parse(readFileSync(new URL("./data/local-defense-policy.json", import.meta.url))).hist;
const coord = new SessionCoordinator();
const definitions = new Map();
const characterDonLocks = new Map();
applyCatalogErrata(getEffectSchema);
applyAttackFixes(getEffectSchema, cards);
applyChoiceFixes(getEffectSchema);
applyTargetFixes(getEffectSchema, cards);
const fieldKeywords = ["BLOCKER", "RUSH", "RUSH_CHARACTER", "DOUBLE_ATTACK", "BANISH", "UNBLOCKABLE"];
const seatName = index => index === 0 ? "p1" : index === 1 ? "p2" : null;
export const catalogRulesVersion = "catalog-20261203.1";
const reviewedCards = JSON.parse(readFileSync(new URL("./data/effect-reviews.json", import.meta.url)));
const heldCards = new Map(Object.entries(reviewedCards)
  .filter(([,r]) => Object.keys(r.gaps ?? {}).length)
  .map(([id,r]) => [id,Object.values(r.gaps)[0]]));
export const catalogRulesAvailable = id => definitions.has(id) && !heldCards.has(id);
export const catalogRuleFinding = id => heldCards.get(id) ?? null;
function rulesHold(ids) {
  const findings = [...new Set(ids)].filter(id=>heldCards.has(id));
  return findings.length ? "Rules review required for " + findings.join(", ") + ". " + heldCards.get(findings[0]) : null;
}
for (const c of Object.values(cards)) {
  const schema =
    c.id === "P-118"
      ? {
          card_id: c.id,
          card_name: c.name,
          card_type: "Character",
          effects: [
            {
              id: "play_egghead_or_trigger",
              category: "auto",
              trigger: { keyword: "ON_PLAY" },
              conditions: {
                type: "LEADER_PROPERTY",
                controller: "SELF",
                property: { trait: "Egghead" },
              },
              actions: [
                {
                  type: "PLAY_CARD",
                  target: {
                    type: "CHARACTER_CARD",
                    source_zone: "HAND",
                    count: { up_to: 1 },
                    filter: {
                      card_type: "CHARACTER",
                      cost_max: 5,
                      any_of: [{ traits: ["Egghead"] }, { has_trigger: true }],
                    },
                  },
                  params: { source_zone: "HAND" },
                },
              ],
            },
          ],
        }
      : getEffectSchema(c.id);
  applyOptionalDonCosts(schema, c.effect);
  const card = {
    id: c.id,
    name: c.name,
    type: c.kind[0] + c.kind.slice(1).toLowerCase(),
    color: c.color.split("/"),
    attribute: c.attribute.split("/"),
    types: c.traits.split("/"),
    cost: c.printedStats.cost === "" ? null : c.cost,
    power: c.printedStats.power === "" ? null : c.power,
    counter: c.printedStats.counter === "" ? null : c.counter,
    life: c.kind === "LEADER" ? c.life : null,
    effectText: c.effect,
    triggerText: c.trigger || null,
    effectSchema: schema,
    keywords: {
      rush: false,
      rushCharacter: false,
      blocker: false,
      trigger: false,
      banish: false,
      doubleAttack: false,
      unblockable: false,
    },
    imageUrl: null,
  };
  definitions.set(c.id, card);
  if(c.kind==="CHARACTER") {
    const pure=(schema?.effects??[]).filter(onlyReadiesDonThenProhibits);
    if(pure.length)characterDonLocks.set(c.id,new Set(pure.map(e=>e.id)));
  }
}
primeCatalogDefinitions(definitions);
const classifiedDefinitions = new Map(definitions);
injectSchemasIntoCardDb(classifiedDefinitions);
export function cardClassification(id) {
  const d = classifiedDefinitions.get(id);
  return {
    cardType: d.type, traits: d.types, colors: d.color, attributes: d.attribute,
    printed: {cost:d.cost, power:d.power, counter:d.counter, life:d.life},
    keywords: Object.keys(d.keywords).filter(k => d.keywords[k] === true),
    effectSchema: d.effectSchema ?? null,
  };
}
export function coverage(ids) {
  return ids.map((id) => {
    const d = definitions.get(id);
    const vanilla = d && !d.effectText && !d.triggerText;
    const errors = d?.effectSchema
      ? validateEffectSchema(d.effectSchema, id)
      : vanilla
        ? []
        : ["Missing effect schema"];
    return { id, kind: vanilla ? "vanilla" : "effect", errors };
  });
}
function player(d, id, fixture) {
  const entry = (number, quantity) => {
    const cardData = definitions.get(number);
    if (!cardData) throw Error("Unknown card " + number);
    return { cardId: number, quantity, cardData };
  };
  const leader = entry(d.leader, 1);
  if (leader.cardData.type !== "Leader") throw Error("Choose one Leader");
  const deck = Object.entries(d.cards).map(([c, n]) => entry(c, n));
  if (
    deck.some(
      (e) =>
        e.cardData.type === "Leader" ||
        !Number.isInteger(e.quantity) ||
        e.quantity < 1,
    ) ||
    deck.reduce((n, e) => n + e.quantity, 0) !== 50
  )
    throw Error("Expected 50 main-deck cards");
  if (!fixture) {
    for (const {cardId,quantity} of deck) {
      if (quantity > copyLimit(cards[cardId])) throw Error(cardId + " exceeds its deck copy limit.");
      if (!eligibleForLeader(d.leader,cards[cardId],cards))
        throw Error(cardId + " is ineligible for Leader " + d.leader + ".");
    }
  }
  return { userId: id, leader, deck };
}
function services(db) {
  const auto = (s) => coord.advanceStartOfTurn(s, db);
  return {
    advanceStartOfTurn: auto,
    drainPregame(s) {
      const r = advancePregame(s, db, null);
      return r.done ? auto(r.state) : r.state;
    },
  };
}
export function leaderColors(id) {
  const card = definitions.get(id);
  if (card?.type !== "Leader") throw Error("Choose a catalog Leader.");
  return [...card.color].sort().join("/");
}
export function catalogDeck(parsed) {
  const issues = parsed.issues.filter(
    (issue) => !issue.startsWith("Effects outside the practice pool:"),
  );
  if (issues.length) throw Error(issues.join(" "));
  const cards = {};
  for (const [print, n] of Object.entries(parsed.mainCards)) {
    const id = print.replace(/AA\d*$/, "");
    cards[id] = (cards[id] || 0) + n;
  }
  return { leader: parsed.leader, cards };
}
export function createCatalogMatch(a, b, seed, first = "p1", optionsVersion = 4, identicalOrder=false, priorityWinner) {
  const hold = rulesHold([a.leader,...Object.keys(a.cards),b.leader,...Object.keys(b.cards)]);
  if (hold) throw Error(hold);
  return dealCatalogMatch(a,b,seed,first,optionsVersion,identicalOrder,priorityWinner,false);
}
// Isolated rules tests can put many copies of one subject in a controlled position.
export function createCatalogRulesFixture(a,b,seed,first="p1",optionsVersion=4,identicalOrder=false,priorityWinner) {
  return dealCatalogMatch(a,b,seed,first,optionsVersion,identicalOrder,priorityWinner,true);
}
function dealCatalogMatch(a,b,seed,first,optionsVersion,identicalOrder,priorityWinner,fixture) {
  const payload = {
    gameId: seed,
    player1: player(a, "p1",fixture),
    player2: player(b, "p2",fixture),
    format: "standard",
    mode: "SOLITAIRE",
    pregameMode: first === "coin" ? "PRIORITY_ROLL" : first === "p1" ? "SIDE_A_FIRST" : "SIDE_B_FIRST",
  };
  const { state, cardDb } = prepareDecksAndLeaders(
    payload,
    createDeterministicExecutionContext(seed),
  );
  if(identicalOrder){
    if(a.leader!==b.leader)throw Error("Matched order requires identical Leaders.");
    const [left,right]=state.players;
    const copies=new Map();
    for(const card of right.deck){const list=copies.get(card.cardId)??[];list.push(card);copies.set(card.cardId,list);}
    if(left.deck.length!==right.deck.length)throw Error("Matched order requires identical deck lists.");
    right.deck=left.deck.map(card=>{
      const equivalent=copies.get(card.cardId)?.pop();
      if(!equivalent)throw Error("Matched order requires identical deck lists.");
      return equivalent;
    });
  }
  const pregame = startPregame(state, payload.pregameMode);
  // Map one seeded coin bit to the engine's two-sided priority comparison.
  if(priorityWinner!==undefined && (first!=="coin" || !["p1","p2"].includes(priorityWinner)))
    throw Error("Invalid opening priority seat");
  const heads = priorityWinner ? priorityWinner === "p1" : (createHash("sha256").update(String(seed)).digest()[0] & 1) === 0;
  const start = first === "coin"
    ? advancePregame(pregame, cardDb, heads ? [2, 1] : [1, 2]).state
    : services(cardDb).drainPregame(pregame);
  return restoreCatalog(
    { state: start, revision: 0, trace: [], ...(identicalOrder?{mirrorOrderSeed:String(seed)}:{}), optionsVersion, openLists:structuredClone([a,b]), ids: [...cardDb.keys()] },
    cardDb,fixture,
  );
}
function promptMoves(o, optionsVersion) {
  switch (o.promptType) {
    case "PLAYER_CHOICE":
      return o.choices
        .filter((c) => !c.disabled)
        .map((c) => [{ type: "PLAYER_CHOICE", choiceId: c.id }, c.label]);
    case "OPTIONAL_EFFECT":
      return [
        [{ type: "PLAYER_CHOICE", choiceId: "accept" }, "Activate effect"],
        [{ type: "PASS" }, "Decline"],
      ];
    case "REVEAL_TRIGGER":
      return [true, false].map((reveal) => [
        { type: "REVEAL_TRIGGER", reveal },
        reveal ? "Use Trigger" : "Take Life into hand",
      ]);
    case "SELECT_TARGET": {
      const lists = [];
      const ids = o.validTargets;
      if (o.countMin <= 1) for (const id of ids) lists.push([id]);
      if (o.countMin === 0) lists.push([]);
      if (o.countMax > 1)
        for (
          let n = Math.max(2, o.countMin);
          n <= Math.min(o.countMax, ids.length);
          n++
        )
          lists.push(ids.slice(0, n));
      if (!lists.length) lists.push(ids.slice(0, o.countMin));
      if (o.dualTargets)
        lists.unshift([
          ...new Set(
            o.dualTargets.slots.flatMap((s) => s.validIds.slice(0, s.countMin)),
          ),
        ]);
      let groups;
      if(optionsVersion>=3 && o.dualTargets){
        groups=[];
        for(const group of slotSelections(o)){
          groups.push(group);
          if(groups.length>=256)break;
        }
      }else groups=optionsVersion>=2 ? expandTargets(o,lists,256,true) : lists;
      return groups.map((selectedInstanceIds) => [
        { type: "SELECT_TARGET", selectedInstanceIds },
        "Choose " +
          (selectedInstanceIds
            .map(
              (id) => o.cards?.find((c) => c.instanceId === id)?.cardId || id,
            )
            .join(", ") || "none"),
      ]);
    }
    case "ARRANGE_TOP_CARDS": {
      const ids = o.cards.map((c) => c.instanceId);
      const destinations = deckDestinations(o);
      const picks = o.maxKeep === 0 ? [] : (o.validTargets ?? ids);
      const selections = picks.map(id => [id]);
      // Search effects such as Iceburg can keep two distinct eligible cards.
      if (o.maxKeep > 1) {
        for (let a = 0; a < picks.length; a++)
          for (let b = a + 1; b < picks.length; b++)
            selections.push([picks[a], picks[b]]);
      }
      selections.push([]);
      if(optionsVersion>=2){
        for(let count=3; count<=Math.min(o.maxKeep??1,picks.length);count++){
          for(const group of subsets(picks,count)){
            if(selections.length>=256)break;
            selections.push(group);
          }
          if(selections.length>=256)break;
        }
      }
      const defaults=destinations.flatMap(destination => selections.map(kept => [
        {
          type: "ARRANGE_TOP_CARDS",
          keptCardInstanceId: kept[0] ?? "",
          keptCardInstanceIds: kept,
          orderedInstanceIds: ids.filter(id => !kept.includes(id)),
          destination,
        },
        (kept.length ? "Keep " + kept.map(id => o.cards.find(c => c.instanceId === id)?.cardId).join(", ") : "Keep none") +
          (destinations.length > 1 ? " · Return to " + destination : ""),
      ]));
      return optionsVersion>=4 ? expandSearchOrders(o,defaults) : defaults;
    }
    case "REDISTRIBUTE_DON":
      return [
        [{ type: "REDISTRIBUTE_DON", transfers: [] }, "Finish moving DON!!"],
      ];
    default:
      return [];
  }
}
// Old saves used the same number for both seats' turns. Only clear a marker
// when an actual play event confirms the card entered before the last handoff.
function restoreTurnMarkers(state) {
  const events = state.eventLog ?? [];
  const handoff = events.findLastIndex(event => event.type === "TURN_STARTED");
  if (handoff < 1) return state;
  const played = new Map();
  events.forEach((event, i) => {
    if (event.type === "CARD_PLAYED") played.set(event.payload.cardInstanceId, i);
  });
  const restore = card => card && card.turnPlayed === state.turn.number && played.get(card.instanceId) < handoff
    ? { ...card, turnPlayed: null }
    : card;
  return { ...state, players: state.players.map(p => ({
    ...p, characters: p.characters.map(restore), stage: restore(p.stage),
  })) };
}

export function hydrate(snapshot, preparedDb) { return restoreCatalog(snapshot,preparedDb,false); }
export function hydrateRulesFixture(snapshot) { return restoreCatalog(snapshot,undefined,true); }
function restoreCatalog(snapshot, preparedDb, fixture) {
  let { state, revision, trace, ids } = snapshot;
  const hold = fixture ? null : rulesHold(ids);
  const startedRulesVersion = snapshot.startedRulesVersion ?? snapshot.rulesVersion ??
    (preparedDb ? catalogRulesVersion : "catalog-legacy");
  if (!preparedDb && snapshot.errataVersion !== catalogErrataVersion) state = restoreCatalogErrata(state, cards);
  // The engine numbers a round only after both seats have acted. Its first
  // turn has no TURN_STARTED event; subsequent handoffs emit exactly one.
  let turnSequence = snapshot.turnSequence ??
    (1 + (state.eventLog ?? []).filter(e => e.type === "TURN_STARTED").length);
  if (!preparedDb && !snapshot.seatTurnMarkers) state = restoreTurnMarkers(state);
  // Resume older saves by rebuilding decision memory from committed actions.
  const memory=snapshot.opaiMemory ? structuredClone(snapshot.opaiMemory) :
    {declined:[],pending:null,turn:null,counters:{p1:0,p2:0}};
  function remember(entry){
    const cmd=entry.command;
    if(memory.turn!==entry.turn){memory.declined=[];memory.pending=null;memory.turn=entry.turn;}
    if(cmd.type==="USE_COUNTER" || cmd.type==="USE_COUNTER_EVENT")memory.counters[entry.player]++;
    if(cmd.choiceId==="choose-value:0" && memory.pending){
      if(!memory.declined.includes(memory.pending))memory.declined.push(memory.pending);
      memory.pending=null;
    }else if(cmd.type==="ACTIVATE_EFFECT"){
      if(memory.pending)memory.declined=[];
      memory.pending=cmd.cardInstanceId+"/"+cmd.effectId;
    }else{memory.declined=[];memory.pending=null;}
  }
  if(!snapshot.opaiMemory)for(const entry of trace)remember(entry);
  const mirrorOrderSeed=snapshot.mirrorOrderSeed;
  const optionsVersion=snapshot.optionsVersion ?? 1;
  const openLists=snapshot.openLists;
  let strategyProfiles;
  const matchPolicy=savedPolicy(snapshot.policyVersion,shippedRanker);
  const db =
    preparedDb ?? new Map(ids.map((id) => [id, { ...definitions.get(id) }]));
  if (!preparedDb) for (const [id, d] of db) d.keywords = snapshot.keywords[id];
  const keywords =
    snapshot.keywords ??
    Object.fromEntries([...db].map(([id, d]) => [id, d.keywords]));
  const seat = () =>
    state.pendingPrompt?.respondingPlayer ??
    (state.turn.battleSubPhase != null
      ? 1 - state.turn.activePlayerIndex
      : state.turn.activePlayerIndex);
  const current = () => state.players[seat()];
  const publicPrompt = () =>
    state.pendingPrompt
      ? filterPromptOptionsForPlayer(state.pendingPrompt.options)
      : undefined;
  function visibleEffectSource(effect) {
    for (const player of state.players) {
      const found = [player.leader, ...player.characters, player.stage, ...player.trash]
        .find(card => card?.instanceId === effect.sourceCardInstanceId);
      if (found) return cards[found.cardId];
    }
  }
  const activeRestriction = e => e.usesRemaining !== 0 &&
    isProhibitionConditionMet(e,state,db) && !isProhibitionOverridden(e,state,db);
  const handAttackTax = e => e.prohibitionType === "CANNOT_ATTACK" &&
    e.conditionalOverride?.action?.target?.type === "CARD_IN_HAND" &&
    e.conditionalOverride.action.target.count?.exact === 2;
  function boardRestrictions() {
    return state.prohibitions.filter(e => !e.appliesTo?.length && !handAttackTax(e) && activeRestriction(e)).map(e => {
      const source = visibleEffectSource(e);
      return {type:e.prohibitionType, controller:seatName(e.controller), duration:e.duration?.type,
        source:source?.name, sourceText:source?.effect, scope:e.scope?.controller ?? e.target?.controller};
    });
  }
  function statuses(c, live = false) {
    if (!["LEADER","CHARACTER","STAGE"].includes(c.zone)) return [];
    return [...state.activeEffects,...state.prohibitions].flatMap(e=>{
      let modifiers = e.modifiers;
      if (live && modifiers) {
        modifiers = modifiers.filter(m => modifierAppliesToCard(e, m, c, state, db) &&
          isModifierConditionMet(e, m, state, db));
        if (!modifiers.length) return [];
      } else {
        if (!e.appliesTo?.includes(c.instanceId) &&
          !(live && e.prohibitionType && !e.appliesTo?.length && (e.target || e.scope?.filter) &&
            isProhibitedForCard({...state,prohibitions:[e]},c.instanceId,e.prohibitionType,db))) return [];
        if (live && e.prohibitionType && !activeRestriction(e)) return [];
      }
      const source = visibleEffectSource(e);
      const condition = e.conditions;
      const comparator = {">=":"at least", "<=":"at most", "===":"exactly", "==":"exactly", ">":"more than", "<":"fewer than"}[condition?.operator];
      const applies = condition?.type === "DON_FIELD_COUNT" && comparator && Number.isFinite(condition.value)
        ? "while " + (condition.controller === "SELF" ? "its controller" : "the opponent") + " has " +
          comparator + " " + condition.value + " DON!! in play"
        : condition && "while its condition is met";
      return {source: source?.name, duration:e.duration?.type,
        ...(applies ? {condition:applies} : {}),
        effects:handAttackTax(e) ? ["Trash 2 cards from hand for each attack"] : modifiers?.map(m=>[m.type,m.params?.keyword ?? m.keyword,m.params?.amount ?? m.value]
          .filter(v=>typeof v==="string" || typeof v==="number").join(" ")) ?? [e.prohibitionType]};
    });
  }
  function printedCard(c) {
    const definition = db.get(c.cardId), catalog = cards[c.cardId];
    return {cardNumber: c.cardId, name: catalog?.name, kind: catalog?.kind,
      printedCost: catalog?.kind === "LEADER" ? null : definition.cost,
      printedPower: ["LEADER", "CHARACTER"].includes(catalog?.kind) ? definition.power : null};
  }
  function battleStats(c) {
    const battle = state.turn.battle;
    if (!battle) return {};
    const power = c.instanceId === battle.attackerInstanceId ? battle.attackerPower :
      c.instanceId === battle.targetInstanceId ? battle.defenderPower : undefined;
    return Number.isFinite(power) ? {battlePower: power} : {};
  }
  const card = (c, live = false) => ({
    ...printedCard(c),
    effect: cards[c.cardId]?.effect,
    trigger: cards[c.cardId]?.trigger,
    ...battleStats(c),
    statuses: statuses(c, live),
    ...(live && ["LEADER","CHARACTER","STAGE"].includes(c.zone) ? {
      effectiveKeywords: fieldKeywords.filter(k => hasEffectiveKeyword(c,db.get(c.cardId),k,state,db) &&
        !hasRemovedKeyword(c,k,state,db)),
      effectsNegated: isCardNegated(c,state,db),
      usedEffectIds: Object.keys(state.turn.oncePerTurnUsed).filter(id =>
        state.turn.oncePerTurnUsed[id].includes(c.instanceId)),
    } : {}),
    cost: getEffectiveCostForRead(c, db.get(c.cardId), state, db),
    ...(c.zone === "HAND" && db.get(c.cardId).type === "Character"
      ? {playCost: getEffectiveCost(db.get(c.cardId), state, c.instanceId, db)} : {}),
    counter:
      c.zone === "HAND"
        ? getEffectiveCounterValue(c, db.get(c.cardId), state, db)
        : undefined,
    instanceId: c.instanceId,
    rested: c.state === "RESTED",
    ...(c.zone==="CHARACTER" && c.turnPlayed===state.turn.number?{enteredThisTurn:true}:{}),
    power: getEffectivePower(c, db.get(c.cardId), state, db),
    don: c.attachedDon?.length ?? 0,
    attachedDon: c.attachedDon?.map((d) => d.instanceId) ?? [],
  });
  function moves() {
    if (state.status === "FINISHED" || hold) return [];
    const prompt = state.pendingPrompt;
    if (prompt) {
      const options=publicPrompt();
      const proposed=promptMoves(options,optionsVersion).map(([cmd,label,orderVariant])=>[{...cmd,promptId:prompt.promptId},label,orderVariant]);
      if (prompt.attackDeclaration) return [...proposed, [{type:"PASS", promptId:prompt.promptId}, "Cancel attack"]];
      if(optionsVersion<2 || options.promptType!=="SELECT_TARGET" || !(options.aggregateConstraint || options.uniquenessConstraint ||
          options.namedDistribution || options.dualTargets))return proposed;
      // Complex restrictions are defined by the resolving card. Ask that same engine
      // about preview candidates; the player's free selection uses it again on submit.
      return proposed.filter(([cmd])=>{
        try{resolveCommand(cmd,seat());return true;}
        catch(error){if(error instanceof RejectedMove)return false;throw error;}
      });
    }
    const me = current(),
      enemy = state.players[1 - seat()],
      field = [me.leader, ...me.characters.filter(Boolean)];
    const commands = [];
    const add = (cmd, label) => {
      const due = cmd.type === "DECLARE_ATTACK" ? attackHandPayments(state,cmd.attackerInstanceId,db).length * 2 : 0;
      const candidate = due ? {...cmd, attackPaymentIds:me.hand.slice(0,due).map(c=>c.instanceId)} : cmd;
      if (
        !validate(state, candidate, db, seat()) &&
        !checkProhibitions(state, candidate, db, seat())
      )
        commands.push([cmd, due ? label + " · Trash " + due + " from hand" : label]);
    };
    if (state.turn.battleSubPhase) {
      for (const c of me.characters.filter(Boolean))
        add(
          { type: "DECLARE_BLOCKER", blockerInstanceId: c.instanceId },
          "Block with " + cards[c.cardId].name,
        );
      const target = state.turn.battle?.targetInstanceId;
      if (target) {
        const targets = [...field].sort(
          (a, b) =>
            Number(b.instanceId === target) - Number(a.instanceId === target),
        );
        for (const c of me.hand) {
          const type =
            db.get(c.cardId).type === "Event"
              ? "USE_COUNTER_EVENT"
              : "USE_COUNTER";
          for (const dest of targets) {
            add(
              {
                type,
                cardInstanceId: c.instanceId,
                counterTargetInstanceId: dest.instanceId,
              },
              "Counter with " +
                cards[c.cardId].name +
                " Ã‚Â· " +
                cards[dest.cardId].name,
            );
            if (type === "USE_COUNTER_EVENT") break;
          }
        }
      }
      add({ type: "PASS" }, "Pass");
      return commands;
    }
    for (const c of me.hand) {
      const positions =
        me.characters.every(Boolean) && db.get(c.cardId).type === "Character"
          ? [0, 1, 2, 3, 4]
          : [undefined];
      for (const position of positions)
        add(
          { type: "PLAY_CARD", cardInstanceId: c.instanceId, position },
          "Play " +
            cards[c.cardId].name +
            (position === undefined ? "" : " into slot " + (position + 1)),
        );
    }
    for (const c of [
      ...field,
      ...(me.stage ? [me.stage] : []),
      ...me.hand,
      ...me.trash,
    ]) {
      for (const e of db.get(c.cardId).effectSchema?.effects || [])
        if (
          e.trigger?.keyword === "ACTIVATE_MAIN" ||
          e.trigger?.any_of?.some((t) => t.keyword === "ACTIVATE_MAIN")
        )
          add(
            {
              type: "ACTIVATE_EFFECT",
              cardInstanceId: c.instanceId,
              effectId: e.id,
            },
            "Activate " + cards[c.cardId].name,
          );
    }
    for (const c of field)
      for (const t of [enemy.leader, ...enemy.characters.filter(Boolean)])
        add(
          {
            type: "DECLARE_ATTACK",
            attackerInstanceId: c.instanceId,
            targetInstanceId: t.instanceId,
          },
          cards[c.cardId].name + " attacks " + cards[t.cardId].name,
        );
    for (const c of field)
      add(
        { type: "ATTACH_DON", count: 1, targetInstanceId: c.instanceId },
        "Attach DON!! to " + cards[c.cardId].name,
      );
    add({ type: "ADVANCE_PHASE" }, "End turn");
    return commands;
  }
  class RejectedMove extends Error {}
  function resolveCommand(cmd,i) {
    let commandState = state;
    const prompt = state.pendingPrompt;
    if (prompt?.attackDeclaration) {
      commandState = {...state, pendingPrompt:null};
      if (cmd.type !== "CONCEDE") {
        if (cmd.promptId !== prompt.promptId) throw new RejectedMove("That attack payment is stale");
        if (cmd.type === "PASS") return commandState;
        if (cmd.type !== "SELECT_TARGET") throw new RejectedMove("Pay for the proposed attack or cancel");
        cmd = {...prompt.attackDeclaration, attackPaymentIds:cmd.selectedInstanceIds};
      }
    } else if (!prompt && cmd.type === "DECLARE_ATTACK" && !cmd.attackPaymentIds) {
      const due = attackHandPayments(state,cmd.attackerInstanceId,db).length * 2;
      if (due) {
        const hand = state.players[i].hand;
        const trial = {...cmd,attackPaymentIds:hand.slice(0,due).map(c=>c.instanceId)};
        const veto = validate(state,trial,db,i) || checkProhibitions(state,trial,db,i);
        if (veto) throw new RejectedMove(veto);
        return {...state,pendingPrompt:{
          promptId:"attack-payment:" + revision, respondingPlayer:i, attackDeclaration:{...cmd},
          options:{promptType:"SELECT_TARGET",cards:hand,validTargets:hand.map(c=>c.instanceId),
            countMin:due, countMax:due, effectDescription:"Edward.Newgate · attack payment",
            instruction:"Choose " + due + " cards from your hand to trash, or cancel the attack.", ctaLabel:"Pay and attack"},
        }};
      }
    }
    // Common random numbers for independent mulligans. Normal match RNG resumes
    // after the redraw. IDs and event counters produced by the engine are retained.
    const mirrorRedraw=mirrorOrderSeed!==undefined && cmd.choiceId==="REDRAW" &&
      state.pendingPrompt?.options.effectDescription==="PREGAME_MULLIGAN";
    const old=state.executionContext;
    const input=mirrorRedraw?{...commandState,executionContext:{...old,version:1,
      rngState:createDeterministicExecutionContext(mirrorOrderSeed+"/redraw",{version:1}).rngState}}:commandState;
    const result=coord.executeAction(input,[],i,cmd,db);
    if(result.kind==="reject")throw new RejectedMove(result.reason);
    let next=result.state;
    if(result.kind==="resume"){
      // PLACE_HAND_TO_DECK resumes in the choosing player's frame. Its printed
      // opponent selector was relative to the source before control passed.
      const frame=next.effectStack.at(-1), paused=frame?.pausedAction, prompt=next.pendingPrompt;
      if(paused?.type==="PLACE_HAND_TO_DECK" && paused.target?.type==="CARD_IN_HAND" &&
         paused.target.controller==="OPPONENT" && prompt?.resumeContext===frame.id &&
         frame.controller===prompt.respondingPlayer && prompt.options.promptType==="SELECT_TARGET" &&
         prompt.options.validTargets.every(id=>next.players[frame.controller].hand.some(c=>c.instanceId===id))){
        const normalized={...paused,target:{...paused.target,controller:"SELF"}};
        next={...next,effectStack:[...next.effectStack.slice(0,-1),{...frame,pausedAction:normalized}]};
      }
      const reply=resumePromptLifecycle(next,cmd,db,services(db));
      if(reply.responseRejected)throw new RejectedMove("Invalid prompt response");
      next=coord.surfaceRevealTrigger(reply.state,db);
    }
    if(mirrorRedraw){
      const {rngState,...advanced}=next.executionContext;
      next={...next,executionContext:{...old,...advanced,version:old.version}};
    }
    return next;
  }
  function act(rev, cmd, review=false) {
    if (rev !== revision) throw Error("Stale revision");
    if (hold && cmd?.type !== "CONCEDE") throw Error(hold);
    if (state.status === "FINISHED") throw Error("Match is complete");
    if (!cmd || typeof cmd.type !== "string")
      throw Error("Supply an engine command with a type");
    if (!GameActionSchema.safeParse(cmd).success)
      throw Error("Invalid game command or fields for " + cmd.type);
    if (
      cmd.type === "ATTACH_DON" &&
      (!Number.isInteger(cmd.count) || cmd.count < 1 || cmd.count > 10)
    )
      throw Error("Invalid DON!! count");
    if (["UNDO", "MANUAL_EFFECT"].includes(cmd.type))
      throw Error("Unsupported simulation action");
    const i = seat(),
      before = state.turn.number;
    checkPlayerCommand(state,i,cmd);
    const counterEvent=cmd.type==="USE_COUNTER_EVENT" && current().hand.find(c=>c.instanceId===cmd.cardInstanceId)?.cardId;
    const checks=review?reviewGeneralPlay(observe(),state.turn.battle,cmd,profileFor(openLists?.[i],cards)):[];
    const eventIndex = state.eventLog.length;
    const decisionTurn = state.pregame ? 0 : turnSequence;
    const proposedAttack = state.pendingPrompt?.attackDeclaration;
    state=resolveCommand(cmd,i);
    for (let index=eventIndex; index<state.eventLog.length; index++) {
      if (state.eventLog[index].type === "TURN_STARTED") turnSequence++;
    }
    trace.push({
      revision: revision++,
      turn: before,
      turnSequence: decisionTurn,
      player: i ? "p2" : "p1",
      rulesVersion: catalogRulesVersion,
      action: state.pendingPrompt?.attackDeclaration && cmd.type === "DECLARE_ATTACK" ? "PROPOSE_ATTACK" :
        proposedAttack && cmd.type === "SELECT_TARGET" ? "DECLARE_ATTACK" :
        proposedAttack && cmd.type === "PASS" ? "CANCEL_ATTACK" : cmd.type,
      ...(proposedAttack && cmd.type === "SELECT_TARGET" ? {attack:proposedAttack} : {}),
      ...(checks.length?{strategyChecks:checks}:{}),
      ...(counterEvent?{counterEvent}:{}),
      command: structuredClone(cmd),
    });
    remember(trace.at(-1));
  }
  const view = (p, live) => ({
    seat: seatName(state.players.indexOf(p)),
    leader: card(p.leader, live),
    board: p.characters.filter(Boolean).map(c => card(c, live)),
    stage: p.stage ? card(p.stage, live) : null,
    deckCount: p.deck.length,
    lifeCount: p.life.length,
    faceUpLife: p.life.flatMap((c, i) =>
      c.face === "UP"
        ? [
            {
              cardNumber: c.cardId,
              name: cards[c.cardId]?.name,
              position: i + 1,
            },
          ]
        : [],
    ),
    handCount: p.hand.length,
    trash: p.trash.map((c) => ({
      cardNumber: c.cardId,
      name: cards[c.cardId]?.name,
    })),
    donDeckCount: p.donDeck.length,
    activeDon: p.donCostArea.filter((d) => d.state === "ACTIVE").length,
    restedDon: p.donCostArea.filter((d) => d.state === "RESTED").length,
  });
  function observe(withPlayerControls=false, withCardStatuses=withPlayerControls) {
    const available=moves();
    const playSlots=withPlayerControls?available.flatMap(([cmd])=>{
      if(cmd.type!=="PLAY_CARD" || cmd.position!==undefined)return [];
      const c=current().hand.find(c=>c.instanceId===cmd.cardInstanceId);
      if(db.get(c.cardId).type!=="Character")return [];
      return [{cardInstanceId:c.instanceId,name:cards[c.cardId].name,slots:current().characters.flatMap((slot,i)=>slot?[]:[i])}];
    }):[];
    const first = seatName(state.pregame ? state.pregame.firstPlayerIndex : state.turn.firstPlayerIndex ?? 0);
    const setupPhase = {
      PRIORITY_ROLLING: "Determine first player", PRIORITY_CHOICE: "Determine first player",
      START_OF_GAME_FX: "Start of game", LIFE_PLACEMENT: "Life setup",
    };
    const battle = state.turn.battle;
    return {
      ...(withPlayerControls?{playSlots}:{}),
      ...(withCardStatuses?{boardRestrictions:boardRestrictions()}:{}),
      format: "1v1",
      rulesVersion: catalogRulesVersion,
      revision,
      ...(hold && state.status !== "FINISHED" ? {rulesHold:hold} : {}),
      turn: state.turn.number,
      turnSequence: state.pregame ? 0 : turnSequence,
      ...(state.status !== "FINISHED" && (state.turn.nextTurnQueue?.length || state.turn.extraTurnsPending) ? {
        extraTurnSeats: upcomingTurns(state).slice(0,-1).map(seatName),
        extraTurnActive: state.turn.extraTurnActive === true,
      } : {}),
      firstPlayer: first,
      ...(state.pregame ? {pregameStep:state.pregame.phase} : {}),
      turnPlayer: state.turn.activePlayerIndex === 0 ? "p1" : "p2",
      turnOwner: state.pregame || state.status === "FINISHED" ? null : seatName(state.turn.activePlayerIndex),
      turnPhase: state.pregame ? setupPhase[state.pregame.phase] ?? "Opening hand" : state.turn.phase,
      battleStep: state.turn.battleSubPhase,
      ...(battle ? {battle: {attackerInstanceId: battle.attackerInstanceId, targetInstanceId: battle.targetInstanceId}} : {}),
      activePlayer: seat() ? "p2" : "p1",
      decisionPlayer: state.status === "FINISHED" ? null : seatName(seat()),
      phase:
        state.status === "FINISHED"
          ? "finished"
          : (state.pendingPrompt?.options.promptType ??
            state.turn.battleSubPhase ??
            state.turn.phase),
      winner: state.winner == null ? null : state.winner ? "p2" : "p1",
      self: { ...view(current(), withCardStatuses), hand: current().hand.map(c => card(c)) },
      opponent: view(state.players[1 - seat()], withCardStatuses),
      prompt: publicPrompt(),
      promptId: state.pendingPrompt?.promptId,
      legalActions: available.map(([command, summary, orderVariant], i) => ({
        actionId: revision + ":" + i,
        ...(orderVariant?{orderVariant:true}:{}),
        command,
        summary,
      })),
    };
  }
  function offered(rev, id) {
    const o = observe(),
      a = o.legalActions.find((a) => a.actionId === id);
    if (!a) throw Error("Action not offered");
    act(rev, a.command,true);
    return observe();
  }
  function redundantActivations() {
    if (!state.prohibitions.some(p=>p.prohibitionType==="CANNOT_SET_DON_ACTIVE" &&
        p.controller===seat() && p.scope?.card_type_filter==="CHARACTER" && p.duration?.type==="THIS_TURN" &&
        p.sourceEffectBlockId==="" && !p.conditionalOverride && !p.conditions && p.usesRemaining===null)) return null;
    return new Set(current().characters.filter(c=>c?.cardId==="OP10-030").map(c=>c.instanceId));
  }
  function usefulCommand(cmd, excluded) {
    return !(cmd.type==="ACTIVATE_EFFECT" && cmd.effectId==="activate_set_don_active_then_prohibit" &&
      excluded.has(cmd.cardInstanceId));
  }
  function policyView(view,version=1) {
    let legalActions;
    if(version===2) {
      if(!state.prohibitions.some(p=>alreadyProhibitsCharacterDon(p,seat())))return view;
      const effects=new Map(current().characters.filter(c=>c && characterDonLocks.has(c.cardId))
        .map(c=>[c.instanceId,characterDonLocks.get(c.cardId)]));
      if(!effects.size)return view;
      legalActions=view.legalActions.filter(({command:c})=>c.type!=="ACTIVATE_EFFECT" || !effects.get(c.cardInstanceId)?.has(c.effectId));
    } else {
      const excluded=redundantActivations();
      if(!excluded?.size)return view;
      legalActions=view.legalActions.filter(a=>usefulCommand(a.command,excluded));
    }
    return legalActions.length>0 && legalActions.length<view.legalActions.length ? {...view,legalActions} : view;
  }
  function botMoves() {
    const options=moves(),excluded=redundantActivations();
    if(!excluded?.size)return options;
    const useful=options.filter(([cmd])=>usefulCommand(cmd,excluded));
    return useful.length?useful:options;
  }
  function bot(useLearnedDefense = true, ranker = matchPolicy, explain = false, openHand = true, deckOrder = true, knownLife = true, difficulty) {
    if (hold) throw Error(hold);
    const budget=searchBudget(difficulty ?? (ranker?.legalMoveSearch?5:0));
    if(difficulty!==undefined && budget.level>0 && !ranker.strategySearch)ranker={...ranker,strategySearch:true};
    const choices = botMoves();
    const me = current();
    if (["OP13-079", "OP18-021", "OP18-079"].includes(me.leader.cardId)) {
      const enemy = state.players[1 - seat()];
      const field = [me.leader, ...me.characters.filter(Boolean)];
      const activeDon = me.donCostArea.filter(d => d.state === "ACTIVE").length;
      const stageInHand = me.hand.some(c => cards[c.cardId].kind === "STAGE");
      const rank = ([cmd, label]) => {
        const battle = state.turn.battle;
        if (battle && !state.pendingPrompt) {
          const need = battle.attackerPower - battle.defenderPower + 1;
          if (cmd.type === 'PASS' && need <= 0) return 100;
          if (cmd.type === 'USE_COUNTER') {
            if (cmd.counterTargetInstanceId !== battle.targetInstanceId) return -10;
            const c = me.hand.find(c => c.instanceId === cmd.cardInstanceId);
            const value = getEffectiveCounterValue(c, db.get(c.cardId), state, db);
            if (need > 0 && value >= need) return 7 - value / 10000;
          }
        }
        if (cmd.type === "ARRANGE_TOP_CARDS") return 10 * cmd.keptCardInstanceIds.length;
        if (label === "Redraw" && me.hand.length && me.hand.every(c => cards[c.cardId].cost > 3)) return 10;
        if (cmd.type === "PASS" && state.turn.battleSubPhase && me.life.length >= 3 &&
            state.turn.battle?.targetInstanceId === me.leader.instanceId) return 10;
        if (cmd.type === "ACTIVATE_EFFECT") {
          if (cmd.cardInstanceId === me.stage?.instanceId && me.stage.cardId === "OP13-099" &&
              me.hand.some(c => cards[c.cardId].kind === "CHARACTER" && cards[c.cardId].traits.includes("Five Elders") &&
                cards[c.cardId].cost <= me.donCostArea.length)) return 80;
          if (cmd.cardInstanceId === me.leader.instanceId && me.leader.cardId === "OP18-021")
            return stageInHand && !me.stage ? 80 : -4;
          if (cmd.cardInstanceId === me.leader.instanceId && me.leader.cardId === "OP18-079")
            return me.life.length <= 1 && me.hand.length >= 3 ? 75 : -4;
        }
        if (cmd.type === "DECLARE_ATTACK") {
          const attacker = field.find(c => c.instanceId === cmd.attackerInstanceId);
          if (cmd.targetInstanceId === enemy.leader.instanceId &&
              card(attacker).power >= card(enemy.leader).power) return 70;
        }
        if (cmd.type === "PLAY_CARD") {
          const c = me.hand.find(c => c.instanceId === cmd.cardInstanceId);
          const data = cards[c.cardId];
          if (data.kind === "STAGE" && me.stage) return -4;
          if (c.cardId === "OP13-098" && enemy.stage && cards[enemy.stage.cardId].cost === 7) return 50;
          if (["OP13-098", "OP14-096"].includes(c.cardId)) return -4;
          return 30 + data.cost;
        }
        if (cmd.type === "ATTACH_DON" && activeDon && field.some(c => c.instanceId === cmd.targetInstanceId && c.state === "ACTIVE")) return 1;
        return 0;
      };
      const scores = new Map(choices.map(choice => [choice, rank(choice)]));
      choices.sort((a,b) => scores.get(b) - scores.get(a));
    }
    const battle = state.turn.battle;
    if (useLearnedDefense && battle && !state.pendingPrompt && battle.defenderPower > battle.attackerPower &&
        choices.some(([cmd]) => cmd.type === "USE_COUNTER" || cmd.type === "USE_COUNTER_EVENT")) {
      // Once the defender is ahead, the immediate attack already misses at any Life total.
      const example = defenseExamples[defenseKey(battle, me.leader.instanceId, 2)];
      if (example?.pass >= 4 && example.pass >= 3 * example.spend) {
        const pass = choices.findIndex(([cmd]) => cmd.type === "PASS");
        if (pass > 0) choices.unshift(...choices.splice(pass, 1));
      }
    }
    if (ranker && choices.length > 1 && ["PLAY_CARD","DECLARE_ATTACK","ATTACH_DON","USE_COUNTER"].includes(choices[0][0].type)) {
      const view=observe();
      const ranked=rankedChoice(view,ranker.weights ?? ranker,choices[0][0].type);
      const preferred=preferDon(view,ranked?.command ?? choices[0][0],ranker.don) ?? ranked;
      if(preferred){
        const key=JSON.stringify(preferred.command);
        const index=choices.findIndex(([cmd])=>JSON.stringify(cmd)===key);
        if(index>0)choices.unshift(...choices.splice(index,1));
      }
    }
    if(ranker?.defense && state.turn.battleSubPhase==="COUNTER_STEP" &&
       ["USE_COUNTER","USE_COUNTER_EVENT"].includes(choices[0]?.[0].type) &&
       conserveCounter(state.turn.battle,observe(),ranker.defense)){
      const pass=choices.findIndex(([cmd])=>cmd.type==="PASS");
      if(pass>0)choices.unshift(...choices.splice(pass,1));
    }
    if(ranker?.tactics && choices.length>1){
      const view=observe();
      const tactical=tacticalChoice(view,state.turn.battle,choices[0][0]);
      const preferred=chooseMain(view,tactical?.command ?? choices[0][0],ranker.main) ?? tactical;
      if(preferred){
        const index=choices.findIndex(([cmd])=>JSON.stringify(cmd)===JSON.stringify(preferred.command));
        if(index>0)choices.unshift(...choices.splice(index,1));
      }
    }
    if(ranker?.effects && state.pendingPrompt && choices[0]?.[0].choiceId?.startsWith("choose-value:")){
      const key=JSON.stringify([publicPrompt().effectDescription,choices.map(([cmd])=>cmd.choiceId)]);
      const counts=ranker.effects[key] || {};
      const best=Object.entries(counts).sort((a,b)=>b[1]-a[1]);
      if(best[0]?.[1]>=2 && best[0][1]>(best[1]?.[1] || 0)){
        const index=choices.findIndex(([cmd])=>cmd.choiceId===best[0][0]);
        if(index>0)choices.unshift(...choices.splice(index,1));
      }
    }
    let strategy;
    if(ranker?.strategy && choices.length>1){
      const view=observe();
      strategy=(ranker.openList && openLists && turnOrder(view,openLists[seat()],openLists[1-seat()],cards)) || (ranker.survival && surviveLeaderAttack(view,state.turn.battle,id=>db.get(id)?.effectSchema)) || (ranker.reserveDefense && reserveDefense(view,state.turn.battle,choices[0][0])) || (ranker.openingPlan && planOpening(view,cards)) || (ranker.attackBeforeReplacement && attackBeforeReplacement(view,choices[0][0])) || (ranker.counterPlan && planCounters(view,state.turn.battle,choices[0][0])) || (ranker.waterSeven && waterSevenLine(view,state.turn.oncePerTurnUsed?.when_attacking_set_active?.includes(me.leader.instanceId))) || (ranker.pressurePlan && planPressure(view,choices[0][0])) || (ranker.attackBudget && attackBudget(view,choices[0][0])) || (ranker.cardGoals && cardGoalMove(view,choices[0][0],ranker.waterSeven)) || strategicMove(view,choices[0][0]);
      if(strategy){
        const index=choices.findIndex(([cmd])=>JSON.stringify(cmd)===JSON.stringify(strategy.action.command));
        if(index>0)choices.unshift(...choices.splice(index,1));
      }
    }
    if(ranker?.battleReplies && choices[0]?.[0].type==="DECLARE_ATTACK"){
      const visible=observe();
      const possible=ranker.openList && openLists ? possibleCounterCards(openLists[1-seat()],visible.opponent,cards) : undefined;
      const line=compareBattleReplies(visible,choices[0][0],possible);
      if(line){
        const index=choices.findIndex(([cmd])=>JSON.stringify(cmd)===JSON.stringify(line.action.command));
        if(index>=0){choices.unshift(...choices.splice(index,1));strategy=line;}
      }
    }
    if(ranker?.promptWeights && state.pendingPrompt && choices.length>1){
      const preferred=promptPreference(observe(),cards,ranker.promptWeights);
      if(preferred){
        const index=choices.findIndex(([cmd])=>JSON.stringify(cmd)===JSON.stringify(preferred.command));
        if(index>0){
          choices.unshift(...choices.splice(index,1));
          strategy={action:preferred,goalId:"rank-prompt-options",goal:"Prefer this target or search result using visible card roles, available copies, and the effect being resolved."};
        }
      }
    }
    if(ranker?.resources && state.pendingPrompt?.options.promptType==="SELECT_TARGET" && choices.length>1){
      const candidate=chooseResourceTarget(observe(),choices[0][0],leaderPartners(me.leader.cardId));
      if(candidate){
        const index=choices.findIndex(([cmd])=>JSON.stringify(cmd)===JSON.stringify(candidate.action.command));
        if(index>=0){choices.unshift(...choices.splice(index,1));strategy=candidate;}
      }
    }
    if(ranker?.nextDraw && choices[0]?.[0].type==="ARRANGE_TOP_CARDS"){
      const ordered=planNextDraw(observe(),choices[0][0],cards);
      if(ordered){
        choices.unshift([ordered,"Order the next draws"]);
        strategy={action:{command:ordered},goalId:"plan-next-draw",goal:"Put a playable card with defensive value or a new hand role near the top."};
      }
    }
    if(ranker?.survival && state.pendingPrompt?.options.promptType==="SELECT_TARGET" &&
       state.turn.battle?.targetInstanceId===me.leader.instanceId && me.life.length===0){
      const previous=trace.at(-1);
      if(previous?.counterEvent && battleCounterBoost(db.get(previous.counterEvent)?.effectSchema)){
        const index=choices.findIndex(([cmd])=>cmd.selectedInstanceIds?.length===1 && cmd.selectedInstanceIds[0]===me.leader.instanceId);
        if(index>=0){
          choices.unshift(...choices.splice(index,1));
          strategy={action:{command:choices[0][0]},goalId:"survive-leader-attack",goal:"Apply the Counter Event to the threatened Leader."};
        }
      }
    }
    if(ranker?.terminalDraw && !state.pendingPrompt && !state.turn.battleSubPhase && me.deck.length<=5 && choices.length>1){
      const terminal=terminalDraws(observe(),choices,id=>db.get(id)?.effectSchema,cmd=>{
        const next=resolveCommand(cmd,seat());
        return next.winner==null?undefined:next.winner===0?"p1":"p2";
      });
      if(terminal){
        choices.splice(0,choices.length,...terminal.choices);
        strategy={action:{command:choices[0][0]},goalId:terminal.goalId,goal:terminal.goal};
      }
    }
    if((openHand || (ranker?.cardGoals && state.pendingPrompt?.options.promptType==="ARRANGE_TOP_CARDS")) && choices.length>1){
      const v=observe();
      if(v.prompt?.promptType==="ARRANGE_TOP_CARDS" || (!v.prompt && !v.battleStep && (v.opponent.lifeCount<=2 || choices[0][0].type==="DECLARE_ATTACK"))){
        strategyProfiles??=[0,1].map(n=>profileFor(openLists?.[n],cards));
        const i=seat(),profiles=[strategyProfiles[i],strategyProfiles[1-i]];
        const opposingHand=v.prompt?[]:state.players[1-i].hand.map(card);
        const suggestion=openHandMove(v,choices[0][0],opposingHand,profiles,id=>db.get(id)?.effectSchema);
        if(suggestion){
          const index=choices.findIndex(([cmd])=>JSON.stringify(cmd)===JSON.stringify(suggestion.action.command));
          if(index>=0){choices.unshift(...choices.splice(index,1));strategy=suggestion;}
        }
      }
    }
    if(deckOrder && choices.length>1 && !state.pendingPrompt && !state.turn.battleSubPhase && strategy?.goalId!=="verified-draw-win"){
      strategyProfiles??=[0,1].map(n=>profileFor(openLists?.[n],cards));
      const i=seat(),suggestion=deckOrderMove(observe(),choices[0][0],me.deck,state.players[1-i].deck,
        [strategyProfiles[i],strategyProfiles[1-i]],cards,id=>db.get(id)?.effectSchema);
      if(suggestion){
        const index=choices.findIndex(([cmd])=>JSON.stringify(cmd)===JSON.stringify(suggestion.action.command));
        if(index>=0){choices.unshift(...choices.splice(index,1));strategy=suggestion;}
      }
    }
    if(knownLife && choices.length>1 && !state.pendingPrompt && ["DECLARE_ATTACK","DECLARE_BLOCKER","USE_COUNTER","USE_COUNTER_EVENT"].includes(choices[0][0].type)){
      strategyProfiles??=[0,1].map(n=>profileFor(openLists?.[n],cards));
      const i=seat(),line=lifeCounterplay(observe(),choices[0][0],state.turn.battle,me.life,state.players[1-i].life,
        [strategyProfiles[i],strategyProfiles[1-i]],cards);
      if(line){
        const index=choices.findIndex(([cmd])=>JSON.stringify(cmd)===JSON.stringify(line.action.command));
        if(index>=0){choices.unshift(...choices.splice(index,1));strategy=line;}
      }
    }
    if(ranker?.rogerMirror && me.leader.cardId==="OP13-003" && state.players[1-seat()].leader.cardId==="OP13-003" && (!state.pendingPrompt || ranker.rogerResourcePlan) && choices.length>1 &&
       !["verified-draw-win","split-counter-pressure"].includes(strategy?.goalId)){
      const opponent=state.players[1-seat()];
      const v=observe();
      const legacy=rogerMirrorMove(v,choices[0][0],state.turn.battle,openHand && opponent.life.length===0?opponent.hand.map(card):undefined,ranker.rogerTurnPlan);
      const resource=(ranker.rogerResourcePlan && rogerResourceMove(v,legacy?.action.command ?? choices[0][0],state.turn.battle)) || legacy;
      const suggestion=(ranker.rogerTempo && rogerTempoMove(v,resource?.action.command ?? choices[0][0],state.turn.battle)) || resource;
      if(suggestion){
        const index=choices.findIndex(([cmd])=>JSON.stringify(cmd)===JSON.stringify(suggestion.action.command));
        if(index>=0){choices.unshift(...choices.splice(index,1));strategy=suggestion;}
      }
    }
    // Compare actual legal continuations at a critical decision. Only full-information
    // seats can search the authoritative state; rollout policies cannot recurse.
    if(ranker?.rogerTurnPlan && ((difficulty===undefined && !ranker.legalMoveSearch) || (ranker.strategySearch && budget.level>0)) && openHand && deckOrder && knownLife && me.life.length<=1 &&
       me.leader.cardId==="OP13-003" && state.players[1-seat()].leader.cardId==="OP13-003" &&
       !state.pendingPrompt && choices[0][0].type==="DECLARE_ATTACK"){
      const first=choices[0][0],actor=seat(),startPlayer=state.turn.activePlayerIndex;
      const alternatives=choices.filter(([cmd])=>cmd.type==="DECLARE_ATTACK" &&
        cmd.attackerInstanceId===first.attackerInstanceId).slice(0,6);
      if(alternatives.length>1){
        const rolloutPolicy={...ranker,rogerTurnPlan:false,legalMoveSearch:false};
        let best=-Infinity,selected;
        for(const option of alternatives){
          const branch=hydrate({state:structuredClone(state),revision,trace:trace.slice(),opaiMemory:memory,mirrorOrderSeed,ids,keywords,optionsVersion,openLists},db);
          branch.command(revision,option[0]);
          let projected=branch.observe(),replied=false;
          for(let step=0;step<45 && !projected.winner;step++){
            const turn=branch.snapshot().state.turn.activePlayerIndex;
            if(turn!==startPlayer)replied=true;
            else if(replied)break;
            projected=branch.bot(true,rolloutPolicy);
          }
          const future=branch.snapshot().state,own=future.players[actor],enemy=future.players[1-actor];
          const score=projected.winner?(future.winner===actor?10000:-10000):
            (own.life.length-enemy.life.length)*8+own.hand.length-enemy.hand.length+
            2*(own.characters.filter(Boolean).length-enemy.characters.filter(Boolean).length);
          if(score>best){best=score;selected=option;}
        }
        if(selected!==choices[0]){
          choices.unshift(...choices.splice(choices.indexOf(selected),1));
          strategy={action:{command:selected[0]},goalId:"roger-search-return",goal:"Compare attack targets through the projected return turn, prioritizing survival and forced wins."};
        }
      }
    }
    if(ranker?.rogerLessons && choices.length>1 && !state.pendingPrompt &&
       !["verified-draw-win","roger-count-finish"].includes(strategy?.goalId)){
      const position=learningPosition(observe(),state.turn.battle);
      const lesson=position && ranker.rogerLessons[position.key];
      if(lesson && position.actionKey(choices[0][0])===lesson.insteadOf){
        const index=choices.findIndex(([cmd])=>position.actionKey(cmd)===lesson.use);
        if(index>=0){
          choices.unshift(...choices.splice(index,1));
          strategy={action:{command:choices[0][0]},goalId:"roger-replay-lesson",goal:"Choose "+choices[0][1]+" based on the tested alternative from Roger training game "+lesson.round+", move "+lesson.revision+"."};
        }
      }
    }
    let general;
    if(ranker?.generalEfficiency && choices.length>1 && !state.pendingPrompt){
      strategyProfiles??=[0,1].map(i=>profileFor(openLists?.[i],cards));
      general=generalDecision(observe(),state.turn.battle,choices[0][0],strategyProfiles[seat()],strategyProfiles[1-seat()]);
      if(general && !["verified-draw-win","roger-count-finish","split-counter-pressure","survive-leader-attack"].includes(strategy?.goalId)){
        const index=choices.findIndex(([cmd])=>JSON.stringify(cmd)===JSON.stringify(general.action.command));
        if(index>0){choices.unshift(...choices.splice(index,1));strategy=general;}
      }
    }
    let reason;
    // A declined optional value changes no resources. Remember every source
    // declined in succession so two copies cannot activate each other forever.
    const skipped=new Set(memory.turn===state.turn.number && !memory.pending?memory.declined:[]);
    const last = trace.at(-1);
    if (last?.turn === state.turn.number &&
        last.command.effectId === 'activate_set_don_active_then_prohibit') {
      skipped.add(last.command.cardInstanceId + '/' + last.command.effectId);
    }
    let searchStats;
    if(budget.level>0 && !(ranker.strategySearch && ["verified-draw-win","roger-count-finish"].includes(strategy?.goalId)) && openHand && deckOrder && knownLife && choices.length>1){
      const actor=seat(),rolloutPolicy={...ranker,legalMoveSearch:false,rogerTurnPlan:ranker.strategySearch?ranker.rogerTurnPlan:false};
      const pool=[...choices,...botMoves()].filter(([cmd])=>cmd.type!=="ACTIVATE_EFFECT" ||
        !skipped.has(cmd.cardInstanceId+"/"+cmd.effectId));
      const expand=cmd=>{
        const branch=hydrate({state:structuredClone(state),revision,trace:trace.slice(),opaiMemory:memory,mirrorOrderSeed,ids,keywords,optionsVersion,openLists},db);
        try{branch.command(revision,cmd);return branch;}catch{return undefined;}
      };
      const evaluate=b=>positionValue(b.snapshot().state,actor,db);
      searchStats=searchChoices(pool,expand,evaluate,branch=>{
        let v=branch.observe();
        for(let step=0;step<budget.depth && !v.winner;step++){
          v=branch.bot(true,rolloutPolicy,false,true,true,true,ranker.strategySearch?0:undefined);
        }
        return evaluate(branch);
      },budget.width,ranker.strategySearch?5:1.5);
      if(searchStats){
        const [cmd,label]=searchStats.option;
        const i=choices.findIndex(([c])=>JSON.stringify(c)===JSON.stringify(cmd));
        if(i<0)choices.unshift(searchStats.option);else choices.unshift(...choices.splice(i,1));
        strategy={action:{command:cmd},goalId:"legal-move-search",goal:"Evaluate "+searchStats.expanded+
          " legal moves; project "+searchStats.continued+" candidate lines. Select "+label+"."};
      }
    }
    for (const [cmd] of choices)
      try {
        if (cmd.type === "ACTIVATE_EFFECT" && skipped.has(cmd.cardInstanceId + "/" + cmd.effectId)) continue;
        act(revision, cmd,explain);
        if(openHand)trace.at(-1).openHand=true;
        if(deckOrder)trace.at(-1).deckOrder=true;
        if(knownLife)trace.at(-1).knownLife=true;
        if(explain){
          const entry=trace.at(-1);
          if(difficulty!==undefined || ranker?.legalMoveSearch)entry.searchDifficulty=budget.level;
          if(general)entry.generalReview={category:general.goalId,met:JSON.stringify(general.action.command)===JSON.stringify(cmd)};
          if(searchStats)entry.search={level:budget.level,depth:budget.depth,expanded:searchStats.expanded,continued:searchStats.continued,score:searchStats.score,baseline:searchStats.baseline};
          if(strategy?.goalId && JSON.stringify(strategy.action.command)===JSON.stringify(cmd))entry.goalId=strategy.goalId;
          entry.reason=choices.length===1?"Only legal move.":strategy && JSON.stringify(strategy.action.command)===JSON.stringify(cmd)?strategy.goal:"Highest-priority valid move under the current OPAI policy.";
          entry.shortTerm=choices.find(([c])=>c===cmd)[1];
          entry.longTerm=strategy && JSON.stringify(strategy.action.command)===JSON.stringify(cmd)?strategy.goal:"No separate long-term plan was evaluated for this move.";
        }
        return observe();
      } catch (e) {
        reason = e.message;
      }
    throw Error(
      "No valid bot response in " +
        (state.pendingPrompt?.options.promptType || state.turn.phase) +
        ": " +
        (reason || "empty action list"),
    );
  }
  return {
    observe,
    policyView,
    bot,
    trace,
    act: offered,
    command: act,
    snapshot: () => ({ state, revision, trace, rulesVersion:catalogRulesVersion, startedRulesVersion,
      errataVersion:catalogErrataVersion, seatTurnMarkers:true, turnSequence,
      opaiMemory:structuredClone(memory), ...(mirrorOrderSeed===undefined?{}:{mirrorOrderSeed}), ids, keywords, optionsVersion, ...(openLists?{openLists}:{}), policyVersion:matchPolicy.version }),
  };
}
