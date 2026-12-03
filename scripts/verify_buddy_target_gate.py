"""Replay an independent Buddy target experiment with the deployable checkpoint format."""
import argparse
import gzip
import json
import os
import shutil
import threading
from pathlib import Path

import torch

from dual_history_final import ROOT, fingerprint, paired_summary, read, sha, write
from dual_history_rollouts import Inference, RulesWorker, arena, run_games, stable_seed
from history_policy import choose_batch, load_buddy_target_calibration, load_policy, save_policy


def verify(experiment,cohort,work):
    work.mkdir(parents=True,exist_ok=False)
    plan=read(experiment/"plan.json");spec=plan["spec"]
    original=Path(spec["founder"]["path"])
    if sha(original)!=spec["founder"]["sha256"]: raise ValueError("Founder has changed")
    candidate=load_policy(original,"buddy")
    prior=load_buddy_target_calibration(experiment/"adapter.json",founder_sha256=sha(original),
        pool_hash=spec["poolHash"],rules_version=spec["rulesVersion"],encoder=spec["encoder"])
    candidate.buddy_target_prior=prior
    # Round-trip real checkpoint weights, config and optimizer with the production loader.
    checkpoint=work/"candidate.pt"
    save_policy(candidate,checkpoint)
    candidate=load_policy(checkpoint,"buddy")
    founder=load_policy(original,"buddy")
    if not all(torch.equal(v,candidate.state_dict()[k]) for k,v in founder.state_dict().items()):
        raise ValueError("Base parameters changed")
    source=experiment/"pools/buddy-pool.json.gz"
    if sha(source)!=spec["gzipSHA256"]:raise ValueError("Frozen deck pool has changed")
    pool_dir=work/"pools";pool_dir.mkdir()
    shutil.copyfile(source,pool_dir/source.name)
    key=plan["seed"]+"/"+cohort
    games=arena("buddy",spec["deckCount"],key,1,plan["pairsPerCohort"])
    reference=read(experiment/"results.json")["cohorts"][cohort]
    if fingerprint(games)!=reference["scheduleSHA256"]:raise ValueError("Independent cohort schedule mismatch")
    folder=work/"workers";folder.mkdir()
    workers=[];broker=Inference(choose_batch,stable_seed(key))
    try:
        for i in range(2):workers.append(RulesWorker(ROOT,folder,"buddy",i))
        pool=workers[0].request({"op":"pool","format":"buddy"})
        for field in ("poolHash","rulesVersion","encoder","deckOrderHash"):
            if pool[field]!=spec[field]:raise ValueError("Game pool drift: "+field)
        rows=run_games(workers,12,games,founder,candidate,broker,work/"games",float("inf"),threading.Event(),lambda _:None)
        mismatch=[]
        for entry in rows:
            name=entry["id"]+".json.gz"
            with gzip.open(work/"games"/name,"rb") as f: actual=json.load(f)
            with gzip.open(experiment/cohort/name,"rb") as f: expected=json.load(f)
            if actual!=expected:mismatch.append(entry["id"])
        report={"founderSHA256":sha(original),"productionCheckpointSHA256":sha(checkpoint),"calibration":prior,
                "cohort":cohort,"scheduleSHA256":fingerprint(games),"games":len(rows),"completeReplayMismatches":mismatch,
                "metrics":paired_summary(rows,key),"rulesWorkerSHA256":sha(ROOT/"scripts/dual-history-rollout.mjs"),
                "trainerSHA256":sha(ROOT/"scripts/history_policy.py"),"priorSHA256":sha(ROOT/"scripts/buddy_target_prior.py")}
        write(work/"report.json",report)
        if mismatch:raise ValueError(f"{len(mismatch)} full traces differ from the independently implemented adapter")
        print(json.dumps(report,indent=2))
    finally:
        for worker in workers:worker.close()
        broker.close()


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--experiment",type=Path,required=True)
    parser.add_argument("--cohort",default="independent-A",choices=["independent-A","independent-B","confirmation-C"])
    parser.add_argument("--out",type=Path,required=True)
    args=parser.parse_args()
    torch.set_num_threads(1)
    if os.name=="nt":
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(),0x4000)
    verify(args.experiment,args.cohort,args.out)
