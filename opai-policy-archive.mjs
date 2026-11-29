import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
const policies=new Map();
export function savedPolicy(version,current){
  if(!version || version===current.version)return current;
  if(!/^Opai\d{8}v\d+\.\d+$/.test(version))throw Error("Invalid saved OPAI version");
  if(!policies.has(version)){
    const file=new URL("./data/policies/"+version+".json.gz",import.meta.url);
    const policy=JSON.parse(gunzipSync(readFileSync(file)));
    if(policy.version!==version)throw Error("Saved OPAI policy version mismatch");
    policies.set(version,policy);
  }
  return policies.get(version);
}
