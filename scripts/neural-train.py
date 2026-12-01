"""Train a legal-action neural policy from choices in won games. Requires NumPy and PyTorch."""
import argparse
import hashlib
import json
import math
import os
import random
from pathlib import Path

import numpy as np
import torch
from torch import nn


MODEL_NAME = "localopaimodelv0"


def atomic_write(path, writer):
    tmp = path.with_name(path.name + ".tmp")
    writer(tmp)
    os.replace(tmp, path)


def json_file(path, data):
    atomic_write(path, lambda tmp: tmp.write_text(json.dumps(data, allow_nan=False), encoding="utf-8"))


def teacher_validation_group(group, seed):
    # Stable across additions, reordering and later DAgger iterations.
    key = json.dumps([seed, group], ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return int.from_bytes(hashlib.sha256(key).digest()[:8], "big") % 5 == 0


def correction_impact(row):
    """Use only labels supported by explicit adjudication or complete matched rollouts."""
    chosen, played, teacher = row["chosen"], row.get("played"), row.get("teacherChosen")
    seat = row.get("seat")
    proof = row.get("terminalRescue") or {}
    if (seat in (0, 1) and chosen == teacher and played is not None and played != chosen
            and proof.get("method") == "resolved-zero-life-leader-counter-v1"
            and proof.get("defendedSeat") == f"p{seat + 1}"
            and proof.get("studentWinner") == f"p{2 - seat}" and proof.get("resolvedWinner", False) is None
            and proof.get("teacherIndex") == chosen and proof.get("playedIndex") == played
            and proof.get("defendedPower", 0) > proof.get("attackingPower", 0)):
        return "terminalRescue"
    branch = row.get("branch") or {}
    if (chosen != teacher and teacher is not None and branch.get("teacherIndex") == teacher
            and branch.get("chosen") == chosen and branch.get("method") == "matched-hidden-samples-terminal-rollout-v1"):
        comparisons = {r["index"]: r["outcomes"] for r in branch.get("comparisons", [])}
        before, after = comparisons.get(teacher, []), comparisons.get(chosen, [])
        if (len(before) == len(after) == branch.get("samples") and len(before) >= 2
                and all(x in (0, 1) for x in before + after) and sum(after) - sum(before) >= 2):
            return "branchOverride"
    return "ordinary"


def load_rows(path, seed, objective, deal_prefix=""):

    digest = hashlib.sha256()
    rows = []
    features = None
    total = 0
    games = set()
    with path.open("rb") as stream:
        for line in stream:
            if not line.strip():
                continue
            digest.update(line)
            item = json.loads(line)
            group = item.get("group", f"{deal_prefix}/{item['game']}" if deal_prefix else item["game"])
            games.add(group)
            total += 1
            outcome = item.get("outcome")
            if outcome not in ((0, 1, None) if objective == "teacher" else (0, 1)):
                raise ValueError(f"Invalid outcome on row {total}")
            if (objective == "imitation" and not outcome) or len(item["features"]) < 2:
                continue
            actions = np.asarray(item["features"], dtype=np.float32)
            chosen = item.get("played", item["chosen"]) if objective == "outcome" else item["chosen"]
            if (actions.ndim != 2 or actions.shape[1] == 0 or not np.isfinite(actions).all()
                    or type(chosen) is not int or not 0 <= chosen < len(actions)):
                raise ValueError(f"Invalid legal-action features or label on row {total}")
            if features is None:
                features = actions.shape[1]
            if actions.shape[1] != features:
                raise ValueError(f"Feature width changed on row {total}")
            rows.append((actions, chosen, group, outcome, correction_impact(item) if objective == "teacher" else "ordinary"))
    groups = sorted({row[2] for row in rows}, key=str)
    if len(groups) < 2:
        raise ValueError("Training needs decisions from at least two independent game groups")
    if objective == "teacher":
        validation = {g for g in groups if teacher_validation_group(g, seed)}
        if not validation or len(validation) == len(groups):
            raise ValueError("Need more independent deals for the deterministic teacher holdout")
    else:
        random.Random(seed).shuffle(groups)
        validation = set(groups[:max(1, round(len(groups) * .2))])
    train = [row for row in rows if row[2] not in validation]
    valid = [row for row in rows if row[2] in validation]
    return train, valid, {"sha256": digest.hexdigest(), "sourceDecisions": total,
                         "groups": len(games), "trainingGroups": len(groups) - len(validation),
                         "validationGroups": len(validation), "trainingDecisions": len(train),
                         "validationDecisions": len(valid), "features": features}


def normalization(train):
    # Stream the sufficient statistics to bound memory and exclude held-out games.
    width = train[0][0].shape[1]
    sums = np.zeros(width, dtype=np.float64)
    squares = np.zeros(width, dtype=np.float64)
    n = 0
    for actions, *_ in train:
        sums += actions.sum(axis=0, dtype=np.float64)
        squares += np.square(actions, dtype=np.float64).sum(axis=0)
        n += len(actions)
    mean = sums / n
    scale = np.sqrt(np.maximum(0, squares / n - mean ** 2))
    scale[scale < 1e-5] = 1.0
    return mean.astype(np.float32), scale.astype(np.float32)


def epoch(policy, rows, device, batch, rng, optimizer=None, impact_weights=None):
    training = optimizer is not None
    policy.train(training)
    order = list(range(len(rows)))
    if training:
        rng.shuffle(order)
    # Bucket similar menu sizes locally. Long attack menus otherwise waste GPU time on padding.
    buckets = []
    for start in range(0, len(order), batch * 12):
        chunk = sorted(order[start:start + batch * 12], key=lambda i: len(rows[i][0]))
        buckets.extend(chunk[j:j+batch] for j in range(0, len(chunk), batch))
    if training:
        rng.shuffle(buckets)
    nll = hits = baseline = baseline_hits = 0.
    high = {"terminalRescue": [0, 0, 0.], "branchOverride": [0, 0, 0.]}
    impact_weights = impact_weights or {}
    with torch.set_grad_enabled(training):
        for indices in buckets:
            subset = [rows[i] for i in indices]
            sizes = [len(row[0]) for row in subset]
            width = max(sizes)
            x = np.zeros((len(indices), width, subset[0][0].shape[1]), dtype=np.float32)
            for j, (actions, *_) in enumerate(subset):
                x[j, :len(actions)] = actions
            scores = policy(torch.from_numpy(x).to(device)).squeeze(-1)
            mask = torch.arange(width, device=device)[None, :] >= torch.tensor(sizes, device=device)[:, None]
            scores = scores.masked_fill(mask, float("-inf"))
            target = torch.tensor([row[1] for row in subset], device=device)
            losses = nn.functional.cross_entropy(scores, target, reduction="none")
            correct = scores.argmax(1) == target
            categories = [r[4] if len(r) > 4 else "ordinary" for r in subset]
            weights = torch.tensor([impact_weights.get(k, 1.) for k in categories], device=device)
            loss = (losses * weights).sum() / weights.sum() if training else losses.mean()
            for name, totals in high.items():
                members = [j for j, category in enumerate(categories) if category == name]
                if members:
                    totals[0] += len(members)
                    totals[1] += correct[members].sum().item()
                    totals[2] += losses[members].sum().item()
            if training:
                optimizer.zero_grad(set_to_none=True)
                loss.backward()
                nn.utils.clip_grad_norm_(policy.parameters(), 1.)
                optimizer.step()
            nll += losses.detach().sum().item()
            hits += correct.sum().item()
            baseline += sum(math.log(n) for n in sizes)
            baseline_hits += sum(1/n for n in sizes)
    return {"loss": nll / len(rows), "top1": hits / len(rows),
            "uniformLoss": baseline / len(rows), "uniformTop1": baseline_hits / len(rows),
            "highImpact": {k: {"count": n, "correct": h, "top1": h/n if n else None,
                               "loss": loss/n if n else None} for k, (n, h, loss) in high.items()}}


def auc(labels, scores):
    # Midranks handle ties (common when identical public observations recur).
    positives = labels.sum()
    negatives = len(labels) - positives
    if positives == 0 or negatives == 0:
        return None
    order = np.argsort(scores, kind="stable")
    ordered = scores[order]
    starts = np.r_[0, np.flatnonzero(ordered[1:] != ordered[:-1]) + 1]
    ends = np.r_[starts[1:], len(labels)]
    ranks = np.repeat((starts + ends + 1) / 2, ends - starts)
    return float((ranks[labels[order] == 1].sum() - positives * (positives + 1) / 2) / (positives * negatives))


def outcome_epoch(policy, rows, device, batch, rng, optimizer=None):
    training = optimizer is not None
    policy.train(training)
    order = list(range(len(rows)))
    if training:
        rng.shuffle(order)
    predictions, outcomes = [], []
    loss_sum = 0.
    with torch.set_grad_enabled(training):
        for i in range(0, len(order), batch):
            subset = [rows[j] for j in order[i:i+batch]]
            inputs = np.stack([actions[chosen] for actions, chosen, *_ in subset])
            labels = np.asarray([row[3] for row in subset], dtype=np.float32)
            target = torch.from_numpy(labels).to(device)
            logits = policy(torch.from_numpy(inputs).to(device)).squeeze(-1)
            loss = nn.functional.binary_cross_entropy_with_logits(logits, target)
            if training:
                optimizer.zero_grad(set_to_none=True)
                loss.backward()
                nn.utils.clip_grad_norm_(policy.parameters(), 1.)
                optimizer.step()
            predictions.extend(logits.detach().sigmoid().cpu().tolist())
            outcomes.extend(labels)
            loss_sum += loss.item() * len(labels)
    predictions, outcomes = np.asarray(predictions), np.asarray(outcomes)
    return {"loss": loss_sum / len(rows), "auc": auc(outcomes, predictions),
            "brier": float(np.mean((predictions - outcomes) ** 2)),
            "outcomeFrequency": float(outcomes.mean()), "meanPrediction": float(predictions.mean()),
            "balancedCoinBrier": .25, "balancedCoinLoss": math.log(2)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=Path(".cache/neural/train.jsonl"))
    parser.add_argument("--output-dir", type=Path, default=Path(".cache/neural"))
    parser.add_argument("--objective", choices=("imitation", "outcome", "teacher"), default="imitation")
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    parser.add_argument("--epochs", type=int, default=8)
    parser.add_argument("--batch-size", type=int, default=128)
    parser.add_argument("--init-model", type=Path, help="Initialize teacher training from a compatible v2 JSON model, freezing its normalization and deal split")
    parser.add_argument("--terminal-rescue-weight", type=float, default=3.)
    parser.add_argument("--branch-override-weight", type=float, default=2.)
    parser.add_argument("--seed", type=int, default=620)
    args = parser.parse_args()
    weights = {"terminalRescue": args.terminal_rescue_weight, "branchOverride": args.branch_override_weight}
    if any(not math.isfinite(w) or w <= 0 for w in weights.values()):
        parser.error("Correction weights must be positive and finite")
    if args.epochs < 1 or args.batch_size < 1:
        parser.error("epochs and batch size must be positive")
    device = args.device
    if device == "auto":
        device = "cuda" if torch.cuda.is_available() else "cpu"
    torch.set_num_threads(min(4, os.cpu_count() or 1))
    torch.manual_seed(args.seed)
    rng = random.Random(args.seed)
    metadata_path = args.input.with_name(args.input.name + ".meta.json")
    collection = json.loads(metadata_path.read_text(encoding="utf-8")) if metadata_path.exists() else {}
    train, valid, stats = load_rows(args.input, args.seed, args.objective, collection.get("seed","") if args.objective == "teacher" else "")
    if collection and (collection.get("dimension") != stats["features"] or collection.get("decisions") != stats["sourceDecisions"]):
        raise ValueError("Collector metadata does not match training dataset")
    initial = None
    if args.init_model:
        initial = json.loads(args.init_model.read_text(encoding="utf-8"))
        if (args.objective != "teacher" or initial.get("model") != MODEL_NAME
                or initial.get("encoderVersion") != "roger-public-v2"
                or collection.get("encoderVersion") != initial["encoderVersion"]
                or initial.get("seed") != args.seed or initial.get("split") != "deal-hash-v1"):
            raise ValueError("Warm-start requires v2 teacher models and identical deal-split seed")
        mean, scale = (np.asarray(initial[key], dtype=np.float32) for key in ("mean", "scale"))
        if (mean.shape != (stats["features"],) or scale.shape != mean.shape or np.any(scale <= 0)
                or not np.isfinite(mean).all() or not np.isfinite(scale).all()):
            raise ValueError("Incompatible warm-start feature normalization")
    else:
        mean, scale = normalization(train)
    for actions, *_ in train + valid:
        actions -= mean
        actions /= scale
        np.clip(actions, -8., 8., out=actions)
    layers = nn.Sequential(nn.Linear(len(mean), 96), nn.ReLU(), nn.Linear(96, 48),
                           nn.ReLU(), nn.Linear(48, 1)).to(device)
    if initial:
        linear = [m for m in layers if isinstance(m, nn.Linear)]
        if len(initial["layers"]) != len(linear):
            raise ValueError("Incompatible starting model architecture")
        with torch.no_grad():
            for module, saved in zip(linear, initial["layers"]):
                for key in ("weight", "bias"):
                    target = getattr(module, key)
                    source = torch.tensor(saved[key], device=device)
                    if source.shape != target.shape or not torch.isfinite(source).all():
                        raise ValueError("Invalid starting model weights")
                    target.copy_(source)
    optimizer = torch.optim.AdamW(layers.parameters(), lr=.001)
    folder = args.output_dir
    folder.mkdir(parents=True, exist_ok=True)
    history = []
    objectives = {"imitation": "winner_action_imitation", "outcome": "terminal_outcome_prediction",
                  "teacher": "all_seat_teacher_distillation"}
    split = "deal-hash-v1" if args.objective == "teacher" else "seeded-shuffle-v1"
    metrics = {"model": MODEL_NAME, "objective": objectives[args.objective], "split": split,
               "seed": args.seed, "device": torch.cuda.get_device_name() if device == "cuda" else "cpu",
               "dataset": stats, "collection": collection, "epochs": history}
    print(json.dumps({k: v for k, v in metrics.items() if k != "epochs"}), flush=True)
    if args.objective == "teacher":
        metrics["trainingWeights"] = {"ordinary": 1., **weights}
    if initial:
        metrics["initializedFromSha256"] = hashlib.sha256(args.init_model.read_bytes()).hexdigest()
        metrics["initialValidation"] = epoch(layers, valid, device, args.batch_size, rng)
    best = float("inf")
    run_epoch = outcome_epoch if args.objective == "outcome" else epoch
    training_kwargs = {"impact_weights": weights} if args.objective == "teacher" else {}
    for i in range(1, args.epochs + 1):
        result = {"epoch": i,
                  "train": run_epoch(layers, train, device, args.batch_size, rng, optimizer, **training_kwargs),
                  "valid": run_epoch(layers, valid, device, args.batch_size, rng)}
        history.append(result)
        if result["valid"]["loss"] < best:
            best = result["valid"]["loss"]
            metrics["bestEpoch"] = i
            export = {"model": MODEL_NAME, "format": 1, "objective": metrics["objective"],
                      "trainingWeights": metrics.get("trainingWeights"), "encoderVersion": collection.get("encoderVersion"), "split": split, "epoch": i, "datasetSha256": stats["sha256"], "seed": args.seed,
                      "mean": mean.tolist(), "scale": scale.tolist(),
                      "layers": [{"weight": m.weight.detach().cpu().tolist(), "bias": m.bias.detach().cpu().tolist()}
                                 for m in layers if isinstance(m, nn.Linear)]}
            json_file(folder / "model.json", export)
            atomic_write(folder / "best.pt", lambda p: torch.save(
                {"model": MODEL_NAME, "epoch": i, "state": layers.state_dict(), "optimizer": optimizer.state_dict(),
                 "mean": mean.tolist(), "scale": scale.tolist(), "dataset": stats}, p))
        json_file(folder / "metrics.json", metrics)
        print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
