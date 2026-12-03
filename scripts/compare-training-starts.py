"""Compare a replay-trained policy and fresh weights on the same local tournament schedule."""
import argparse
from datetime import datetime
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import random
import shutil
import subprocess
import sys
import time

from filelock import FileLock
from neural_publication import publish_bytes


def read(path):
    return json.loads(path.read_bytes())


def save(path, value):
    if not publish_bytes(path, json.dumps(value, indent=2).encode()):
        raise OSError(f"Could not save {path}")


def fresh(model, seed):
    rng = random.Random(seed)
    result = {key: model[key] for key in ("format", "model", "encoderVersion", "mean", "scale", "seed")}
    result.update(epoch=0, initializationSeed=seed, objective="random_initialization", layers=[])
    for layer in model["layers"]:
        width, units = len(layer["weight"][0]), len(layer["bias"])
        bound = math.sqrt(6 / (width + units))
        result["layers"].append({"weight": [[rng.uniform(-bound, bound) for _ in range(width)]
                                           for _ in range(units)], "bias": [0.] * units})
    return result


def command(args, log, env=None):
    with log.open("ab") as out:
        subprocess.run(list(map(str, args)), stdout=out, stderr=subprocess.STDOUT, check=True, env=env)


def run(root, setup, seconds, workers):
    root.mkdir(parents=True, exist_ok=True)
    with FileLock(str(root/"experiment.lock"), timeout=0):
        cfg = root/"experiment.json"
        if not cfg.exists():
            warm = gzip.decompress(Path("data/training/astra-gap-20261202-v1/challenger.json.gz").read_bytes())
            (root/"warm.json").write_bytes(warm)
            save(root/"scratch.json", fresh(json.loads(warm), 20261202))
            for f in ("decks.json", "value.json"):
                shutil.copyfile(setup/f, root/f)
            save(cfg, dict(secondsPerArm=seconds, workers=workers, schedule=root.name,
                           created=time.time(), startedLocal=datetime.now().isoformat(),
                           warmSha=hashlib.sha256(warm).hexdigest(), scratchSha=hashlib.sha256((root/"scratch.json").read_bytes()).hexdigest(),
                           deckPoolSha=hashlib.sha256((root/"decks.json").read_bytes()).hexdigest(),
                           valuePrior=read(root/"value.json").get("datasetVersion"), newPaidCalls=0))
        config=read(cfg)
        assert config["secondsPerArm"]==seconds and config["workers"]==workers
        for arm in ("warm","scratch"):
            assert hashlib.sha256((root/(arm+".json")).read_bytes()).hexdigest()==config[arm+"Sha"]
        runs={arm:root/arm/root.name for arm in ("warm","scratch")}
        def stage(name, **details):
            save(root/"progress.json", dict(stage=name, updated=time.time(), **details))
            print(name, details, flush=True)
        try:
            for arm, folder in runs.items():
                folder.mkdir(parents=True, exist_ok=True)
                if not (folder/"decks.json").exists():shutil.copyfile(root/"decks.json",folder/"decks.json")
                assert hashlib.sha256((folder/"decks.json").read_bytes()).hexdigest()==config["deckPoolSha"]
                path=folder/"status.json"
                state=read(path) if path.exists() else {}
                if state.get("candidate") and state.get("holdoutGames"):continue
                stage("training",arm=arm,folder=str(folder))
                args=[sys.executable,"scripts/neural-catalog-hour.py",folder,"--seconds",seconds,
                      "--workers",workers,"--games",192,"--pairs",48,"--format","tournament","--whole-tournaments",
                      "--all-cards","--scoring","adaptive","--full-duration","--no-publish","--defer-posttraining",
                      "--initial-model",root/(arm+".json"),"--shared-value-report",root/"value.json"]
                if state:args.append("--resume")
                command(args,folder/"trainer.log")
            # The first direct exam freezes both primary policies before any replay fitting.
            states={arm:read(folder/"status.json") for arm,folder in runs.items()}
            candidates={arm:runs[arm]/s["candidate"]/"model.json" for arm,s in states.items()}
            def duel(name, policies):
                target=root/name
                target.mkdir(exist_ok=True)
                for arm,filename in (("warm","challenger.json"),("scratch","baseline.json")):
                    data=policies[arm].read_bytes()
                    if (target/filename).exists() and (target/filename).read_bytes()!=data:
                        raise ValueError("Exam inputs changed")
                    (target/filename).write_bytes(data)
                if not (target/"arena.json").exists():
                    command(["node","scripts/karoo-counterfactual.mjs","arena"],target/"exam.log",
                            dict(os.environ,OPAI_CF_WORK=str(target),OPAI_CF_EXAM_SEED=root.name+"-"+name))
                return read(target/"arena.json")
            stage("head-to-head")
            rows=duel("raw-exam",candidates)
            import runpy
            assess=runpy.run_path("scripts/astra-gap-workflow.py")["assess"]
            raw=assess(rows)
            replay={}
            for arm,folder in runs.items():
                stage("replay-gate",arm=arm)
                out=folder/"astra-gap"
                command([sys.executable,"scripts/astra-gap-workflow.py","--work",out,"--model",candidates[arm]],folder/"replay.log")
                replay[arm]=read(out/"promotion.json")
                if (out/"challenger.json").exists():
                    candidates[arm]=out/"challenger.json"
            stage("post-replay-head-to-head")
            final=assess(duel("replay-exam",candidates))
            save(root/"results.json",dict(raw=raw,afterReplay=final,promotionGates=replay,
                 training={arm:{k:s.get(k) for k in ("games","decisions","distinctDecks","latest","candidate","candidateWins","holdoutGames","hardware")}
                           for arm,s in states.items()},newPaidCalls=0))
            stage("finished")
        except Exception as error:
            stage("interrupted",error=str(error))
            raise


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root",type=Path)
    parser.add_argument("--setup",type=Path,required=True)
    parser.add_argument("--seconds-per-arm",type=int,default=3600)
    parser.add_argument("--workers",type=int,default=12)
    args=parser.parse_args()
    run(args.root.resolve(),args.setup.resolve(),args.seconds_per_arm,args.workers)
