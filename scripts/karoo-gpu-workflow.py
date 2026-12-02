"""Run the RTX policy experiment locally and sample device-wide telemetry per stage."""

import argparse
from datetime import datetime, timezone
import re
from importlib.util import find_spec
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
import threading
import time

PROJECT = Path(__file__).resolve().parents[1]
ROOT = PROJECT / "runtime/training/karoo-gpu-lab-v1"


def execute(stage, command, env, root):
    print(f"Starting {stage}", flush=True)
    samples = []
    stopped = threading.Event()
    start = time.monotonic()

    def measure():
        while not stopped.is_set():
            try:
                result = subprocess.run(
                    [
                        "nvidia-smi",
                        "--id=0",
                        "--query-gpu=utilization.gpu,memory.used,memory.total,clocks.sm,power.draw",
                        "--format=csv,noheader,nounits",
                    ],
                    capture_output=True,
                    text=True,
                    check=True,
                    timeout=5,
                )
                samples.append(
                    [
                        time.monotonic() - start,
                        *map(float, result.stdout.strip().split(",")),
                    ]
                )
            except (OSError, ValueError, subprocess.SubprocessError):
                pass
            stopped.wait(1)

    sampler = threading.Thread(target=measure, daemon=True)
    sampler.start()
    try:
        subprocess.run(command, cwd=PROJECT, env=env, check=True)
    finally:
        stopped.set()
        sampler.join()
        summary = {"seconds": time.monotonic() - start, "count": len(samples)}
        if samples:
            summary.update(
                meanGPU=statistics.mean(row[1] for row in samples),
                peakGPU=max(row[1] for row in samples),
                peakDeviceMiB=max(row[2] for row in samples),
                deviceMiB=samples[-1][3],
                averageSMClockMHz=statistics.mean(row[4] for row in samples),
                averageWatts=statistics.mean(row[5] for row in samples),
            )
        (root / (stage + "-telemetry.json")).write_text(
            json.dumps({"summary": summary, "samples": samples})
        )
        print(stage, summary, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--run-id",
        default=None,
        help="Unique deal namespace; use v1 to reproduce the original exam",
    )
    parser.add_argument(
        "stages", nargs="*", help="Defaults to bench dataset train arena verify report"
    )
    parser.add_argument(
        "--seconds",
        type=int,
        default=30,
        help="Optimizer time per candidate on one GPU",
    )
    args = parser.parse_args()
    python = os.getenv("OPAI_EVAL_PYTHON")
    if not python and not find_spec("torch") and os.name == "nt":
        installed = Path("D:/Programs/Miniconda3/python.exe")
        if installed.is_file():
            python = str(installed)
    if python and Path(python).resolve() != Path(sys.executable).resolve():
        raise SystemExit(
            subprocess.call([python, str(Path(__file__).resolve()), *sys.argv[1:]])
        )
    from filelock import FileLock

    if args.seconds < 1:
        parser.error("--seconds must be positive")
    run_id = args.run_id or datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,60}", run_id):
        parser.error("Use letters, digits, underscores or hyphens in --run-id")
    root = ROOT if run_id == "v1" else ROOT.with_name("karoo-gpu-lab-" + run_id)
    root.mkdir(parents=True, exist_ok=True)
    env = {**os.environ, "OPAI_EVAL_PYTHON": sys.executable, "PYTHONUNBUFFERED": "1"}
    env.update(OPAI_GPU_WORK=str(root), OPAI_GPU_EXAM_ID=run_id)
    if run_id != "v1":
        env.update(
            OPAI_GPU_REPORT=str(root / "evidence"),
            OPAI_GPU_WEB=str(
                PROJECT / "public/benchmark-tables" / ("karoo-gpu-lab-" + run_id)
            ),
        )
    stages = args.stages or ["bench", "dataset", "train", "arena", "verify", "report"]
    commands = {
        s: ["node", "scripts/karoo-gpu-arena.mjs", s]
        for s in ["bench", "dataset", "arena", "verify"]
    }
    commands["train"] = [
        sys.executable,
        "scripts/karoo-gpu-lab.py",
        "train",
        str(args.seconds),
    ]
    commands["report"] = [sys.executable, "scripts/report-karoo-gpu-lab.py"]
    if any(s not in commands for s in stages):
        parser.error("Unknown experiment stage")
    with FileLock(str(root / "workflow.lock"), timeout=0):
        for stage in stages:
            execute(stage, commands[stage], env, root)


if __name__ == "__main__":
    main()
