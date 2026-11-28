import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { openStore } from "../storage.mjs";

const tables = {
  users: ["id", "email", "salt", "hash"],
  sessions: ["key", "owner", "expires"],
  matches: ["owner", "revision", "state"],
  catalog_matches: ["owner","revision","state"],
  recordings:["id","owner","format","started","initial"],
  recorded_actions:["seq","recording","at_ms","event"],
  saved_decks: ["id", "owner", "name", "list", "revision", "folder"],
  login_attempts: ["key", "hits", "expires"],
};

export async function migrate(sourcePath, url) {
  if (!sourcePath || !url)
    throw Error("Set DATABASE_URL and provide the source SQLite path.");
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  let target;
  try {
    source.exec("BEGIN");
    target = await openStore({ url });
    return await target.transaction(async (tx) => {
      await tx.all(
        "LOCK TABLE " +
          Object.keys(tables).join(",") +
          " IN ACCESS EXCLUSIVE MODE",
      );
      const counts = {};
      for (const [table, columns] of Object.entries(tables)) {
        if (await tx.one("SELECT 1 FROM " + table + " LIMIT 1"))
          throw Error("Destination must be empty.");
        const exists = source
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
          .get(table);
        if (!exists && ["login_attempts", "saved_decks","catalog_matches","recordings","recorded_actions"].includes(table))
          continue;
        const fields = table === "saved_decks" && !source.prepare("PRAGMA table_info(saved_decks)").all().some(c => c.name === "folder")
          ? columns.map(c => c === "folder" ? "'' AS folder" : c) : columns;
        const rows = source
          .prepare("SELECT " + fields.join(",") + " FROM " + table)
          .iterate();
        const tuple = "(" + columns.map(() => "?").join(",") + ")";
        let batch = [];
        const insert = async () => {
          await tx.all(
            "INSERT INTO " +
              table +
              "(" +
              columns.join(",") +
              ") VALUES " +
              batch.map(() => tuple).join(","),
            ...batch.flat(),
          );
          batch = [];
        };
        counts[table] = 0;
        for (const row of rows) {
          batch.push(columns.map((col) => row[col]));
          counts[table]++;
          if (batch.length === 100) await insert();
        }
        if (batch.length) await insert();
        if (["users","saved_decks","recorded_actions"].includes(table)) {
          const key=columns[0];
          const max =
            source.prepare("SELECT MAX("+key+") AS id FROM " + table).get().id || 0;
          const hasSequence = source
            .prepare("SELECT 1 FROM sqlite_master WHERE name='sqlite_sequence'")
            .get();
          const seq =
            (hasSequence &&
              source
                .prepare("SELECT seq FROM sqlite_sequence WHERE name=?")
                .get(table)?.seq) ||
            0;
          const next = Math.max(max, seq) + 1;
          if (!Number.isSafeInteger(next) || next > 2147483647)
            throw Error("ID exceeds PostgreSQL integer range.");
          await tx.all(
            "ALTER TABLE " + table + " ALTER COLUMN "+key+" RESTART WITH " + next,
          );
        }
      }
      return counts;
    });
  } finally {
    source.close();
    await target?.close();
  }
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(await migrate(process.argv[2], process.env.DATABASE_URL));
  } catch (error) {
    console.error("Migration failed", error.message);
    process.exitCode = 1;
  }
}
