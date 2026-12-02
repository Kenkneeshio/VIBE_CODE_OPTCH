import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync,mkdtempSync,readFileSync,rmSync,unlinkSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { retainJournals } from "../scripts/benchmark-journals.mjs";

test("paid move journals survive removal of the working copy and resume without duplicate revisions",t=>{
  const root=mkdtempSync(join(tmpdir(),"opai-journal-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const series="test-series",name="0.jsonl";
  const working=join(root,".cache",series,name),durable=join(root,"runtime","benchmark-journals",series,name);
  retainJournals(series,[name],root);
  appendFileSync(working,'{"revision":0}\n');
  unlinkSync(working);
  retainJournals(series,[name],root);
  appendFileSync(working,'{"revision":1}\n');
  const rows=readFileSync(durable,"utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(rows,[{revision:0},{revision:1}]);
  unlinkSync(working);writeFileSync(working,"other recording");
  assert.throws(()=>retainJournals(series,[name],root),/Conflicting benchmark journals/);
});

test("DeepSeek uses the original Astra briefs and deck lists for fifteen counterbalanced deals",()=>{
  const read=name=>JSON.parse(readFileSync(name));
  const deep=read("data/training/deepseek-flash-30-20261201/schedule.json");
  const astra=read("data/training/catalog-astra-medium-three/schedule.json");
  assert.equal(deep.games.length,30);
  assert.equal(deep.provider,"openrouter");
  assert.equal(deep.model,"deepseek/deepseek-v4.1-flash-1017");
  assert.equal(deep.briefingSource,"data/training/catalog-astra-medium-three/matchup-plans.json");
  assert.equal(deep.briefingSha256,createHash("sha256").update(readFileSync(deep.briefingSource)).digest("hex"));
  assert.deepEqual([deep.first,deep.optionsVersion,deep.identicalOrder],[astra.first,astra.optionsVersion,astra.identicalOrder]);
  const leaders=new Map(astra.decks.map(d=>[d.leader,d]));
  assert.equal(new Set(deep.games.map(g=>g.seed)).size,15);
  for(let i=0;i<15;i++){
    const a=deep.games[i],b=deep.games[i+15];
    assert.deepEqual(deep.decks[i],leaders.get(a.leader));assert.deepEqual(deep.decks[i],deep.decks[i+15]);
    assert.equal(a.seed,b.seed);assert.equal(a.leader,b.leader);
    assert.deepEqual(new Set([a.opponentSeat,b.opponentSeat]),new Set(["p1","p2"]));
  }
  for(const leader of leaders.keys())assert.equal(deep.games.filter(g=>g.leader===leader).length,10);
});
