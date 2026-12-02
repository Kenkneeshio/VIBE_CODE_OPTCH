import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {loadNeuralPolicy} from "../neural-controller.mjs";

const root="data/training/karoo-mirror-20261201";
const read=file=>JSON.parse(readFileSync(file));
test("the four Karoo cohorts use one preloaded list, one checkpoint and isolated matched deals",()=>{
  const all=Object.fromEntries(["engine","deepseek","self","astra"].map(arm=>[arm,read(root+"-"+arm+"/schedule.json")]));
  const preloaded=read("public/preloaded-decks.json").find(d=>d.leader==="OP18-001" && d.name==="Karoo");
  const parent=loadNeuralPolicy(all.deepseek.neuralCheckpoint);
  const globalHeld=new Set(all.deepseek.auditSeeds);
  assert.equal(globalHeld.size,3);
  for(const [arm,s] of Object.entries(all)){
    assert.equal(s.gameCount,arm==="astra"?10:30);
    assert.equal(s.policySha256,parent.sha256);
    assert.equal(s.briefingSha256,createHash("sha256").update(readFileSync(s.briefingSource,"utf8").replace(/\r\n/g,"\n")).digest("hex"));
    assert.equal(s.identicalOrder,true);
    assert.equal(s.decks.length,s.gameCount);
    assert(s.decks.every(d=>d.text===preloaded.text && d.leader===preloaded.leader));
    assert.deepEqual(new Set(s.auditSeeds),globalHeld);
    assert.equal(s.games.filter(g=>g.opponentSeat==="p1").length,s.gameCount/2);
    if(arm==="self"){
      assert.equal(new Set(s.games.map(g=>g.seed)).size,30);
    }else{
      const n=s.gameCount/2;
      assert.equal(new Set(s.games.map(g=>g.seed)).size,n);
      for(let j=0;j<n;j++){
        assert.equal(s.games[j].seed,s.games[j+n].seed);
        assert.notEqual(s.games[j].opponentSeat,s.games[j+n].opponentSeat);
      }
      assert.equal(s.games.filter(g=>globalHeld.has(g.seed)).length,arm==="astra"?2:6);
    }
  }
  const shared=new Set(all.deepseek.games.map(g=>g.seed));
  assert(all.astra.games.every(g=>shared.has(g.seed)));
  assert.deepEqual(all.engine.games,all.deepseek.games);
  assert(all.self.games.slice(0,15).every(g=>shared.has(g.seed)));
});
