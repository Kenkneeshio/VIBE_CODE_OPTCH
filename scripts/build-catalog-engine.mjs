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
const out = resolve(".cache/catalog-engine-" + pin + "-v12.mjs");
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
    execFileSync("git", ["apply", "--ignore-space-change", resolve("scripts/counter-recipient.patch")], {cwd:scratch});
    execFileSync("git", ["apply", "--ignore-space-change", resolve("scripts/entered-this-turn.patch")], {cwd:scratch});
    execFileSync("git", ["apply", "--ignore-space-change", resolve("scripts/extra-turn.patch")], {cwd:scratch});
    execFileSync("git", ["apply", "--ignore-space-change", resolve("scripts/play-price.patch")], {cwd:scratch});
    execFileSync("git", ["apply", "--ignore-space-change", resolve("scripts/selected-ko-cost.patch")], {cwd:scratch});
    execFileSync("git", ["apply", "--ignore-space-change", resolve("scripts/battle-participant.patch")], {cwd:scratch});
    execFileSync("git", ["apply", "--ignore-space-change", resolve("scripts/attack-payment.patch")], {cwd:scratch});
    const dir = join(scratch, "workers/game/src");
    const entry =
      [
        ["../../../shared/validators/client-message", "GameActionSchema"],
        ["engine/visibility", "filterPromptOptionsForPlayer"],
        ["engine/modifiers", "getEffectivePower,getEffectiveCost,getEffectiveCostForRead,modifierAppliesToCard,isModifierConditionMet,isCardNegated,hasRemovedKeyword"],
        ["engine/keywords", "hasEffectiveKeyword"],
        ["engine/turn-order", "upcomingTurns"],
        ["engine/counter-value", "getEffectiveCounterValue"],
        ["engine/setup", "prepareDecksAndLeaders"],
        ["engine/schema-registry", "getEffectSchema,validateEffectSchema"],
        ["engine/execution-context", "createDeterministicExecutionContext"],
        ["engine/pregame", "startPregame,advancePregame"],
        ["session/coordinator", "SessionCoordinator"],
        ["session/prompt-lifecycle", "resumePromptLifecycle"],
        ["engine/validation", "validate"],
        ["engine/prohibitions", "checkProhibitions,isProhibitionConditionMet,isProhibitionOverridden,isProhibitedForCard,attackHandPayments"],
      ]
        .map(
          ([file, names]) => "export {" + names + "} from './" + file + ".ts';",
        )
        .join("\n") +
      "\nexport {primeCatalogDefinitions,injectSchemasIntoCardDb} from 'catalog-boot-cache';";
    mkdirSync(resolve(".cache"), { recursive: true });
    const temp = out + "." + process.pid;
    await build({
      stdin: { contents: entry, resolveDir: dir },
      bundle: true,
      format: "esm",
      platform: "node",
      outfile: temp,
      alias: {
        "pinned-optcg-registry": join(dir, "engine/schema-registry.ts"),
        "catalog-boot-cache": resolve("scripts/catalog-schema-cache.mjs"),
      },
      plugins: [
        {
          name: "reuse-validated-catalog",
          setup(bundler) {
            bundler.onResolve(
              { filter: /^\.\/schema-registry\.js$/ },
              (args) => {
                if (resolve(args.importer) === join(dir, "engine/setup.ts"))
                  return { path: resolve("scripts/catalog-schema-cache.mjs") };
              },
            );
          },
        },
      ],
      nodePaths: [resolve("node_modules")],
    });
    renameSync(temp, out);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
