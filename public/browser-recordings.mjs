let database;
function openJournal(){
  if(!database)database=new Promise((resolve,reject)=>{
    const request=indexedDB.open("op-sim-game-recordings",2);
    request.onupgradeneeded=e=>{
      const db=request.result;
      if(e.oldVersion<1)db.createObjectStore("events",{keyPath:["game","sequence"]});
      const pending=db.createObjectStore("pending",{keyPath:"game"});
      if(e.oldVersion===1){
        const cursor=request.transaction.objectStore("events").openCursor();
        cursor.onsuccess=()=>{const c=cursor.result;if(!c)return;if(c.value.winner)pending.put({game:c.value.game});c.continue();};
      }
    };
    request.onsuccess=()=>{
      const db=request.result;
      db.onversionchange=()=>{db.close();database=undefined;};
      resolve(db);
    };
    request.onerror=()=>{database=undefined;reject(request.error);};
  });
  return database;
}
export async function saveEvent(game,sequence,event){
  const db=await openJournal();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(["events","pending"],"readwrite");
    tx.objectStore("events").add({game,sequence,at:Date.now(),...event});
    if(event.winner)tx.objectStore("pending").put({game});
    tx.oncomplete=()=>{resolve();if(event.winner)void syncRecordings();};
    tx.onabort=()=>reject(tx.error);
  });
}
let syncing=false,requested=false,retryTimer;
export async function saveExhibition(record){
  const db=await openJournal();
  await new Promise((resolve,reject)=>{
    const tx=db.transaction(["events","pending"],"readwrite");
    tx.objectStore("events").add({sequence:0,at:Date.now(),...record});
    tx.objectStore("pending").put({game:record.game});
    tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
  });
  void syncRecordings();
}
export async function syncRecordings(){
  if(syncing){requested=true;return;}
  clearTimeout(retryTimer);
  syncing=true;
  let retry=false;
  try{
    const db=await openJournal();
    const games=await new Promise((resolve,reject)=>{
      const req=db.transaction("pending").objectStore("pending").getAllKeys();
      req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    for(const game of games){
      const [start,...moves]=await readRecording(game);
      const payload=start.format==="starter-exhibition"?start:{game,seed:String(start.seed),p1:start.p1,p2:start.p2,lists:start.lists,useVariant:!!start.useVariant,winner:moves.at(-1).winner,
          moves:moves.map(({seat,entry,controller})=>({seat,revision:entry.revision,actionId:entry.actionId,controller}))};
      const response=await fetch("/api/preload-recording",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
      if(!response.ok){retry ||= response.status>=500||response.status===429;console.warn("Training replay sync pending",response.status);continue;}
      await new Promise((resolve,reject)=>{const tx=db.transaction("pending","readwrite");tx.objectStore("pending").delete(game);
        tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
    }
  }catch{retry=true;}
  finally{
    syncing=false;
    if(requested){requested=false;queueMicrotask(syncRecordings);}
    else if(retry)retryTimer=setTimeout(syncRecordings,30000);
  }
}
export async function readRecording(game){
  const db=await openJournal();
  return new Promise((resolve,reject)=>{
    const request=db.transaction("events").objectStore("events").getAll(IDBKeyRange.bound([game,0],[game,Number.MAX_SAFE_INTEGER]));
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}
