import {isDeepStrictEqual as same} from "node:util";

const characterSource={cause:"BY_CHARACTER_EFFECT"},characterFilter={card_type_filter:"CHARACTER"};
const self={type:"PLAYER",controller:"SELF"};
const characterScope=scope=>same(scope,characterSource)||same(scope,characterFilter);

// The complete ability must be costless and have no other outputs. Compare
// the whole structured block, so any unknown cost, trigger, action, condition,
// optional benefit or consumable activation automatically stays available.
export function onlyReadiesDonThenProhibits(effect) {
  if(effect?.category!=="activate" || effect.actions?.length!==2)return false;
  const [ready,ban]=effect.actions,amount=ready?.params?.amount,scope=ban?.params?.scope;
  if(!Number.isInteger(amount)||amount<1||!characterScope(scope))return false;
  return same(effect,{id:effect.id,category:"activate",trigger:{keyword:"ACTIVATE_MAIN"},actions:[
    {type:"SET_DON_ACTIVE",params:{amount,up_to:true}},
    {type:"APPLY_PROHIBITION",...(ban.target?{target:self}:{}),
      params:{prohibition_type:"CANNOT_SET_DON_ACTIVE",scope},duration:{type:"THIS_TURN"},chain:"THEN"}
  ]});
}

export function alreadyProhibitsCharacterDon(p,player) {
  return p.controller===player && p.prohibitionType==="CANNOT_SET_DON_ACTIVE" && characterScope(p.scope) &&
    p.duration?.type==="THIS_TURN" && p.sourceEffectBlockId==="" && p.usesRemaining===null &&
    !p.conditions && !p.conditionalOverride;
}
