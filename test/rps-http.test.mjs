import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";

test("saved RPS throws, simultaneous submissions, recordings and native priority through HTTP",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"optch-rps-"));
  const server=spawn(process.execPath,["server.mjs"],{cwd:new URL("../",import.meta.url),env:{...process.env,
    GAME_DATA_DIR:dir,HOST:"127.0.0.1",PORT:"0",STORAGE_MODE:"sqlite",DATABASE_URL:""},
    stdio:["ignore","pipe","ignore"]});
  t.after(async()=>{const exit=once(server,"exit");server.kill();await exit;await rm(dir,{recursive:true,force:true});});
  const [line]=await once(server.stdout,"data");
  const url=line.toString().match(/http:\/\/[^\s]+/)[0];let cookie="";
  async function api(action,data){
    const response=await fetch(url+"/api/"+action,{method:data?"POST":"GET",
      headers:{"Content-Type":"application/json",Cookie:cookie},body:data?JSON.stringify(data):undefined});
    if(response.headers.has("set-cookie"))cookie=response.headers.get("set-cookie").split(";")[0];
    return {status:response.status,body:await response.json()};
  }
  const [one,two,three,four]=JSON.parse(await readFile(new URL("../public/buddy-decks.json",import.meta.url))).map(d=>d.text);
  assert.equal((await api("catalog-match/start",{format:"2v2",ruleset:"store",one,two,three,four,opener:"rps"})).status,400);
  for(const mode of ["1v1","2v2"]){
    const start=await api("catalog-match/start",{format:mode,one,two,opener:"rps",...(mode==="2v2"?{three,four}:{})});
    assert.equal(start.status,200);const {revision,lobby}=start.body,[a,b]=lobby.rps.captains;
    const lock=(seat,hand,round=1)=>api("catalog-match/rps",{seat,hand,round,revision});
    assert.equal((await lock(a,"rock")).status,400);
    for(const seat of lobby.seats)assert.equal((await api("catalog-match/ready",{seat,revision})).status,200);
    await new Promise(resolve=>setTimeout(resolve,2050));
    assert.equal((await api("catalog-match/bot",{revision})).status,409);
    const first=await lock(a,"rock");assert.deepEqual(first.body.lobby.rps.locked,[a]);
    assert.equal(JSON.stringify(first.body.lobby.rps).includes("rock"),false);
    assert.deepEqual((await api("catalog-match/state")).body.lobby.rps,first.body.lobby.rps);
    assert.deepEqual((await lock(a,"paper")).body.lobby.rps,first.body.lobby.rps);
    const record=(await api("recordings")).body[0].id;
    const privateLog=(await api("recordings/"+record)).body;
    assert.equal(JSON.stringify(privateLog).includes('"rock"'),false);
    const tie=await lock(b,"rock");assert.deepEqual(tie.body.lobby.rps.history[0].throws,{[a]:"rock",[b]:"rock"});
    assert.equal((await lock(a,"paper",1)).status,409);
    const answers=await Promise.all([lock(a,"rock",2),lock(b,"paper",2)]);
    assert.ok(answers.every(r=>r.status===200));const final=(await api("catalog-match/state")).body;
    assert.equal(final.activePlayer,b);assert.equal(final.opening.winner,b);assert.equal(final.opening.history.length,2);
    assert.equal(final.prompt.effectDescription,"PREGAME_FIRST_OR_SECOND");
    const picked=await api("catalog-match/act",{revision,command:{type:"PLAYER_CHOICE",choiceId:"SECOND"}});
    assert.equal(picked.status,200);assert.equal(picked.body.activePlayer,a);
    assert.equal(picked.body.prompt.effectDescription,"PREGAME_MULLIGAN");
    const records=(await api("recordings/"+record)).body;
    assert.equal(records.filter(e=>e.action==="rps").length,4);
    const database=new DatabaseSync(join(dir,"table.sqlite"),{readOnly:true});
    try {
      const saved=JSON.parse(database.prepare("SELECT initial FROM recordings WHERE id=?").get(record).initial);
      assert.equal(saved.lobby.rps.winner,b);assert.deepEqual(saved.lobby.rps.throws,{});
    } finally {database.close();}
  }
});
