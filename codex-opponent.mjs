import { askDesktop } from "./codex-app-server.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";


export const codexModels = ["gpt-6.2-astra", "gpt-6-astra"];

let pending = 0;
async function ask(model, prompt, research = false) {
  if (!process.env.GAME_CODEX_BIN || !codexModels.includes(model))
    throw Error("Codex opponents are unavailable on this server.");
  if (pending >= 2) throw Error("Both Codex seats are thinking. Retry this move.");
  pending++;
  let dir;
  try {
    dir = await mkdtemp(join(tmpdir(), "op-sim-"));
    return await askDesktop(process.env.GAME_CODEX_BIN,model,prompt,dir,research);
  } finally {
    pending--;
    if (dir) await rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}

export async function chooseCodexMove(model, view, briefing) {
    const {log, legalActions, ...board} = view;
    const options = legalActions.map(a => [a.summary, a.command]);
    const prompt = "Play the active seat in the One Piece Card Game. Choose the strongest legal decision. " +
      "Use only the supplied board and options. Return just its zero-based integer index.\n" +
      JSON.stringify({board, options, briefing});
  const answer = await ask(model,prompt);
  if (!/^\d+$/.test(answer) || !legalActions[Number(answer)]) throw Error("Invalid Codex choice.");
  return legalActions[Number(answer)].actionId;
}
export async function prepareCodex(model, context) {
  const plan = await ask(model,context.instructions + " Use live web search. Return a concise plan under 3500 characters with source URLs.\n" + JSON.stringify(context),true);
  if (!plan || !/https?:\/\//i.test(plan)) throw Error("Preparation returned no sources. Retry research.");
  return plan.slice(0,6000);
}
