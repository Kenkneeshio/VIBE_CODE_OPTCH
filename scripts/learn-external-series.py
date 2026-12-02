"""Distill a completed external series locally and report its candidate on separate teacher exams."""
import argparse
import gzip
import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path
from filelock import FileLock
from neural_publication import publish_bytes

ROOT=Path(__file__).resolve().parents[1]
SERIES="deepseek-flash-30-20261201"
BASE=ROOT/"data/training"/SERIES
OUT=ROOT/"runtime/training"/(SERIES+"-distill")
FEED=ROOT/"public/deepseek-training.json"


def read(p):
    return json.loads(p.read_bytes())


def publish(data):
    if not publish_bytes(FEED,json.dumps(data).encode()):
        raise OSError("Could not publish training status")


def run(*args):
    with (OUT/"training.log").open("ab") as log:
        subprocess.run([str(x) for x in args],cwd=ROOT,stdout=log,stderr=log,check=True)


def main(follow):
    OUT.mkdir(parents=True,exist_ok=True)
    with FileLock(str(OUT/"trainer.lock"),timeout=0):
        summary=BASE/"results.json"
        last_count=None
        while not summary.exists():
            n=len(list(BASE.glob("game-*.result.json")))
            if n!=last_count:
                publish({"phase":"Collecting verified replays","verifiedGames":n,"total":30})
                if n:
                    run("node","scripts/neural-game-corpus.mjs")
                    run(sys.executable,"scripts/plot-astra-progress.py")
                last_count=n
            if not follow:return
            time.sleep(10)
        results=read(summary)
        assert len(results["games"])==30 and results["opponent"]=="deepseek/deepseek-v4.1-flash-1017"
        spec=read(BASE/"schedule.json")
        run("node","scripts/verify-neural-astra.mjs",SERIES)
        run("node","scripts/neural-game-corpus.mjs")
        parent=ROOT/spec["neuralCheckpoint"]
        raw=parent.read_bytes() if parent.exists() else gzip.decompress(Path(str(parent)+".gz").read_bytes())
        assert hashlib.sha256(raw).hexdigest()==spec["policySha256"]
        baseline=OUT/"baseline.json";baseline.write_bytes(raw)
        # Assemble all three files in a staging directory before marking a training set ready.
        capture=OUT/"capture.json"
        if not (OUT/"capture-ready").exists():
            import tempfile
            with tempfile.TemporaryDirectory(dir=OUT) as stage:
                staged=Path(stage)/"capture.json"
                run("node","scripts/neural-catalog-lessons.mjs",staged)
                for suffix in ("",".audit",".deepseek-audit"):
                    Path(str(staged)+suffix).replace(Path(str(capture)+suffix))
            (OUT/"capture-ready").touch()
        fit=read(capture)["sources"];audit=read(Path(str(capture)+".deepseek-audit"))["sources"]
        new_fit=[s for s in fit if s["archive"].startswith(SERIES+"/")]
        new_audit=[s for s in audit if s["archive"].startswith(SERIES+"/")]
        assert len(new_fit)==24 and len(new_audit)==6
        assert not {s["group"] for s in new_fit}&{s["group"] for s in new_audit}
        status={"verifiedGames":30,"total":30,"fitGames":24,"heldOutGames":6,
                "teacherChoices":sum(s["decisions"] for s in new_fit+new_audit),"parent":spec["policySha256"]}
        publish({**status,"phase":"Fitting candidate on local GPU"})
        if not (OUT/"teacher-metrics.json").exists():
            run(sys.executable,"scripts/neural-teacher-fit.py",baseline,capture,OUT,"--epochs","18")
        report={}
        for teacher,file in [("astra","capture.json.audit"),("deepseek","capture.json.deepseek-audit")]:
            report[teacher]={}
            for tag,weights in [("before",baseline),("after",OUT/"model.json")]:
                path=OUT/(teacher+"-"+tag+".json")
                if not path.exists():run("node","scripts/neural-replay-exam.mjs",OUT,weights,path,file)
                m=read(path);report[teacher][tag]={k:m[k] for k in ("modelSha256","heldGames","heldChoices","gameWeightedAccuracy","gameWeightedLogLoss")}
        status.update(phase="Candidate evaluated",exams=report,selectedEpoch=read(OUT/"teacher-metrics.json")["selectedEpoch"])
        candidate=(OUT/"model.json").read_bytes()
        candidate_sha=hashlib.sha256(candidate).hexdigest()
        assert candidate_sha==report["deepseek"]["after"]["modelSha256"]==report["astra"]["after"]["modelSha256"]
        weights=ROOT/"data/neural/localopaimodelv0/deepseek-flash-20261201/candidate/model.json.gz"
        weights.parent.mkdir(parents=True,exist_ok=True)
        if not publish_bytes(weights,gzip.compress(candidate,mtime=0)):
            raise OSError("Could not archive candidate weights")
        status.update(candidateSha256=candidate_sha,weights=weights.relative_to(ROOT).as_posix(),promotedForPlay=False)
        if not publish_bytes(BASE/"training-result.json",json.dumps(status,indent=2).encode()):
            raise OSError("Could not archive candidate evaluation")
        run(sys.executable,"scripts/plot-astra-progress.py")
        publish(status)


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--follow",action="store_true")
    try: main(p.parse_args().follow)
    except Exception as exc:
        from filelock import Timeout
        if not isinstance(exc,Timeout):
            publish({"phase":"Training needs attention","error":type(exc).__name__})
        raise
