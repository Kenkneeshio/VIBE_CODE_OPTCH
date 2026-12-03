"""Measure greedy action sensitivity on held-out Buddy observations after a frozen LR test."""
import argparse
import gzip
import json
import os
from collections import Counter
from pathlib import Path

import numpy as np
import torch

import history_policy as hp
from dual_history_final import read,write

ACTIONS=("ACTIVATE_EFFECT","ADVANCE_PHASE","ARRANGE_TOP_CARDS","ATTACH_DON","DECLARE_ATTACK","DECLARE_BLOCKER","PASS","PLAY_CARD",
         "PLAYER_CHOICE","REDISTRIBUTE_DON","REVEAL_TRIGGER","SELECT_TARGET","USE_COUNTER","USE_COUNTER_EVENT","PROPOSE_ATTACK",
         "CANCEL_ATTACK","CONFIRM_ATTACK","CONCEDE")


@torch.inference_mode()
def probe(run,experiment):
    torch.set_num_threads(1)
    lane=run/"buddy"
    models={"parent":hp.load_policy(read(lane/"epoch-0289/attempt-1/epoch.json")["champion"]["path"],"buddy"),
            "high":hp.load_policy(lane/"epoch-0289/attempt-1/candidate.pt","buddy"),"low":hp.load_policy(experiment/"low.pt","buddy")}
    files=sorted((lane/"epoch-0282/attempt-1/selfplay").glob("*.json.gz"))[::24]
    tally={k:Counter() for k in ("high","low")};types={k:Counter() for k in tally};samples={k:[] for k in tally}
    count=0
    for path in files:
        with gzip.open(path,"rb") as f:views=json.load(f)["decisions"]
        for part in hp._chunks(views,120,lambda v:v["actions"]):
            menus=[hp._decode(v) for v in part]
            actions={k:[p["index"] for p in hp.choose_batch(m,part,greedy=True,temperature=.82)] for k,m in models.items()}
            x,c,s,o,starts=hp._pack(menus,"cuda")
            pairs=hp.buddy_target.packed_pairs(menus,"cuda")
            scores=models["parent"](x,c,s,o)[0]
            lp=hp._policy_log_probs(models["parent"],scores,o,starts,.82,pairs).cpu().numpy()
            for i,(menu,offset) in enumerate(zip(menus,starts.cpu().numpy())):
                count+=1;p=actions["parent"][i]
                for k in tally:
                    a=actions[k][i]
                    if a==p:continue
                    sep=abs(float(lp[offset+p]-lp[offset+a]));samples[k].append(sep)
                    tally[k]["changed"]+=1;tally[k]["within_0.05_logp"]+=int(sep<=.05)
                    source,target=(ACTIONS[round(float(menu[2][j,40])*len(ACTIONS))-1] for j in (p,a))
                    types[k][source+" -> "+target]+=1
    report={"files":[str(p) for p in files],"heldOutDecisions":count,"diagnostic":"Incumbent greedy decisions on unseen observations, comparing each alternative's absolute incumbent adjusted log probability gap.",
            "models":{k:{**dict(tally[k]),"medianAbsIncumbentLogPGap":float(np.median(samples[k])) if samples[k] else None,
                         "topChanges":types[k].most_common(6)} for k in tally}}
    write(experiment/"probe.json",report)
    print(json.dumps(report["models"]))


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument("--run",type=Path,required=True);parser.add_argument("--out",type=Path,required=True)
    args=parser.parse_args()
    if os.name=="nt":
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(),0x4000)
    probe(args.run,args.out)
