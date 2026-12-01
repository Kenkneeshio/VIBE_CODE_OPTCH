"""One on-policy PPO iteration against a frozen opponent using completed game returns."""
import argparse
import hashlib
import importlib.util
import json
import math
import random
from pathlib import Path

import numpy as np
import torch
from torch import nn

spec = importlib.util.spec_from_file_location("neural_train", Path(__file__).with_name("neural-train.py"))
common = importlib.util.module_from_spec(spec)
spec.loader.exec_module(common)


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
    rows, completed, deal_result = [], {}, {}
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for line in stream:
            digest.update(line)
            row = json.loads(line)
            x = np.asarray(row["features"], dtype=np.float32)
            group, seat, outcome, index = row["group"], row["seat"], row["outcome"], row["played"]
            if (x.ndim != 2 or x.shape[1] != len(mean) or len(x) < 2 or not np.isfinite(x).all()
                    or not isinstance(index, int) or not 0 <= index < len(x) or seat not in ("p1", "p2")
                    or outcome not in (0, 1) or not math.isfinite(row["oldLogP"]) or row["oldLogP"] > 1e-9):
                raise ValueError("Invalid on-policy transition")
            if deal_result.setdefault(group, (seat, outcome)) != (seat, outcome):
                raise ValueError("Inconsistent payoff within game")
            if "replay" in row:
                replay = row["replay"]
                if group in completed or replay["group"] != group or replay["student"] != seat or replay["winner"] not in ("p1", "p2"):
                    raise ValueError("Invalid completed game record")
                completed[group] = int(replay["winner"] == seat)
            x -= mean
            x /= scale
            np.clip(x, -8, 8, out=x)
            rows.append((x, index, row["oldLogP"], outcome, seat, group))
    if meta.get("dataSha256") and digest.hexdigest() != meta["dataSha256"]:
        raise ValueError("Rollout SHA differs from collection manifest")
    if (len(rows) != meta["decisions"] or len(completed) != meta["games"] or set(completed) != set(deal_result)
            or any(outcome != completed[g] for g, (_, outcome) in deal_result.items())):
        raise ValueError("Incomplete rollout file")
    train = [r for r in rows if not common.teacher_validation_group(r[-1], seed)]
    valid = [r for r in rows if common.teacher_validation_group(r[-1], seed)]
    if not train or not valid:
        raise ValueError("Both training and validation deals are required")
    train_groups = {r[-1] for r in train}
    # A constant per seat removes first-player advantage without using held-out returns.
    baseline = {}
    for seat in ("p1", "p2"):
        wins = [outcome for g, (s, outcome) in deal_result.items() if s == seat and g in train_groups]
        baseline[seat] = (sum(wins) + 1) / (len(wins) + 2)
    return train, valid, baseline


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
        rows = [dataset[i] for i in ids]
        lengths = [len(r[0]) for r in rows]
        x = np.zeros((len(rows), max(lengths), rows[0][0].shape[1]), dtype=np.float32)
        for i, row in enumerate(rows):
            x[i, :lengths[i]] = row[0]
        x = torch.from_numpy(x).to(device)
        mask = torch.arange(max(lengths), device=device)[None, :] >= torch.tensor(lengths, device=device)[:, None]
        choices = torch.tensor([r[1] for r in rows], device=device)
        old = torch.tensor([r[2] for r in rows], device=device)
        advantages = torch.tensor([r[3] - baseline[r[4]] for r in rows], device=device)
        with torch.no_grad():
            anchor_logits = reference(x).squeeze(-1) / args.temperature
        with torch.set_grad_enabled(optimizer is not None):
            logits = policy(x).squeeze(-1) / args.temperature
            loss, kl, surrogate, error, ratio = ppo_loss(logits, anchor_logits, mask, choices, old, advantages, args.clip, args.kl)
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
    policy = network(model, args.device)
    reference = network(model, args.device).requires_grad_(False)
    optimizer = torch.optim.Adam(policy.parameters(), lr=args.lr)
    args.output.mkdir(parents=True, exist_ok=True)
    result = {"algorithm":"on-policy PPO with clipped policy ratios and exact KL anchor", "sourceSha256":meta["modelSha"],
              "collection":meta, "trainDeals":len({r[-1] for r in train}), "validationDeals":len({r[-1] for r in valid}),
              "trainDecisions":len(train), "validationDecisions":len(valid), "winBaselineBySeat":baseline,
              "settings":{k:getattr(args,k) for k in ("lr","clip","kl","max_kl","temperature","seed","device","batch_size")},
              "epochs":[]}
    initial = run_epoch(policy, reference, valid, args, rng, baseline, args.device)
    best = initial["loss"]
    result.update(initial=initial,bestEpoch=0)
    common.atomic_write(args.output/"model.json", lambda tmp: tmp.write_bytes(model_bytes))
    for n in range(1,args.epochs+1):
        training = run_epoch(policy, reference, train, args, rng, baseline, args.device, optimizer)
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
