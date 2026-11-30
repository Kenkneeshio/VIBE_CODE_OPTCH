import test from "node:test";
import assert from "node:assert/strict";
import {reviewDecisions} from "../astra-observer.mjs";
const position={view:{revision:9,activePlayer:"p1",legalActions:[{summary:"Pass"},{summary:"Counter"}]},played:0};
test("observer records disagreement without changing the played move",async()=>{
 const [note]=await reviewDecisions([position],async()=>JSON.stringify([{revision:9,index:1,note:"Save the last Life."}]));
 assert.equal(note.played,0);assert.equal(note.recommended,1);assert.equal(position.played,0);assert.equal(note.revision,9);
});
test("observer refuses a note for another revision or an unavailable option",async()=>{
 for(const [revision,index] of [[8,0],[9,2]])await assert.rejects(reviewDecisions([position],async()=>JSON.stringify([{revision,index,note:"Play."}])));
});
