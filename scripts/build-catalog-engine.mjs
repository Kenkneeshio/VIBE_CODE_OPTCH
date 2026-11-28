import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  existsSync,
  mkdtempSync,
  rmSync,
  renameSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
const pin = "a12178c22e9a93ccd4e05727ea241f2ba457249c";
const out = resolve(".cache/catalog-engine-" + pin + "-v4.mjs");
if (!existsSync(out)) {
  const scratch = mkdtempSync(join(tmpdir(), "optcg-build-"));
  try {
    const git = (...args) => execFileSync("git", args, { stdio: "inherit" });
    const repo = join(scratch, "repo");
    git("init", "--bare", "--quiet", repo);
    git(
      "-C",
      repo,
      "fetch",
      "--quiet",
      "--filter=blob:none",
      "--depth=1",
      "https://github.com/corycunanan/optcg-sim.git",
      pin,
    );
    for (const dir of ["shared", "workers/game/src"]) {
      const path = join(scratch, dir),
        tar = join(scratch, "src.tar");
      mkdirSync(path, { recursive: true });
      git(
        "-c",
        "core.autocrlf=false",
        "-C",
        repo,
        "archive",
        "--format=tar",
        "--output=" + tar,
        pin + ":" + dir,
      );
      execFileSync("tar", ["-xf", tar, "-C", path]);
    }
    const dir = join(scratch, "workers/game/src");
    const entry = [
      ["../../../shared/validators/client-message", "GameActionSchema"],
      ["engine/visibility", "filterPromptOptionsForPlayer"],
      ["engine/modifiers", "getEffectivePower,getEffectiveCostForRead"],
      ["engine/counter-value", "getEffectiveCounterValue"],
      ["engine/setup", "prepareDecksAndLeaders"],
      ["engine/schema-registry", "getEffectSchema,validateEffectSchema"],
      ["engine/execution-context", "createDeterministicExecutionContext"],
      ["engine/pregame", "startPregame,advancePregame"],
      ["session/coordinator", "SessionCoordinator"],
      ["session/prompt-lifecycle", "resumePromptLifecycle"],
      ["engine/validation", "validate"],
      ["engine/prohibitions", "checkProhibitions"],
    ]
      .map(
        ([file, names]) => "export {" + names + "} from './" + file + ".ts';",
      )
      .join("\n");
    mkdirSync(resolve(".cache"), { recursive: true });
    const temp = out + "." + process.pid;
    await build({
      stdin: { contents: entry, resolveDir: dir },
      bundle: true,
      format: "esm",
      platform: "node",
      outfile: temp,
      nodePaths: [resolve("node_modules")],
    });
    renameSync(temp, out);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
