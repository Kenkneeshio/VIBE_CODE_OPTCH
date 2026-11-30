/** Partition actual Counters between two attacks. Each card can be used at most
 * once. Track only nondominated reachable totals, capped at each attack's need.
 */
export function canStopBoth(firstNeed,secondNeed,payments,don){
  const states=new Map([["0/0",{a:0,b:0,don:0}]]);
  for(const card of payments){
    for(const path of [...states.values()]){
      const spent=path.don+card.cost;if(spent>don)continue;
      for(const side of ["a","b"]){
        const a=side==="a"?Math.min(firstNeed,path.a+card.power):path.a;
        const b=side==="b"?Math.min(secondNeed,path.b+card.power):path.b;
        if(a===firstNeed && b===secondNeed)return true;
        const key=a+"/"+b,prev=states.get(key);
        if(!prev || spent<prev.don)states.set(key,{a,b,don:spent});
      }
    }
  }
  return false;
}
export function splitCounterPressure(v,hand,schemaFor,boost){
  if(v.opponent.lifeCount!==0)return;
  const swings=v.legalActions.filter(a=>a.command.type==="DECLARE_ATTACK" && a.command.targetInstanceId===v.opponent.leader.instanceId);
  if(swings.length<2 || !v.self.activeDon)return;
  const field=[v.self.leader,...v.self.board],payments=[];
  for(const c of hand){
    if(c.counter>0)payments.push({power:c.counter,cost:0});
    else if(c.cost<=v.opponent.activeDon && /\[Counter\]/i.test(c.effect??"")){
      const power=boost(schemaFor(c.cardNumber));
      if(!power)return;
      payments.push({power,cost:c.cost});
    }
  }
  const attackers=swings.map(action=>{const id=action.command.attackerInstanceId;
    return {action,gap:field.find(c=>c.instanceId===id).power-v.opponent.leader.power,
      attach:v.legalActions.find(a=>a.command.type==="ATTACH_DON" && a.command.targetInstanceId===id)};});
  const memo=new Map();
  for(let total=0;total<=v.self.activeDon;total++){
    for(let i=0;i<attackers.length;i++)for(let j=i+1;j<attackers.length;j++){
      const a=attackers[i],b=attackers[j];
      for(let left=0;left<=total;left++){
        const right=total-left,one=a.gap+1000*left+1,two=b.gap+1000*right+1;
        if(one<=0||two<=0||(left&&!a.attach)||(right&&!b.attach))continue;
        const key=[Math.min(one,two),Math.max(one,two)].join("/");
        if(!memo.has(key))memo.set(key,canStopBoth(one,two,payments,v.opponent.activeDon));
        if(!memo.get(key))return {action:left===0?a.action:right===0?b.action:a.attach,goalId:"split-counter-pressure",
          goal:"Fund two Leader attacks requiring +"+(Math.ceil(one/1000)*1000)+" and +"+(Math.ceil(two/1000)*1000)+" in ordinary Counter increments. The modeled hand cannot cover both with "+v.opponent.activeDon+" active DON!!."};
      }
    }
  }
}
