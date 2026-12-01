import {createHash} from "node:crypto";
import {existsSync,readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {encodeDecision,encoderVersion,legacyEncoderVersion,publicBattle} from "./neural-features.mjs";

export const neuralName="localopaimodelv0";

export function loadNeuralPolicy(file){
  const raw=existsSync(file)?readFileSync(file):gunzipSync(readFileSync(file+".gz"));
  const model=JSON.parse(raw);
  if(model.model!==neuralName || (model.encoderVersion && ![encoderVersion,legacyEncoderVersion].includes(model.encoderVersion)))
    throw Error("Unexpected model name or encoder version");
  if(!Array.isArray(model.mean) || !Array.isArray(model.scale) || model.scale.length!==model.mean.length ||
    model.scale.some(n=>!Number.isFinite(n)||n<=0))throw Error("Invalid model normalization");
  return {model,sha256:createHash("sha256").update(raw).digest("hex")};
}

export function neuralScore(model,features){
  if(features.length!==model.mean.length)throw Error("Incompatible input width");
  let x=features.map((v,i)=>Math.min(8,Math.max(-8,(v-model.mean[i])/model.scale[i])));
  for(const [i,layer] of model.layers.entries()){
    x=layer.weight.map((row,j)=>{
      const v=row.reduce((s,w,k)=>s+w*x[k],layer.bias[j]);
      return i===model.layers.length-1?v:Math.max(0,v);
    });
  }
  if(!Number.isFinite(x[0]))throw Error("Nonfinite model score");
  return x[0];
}

export function neuralChoice(match,model){
  const view=match.observe();
  if(!view.legalActions.length)throw Error("No available game action.");
  if(view.legalActions.length===1)return {actionId:view.legalActions[0].actionId,reason:"Only legal action."};
  const features=encodeDecision(view,publicBattle(match),model.encoderVersion??legacyEncoderVersion);
  const values=features.map(x=>neuralScore(model,x));
  let best=0;
  for(let i=1;i<values.length;i++)if(values[i]>values[best])best=i;
  return {actionId:view.legalActions[best].actionId,reason:"Highest neural score among "+values.length+" legal choices using standard player visibility."};
}

export function isRogerMirror(lobby,reference,menuVersion){
  if(menuVersion!==4 || lobby?.seats?.length!==2 || !lobby.seats.every(s=>["p1","p2"].includes(s)))return false;
  return lobby.seats.every(s=>{
    const deck=lobby.decks[s];
    return deck?.leader===reference.leader && Object.keys(deck.cards).length===Object.keys(reference.cards).length &&
      Object.entries(reference.cards).every(([id,count])=>deck.cards[id]===count);
  });
}
