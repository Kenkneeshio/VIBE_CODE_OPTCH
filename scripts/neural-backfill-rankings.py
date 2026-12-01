"""Rebuild per-round card-use counts from full archived game commands."""
import concurrent.futures
import json
from pathlib import Path
import subprocess
import sys

def rebuild(folder):
    output = folder/"games.jsonl.rankings.json"
    if output.exists():
        return
    with (folder/"games.jsonl").open("rb") as stream, subprocess.Popen(
        ["node","scripts/neural-backfill-rankings.mjs",folder.parent/"decks.json",folder],
        stdin=subprocess.PIPE) as worker:
        with worker.stdin:
            for line in stream:
                marker = line.find(b'"replay":{')
                if marker >= 0:
                    replay, _ = json.JSONDecoder().raw_decode(line[marker+len(b'"replay":'):].decode())
                    worker.stdin.write(json.dumps(replay,separators=(",",":")).encode()+b"\n")
        if worker.wait():
            raise RuntimeError("Replay failed in "+str(folder))

if __name__ == "__main__":
    root = Path(sys.argv[1])
    status = json.loads((root/"status.json").read_bytes())
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(rebuild,[root/("r%03d"%row["round"]) for row in status["rounds"]]))
