import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
const run = promisify(execFile);
const [duels, teams] = await Promise.all(
  ["check-catalog-matches.mjs", "check-team-matches.mjs"].map(async (file) => {
    const path = fileURLToPath(new URL(file, import.meta.url));
    return JSON.parse((await run(process.execPath, [path, "--json"])).stdout);
  }),
);
await writeFile(
  new URL("../public/format-results.json", import.meta.url),
  JSON.stringify({ duels, teams }, null, 2) + "\n",
);
console.log(
  `Saved records for ${Object.keys(duels.records).length} decks, ${duels.games} duels and ${teams.rounds} team rounds (${teams.duels} tables).`,
);
