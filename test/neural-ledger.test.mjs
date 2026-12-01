import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {sha256} from "../scripts/neural-ledger.mjs";

test("correction ledger replays every decision, refuses overwrite and detects a forged menu",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"roger-ledger-"));
  const data=join(dir,"capture.jsonl"),ledger=data+".ledger.jsonl",meta=data+".meta.json";
  const collect=["scripts/neural-corrections.mjs","4","2","audit-fixture",data],verify=["scripts/neural-verify-ledger.mjs",data];
  const run=args=>spawnSync(process.execPath,args,{encoding:"utf8",cwd:new URL("../",import.meta.url)});
  try {
    const capture=run(collect);assert.equal(capture.status,0,capture.stderr);
    const replay=run(verify);assert.equal(replay.status,0,replay.stderr);
    const counts=JSON.parse(replay.stdout);assert.ok(counts.actions>5);
    assert.equal(counts.matchedDeals,2);assert.equal(counts.independentDeals,2);
    const untouched=readFileSync(meta,"utf8");
    assert.match(run(collect).stderr,/Refusing to replace/);assert.equal(readFileSync(meta,"utf8"),untouched);
    const goodRows=readFileSync(data,"utf8").trim().split("\n");
    assert.equal(JSON.parse(untouched).replayVerification.decisions,goodRows.length);
    for(const [name,change,expected] of [
      ["forged public feature",r=>r.features[0][0]+=1,/features for option/],
      ["out-of-bounds label",r=>r.chosen=r.features.length,/chosen/],
      ["wrong played move",r=>r.played=(r.played+1)%r.features.length,/played action/],
      ["incorrect outcome",r=>r.outcome=1-r.outcome,/outcome/],
      ["misaligned ply",r=>r.ply+=1,/ply/],
    ]){
      await t.test(name,()=>{
        const first=JSON.parse(goodRows[0]);change(first);
        const text=[JSON.stringify(first),...goodRows.slice(1)].join("\n")+"\n";
        writeFileSync(data,text);writeFileSync(meta,JSON.stringify({...JSON.parse(untouched),dataSha256:sha256(text)}));
        const bad=run(verify);assert.notEqual(bad.status,0);assert.match(bad.stderr,expected);
      });
    }
    writeFileSync(data,goodRows.join("\n")+"\n");
    const games=readFileSync(ledger,"utf8").trim().split("\n").map(line=>JSON.parse(line));
    assert.deepEqual(games.sort((a,b)=>a.game-b.game).map(g=>[g.studentSeat,g.identicalOrder]),[["p1",false],["p2",false],["p1",true],["p2",true]]);
    games[0].actions[1].menu="forged";
    const changed=games.map(g=>JSON.stringify(g)).join("\n")+"\n";
    writeFileSync(ledger,changed);
    writeFileSync(meta,JSON.stringify({...JSON.parse(untouched),ledgerSha256:sha256(changed)}));
    const corrupted=run(verify);assert.notEqual(corrupted.status,0);assert.match(corrupted.stderr,/@1 menu/);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
