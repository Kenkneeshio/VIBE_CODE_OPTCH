import test from "node:test";
import assert from "node:assert/strict";
import {createCatalogRulesFixture as createCatalogMatch, hydrate} from "../catalog-game.mjs";

test("the coin winner chooses second before either hand is seen and each seat gets one mulligan", () => {
  const deck={leader:"OP01-001",cards:{"OP01-012":50}};
  const winners=new Set();
  for(let seed=0;seed<8;seed++){
    const match=createCatalogMatch(deck,deck,String(seed),"coin");
    let view=match.observe();
    winners.add(view.activePlayer);
    assert.equal(view.self.hand.length,0);
    assert.equal(hydrate(match.snapshot()).observe().activePlayer,view.activePlayer);
    const chooser=view.activePlayer;
    function choose(id){
      const move=view.legalActions.find(a=>a.command.choiceId===id);
      assert.ok(move);
      view=match.act(view.revision,move.actionId);
    }
    choose("SECOND");
    const starter=view.activePlayer;
    assert.notEqual(starter,chooser);
    assert.equal(view.self.hand.length,5);
    choose("REDRAW");
    assert.equal(view.activePlayer,chooser);
    choose("KEEP");
    assert.equal(view.turnPlayer,starter);
    assert.equal(view.self.hand.length,5);
  }
  assert.equal(winners.size,2);
});
