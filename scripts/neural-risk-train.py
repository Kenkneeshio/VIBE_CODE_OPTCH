"""Learn a bounded terminal-risk adjustment from referee-replayed legal actions.

The two-ReLU clamp folds into the existing action scorer. Inference requires only
the published model and the normal v2 public features.
"""
import argparse
import copy
import hashlib
import importlib.util
import json
from collections import defaultdict
from pathlib import Path

import numpy as np
import torch
from torch import nn


def module(name, filename):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(filename))
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


common = module("neural_train", "neural-train.py")
pto = module("neural_ppo", "neural-ppo.py")
# v2 public fields: Life, DON, hand counter resources, combat totals/targets,
# legal action type, source identity and counter value, affected Leader and shortfall.
COLUMNS = [2, 3, 4, 75, 78, 79, 80, 81, *range(94, 108), *range(108, 123), 138,
           140, 150, 159, 160, 161, 162]


def read_rows(path):
    data = path.read_bytes()
    meta = json.loads(Path(str(path) + ".meta.json").read_text())
    if meta["dataSha256"] != hashlib.sha256(data).hexdigest() or meta["encoderVersion"] != "roger-public-v2":
        raise ValueError("Invalid extraction provenance")
    rows = [json.loads(line) for line in data.splitlines()]
    if len(rows) != meta["rows"]:
        raise ValueError("Incomplete extraction")
    return rows, meta


def tensors(rows, model):
    x = np.asarray([r["x"] for r in rows], dtype=np.float32)
    if x.shape[1] != 200:
        raise ValueError("Expected v2 inputs")
    x = np.clip((x - np.asarray(model["mean"], dtype=np.float32)) / np.asarray(model["scale"], dtype=np.float32), -8., 8.)
    return torch.from_numpy(x), torch.tensor([r["risk"] for r in rows], dtype=torch.float32)


def confusion(y, predicted):
    y = y.astype(bool)
    tp, tn = int(np.sum(y & predicted)), int(np.sum(~y & ~predicted))
    fp, fn = int(np.sum(~y & predicted)), int(np.sum(y & ~predicted))
    return {"TP": tp, "TN": tn, "FP": fp, "FN": fn, "sensitivity": tp/(tp+fn) if tp+fn else None,
            "specificity": tn/(tn+fp) if tn+fp else None}


def fold(base, head, threshold, ramp, strength):
    """Merge the scalar-risk network into the frozen two-hidden-layer MLP."""
    updated = copy.deepcopy(base)
    first, second, third = updated["layers"]
    dense = np.zeros((head[0].out_features, len(base["mean"])))
    dense[:, COLUMNS] = head[0].weight.detach().numpy()
    logits_weight = head[2].weight.detach().numpy()[0].tolist()
    logits_bias = head[2].bias.item()
    prior_width = len(first["weight"])
    first["weight"].extend(dense.tolist())
    first["bias"].extend(head[0].bias.detach().tolist())
    second["weight"] = [row + [0.] * head[0].out_features for row in second["weight"]]
    for shift in (threshold, threshold + ramp):
        second["weight"].append([0.] * prior_width + logits_weight)
        second["bias"].append(logits_bias - shift)
    third["weight"][0].extend([-strength/ramp, strength/ramp])
    return updated


def diagnostics(rows, truth, logit, baseline, adjusted, threshold):
    pred = logit >= threshold
    groups = defaultdict(list)
    for i, r in enumerate(rows):
        if r["kind"] == "urgent":
            groups[(r["group"], r["revision"])].append(i)
    unsafe_before = unsafe_after = 0
    for ids in groups.values():
        unsafe_before += int(truth[ids[np.argmax(baseline[ids])]])
        unsafe_after += int(truth[ids[np.argmax(adjusted[ids])]])
    summary = {"deals": len({r["group"] for r in rows}), "choices": len(rows),
               "all": confusion(truth, pred), "avoidableWindows": len(groups),
               "highestVerifiedChoiceImmediatelyLosesBefore": unsafe_before,
               "highestVerifiedChoiceImmediatelyLosesAfter": unsafe_after, "byMode": {}}
    # Rows within a game share board states. Resample whole deals for uncertainty.
    rng = np.random.default_rng(3210)
    deals = defaultdict(lambda: np.zeros(4, dtype=np.int64))
    for row, actual, expected in zip(rows, pred, truth):
        # TP, TN, FP, FN.
        bucket = (0 if actual else 3) if expected else (2 if actual else 1)
        deals[row["group"]][bucket] += 1
    by_deal = np.stack(list(deals.values()))
    summary["dealsWithAnyRiskError"] = int(np.sum(by_deal[:,2:].sum(axis=1)>0))
    samples = by_deal[rng.integers(0, len(by_deal), size=(2000, len(by_deal)))].sum(axis=1)
    for name, correct, wrong in (("sensitivity",0,3),("specificity",1,2)):
        denom = samples[:,correct] + samples[:,wrong]
        use = denom > 0
        ratios = samples[use,correct] / denom[use]
        summary["all"][name+"DealBootstrap95"] = np.quantile(ratios,[.025,.975]).tolist() if len(ratios) else None
    for mode in ("normal", "matched"):
        ix = np.asarray([r["mode"] == mode for r in rows])
        danger = ix & np.asarray([r["kind"] == "urgent" for r in rows])
        summary["byMode"][mode] = {"all": confusion(truth[ix], pred[ix]),
                                  "avoidableWindowsOnly": confusion(truth[danger], pred[danger])}
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base", type=Path)
    parser.add_argument("training", type=Path)
    parser.add_argument("test", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--additional-training", type=Path, action="append", default=[])
    args = parser.parse_args()
    torch.set_num_threads(2)
    torch.manual_seed(620)
    rng = np.random.default_rng(620)
    base_bytes = args.base.read_bytes()
    base = json.loads(base_bytes)
    if base["encoderVersion"] != "roger-public-v2" or len(base["layers"]) != 3:
        raise ValueError("Requires a v2 two-hidden-layer action scorer")
    historical, train_meta = read_rows(args.training)
    file_hashes = [train_meta["dataSha256"]]
    for path in args.additional_training:
        extra, source = read_rows(path)
        if {r["group"] for r in historical} & {r["group"] for r in extra}:
            raise ValueError("Duplicate historical deals")
        historical.extend(extra)
        train_meta["sources"].extend(source["sources"])
        for name in ("actions","rows","urgent","neutralBattle","otherPhase","unavoidableOrUnproven"):
            train_meta[name] += source[name]
        for mode, count in source["modes"].items():
            train_meta["modes"][mode] += count
        file_hashes.append(source["dataSha256"])
    train_meta["fileHashes"] = file_hashes
    train_meta["dataSha256"] = hashlib.sha256(json.dumps(file_hashes).encode()).hexdigest()
    train = [r for r in historical if not common.teacher_validation_group(r["group"], 620)]
    valid = [r for r in historical if common.teacher_validation_group(r["group"], 620)]
    x, y = tensors(train, base)
    vx, vy = tensors(valid, base)
    head = nn.Sequential(nn.Linear(len(COLUMNS), 24), nn.ReLU(), nn.Linear(24, 1))
    optimizer = torch.optim.AdamW(head.parameters(), lr=.003, weight_decay=.002)
    positives = np.flatnonzero(y.numpy())
    negatives = np.flatnonzero(y.numpy() == 0)
    if min(len(positives), len(negatives), int(vy.sum())) == 0:
        raise ValueError("Requires both risk classes and held-out positive examples")
    # Sampling balanced classes emphasizes a rare event. Calibration uses the original menus.
    best = float("inf")
    history = []
    for epoch in range(1, 49):
        indices = np.concatenate([rng.permutation(negatives), rng.choice(positives, len(negatives))])
        rng.shuffle(indices)
        for i in range(0, len(indices), 128):
            selected = indices[i:i+128]
            z = head(x[selected][:, COLUMNS]).squeeze(-1)
            loss = nn.functional.binary_cross_entropy_with_logits(z, y[selected])
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
        with torch.no_grad():
            z = head(vx[:, COLUMNS]).squeeze(-1)
            per = nn.functional.binary_cross_entropy_with_logits(z, vy, reduction="none")
            vloss = (.5 * (per[vy == 1].mean() + per[vy == 0].mean())).item()
        history.append(vloss)
        if vloss < best:
            best = vloss
            best_epoch = epoch
            best_state = copy.deepcopy(head.state_dict())
    head.load_state_dict(best_state)
    scorer = pto.network(base, "cpu").eval()
    with torch.no_grad():
        vz = head(vx[:, COLUMNS]).squeeze(-1).numpy()
        train_scores = scorer(x).squeeze(-1).numpy()
    # Start penalizing only beyond the specified validation safe-action percentile.
    threshold = max(0., float(np.quantile(vz[vy.numpy()==0], .9975)))
    ramp = 1.
    cases = defaultdict(list)
    for i, r in enumerate(train):
        if r["kind"] == "urgent":
            cases[(r["group"], r["revision"])].append(i)
    margin = [max(train_scores[i] for i in ids if y[i] == 1) - max(train_scores[i] for i in ids if y[i] == 0) for ids in cases.values()]
    strength = float(np.clip(np.quantile(margin, .9) + 1, 5., 12.))
    updated = fold(base, head, threshold, ramp, strength)
    updated["auxiliaryTerminalRisk"] = {
        "format":"folded-bounded-public-risk-v1","baseSha256":hashlib.sha256(base_bytes).hexdigest(),
        "dataSha256":train_meta["dataSha256"],"trainingSources":train_meta["sources"],"encoder":base["encoderVersion"],
        "bestEpoch":best_epoch,"columns":COLUMNS,"threshold":threshold,"ramp":ramp,"maxPenalty":strength,
        "label":"immediate terminal defeat when an offered defense demonstrably survived the same battle"}
    updated["objective"] = "teacher_with_terminal_risk_auxiliary"
    args.directory.mkdir(parents=True, exist_ok=True)
    common.json_file(args.directory/"model.json", updated)
    # The independent test only becomes visible after the candidate has been frozen.
    test, test_meta = read_rows(args.test)
    if {r["group"] for r in historical} & {r["group"] for r in test}:
        raise ValueError("Test deals overlap training or validation")
    if not all(test_meta["modes"].get(m) for m in ("matched", "normal")):
        raise ValueError("Test must exercise independent and identically ordered replay")
    folded = pto.network(updated, "cpu").eval()
    metrics = {"modelSha256":hashlib.sha256((args.directory/"model.json").read_bytes()).hexdigest(),
               "auxiliary":updated["auxiliaryTerminalRisk"], "trainSource":train_meta, "testSource":test_meta,
               "trainGroups":len({r["group"] for r in train}),"validationGroups":len({r["group"] for r in valid}),
               "validationBalancedNLL":best, "decisionThreshold":threshold+.5*ramp}
    for group, rows in (("validation",valid),("test",test)):
        data, truth = tensors(rows,base)
        with torch.no_grad():
            z=head(data[:,COLUMNS]).squeeze(-1)
            raw=scorer(data).squeeze(-1)
            learned=raw-strength*torch.clamp((z-threshold)/ramp,0,1)
            actual=folded(data).squeeze(-1)
            if not torch.allclose(learned,actual,atol=5e-5,rtol=1e-5):
                raise ValueError("Folded scorer differs from independent auxiliary calculation")
        metrics[group]=diagnostics(rows,truth.numpy(),z.numpy(),raw.numpy(),actual.numpy(),threshold+.5*ramp)
        metrics[group]["maxFoldError"]=float((learned-actual).abs().max())
    common.json_file(args.directory/"terminal-risk-metrics.json", metrics)
    print(json.dumps({k:metrics[k] for k in ("trainGroups","validationGroups","validation","test")}),flush=True)


if __name__=="__main__":
    main()
