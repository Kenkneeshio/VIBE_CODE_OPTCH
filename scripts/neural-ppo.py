"""One on-policy PPO iteration against a frozen opponent using completed game returns."""
import argparse
import hashlib
import importlib.util
import json
import math
import random
import runpy
import tempfile
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn

spec = importlib.util.spec_from_file_location("neural_train", Path(__file__).with_name("neural-train.py"))
common = importlib.util.module_from_spec(spec)
spec.loader.exec_module(common)


pacer=runpy.run_path(str(Path(__file__).with_name("neural_resources.py")))["CudaPacer"]()


def network(model, device):
    layers = []
    for i, saved in enumerate(model["layers"]):
        weight = torch.tensor(saved["weight"])
        layer = nn.Linear(weight.shape[1], weight.shape[0])
        with torch.no_grad():
            layer.weight.copy_(weight)
            layer.bias.copy_(torch.tensor(saved["bias"]))
        layers.append(layer)
        if i != len(model["layers"]) - 1:
            layers.append(nn.ReLU())
    return nn.Sequential(*layers).to(device)


def read_data(path, model, meta, seed):
    """Validate whole-game payoff and active seat for every label before splitting deals."""
    mean = np.asarray(model["mean"], dtype=np.float32)
    scale = np.asarray(model["scale"], dtype=np.float32)
    rows, completed, deal_result, last_ply = [], {}, {}, {}
    digest = hashlib.sha256()
    # Spill actual feature tensors, keeping small game metadata in RAM. A mapped
    # temporary file is private to this process and released with the last array.
    capture_mib=2*path.stat().st_size/2**20
    spill=False
    def store_features(array):
        offset=backing.tell()//4
        backing.write(memoryview(array).cast("B"))
        return (offset,array.shape)
    with tempfile.TemporaryFile() as backing, path.open("rb") as stream:
        for line in stream:
            digest.update(line)
            row = json.loads(line)
            x = np.asarray(row["features"], dtype=np.float32)
            group, seat, outcome, index = row["group"], row["seat"], row["outcome"], row["played"]
            if group in completed:
                raise ValueError("Decision recorded after completed game")
            if "ply" in row:
                ply=row["ply"]
                if type(ply) is not int or ply<=last_ply.get(group,-1):
                    raise ValueError("Game decisions must be in strictly increasing ply order")
                last_ply[group]=ply
            if (x.ndim != 2 or x.shape[1] != len(mean) or len(x) < 2 or not np.isfinite(x).all()
                    or not isinstance(index, int) or not 0 <= index < len(x) or seat not in ("p1", "p2")
                    or outcome not in (0, 1) or not math.isfinite(row["oldLogP"]) or row["oldLogP"] > 1e-9):
                raise ValueError("Invalid on-policy transition")
            if deal_result.setdefault((group,seat), outcome) != outcome:
                raise ValueError("Inconsistent payoff within game")
            if "replay" in row:
                replay = row["replay"]
                if replay["group"] != group or (meta.get("learningSeats")!="both" and replay["student"]!=seat) or replay["winner"] not in ("p1", "p2"):
                    raise ValueError("Invalid completed game record")
                completed[group] = replay["winner"]
            x -= mean
            x /= scale
            np.clip(x, -8, 8, out=x)
            branch=row.get("branch")
            pref=None
            if branch is not None:
                choices,wins=branch["alternatives"],branch["wins"]
                if (len(wins)!=2 or len(choices)!=2 or choices[0]!=index or choices[0]==choices[1]
                    or any(w not in (0,1) for w in wins) or any(not 0<=i<len(x) for i in choices)):
                    raise ValueError("Invalid paired action branch")
                if wins[0]!=wins[1]:pref=choices if wins[0] else choices[::-1]
            control=pacer.read()
            board=None
            if meta.get("boardEncoder")=="opai-board-value-v1":
                board=np.asarray(row.get("publicBoard"),dtype=np.float32)
                if board.shape!=(47,) or not np.isfinite(board).all():
                    raise ValueError("Missing or invalid actor-relative public board")
            if not spill and (control.get("memoryPressure") or capture_mib>control.get("ramHeadroomMiB",float("inf"))):
                spill=True
                for j,previous in enumerate(rows):
                    rows[j]=(store_features(previous[0]),*previous[1:])
            entry=(store_features(x) if spill else x,index,row["oldLogP"],outcome,seat,group,pref)
            rows.append((*entry,board) if board is not None and meta.get("valueBaseline")=="deal-crossfit-v1" else entry)
        if spill and rows:
            backing.flush()
            mapping=np.memmap(backing,mode="r",dtype=np.float32)
            for j,(where,*tail) in enumerate(rows):
                offset,shape=where
                rows[j]=(mapping[offset:offset+shape[0]*shape[1]].reshape(shape),*tail)
    pacer.spilled=spill
    if meta.get("dataSha256") and digest.hexdigest() != meta["dataSha256"]:
        raise ValueError("Rollout SHA differs from collection manifest")
    if (len(rows) != meta["decisions"] or len(completed) != meta["games"] or set(completed) != {g for g,_ in deal_result}
            or any(outcome != int(completed[g]==s) for (g,s),outcome in deal_result.items())):
        raise ValueError("Incomplete rollout file")
    train = [r for r in rows if not common.teacher_validation_group(r[5], seed)]
    valid = [r for r in rows if common.teacher_validation_group(r[5], seed)]
    if not train or not valid:
        raise ValueError("Both training and validation deals are required")
    train_groups = {r[5] for r in train}
    # A constant per seat removes first-player advantage without using held-out returns.
    baseline = {}
    for seat in ("p1", "p2"):
        wins = [outcome for (g,s),outcome in deal_result.items() if s == seat and g in train_groups]
        baseline[seat] = (sum(wins) + 1) / (len(wins) + 2)
    return train, valid, baseline


def use_simulator_prior(rows, train_size, values, weights, device):
    """Gate a pre-trained frozen outcome predictor on out-of-fold training deals only."""
    if not weights or any(len(r)<8 or r[7] is None for r in rows):
        return values, {"status":"unavailable"}
    prior=json.loads(Path(weights).read_bytes())
    if prior["encoder"]!="opai-board-value-v1":
        raise ValueError("Incompatible simulator value encoder")
    deal_keys={hashlib.sha256(("deal/"+r[5]).encode()).hexdigest() for r in rows}
    if deal_keys.intersection(prior["corpusGroups"]):
        return values, {"status":"overlapping-deal","datasetVersion":prior["datasetVersion"]}
    model=network(prior,device).eval()
    with torch.inference_mode():
        pred=np.concatenate([model(torch.tensor(np.stack([r[7] for r in rows[i:i+1024]]),device=device)).flatten().sigmoid().cpu().numpy()
                             for i in range(0,len(rows),1024)])
    blend=.75*values+.25*pred
    # Weight every deal equally, independent of its length or acting seat.
    deals={}
    for i,r in enumerate(rows[:train_size]):
        deals.setdefault(r[5],[]).append(i)
    actual=np.array([r[3] for r in rows])
    def score(x):
        return float(np.mean([np.mean((x[ids]-actual[ids])**2) for ids in deals.values()]))
    baseline,candidate=score(values),score(blend)
    accepted=candidate<baseline
    return (blend if accepted else values), {"status":"used" if accepted else "retained-crossfit","priorWeight":.25 if accepted else 0,
        "outOfFoldDealBrier":baseline,"blendedOutOfFoldDealBrier":candidate,"datasetVersion":prior["datasetVersion"]}


def crossfit_advantages(train, valid, seed, device, trace_decay=.9, simulator_prior=None):
    """Estimate state value on different training deals than each scored trajectory."""
    train_size=len(train)
    rows=train+valid
    # Roger v2 prefix: turn, two resource summaries, hand and board inventories.
    states=torch.tensor(np.stack([r[0][0,:75] for r in rows]),device=device)
    returns=torch.tensor([r[3] for r in train],dtype=torch.float32,device=device)
    folds=np.array([int.from_bytes(hashlib.sha256(str(r[5]).encode()).digest()[:4],"little")%3 for r in train])
    if set(folds)!={0,1,2}:
        raise ValueError("Need three independent deal folds to estimate state value")
    values=np.zeros(len(rows))
    for fold in range(3):
        torch.manual_seed(seed+fold)
        critic=nn.Sequential(nn.Linear(75,64),nn.ReLU(),nn.Linear(64,1)).to(device)
        optimizer=torch.optim.AdamW(critic.parameters(),lr=.001)
        fit_ids=torch.as_tensor(np.flatnonzero(folds!=fold),device=device)
        held_ids=np.flatnonzero(folds==fold)
        for _ in range(4):
            for ids in fit_ids[torch.randperm(len(fit_ids),device=device)].split(256):
                batch_started=time.monotonic()
                loss=nn.functional.binary_cross_entropy_with_logits(critic(states[ids]).flatten(),returns[ids])
                optimizer.zero_grad(set_to_none=True)
                loss.backward()
                optimizer.step()
                if device=="cuda":pacer.finish(batch_started,torch.cuda.synchronize)
        with torch.no_grad():
            values[held_ids]=critic(states[held_ids]).flatten().sigmoid().cpu().numpy()
            values[train_size:]+=critic(states[train_size:]).flatten().sigmoid().cpu().numpy()/3
    values,transfer=use_simulator_prior(rows,train_size,values,simulator_prior,device)
    by_game={}
    for i,row in enumerate(rows):
        by_game.setdefault((row[5],row[4]),[]).append(i)
    advantages=np.zeros(len(rows))
    for indices in by_game.values():
        next_value=rows[indices[-1]][3]
        following=0.
        for i in reversed(indices):
            following=next_value-values[i]+trace_decay*following
            advantages[i]=following
            next_value=values[i]
    enriched=[(*row[:6],float(a),row[6] if len(row)>6 else None) for row,a in zip(rows,advantages)]
    brier=np.mean((values[train_size:]-np.array([r[3] for r in valid]))**2)
    return enriched[:train_size],enriched[train_size:],{"validationBrier":float(brier),"folds":3,"lambda":trace_decay,"simulatorPrior":transfer}


def historical_preferences(rollouts, meta, model, seed, device):
    """Recover matched terminal comparisons from earlier deals in this lane, separately from on-policy returns."""
    folder=rollouts.parent
    if not folder.name.startswith("r") or not folder.name[1:].isdigit() or not meta.get("boundedUpdate"):
        return None
    sources=sorted(p for p in folder.parent.glob("r*/games.jsonl.meta.json") if p.parent.name<folder.name)[-6:]
    preferences=[]
    digests=[]
    mean=np.asarray(model["mean"],dtype=np.float32)
    scale=np.asarray(model["scale"],dtype=np.float32)
    for source in sources:
        old=json.loads(source.read_bytes())
        if (old.get("trainingOpponent")!=meta["trainingOpponent"] or old.get("engineSha")!=meta["engineSha"]
                or old["encoderVersion"]!=meta["encoderVersion"] or not old.get("contrasts")):
            continue
        digest=hashlib.sha256()
        with (source.parent/"games.jsonl").open("rb") as stream:
            for line in stream:
                digest.update(line)
                if b'"branch":' not in line:
                    continue
                row=json.loads(line)
                # Training groups only. Future comparisons use independent games.
                if common.teacher_validation_group(row["group"],seed):
                    continue
                branch=row["branch"]
                wins=branch["wins"]
                if wins[0]==wins[1]:
                    continue
                indices=branch["alternatives"] if wins[0] else branch["alternatives"][::-1]
                x=np.asarray([row["features"][i] for i in indices],dtype=np.float32)
                preferences.append(np.clip((x-mean)/scale,-8,8))
        if digest.hexdigest()!=old["dataSha256"]:
            raise ValueError("Historical preference capture changed")
        digests.append(digest.hexdigest())
    if not preferences:return None
    return torch.tensor(np.stack(preferences),device=device),digests


def improve_preferences(policy,reference,optimizer,replay):
    if replay is None:return
    examples,_=replay
    for ids in torch.randperm(len(examples),device=examples.device).split(64):
        inputs=examples[ids]
        with torch.no_grad():
            base=reference(inputs).squeeze(-1)
        scores=policy(inputs).squeeze(-1)
        # Learn relative to the known starting preference; keep the ordinary action scores close.
        delta=scores-base
        loss=.2*nn.functional.softplus(-(delta[:,0]-delta[:,1])).mean()+delta.square().mean()
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        nn.utils.clip_grad_norm_(policy.parameters(),.5)
        optimizer.step()


def ppo_loss(logits, ref_logits, mask, choices, old_logp, advantages, clip, kl_coeff):
    logp = logits.masked_fill(mask, -torch.inf).log_softmax(1)
    ref = ref_logits.masked_fill(mask, -torch.inf).log_softmax(1)
    selected = logp.gather(1, choices[:, None]).squeeze(1)
    ratio = (selected - old_logp).exp()
    surrogate = torch.minimum(ratio * advantages, ratio.clamp(1-clip, 1+clip) * advantages)
    # Exact KL on the original legal menu, ignoring padding.
    differences = logp.masked_fill(mask, 0.) - ref.masked_fill(mask, 0.)
    kl = (logp.exp() * differences).sum(1)
    anchor_error = (ref.gather(1, choices[:, None]).squeeze(1) - old_logp).abs()
    return -surrogate.mean() + kl_coeff * kl.mean(), kl, surrogate, anchor_error, ratio


def run_epoch(policy, reference, dataset, args, rng, baseline, device, optimizer=None):
    order = list(range(len(dataset)))
    if optimizer:
        rng.shuffle(order)
    batches = []
    for i in range(0, len(order), args.batch_size * 8):
        bucket = sorted(order[i:i+args.batch_size*8], key=lambda j: len(dataset[j][0]))
        batches.extend(bucket[j:j+args.batch_size] for j in range(0, len(bucket), args.batch_size))
    if optimizer:
        rng.shuffle(batches)
    means = {"loss": 0., "kl": 0., "surrogate": 0., "clipFraction": 0.}
    max_error = 0.
    for ids in batches:
        batch_started=time.monotonic()
        rows = [dataset[i] for i in ids]
        lengths = [len(r[0]) for r in rows]
        x = np.zeros((len(rows), max(lengths), rows[0][0].shape[1]), dtype=np.float32)
        for i, row in enumerate(rows):
            x[i, :lengths[i]] = row[0]
        x = torch.from_numpy(x).to(device)
        mask = torch.arange(max(lengths), device=device)[None, :] >= torch.tensor(lengths, device=device)[:, None]
        choices = torch.tensor([r[1] for r in rows], device=device)
        old = torch.tensor([r[2] for r in rows], device=device)
        advantages = torch.tensor([r[6] if len(r)>7 else r[3] - baseline[r[4]] for r in rows], device=device)
        with torch.no_grad():
            anchor_logits = reference(x).squeeze(-1) / args.temperature
        with torch.set_grad_enabled(optimizer is not None):
            logits = policy(x).squeeze(-1) / args.temperature
            loss, kl, surrogate, error, ratio = ppo_loss(logits, anchor_logits, mask, choices, old, advantages, args.clip, args.kl)
            prefs=[(i,r[7]) for i,r in enumerate(rows) if len(r)>7 and r[7] is not None]
            if prefs:
                ix=[i for i,_ in prefs]
                win=[v[0] for _,v in prefs]
                lose=[v[1] for _,v in prefs]
                pair_loss=nn.functional.softplus(logits[ix,lose]-logits[ix,win])
                loss=loss+1.5*pair_loss.sum()/len(rows)
            current_error = error.max().item()
            if current_error > .002:
                raise ValueError(f"Recorded behavior log probability does not match action and model ({current_error:.6f})")
            max_error = max(max_error, current_error)
            if optimizer:
                optimizer.zero_grad(set_to_none=True)
                loss.backward()
                nn.utils.clip_grad_norm_(policy.parameters(), .5)
                optimizer.step()
        for key, number in (("loss", loss.item()), ("kl", kl.mean().item()), ("surrogate", surrogate.mean().item()),
                            ("clipFraction", ((ratio-1).abs() > args.clip).float().mean().item())):
            means[key] += len(rows) * number
        if device=="cuda":pacer.finish(batch_started,torch.cuda.synchronize)
    return {**{k: v/len(dataset) for k,v in means.items()}, "maxBehaviorLogPError": max_error}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("rollouts", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--epochs", type=int, default=4)
    parser.add_argument("--batch-size", type=int, default=96)
    parser.add_argument("--lr", type=float, default=.00006)
    parser.add_argument("--clip", type=float, default=.15)
    parser.add_argument("--kl", type=float, default=.25)
    parser.add_argument("--max-kl", type=float, default=.025)
    parser.add_argument("--device", choices=["cpu","cuda"], default="cpu")
    parser.add_argument("--seed", type=int, default=620)
    parser.add_argument("--simulator-prior", type=Path, help="Frozen public-board outcome predictor from completed simulator matches")
    args = parser.parse_args()
    if (min(args.epochs, args.batch_size, args.lr, args.max_kl) <= 0 or not 0 < args.clip < 1 or args.kl < 0):
        parser.error("Invalid PPO hyperparameters")
    torch.set_num_threads(2)
    torch.manual_seed(args.seed)
    torch.backends.cuda.matmul.allow_tf32 = False
    rng = random.Random(args.seed)
    model_bytes = args.source.read_bytes()
    model = json.loads(model_bytes)
    meta = json.loads(Path(str(args.rollouts) + ".meta.json").read_text())
    if (meta["modelSha"] != hashlib.sha256(model_bytes).hexdigest() or meta["behavior"] != "stochastic_neural_softmax"
            or meta["encoderVersion"] != model["encoderVersion"]):
        raise ValueError("Dataset was generated by a different behavior policy")
    args.temperature = float(meta["temperature"])
    train, valid, baseline = read_data(args.rollouts, model, meta, args.seed)
    value_stats=None
    if meta.get("valueBaseline")=="deal-crossfit-v1":
        train,valid,value_stats=crossfit_advantages(train,valid,args.seed,args.device,simulator_prior=args.simulator_prior)
    policy = network(model, args.device)
    reference = network(model, args.device).requires_grad_(False)
    replay=historical_preferences(args.rollouts,meta,model,args.seed,args.device)
    optimizer = torch.optim.Adam(policy.parameters(), lr=args.lr)
    args.output.mkdir(parents=True, exist_ok=True)
    result = {"algorithm":"on-policy PPO with clipped policy ratios and exact KL anchor", "sourceSha256":meta["modelSha"],
              "collection":meta, "trainDeals":len({r[5] for r in train}), "validationDeals":len({r[5] for r in valid}),
              "trainDecisions":len(train), "validationDecisions":len(valid), "winBaselineBySeat":baseline,
              "settings":{k:getattr(args,k) for k in ("lr","clip","kl","max_kl","temperature","seed","device","batch_size")},
              "diskBackedFeatures":pacer.spilled,"valueBaseline":value_stats,"historicalPreferenceRows":0 if replay is None else len(replay[0]),
              "preferenceSources":[] if replay is None else replay[1], "epochs":[]}
    initial = run_epoch(policy, reference, valid, args, rng, baseline, args.device)
    # The match benchmark protects the incumbent. Allow a bounded challenger to be
    # tested even if the noisy, short-horizon validation surrogate declines.
    best = float("inf") if meta.get("boundedUpdate") else initial["loss"]
    result.update(initial=initial,bestEpoch=0)
    common.atomic_write(args.output/"model.json", lambda tmp: tmp.write_bytes(model_bytes))
    for n in range(1,args.epochs+1):
        training = run_epoch(policy, reference, train, args, rng, baseline, args.device, optimizer)
        improve_preferences(policy,reference,optimizer,replay)
        validation = run_epoch(policy, reference, valid, args, rng, baseline, args.device)
        row = {"epoch":n,"training":training,"validation":validation}
        result["epochs"].append(row)
        if validation["kl"] <= args.max_kl and validation["loss"] < best:
            best = validation["loss"]
            result["bestEpoch"] = n
            updated = {**model, "objective":"on_policy_ppo", "behaviorSha256":meta["modelSha"],"ppoEpoch":n,
                       "layers":[{"weight":m.weight.detach().cpu().tolist(),"bias":m.bias.detach().cpu().tolist()}
                                 for m in policy if isinstance(m,nn.Linear)]}
            common.json_file(args.output/"model.json", updated)
        common.json_file(args.output/"ppo-metrics.json",result)
        print(json.dumps(row),flush=True)
        if validation["kl"] > args.max_kl:
            break
    print(json.dumps({k:result[k] for k in ("trainDeals","validationDeals","trainDecisions","validationDecisions","bestEpoch")}),flush=True)


if __name__=="__main__":
    main()
