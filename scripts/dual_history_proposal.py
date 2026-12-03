"""Stage and evaluate an immutable calibration-only challenger between training epochs."""
import argparse
import gzip
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import torch
from filelock import FileLock

from dual_history_final import fingerprint, pointer, read, sha, write
from dual_history_rollouts import arena, gate
from history_policy import load_buddy_target_calibration, load_policy, policy_info
from neural_publication import publish_bytes


PROTOCOL = {"schema": "frozen-proposal-v1", "pairsPerCohort": 24, "screenScore": .55,
            "screenP": .1, "confirmationScoreExclusive": .5, "combinedP": .025}
ROOT = Path(__file__).resolve().parents[1]


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def pool_info(lane_dir):
    with gzip.open(lane_dir.parent / "pools" / (lane_dir.name + "-pool.json.gz"), "rb") as f:
        pool = json.load(f)
    decks = pool["decks"]
    ids = [d["id"] for d in decks]
    if not ids or len(set(ids)) != len(ids) or pool["format"] != lane_dir.name or (
        hashlib.sha256("\n".join(ids).encode()).hexdigest() != pool["poolHash"]
    ):
        raise ValueError("Frozen proposal pool fingerprint mismatch")
    order = [[d["id"], list(d["cards"])] for d in decks]
    order_sha = hashlib.sha256(json.dumps(order, separators=(",", ":")).encode()).hexdigest()
    if pool.get("deckOrderHash", order_sha) != order_sha:
        raise ValueError("Frozen proposal deck-order fingerprint mismatch")
    return {**{k: pool[k] for k in ("format", "poolHash", "rulesVersion", "encoder")},
            "deckOrderHash": order_sha, "deckCount": len(ids)}


def verified_models(parent, checkpoint, calibration, report, pool, expected):
    if sha(checkpoint) != expected or sha(Path(parent["path"])) != parent["sha256"]:
        raise ValueError("Frozen proposal checkpoint digest mismatch")
    prior = load_buddy_target_calibration(calibration, founder_sha256=parent["sha256"],
        pool_hash=pool["poolHash"], rules_version=pool["rulesVersion"], encoder=pool["encoder"])
    if (report.get("founderSHA256") != parent["sha256"] or report.get("productionCheckpointSHA256") != expected
        or report.get("calibration") != prior or report.get("completeReplayMismatches") != []
        or report.get("games", 0) < 2 or report.get("priorSHA256") != sha(ROOT / "scripts/buddy_target_prior.py")):
        raise ValueError("Native replay verification does not attest this checkpoint and behavior calibration")
    base = load_policy(Path(parent["path"]), pool["format"], "cpu")
    model = load_policy(checkpoint, pool["format"], "cpu")
    if (pool["format"] != "buddy" or model.buddy_target_prior != prior or base.buddy_target_prior is not None
        or prior["bias"] <= 0 or base.baseline_sha != model.baseline_sha
        or base.training_steps != model.training_steps or not all(
            torch.equal(tensor, model.state_dict()[name]) for name, tensor in base.state_dict().items()
        )):
        raise ValueError("Proposal must retain exact parent weights, baseline and training step")
    return model, prior


def stage(lane_dir, checkpoint, parent_sha, calibration, candidate_sha=None, verification=None):
    lane_dir = Path(lane_dir).resolve()
    checkpoint, calibration = Path(checkpoint), Path(calibration)
    report_path = Path(verification) if verification else checkpoint.with_name("report.json")
    report = read(report_path)
    expected = candidate_sha or report["productionCheckpointSHA256"]
    pool = pool_info(lane_dir)
    if pool["format"] != "buddy":
        raise ValueError("This calibration requires a Buddy lane")
    parent = pointer(read(lane_dir / "champion.json"), lane_dir)
    if parent["sha256"] != parent_sha:
        raise ValueError("Requested proposal parent is no longer champion")
    model, prior = verified_models(parent, checkpoint, calibration, report, pool, expected)
    proposal_id = fingerprint([pool["format"], parent_sha, prior])
    dest = lane_dir / "proposals" / proposal_id
    dest.mkdir(parents=True, exist_ok=True)
    with FileLock(str(dest / "stage.lock"), timeout=10):
        manifest = dest / "proposal.json"
        if manifest.is_file():
            old = read(manifest)
            if old["candidateSha256"] != expected or sha(dest / "candidate.pt") != expected:
                raise ValueError("The same proposal already exists with a different checkpoint")
            return old
        if not publish_bytes(dest / "candidate.pt", checkpoint.read_bytes()) or sha(dest / "candidate.pt") != expected:
            raise OSError("Could not stage the verified challenger")
        write(dest / "calibration.json", prior)
        write(dest / "verification.json", report)
        proposal = {"id": proposal_id, "createdAt": now(), "protocol": dict(PROTOCOL), "pool": pool,
                    "parent": parent, "candidateSha256": expected, "baselineSha256": model.baseline_sha,
                    "calibrationFingerprint": fingerprint(prior), "verificationFingerprint": fingerprint(report)}
        # The consumer sees an eligible proposal only after every referenced artifact exists.
        write(manifest, proposal)
        return proposal


def checked_manifest(folder, lane):
    proposal = read(folder / "proposal.json")
    pool = pool_info(lane.folder)
    calibration, report = read(folder / "calibration.json"), read(folder / "verification.json")
    expected_id = fingerprint([lane.name, proposal["parent"]["sha256"], calibration])
    if (proposal["protocol"] != PROTOCOL or folder.name != proposal["id"] or folder.name != expected_id
        or proposal["pool"] != pool or lane.size != pool["deckCount"]
        or fingerprint(calibration) != proposal["calibrationFingerprint"]
        or fingerprint(report) != proposal["verificationFingerprint"]
        or lane.state["poolHash"] != pool["poolHash"] or lane.state["featureEncoder"] != pool["encoder"]
        or lane.state["rulesVersion"] != pool["rulesVersion"]):
        raise ValueError("Staged proposal disagrees with the live rules, pool or predeclared protocol")
    model, _ = verified_models(proposal["parent"], folder / "candidate.pt", folder / "calibration.json",
                               report, pool, proposal["candidateSha256"])
    if model.baseline_sha != proposal["baselineSha256"]:
        raise ValueError("Staged proposal inherited baseline changed")
    return proposal, model.to(lane.champ.mean.device).eval()


def schedules(proposal, run_id):
    namespace = f"{run_id}/{proposal['pool']['format']}/frozen-proposal/{proposal['id']}"
    return {stage: arena(proposal["pool"]["format"], proposal["pool"]["deckCount"], namespace + "/" + stage, 1,
                         PROTOCOL["pairsPerCohort"]) for stage in ("screen", "confirmation")}


def checked_games(directory, specs, pool, *, complete):
    """Check resumable and newly completed files against their phase's frozen deal assignments."""
    expected = {s["id"]: s for s in specs}
    rows = []
    for path in sorted(directory.glob("*.json.gz")):
        with gzip.open(path, "rb") as f:
            game = json.load(f)
        spec = expected.get(game["id"])
        if (not spec or path.name != game["id"] + ".json.gz" or any(game.get(k) != v for k, v in spec.items())
            or any(game.get(k) != pool[k] for k in ("format", "poolHash", "deckOrderHash", "rulesVersion", "encoder"))
            or game.get("winner") not in ("A", "B", "draw", "DRAW") or not game.get("trace")
            or len(game["trace"]) != game["moves"] or game["trace"][-1]["revision"] + 1 != game["moves"]):
            raise ValueError("Unverifiable proposal gate game " + path.name)
        rows.append({**spec, "winner": game["winner"], "moves": game["moves"]})
    if complete and len(rows) != len(specs):
        raise ValueError("Incomplete proposal gate cohort")
    return rows


def verify_receipt(folder, proposal, result, run_id):
    if result["status"] == "superseded":
        if result["promoted"]:
            raise ValueError("Superseded proposal journal cannot promote")
        return
    cohorts = schedules(proposal, run_id)
    if read(folder / "schedules.json") != cohorts:
        raise ValueError("Proposal schedules changed during publication")
    rows = checked_games(folder / "screen", cohorts["screen"], proposal["pool"], complete=True)
    first = gate(rows)
    eligible = first["score"] >= PROTOCOL["screenScore"] and first["pairedOneSidedP"] <= PROTOCOL["screenP"]
    extra = checked_games(folder / "confirmation", cohorts["confirmation"], proposal["pool"],
                          complete=eligible) if eligible else []
    second = gate(extra) if eligible else None
    combined = gate(rows + extra)
    promote = bool(second and second["score"] > PROTOCOL["confirmationScoreExclusive"]
                   and combined["pairedOneSidedP"] <= PROTOCOL["combinedP"])
    if (result.get("screen") != first or result.get("confirmation") != second or result["combined"] != combined
        or result["promoted"] != promote or result["status"] != ("promoted" if promote else "rejected")):
        raise ValueError("Pending proposal journal disagrees with the recorded tournament")


def set_status(lane, result, champion=None, model=None):
    fields = {"lastProposal": result}
    if champion is not None:
        lane.pointer, lane.champ, lane.learner = champion, model, None
        fields.update(champion=champion["version"], parameters=policy_info(model),
                      learnerVersion=champion["version"], learnerSteps=model.training_steps)
    lane.display.update(lane.name, **fields)


def commit(lane, folder, proposal, candidate, result):
    journal = folder / "pending.json"
    local = lane.folder / "champion.json"
    shared = lane.args.storage / "champions" / (lane.name + ".json")
    expected = proposal["parent"]["sha256"]
    new = {"path": str((folder / "candidate.pt").resolve()), "version": lane.name + "-proposal-" + folder.name[:10],
           "sha256": proposal["candidateSha256"]}
    allowed = {expected, new["sha256"]} if journal.exists() else {expected}
    current = pointer(read(local), lane.folder)
    registry = pointer(read(shared), shared.parent) if shared.exists() else None
    if current["sha256"] not in allowed or registry and registry["sha256"] not in allowed:
        result = {**result, "status": "superseded", "promoted": False}
    if not journal.exists():
        write(journal, {"id": proposal["id"], "candidateSha256": new["sha256"], "result": result})
    if result["promoted"]:
        # Called only by the single holder of trainer.lock at a lane epoch boundary.
        # On restart either pointer may already contain this exact contender.
        write(local, new)
        write(shared, new)
        learner = lane.folder / "learner.json"
        if learner.is_file() and read(learner).get("parentSha") != new["sha256"]:
            learner.unlink()
        set_status(lane, result, new, candidate)
    else:
        set_status(lane, result)
    write(folder / "result.json", result)
    journal.unlink(missing_ok=True)
    return result


def process_staged_proposal(lane):
    """Run at most one adjudication per call between complete epochs; no optimizer calls."""
    queue = lane.folder / "proposals"
    for manifest in sorted(queue.glob("*/proposal.json")):
        folder = manifest.parent
        journal = folder / "pending.json"
        if (folder / "result.json").exists() and not journal.exists():
            continue
        proposal, model = checked_manifest(folder, lane)
        receipt = {"id": proposal["id"], "parentSha256": proposal["parent"]["sha256"],
                   "candidateSha256": proposal["candidateSha256"]}
        if journal.exists():
            tx = read(journal)
            if (tx["id"] != receipt["id"] or tx["candidateSha256"] != receipt["candidateSha256"]
                or any(tx["result"].get(k) != v for k, v in receipt.items())):
                raise ValueError("Pending proposal journal has different checkpoint identities")
            verify_receipt(folder, proposal, tx["result"], lane.run["runId"])
            return commit(lane, folder, proposal, model, tx["result"])
        if (read(lane.folder / "champion.json")["sha256"] != receipt["parentSha256"]
            or lane.pointer["sha256"] != receipt["parentSha256"]):
            return commit(lane, folder, proposal, model, {**receipt, "status": "superseded", "promoted": False})
        expected = load_policy(proposal["parent"]["path"], lane.name, "cpu")
        current = lane.champ.state_dict()
        if (lane.champ.baseline_sha != expected.baseline_sha or lane.champ.buddy_target_prior != expected.buddy_target_prior
            or not all(torch.equal(reference, current[k].detach().cpu()) for k, reference in expected.state_dict().items())):
            raise ValueError("Resident rules evaluator differs from the frozen proposal parent")
        cohorts = schedules(proposal, lane.run["runId"])
        schedule = folder / "schedules.json"
        if schedule.exists():
            if read(schedule) != cohorts:
                raise ValueError("Proposal cohorts differ from previously declared deal schedule")
        else:
            write(schedule, cohorts)
        rows = []
        summary = {**receipt, "startedAt": proposal["createdAt"], "promoted": False}
        for phase, specs in cohorts.items():
            directory = folder / phase
            checked_games(directory, specs, proposal["pool"], complete=False)
            lane.display.update(lane.name, phase="Frozen challenger " + phase, proposal=proposal["id"][:12])
            lane.play(specs, directory, model)
            cohort = checked_games(directory, specs, proposal["pool"], complete=True)
            score = gate(cohort)
            rows.extend(cohort)
            summary[phase] = score
            if phase == "screen" and (score["score"] < PROTOCOL["screenScore"] or score["pairedOneSidedP"] > PROTOCOL["screenP"]):
                break
        combined = gate(rows)
        promoted = ("confirmation" in summary and summary["confirmation"]["score"] > PROTOCOL["confirmationScoreExclusive"]
                    and combined["pairedOneSidedP"] <= PROTOCOL["combinedP"])
        return commit(lane, folder, proposal, model, {**summary, "combined": combined, "promoted": promoted,
                      "status": "promoted" if promoted else "rejected", "finishedAt": now()})
    return None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)
    add = sub.add_parser("stage")
    add.add_argument("--lane-dir", required=True, type=Path)
    add.add_argument("--checkpoint", required=True, type=Path)
    add.add_argument("--parent-sha", required=True)
    add.add_argument("--calibration", required=True, type=Path)
    add.add_argument("--candidate-sha")
    add.add_argument("--verification", type=Path, help="Native replay report; defaults to report.json beside checkpoint")
    args = parser.parse_args()
    torch.set_num_threads(1)
    print(json.dumps(stage(args.lane_dir, args.checkpoint, args.parent_sha, args.calibration,
                           args.candidate_sha, args.verification), indent=2))
