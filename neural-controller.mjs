import {createHash} from "node:crypto";
import {existsSync,readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {encodeDecision,encoderVersion,legacyEncoderVersion,catalogEncoder,publicBattle} from "./neural-features.mjs";

export const neuralName="localopaimodelv0";

// During deterministic evaluation a policy can activate and then decline the
// same optional effect indefinitely. Try another legal move after two cycles.
export function evaluationMenu(match,view){
  if(view.phase!=="MAIN" || view.legalActions.length<2 || match.trace.length<4)return view;
  const declined=new Map();
  const key=cmd=>JSON.stringify([cmd.cardInstanceId,cmd.effectId]);
  for(let i=match.trace.length-1;i>=1;i-=2){
    const activation=match.trace[i-1],reply=match.trace[i];
    if(activation.turn!==view.turn || reply.turn!==view.turn ||
       activation.player!==view.activePlayer || reply.player!==view.activePlayer ||
       activation.command.type!=="ACTIVATE_EFFECT" ||
       !(reply.command.type==="PASS" || reply.command.choiceId==="choose-value:0"))break;
    const id=key(activation.command);
    declined.set(id,(declined.get(id)??0)+1);
  }
  if(declined.size===0)return view;
  const legalActions=view.legalActions.filter(({command})=>command.type!=="ACTIVATE_EFFECT" ||
    (declined.get(key(command))??0)<2);
  return legalActions.length && legalActions.length<view.legalActions.length?{...view,legalActions}:view;
}

export function loadNeuralPolicy(file){
  const raw=existsSync(file)?readFileSync(file):gunzipSync(readFileSync(file+".gz"));
  const model=JSON.parse(raw);
  if(model.model!==neuralName || (model.encoderVersion && ![encoderVersion,legacyEncoderVersion,catalogEncoder].includes(model.encoderVersion)))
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

// A whole legal menu shares the visible position prefix. Preserve the original
// accumulation order so close scores and first-in-menu ties resolve identically.
const packedNetworks=new WeakMap();
function packedNetwork(model){
  let saved=packedNetworks.get(model);
  if(saved)return saved;
  saved=model.layers.map(layer=>({bias:Float64Array.from(layer.bias),
    weights:layer.weight.map(row=>Float64Array.from(row))}));
  packedNetworks.set(model,saved);
  return saved;
}
export function neuralScores(model,features){
  if(!features.length)return [];
  const width=model.mean.length,shared=[encoderVersion,catalogEncoder].includes(model.encoderVersion)?94:31;
  const layers=packedNetwork(model),first=layers[0];
  const input=new Float64Array(width),prefix=first.bias.slice();
  const buffers=layers.map(l=>new Float64Array(l.bias.length));
  const normalize=(v,i)=>Math.min(8,Math.max(-8,(v-model.mean[i])/model.scale[i]));
  for(let i=0;i<shared;i++)input[i]=normalize(features[0][i],i);
  for(let j=0;j<prefix.length;j++){
    const w=first.weights[j];let sum=prefix[j];
    for(let k=0;k<shared;k++)sum+=w[k]*input[k];
    prefix[j]=sum;
  }
  return features.map(f=>{
    if(f.length!==width)throw Error("Incompatible input width");
    for(let i=shared;i<width;i++)input[i]=normalize(f[i],i);
    for(let j=0;j<prefix.length;j++){
      const w=first.weights[j];let sum=prefix[j];
      for(let k=shared;k<width;k++)sum+=w[k]*input[k];
      buffers[0][j]=Math.max(0,sum);
    }
    for(let l=1;l<layers.length;l++){
      const layer=layers[l],previous=buffers[l-1];
      for(let j=0;j<layer.bias.length;j++){
        let sum=layer.bias[j];const w=layer.weights[j];
        for(let k=0;k<previous.length;k++)sum+=w[k]*previous[k];
        buffers[l][j]=l===layers.length-1?sum:Math.max(0,sum);
      }
    }
    const score=buffers.at(-1)[0];
    if(!Number.isFinite(score))throw Error("Nonfinite model score");
    return score;
  });
}

export function neuralChoice(match,model,view=match.observe()){
  const offeredCount=view.legalActions.length;
  if(match.policyView)view=match.policyView(view);
  if(!view.legalActions.length)throw Error("No available game action.");
  const filtered=offeredCount!==view.legalActions.length;
  if(view.legalActions.length===1)return {actionId:view.legalActions[0].actionId,
    reason:filtered?"Only remaining choice after excluding a redundant Smoker activation.":"Only legal action."};
  const features=encodeDecision(view,publicBattle(match),model.encoderVersion??legacyEncoderVersion);
  const values=neuralScores(model,features);
  let best=0;
  for(let i=1;i<values.length;i++)if(values[i]>values[best])best=i;
  return {actionId:view.legalActions[best].actionId,reason:"Highest neural score among "+values.length+" legal choices using standard player visibility."+
    (filtered?" Excluded redundant Smoker activations.":"")};
}

export function isRogerMirror(lobby,reference,menuVersion){
  if(menuVersion!==4 || lobby?.seats?.length!==2 || !lobby.seats.every(s=>["p1","p2"].includes(s)))return false;
  return lobby.seats.every(s=>{
    const deck=lobby.decks[s];
    return deck?.leader===reference.leader && Object.keys(deck.cards).length===Object.keys(reference.cards).length &&
      Object.entries(reference.cards).every(([id,count])=>deck.cards[id]===count);
  });
}
