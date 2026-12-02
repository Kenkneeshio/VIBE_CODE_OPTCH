import {createMoveFeedback} from "./move-feedback.mjs";
import {fieldCard} from "./card-status.mjs";
const byId=id=>document.getElementById(id);
const feedback=createMoveFeedback(byId("preview"),byId("sound"),byId("volume"));
const sampleCard = { cardNumber: "OP01-012", name: "Sai", kind: "CHARACTER", printedCost: 2, printedPower: 4000 };
const samples = {
  printed: { cost: 2, power: 4000, rested: false, don: 0,
    note: "Sai is active with his printed stats and no attached DON!!." },
  attached: { cost: 2, power: 6000, rested: false, don: 2,
    note: "During your turn, two attached DON!! add 2,000 power to Sai." },
  opponent: { cost: 0, power: 2000, rested: true, don: 2,
    statuses: [{ effects: ["MODIFY_COST -2"], source: "Tsuru", duration: "THIS_TURN" },
      { effects: ["MODIFY_POWER -2000"], source: "Otama", duration: "THIS_TURN" }],
    note: "Sai attacked last turn. His two DON!! stay attached. This turn, the opposing Tsuru lowers his cost and Otama lowers his power." },
};
function renderSample(key) {
  const sample = samples[key];
  byId("sample-card").replaceChildren(fieldCard({ ...sampleCard, ...sample }, "Character", { thumbnail: true }));
  byId("sample-note").textContent = sample.note;
  for (const button of document.querySelectorAll("[data-sample]")) button.setAttribute("aria-pressed", String(button.dataset.sample === key));
}
for (const button of document.querySelectorAll("[data-sample]")) {
  button.addEventListener("click", () => renderSample(button.dataset.sample));
}
renderSample("opponent");
const groups={
  "Match setup":{ready:"Ready",coin:"Coin flip",rps:"Lock a throw",rock:"Rock",paper:"Paper",scissors:"Scissors",first:"Choose first player",deal:"Deal",keep:"Keep hand",mulligan:"Mulligan"},
  "Turns & resources":{turn:"Change turn",refresh:"Refresh",draw:"Draw",shuffle:"Shuffle",don:"Gain DON!!",attach:"Attach DON!!",pass:"Pass priority"},
  "Field & effects":{play:"Play Character",stage:"Play Stage",event:"Play Event",effect:"Activate effect",choose:"Select target",reveal:"Reveal",search:"Search deck",return:"Return card",trash:"Trash",rest:"Rest",active:"Set active",power:"Modify power"},
  "Battle & result":{attack:"Attack",block:"Block",counter:"Counter",damage:"Battle damage",life:"Change Life",trigger:"Use Trigger",ko:"K.O.",forfeit:"Concede",victory:"Match result"},
};
for(const [group,items] of Object.entries(groups)){
  const section=document.createElement("section"), heading=document.createElement("h2"), buttons=document.createElement("div");
  heading.textContent=group;buttons.className="choices";
  for(const [family,label] of Object.entries(items)){
    const button=document.createElement("button"),icon=document.createElement("span");
    icon.className="move-cue-glyph";icon.dataset.family=family;icon.setAttribute("aria-hidden","true");
    button.append(icon,document.createTextNode(label));button.type="button";
    button.onclick=()=>{feedback.clear();feedback.enqueue([{family,label}]);};buttons.append(button);
  }
  section.append(heading,buttons);byId("groups").append(section);
}
