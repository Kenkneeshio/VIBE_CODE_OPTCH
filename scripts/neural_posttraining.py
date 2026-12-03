"""Run the local Karoo challenger workflow after the catalog trainer's final holdout."""
import gzip
import hashlib
import json
import math
import os
import subprocess
import sys
import time
from pathlib import Path

from filelock import FileLock
from neural_publication import publish_bytes, publish_workflow_ledger

def publish(path, value):
    if not publish_bytes(path,json.dumps(value,indent=2).encode()):
        raise OSError(f"Could not publish {path}")

REGISTRY=Path("runtime/training/karoo-challenger-registry")

def karoo_only(pool):
    return {d["leader"] for d in pool["decks"]}=={"OP18-001"}

def next_karoo_weights(pool):
    pointer=REGISTRY/"current.json"
    if not karoo_only(pool) or not pointer.exists():return None
    active=json.loads(pointer.read_bytes())["sha"]
    raw=gzip.decompress((REGISTRY/(active+".json.gz")).read_bytes())
    if hashlib.sha256(raw).hexdigest()!=active:raise ValueError("Karoo training seed checksum mismatch")
    return raw

def retain_training_seed(root,dest,summary):
    results=summary["arena"]
    head=results["Karoo"]
    if (head["challengerWins"]<=head["baselineWins"] or head["paired"]["signTestP"]>=.05
        or any(r["challengerWins"]<r["baselineWins"] for name,r in results.items() if name!="Karoo")):
        return False
    REGISTRY.mkdir(parents=True,exist_ok=True)
    with FileLock(str(REGISTRY/"registry.lock"),timeout=30):
        pointer=REGISTRY/"current.json"
        candidate=summary["policies"]["challenger"]
        if pointer.exists():
            active=json.loads(pointer.read_bytes())["sha"]
            if active==candidate:return True
            if active!=hashlib.sha256((root/"start/model.json").read_bytes()).hexdigest():return False
            if summary["policies"]["baseline"]!=active:
                # Compare against the actual incumbent before replacing it.
                challenge=root/"counterfactual"/("incumbent-"+active[:16]+"-"+candidate[:16])
                challenge.mkdir(exist_ok=True)
                if not (challenge/"arena.json").exists():
                    for name,packed_weights in [("baseline",REGISTRY/(active+".json.gz")),("challenger",dest/"challenger.json.gz")]:
                        raw=gzip.decompress(packed_weights.read_bytes())
                        if not publish_bytes(challenge/(name+".json"),raw):raise OSError("Could not stage incumbent exam")
                    env=dict(os.environ,OPAI_CF_WORK=str(challenge),OPAI_CF_EXAM_SEED="incumbent-"+active+"-"+candidate)
                    subprocess.run(["node","scripts/karoo-counterfactual.mjs","arena"],env=env,check=True)
                games=json.loads((challenge/"arena.json").read_bytes())
                paired=[sum(g["win"] for g in d["results"]) for d in games if d["leader"]=="OP18-001"]
                assert len(paired)==100
                plus,minus=paired.count(2),paired.count(0)
                n=plus+minus
                p=min(1,2*sum(math.comb(n,i) for i in range(min(plus,minus)+1))/2**n)
                if plus<=minus or p>=.05:return False
                for leader in {d["leader"] for d in games}-{"OP18-001"}:
                    delta=sum((1 if g["version"]=="challenger" else -1)*g["win"] for d in games if d["leader"]==leader for g in d["results"])
                    if delta<0:return False
        packed=(dest/"challenger.json.gz").read_bytes()
        if hashlib.sha256(gzip.decompress(packed)).hexdigest()!=candidate:raise ValueError("Challenger checksum mismatch")
        if not publish_bytes(REGISTRY/(candidate+".json.gz"),packed):raise OSError("Could not save Karoo training seed")
        publish(pointer,{"sha":candidate,"parent":summary["policies"]["baseline"],"run":root.name})
        return True

def finish_run(root, public=True):
    root=Path(root).resolve()
    with FileLock(str(root/"post-training.lock"),timeout=0):
        state=json.loads((root/"status.json").read_bytes())
        assert state.get("candidate") and state.get("holdoutGames"), "Finish the engine holdout first"
        if not (root/"inference-profile.json").exists():
            subprocess.run(["node","scripts/neural-runtime-profile.mjs",root],check=True)
        decks=json.loads((root/"decks.json").read_bytes())["decks"]
        def record():
            state["updated"]=time.time()
            publish(root/"status.json",state)
            if public:
                publish(Path("public/training-live.json"),state)
                publish_workflow_ledger(state)
                short=Path("public/benchmark-tables/karoo-counterfactual/workflow.json")
                short.parent.mkdir(parents=True,exist_ok=True)
                publish(short,{"run":root.name,**state["optimization"]})
        def astra_gate(model_file):
            work=root/"astra-gap"
            state.update(phase="post-training",optimization={"status":"running","stage":"Astra replay and paired gates"})
            record()
            try:
                subprocess.run([sys.executable,"scripts/astra-gap-workflow.py","--work",str(work),
                                "--model",str(model_file)],check=True)
            except Exception as error:
                state["optimization"].update(status="interrupted",error=str(error))
                record()
                raise
            return work,json.loads((work/"promotion.json").read_bytes())

        if not karoo_only({"decks":decks}) and any(d["leader"]=="OP18-001" for d in decks):
            work,report=astra_gate(root/state["candidate"]/"model.json")
            state.update(phase="finished",optimization={"status":"verified","report":str(work/"promotion.json"),
                         "eligibleForPromotion":report["eligibleForPromotion"],"newPaidCalls":0})
            record()
            return
        if not karoo_only({"decks":decks}):
            state.update(phase="finished",optimization={"status":"skipped","reason":"Karoo replay curriculum requires a Karoo-only run"})
            record()
            return
        work=root/"counterfactual"
        work.mkdir(exist_ok=True)
        checkpoint=root/state["candidate"]/"model.json"
        weights=checkpoint.read_bytes()
        digest=hashlib.sha256(weights).hexdigest()
        key=hashlib.sha256((root.name+"/"+str(state["started"])+"/"+digest).encode()).hexdigest()[:16]
        memo=work/"workflow.json"
        job=json.loads(memo.read_bytes()) if memo.exists() else {"id":key,"parent":digest,"completed":[]}
        if job["id"]!=key:raise ValueError("The recorded challenger workflow belongs to a different checkpoint")
        url="/benchmark-tables/karoo-run-"+key+"/index.html"
        dest=work/"report"
        web=Path("public"+url).parent if public else work/"preview"
        steps=[
            ("review",["node","scripts/karoo-counterfactual.mjs","review"]),
            ("fit",[sys.executable,"scripts/karoo-preference-fit.py"]),
            ("arena",["node","scripts/karoo-counterfactual.mjs","arena"]),
            ("verify",["node","scripts/karoo-counterfactual.mjs","verify"]),
            ("report",[sys.executable,"scripts/report-karoo-counterfactual.py"])]
        env=dict(os.environ,OPAI_CF_WORK=str(work),OPAI_CF_TRAINING=str(root),OPAI_CF_REPORT=str(dest),
                 OPAI_CF_WEB=str(web),OPAI_CF_EXAM_SEED=key)
        if not (work/"baseline.json").exists():
            if not publish_bytes(work/"baseline.json",weights):raise OSError("Failed to freeze baseline")
        if hashlib.sha256((work/"baseline.json").read_bytes()).hexdigest()!=digest:raise ValueError("Baseline changed")
        publish(work/"baseline-info.json",{"round":state["candidate"],"devWins":state.get("bestDevWins")})
        for stage,command in steps:
            if stage in job["completed"]:continue
            state.update(phase="post-training",optimization={"status":"running","stage":stage,"completed":list(job["completed"])})
            record()
            try:
                with (work/"workflow.log").open("ab") as log:
                    subprocess.run(command,env=env,stdout=log,stderr=log,check=True)
            except Exception as e:
                state["optimization"].update(status="interrupted",error=str(e))
                record()
                raise
            job["completed"].append(stage)
            publish(memo,job)
        if not (web/"index.html").is_file():  # Re-publish if resuming with a different visibility.
            subprocess.run(steps[-1][1],env=env,check=True)
        summary=json.loads((dest/"results.json").read_bytes())
        assert summary["policies"]["baseline"]==digest
        gap,gate=astra_gate(work/"challenger.json")
        retained=False
        if public and gate["eligibleForPromotion"]:
            frozen=gate["frozen"]["r018"]
            arena={("Karoo" if leader=="OP18-001" else leader):{
                "challengerWins":row["wins"],"baselineWins":row["referenceWins"],"paired":{"signTestP":row["pairedSignP"]}}
                for leader,row in frozen["leaders"].items()}
            candidate=(gap/"challenger.json").read_bytes()
            if not publish_bytes(gap/"challenger.json.gz",gzip.compress(candidate,mtime=0)):
                raise OSError("Could not stage gated Karoo weights")
            retained=retain_training_seed(root,gap,{"arena":arena,"policies":{
                "baseline":frozen["sha256"],"challenger":gate["exam"]["candidate"]}})
        state.update(phase="finished",optimization={"status":"verified","completed":job["completed"],
                     "candidate":str(gap/"challenger.json" if (gap/"challenger.json").is_file() else work/"challenger.json"),"result":summary["arena"]["Karoo"],
                     "promotionReport":str(gap/"promotion.json"),"eligibleForPromotion":gate["eligibleForPromotion"],
                     "report":url if public else str(web/"index.html"),"newPaidCalls":0,
                     "selectedForFutureKarooTraining":retained})
        record()
