// Public board features immediately BEFORE an action. Private cards, deck order,
// usernames and explanations never enter the cross-format value dataset.
export const boardEncoder="opai-board-value-v1";
const scale=(n,d)=>Math.min(4,Math.max(0,Number.isFinite(n)?n/d:0));
function board(p){
  return [Number(Boolean(p)),scale(p?.lifeCount,6),scale(p?.handCount,12),scale(p?.deckCount,50),
    scale(p?.activeDon,10),scale(p?.restedDon,10),scale(p?.board?.length,5),
    scale(p?.board?.filter(c=>!c.rested).length,5),scale(p?.leader?.power,12000),Number(Boolean(p?.leader?.rested))];
}
export function beforeDecision(v){
  const seat=v.activePlayer,players=v.players??[];
  const teamed=v.format==="2v2";
  const allies=players.filter(p=>teamed && p.seat!==seat && p.seat[0]===seat[0]);
  const foes=players.filter(p=>p.seat!==seat && (!teamed || p.seat[0]!==seat[0]));
  const phase=String(v.battleStep||v.phase||"").toUpperCase();
  return [scale(v.turn,40),Number(v.turnPlayer===seat),Number(v.format==="2v2"),Number(phase.includes("BLOCK")),
    Number(phase.includes("COUNTER")),Number(phase.includes("MAIN")),Number(phase.includes("MULLIGAN")||phase.includes("OPENING")),
    ...board(v.self),...board(allies[0]),...board(foes[0]??v.opponent),...board(foes[1])];
}
export function practicePosition(g,seat,catalog){
  function side(i){
    const p=g.players[i];
    return {lifeCount:p.life.length,handCount:p.hand.length,deckCount:p.deck.length,activeDon:p.ready,
      restedDon:p.total-p.ready-[p.leader,...p.field].reduce((n,c)=>n+c.don,0),board:p.field,
      leader:{power:catalog[p.leader.card]?.power,rested:p.leader.rested}};
  }
  return beforeDecision({turn:g.players.reduce((n,p)=>n+p.turns,0),turnPlayer:g.turn,activePlayer:seat,
    phase:g.phase,self:side(seat),opponent:side(1-seat)});
}
export function controllerKind(value){
  if(typeof value!=="string")return "unknown";
  if(value==="deepseek/deepseek-v4.1-flash-1017")return "deepseek-flash";
  if(value.startsWith("gpt-"))return "astra-or-codex";
  if(value==="human-browser")return "human";
  if(value==="localopaienginev0"||value==="local-ai"||value.startsWith("Opai")||value==="buddy-v1")return "programmed";
  if(value==="localopaimodelv0")return "neural";
  return "external";
}
export function outcome(winner,seat){
  if(winner==="Draw")return .5;
  if(["p1","p2"].includes(winner)&&["p1","p2"].includes(seat))return Number(seat===winner);
  if(["Team A","Team B"].includes(winner)&&/^[AB][12]$/.test(seat))return Number(winner.endsWith(seat[0]));
  throw Error("Invalid terminal outcome or playing seat");
}
export function browserCapture(input){
  const {game,seed,p1,p2,useVariant,moves,winner}=input;
  if(input.format==="starter-exhibition"){
    if(typeof game!=="string"||!/^\d{1,10}(-\d{1,10}){3}$/.test(game)||!Number.isSafeInteger(seed)||seed<0||seed>0xffffffff||
       ![p1,p2].every(id=>typeof id==="string"&&(/^ST\d\d-\d{3}$/.test(id)||id==="random"))||p1==="random"||
       !["p1","p2"].includes(winner)||!Array.isArray(moves)||!moves.length||moves.length>2500)
      throw Error("Invalid starter exhibition.");
    return {format:input.format,game,seed,p1,p2,winner,moves:moves.map(m=>{
      if(!["p1","p2"].includes(m.seat)||typeof m.action!=="string"||!/^[a-z]{1,20}$/.test(m.action))throw Error("Invalid starter action.");
      return {seat:m.seat,action:m.action};
    })};
  }
  if(typeof game!=="string"||!/^\d{1,10}(-\d{1,10}){3}$/.test(game)||typeof seed!=="string"||!seed.length||seed.length>256||
     ![p1,p2].every(id=>typeof id==="string"&&/^[A-Z0-9]{1,6}-\d{3}$/.test(id))||
     typeof useVariant!=="boolean"||!["p1","p2"].includes(winner)||!Array.isArray(moves)||moves.length<1||moves.length>3000)
    throw Error("Invalid completed browser recording.");
  const lists=input.lists;
  if(lists!==undefined && (!Array.isArray(lists)||lists.length!==2||lists.some(list=>!list||Array.isArray(list)||typeof list!=="object"||
    Object.entries(list).some(([card,n])=>!/^([A-Z]{1,4}\d{0,3})-\d{3}$/.test(card)||!Number.isSafeInteger(n)||n<1||n>50)||
    Object.values(list).reduce((n,m)=>n+m,0)!==50)))throw Error("Invalid recorded preload lists.");
  return {game,seed,p1,p2,useVariant,...(lists?{lists}:{}),winner,moves:moves.map((m,i)=>{
    if(m.revision!==i||!["p1","p2"].includes(m.seat)||typeof m.actionId!=="string"||!m.actionId.length||m.actionId.length>512)
      throw Error("Invalid browser action sequence.");
    return {revision:i,seat:m.seat,actionId:m.actionId,controller:controllerKind(m.controller)};
  })};
}
