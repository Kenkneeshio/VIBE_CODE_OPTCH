/** Public presentation vocabulary shared by the match pages and their recordings. */
const actions = {
  ADVANCE_PHASE: ["turn", "End turn"],
  PLAY_CARD: ["play", "Play card"],
  ATTACH_DON: ["attach", "Attach DON!!"],
  ACTIVATE_EFFECT: ["effect", "Activate effect"],
  DECLARE_ATTACK: ["attack", "Declare attack"],
  DECLARE_BLOCKER: ["block", "Declare Blocker"],
  USE_COUNTER: ["counter", "Use Character counter"],
  USE_COUNTER_EVENT: ["counter", "Play Counter Event"],
  REVEAL_TRIGGER: ["trigger", "Activate Life Trigger"],
  ARRANGE_TOP_CARDS: ["search", "Arrange cards from the deck"],
  SELECT_TARGET: ["choose", "Select targets"],
  REDISTRIBUTE_DON: ["attach", "Redistribute DON!!"],
  PLAYER_CHOICE: ["choose", "Resolve a choice"],
  PASS: ["pass", "Pass priority"],
  CONCEDE: ["forfeit", "Concede match"],
  keep: ["keep", "Keep opening hand"], redraw: ["mulligan", "Mulligan"],
  play: ["play", "Play Character"], attach: ["attach", "Attach DON!!"],
  leader: ["effect", "Activate Leader effect"], attack: ["attack", "Declare attack"],
  end: ["turn", "End turn"], block: ["block", "Declare Blocker"],
  pass: ["pass", "Pass priority"], counter: ["counter", "Use counter"],
  resolve: ["damage", "Resolve battle"], forfeit: ["forfeit", "Concede match"],
  "mulligan-decision": ["mulligan", "Mulligan decision"], "play-card": ["play", "Play card"],
  "resolve-effect": ["effect", "Resolve effect"], "attach-don": ["attach", "Attach DON!!"],
  "activate-main": ["effect", "Activate Main effect"], "activate-counter-event": ["counter", "Play Counter Event"],
  "resolve-trigger": ["trigger", "Resolve Life Trigger"],
  start: ["deal", "Deal opening hands"], ready: ["ready", "Player ready"],
};
export const mappedActionTypes = Object.freeze(Object.keys(actions));
export function commandCue(command, {actor, phase, kind} = {}) {
  const c = typeof command === "string" ? {type: command} : command || {};
  let [family,label] = actions[c.type] || ["choose", "Resolve action"];
  const id = String(c.choiceId || "").toUpperCase();
  if (c.type === "PLAYER_CHOICE") {
    if (id === "KEEP") [family,label] = actions.keep;
    else if (id === "REDRAW") [family,label] = actions.redraw;
    else if (id === "FIRST" || id === "SECOND") [family,label] = ["first", id === "FIRST" ? "Choose to play first" : "Choose to play second"];
    else if (id === "HAND" && phase === "TRIGGER") [family,label] = ["life","Take Life into hand"];
    else if (id === "TRIGGER" && phase === "TRIGGER") [family,label] = ["trigger","Activate Life Trigger"];
    else if (id === "NONE") [family,label] = ["pass","Choose none"];
    else if (id === "ACCEPT") [family,label] = ["effect","Activate optional effect"];
    else if (phase === "ARK" || phase === "OKIKU") [family,label] = ["rest","Resolve rest effect"];
    else if (phase === "BOOST") [family,label] = ["power","Choose a power boost"];
    else if (phase === "FRANKY_STAGE") [family,label] = ["stage","Play a Stage"];
  } else if (c.type === "mulligan-decision" && c.decision === "keep") [family,label] = actions.keep;
  else if ((c.type === "REVEAL_TRIGGER" && c.reveal === false) || (c.type === "resolve-trigger" && (c.useTrigger === false || c.optionId === "skip"))) [family,label] = ["life","Take Life into hand"];
  else if (family === "play" && kind === "STAGE") [family,label] = ["stage","Play Stage"];
  else if (family === "play" && kind === "EVENT") [family,label] = ["event","Play Event"];
  else if (family === "play" && kind === "CHARACTER") label = "Play Character";
  else if (c.type === "SELECT_TARGET" && c.selectedInstanceIds?.length === 0) label = "Choose no targets";
  else if (c.type === "REDISTRIBUTE_DON" && c.transfers?.length === 0) label = "Finish without moving DON!!";
  else if (c.type === "ATTACH_DON" && Number.isInteger(c.count)) label = "Attach " + c.count + " DON!!";
  else if (family === "pass" && /block/i.test(phase || "")) label = "Pass Blocker step";
  else if (family === "pass" && /counter/i.test(phase || "")) label = "Pass Counter step";
  return {family,label,...(actor ? {actor} : {})};
}

function publicSeats(view) {
  if (!view) return {};
  if (Array.isArray(view.players)) return Object.fromEntries(view.players.map((p,i)=>[p.seat || "p"+(i+1),p]));
  if (!view.self || !view.opponent) return {};
  const a = view.activePlayer;
  const b = a === "p1" ? "p2" : a === "p2" ? "p1" : (a?.[0] === "A" ? "B" : "A") + a?.slice(1);
  return {[a]:view.self,[b]:view.opponent};
}
function field(p) {return [p.leader,...(p.board || p.field || []),p.stage].filter(Boolean);}
const instance = c => c?.instanceId ?? c?.uid;
function count(p,key,alternate) {
  const n = p[key] ?? p[alternate];
  return Array.isArray(n) ? n.length : Number.isFinite(n) ? n : undefined;
}
/** Use public totals and face-up field cards only. A selected card in a private zone stays private. */
export function observationCues(before,after) {
  if (!before || !after) return [];
  const cues = [];
  const add = (family,label,actor,extra={}) => cues.push({family,label,actor,...extra});
  const sameTable = before.activeTable === after.activeTable;
  const old = sameTable ? publicSeats(before) : {};
  for (const [actor,p] of Object.entries(publicSeats(after))) {
    const prev = old[actor];
    if (!prev) continue;
    const delta = (key,alternate) => count(p,key,alternate) - count(prev,key,alternate);
    const life = delta("lifeCount","life"), deck = delta("deckCount","deck"), hand = delta("handCount","hand");
    const don = delta("donDeckCount","donDeck"), poolChange = Number.isFinite(don) ? -don : delta("total","total");
    const opening = /opening|mulligan|coin/i.test(before.turnPhase || before.phase || "");
    if (!opening && life) add("life",(life < 0 ? "Life decreased by " : "Life increased by ")+Math.abs(life),actor);
    if (poolChange > 0) add("don","Gain "+poolChange+" DON!!",actor);
    if (poolChange < 0) add("return","Return "+(-poolChange)+" DON!! to deck",actor);
    if (!opening && deck < 0 && hand > 0) add("draw","Deck to hand",actor);
    const trash = delta("trashCount","trash");
    if (trash > 0) add("trash",trash+" card"+(trash===1?"":"s")+" to trash",actor);
    if (p.faceUpLife?.length > prev.faceUpLife?.length) add("reveal","Life revealed",actor);
    const oldCards = new Map(field(prev).filter(c=>instance(c)!=null).map(c=>[instance(c),c]));
    const changes = new Set();
    for (const card of field(p)) {
      const previous = oldCards.get(instance(card));
      if (!previous) continue;
      for (const [changed,family,label] of [
        [card.rested===true && previous.rested===false,"rest","Card rested"],
        [card.rested===false && previous.rested===true,"active","Card set active"],
        [Number.isFinite(card.power) && Number.isFinite(previous.power) && card.power!==previous.power,"power","Field power changed"],
        [Number.isFinite(card.cost) && Number.isFinite(previous.cost) && card.cost!==previous.cost,"effect","Card cost changed"],
      ]) if (changed && !changes.has(family)) {
        changes.add(family);
        add(family,label,actor,{targetId:String(instance(card)),detail:card.name || ""});
      }
    }
  }
  if (after.winner != null && before.winner == null) {
    const winner = typeof after.winner === "number" ? "p"+(after.winner+1) : String(after.winner);
    add("victory",winner==="Draw" ? "Match drawn" : "Match won",winner);
  }
  return cues;
}

export function acceptedCues(command,before,after,actor,kind) {
  const primary=commandCue(command,{actor,kind,phase:before?.battleStep || before?.phase});
  const board = Object.values(publicSeats(before)).flatMap(field).concat(Object.values(publicSeats(after)).flatMap(field));
  const visible = id => id!=null && board.find(c=>instance(c)!=null && String(instance(c))===String(id));
  const target = visible(command.targetInstanceId ?? command.blockerInstanceId ?? command.counterTargetInstanceId ?? command.selectedInstanceIds?.[0] ?? command.cardInstanceId ?? command.to ?? command.uid);
  const source = visible(command.attackerInstanceId ?? command.from);
  if (target) primary.targetId=String(instance(target));
  if (source) primary.sourceId=String(instance(source));
  const extra = observationCues(before,after);
  // Practice resolves exactly one battle target on this command. Other removals can have different causes.
  if(command.type==="resolve" && before?.battle && after?.players) {
    const seat=before.battle.defender, id=before.battle.to;
    const defender=after.players[seat], old=before.players[seat];
    if(defender && old && !defender.out && after.winner==null && defender.life===old.life &&
       (!old.field?.some(c=>c.uid===id) || defender.field?.some(c=>c.uid===id))){
      primary.family="block";primary.label="Attack defended";
    }
    if(before.players[seat]?.field?.some(c=>c.uid===id) && !after.players[seat]?.field?.some(c=>c.uid===id))
      extra.unshift({family:"ko",label:"Character K.O.’d",actor:"p"+(seat+1)});
  }
  return [primary,...extra.filter(c=>c.family!==primary.family || c.actor!==primary.actor)];
}
const eventPresentation = {
  PHASE_CHANGED:["turn","Phase changed"], TURN_STARTED:["turn","Turn begins"], TURN_ENDED:["turn","Turn ends"],
  CARD_PLAYED:["play","Card enters play"], CARD_KO:["ko","Card K.O.’d"], CARD_DRAWN:["draw","Draw from deck"],
  CARD_TRASHED:["trash","Card to trash"], CARD_RETURNED_TO_HAND:["return","Return card to hand"],
  CARD_ADDED_TO_LIFE:["life","Add to Life"], CARD_ADDED_TO_HAND_FROM_LIFE:["life","Take Life into hand"],
  LIFE_CARD_FACE_CHANGED:["life","Life orientation changes"], ATTACK_DECLARED:["attack","Attack declared"],
  ATTACK_TARGET_FINAL:["choose","Battle target confirmed"], BLOCK_DECLARED:["block","Attack blocked"],
  COUNTER_USED:["counter","Counter used"], BATTLE_RESOLVED:["pass","Battle resolved"], DAMAGE_DEALT:["damage","Damage dealt"],
  TRIGGER_ACTIVATED:["trigger","Trigger activates"], DON_GIVEN_TO_CARD:["attach","Attach DON!!"], DON_DETACHED:["don","Detach DON!!"],
  DON_PLACED_ON_FIELD:["don","DON!! enters the cost area"], DON_STATE_CHANGED:["don","DON!! status changed"],
  CARD_STATE_CHANGED:["effect","Card status changed"], POWER_MODIFIED:["power","Power modified"], GAME_OVER:["victory","Match complete"],
  CARD_RETURNED_TO_DECK:["return","Return card to deck"], DON_SET_ACTIVE:["active","Set DON!! active"], DON_RESTED:["rest","Rest DON!!"],
  CARDS_REVEALED:["reveal","Reveal cards"], EFFECTS_NEGATED:["effect","Negate effects"], LIFE_CARD_TO_DECK:["return","Life to deck"],
  LIFE_SCRIED:["search","Look at Life"], LIFE_REORDERED:["search","Rearrange Life"], ATTACK_REDIRECTED:["block","Redirect attack"],
  CARD_REMOVED_FROM_LIFE:["life","Card leaves Life"], EXTRA_TURN_GRANTED:["turn","Extra turn granted"],
  EVENT_ACTIVATED_FROM_HAND:["event","Activate Event from hand"], EVENT_MAIN_RESOLVED_FROM_TRASH:["event","Resolve Event from trash"],
  EVENT_TRIGGER_RESOLVED:["trigger","Resolve Event Trigger"], LIFE_CARD_TURNED_FACE_UP:["reveal","Turn Life face up"],
  LIFE_CARD_TURNED_FACE_DOWN:["life","Turn Life face down"], COMBAT_VICTORY:["attack","Battle won"],
  CHARACTER_BATTLES:["attack","Character battles"], END_OF_BATTLE:["pass","Battle ends"], BATTLE_ABORTED:["pass","Battle ends early"],
  LIFE_COUNT_BECOMES_ZERO:["life","Life reaches zero"], DRAW_OUTSIDE_DRAW_PHASE:["draw","Draw by effect"],
  PREGAME_PRIORITY_ROLLED:["coin","Coin flip"], PREGAME_FIRST_PLAYER_DECIDED:["first","Starting player decided"],
  MULLIGAN_DECISION:["keep","Opening hand decided"], PROMPT_AUTO_RESOLVED:["choose","Automatic choice"],
  DECK_TOP_LOOKED:["search","Look at top of deck"], CARDS_PLACED_IN_DECK:["return","Place cards in deck"], DECK_SHUFFLED:["shuffle","Shuffle deck"],
};
export const mappedEventTypes = Object.freeze(Object.keys(eventPresentation));
/** Payloads may contain hidden cards. Emit only known public labels, seat and phase/state enums. */
export function engineEventCues(events, seats=["p1","p2"]) {
  const cues=[];
  for(const e of events) {
    const entry=eventPresentation[e.type];
    if(!entry) continue;
    let [family,label]=entry;
    const state=e.payload?.newState ?? e.payload?.state ?? e.payload?.to;
    if(e.type==="PHASE_CHANGED" && ["REFRESH","DRAW","DON","MAIN","END"].includes(state)){
      if(state==="REFRESH")family="refresh";
      label=state==="DON"?"DON!! phase":state[0]+state.slice(1).toLowerCase()+" phase";
    }
    if(e.type==="CARD_STATE_CHANGED" || e.type==="DON_STATE_CHANGED"){
      if(state==="RESTED") [family,label]=["rest",e.type==="CARD_STATE_CHANGED"?"Card rested":"DON!! rested"];
      if(state==="ACTIVE") [family,label]=["active",e.type==="CARD_STATE_CHANGED"?"Card set active":"DON!! set active"];
    }
    if(e.type==="MULLIGAN_DECISION" && e.payload?.redrew) [family,label]=["mulligan","Redraw opening hand"];
    const actor=e.type==="GAME_OVER" ? seats[e.payload?.winner] : seats[e.playerIndex];
    const last=cues.at(-1);
    if(last?.label===label && last.actor===actor){last.repeat=(last.repeat || 1)+1;continue;}
    cues.push({family,label,...(actor?{actor}:{})});
  }
  return cues;
}
/** Derive transitions once, across local submissions, external API polls and repeated renders. */
export function catalogTransitions(previous, next) {
  if (!previous || !next || previous===next || next.revision<previous.revision) return [];
  const cues=[];
  const previousRps=previous.lobby?.rps || previous.opening;
  const nextRps=next.lobby?.rps || next.opening;
  if(nextRps && (nextRps.method==="rps" || next.lobby?.rps)){
    const history=nextRps.history || [];
    const priorCount=previousRps?.history?.length || 0;
    if(history.length>priorCount){
      for(const round of history.slice(priorCount)){
        for(const [actor,hand] of Object.entries(round.throws || {}))
          if(["rock","paper","scissors"].includes(hand))cues.push({family:hand,label:hand[0].toUpperCase()+hand.slice(1),actor});
        cues.push({family:"rps",label:round.winner?"Wins rock–paper–scissors":"Tie · throw again",actor:round.winner || ""});
      }
    } else {
      for(const actor of nextRps.locked || []) if(!(previousRps?.locked || []).includes(actor))
        cues.push({family:"rps",label:"Throw locked",actor});
    }
  }
  if(previous.lobby) {
    for(const actor of next.lobby?.ready || [])if(!previous.lobby.ready.includes(actor))cues.push(commandCue("ready",{actor}));
    if(!next.lobby) {
      cues.push(commandCue("start"));
      if(!nextRps?.winner && next.prompt?.effectDescription==="PREGAME_FIRST_OR_SECOND")
        cues.push({family:"coin",label:"Coin flip",actor:next.activePlayer});
    }
  }
  if(next.lobby) return cues;
  for(const [i,row] of (next.log || []).entries()){
    const n=row.moveNumber ?? next.revision-next.log.length+i+1;
    if(n<=previous.revision)continue;
    const items=row.cues || [commandCue(row.action,{actor:row.player})];
    cues.push(...items.map(c=>row.table ? {...c,table:row.table} : c));
  }
  return cues;
}
