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
KAROO="--karoo" in sys.argv
SERIES="karoo-mirror-20261201" if KAROO else "deepseek-flash-30-20261201"
GROUPS=[SERIES+"-"+arm for arm in ("engine","self","deepseek","astra")] if KAROO else [SERIES]
TOTAL=100 if KAROO else 30
BASE=ROOT/"data/training"/SERIES
OUT=ROOT/"runtime/training"/(SERIES+"-distill")
FEED=ROOT/"public/benchmark-tables"/SERIES/"training.json" if KAROO else ROOT/"public/deepseek-training.json"


def read(p):
    return json.loads(p.read_bytes())


def publish(data):
    if not publish_bytes(FEED,json.dumps(data).encode()):
        raise OSError("Could not publish training status")


def run(*args):
    with (OUT/"training.log").open("ab") as log:
        subprocess.run([str(x) for x in args],cwd=ROOT,stdout=log,stderr=log,check=True)


def archive_karoo_scores(folders):
    groups=[]
    for folder in folders:
        spec=read(folder/"schedule.json")
        games=read(folder/"results.json")["games"]
        def score(rows):
            return {"wins":sum(g["winner"]=="OPAI" for g in rows),"games":len(rows)}
        first=[g for g in games if g["first"]=="OPAI"]
        second=[g for g in games if g["first"]!="OPAI"]
        record={"arm":spec["arm"],"opponent":spec["opponentName"],"effort":spec["reasoning"],
                "overall":score(games),"goingFirst":score(first),"goingSecond":score(second),
                "actions":sum(g["actions"] for g in games),"source":folder.name+"/results.json"}
        if spec["paired"]:
            seeds={g["seed"] for g in games}
            pairs=[score([g for g in games if g["seed"]==seed]) for seed in seeds]
            assert all(pair["games"]==2 for pair in pairs)
            record["deals"]={"wonBoth":sum(p["wins"]==2 for p in pairs),"split":sum(p["wins"]==1 for p in pairs),
                             "lostBoth":sum(p["wins"]==0 for p in pairs)}
        groups.append(record)
    result={"leader":"OP18-001","policySha256":read(folders[0]/"schedule.json")["policySha256"],
            "verifiedGames":sum(g["overall"]["games"] for g in groups),"cohorts":groups}
    assert result["verifiedGames"]==100
    if not publish_bytes(BASE/"results.json",json.dumps(result,indent=2).encode()):
        raise OSError("Could not archive the four matchup scores")


def main(follow):
    OUT.mkdir(parents=True,exist_ok=True)
    with FileLock(str(OUT/"trainer.lock"),timeout=0):
        folders=[ROOT/"data/training"/name for name in GROUPS]
        last_count=None
        while not all((folder/"results.json").exists() for folder in folders):
            n=sum(len(list(folder.glob("game-*.result.json"))) for folder in folders)
            if n!=last_count:
                publish({"phase":"Collecting verified replays","verifiedGames":n,"total":TOTAL})
                if n:
                    run("node","scripts/neural-game-corpus.mjs")
                    run(sys.executable,"scripts/plot-astra-progress.py")
                last_count=n
            if not follow:return
            time.sleep(10)
        for folder in folders:
            spec=read(folder/"schedule.json")
            results=read(folder/"results.json")
            assert len(results["games"])==spec["gameCount"] and results["opponent"]==spec["model"]
            if spec["provider"]=="local":
                run("node","scripts/local-mirror-benchmark.mjs",folder.name,"--verify")
            else:
                run("node","scripts/verify-neural-astra.mjs",folder.name)
        if KAROO:archive_karoo_scores(folders)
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
                run("node","scripts/neural-catalog-lessons.mjs",staged,*([] if KAROO else ["--before-karoo"]))
                for suffix in ("",".audit",".deepseek-audit"):
                    Path(str(staged)+suffix).replace(Path(str(capture)+suffix))
            (OUT/"capture-ready").touch()
        fit=read(capture)["sources"]
        exams=[("astra","capture.json.audit"),("deepseek","capture.json.deepseek-audit")]
        prefix=tuple(name+"/" for name in GROUPS)
        new_fit=[s for s in fit if s["archive"].startswith(prefix)]
        new_audit=[]
        for teacher,file in exams[:]:
            held=read(OUT/file)
            selected=[s for s in held["sources"] if s["archive"].startswith(prefix)]
            new_audit.extend(selected)
            if KAROO:
                subset=OUT/(file+".karoo")
                ids={s["archive"] for s in selected}
                subset.write_text(json.dumps({**held,"sources":selected,"rows":[r for r in held["rows"] if r["archive"] in ids]}))
                exams.append(("karoo-"+teacher,subset.name))
        assert (len(new_fit),len(new_audit))==((32,8) if KAROO else (24,6))
        assert not {s["group"] for s in new_fit}&{s["group"] for s in new_audit}
        status={"verifiedGames":TOTAL,"total":TOTAL,"fitGames":len(new_fit),"heldOutGames":len(new_audit),
                "teacherChoices":sum(s["decisions"] for s in new_fit+new_audit),"parent":spec["policySha256"]}
        if KAROO:status["localCorpusGames"]=60
        publish({**status,"phase":"Fitting candidate on local GPU"})
        if not (OUT/"teacher-metrics.json").exists():
            run(sys.executable,"scripts/neural-teacher-fit.py",baseline,capture,OUT,"--epochs","18")
        report={}
        for teacher,file in exams:
            report[teacher]={}
            for tag,weights in [("before",baseline),("after",OUT/"model.json")]:
                path=OUT/(teacher+"-"+tag+".json")
                if not path.exists():run("node","scripts/neural-replay-exam.mjs",OUT,weights,path,file)
                m=read(path);report[teacher][tag]={k:m[k] for k in ("modelSha256","heldGames","heldChoices","gameWeightedAccuracy","gameWeightedLogLoss","attackTargeting") if k in m}
        status.update(phase="Candidate evaluated",exams=report,selectedEpoch=read(OUT/"teacher-metrics.json")["selectedEpoch"])
        candidate=(OUT/"model.json").read_bytes()
        candidate_sha=hashlib.sha256(candidate).hexdigest()
        assert candidate_sha==report["deepseek"]["after"]["modelSha256"]==report["astra"]["after"]["modelSha256"]
        weights=ROOT/"data/neural/localopaimodelv0"/(SERIES if KAROO else "deepseek-flash-20261201")/"candidate/model.json.gz"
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
    p.add_argument("--karoo",action="store_true",help="Verify the four Karoo cohorts and use their shared held-out deals.")
    try: main(p.parse_args().follow)
    except Exception as exc:
        from filelock import Timeout
        if not isinstance(exc,Timeout):
            publish({"phase":"Training needs attention","error":type(exc).__name__})
        raise
