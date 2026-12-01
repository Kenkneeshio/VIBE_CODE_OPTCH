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


def load_rows(path, seed, objective):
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
            group = item.get("group", item["game"])
            games.add(group)
            total += 1
            if item["outcome"] not in (0, 1):
                raise ValueError(f"Invalid outcome on row {total}")
            if (objective == "imitation" and not item["outcome"]) or len(item["features"]) < 2:
                continue
            actions = np.asarray(item["features"], dtype=np.float32)
            chosen = item["chosen"]
            if (actions.ndim != 2 or actions.shape[1] == 0 or not np.isfinite(actions).all()
                    or not 0 <= chosen < len(actions)):
                raise ValueError(f"Invalid legal-action features or label on row {total}")
            if features is None:
                features = actions.shape[1]
            if actions.shape[1] != features:
                raise ValueError(f"Feature width changed on row {total}")
            rows.append((actions, chosen, group, item["outcome"]))
    groups = sorted({row[2] for row in rows}, key=str)
    if len(groups) < 2:
        raise ValueError("Training needs decisions from at least two independent game groups")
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
    for actions, _, _, _ in train:
        sums += actions.sum(axis=0, dtype=np.float64)
        squares += np.square(actions, dtype=np.float64).sum(axis=0)
        n += len(actions)
    mean = sums / n
    scale = np.sqrt(np.maximum(0, squares / n - mean ** 2))
    scale[scale < 1e-5] = 1.0
    return mean.astype(np.float32), scale.astype(np.float32)


def epoch(policy, rows, device, batch, rng, optimizer=None):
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
    with torch.set_grad_enabled(training):
        for indices in buckets:
            subset = [rows[i] for i in indices]
            sizes = [len(row[0]) for row in subset]
            width = max(sizes)
            x = np.zeros((len(indices), width, subset[0][0].shape[1]), dtype=np.float32)
            for j, (actions, _, _, _) in enumerate(subset):
                x[j, :len(actions)] = actions
            scores = policy(torch.from_numpy(x).to(device)).squeeze(-1)
            mask = torch.arange(width, device=device)[None, :] >= torch.tensor(sizes, device=device)[:, None]
            scores = scores.masked_fill(mask, float("-inf"))
            target = torch.tensor([row[1] for row in subset], device=device)
            loss = nn.functional.cross_entropy(scores, target)
            if training:
                optimizer.zero_grad(set_to_none=True)
                loss.backward()
                nn.utils.clip_grad_norm_(policy.parameters(), 1.)
                optimizer.step()
            nll += loss.item() * len(indices)
            hits += (scores.argmax(1) == target).sum().item()
            baseline += sum(math.log(n) for n in sizes)
            baseline_hits += sum(1/n for n in sizes)
    return {"loss": nll / len(rows), "top1": hits / len(rows),
            "uniformLoss": baseline / len(rows), "uniformTop1": baseline_hits / len(rows)}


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
            inputs = np.stack([actions[chosen] for actions, chosen, _, _ in subset])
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
    parser.add_argument("--objective", choices=("imitation", "outcome"), default="imitation")
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    parser.add_argument("--epochs", type=int, default=8)
    parser.add_argument("--batch-size", type=int, default=128)
    parser.add_argument("--seed", type=int, default=620)
    args = parser.parse_args()
    if args.epochs < 1 or args.batch_size < 1:
        parser.error("epochs and batch size must be positive")
    device = args.device
    if device == "auto":
        device = "cuda" if torch.cuda.is_available() else "cpu"
    torch.set_num_threads(min(4, os.cpu_count() or 1))
    torch.manual_seed(args.seed)
    rng = random.Random(args.seed)
    train, valid, stats = load_rows(args.input, args.seed, args.objective)
    metadata_path = args.input.with_name(args.input.name + ".meta.json")
    collection = json.loads(metadata_path.read_text(encoding="utf-8")) if metadata_path.exists() else {}
    if collection and (collection.get("dimension") != stats["features"] or collection.get("decisions") != stats["sourceDecisions"]):
        raise ValueError("Collector metadata does not match training dataset")
    mean, scale = normalization(train)
    for actions, _, _, _ in train + valid:
        actions -= mean
        actions /= scale
        np.clip(actions, -8., 8., out=actions)
    layers = nn.Sequential(nn.Linear(len(mean), 96), nn.ReLU(), nn.Linear(96, 48),
                           nn.ReLU(), nn.Linear(48, 1)).to(device)
    optimizer = torch.optim.AdamW(layers.parameters(), lr=.001)
    folder = args.output_dir
    folder.mkdir(parents=True, exist_ok=True)
    history = []
    metrics = {"model": MODEL_NAME, "objective": "winner_action_imitation" if args.objective == "imitation" else "terminal_outcome_prediction",
               "seed": args.seed, "device": torch.cuda.get_device_name() if device == "cuda" else "cpu",
               "dataset": stats, "collection": collection, "epochs": history}
    print(json.dumps({k: v for k, v in metrics.items() if k != "epochs"}), flush=True)
    best = float("inf")
    run_epoch = outcome_epoch if args.objective == "outcome" else epoch
    for i in range(1, args.epochs + 1):
        result = {"epoch": i,
                  "train": run_epoch(layers, train, device, args.batch_size, rng, optimizer),
                  "valid": run_epoch(layers, valid, device, args.batch_size, rng)}
        history.append(result)
        if result["valid"]["loss"] < best:
            best = result["valid"]["loss"]
            metrics["bestEpoch"] = i
            export = {"model": MODEL_NAME, "format": 1, "objective": metrics["objective"],
                      "encoderVersion": collection.get("encoderVersion"), "epoch": i, "datasetSha256": stats["sha256"], "seed": args.seed,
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
