let database;
function openJournal(){
  if(!database)database=new Promise((resolve,reject)=>{
    const request=indexedDB.open("op-sim-game-recordings",1);
    request.onupgradeneeded=()=>request.result.createObjectStore("events",{keyPath:["game","sequence"]});
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
  return database;
}
export async function saveEvent(game,sequence,event){
  const db=await openJournal();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction("events","readwrite");
    tx.objectStore("events").add({game,sequence,at:Date.now(),...event});
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error);
  });
}
export async function readRecording(game){
  const db=await openJournal();
  return new Promise((resolve,reject)=>{
    const request=db.transaction("events").objectStore("events").getAll(IDBKeyRange.bound([game,0],[game,Number.MAX_SAFE_INTEGER]));
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}
