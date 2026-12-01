import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export function askDesktop(bin, model, prompt, cwd, research, effort = "low") {
  if(!["low","medium"].includes(effort))throw Error("Unsupported opponent effort");
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ["app-server","--disable","shell_tool","-c",
      research ? 'web_search="live"' : 'web_search="disabled"'],
      {cwd,windowsHide:true,stdio:["pipe","pipe","ignore"]});
    const lines = createInterface({input:child.stdout});
    let answer = "", finished = false;
    function finish(error) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      child.kill();
      if (error) reject(error);
      else resolve(answer.trim());
    }
    const timeoutMs=effort==="medium"?300000:research?240000:120000;
    const timer = setTimeout(()=>finish(Error("Codex decision timed out.")),timeoutMs);
    const send = (id,method,params)=>child.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n");
    child.on("error",finish);
    child.stdin.on("error",finish);
    child.on("exit",()=>finish(Error("Codex disconnected before finishing the decision.")));
    lines.on("line",line=>{
      if(finished) return;
      try {
        const m=JSON.parse(line);
        if(m.error) throw Error(m.error.message);
        if(m.method==="model/rerouted") throw Error("Codex rerouted the requested model.");
        if(m.id===1) send(2,"thread/start",{model,cwd,ephemeral:true,approvalPolicy:"never",sandbox:"read-only"});
        if(m.id===2){
          if(m.result.model!==model) throw Error("Codex returned a different model.");
          send(3,"turn/start",{threadId:m.result.thread.id,model,effort,input:[{type:"text",text:prompt,text_elements:[]}]});
        }
        if(m.method==="item/completed" && m.params.item.type==="agentMessage") answer=m.params.item.text;
        if(m.method==="turn/completed"){
          if(m.params.turn.status!=="completed") throw Error(m.params.turn.error?.message || "Codex turn failed.");
          finish();
        }
      } catch(error){finish(error);}
    });
    send(1,"initialize",{clientInfo:{name:"op-sim",version:"1"},capabilities:{}});
  });
}
