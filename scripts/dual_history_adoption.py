"""Adopt a separately confirmed duel policy once at the training lane's epoch boundary."""
import json
import math
import subprocess
from pathlib import Path

import torch

from dual_history_final import ROOT, fingerprint, pointer, read, sha, write
from dual_history_proposal import now, pool_info
from dual_history_rollouts import gate
from dual_history_small_gains import unseen_deals
from history_policy import load_policy, policy_info
from neural_publication import publish_bytes


CONFIRMATION = "duel-promotion-confirmation-v1"
PAIRS = 768
ALPHA = .0125


def verified_receipt(run):
    # The collector may be absent on older installations that have no confirmation.
    from dual_history_duel_confirmation import verify_receipt
    return verify_receipt(run, require_current=False)


def fixed_file(root, relative):
    expected = root / relative
    if expected.resolve(strict=True) != expected:
        raise ValueError("Redirected published evidence: " + str(expected))
    return expected


def replay(folder, specs):
    result = subprocess.run(["node", str(ROOT / "scripts/verify-duel-adoption.mjs"), str(folder)],
        input=json.dumps(specs).encode(), capture_output=True,
        creationflags=getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if result.returncode:
        raise ValueError("Independent rules replay failed: " + result.stderr.decode(errors="replace")[-1000:])
    return json.loads(result.stdout)


def confirmation_evidence(lane, receipt):
    """Recheck the precommitted lineage, deals, terminal winners and statistical decision."""
    run = lane.folder.resolve().parent
    audit = run / "duel-small-gains-v1"
    registered = run / CONFIRMATION
    cohort = registered / "confirmation"
    expected_seed = f"independent-duel-promotion-confirmation/v1/{lane.run['runId']}/look-180"
    files = [(registered, "plan.json", "planSHA256"), (cohort, "pin.json", "pinSHA256"),
             (cohort, "schedule.json", "scheduleSHA256"), (cohort, "traces.json", "traceIndexSHA256"),
             (cohort, "results.json", "resultsSHA256"), (audit / "minute-180", "pin.json", "auditPinSHA256"),
             (audit / "minute-180", "results.json", "auditResultsSHA256")]
    # The schedule uses its canonical deal-list fingerprint. Other receipt fields
    # identify exact files; the schedule declaration is independently checked below.
    for root, name, key in files:
        path = fixed_file(run, (root / name).relative_to(run))
        if key != "scheduleSHA256" and sha(path) != receipt.get(key):
            raise ValueError("Confirmation file digest mismatch: " + key)
    plan, pin = read(registered / "plan.json"), read(cohort / "pin.json")
    if (plan["sourceLook"] != 180 or plan["format"] != "duel" or plan["pairsPerLook"] != PAIRS
        or plan["oneSidedAlphaPerLook"] != ALPHA or plan["seed"] != expected_seed
        or pin["planSHA256"] != fingerprint(plan) or receipt["runId"] != lane.run["runId"]
        or receipt["alpha"] != ALPHA or (receipt["games"], receipt["pairs"]) != (2*PAIRS, PAIRS)):
        raise ValueError("Invalid registered independent duel confirmation")
    original = read(audit / "minute-180/pin.json")
    audit_plan = fixed_file(run, Path("duel-small-gains-v1/plan.json"))
    if (plan["auditPlanSHA256"] != sha(audit_plan) or
        any(plan[k] != receipt[k] or pin[k] != receipt[k] for k in ("auditPinSHA256", "auditResultsSHA256"))
        or pin["runtime"] != original["runtime"]):
        raise ValueError("Confirmation changed the source checkpoint selection or frozen rules")
    for name, digest in pin["runtime"].items():
        path = fixed_file(run, (cohort / "implementation" / name).relative_to(run))
        if not path.is_relative_to(cohort / "implementation") or sha(path) != digest:
            raise ValueError("Frozen rules/scoring runtime mismatch")
    pool = pool_info(lane.folder)
    if (pin["deckCount"] != lane.size or lane.size != pool["deckCount"] or
        any(pin[k] != receipt[k] or pool[k] != receipt[k] or pin[k] != original[k]
            for k in ("poolHash", "deckOrderHash", "rulesVersion", "encoder"))
        or lane.state["featureEncoder"] != pin["encoder"] or lane.state["rulesVersion"] != pin["rulesVersion"]
        or lane.state["poolHash"] != pin["poolHash"]):
        raise ValueError("Live duel rules, features or ordered deck pool differ")
    for field, digest, filename in (("challenger", "challengerSHA256", "challenger.pt"),
                                    ("incumbent", "incumbentSHA256", "incumbent.pt")):
        path = fixed_file(run, (cohort / filename).relative_to(run))
        if (sha(path) != receipt[digest] or original[field]["sha256"] != receipt[digest]
            or pin[field]["sha256"] != receipt[digest] or plan[digest] != receipt[digest]):
            raise ValueError("Wrong confirmation checkpoint ancestry: " + field)
    if (Path(receipt["checkpointPath"]).resolve() != cohort / "challenger.pt"
        or receipt["challengerSHA256"] == receipt["incumbentSHA256"]):
        raise ValueError("Unexpected confirmed challenger path or identical weights")
    specs = unseen_deals(lane.size, {"seed": expected_seed}, PAIRS)
    declaration = read(cohort / "schedule.json")
    expected_signature = fingerprint(specs)
    if (declaration["games"] != specs or declaration["identity"]["scheduleSHA256"] != expected_signature
        or declaration["identity"]["pinSHA256"] != receipt["pinSHA256"] or declaration["identity"]["games"] != len(specs)):
        raise ValueError("Published confirmation schedule disagrees with prescheduled independent deals")
    if receipt["scheduleSHA256"] != expected_signature:
        raise ValueError("Unknown schedule digest")
    seeds = {g["seed"] for g in specs}
    for look in read(audit_plan)["looks"]:
        prior = unseen_deals(lane.size, look, PAIRS)
        if seeds & {s["seed"] for s in prior}:
            raise ValueError("Discovery deals were reused for confirmation")
    required_names = {s["id"] + ".json.gz" for s in specs}
    index = read(cohort / "traces.json")
    if (set(index) != required_names or {p.name for p in (cohort / "games").glob("*.json.gz")} != required_names):
        raise ValueError("Fresh terminal replay archive is incomplete or contains extra games")
    rows = replay(cohort, specs)
    if len(rows) != len(specs) or any(any(row.get(k) != v for k, v in spec.items()) for row, spec in zip(rows, specs)):
        raise ValueError("Independent rules replay assignments differ from the frozen schedule")
    if ({r["policyMenuVersion"] for r in rows}!={plan["auditMenuVersion"]} or
        receipt["policyMenuVersion"]!=plan["auditMenuVersion"] or any(r["moves"]<=0 for r in rows)):
        raise ValueError("Incomplete or mixed-version confirmation")
    result = gate(rows)
    split = PAIRS - result["pairWins"] - result["pairLosses"]
    fields = ("games","wins","losses","draws","pairWins","pairLosses")
    if (any(result[k] != receipt[k] for k in fields) or split != receipt["pairSplits"]
        or not math.isclose(result["pairedOneSidedP"], receipt["pairedOneSidedP"], abs_tol=1e-13, rel_tol=1e-12)
        or result["score"] != receipt["score"]):
        raise ValueError("Confirmation receipt disagrees with independently replayed terminal results")
    qualified = result["score"] > .5 and result["pairedOneSidedP"] <= ALPHA
    if receipt["qualified"] != qualified:
        raise ValueError("Confirmation qualification disagrees with preregistered thresholds")
    return {**result, "pairSplits":split, "pairs":PAIRS, "alpha":ALPHA, "qualified":qualified,
            "rulesVerifiedGames":len(rows), "rulesVerifiedActions":sum(r["moves"] for r in rows),
            "terminalRowsSHA256":fingerprint(rows), "policyMenuVersion":rows[0]["policyMenuVersion"]}


def same_resident(lane, incumbent):
    reference = load_policy(incumbent, "duel", "cpu")
    active = lane.champ.state_dict()
    return (lane.champ.format == "duel" and lane.champ.baseline_sha == reference.baseline_sha
            and all(torch.equal(t, active[k].detach().cpu()) for k,t in reference.state_dict().items()))


def process_confirmed_duel(lane):
    """Consume one immutable independent confirmation while the trainer owns its campaign lock."""
    if lane.name != "duel":
        return None
    run = lane.folder.resolve().parent
    registered = run / CONFIRMATION
    dest = lane.folder / "adoptions" / CONFIRMATION
    journal, final = dest / "pending.json", dest / "result.json"
    if final.exists() and not journal.exists():
        return None
    if not (registered / "receipt.json").is_file():
        if journal.is_file():
            raise ValueError("Independent confirmation disappeared during publication")
        return None
    lane.display.update(lane.name,phase="Verifying independent confirmation")
    receipt = verified_receipt(run)
    evidence = confirmation_evidence(lane, receipt)
    expected = receipt["incumbentSHA256"]
    chosen = receipt["challengerSHA256"]
    local = lane.folder / "champion.json"
    shared = lane.args.storage / "champions/duel.json"
    local_ptr = pointer(read(local), lane.folder)
    shared_ptr = pointer(read(shared), shared.parent) if shared.exists() else None
    checkpoint = dest / "champion.pt"
    new = {"path":str(checkpoint.resolve()), "version":f"duel-confirmed-{chosen[:12]}", "sha256":chosen}
    result = {"schema":"independent-duel-adoption-v1", "parentSha256":expected, "candidateSha256":chosen,
              "evidence":evidence, "receiptSHA256":sha(registered / "receipt.json"),
              "planSHA256":receipt["planSHA256"], "traceIndexSHA256":receipt["traceIndexSHA256"],
              "runId":lane.run["runId"], "promoted":False}
    if journal.is_file():
        tx = read(journal)
        if (tx["new"] != new or any(tx["result"][k] != v for k,v in result.items() if k != "promoted")
            or tx["localBefore"]["sha256"] != expected or tx["result"].get("status") != "promoted"):
            raise ValueError("Pending adoption journal diverged from independent evidence")
        valid_parent = (local_ptr in (tx["localBefore"], new) and shared_ptr in (tx["sharedBefore"], new))
        result = tx["result"]
    else:
        valid_parent = (local_ptr["sha256"]==expected and lane.pointer==local_ptr
                        and (shared_ptr is None or shared_ptr["sha256"]==expected))
        if valid_parent and evidence["qualified"] and not same_resident(lane, registered/"confirmation/incumbent.pt"):
            raise ValueError("Resident duel policy differs from the checkpoint used in confirmation")
    if not valid_parent or not evidence["qualified"]:
        result = {**result, "promoted":False, "status":"superseded" if not valid_parent else "rejected", "finishedAt":now()}
        write(final, result)
        journal.unlink(missing_ok=True)
        lane.display.update(lane.name, lastAdoption=result)
        return result
    model_path = fixed_file(run, (registered / "confirmation/challenger.pt").relative_to(run))
    if not checkpoint.exists():
        dest.mkdir(parents=True, exist_ok=True)
        if not publish_bytes(checkpoint, model_path.read_bytes()):
            raise OSError("Failed to preserve confirmed checkpoint")
    if sha(checkpoint) != chosen:
        raise ValueError("Confirmed checkpoint copy changed")
    candidate = load_policy(checkpoint, "duel", lane.champ.mean.device)
    if candidate.baseline_sha != lane.champ.baseline_sha or candidate.buddy_target_prior is not None:
        raise ValueError("Confirmed checkpoint has incompatible format or inherited backbone")
    if not journal.is_file():
        result = {**result,"promoted":True,"status":"promoted","finishedAt":now()}
        tx = {"localBefore":local_ptr, "sharedBefore":shared_ptr, "new":new, "result":result}
        write(journal, tx)
    # All legitimate champion writers serialize on the same global trainer.lock.
    # Recheck both compare-and-swap preconditions immediately before publication.
    live_local = pointer(read(local),lane.folder)
    live_shared = pointer(read(shared),shared.parent) if shared.exists() else None
    if live_local not in (tx["localBefore"],new) or live_shared not in (tx["sharedBefore"],new):
        result={**result,"status":"superseded","promoted":False,"finishedAt":now()}
        write(final,result)
        journal.unlink()
        lane.display.update(lane.name,lastAdoption=result)
        return result
    write(local,new)
    write(shared,new)
    learner = lane.folder / "learner.json"
    if learner.is_file() and read(learner).get("parentSha") != chosen:
        learner.unlink()
    lane.pointer, lane.champ, lane.learner = new, candidate, None
    lane.display.update(lane.name, champion=new["version"], learnerVersion=new["version"], parameters=policy_info(candidate),
                        learnerSteps=candidate.training_steps, lastAdoption=result)
    write(final,result)
    journal.unlink(missing_ok=True)
    return result
