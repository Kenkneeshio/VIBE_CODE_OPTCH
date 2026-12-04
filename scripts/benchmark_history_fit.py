"""Matched archive-to-checkpoint benchmark against a frozen Git revision."""
import argparse
import gc
import gzip
import hashlib
import importlib.util
import json
import math
import statistics
import subprocess
import tempfile
import time
from pathlib import Path

import torch

from dual_history_rollouts import decode,stable_seed
import history_policy as current


def load_reference(revision,repo,folder):
    source=subprocess.check_output(["git","show",revision+":scripts/history_policy.py"],cwd=repo)
    path=folder/"reference_fit.py";path.write_bytes(source)
    spec=importlib.util.spec_from_file_location("reference_fit",path);module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module,hashlib.sha256(source).hexdigest()


def numeric_difference(left,right):
    """None is an invalid comparison, including a NaN hidden behind a finite maximum."""
    if len(left)!=len(right) or not left:return None
    delta=[abs(a-b) for a,b in zip(left,right,strict=True)]
    return max(delta) if all(math.isfinite(x) for x in delta) else None


def tensor_difference(left,right):
    if left.keys()!=right.keys() or not left:return None
    differences=[]
    for key,a in left.items():
        b=right[key]
        if a.shape!=b.shape or a.dtype!=b.dtype:return None
        differences.append((a.to(torch.float64)-b.to(torch.float64)).abs().max().item())
    return numeric_difference(differences,[0.]*len(differences))


def parity(reference,current_run,expected_choices):
    weights,optimizer,groups,stats,picks=reference
    other_weights,other_optimizer,other_groups,other_stats,other_picks=current_run
    counts=("trainGames","validationGames","trainDecisions","validationDecisions","passesCompleted","updates","examplesSeen")
    metrics=("validationValueLoss","validationEntropy","validationApproxKL","validationHistoryTV","validationActionStatusTV","behaviorMaxAbsLogPError")
    weight_difference=tensor_difference(weights,other_weights)
    moment_difference=tensor_difference(optimizer,other_optimizer)
    metric_difference=numeric_difference([stats[k] for k in metrics],[other_stats[k] for k in metrics])
    same_count=len(picks)==len(other_picks)==expected_choices and expected_choices>0
    mismatch=sum(a["index"]!=b["index"] for a,b in zip(picks,other_picks,strict=True)) if same_count else None
    outputs=lambda rows:[r[k] for r in rows for k in ("logp","value")]
    probe_difference=numeric_difference(outputs(picks),outputs(other_picks))
    work_matches=all(stats[k]==other_stats[k] for k in counts) and not (stats["interrupted"] or other_stats["interrupted"])
    valid=(work_matches and groups==other_groups and weight_difference==0 and moment_difference==0 and mismatch==0
           and metric_difference is not None and metric_difference<2e-5 and probe_difference is not None and probe_difference<2e-5)
    return {"parityVerified":valid,"maxWeightDifference":weight_difference,"maxMomentDifference":moment_difference,
            "optimizerGroupsMatch":groups==other_groups,"workMatches":work_matches,"maxMetricDifference":metric_difference,
            "maxProbeDifference":probe_difference,"choiceMismatches":mismatch,"heldOutChoices":expected_choices}


def compare(archive,repo,work,args):
    baseline,source_sha=load_reference(args.revision,repo,work)
    report={"baselineGit":args.revision,"baselineSourceSHA256":source_sha,"gpu":torch.cuda.get_device_name(0),"lanes":{}}
    for lane in args.lanes:
        epoch=archive/lane/f"epoch-{args.epoch:04}"/"attempt-1"
        parent=json.loads((epoch/"epoch.json").read_bytes())["champion"]
        if hashlib.sha256(Path(parent["path"]).read_bytes()).hexdigest()!=parent["sha256"]:raise ValueError("Frozen incumbent checkpoint has changed")
        model=current.load_policy(parent["path"],lane)
        paths=sorted((epoch/"selfplay").glob("*.json.gz"))[:args.games]
        if len(paths)!=args.games:raise ValueError("Insufficient recorded games")
        inputs=hashlib.sha256()
        for path in paths:inputs.update(path.read_bytes())
        tiny=[]
        for j,file in enumerate((paths[0],paths[-1])):
            with gzip.open(file,"rb") as f:g=decode(f.read())
            tiny.append({**g,"group":"warmup-"+str(j),"decisions":g["decisions"][:4]})
        for impl in (baseline,current):
            warm,_=impl.fit_candidate(model,tiny,seed=93,minibatch=4,passes=1);del warm
        del tiny,g
        torch.cuda.synchronize()
        times=[];original=None
        order=("old","new","new","old") if args.repeats==2 else ("old","new")
        for which in order:
            impl=baseline if which=="old" else current
            gc.collect();torch.cuda.empty_cache();torch.cuda.reset_peak_memory_stats();torch.cuda.synchronize()
            begin=time.perf_counter()
            games=[]
            for file in paths:
                with gzip.open(file,"rb") as f:games.append(decode(f.read()))
            fit_started=time.perf_counter()
            options={"replay_cache_bytes":0} if which=="new" and args.host_replay else {}
            net,stats=impl.fit_candidate(model,games,seed=stable_seed("archive-fit-parity",lane)%2**31,
                                         minibatch=128,passes=2,lr=.00022,**options)
            torch.cuda.synchronize();fit_done=time.perf_counter()
            impl.save_policy(net,work/(which+"-checkpoint.pt"));end=time.perf_counter()
            hold=[r for g in impl._groups(games,stable_seed("archive-fit-parity",lane)%2**31)[1] for r in g["decisions"]][:64]
            picks=impl.choose_batch(net,hold,greedy=True,temperature=.82)
            weights={n:v.cpu().clone() for n,v in net.state_dict().items()}
            opt={(k,n):t.cpu().clone() for k,v in net.optimizer_state["state"].items() for n,t in v.items()}
            measured=(weights,opt,net.optimizer_state["param_groups"],stats,picks)
            if original is None:original=measured
            row={"variant":which,"loadSeconds":fit_started-begin,"fitSeconds":fit_done-fit_started,"endToEnd":end-begin,
                 **parity(original,measured,len(hold)),"updates":stats["updates"],"behaviourLogpError":stats["behaviorMaxAbsLogPError"],
                 "peakCudaBytes":torch.cuda.max_memory_allocated(),"residentReplayBytes":stats.get("replayCacheBytes",0),
                 "hostReplayBytes":stats.get("replayHostCacheBytes",0)}
            times.append(row);print(lane,json.dumps(row),flush=True)
            del games,net,weights,opt,picks,hold,measured
        verified=all(x["parityVerified"] for x in times)
        report["lanes"][lane]={"games":len(paths),"compressedBytes":sum(p.stat().st_size for p in paths),"inputSHA256":inputs.hexdigest(),
                              "incumbentSHA256":parent["sha256"],"results":times,"parityVerified":verified,
                              "speedup":{k:statistics.median(x[k] for x in times if x["variant"]=="old")/
                                          statistics.median(x[k] for x in times if x["variant"]=="new") for k in ("fitSeconds","endToEnd")} if verified else None}
        args.report.parent.mkdir(parents=True,exist_ok=True);args.report.write_text(json.dumps(report,indent=2,allow_nan=False))
    if not all(lane["parityVerified"] for lane in report["lanes"].values()):
        raise ValueError("Fit benchmark diverged; inspect per-trial parity in the report")


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--run",type=Path,required=True);p.add_argument("--report",type=Path,required=True)
    p.add_argument("--revision",default="1e8627b57ecca7d7fb9cc20316a3934019b6e077")
    p.add_argument("--games",type=int,default=24);p.add_argument("--epoch",type=int,default=289)
    p.add_argument("--host-replay",action="store_true",help="Force the new trainer's VRAM-shortage route")
    p.add_argument("--repeats",type=int,choices=(1,2),default=2);p.add_argument("--lanes",nargs="+",choices=("duel","buddy"),default=["duel","buddy"])
    args=p.parse_args()
    if args.games<2:p.error("At least two independent games are needed")
    torch.set_num_threads(1);torch.set_num_interop_threads(1)
    # Warm up CUDA's first matrix multiplication and AdamW before either timer.
    x=torch.nn.Linear(272,120).cuda();o=torch.optim.AdamW(x.parameters())
    x(torch.ones((128,272),device="cuda")).sum().backward();o.step();del x,o;torch.cuda.synchronize()
    with tempfile.TemporaryDirectory() as work:compare(args.run,Path(__file__).resolve().parents[1],Path(work),args)
