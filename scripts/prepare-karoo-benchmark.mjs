import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdirSync, readFileSync, writeFileSync, existsSync} from "node:fs";
import {join} from "node:path";
import {readDeck} from "../deck-box.mjs";
import {catalogDeck, coverage} from "../catalog-game.mjs";
import {loadNeuralPolicy} from "../neural-controller.mjs";
import {externalAuditDeals} from "./neural-game-archives.mjs";

const read = file => JSON.parse(readFileSync(file));
const prefix = "karoo-mirror-20261201";
const deck = read("public/preloaded-decks.json").find(d => d.name === "Karoo" && d.leader === "OP18-001");
const cards = read("data/cards.json");
const parsed = catalogDeck(readDeck(deck.text, cards, read("data/oppp-print-codes.json"), new Set(Object.keys(cards))));
assert.deepEqual(coverage([parsed.leader, ...Object.keys(parsed.cards)]).filter(c => c.errors.length), []);
const prior = read("data/training/deepseek-flash-30-20261201/schedule.json");
const parent = loadNeuralPolicy(prior.neuralCheckpoint);
assert.equal(parent.sha256, prior.policySha256);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const engine = readFileSync("data/local-action-policy.json");
const shared = "data/training/" + prefix;
mkdirSync(shared, {recursive: true});
function immutable(file, data) {
  const raw = JSON.stringify(data, null, 2) + "\n";
  if (existsSync(file)) assert.equal(readFileSync(file,"utf8").replace(/\r\n/g,"\n"), raw, "Refusing to replace a frozen manifest");
  else writeFileSync(file,raw,{flag:"wx"});
}
const brief = join(shared, "matchup-plans.json");
immutable(brief, {"OP18-001": {
  opening: "Develop Vivi and low-cost Animal/Alabasta attackers that can immediately attack. Keep enough counter in hand to answer the mirror’s return attacks.",
  winCondition: "Sequence Vivi and the leader aura before attacking. Check the attacking Karoo’s actual power for Banish and Unblockable thresholds. Compare extra leader attacks with the value of clearing an opposing Vivi. Duck Troops can exchange itself for another Karoo from hand from nine DON!!.",
  defense: "Track counter thresholds, Vivi’s defensive power and Blocker, and the once-per-turn Alabasta K.O. draw. Trashing a Duck Troops for its cost is not a K.O.",
  source: "https://en.onepiece-cardgame.com/cardlist/?series=569118"
}});
const seeds = Array.from({length:30}, (_,i)=>prefix+"/deal-"+String(i+1).padStart(2,"0"));
const deals = seeds.slice(0,15).map(seed=>({seed,leader:deck.leader}));
const audit = [...externalAuditDeals(deals)];
const astraSeeds = [audit[0], ...seeds.slice(0,15).filter(s=>!audit.includes(s)).slice(0,4)];
const arms = [
 ["deepseek",30,"openrouter",prior.model,"DeepSeek Flash","low"],
 ["astra",10,"codex","gpt-6.2-astra","Astra","medium"],
 ["engine",30,"local","localopaienginev0","OPAI Engine","default"],
 ["self",30,"local","localopaimodelv0","Model B","greedy"]
];
for (const [arm,count,provider,model,opponentName,reasoning] of arms) {
  const folder=join("data/training",prefix+"-"+arm);
  mkdirSync(folder,{recursive:true});
  const paired=arm!=="self";
  const selected=arm==="astra"?astraSeeds:seeds;
  const games=Array.from({length:count},(_,i)=>{
    const j=paired?i%(count/2):i;
    const swap=paired && i>=count/2;
    const opponentSeat=Boolean(j%2)!==swap?"p1":"p2";
    return {seed:selected[j],leader:deck.leader,opponentSeat};
  });
  immutable(join(folder,"schedule.json"),{experiment:prefix,arm,gameCount:count,provider,model,reasoning,opponentName,
    version:prior.version,neuralCheckpoint:prior.neuralCheckpoint,policySha256:parent.sha256,checkpointRound:prior.checkpointRound,
    engineVersion:JSON.parse(engine).version,engineSha256:digest(engine),first:"p1",identicalOrder:true,paired,optionsVersion:4,
    auditSeeds:audit,briefingSource:brief.replaceAll("\\","/"),briefingSha256:digest(readFileSync(brief,"utf8").replace(/\r\n/g,"\n")),
    decks:games.map(()=>({name:deck.name,leader:deck.leader,text:deck.text})),games});
}
console.log("Karoo checked: 50 main-deck cards, 4 frozen manifests, 100 games.");
