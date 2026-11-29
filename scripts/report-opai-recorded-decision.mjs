import {readFileSync,writeFileSync} from "node:fs";
import {cpus} from "node:os";
import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {hydrate} from "../catalog-game.mjs";
import {recordedPosition} from "./opai-recorded-position.mjs";
import {compareBranches,searchRecordedTurn} from "./compare-opai-branches.mjs";
const f=recordedPosition(),m=hydrate(structuredClone(f.snapshot));
const alternatives=m.observe().legalActions.map(a=>a.command);
const samples=[];
for(let i=0;i<101;i++){
  const branch=hydrate(structuredClone(f.snapshot)),start=performance.now();
  branch.bot(true,undefined,true);
  if(i)samples.push(performance.now()-start);
}
samples.sort((a,b)=>a-b);
m.bot(true,undefined,true);
const hash=p=>createHash("sha256").update(readFileSync(p)).digest("hex");
const report={policy:JSON.parse(readFileSync("data/local-action-policy.json")).version,
  fixture:{archive:"astra-mirror-30",game:1,seed:f.seed,revision:f.snapshot.revision,recorded:f.recorded,current:m.trace.at(-1)},
  search:searchRecordedTurn(f.snapshot,{budget:48,depth:3}),
  branches:compareBranches(f.snapshot,alternatives),
  latency:{scope:"One recorded Franky main-phase decision, 100 warmed local samples",hardware:cpus()[0].model,runtime:process.version,
    branching:alternatives.length,p50ms:samples[49],p95ms:samples[94],maxMs:samples.at(-1)},
  sha256:Object.fromEntries(["data/local-action-policy.json","data/cards.json","data/opai-card-strategy.json","data/training/astra-mirror-30.jsonl.gz","scripts/astra-mirror-30.json"].map(p=>[p,hash(p)]))};
writeFileSync("data/training/opai-franky-decision.json",JSON.stringify(report,null,2)+"\n");
