"""Run or attach to the frozen 30-game benchmark and publish a read-only LAN scoreboard."""
import json
import os
import shutil
import re
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import psutil
from filelock import FileLock
from neural_publication import publish_bytes

SERIES = "deepseek-flash-30-20261201"
CACHE = Path(".cache") / SERIES
ARCHIVE = Path("data/training") / SERIES
LIVE = Path("public/deepseek-live.json")


def load(path):
    return json.loads(path.read_bytes())


def worker_active():
    for proc in psutil.process_iter(["name", "cmdline"], ad_value=None):
        args = proc.info["cmdline"] or []
        if (proc.info["name"] or "").lower() in ("node", "node.exe") and SERIES in args:
            if any(arg.replace("\\", "/").endswith("scripts/random-rematch.mjs") for arg in args):
                return True
    return False


def observers():
    for executable, script, options in [
        ("node","scripts/benchmark-spectator.mjs",[SERIES]),
        (sys.executable,"scripts/learn-external-series.py",["--follow"]),
    ]:
        if any(script in [arg.replace(chr(92),"/") for arg in (p.info["cmdline"] or [])]
               for p in psutil.process_iter(["cmdline"], ad_value=None)):
            continue
        with (CACHE/(Path(script).stem+".log")).open("ab") as log:
            subprocess.Popen([executable,script,*options],stdout=log,stderr=log,
                             creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))


def ensure_session_worker():
    if not (CACHE/"spool.enabled").exists():
        return
    directory=Path(os.environ["PUBLIC"])/"Documents/OPAI-Benchmark/requests"
    pulse=directory/"online.json"
    if pulse.exists() and time.time()-pulse.stat().st_mtime<15:
        return
    # Avoid starting a second transport while the managed session is initializing.
    if any(any(a.replace(chr(92),"/").endswith("/openclaw-session-worker.ps1") for a in (p.info["cmdline"] or []))
           for p in psutil.process_iter(["cmdline"],ad_value=None)):
        return
    shell=shutil.which("pwsh") or shutil.which("powershell")
    with (CACHE/"gateway-worker.log").open("ab") as log:
        subprocess.Popen([shell,"-NoProfile","-File","scripts/openclaw-session-worker.ps1"],stdout=log,stderr=log,
                         creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    for _ in range(30):
        if pulse.exists() and time.time()-pulse.stat().st_mtime<10:return
        time.sleep(.5)
    raise RuntimeError("Managed benchmark gateway worker did not start")


def main():
    schedule = load(ARCHIVE / "schedule.json")
    assert schedule["provider"] == "openrouter" and schedule["gameCount"] == 30
    CACHE.mkdir(parents=True, exist_ok=True)
    with FileLock(str(CACHE / "supervisor.lock"), timeout=0):
        observers()
        monitor(schedule)


def monitor(schedule):
    retries = 0
    while True:
        finished = (ARCHIVE / "results.json").is_file()
        running = worker_active()
        if not finished:ensure_session_worker()
        error_file = CACHE / "errors.log"
        error = error_file.read_text(encoding="utf8", errors="replace")[-4000:] if error_file.exists() else ""
        phase = "Verified" if finished else "Playing" if running else "Paused"
        if not finished and not running:
            recoverable = not error.strip() or re.search(r"transport failed \((timeout|launcher|unavailable|session host|not ready)\)|\((429|502|503|504|timeout|rate-limit|unavailable)\)", error)
            if recoverable and retries < 3:
                retries += 1
                (CACHE / "running.lock").unlink(missing_ok=True)
                with (CACHE / "match.log").open("ab") as out, error_file.open("wb") as err:
                    subprocess.Popen(["node", "scripts/random-rematch.mjs", SERIES], stdout=out, stderr=err,
                                     creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                phase = "Starting"
        status = CACHE / "status.json"
        games = load(status) if status.exists() else []
        receipt = CACHE / "provider-calls.jsonl"
        calls = []
        if receipt.exists():
            for line in receipt.read_bytes().splitlines(keepends=True):
                if line.endswith(b"\n"):
                    calls.append(json.loads(line))
        billed = [c["cost"] for c in calls if c.get("costSource") == "provider-billed" and c.get("cost") is not None]
        state = {"updated": datetime.now(timezone.utc).isoformat(), "state": phase, "checkpoint": schedule["checkpointRound"],
                 "model": schedule["model"], "gameCount": schedule["gameCount"], "games": games,
                 "providerDecisionsReturned": sum(c.get("model") == schedule["model"] for c in calls),
                 "billedUSD": round(sum(billed), 6), "billedReceipts": len(billed)}
        publish_bytes(LIVE, json.dumps(state).encode())
        if finished:
            subprocess.run(["node", "scripts/verify-neural-astra.mjs", SERIES], stdout=subprocess.DEVNULL, check=True)
            subprocess.run(["node", "scripts/neural-game-corpus.mjs"], check=True)
            if receipt.exists():
                publish_bytes(ARCHIVE / "provider-calls.jsonl", receipt.read_bytes())
            return
        if phase == "Paused":
            return
        time.sleep(5)


if __name__ == "__main__":
    main()
