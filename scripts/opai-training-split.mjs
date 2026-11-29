import {createHash} from "node:crypto";

// A mirrored pairing, its reverse, and all its replay revisions share one fold.
export function matchupFold(ownLeader,opposingLeader){
  const key=[ownLeader,opposingLeader].sort().join("/");
  return createHash("sha256").update(key).digest().readUInt32BE(0)%5;
}
export function supervisedChoice(row){
  const actions=row.view?.legalActions;
  return row.source==="gpt-6.2-astra" && actions?.length>1 &&
    Number.isInteger(row.index) && row.index>=0 && row.index<actions.length;
}
