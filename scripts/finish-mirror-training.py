"""Export the fixed 30 games and evaluate one frozen policy entirely offline."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import time

cache = Path(".cache/astra-mirror-30")
def node(script, *args):
    return subprocess.check_output(["node", "scripts/" + script, *args], text=True)
def read(path):
    return json.loads(path.read_text(encoding="utf-8"))
def write(path, data):
    path.write_text(json.dumps(data, separators=(",", ":")) + "\n", encoding="utf-8")

def main():
    while True:
        scores = read(cache / "results.json")
        if len([g for g in scores["games"] if g["winner"]]) == 30 and not (cache / "running.lock").exists():
            break
        if not (cache / "running.lock").exists():
            raise RuntimeError("Batch stopped before all games completed")
        time.sleep(10)
    print(node("export-mirror-training.mjs"), flush=True)
    print(node("fit-mirror-ranker.mjs"), flush=True)
    node("fit-mirror-don.mjs")
    path = cache / "ranker.json"
    candidate = {"weights": read(path), "don": read(cache / "don-policy.json"), "defense": read(cache / "defense.json")}
    write(path, candidate)
    def shard(args):
        split, offset = args
        return json.loads(node("check-mirror-ranker.mjs", str(offset), "5", split))
    splits = ["final-holdout-" + str(i) for i in range(3)]
    jobs = [(split, offset) for split in splits for offset in range(5)]
    with ThreadPoolExecutor(max_workers=5) as pool:
        rows = [dict(row, split=split) for (split, _), group in zip(jobs, pool.map(shard, jobs)) for row in group]
    totals = {key: sum(row[key] for row in rows) for key in ["wins", "losses", "stalls"]}
    # Paired seeds. Gate on aggregate strength and consistency across seed sets.
    approved = totals["wins"] >= 330 and not totals["stalls"] and all(
        sum(row["wins"] for row in rows if row["split"] == split) > 100 for split in splits)
    write(Path("data/training/astra-mirror-holdout.json"), dict(**totals, approved=approved, rows=rows))
    if approved:
        from datetime import date
        output = Path("data/local-action-policy.json")
        previous = read(output) or {}
        prefix = date.today().isoformat() + "+#"
        version = previous.get("version", "")
        if {k:v for k,v in previous.items() if k != "version"} != candidate or not version:
            number = int(version[len(prefix):]) + 1 if version.startswith(prefix) else 1
            write(output, dict(candidate, version=prefix + str(number)))
    print(totals, "approved", approved, flush=True)

if __name__ == "__main__":
    main()
