import {readFileSync} from "node:fs";
import {constants,deflateRawSync,zstdCompressSync} from "node:zlib";
import {writeCatalogDecision} from "./neural-features.mjs";

export const historyEncoder = "opai-public-history-20261203.1";
export const historyDimensions = {base:272, context:256, options:48};
const cards = JSON.parse(readFileSync(new URL("./data/cards.json",import.meta.url)));
const cardIds = Object.keys(cards).sort();
const ordinal = new Map(cardIds.map((id,i)=>[id,(i+1)/cardIds.length]));
const actions = ["ACTIVATE_EFFECT","ADVANCE_PHASE","ARRANGE_TOP_CARDS","ATTACH_DON","DECLARE_ATTACK",
  "DECLARE_BLOCKER","PASS","PLAY_CARD","PLAYER_CHOICE","REDISTRIBUTE_DON","REVEAL_TRIGGER","SELECT_TARGET",
  "USE_COUNTER","USE_COUNTER_EVENT","PROPOSE_ATTACK","CANCEL_ATTACK","CONFIRM_ATTACK","CONCEDE"];
const phases = ["COIN","MULLIGAN","PLAYER_CHOICE","OPTIONAL_EFFECT","SELECT_TARGET","ARRANGE_TOP_CARDS",
  "REDISTRIBUTE_DON","REVEAL_TRIGGER","REFRESH","DRAW","DON","MAIN","END","ATTACK_STEP","BLOCK_STEP",
  "COUNTER_STEP","DAMAGE_STEP","TRIGGER","ARK","BOOST","OKIKU","FRANKY_STAGE"];
const choices = ["FIRST","SECOND","KEEP","REDRAW","ACCEPT","DECLINE","YES","NO","NONE","HAND","TRIGGER"];
const zones = {leader:1,board:2,stage:3,life:4,trash:5,hand:6,prompt:7};
function normalizedId(list, value) { return (list.indexOf(value)+1)/list.length; }
const frac = (a,b) => Number.isFinite(a) ? a/b : 0;
const bit = x => Number(Boolean(x));
const number = c => ordinal.get(c?.cardNumber ?? c?.cardId) ?? 0;
function hash(s) {
  let h=2166136261;
  for(let i=0;i<s.length;i++) h=Math.imul(h^s.charCodeAt(i),16777619);
  return h>>>0;
}
function addSketch(a,start,count,key,scale) {
  const h=hash(key);
  a[start+(h%count)] += (h&0x80000000 ? -1:1)*scale;
}
function seatLayout(view) {
  const actor=view.activePlayer;
  if(!view.players)return [view.self.seat,view.opponent.seat];
  const target=view.battle?.to ?? view.battle?.targetInstanceId;
  const enemy=view.players.filter(p=>p.seat[0]!==actor[0]);
  const defending=enemy.find(p=>[p.leader,...p.board].some(c=>c.instanceId===target)) ?? enemy[0];
  return [actor,defending.seat,view.players.find(p=>p.seat!==actor && p.seat[0]===actor[0]).seat,
    enemy.find(p=>p!==defending).seat];
}
function keyword(card, key) {
  if (card.effectiveKeywords) return card.effectiveKeywords.includes(key);
  if (card.effectsNegated) return false;
  const label={BLOCKER:"Blocker",RUSH:"Rush",RUSH_CHARACTER:"Rush: Character",DOUBLE_ATTACK:"Double Attack",BANISH:"Banish",UNBLOCKABLE:"Unblockable"}[key];
  return label ? (cards[card.cardNumber]?.effect ?? "").startsWith("["+label+"]") : false;
}
const statusKey = s => [s.source,s.condition,s.duration,...(s.effects??[])].filter(Boolean).join("/");
const unitKey = c => c.cardNumber ?? c.cardId ?? "";
export function publicHistoryState(view) {
  const players=view.players ?? [view.self,view.opponent];
  const layout=seatLayout(view),units=new Map(),field=new Map();
  for(const p of players) {
    const seat=layout.indexOf(p.seat);
    const index=(c,zone)=> {
      if(!c?.instanceId)return;
      const entry={c,zone,seat};
      units.set(c.instanceId,entry);
      if(zone===zones.leader||zone===zones.board||zone===zones.stage)field.set(c.instanceId,entry);
    };
    index(p.leader,zones.leader);
    for(const c of p.board)index(c,zones.board);
    index(p.stage,zones.stage);
    for(const c of p.faceUpLife??[])index(c,zones.life);
    for(const c of p.trash??[])index(c,zones.trash);
    // Buddy players may consult their teammate's hand. Unknown opponent hands never enter this map.
    if(seat===0 || seat===2)for(const c of p.hand??[])index(c,zones.hand);
  }
  for(const c of view.prompt?.cards??[])if(c.instanceId && !units.has(c.instanceId))
    units.set(c.instanceId,{c,zone:zones.prompt,seat:0});
  const battle=view.battle ?? {}, attacker=battle.attackerInstanceId??battle.from, target=battle.targetInstanceId??battle.to;
  const a=field.get(attacker)?.c,t=field.get(target)?.c;
  return {players,layout,units,field,battle:{attackerInstanceId:attacker,targetInstanceId:target,
    attackerPower:a?.battlePower??a?.power,defenderPower:t?.battlePower??t?.power}};
}
export function newPublicHistory() {
  return {length:0,recent:[],counts:new Map()};
}
function phaseOf(view) { return view.battleStep || view.phase; }
function commandSource(cmd) {
  return cmd.cardInstanceId??cmd.attackerInstanceId??cmd.blockerInstanceId;
}
function commandTarget(cmd) {
  return cmd.targetInstanceId??cmd.counterTargetInstanceId??cmd.selectedInstanceIds?.[0]??
    cmd.keptCardInstanceIds?.[0]??cmd.keptCardInstanceId??cmd.choiceId;
}

// A joint transcript contains private resolutions. Build the policy's past from an explicit
// public allowlist. Inside a search/reorder or declined Life Trigger the identities stay secret.
export function rememberPublicAction(history, view, cmd, acceptedType=cmd.type, known) {
  // A pass, end turn, or private prompt response records no card identity.
  const sourceId=commandSource(cmd),targetId=commandTarget(cmd);
  const hasPublicTarget=["ATTACH_DON","DECLARE_ATTACK","DECLARE_BLOCKER","USE_COUNTER","USE_COUNTER_EVENT"].includes(cmd.type);
  const state=known??((sourceId || (hasPublicTarget&&targetId))?publicHistoryState(view):undefined);
  const fieldSource=state?.field.get(sourceId)?.c;
  const played=["PLAY_CARD","USE_COUNTER","USE_COUNTER_EVENT"].includes(cmd.type)
    ? state?.units.get(cmd.cardInstanceId)?.c : undefined;
  const publicTarget=hasPublicTarget?state?.field.get(targetId)?.c:undefined;
  const publicChoice=["COIN","MULLIGAN"].includes(view.phase) || view.prompt?.effectDescription?.startsWith("PREGAME_")
    ? normalizedId(choices,String(cmd.choiceId??"").toUpperCase()) : 0;
  const source=number(fieldSource??played), target=number(publicTarget);
  const record={actor:view.activePlayer,turn:view.turnSequence??view.turn,phase:normalizedId(phases,phaseOf(view)),
    type:normalizedId(actions,acceptedType),source,target,
    amount:cmd.type==="ATTACH_DON"?frac(cmd.count,10):0,
    choice:cmd.type==="REVEAL_TRIGGER"?bit(cmd.reveal):publicChoice};
  history.length++;
  history.recent.push(record);
  if(history.recent.length>16)history.recent.shift();
  const key=record.actor+"/"+acceptedType;
  history.counts.set(key,(history.counts.get(key)??0)+1);
}

function cardFeatures(entry) {
  if(!entry)return Array(20).fill(0);
  const {c,zone,seat}=entry;
  let status=0;
  for(const s of c.statuses??[])status^=hash(statusKey(s));
  for(const s of c.usedEffectIds??[])status^=hash(s);
  return [number(c),zone/7,(seat+1)/4,frac(c.cost,10),frac(c.playCost??c.cost,10),
    frac(c.power,10000),frac(c.battlePower??c.power,10000),frac(c.counter,2000),frac(c.don,10),
    bit(c.rested),bit(c.enteredThisTurn??c.fresh),bit(c.effectsNegated),bit(c.used||c.usedEffectIds?.length),
    bit(keyword(c,"BLOCKER")),bit(keyword(c,"RUSH")||keyword(c,"RUSH_CHARACTER")),bit(keyword(c,"DOUBLE_ATTACK")),
    bit(keyword(c,"BANISH")),bit(keyword(c,"UNBLOCKABLE")),frac(c.statuses?.length,4),(status>>>0)/4294967295];
}
function encodeContext(view,state,history,context) {
  for(const p of state.players) {
    const si=state.layout.indexOf(p.seat);
    const units=[p.leader,...p.board,...(p.stage?[p.stage]:[])];
    let don=0,rested=0,entered=0,blockers=0,negated=0,used=0,statuses=0;
    for(const c of units) {
      don+=c.don??0;
      rested+=bit(c.rested);
      entered+=bit(c.enteredThisTurn);
      blockers+=bit(!c.rested&&keyword(c,"BLOCKER"));
      negated+=bit(c.effectsNegated);
      used+=bit(c.used||c.usedEffectIds?.length);
      statuses+=c.statuses?.length??0;
      const prefix=si+"/"+unitKey(c)+"/";
      for(const s of c.statuses??[])addSketch(context,72,12,prefix+statusKey(s),0.25);
      for(const k of c.effectiveKeywords??[])addSketch(context,72,12,prefix+k,0.125);
      for(const k of c.usedEffectIds??[])addSketch(context,72,12,prefix+k,0.25);
    }
    context.set([number(p.leader),frac(p.lifeCount,6),frac(p.handCount,10),frac(p.deckCount,50),
      frac(p.activeDon,10),frac(p.restedDon,10),frac(p.board.length,5),frac(p.leader.battlePower??p.leader.power,10000),
      bit(p.leader.rested),frac(don,10),frac(rested,6),frac(entered,5),frac(blockers,5),frac(negated,5),frac(used,6),frac(statuses,6)
    ],si*16);
    if(si===2)for(const c of p.hand??[])addSketch(context,72,12,"ally-hand/"+unitKey(c),0.125);
  }
  for (const r of view.boardRestrictions??[])
    addSketch(context,72,12,[state.layout.indexOf(r.controller),r.type,r.source,r.duration,r.scope].join("/"),0.25);
  context.set([bit(Boolean(view.players)),frac(view.turnSequence??view.turn,32),
    (state.layout.indexOf(view.firstPlayer)+1)/4,(state.layout.indexOf(view.turnOwner??view.turnPlayer)+1)/4,
    normalizedId(phases,phaseOf(view)),frac(history.length,256),bit(view.extraTurnActive),
    frac(view.extraTurnSeats?.length,4)],64);
  for(const [key,n] of history.counts){
    const split=key.indexOf("/");
    addSketch(context,84,12,state.layout.indexOf(key.slice(0,split))+"/"+key.slice(split+1),Math.log1p(n)/6);
  }
  let offset=256-10*history.recent.length;
  for(const r of history.recent) {
    context.set([1,(state.layout.indexOf(r.actor)+1)/4,r.type,r.phase,r.source,r.target,r.amount,r.choice,
      frac(Math.max(0,(view.turnSequence??view.turn)-r.turn),24),frac(r.turn,32)],offset);
    offset+=10;
  }
  return context;
}
function floatBuffer(a) {return Buffer.from(a.buffer,a.byteOffset,a.byteLength).toString("base64");}
export function encodeHistoryDecision(view,history,packed=true,known) {
  const state=known??publicHistoryState(view),amount=view.legalActions.length;
  const compressed=packed==="deflate"||["zstd","zstd1","zstd5"].includes(packed);
  const baseSize=amount*historyDimensions.base,contextSize=historyDimensions.context,optionSize=amount*historyDimensions.options;
  // Compression reads the exact base/context/options layout consumed by the
  // learner. Allocate it once instead of concatenating three intermediate buffers.
  const packet=compressed||packed==="binary"?new Float32Array(baseSize+contextSize+optionSize):null;
  const base=packet?packet.subarray(0,baseSize):new Float32Array(baseSize);
  const context=packet?packet.subarray(baseSize,baseSize+contextSize):new Float32Array(contextSize);
  const options=packet?packet.subarray(baseSize+contextSize):new Float32Array(optionSize);
  encodeContext(view,state,history,context);
  const safeChoices=view.legalActions.map(a=>{
    if(a.command.type!=="PLAYER_CHOICE")return a;
    // Only stable labels affect legacy fingerprints. Strip tracking IDs from Buddy choices.
    const summary=String(a.summary??"").replace(/\b(?:[AB][12]-(?:L|\d+)|[0-9a-f]{8}-[0-9a-f-]{27,})\b/gi,"card");
    return {...a,summary};
  });
  const primary=state.players.find(p=>p.seat===state.layout[1]);
  writeCatalogDecision({...view,opponent:primary,legalActions:safeChoices},state.battle,base);
  const cache=new Map();
  const forId=id=>{if(!cache.has(id))cache.set(id,cardFeatures(state.units.get(id)));return cache.get(id);};
  for (let i=0;i<amount;i++) {
    const c=view.legalActions[i].command,offset=i*48;
    options.set(forId(commandSource(c)),offset);
    options.set(forId(commandTarget(c)),offset+20);
    const replacement=state.units.get(c.replace??c.source)?.c;
    const group=[...(c.selectedInstanceIds??[]),...(c.keptCardInstanceIds??[]),...(c.orderedInstanceIds??[])];
    let groupHash=0;
    for(const id of group){ const found=state.units.get(id); if(found)groupHash=hash(groupHash+"/"+unitKey(found.c)); }
    options.set([normalizedId(actions,c.type),frac(c.count,10),number(replacement),frac(group.length,5),
      groupHash/4294967295,(state.layout.indexOf(c.choiceId)+1)/4,
      normalizedId(choices,String(c.choiceId??"").toUpperCase()),bit(c.reveal)],offset+40);
  }
  if(packet) {
    const buf=Buffer.from(packet.buffer,packet.byteOffset,packet.byteLength);
    if(packed==="binary")return {rawFeatures:buf};
    if(packed==="deflate")return {codec:"deflate-f32-v1",features:deflateRawSync(buf,{level:1}).toString("base64")};
    const level={zstd:-3,zstd1:1,zstd5:-5}[packed];
    const zipped=zstdCompressSync(buf,{params:{[constants.ZSTD_c_compressionLevel]:level}});
    return {codec:"zstd-f32-v1",features:zipped.toString("base64")};
  }
  return {base:packed?floatBuffer(base):base,context:packed?floatBuffer(context):context,
    options:packed?floatBuffer(options):options};
}
