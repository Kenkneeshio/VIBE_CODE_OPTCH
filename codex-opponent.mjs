import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";

export const codexModels = ["gpt-6.2-astra", "gpt-6-astra"];
const run = promisify(execFile);
let pending = 0;
async function ask(model, prompt, research = false) {
  if (!process.env.GAME_CODEX_BIN || !codexModels.includes(model))
    throw Error("Codex opponents are unavailable on this server.");
  if (pending >= 2) throw Error("Both Codex seats are thinking. Retry this move.");
  pending++;
  let dir;
  try {
    dir = await mkdtemp(join(tmpdir(), "op-sim-"));
    const output = join(dir, "decision.txt");
    const job = run(process.env.GAME_CODEX_BIN, ["exec","--ephemeral","--ignore-user-config",
      "--skip-git-repo-check","--sandbox","read-only","--disable","shell_tool",
      "-c",research ? 'web_search="live"' : 'web_search="disabled"',"-m",model,"-c",'model_reasoning_effort="low"',"-o",output,"-"],
      {cwd:dir,timeout:research ? 180000 : 90000,maxBuffer:4*1024*1024,windowsHide:true});
    job.child.stdin.on("error", () => {});
    job.child.stdin.end(prompt);
    try { await job; }
    catch (e) {
      if (/model_not_found|not_in_accessible_catalog/.test(e.stderr || ""))
        throw Error("Your Codex login cannot use this model. Select another opponent and retry.");
      throw Error("Codex could not finish this decision. Retry to continue your saved match.");
    }
    return (await readFile(output, "utf8")).trim();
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
