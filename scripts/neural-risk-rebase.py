"""Apply one previously frozen risk adjustment to an independently scored, compatible policy."""
import argparse
import copy
import hashlib
import json
from pathlib import Path

import numpy as np


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def data(path):
    return json.loads(path.read_bytes())


def json_write(path, value):
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(json.dumps(value, allow_nan=False, separators=(",", ":")), encoding="utf-8")
    temp.replace(path)


def required_columns(head, source):
    offset = len(source["layers"][0]["bias"])
    return {i for row in head["layers"][0]["weight"][offset:] for i, w in enumerate(row) if w != 0}


def compatible(head, source, base):
    if (base.get("encoderVersion") != head.get("encoderVersion") or len(base["layers"]) != 3
            or len(base["mean"]) != len(head["mean"]) or base.get("auxiliaryTerminalRisk")):
        return False
    return all(base["mean"][i] == head["mean"][i] and base["scale"][i] == head["scale"][i]
               for i in required_columns(head, source))


def rebase(head, source, target):
    if not compatible(head, source, target):
        raise ValueError("Auxiliary input normalization or network architecture is incompatible")
    result = copy.deepcopy(target)
    first, second, third = result["layers"]
    original_width = len(source["layers"][0]["bias"])
    original_hidden2 = len(source["layers"][1]["bias"])
    target_width = len(first["bias"])
    added_weights = head["layers"][0]["weight"][original_width:]
    added_width = len(added_weights)
    if added_width < 1:
        raise ValueError("Missing learned auxiliary weights")
    first["weight"].extend(added_weights)
    first["bias"].extend(head["layers"][0]["bias"][original_width:])
    second["weight"] = [row + [0.] * added_width for row in second["weight"]]
    additions = head["layers"][1]["weight"][original_hidden2:]
    for row in additions:
        if any(row[:original_width]) or len(row[original_width:]) != added_width:
            raise ValueError("Auxiliary depends on historical base features")
        second["weight"].append([0.] * target_width + row[original_width:])
    second["bias"].extend(head["layers"][1]["bias"][original_hidden2:])
    if len(third["weight"]) != 1:
        raise ValueError("Expected action-score output")
    third["weight"][0].extend(head["layers"][2]["weight"][0][original_hidden2:])
    result["objective"] = "frozen_terminal_risk_transfer"
    result["auxiliaryTerminalRisk"] = copy.deepcopy(head["auxiliaryTerminalRisk"])
    return result


def scores(model, x):
    y = np.clip((x-np.asarray(model["mean"]))/np.asarray(model["scale"]), -8, 8)
    for i, layer in enumerate(model["layers"]):
        y = y @ np.asarray(layer["weight"]).T + np.asarray(layer["bias"])
        if i < len(model["layers"])-1:
            y = np.maximum(y,0)
    return y[:,0]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=Path)
    parser.add_argument("preregistration", type=Path)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    protocol = data(args.preregistration)
    donor = args.run/protocol["headPath"]
    source_file = args.run/protocol["headBasePath"]
    head, source = data(donor), data(source_file)
    if sha(donor) != protocol["frozenHeadSha256"] or sha(source_file) != head["auxiliaryTerminalRisk"]["baseSha256"]:
        raise ValueError("Registered head differs")
    receipt = args.directory/"selection.json"
    if receipt.exists() or (args.directory/"model.json").exists():
        raise ValueError("The single registered transfer has already run")
    candidates = {}
    for path in args.run.rglob("paired-" + protocol["benchmark"] + ".json"):
        relative = path.parent.relative_to(args.run)
        if not relative.parts or not any(relative.parts[0].startswith(p) for p in protocol["permittedPrefixes"]):
            continue
        dev = data(path)
        model_file = path.parent/"model.json"
        if not model_file.is_file():
            continue
        digest = sha(model_file)
        if (digest != dev["modelSha256"] or dev["pairs"] != 16 or dev["unfinished"] or dev["seedSet"] != protocol["benchmark"]
                or dev["baseline"] != "localopaienginev0" or dev["engineVersion"] != protocol["baselineVersion"]
                or dev["menuRevision"] != 4):
            continue
        if not compatible(head,source,data(model_file)):
            continue
        obj = {"path":str(relative/"model.json"),"sha256":digest,"devWins":dev["modelWins"],
               "pairLosses":dev["pairScores"]["losses"]}
        if digest not in candidates or obj["path"] < candidates[digest]["path"]:
            candidates[digest] = obj
    if not candidates:
        raise ValueError("No eligible validated checkpoint")
    ranked = sorted(candidates.values(), key=lambda c:(-c["devWins"],c["pairLosses"],c["sha256"]))
    winner = ranked[0]
    target = data(args.run/winner["path"])
    merged = rebase(head, source, target)
    merged["auxiliaryTerminalRisk"].update({"baseSha256":winner["sha256"],"donorFoldedSha256":sha(donor),
                                           "sourceTrainingBaseSha256":sha(source_file)})
    # Independent of gameplay scores or labels, including saturated clipping limits.
    rng = np.random.default_rng(620)
    x = np.concatenate([rng.normal(loc=target["mean"],scale=target["scale"],size=(128,len(target["mean"]))),
                        rng.normal(0,8,size=(64,len(target["mean"])))])
    max_error = float(np.abs((scores(merged,x)-scores(target,x))-(scores(head,x)-scores(source,x))).max())
    if max_error > 1e-8:
        raise ValueError("Transferred penalty changed")
    args.directory.mkdir(parents=True, exist_ok=True)
    path = args.directory/"model.json"
    json_write(path,merged)
    json_write(receipt,{"protocol":protocol,"selected":winner,"ranking":ranked,"penaltyError":max_error,"modelSha256":sha(path)})
    print(json.dumps({"selected":winner,"penaltyError":max_error,"modelSha256":sha(path)}))


if __name__=="__main__":
    main()
