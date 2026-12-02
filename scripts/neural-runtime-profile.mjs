import assert from "node:assert/strict";
import {readFileSync,writeFileSync,renameSync} from "node:fs";
import {join} from "node:path";
import {cpus} from "node:os";
import {createCatalogMatch} from "../catalog-game.mjs";
import {loadNeuralPolicy,neuralChoice} from "../neural-controller.mjs";

const root=process.argv[2],read=f=>JSON.parse(readFileSync(join(root,f)));
const status=read("status.json");
assert(["finished","post-training"].includes(status.phase));
const book=read("decks.json").decks;
const {model,sha256}=loadNeuralPolicy(join(root,status.candidate,"model.json"));
const menus=[];
for(let i=0;i<8;i++){
  const match=createCatalogMatch(book[i%book.length],book[(i+1)%book.length],"cpu-profile/"+i,"p1",4);
  let view=match.observe();
  for(let ply=0;!view.winner && ply<2000;ply++){
    const began=performance.now(),choice=neuralChoice(match,model,view);
    if(view.legalActions.length>1)menus.push(performance.now()-began);
    view=match.act(view.revision,choice.actionId);
  }
  assert(view.winner,"Unfinished inference benchmark");
}
menus.sort((a,b)=>a-b);
const time=q=>Math.round(menus[Math.floor((menus.length-1)*q)]*1000)/1000;
const data={sha256,backend:"CPU",cpu:cpus()[0]?.model,node:process.version,games:8,scoredMenus:menus.length,
  medianMs:time(.5),p95Ms:time(.95),processPeakRssBytes:process.resourceUsage().maxRSS*1024};
const file=join(root,"inference-profile.json");
writeFileSync(file+".tmp",JSON.stringify(data));renameSync(file+".tmp",file);
console.log(JSON.stringify(data));
