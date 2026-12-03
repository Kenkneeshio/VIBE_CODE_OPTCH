"""Fit and evaluate a Buddy-only conditional attack-target prior on frozen models.

The policy first chooses its action normally. Only within a qualifying pair of
Leader targets from one identical attacker does this adapter change conditional
probabilities. All actions retain their original legality and positive support.
"""
import argparse
import gzip
import json
import math
import os
import shutil
import threading
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import torch

from dual_history_final import ROOT, fingerprint, freeze_lane, paired_summary, sha, write
from dual_history_rollouts import Inference, RulesWorker, arena, run_games, stable_seed
from history_policy import _chunks, _decode, _log_probs, _pack, choose_batch, load_policy


from buddy_target_prior import ATTACK, LEADER, TargetRule


class TargetPrior:
    """Conditional Bradleyâ€“Terry log-odds adjustment with a frozen board policy."""
    def __init__(self, founder, rule, bias):
        if founder.format != "buddy" or bias < 0 or not math.isfinite(bias): raise ValueError("Invalid Buddy adapter")
        self.founder, self.rule, self.bias = founder,rule,bias
        self.counts = Counter()

    @torch.inference_mode()
    def choose(self, views, temperature, greedy, rng):
        # First sample *which action group* as in the founder. If the group has
        # two eligible Leader targets, draw from its updated conditional odds.
        # Outside that group, even ties among other legal actions are unchanged.
        result = choose_batch(self.founder,views,temperature=temperature,greedy=greedy,rng=rng)
        if self.bias == 0: return result
        selected = []
        for i,(v,pick) in enumerate(zip(views,result)):
            if v["phase"] != "MAIN": continue
            menu = _decode(v)
            for empty,rich in self.rule.pairs(*menu[1:]):
                if pick["index"] in (empty,rich):
                    selected.append((i,empty,rich,menu))
                    break
        for part in _chunks(selected,256,lambda x:len(x[3][0])):
            tensors = _pack([x[3] for x in part],self.founder.mean.device)
            base,context,options,owners,starts = tensors
            scores,_ = self.founder(base,context,options,owners)
            logps = _log_probs(scores/temperature,owners,starts).cpu().numpy()
            offsets = starts.cpu().numpy()
            for (i,empty,rich,_),offset in zip(part,offsets):
                pick = result[i]
                left,right = (float(logps[offset+j]) for j in (empty,rich))
                logmass = np.logaddexp(left,right)
                delta = right-left+self.bias/temperature
                choose_rich = (delta > 0 or (delta == 0 and pick["index"] == rich)) if greedy else (
                    np.log(rng.random()) < -np.logaddexp(0.,-delta))
                index = rich if choose_rich else empty
                self.counts.update({"eligibleSelected":1,"originallyEmpty":int(pick["index"]==empty),
                                    "adjustedEmpty":int(index==empty),"rotated":int(index!=pick["index"])})
                pick.update(index=index,logp=float(logmass-np.logaddexp(0.,-delta if choose_rich else delta)))
        return result


def chooser(model,views,*,temperature,greedy,rng):
    if isinstance(model,TargetPrior):return model.choose(views,temperature,greedy,rng)
    return choose_batch(model,views,temperature=temperature,greedy=greedy,rng=rng)


def load_target_prior(adapter_file,founder_file,cards_file,spec,device="cuda"):
    adapter=json.loads(Path(adapter_file).read_bytes())
    expected={"schema":"buddy-conditional-leader-target-v1","founderSHA256":sha(founder_file),
              "cardDatabaseSHA256":sha(cards_file),"poolHash":spec["poolHash"],"rulesVersion":spec["rulesVersion"],
              "encoder":spec["encoder"],"inputDimensions":[272,256,48]}
    if any(adapter.get(k)!=v for k,v in expected.items()):
        raise ValueError("Buddy target adapter does not match its exact checkpoint, rules, cards, pool or features")
    rule=TargetRule(json.loads(Path(cards_file).read_bytes()))
    return TargetPrior(load_policy(founder_file,"buddy",device),rule,adapter["bias"])


def training_log_probs(scores, owners, starts, empty_indices, rich_indices, bias, temperature):
    """Exact differentiable action log probabilities for an adapted stochastic learner.

    Indices refer to disjoint pairs found by TargetRule.pairs within packed menus.
    Model/value inputs are unchanged. Sampled actions can use these probabilities
    in PPO, including gradients from both outcomes. This is opt-in and offline.
    """
    original=_log_probs(scores/temperature,owners,starts)
    if len(empty_indices)==0:return original
    empty,rich=original[empty_indices],original[rich_indices]
    mass=torch.logaddexp(empty,rich)
    delta=rich-empty+bias/temperature
    result=original.clone()
    result[empty_indices]=mass+torch.nn.functional.logsigmoid(-delta)
    result[rich_indices]=mass+torch.nn.functional.logsigmoid(delta)
    return result


@torch.inference_mode()
def margins(model,rule,files):
    result=[]
    menu_count = 0
    for path in files:
        with gzip.open(path,"rb") as f: game=json.load(f)
        if not game["winner"]: raise ValueError("Only completed games qualify")
        menus=[]
        for v in game["decisions"]:
            if v["phase"] != "MAIN": continue
            menu = _decode(v)
            pairs = rule.pairs(*menu[1:])
            if pairs: menus.append((menu,pairs))
        menu_count += len(menus)
        for part in _chunks(menus,256,lambda x:len(x[0][0])):
            x,c,s,o,offsets = _pack([m for m,_ in part],model.mean.device)
            scores = model(x,c,s,o)[0].cpu().numpy()
            for (_,pairs),offset in zip(part,offsets.cpu().numpy()):
                result.extend(float(scores[offset+rich]-scores[offset+empty]) for empty,rich in pairs)
    if not result: raise ValueError("No eligible target pairs in archived games")
    return np.array(result),menu_count


def fit_bias(margin):
    # Minimize mean pairwise cross-entropy plus a fixed L2 penalty. This
    # produces finite odds even when all physical-damage labels agree.
    lo,hi = 0.,16.
    for _ in range(64):
        mid = (lo+hi)/2
        gradient = .015*mid - np.exp(-np.logaddexp(0.,margin+mid)).mean()
        if gradient>0: hi=mid
        else: lo=mid
    return (lo+hi)/2


def report_margins(margin,bias):
    return {"pairs":len(margin),"founderBetterTargetLogit":float((margin>0).mean()),
            "founderTies":int((margin==0).sum()),"adaptedBetterTargetLogit":float((margin+bias>0).mean()),
            "founderCE":float(np.logaddexp(0.,-margin).mean()),"adaptedCE":float(np.logaddexp(0.,-margin-bias).mean())}


def run(run_dir,work,pairs,workers,seed):
    if pairs<1 or not 1<=workers<=2: raise ValueError("Invalid pair or worker count")
    work.mkdir(parents=True,exist_ok=True)
    if list(work.iterdir()): raise ValueError("Use a fresh experiment directory")
    torch.set_num_threads(1)
    spec=freeze_lane(run_dir,"buddy")
    if (spec["rulesVersion"],spec["encoder"]) != ("buddy-20261203","opai-public-history-20261203.1"):
        raise ValueError("Review rules and observation schema before using this experiment")
    path=Path(spec["founder"]["path"])
    founder=load_policy(path,"buddy")
    student=load_policy(path,"buddy")
    if not all(torch.equal(t,student.state_dict()[k]) for k,t in founder.state_dict().items()):
        raise ValueError("Inherited weights differ")
    (work/"pools").mkdir()
    shutil.copyfile(spec["manifestPath"],work/"pools/buddy-pool.json.gz")
    cards_path=ROOT/"data/cards.json"
    rule=TargetRule(json.loads(cards_path.read_bytes()))
    files=sorted((run_dir/"buddy").glob("epoch-00[01][0-9]/attempt-1/selfplay/*.json.gz"))
    if len(files)<32: raise ValueError("At least 32 archived games required")
    # Split at the tournament-pair group level: rematches stay in one fold.
    groups=defaultdict(list)
    for p in files:
        groups[p.stem.split("-r")[0]].append(p)
    ordered=sorted(groups,key=lambda k:stable_seed(seed,"training-group",k))
    train=[p for k in ordered[:6] for p in groups[k]]
    valid=[p for k in ordered[6:9] for p in groups[k]]
    a,am=margins(founder,rule,train)
    b,bm=margins(founder,rule,valid)
    bias=fit_bias(a)
    adapter={"schema":"buddy-conditional-leader-target-v1","founderSHA256":sha(path),
             "cardDatabaseSHA256":sha(cards_path),"poolHash":spec["poolHash"],"rulesVersion":spec["rulesVersion"],
             "encoder":spec["encoder"],"bias":bias,"inputDimensions":[272,256,48]}
    write(work/"adapter.json",adapter)
    candidate=load_target_prior(work/"adapter.json",path,cards_path,spec)
    plan={"spec":spec,"adapter":adapter,"sourceSHA256":sha(Path(__file__)),"seed":seed,"pairsPerCohort":pairs,
          "stopping":"Always run two independent cohorts; run a third if combined score exceeds 0.52.",
          "train":[str(p) for p in train],"holdout":[str(p) for p in valid],
          "trainRows":{**report_margins(a,bias),"menus":am},"holdoutRows":{**report_margins(b,bias),"menus":bm}}
    write(work/"plan.json",plan)
    print("FIT",json.dumps({k:plan[k] for k in ("adapter","trainRows","holdoutRows")}),flush=True)
    folder=work/"worker";folder.mkdir()
    rules=[]; broker=Inference(chooser,stable_seed(seed))
    results={};all_rows=[]
    try:
        for i in range(workers):rules.append(RulesWorker(ROOT,folder,"buddy",i))
        pool=rules[0].request({"op":"pool","format":"buddy"})
        for k in ("poolHash","rulesVersion","deckOrderHash","encoder"):
            if spec[k]!=pool[k]: raise ValueError("Unfrozen game configuration")
        for name in ("independent-A","independent-B","confirmation-C"):
            if name=="confirmation-C" and paired_summary(all_rows,seed)["score"]<=.52: break
            games=arena("buddy",spec["deckCount"],seed+"/"+name,1,pairs)
            candidate.counts.clear()
            rows=run_games(rules,12,games,founder,candidate,broker,work/name,float("inf"),threading.Event(),lambda _:None)
            for row in rows:
                with gzip.open(row["path"],"rb") as f: recorded=json.load(f)
                if recorded["moves"]!=len(recorded["trace"]) or any(spec[k]!=recorded[k] for k in ("poolHash","rulesVersion","encoder")):
                    raise ValueError("Invalid/incomplete recording")
            results[name]={"stats":paired_summary(rows,seed+name),"targetChoices":dict(candidate.counts),
                           "scheduleSHA256":fingerprint(games),"rows":rows}
            all_rows.extend(rows)
            summary={"complete":name!="independent-A","cohorts":results,"combined":paired_summary(all_rows,seed)}
            write(work/"results.json",summary)
            print(name,json.dumps({k:results[name][k] for k in ("stats","targetChoices")}),flush=True)
        return summary
    finally:
        for w in rules:w.close()
        broker.close()


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run",type=Path,required=True)
    parser.add_argument("--out",type=Path,required=True)
    parser.add_argument("--pairs",type=int,default=24)
    parser.add_argument("--workers",type=int,default=2)
    parser.add_argument("--seed",default="buddy-safe-leader-target-20261203-paired-v1")
    args=parser.parse_args()
    if os.name=="nt":
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(),0x4000)
    run(args.run,args.out,args.pairs,args.workers,args.seed)
