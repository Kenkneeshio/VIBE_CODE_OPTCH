const by=id=>document.getElementById(id), canvas=by("trend");
const selected=new Set(), inputs=new Map(),outputs=new Map(),colors=new Map();
const fmt=(v,unit)=>unit==="%"?(100*v).toFixed(1)+"%":Number(v.toFixed(3))+" "+unit;
async function main(){
  const res=await fetch("opai-version-history.json",{cache:"no-cache"});if(!res.ok)throw Error();
  const data=await res.json(), rows=data.versions, defs=data.metrics, keys=Object.keys(defs);
  const groups=[...new Set(keys.map(k=>defs[k].group))], limits={};
  for(const [i,k] of keys.entries()){
    const vs=rows.flatMap(r=>r.values[k]?[r.values[k][0]]:[]);
    limits[k]=vs.length?[Math.min(...vs),Math.max(...vs)]:null;
    colors.set(k,["#58dcc0","#fac17c","#8eadff","#fb8fa9","#c79bff","#93dda1"][i]??"hsl("+(i*137.508%360)+" 70% 70%)");
  }
  let index=Math.max(0,rows.findIndex(r=>r.sha===data.featured));
  function summary(){const nLive=rows.reduce((s,r)=>s+r.games.filter(g=>g.opponent.startsWith("Astra")).length,0);
  by("summary").textContent=rows.length+" saved versions · "+keys.length+" metrics · "+nLive+" live Astra games · "+data.exam.reduce((s,g)=>s+g.decisions,0)+" fixed Astra decisions across "+data.exam.length+" replays";}
  summary();
  function options(){
    const term=by("filter").value.trim().toLowerCase(),select=by("version");select.replaceChildren();
    rows.forEach((r,i)=>{if(!term||[r.name,r.sha,...r.aliases].some(x=>x.toLowerCase().includes(term)))select.add(new Option("#"+(i+1)+"  "+r.name+" · "+r.sha.slice(0,8),i));});
    if(!select.options.length){select.add(new Option("No matching checkpoint",""));return;}
    if(!Array.from(select.options).some(o=>Number(o.value)===index))index=Number(select.options[0].value);
    select.value=String(index);details();draw();
  }
  for(const group of groups){
    const block=document.createElement("fieldset"),legend=document.createElement("legend");legend.textContent=group;block.append(legend);
    for(const k of keys.filter(k=>defs[k].group===group)){
      const label=document.createElement("label"),input=document.createElement("input"),out=document.createElement("output");
      input.type="checkbox";input.setAttribute("aria-label",defs[k].label+" ("+group+")");inputs.set(k,input);outputs.set(k,out);label.title=defs[k].description;
      input.onchange=()=>{if(input.checked)selected.add(k);else selected.delete(k);by("preset").value="Custom";redraw();};
      label.append(input,document.createTextNode(defs[k].label),out);block.append(label);
    }
    by("metrics").append(block);
  }
  function details(){
    const r=rows[index];by("name").textContent="#"+(index+1)+" · "+r.name;
    by("details").textContent=r.encoder+" · "+r.sha.slice(0,12)+" · "+r.aliases.length+" saved file"+(r.aliases.length===1?"":"s")+" · first saved "+new Date(r.saved*1000).toLocaleString();
    by("live").textContent=r.games.length?r.games.map(g=>g.opponent+" / "+g.leader+" · "+(g.won?"won":"lost")+" on turn "+g.turn).join("   |   "):"No verified live opponent games recorded for this checkpoint.";
    for(const [k,out] of outputs){const v=r.values[k];out.value=v?fmt(v[0],defs[k].unit)+" · n="+v[1]:"—";}
  }
  const pad={left:44,right:14,top:19,bottom:34};
  function draw(){
    const w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return;
    const ratio=devicePixelRatio||1;canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);
    const ctx=canvas.getContext("2d");ctx.scale(ratio,ratio);
    const shown=[...selected].filter(k=>limits[k]),units=new Set(shown.map(k=>defs[k].unit)),mixed=units.size>1,percent=!mixed&&units.has("%");
    let lo=0,hi=1;if(!mixed&&!percent&&shown.length){lo=Math.min(...shown.map(k=>limits[k][0]));hi=Math.max(...shown.map(k=>limits[k][1]));if(hi===lo)hi=lo+1;}
    by("scale").textContent=mixed?"Relative scale · each metric spans its own range. Constant values sit at 50. Exact values below.":percent?"Percent · points represent measured checkpoints.":"Raw scale · "+([...units][0]??"select a metric");
    const x=i=>pad.left+i*(w-pad.left-pad.right)/Math.max(1,rows.length-1),y=f=>h-pad.bottom-f*(h-pad.top-pad.bottom);
    ctx.font="11px system-ui";ctx.fillStyle="#b5c9d2";ctx.strokeStyle="#304653";ctx.lineWidth=1;
    for(let j=0;j<=4;j++){const f=j/4;ctx.beginPath();ctx.moveTo(pad.left,y(f));ctx.lineTo(w-pad.right,y(f));ctx.stroke();ctx.fillText(mixed||percent?String(j*25):String(Number((lo+f*(hi-lo)).toFixed(2))),3,y(f)+3);}
    for(const frac of [0,.25,.5,.75,1]){const i=Math.round(frac*(rows.length-1));ctx.fillText("#"+(i+1),Math.min(w-32,Math.max(0,x(i)-8)),h-10);}
    ctx.strokeStyle="#e9f2f6";ctx.setLineDash([3,4]);ctx.beginPath();ctx.moveTo(x(index),pad.top);ctx.lineTo(x(index),h-pad.bottom);ctx.stroke();ctx.setLineDash([]);
    for(const k of shown){
      const [min,max]=mixed?limits[k]:[lo,hi];ctx.fillStyle=ctx.strokeStyle=colors.get(k);const points=[];
      rows.forEach((r,i)=>{const v=r.values[k];if(v)points.push([i,x(i),y(max===min?.5:(v[0]-min)/(max-min))]);});
      ctx.globalAlpha=.48;ctx.beginPath();let prev=-2;
      for(const [i,px,py] of points){if(i===prev+1)ctx.lineTo(px,py);else ctx.moveTo(px,py);prev=i;}ctx.stroke();
      ctx.globalAlpha=1;for(const [i,px,py] of points){ctx.beginPath();ctx.arc(px,py,i===index||points.length<8?4:1.6,0,Math.PI*2);ctx.fill();}
    }
  }
  function redraw(){
    const legend=by("legend");legend.replaceChildren();
    for(const [k,input] of inputs){input.checked=selected.has(k);if(!input.checked)continue;const item=document.createElement("span");item.style.setProperty("--ink",colors.get(k));item.textContent=defs[k].label+(limits[k]?"":" · unmeasured");legend.append(item);}
    details();draw();
  }
  function preset(){const v=by("preset").value;if(v==="Custom")return;selected.clear();for(const k of (v==="Overview"?["agreement","agreement-opening","agreement-middle","Astra Medium-wins"]:keys.filter(k=>v==="All metrics"||defs[k].group===v)))selected.add(k);redraw();}
  by("preset").onchange=preset;by("filter").oninput=options;
  by("version").onchange=e=>{if(e.target.value!==""){index=Number(e.target.value);details();draw();}};
  canvas.onpointerdown=e=>{const w=canvas.clientWidth,x=e.clientX-canvas.getBoundingClientRect().left;
    index=Math.max(0,Math.min(rows.length-1,Math.round((x-pad.left)/(w-pad.left-pad.right)*(rows.length-1))));by("filter").value="";options();};
  new ResizeObserver(draw).observe(canvas);options();preset();
  let etag=res.headers.get("etag"),checking=false;
  setInterval(async()=>{
    if(checking||document.hidden)return;
    checking=true;
    try{
      const url="opai-version-history.json",head=await fetch(url,{method:"HEAD",cache:"no-store"});
      if(!head.ok||head.headers.get("etag")===etag)return;
      const latest=await fetch(url,{cache:"no-store"});if(!latest.ok)return;
      const update=await latest.json(),current=rows[index].sha;
      if(Object.keys(update.metrics).join()!==keys.join()){location.reload();return;}
      rows.splice(0,rows.length,...update.versions);data.exam=update.exam;etag=latest.headers.get("etag");
      for(const k of keys){const vs=rows.flatMap(r=>r.values[k]?[r.values[k][0]]:[]);limits[k]=vs.length?[Math.min(...vs),Math.max(...vs)]:null;}
      index=Math.max(0,rows.findIndex(v=>v.sha===current));summary();options();redraw();
    }catch{/* Keep the last complete chart while the phone reconnects. */}
    finally{checking=false;}
  },60000);
}
main().catch(()=>{by("summary").textContent="Could not load the version history. Refresh to try again.";});
