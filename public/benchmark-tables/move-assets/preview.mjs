import {sampleCard,samples} from "./sample-card.mjs";
import {groups} from "./move-groups.mjs";
import {createMoveFeedback} from "./move-feedback.mjs";
import {fieldCard} from "./card-status.mjs";
const byId=id=>document.getElementById(id);
const feedback=createMoveFeedback(byId("preview"),byId("sound"),byId("volume"));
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
