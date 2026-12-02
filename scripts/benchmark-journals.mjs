import assert from "node:assert/strict";
import { closeSync,existsSync,linkSync,mkdirSync,openSync,statSync } from "node:fs";
import { join } from "node:path";

// Keep a second directory entry for the same file. A cache cleanup cannot erase
// the only copy of a paid game. Both paths resolve to one append-only journal.
export function retainJournals(series,names,root="."){
  assert.match(series,/^[a-z0-9-]+$/);
  const cache=join(root,".cache",series),durable=join(root,"runtime","benchmark-journals",series);
  for(const dir of [cache,durable])mkdirSync(dir,{recursive:true});
  for(const name of names){
    assert.match(name,/^(?:[0-9]+|provider-calls|rejections)\.jsonl$/);
    const working=join(cache,name),kept=join(durable,name);
    if(!existsSync(working)&&!existsSync(kept))closeSync(openSync(kept,"a"));
    if(!existsSync(working))linkSync(kept,working);
    else if(!existsSync(kept))linkSync(working,kept);
    const a=statSync(working,{bigint:true}),b=statSync(kept,{bigint:true});
    assert(a.dev===b.dev&&a.ino===b.ino,"Conflicting benchmark journals: "+name);
  }
}
