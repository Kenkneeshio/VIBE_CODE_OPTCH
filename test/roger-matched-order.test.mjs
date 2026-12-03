import test from "node:test";
import assert from "node:assert/strict";
import {createCatalogRulesFixture as createCatalogMatch,hydrate} from "../catalog-game.mjs";
const deck={leader:"OP13-003",cards:{"OP13-072":13,"OP13-065":13,"OP13-063":12,"OP13-075":12}};
for(const move of ["KEEP","REDRAW"])for(const first of ["p1","p2"]){
  test("identical-order mirror retains distinct IDs and shared order after "+move+" with "+first+" first",()=>{
    let match=createCatalogMatch(deck,deck,"matched-501",first,3,true);
    const ids=cs=>cs.map(c=>c.cardId);
    const [a,b]=match.snapshot().state.players;
    assert.deepEqual(ids(a.deck),ids(b.deck));assert.deepEqual(ids(a.hand),ids(b.hand));
    assert.notEqual(a.hand[0].instanceId,b.hand[0].instanceId);
    for(let i=0;i<2;i++){
      match=hydrate(structuredClone(match.snapshot()));
      const v=match.observe(),choice=v.legalActions.find(o=>o.command.choiceId===move);assert.ok(choice);
      match.act(v.revision,choice.actionId);
    }
    const [x,y]=match.snapshot().state.players;
    for(const zone of ["hand","life","deck"])assert.deepEqual(ids(x[zone]),ids(y[zone]));
  });
}
test("matched order refuses different lists",()=>{
 assert.throws(()=>createCatalogMatch(deck,{...deck,cards:{"OP13-065":50}},"different","p1",3,true),/identical deck/);
});
