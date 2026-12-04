// Versioned, public-information-only encoder used identically at collection and inference.
import {readFileSync} from "node:fs";
export const legacyEncoderVersion = "roger-public-v1";
export const encoderVersion = "roger-public-v2";
export const catalogEncoder = "catalog-public-v1";
const allCards=JSON.parse(readFileSync(new URL("./data/cards.json",import.meta.url)));
const rogerIds=["OP13-003","OP13-065","OP13-072","OP13-068","OP13-071","OP17-074","OP13-063",
  "OP13-067","ST23-001","EB04-007","OP16-003","P-107","OP09-004","OP13-076","OP13-075"];
const rogerIndex=new Map(rogerIds.map((id,i)=>[id,i]));
const rogerCards=Object.fromEntries(rogerIds.map(id=>[id,allCards[id]]));
const types = ["ACTIVATE_EFFECT","ADVANCE_PHASE","ARRANGE_TOP_CARDS","ATTACH_DON","DECLARE_ATTACK",
  "DECLARE_BLOCKER","PASS","PLAY_CARD","PLAYER_CHOICE","REDISTRIBUTE_DON","REVEAL_TRIGGER",
  "SELECT_TARGET","USE_COUNTER","USE_COUNTER_EVENT"];
const bit = Boolean;
const ratio = (n, divisor) => Math.round((n ?? 0) * 100 / divisor) / 100;
const emptyFingerprint = Array(12).fill(0);
const categorical = items => {
  const vectors=new Map(items.map((v,i)=>[v,items.map((_,j)=>Number(i===j))]));
  const empty=items.map(()=>0);
  return v=>vectors.get(v)??empty;
};
const actionTypeVector=categorical(types);

export function publicBattle(match) {
  const battle = match.snapshot().state.turn.battle;
  if (!battle) return {};
  const {attackerInstanceId, targetInstanceId, attackerPower, defenderPower} = battle;
  return {attackerInstanceId, targetInstanceId, attackerPower, defenderPower};
}

// Stable categorical fingerprint. Opaque runtime instance and prompt IDs never enter the model.
const fingerprints=new Map();
function fingerprint(value) {
  if (!value) return emptyFingerprint;
  const known=fingerprints.get(value);
  if(known)return known;
  let hash = 2166136261;
  for (const ch of value) hash = Math.imul(hash ^ ch.charCodeAt(0),16777619);
  const bits=Array.from({length:12}, (_, i) => (hash >>> i) & 1);
  // Card/phase/effect labels recur. Keep the cache bounded for free-form prompt labels.
  if(fingerprints.size<4096 && value.length<=128)fingerprints.set(value,bits);
  return bits;
}

function legacyDecision(view, battle) {
  const {self,opponent} = view;
  const field = [self.leader,...self.board,opponent.leader,...opponent.board];
  const cards = new Map([...self.hand,...field,self.stage,opponent.stage,...(view.prompt?.cards ?? [])]
    .filter(c => c?.instanceId).map(c => [c.instanceId,c]));
  const resources = p => [ratio(p.lifeCount,6),ratio(p.handCount,10),ratio(p.board.length,5),
    ratio(p.activeDon,10),ratio(p.restedDon,10),ratio(p.deckCount,50),
    ratio(p.board.filter(c => !c.rested && !c.enteredThisTurn).length,5)];
  const context = [ratio(view.turn,20),Number(view.activePlayer===view.turnPlayer),
    ...resources(self),...resources(opponent),ratio(battle.attackerPower,10000),ratio(battle.defenderPower,10000),
    Number(battle.targetInstanceId===self.leader.instanceId),...fingerprint(view.battleStep || view.phase)];
  function cardFacts(c) {
    return [ratio(c?.cost,10),ratio(c?.power,10000),ratio(c?.counter,2000),ratio(c?.don,10),
      Number(bit(c?.rested)),Number(bit(c?.enteredThisTurn)),Number(c===self.leader),
      Number(c===opponent.leader),...fingerprint(c?.cardNumber ?? c?.cardId)];
  }
  return view.legalActions.map(({command:c,summary}) => {
    const src = cards.get(c.cardInstanceId ?? c.attackerInstanceId ?? c.blockerInstanceId);
    const destId = c.targetInstanceId ?? c.counterTargetInstanceId ?? c.selectedInstanceIds?.[0];
    const dest = cards.get(destId);
    // Summaries for prompts such as redraw and optional costs are stable, public labels;
    // use a categorical ID only for PLAYER_CHOICE with human-readable, stable labels.
    const promptIdentity = c.type==="PLAYER_CHOICE" && !/\b[0-9a-f]{8}-/i.test(summary) ? summary : undefined;
    return [...context,...types.map(t=>Number(t===c.type)), ...cardFacts(src),...cardFacts(dest),
      Number(Boolean(destId) && destId===battle.targetInstanceId),ratio(c.count,10), Number(bit(c.reveal)),
      ratio(c.selectedInstanceIds?.length,5),ratio(c.keptCardInstanceIds?.length,5),ratio(c.position,5),
      ...fingerprint(promptIdentity ?? c.effectId)];
  });
}

// The 15 positions are fixed by encoder version. Counts and identities use only
// the active player's hand, cards shown in a prompt and public field information.
const numberOf=c=>c?.cardNumber??c?.cardId;
const idCode=c=>((rogerIndex.get(numberOf(c))??-1)+1)/16;
const kind=c=>rogerCards[numberOf(c)]?.kind;
const effect=c=>c?.effect??rogerCards[numberOf(c)]?.effect??"";
const power=c=>c?.power??rogerCards[numberOf(c)]?.power??0;
const cost=c=>c?.cost??rogerCards[numberOf(c)]?.cost??0;
const counter=c=>c?.counter??rogerCards[numberOf(c)]?.counter??0;
const rogerIdentity=categorical(rogerIds);
const identity=c=>rogerIdentity(numberOf(c));
function inventory(cards){
  const counts=Array(rogerIds.length).fill(0);
  for(const c of cards){const i=rogerIndex.get(numberOf(c));if(i!==undefined)counts[i]+=.25;}
  return counts;
}
const choices=["KEEP","REDRAW","FIRST","SECOND","ACCEPT","DECLINE","YES","NO"];
const choiceVector=categorical(choices);
const publicWidth=200,catalogWidth=272;
function writePublicDecision(view,battle,output,width){
  const {self,opponent}=view;
  const own=[self.leader,...self.board],enemy=[opponent.leader,...opponent.board];
  // Full field records carry current power/cost, whereas prompt records can be just IDs.
  const cards=new Map([...(view.prompt?.cards??[]),...self.hand,...own,...enemy,self.stage,opponent.stage]
    .filter(c=>c?.instanceId).map(c=>[c.instanceId,c]));
  const inHand=new Set(self.hand.map(c=>c.instanceId));
  const ready=c=>!c.rested && (!c.enteredThisTurn || /\[Rush\]/i.test(effect(c)));
  const resources=p=>{
    let blockers=0,attackers=0,strong=0,maxPower=0;
    for(const c of p.board){
      if(!c.rested && /\[Blocker\]/i.test(effect(c)))blockers++;
      if(ready(c)){
        const strength=power(c);
        attackers++;
        if(strength>=5000)strong++;
        maxPower=Math.max(maxPower,strength);
      }
    }
    return [ratio(p.lifeCount,6),ratio(p.handCount,10),ratio(p.activeDon,10),
      ratio(p.restedDon,10),ratio(p.donDeckCount,10),ratio(p.deckCount,50),ratio(p.board.length,5),
      ratio(blockers,5),ratio(power(p.leader),10000),Number(Boolean(p.leader.rested)),
      ratio(attackers,5),ratio(strong,5),ratio(maxPower,10000),ratio(p.trash?.length,30)];
  };
  const gap=(battle.attackerPower??0)-(battle.defenderPower??0);
  const handPower=self.hand.reduce((n,c)=>n+counter(c),0);
  const context=[ratio(view.turn,20),Number(view.activePlayer===view.turnPlayer),
    ...resources(self),...resources(opponent),...inventory(self.hand),...inventory(self.board),...inventory(opponent.board),
    ratio(handPower,10000),ratio(self.hand.filter(c=>kind(c)==="CHARACTER" && cost(c)<=self.activeDon).length,5),
    ratio(self.hand.filter(c=>cost(c)<=3 && kind(c)==="CHARACTER").length,5),
    ratio(battle.attackerPower,10000),ratio(battle.defenderPower,10000),ratio(gap,10000),
    Number(battle.targetInstanceId===self.leader.instanceId),...fingerprint(view.battleStep||view.phase)];
  const optionCode=id=>idCode(cards.get(id));
  const flat=ArrayBuffer.isView(output);
  const prefix=flat?output.constructor.from(context):context;
  for(let index=0;index<view.legalActions.length;index++) {
    const {command:c,summary}=view.legalActions[index],start=flat?index*width:0;
    const row=flat?output:(output[index]=new Array(width));
    const src=cards.get(c.cardInstanceId??c.attackerInstanceId??c.blockerInstanceId);
    const kept=c.keptCardInstanceIds??(c.keptCardInstanceId?[c.keptCardInstanceId]:[]);
    const selected=c.selectedInstanceIds??[];
    const dest=cards.get(c.targetInstanceId??c.counterTargetInstanceId??selected[0]??kept[0]);
    const actionPower=c.type==="DECLARE_ATTACK"?power(src):0;
    const attacking=c.type==="DECLARE_ATTACK",paying=c.type==="PLAY_CARD"||c.type==="USE_COUNTER_EVENT";
    const countering=c.type==="USE_COUNTER"||c.type==="USE_COUNTER_EVENT";
    const recipient=c.type==="ATTACH_DON"?dest:undefined;
    const choice=String(c.choiceId??"").toUpperCase();
    const spend=paying?cost(src):c.type==="ATTACH_DON"?(c.count??0):0;
    const order=c.orderedInstanceIds??[];
    const swap=c.position===undefined?undefined:self.board[c.position];
    let cursor=start;
    const write=flat?values=>{row.set(values,cursor);cursor+=values.length;}:
      values=>{for(let i=0;i<values.length;i++)row[cursor++]=values[i];};
    write(prefix);
    write(actionTypeVector(c.type));write(identity(src));write(identity(dest));
    write([ratio(cost(src),10),ratio(power(src),10000),ratio(counter(src),2000),ratio(src?.don,10),
      Number(Boolean(src?.rested)),Number(Boolean(src?.enteredThisTurn)),
      ratio(cost(dest),10),ratio(power(dest),10000),ratio(dest?.don,10),Number(Boolean(dest?.rested)),
      Number(own.includes(dest)),Number(enemy.includes(dest)),Number(dest===self.leader),Number(dest===opponent.leader),
      Number(Boolean(src)&&inHand.has(src.instanceId)),Number(Boolean(dest)&&inHand.has(dest.instanceId)),
      ratio(self.activeDon-spend,10),ratio(c.count,10),ratio(attacking?actionPower-power(dest):0,10000),
      Number(attacking&&actionPower>=power(dest)),Number(attacking&&dest===opponent.leader&&opponent.lifeCount===0),
      ratio(countering?counter(src)-gap:0,10000),Number(c.type==="USE_COUNTER"&&counter(src)>gap),
      Number(Boolean(dest)&&dest.instanceId===battle.targetInstanceId),Number(Boolean(battle.attackerInstanceId)&&gap<0),
      Number(Boolean(recipient)&&ready(recipient)),idCode(swap),
      Number(Boolean(c.reveal))]);
    write(choiceVector(choice));write(fingerprint(c.effectId??(c.type==="PLAYER_CHOICE"?summary:undefined)));
    write([ratio(selected.length,5),ratio(kept.length,5),Number(c.destination==="top"),Number(c.destination==="bottom")]);
    for(let i=0;i<3;i++)row[cursor++]=optionCode(selected[i]);
    for(let i=0;i<2;i++)row[cursor++]=optionCode(kept[i]);
    for(let i=0;i<5;i++)row[cursor++]=optionCode(order[i]);
    if(cursor!==start+publicWidth)throw Error("Public encoder dimensions changed");
  }
}
// These 24 values depend only on the imported card definition. Opposing
// private zones and per-instance information never enter the shared cache.
const catalogDescriptions=new Map();
function catalogDescription(code) {
  let description=catalogDescriptions.get(code);
  if(!description) {
    const c=allCards[code],text=c?.effect??"";
    description=[...fingerprint(code),...["CHARACTER","EVENT","STAGE","LEADER"].map(k=>Number(c?.kind===k)),
      ...["Blocker","Rush","On Play","When Attacking","Once Per Turn","On K.O.","Double Attack","Activate: Main"].map(k=>Number(text.includes("["+k+"]")))];
    if(!code||c)catalogDescriptions.set(code,description);
  }
  return description;
}
export function writeCatalogDecision(view,battle,output) {
    const flat=ArrayBuffer.isView(output);
    if(output.length!==view.legalActions.length*(flat?catalogWidth:1))throw Error("Wrong catalog output size");
    writePublicDecision(view,battle,output,catalogWidth);
    const units=[view.self.leader,view.opponent.leader,...view.self.hand,...view.self.board,...view.opponent.board,view.self.stage,view.opponent.stage,...(view.prompt?.cards??[])];
    const byId=new Map(units.filter(c=>c?.instanceId).map(c=>[c.instanceId,c]));
    const leaderBits=[...fingerprint(numberOf(view.self.leader)),...fingerprint(numberOf(view.opponent.leader))];
    const describe=id=>catalogDescription(numberOf(byId.get(id)));
    for(let i=0;i<view.legalActions.length;i++){
      const c=view.legalActions[i].command;
      const src=describe(c.cardInstanceId??c.attackerInstanceId??c.blockerInstanceId);
      const target=describe(c.targetInstanceId??c.counterTargetInstanceId??c.selectedInstanceIds?.[0]??c.keptCardInstanceIds?.[0]);
      if(flat){
        const start=i*catalogWidth+publicWidth;
        output.set(leaderBits,start);output.set(src,start+24);output.set(target,start+48);
      } else {
        const row=output[i];
        for(let j=0;j<24;j++){
          row[publicWidth+j]=leaderBits[j];row[publicWidth+24+j]=src[j];row[publicWidth+48+j]=target[j];
        }
      }
    }
}
export function encodeDecision(view,battle={},version=encoderVersion){
  if(version===legacyEncoderVersion)return legacyDecision(view,battle);
  if(version!==catalogEncoder && version!==encoderVersion)throw Error("Unsupported neural encoder: "+version);
  // The existing JavaScript API returns full-precision number arrays. Training
  // writes directly to its Float32 wire buffer using the same feature definition.
  const rows=new Array(view.legalActions.length);
  if(version===catalogEncoder)writeCatalogDecision(view,battle,rows);
  else writePublicDecision(view,battle,rows,publicWidth);
  return rows;
}
