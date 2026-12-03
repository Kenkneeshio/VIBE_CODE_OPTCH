import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {hasKeyword} from "./public/practice-rules.mjs";

const cards=JSON.parse(readFileSync(new URL("./data/cards.json",import.meta.url)));
export const buddySeats=["A1","B1","A2","B2"];
export const buddyVersion="buddy-v1";
export const buddyRulesVersion="buddy-20261203";
const leaders=new Set(["ST01-001","OP01-001","OP13-003","OP18-021"]);
const effects=new Set(["OP01-035","OP06-041","OP01-029","ST01-014"]);
const info=c=>cards[c.cardNumber];
const allies=(a,b)=>a%2===b%2;
const partner=i=>(i+2)%4;
const units=p=>[p.leader,...p.characters];
const name=c=>info(c).name;
const rested=p=>p.total-p.ready-units(p).reduce((n,c)=>n+c.don,0);
const unit=(id,uid)=>({cardNumber:id,instanceId:uid,rested:false,don:0,boost:0,played:0});
export function supportsBuddyCard(id){
  const c=cards[id];
  return Object.hasOwn(cards,id) && (leaders.has(id)||effects.has(id)||c.kind==="CHARACTER"&&!c.trigger&&
    (!c.effect||hasKeyword(c,"Blocker")||hasKeyword(c,"Rush")));
}
export function checkBuddyDeck(d){
  if(!leaders.has(d.leader))throw Error("Buddy Battle does not yet support this Leader: "+d.leader+". Choose a Buddy preset or Store 2-on-2.");
  const bad=Object.keys(d.cards).filter(id=>!supportsBuddyCard(id)||cards[id].kind==="LEADER");
  if(bad.length)throw Error("Buddy effects not yet supported: "+bad.join(", ")+". Choose a Buddy preset or Store 2-on-2.");
  if(Object.values(d.cards).reduce((a,b)=>a+b,0)!==50 || Object.entries(d.cards).some(([id,n])=>
    !Number.isInteger(n)||n<1||n>4||!cards[id].color.split("/").some(color=>cards[d.leader].color.split("/").includes(color))))
    throw Error("Buddy decks require 50 color-eligible cards and at most four per card number.");
}
function shuffle(list,seed){
  let n=createHash("sha256").update(seed).digest().readUInt32LE();
  for(let i=list.length-1;i>0;i--){
    n=(Math.imul(n,1664525)+1013904223)>>>0;
    const j=Math.floor(n/4294967296*(i+1));[list[i],list[j]]=[list[j],list[i]];
  }
}
export function createBuddyMatch(decks,seed,priorityWinner){
  if(decks.length!==4)throw Error("Buddy Battle requires four decks.");
  decks.forEach(checkBuddyDeck);
  const players=decks.map((d,i)=>{
    let n=0;
    const deck=Object.entries(d.cards).flatMap(([id,q])=>Array.from({length:q},()=>unit(id,buddySeats[i]+"-"+(++n))));
    shuffle(deck,seed+"/"+i);
    return {leader:unit(d.leader,buddySeats[i]+"-L"),deck,hand:[],characters:[],trash:[],life:[],
      stage:null,total:0,ready:0,turns:0,used:false};
  });
  if(priorityWinner!==undefined && !["A1","B1"].includes(priorityWinner))throw Error("Invalid Buddy captain");
  const toss=priorityWinner ? buddySeats.indexOf(priorityWinner) : createHash("sha256").update(seed).digest()[0]%2;
  return restoreBuddy({format:"2v2",ruleset:"buddy",rulesVersion:buddyRulesVersion,policyVersion:buddyVersion,revision:0,trace:[],seed,state:{
    players,turn:{number:0,index:toss},first:null,opening:0,phase:"COIN",actor:toss,battle:null,winner:null}});
}

export function restoreBuddy(saved){
  const {state:s,trace,seed}=saved, ps=s.players;
  const startedRulesVersion=saved.startedRulesVersion??saved.rulesVersion??"buddy-legacy";
  s.eventLog??=[];
  // Earlier saves dealt five before the choice of first player. Restore them to the
  // same deck positions so a resumed captain also chooses without seeing a hand.
  if(s.phase==="COIN"){
    s.first=null;
    for(const p of ps)if(p.hand.length)p.deck.unshift(...p.hand.splice(0));
  }
  let revision=saved.revision;
  const active=()=>ps[s.actor], own=()=>ps[s.turn.index];
  const opponents=i=>[0,1,2,3].filter(j=>!allies(i,j));
  const nextSeat=i=>(((i^s.first)+1)%4)^s.first;
  const locate=id=>ps.flatMap((p,i)=>units(p).map(card=>({p,i,card}))).find(x=>x.card.instanceId===id);
  const canBlock=c=>s.phase==="BLOCK_STEP" && active().characters.includes(c) &&
    !c.rested && s.battle?.to!==c.instanceId && hasKeyword(info(c),"Blocker");
  const zoroBoosts=(i,c)=>own().leader.cardNumber==="OP01-001" && own().leader.don>0 &&
    allies(i,s.turn.index) && ps[i].characters.includes(c);
  function power(i,c){
    const aura=zoroBoosts(i,c)?1000:0;
    const roger=c.cardNumber==="OP13-003" && ps[i].total<10?-2000:0;
    return info(c).power+c.boost+aura+roger+(s.battle?.bonuses?.[c.instanceId]??0)+(i===s.turn.index?1000*c.don:0);
  }
  function counter(p,c){
    return info(c).kind==="STAGE" && p.hand.includes(c) && p.leader.cardNumber==="OP18-021"?3000:info(c).counter||0;
  }
  function finish(winner){
    s.winner="Team "+buddySeats[winner][0];s.phase="finished";s.battle=null;s.pending=null;
  }
  function oldToTrash(p,c){
    c.don=0;c.boost=0;c.rested=false;c.used=false;c.played=0;
    p.trash.push(c);
  }
  function phaseChange(phase){
    s.phase=phase;
    s.eventLog.push({type:"PHASE_CHANGED",playerIndex:s.turn.index,turn:s.turn.number,payload:{to:phase}});
  }
  function startTurn(i){
    s.turn={index:i,number:s.turn.number+1};s.actor=i;
    const p=ps[i],early=s.turn.number<=2;
    phaseChange("REFRESH");
    p.used=false;p.turns++;
    for(const u of units(p)){u.rested=false;u.don=0;u.used=false;}
    if(p.stage)p.stage.rested=false;
    p.ready=p.total;
    phaseChange("DRAW");
    if(!early && p.deck.length){
      p.hand.push(p.deck.shift());
      s.eventLog.push({type:"CARD_DRAWN",playerIndex:i,turn:s.turn.number});
    }
    if(!p.deck.length&&!ps[partner(i)].deck.length){finish(i^1);return;}
    phaseChange("DON");
    const added=Math.min(10-p.total,early?1:2);
    const rogerAssigns=p.leader.cardNumber==="OP13-003" && p.total>0 && added>0;
    p.total+=added;p.ready=p.total;
    if(rogerAssigns){p.ready--;p.leader.don++;}
    phaseChange("MAIN");
  }
  function main(){s.phase="MAIN";s.actor=s.turn.index;s.pending=null;s.battle=null;}
  function teamTargets(i){return [i,partner(i)].flatMap(j=>units(ps[j]));}
  function dealDamage(target){
    const {p,i,card}=target;
    if(card!==p.leader){p.characters.splice(p.characters.indexOf(card),1);oldToTrash(p,card);main();return;}
    if(!p.life.length){if(!ps[partner(i)].life.length)finish(i^1);else main();return;}
    const c=p.life.shift();
    if(info(c).trigger){
      s.phase="TRIGGER";s.actor=i;s.pending={card:c};s.battle=null;
    }else{p.hand.push(c);main();}
  }
  function resolveBattle(){
    const b=s.battle,a=locate(b.from),d=locate(b.to);
    if(power(a.i,a.card)>=power(d.i,d.card))dealDamage(d);else main();
  }
  function enterDefense(phase,i){
    s.phase=phase;s.actor=i;s.battle.passes=0;
  }
  function menu(){
    if(s.winner)return [];
    const p=active(),i=s.actor,opts=[];
    const add=(command,summary,score=0)=>opts.push({command,summary,score});
    const choice=(id,label,score=0)=>add({type:"PLAYER_CHOICE",choiceId:id},label,score);
    if(s.phase==="COIN"){
      choice("FIRST","Go first",1);choice("SECOND","Go second");return opts;
    }
    if(s.phase==="MULLIGAN"){
      choice("KEEP","Keep five cards",p.hand.some(c=>info(c).kind==="CHARACTER"&&info(c).cost<=3)?2:0);
      choice("REDRAW","Mulligan all five",1);return opts;
    }
    if(s.phase==="TRIGGER"){
      choice("HAND","Take Life card into hand");
      choice("TRIGGER","Use "+name(s.pending.card)+" Trigger",1);return opts;
    }
    if(s.phase==="ARK"){
      for(const j of opponents(i))choice(buddySeats[j],"Rest all "+buddySeats[j]+" Characters",ps[j].characters.filter(c=>!c.rested).length);
      return opts;
    }
    if(s.phase==="BOOST"){
      choice("NONE","Choose no card");
      for(const c of teamTargets(i))choice(c.instanceId,"Give "+c.instanceId+" "+name(c)+" +1000 this turn",1);
      return opts;
    }
    if(s.phase==="OKIKU"){
      choice("NONE","Skip Okiku's optional effect");
      for(const j of opponents(i))for(const c of ps[j].characters.filter(c=>info(c).cost<=5))
        choice(c.instanceId,"Rest "+buddySeats[j]+" "+name(c),c.rested?0:2);
      return opts;
    }
    if(s.phase==="FRANKY_STAGE"){
      choice("NONE","Play no Stage");
      for(const c of p.hand.filter(c=>info(c).kind==="STAGE" && info(c).cost<=5))
        choice(c.instanceId,"Play "+name(c)+" from hand",3);
      return opts;
    }
    if(s.battle){
      const b=s.battle,d=locate(b.to),a=locate(b.from);
      const gap=power(a.i,a.card)-power(d.i,d.card);
      add({type:"PASS"},"Pass "+(s.phase==="BLOCK_STEP"?"block":"counter")+" priority",1);
      if(s.phase==="BLOCK_STEP"){
        for(const c of p.characters.filter(canBlock))
          add({type:"DECLARE_BLOCKER",blockerInstanceId:c.instanceId},"Block for "+buddySeats[d.i]+" with "+name(c),gap>=0?8-info(c).cost/20:0);
      }else for(const c of p.hand){
        const event=["ST01-014","OP01-029"].includes(c.cardNumber);
        const amount=event?(c.cardNumber==="ST01-014"?3000:p.life.length<=2?4000:2000):counter(p,c);
        if(!amount || event&&p.ready<info(c).cost)continue;
        for(const dest of teamTargets(i)){
          const score=dest===d.card&&gap>=0&&(d.p.life.length<=1||d.card!==d.p.leader||gap<=1000)?(amount>gap?10-amount/10000:4):0;
          add({type:event?"USE_COUNTER_EVENT":"USE_COUNTER",cardInstanceId:c.instanceId,counterTargetInstanceId:dest.instanceId},
            name(c)+" +"+amount+" to "+dest.instanceId+" "+name(dest),score);
        }
        if(event)add({type:"USE_COUNTER_EVENT",cardInstanceId:c.instanceId},"Play "+name(c)+" with no target");
      }
      return opts;
    }
    const enemies=opponents(i);
    for(const c of p.hand){
      if(info(c).cost>p.ready)continue;
      if(info(c).kind==="STAGE")add({type:"PLAY_CARD",cardInstanceId:c.instanceId},"Play "+name(c),p.stage?1:5);
      if(info(c).kind!=="CHARACTER")continue;
      const slots=p.characters.length===5?p.characters.map(u=>u.instanceId):[null];
      for(const replace of slots)add({type:"PLAY_CARD",cardInstanceId:c.instanceId,...(replace?{replace}:{})},
        "Play "+name(c)+(replace?" replacing "+name(locate(replace).card):""),replace?-1:8+info(c).power/15000);
    }
    const fighters=units(p).filter(c=>!c.rested && p.turns>1 && (c.played!==s.turn.number||hasKeyword(info(c),"Rush")));
    for(const c of fighters)for(const j of enemies)for(const t of units(ps[j])){
      if(t!==ps[j].leader&&!t.rested)continue;
      const vulnerable=ps[j].life.length||!ps[partner(j)].life.length;
      const score=power(i,c)>=power(j,t)?(t===ps[j].leader?(vulnerable?7:1):6):0;
      add({type:"DECLARE_ATTACK",attackerInstanceId:c.instanceId,targetInstanceId:t.instanceId},
        name(c)+" attacks "+buddySeats[j]+" "+name(t),score);
    }
    for(const dest of units(p))for(let n=1;n<=p.ready;n++)add({type:"ATTACH_DON",count:n,targetInstanceId:dest.instanceId},
      "Give "+n+" DON!! to "+name(dest),fighters.includes(dest)&&n===p.ready?6.6:0);
    if(!p.used && p.leader.cardNumber==="ST01-001"){
      add({type:"ACTIVATE_EFFECT",effectId:"luffy"},"Use Luffy and give zero DON!!");
      if(rested(p)>0)for(const dest of units(p))add({type:"ACTIVATE_EFFECT",effectId:"luffy",targetInstanceId:dest.instanceId},
        "Give a rested DON!! to "+name(dest),fighters.includes(dest)?9:1);
    }
    if(!p.used && p.leader.cardNumber==="OP18-021" && p.total){
      const sources=[...(p.ready?["active"]:[]),...(rested(p)?["rested"]:[]),...units(p).filter(c=>c.don).map(c=>c.instanceId)];
      for(const source of sources)add({type:"ACTIVATE_EFFECT",effectId:"franky",source},"Return one "+source+" DON!! to play a Stage",
        p.hand.some(c=>c.cardNumber==="OP06-041") && !p.stage?9+(source==="rested"?.2:0):-1);
    }
    add({type:"ADVANCE_PHASE"},"End turn",.1);return opts;
  }
  function playStage(p,c){if(p.stage)oldToTrash(p,p.stage);p.stage=c;s.phase="ARK";}
  function apply(cmd){
    const p=active(),i=s.actor,id=cmd.choiceId,b=s.battle;
    if(cmd.type==="CONCEDE"){finish(i^1);return;}
    if(s.phase==="COIN"){
      s.first=id==="FIRST"?i:i^1;s.actor=s.first;s.phase="MULLIGAN";
      for(const q of ps)q.hand=q.deck.splice(0,5);
      return;
    }
    if(s.phase==="MULLIGAN"){
      if(id==="REDRAW"){p.deck.push(...p.hand);shuffle(p.deck,seed+"/redraw/"+i);p.hand=p.deck.splice(0,5);}
      if(++s.opening<4){s.actor=nextSeat(i);return;}
      // Life index 0 is the top. The first card taken from the deck goes on the bottom.
      for(const q of ps)q.life=q.deck.splice(0,Math.max(0,info(q.leader).life-2)).reverse();
      startTurn(s.first);return;
    }
    if(s.phase==="TRIGGER"){
      const c=s.pending.card;
      if(id==="HAND"){p.hand.push(c);main();}
      else if(c.cardNumber==="OP06-041"){playStage(p,c);}
      else{oldToTrash(p,c);s.phase="BOOST";}
      return;
    }
    if(s.phase==="ARK"){
      ps[buddySeats.indexOf(id)].characters.forEach(c=>c.rested=true);main();return;
    }
    if(s.phase==="BOOST"){if(id!=="NONE")locate(id).card.boost+=1000;main();return;}
    if(s.phase==="OKIKU"){
      if(id!=="NONE"){locate(id).card.rested=true;locate(b.from).card.used=true;}
      enterDefense("BLOCK_STEP",locate(b.to).i);return;
    }
    if(s.phase==="FRANKY_STAGE"){
      if(id==="NONE")main();else playStage(p,p.hand.splice(p.hand.findIndex(c=>c.instanceId===id),1)[0]);return;
    }
    if(cmd.type==="PASS"){
      if(++b.passes<2)s.actor=partner(i);
      else if(s.phase==="BLOCK_STEP")enterDefense("COUNTER_STEP",locate(b.to).i);
      else resolveBattle();
      return;
    }
    if(cmd.type==="DECLARE_BLOCKER"){
      const c=locate(cmd.blockerInstanceId).card;c.rested=true;b.to=c.instanceId;enterDefense("COUNTER_STEP",i);return;
    }
    if(cmd.type==="USE_COUNTER"||cmd.type==="USE_COUNTER_EVENT"){
      const handIndex=p.hand.findIndex(c=>c.instanceId===cmd.cardInstanceId);
      const c=p.hand[handIndex],event=cmd.type==="USE_COUNTER_EVENT";
      const amount=event?(c.cardNumber==="ST01-014"?3000:p.life.length<=2?4000:2000):counter(p,c);
      p.hand.splice(handIndex,1);
      if(event)p.ready-=info(c).cost;
      if(cmd.counterTargetInstanceId){
        const key=cmd.counterTargetInstanceId;
        b.bonuses[key]=(b.bonuses[key]??0)+amount;
        if(key===b.to)b.counter+=amount;
      }
      oldToTrash(p,c);b.passes=0;s.actor=partner(i);return;
    }
    if(cmd.type==="ADVANCE_PHASE"){
      phaseChange("END");
      for(const c of units(p))c.used=false;
      p.used=false;
      for(const q of ps)for(const c of units(q))c.boost=0;
      startTurn(nextSeat(i));return;
    }
    if(cmd.type==="ATTACH_DON"){p.ready-=cmd.count;locate(cmd.targetInstanceId).card.don+=cmd.count;return;}
    if(cmd.type==="ACTIVATE_EFFECT"){
      p.used=true;
      if(cmd.effectId==="luffy"){if(cmd.targetInstanceId)locate(cmd.targetInstanceId).card.don++;return;}
      if(cmd.source==="active")p.ready--;else if(cmd.source!=="rested")locate(cmd.source).card.don--;
      p.total--;s.phase="FRANKY_STAGE";return;
    }
    if(cmd.type==="PLAY_CARD"){
      const c=p.hand.splice(p.hand.findIndex(c=>c.instanceId===cmd.cardInstanceId),1)[0];
      p.ready-=info(c).cost;
      if(info(c).kind==="STAGE"){playStage(p,c);return;}
      if(cmd.replace)oldToTrash(p,p.characters.splice(p.characters.findIndex(u=>u.instanceId===cmd.replace),1)[0]);
      c.played=s.turn.number;p.characters.push(c);return;
    }
    const attacker=locate(cmd.attackerInstanceId).card;attacker.rested=true;
    s.battle={from:attacker.instanceId,to:cmd.targetInstanceId,counter:0,passes:0,bonuses:{}};
    if(attacker.cardNumber==="OP01-035"&&attacker.don && !attacker.used)s.phase="OKIKU";
    else enterDefense("BLOCK_STEP",locate(cmd.targetInstanceId).i);
  }
  function display(p,i){
    const card=c=>({...c,name:name(c),kind:info(c).kind,effect:info(c).effect,trigger:info(c).trigger,cost:info(c).cost,
      printedCost:info(c).kind==="LEADER" || info(c).printedStats?.cost==="" ? null : info(c).cost,
      printedPower:["LEADER","CHARACTER"].includes(info(c).kind) && info(c).printedStats?.power!=="" ? info(c).power : null,
      ...(p.characters.includes(c) && c.played===s.turn.number ? {enteredThisTurn:true} : {}),
      ...(c===p.leader?{used:p.used && s.turn.index===i}:{}),
      ...(canBlock(c)?{canBlock:true}:{}),
      ...(s.battle && [s.battle.from,s.battle.to].includes(c.instanceId)?{battlePower:power(i,c)}:{}),
      power:power(i,c),counter:counter(p,c),
      statuses:[
        ...(c===p.leader && c.cardNumber==="OP13-003" && p.total<10?
          [{source:name(c),condition:"9 or fewer DON!! on your field",effects:["Power −2,000"]}]:[]),
        ...(zoroBoosts(i,c)?[{source:name(own().leader),condition:"Leader has attached DON!!",duration:"Leader’s turn",effects:["Power +1,000"]}]:[]),
        ...(info(c).kind==="STAGE" && counter(p,c)===3000?
          [{source:name(p.leader),duration:"While in hand",effects:["Counter +3,000"]}]:[]),
        ...(c.boost?[{duration:"This turn",effects:[(c.boost>0?"+":"")+c.boost+" power"]}]:[]),
        ...(s.battle?.bonuses?.[c.instanceId]?[{duration:"This battle",effects:["Counter +"+s.battle.bonuses[c.instanceId]]}]:[])
      ]});
    return {seat:buddySeats[i],leader:card(p.leader),board:p.characters.map(card),stage:p.stage?card(p.stage):null,
      trash:p.trash.map(card),faceUpLife:[],deckCount:p.deck.length,lifeCount:p.life.length,handCount:p.hand.length,
      ...(allies(i,s.actor)?{hand:p.hand.map(card)}:{}),activeDon:p.ready,restedDon:rested(p),donDeckCount:10-p.total};
  }
  function observe(){
    const players=ps.map(display), opening=["COIN","MULLIGAN"].includes(s.phase);
    const battleStep=s.battle?(s.phase==="OKIKU"?"ATTACK_STEP":s.phase):
      (s.pending && ["TRIGGER","ARK","BOOST"].includes(s.phase)?"DAMAGE_STEP":null);
    return {format:"2v2",ruleset:"buddy",rulesVersion:buddyRulesVersion,revision,turn:s.turn.number,
      firstPlayer:buddySeats[s.first]??null,turnPlayer:s.turn.number?buddySeats[s.turn.index]:null,
      turnOwner:opening || s.winner ? null : buddySeats[s.turn.index],
      activePlayer:buddySeats[s.actor],decisionPlayer:s.winner?null:buddySeats[s.actor],
      turnPhase:opening?"Opening hand":s.winner?"finished":"MAIN",
      phase:s.phase,battleStep,winner:s.winner,players,self:players[s.actor],
      opponent:players[opponents(s.actor)[0]],battle:s.battle?{...s.battle}:null,
      prompt:opening?{effectDescription:s.phase==="COIN"?"PREGAME_FIRST_OR_SECOND":"PREGAME_MULLIGAN"}:
        s.phase==="TRIGGER"?{card:s.pending.card.cardNumber}:null,
      legalActions:menu().map(({command,summary},n)=>({command,summary,actionId:revision+":"+n}))};
  }
  function commit(expected,action,reason){
    if(expected!==revision)throw Error("Stale revision");
    if(s.winner)throw Error("Buddy Battle is complete");
    if(!action)throw Error("Action is not legal for this Buddy Battle decision.");
    const entry={revision,rulesVersion:buddyRulesVersion,player:buddySeats[s.actor],turn:s.turn.number,action:action.command.type,command:structuredClone(action.command),reason:reason??action.summary};
    apply(action.command);trace.push(entry);revision++;return observe();
  }
  return {observe,trace,act(expected,id){
    return commit(expected,menu().find((_,n)=>id===revision+":"+n));
  },command(expected,cmd){
    const found=cmd?.type==="CONCEDE" && Object.keys(cmd).length===1?{command:{type:"CONCEDE"},summary:"Concede the team match"}:menu().find(x=>
      cmd && Object.keys(x.command).length===Object.keys(cmd).length&&Object.keys(x.command).every(k=>cmd[k]===x.command[k]));
    return commit(expected,found);
  },bot(){
    const best=menu().reduce((best,next)=>!best||next.score>best.score?next:best,null);
    return commit(revision,best,best?.summary);
  },snapshot:()=>({format:"2v2",ruleset:"buddy",rulesVersion:buddyRulesVersion,startedRulesVersion,policyVersion:buddyVersion,revision,trace,seed,state:s})};
}
