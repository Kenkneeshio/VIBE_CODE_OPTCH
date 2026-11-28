const text = (tag, value) => Object.assign(document.createElement(tag), {textContent:value});
const words = value => String(value || "").toLowerCase().replaceAll("_"," ");
export function fieldCard(c, role) {
  const figure=document.createElement("figure"), face=document.createElement("div");
  figure.className="field-card"; face.className="field-face";
  const img=new Image(); img.src="/art/"+c.cardNumber+".webp"; img.alt=c.name; face.append(img);
  for(const [label,base,now] of [["Cost",c.printedCost,c.cost],["Power",c.printedPower,c.power]]) {
    if(base==null) continue;
    const badge=text("b",String(now)); badge.className="field-stat "+label.toLowerCase();
    badge.title=label+" "+now+" (printed "+base+")";
    badge.setAttribute("aria-label",badge.title);
    if(now!==base) { badge.classList.add(now>base?"increase":"decrease");badge.append(text("small",(now>base?"+":"")+(now-base))); }
    face.append(badge);
  }
  const caption=text("figcaption",role+" · "+c.name);
  const state=text("span",(c.rested?"Rested":"Active")+(c.don?" · DON!! ×"+c.don:""));
  state.className=c.rested?"rested":"active";caption.append(state);
  for(const s of c.statuses || []) {
    const line=text("span",s.effects.map(words).join(", ")+(s.source?" from "+s.source:"")+(s.duration?" · "+words(s.duration):""));
    line.className="effect-status";caption.append(line);
  }
  const rules=document.createElement("details");
  rules.append(text("summary","Card text"),text("p",[c.cardNumber,c.effect,c.trigger].filter(Boolean).join(" · ")));
  figure.append(face,caption,rules);return figure;
}
let audio;
export function enableAudio() {
  audio ??= new AudioContext();
  return audio.resume();
}
// Original synthesized cues: ringing transponder, metallic flip, impact and card deal.
export function playCue(cue) {
  if(audio?.state!=="running") return;
  const tones=cue==="coin"?[1550,2090,2630]:cue==="attack"?[170,82,43]:cue==="call"?[490,650,490,650]:[680,410];
  tones.forEach((hz,i)=>{
    const osc=audio.createOscillator(),gain=audio.createGain(),t=audio.currentTime+i*.065;
    osc.type=cue==="attack"?"sawtooth":"sine";osc.frequency.setValueAtTime(hz,t);
    gain.gain.setValueAtTime(.0001,t);gain.gain.exponentialRampToValueAtTime(.065,t+.009);
    gain.gain.exponentialRampToValueAtTime(.0001,t+.12);osc.connect(gain).connect(audio.destination);osc.start(t);osc.stop(t+.13);
  });
}
