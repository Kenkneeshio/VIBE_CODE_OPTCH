import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
const root=new URL("../",import.meta.url);
export const sha256=bytes=>createHash("sha256").update(bytes).digest("hex");
export const menuFingerprint=view=>sha256(JSON.stringify(view.legalActions.map(a=>a.command)));
export function sourceProvenance(){
  const cwd=fileURLToPath(root), git=args=>execFileSync("git",args,{cwd,encoding:"utf8"}).trim();
  const filesHash=files=>sha256(JSON.stringify([...new Set(files)].sort().map(path=>[path,sha256(readFileSync(new URL(path,root)))])));
  const rules="catalog-game.mjs",imports=readFileSync(new URL(rules,root),"utf8");
  const bundle=imports.match(/from "(\.\/.cache\/catalog-engine-[^"]+)"/)?.[1];
  if(!bundle)throw Error("Missing catalog engine build");
  const inputs=git(["ls-files","-co","--exclude-standard","--","*.mjs","scripts/neural-train.py","package-lock.json","data/local-action-policy.json","data/local-defense-policy.json","data/opai-card-strategy.json"]).split(/\r?\n/).filter(Boolean);
  const catalogModules = [...imports.matchAll(/from "\.\/(catalog-[^"]+\.mjs)"/g)].map(match => match[1]);
  const rulesInputs = [bundle,rules,...catalogModules,"buddy-match.mjs","opai-prompt-options.mjs","player-command-rules.mjs","public/deck-destinations.mjs","data/cards.json","data/effect-reviews.json","data/card-errata.json"];
  return {commit:git(["rev-parse","HEAD"]),sourceInputsSha256:filesHash(inputs),rulesMenuSha256:filesHash(rulesInputs),bundle};
}
