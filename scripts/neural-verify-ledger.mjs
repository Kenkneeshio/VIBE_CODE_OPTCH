import {createReadStream,readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {createInterface} from "node:readline";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
import {createCatalogMatch,catalogDeck} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {encodeDecision,publicBattle} from "../neural-features.mjs";
import {sourceProvenance,sha256,menuFingerprint} from "./neural-ledger.mjs";

async function* records(path,expectedHash){
  const stream=createReadStream(path),hash=createHash("sha256");
  stream.on("data",chunk=>hash.update(chunk));
  const lines=createInterface({input:stream,crlfDelay:Infinity});
  try {
    for await(const line of lines)yield JSON.parse(line);
    assert.equal(hash.digest("hex"),expectedHash,"Hash mismatch: "+path);
  } finally {lines.close();stream.destroy();}
}

export async function verifyCapture(data,ledger,meta){
  assert.equal(sourceProvenance().rulesMenuSha256,meta.provenance.rulesMenuSha256,"Rules/menu build differs");
  const read=p=>JSON.parse(readFileSync(new URL("../"+p,import.meta.url)));
  const cards=read("data/cards.json"),preload=read("public/preloaded-decks.json").find(l=>l.name==="Gol D. Roger");
  assert.equal(sha256(preload.text),meta.deckTextSha256,"Premade deck changed");
  const deck=catalogDeck(readDeck(preload.text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
  const seen=new Set(),training=records(data,meta.dataSha256);
  let matchedDeals=0,decisions=0,actions=0,studentWins=0,disagreements=0,branches=0,branchOverrides=0;
  try{
    for await(const game of records(ledger,meta.ledgerSha256)){
      assert.equal(game.seed,meta.seed+"/"+game.game);
      assert.ok(Number.isInteger(game.game)&&game.game>=0&&game.game<meta.games&&!seen.has(game.game),"Invalid game ID");
      seen.add(game.game);
      assert.equal(game.studentSeat,game.game%2?"p2":"p1");
      assert.equal(game.menuRevision,meta.menuRevision);assert.equal(game.first,"p1");
      const identicalOrder=game.identicalOrder??false;
      if(meta.identicalOrder!==undefined){
        assert.equal(meta.identicalOrder,"alternating-seat-pairs-v1");
        assert.equal(game.identicalOrder,game.game%4>=2,"Incorrect layout for game");
      }else assert.equal(identicalOrder,false);
      matchedDeals+=Number(identicalOrder);
      const m=createCatalogMatch(deck,deck,game.seed,game.first,game.menuRevision,identicalOrder);
      let view=m.observe(),ply=0;
      const outcome=Number(game.studentSeat===game.winner);
      for(const a of game.actions){
        ply++;
        const where=game.seed+" @"+a.revision;
        assert.equal(view.winner,null,where);
        assert.equal(view.activePlayer,a.seat,where);
        assert.equal(view.revision,a.revision,where);
        assert.equal(menuFingerprint(view),a.menu,where+" menu");
        const choice=view.legalActions[a.index];
        assert.equal(JSON.stringify(choice?.command),JSON.stringify(a.command),where+" command");
        if(a.seat===game.studentSeat && view.legalActions.length>1){
          const {value:row,done}=await training.next();assert.ok(!done,where+" missing training decision");
          assert.equal(row.game,game.game,where+" game");assert.equal(row.group,game.seed,where+" deal");
          assert.equal(row.ply,ply,where+" ply");assert.equal(row.seat,game.studentSeat==="p1"?0:1,where+" seat");
          assert.equal(row.phase,view.phase,where+" phase");assert.equal(row.outcome,outcome,where+" outcome");
          for(const key of ["played","chosen","teacherChosen"])assert.ok(Number.isSafeInteger(row[key])&&view.legalActions[row[key]],where+" "+key);
          assert.equal(row.played,a.index,where+" played action");
          assert.equal(row.chosen,row.branch?.chosen??row.teacherChosen,where+" label source");
          const vectors=encodeDecision(view,publicBattle(m),meta.encoderVersion);
          assert.equal(row.features.length,vectors.length,where+" menu width");
          for(let i=0;i<vectors.length;i++){
            const vector=row.features[i],expected=vectors[i];
            assert.equal(vector.length,meta.dimension,where+" feature dimension");
            assert.ok(vector.length===expected.length && vector.every((x,j)=>x===expected[j]),where+" features for option "+i);
          }
          decisions++;disagreements+=Number(row.played!==row.teacherChosen);
          if(row.branch?.comparisons?.length){branches++;branchOverrides+=Number(row.chosen!==row.teacherChosen);}
        }
        view=m.act(a.revision,choice.actionId);actions++;
      }
      assert.ok(view.winner);assert.equal(view.winner,game.winner,game.seed);assert.equal(view.revision,game.finalRevision,game.seed);
      studentWins+=outcome;
    }
    assert.ok((await training.next()).done,"Unexpected extra training decision");
  } finally {await training.return();}
  assert.equal(seen.size,meta.games);assert.equal(actions,meta.moves);assert.equal(studentWins,meta.studentWins);
  assert.equal(decisions,meta.decisions);assert.equal(disagreements,meta.disagreements);
  assert.equal(branches,meta.branches);assert.equal(branchOverrides,meta.branchOverrides);
  return {verified:true,games:seen.size,matchedDeals,independentDeals:seen.size-matchedDeals,actions,decisions,studentWins,disagreements,branches,branchOverrides};
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const data=process.argv[2];
  if(!data)throw Error("Usage: node scripts/neural-verify-ledger.mjs path/to/corrections.jsonl");
  console.log(JSON.stringify(await verifyCapture(data,data+".ledger.jsonl",JSON.parse(readFileSync(data+".meta.json")))));
}
