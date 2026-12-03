"""Separate history-aware policies for duel and Buddy Battle self-play on one GPU.

Workers supply only the acting player's observations. Each menu contains the same
272 inherited features per action, 256 public position/history features per
decision and 48 status/identity features per option. Checkpoints are format-
specific. Save the two returned models under separate lane directories.
"""
import base64
import copy
import gzip
import hashlib
import json
import math
import os
import time
import uuid
import zlib
from collections import Counter
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
import buddy_target_prior as buddy_target
from buddy_target_prior import load_buddy_target_calibration
try:
    import zstandard
except ImportError:
    zstandard = None


SCHEMA = "opai-history-v1"
FORMATS = {"duel", "buddy"}
BASE, CONTEXT, STATUS, HISTORY_START = 272, 256, 48, 96
MAX_PACKED_ACTIONS = 8192


class HistoryPolicy(nn.Module):
    def __init__(self, format, baseline_sha):
        super().__init__()
        if format not in FORMATS:
            raise ValueError(f"Unknown game format {format!r}")
        self.format = format
        self.baseline_sha = baseline_sha
        self.training_steps = 0
        self.optimizer_state = None
        self.buddy_target_prior = None
        self.register_buffer("mean", torch.zeros(BASE))
        self.register_buffer("scale", torch.ones(BASE))
        self.base = nn.Sequential(nn.Linear(BASE, 120), nn.ReLU(), nn.Linear(120, 50), nn.ReLU(), nn.Linear(50, 1))
        self.board = nn.Sequential(nn.Linear(HISTORY_START, 64), nn.SiLU())
        # Each of the 16 chronological move slots has its own input weights.
        self.history = nn.Sequential(nn.Linear(CONTEXT - HISTORY_START, 96), nn.SiLU(), nn.Linear(96, 64), nn.SiLU())
        self.option = nn.Sequential(nn.Linear(BASE + STATUS, 96), nn.SiLU())
        self.delta = nn.Sequential(nn.Linear(224, 96), nn.SiLU(), nn.Linear(96, 1))
        self.value = nn.Sequential(nn.Linear(128, 64), nn.SiLU(), nn.Linear(64, 1), nn.Tanh())
        nn.init.zeros_(self.delta[-1].weight)
        nn.init.zeros_(self.delta[-1].bias)
        nn.init.zeros_(self.value[-2].weight)
        nn.init.zeros_(self.value[-2].bias)

    def forward(self, base, context, status, owners):
        inputs = ((base - self.mean) / self.scale).clamp(-8, 8)
        position = torch.cat((self.board(context[:, :HISTORY_START]), self.history(context[:, HISTORY_START:])), 1)
        option = self.option(torch.cat((inputs, status), 1))
        adjustment = self.delta(torch.cat((position[owners], option), 1)).flatten()
        return self.base(inputs).flatten() + adjustment, self.value(position).flatten()


def initial_policy(format, baseline_path, seed=20261203, device="cuda"):
    path = Path(baseline_path)
    raw = gzip.decompress(path.read_bytes()) if path.suffix == ".gz" else path.read_bytes()
    old = json.loads(raw)
    if old.get("encoderVersion") != "catalog-public-v1" or old.get("model") != "localopaimodelv0":
        raise ValueError("A catalog-public-v1 local OPAI policy is required for transfer")
    # Avoid re-seeding a concurrently active lane's sampler.
    with torch.random.fork_rng(devices=[]):
        torch.random.default_generator.manual_seed(seed)
        model = HistoryPolicy(format, hashlib.sha256(raw).hexdigest())
    with torch.no_grad():
        if len(old["layers"]) != 3:
            raise ValueError("Unexpected number of inherited layers")
        model.mean.copy_(torch.tensor(old["mean"]))
        model.scale.copy_(torch.tensor(old["scale"]))
        for layer, old_layer in zip((model.base[0], model.base[2], model.base[4]), old["layers"], strict=True):
            layer.weight.copy_(torch.tensor(old_layer["weight"]))
            layer.bias.copy_(torch.tensor(old_layer["bias"]))
    if not bool((model.scale > 0).all()) or not all(torch.isfinite(t).all() for t in model.state_dict().values()):
        raise ValueError("Invalid baseline normalization or weights")
    return model.to(device).eval()


def policy_info(model):
    return {"format":model.format, "schema":SCHEMA, "baselineSHA256":model.baseline_sha,
            "buddyTargetPrior":model.buddy_target_prior,
            "parameters":sum(p.numel() for p in model.parameters()), "inheritedParameters":sum(p.numel() for p in model.base.parameters()),
            "boardAndHistory":CONTEXT, "historyMoves":16, "statusPerAction":STATUS, "legacyPerAction":BASE,
            "optimizerSteps":model.training_steps, "device":str(next(model.parameters()).device)}


def save_policy(model, path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        torch.save({"config":policy_info(model), "weights":model.state_dict(), "optimizer":model.optimizer_state}, temp)
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def load_policy(path, format, device="cuda"):
    artifact = torch.load(path, weights_only=True, map_location="cpu")
    config = artifact["config"]
    if config["schema"] != SCHEMA or config["format"] != format:
        raise ValueError("Checkpoint format or observation schema mismatch")
    model = HistoryPolicy(format, config["baselineSHA256"])
    model.load_state_dict(artifact["weights"], strict=True)
    prior=config.get("buddyTargetPrior")
    if prior is not None:
        if format!="buddy":raise ValueError("Buddy calibration on a duel checkpoint")
        model.buddy_target_prior=buddy_target.validate(prior)
    model.training_steps = int(config.get("optimizerSteps",0))
    model.optimizer_state = artifact.get("optimizer")
    return model.to(device).eval()


def _array(value, shape):
    if isinstance(value, str):
        return np.frombuffer(base64.b64decode(value), dtype="<f4").reshape(shape)
    return np.asarray(value, dtype=np.float32).reshape(shape)


def _decode(view):
    count = int(view["actions"])
    if count < 1:
        raise ValueError("Cannot score an empty legal menu")
    if "codec" in view:
        compressed = base64.b64decode(view["features"])
        expected = 4 * (count*(BASE+STATUS)+CONTEXT)
        if view["codec"] == "deflate-f32-v1":
            raw = zlib.decompress(compressed, wbits=-15)
        elif view["codec"] == "zstd-f32-v1" and zstandard is not None:
            raw = zstandard.ZstdDecompressor().decompress(compressed, max_output_size=expected)
        else:
            raise ValueError("Unknown rollout feature codec")
        if len(raw) != expected:
            raise ValueError("Packed rollout feature length mismatch")
        data = np.frombuffer(raw,dtype="<f4")
        stop = count*BASE
        return data[:stop].reshape(count,BASE), data[stop:stop+CONTEXT], data[stop+CONTEXT:].reshape(count,STATUS)
    return (_array(view["base"], (count, BASE)), _array(view["context"], (CONTEXT,)),
            _array(view["options"], (count, STATUS)))


def _pack(menus, device):
    n = np.array([len(m[0]) for m in menus], dtype=np.int64)
    offsets = np.cumsum(n) - n
    owner = np.repeat(np.arange(len(n), dtype=np.int64), n)
    host = (np.concatenate([m[0] for m in menus]), np.stack([m[1] for m in menus]),
            np.concatenate([m[2] for m in menus]), owner, offsets)
    return tuple(torch.from_numpy(a).to(device=device,non_blocking=True) for a in host)


def _chunks(sequence, max_rows, length):
    chunk, actions = [], 0
    for item in sequence:
        n = length(item)
        if chunk and (len(chunk) >= max_rows or actions + n > MAX_PACKED_ACTIONS):
            yield chunk
            chunk, actions = [], 0
        chunk.append(item)
        actions += n
    if chunk:
        yield chunk


def _log_probs(scores, owners, starts):
    # Each legal menu is contiguous. Segment sums keep the reduction order
    # reproducible on CUDA when the same deal is replayed by another worker.
    offsets = torch.cat((starts, starts.new_full((1,),len(scores))))
    maximum = torch.segment_reduce(scores.detach(), "max", offsets=offsets, unsafe=True)
    shifted = scores - maximum[owners]
    sums = torch.segment_reduce(shifted.exp(), "sum", offsets=offsets, unsafe=True)
    return shifted - sums.log()[owners]


def _target_bias(model):
    return model.buddy_target_prior["bias"] if model.buddy_target_prior else 0.


def _policy_log_probs(model,scores,owners,starts,temperature,pairs):
    scaled=scores/(temperature[owners] if torch.is_tensor(temperature) else temperature)
    return buddy_target.conditional_log_probs(_log_probs(scaled,owners,starts),pairs,_target_bias(model),temperature,owners)


@torch.inference_mode()
def choose_batch(model, views, *, temperature=0.8, greedy=False, rng=None):
    if not math.isfinite(temperature) or temperature <= 0:
        raise ValueError("Sampling temperature must be positive")
    device = model.mean.device
    generator = None
    if rng is not None and not greedy:
        if isinstance(rng, torch.Generator):
            generator = rng
        else:
            generator = torch.Generator(device=device)
            generator.manual_seed(int(rng.integers(0, 2**62)))
    output = []
    bias=_target_bias(model)
    for rows in _chunks(views, 256, lambda v: int(v["actions"])):
        menus=[_decode(v) for v in rows]
        base, context, options, owners, starts = _pack(menus, device)
        pairs=buddy_target.packed_pairs(menus,device) if bias else None
        scores, values = model(base, context, options, owners)
        logps = _policy_log_probs(model,scores,owners,starts,temperature,pairs)
        select = scores
        if not greedy:
            # Exponential race draws one sample independently from each ragged softmax.
            noise = torch.empty_like(scores).exponential_(generator=generator).clamp_min_(1e-30)
            select = logps - noise.log()
        maxima = select.new_full((len(rows),), -torch.inf).scatter_reduce_(0, owners, select, reduce="amax")
        absolute = torch.arange(len(scores), device=device)
        tied = torch.where(select == maxima[owners], absolute, len(scores))
        chosen = starts.new_full((len(rows),), len(scores)).scatter_reduce_(0, owners, tied, reduce="amin")
        if greedy and bias:
            chosen=buddy_target.greedy_target(chosen,logps,pairs,owners)
        result = torch.stack(((chosen-starts).float(), logps[chosen], values), 1).cpu().numpy()
        output.extend({"index":int(i), "logp":float(lp), "value":float(val)} for i,lp,val in result)
    return output


def _winner(format, winner, seat):
    if str(winner).lower()=="draw":
        if seat not in (("p1","p2") if format=="duel" else ("A1","A2","B1","B2")):
            raise ValueError(f"Unexpected seat {seat}")
        return 0.0
    if format == "duel" and seat in ("p1", "p2") and winner in ("p1", "p2"):
        return 1.0 if seat == winner else -1.0
    team = str(winner).removeprefix("Team ")
    if format == "buddy" and seat in ("A1", "A2", "B1", "B2") and team in ("A","B"):
        return 1.0 if seat[0] == team else -1.0
    raise ValueError(f"Unexpected {format} seat or completed outcome: {seat}/{winner}")


def _groups(games, seed):
    key = lambda g: str(g.get("group", g["id"]))
    ids = {g["id"] for g in games}
    if len(ids) != len(games):
        raise ValueError("Duplicate completed game")
    groups = sorted({key(g) for g in games}, key=lambda s: hashlib.sha256(f"{seed}/{s}".encode()).digest())
    if len(groups) < 2:
        raise ValueError("Training and validation require at least two independent completed deals")
    held = set(groups[:max(1, len(groups)//5)])
    return [g for g in games if key(g) not in held], [g for g in games if key(g) in held]


def _positions(games, format, default_temperature):
    data = []
    for game in games:
        decisions = game["decisions"]
        counts = Counter(row["seat"] for row in decisions)
        if not counts:
            raise ValueError("Completed game contains no stochastic decisions")
        for row in decisions:
            menu = _decode(row)
            i = int(row["index"])
            old, estimate, temp = float(row["logp"]), float(row["value"]), float(row.get("temperature", default_temperature))
            if not 0 <= i < len(menu[0]) or not all(map(math.isfinite,(old,estimate,temp))) or temp <= 0:
                raise ValueError("Invalid recorded action, probability, value, or temperature")
            outcome = _winner(format, game["winner"], row["seat"])
            # Give each completed game and each decision-making seat equal total loss weight.
            weight = 1.0 / (len(counts) * counts[row["seat"]])
            data.append((menu, i, old, estimate, temp, outcome, weight))
    return data


def _training_menu(rows, device, need_pairs=False):
    menus=[r[0] for r in rows]
    *inputs, starts = _pack(menus, device)
    pairs=buddy_target.packed_pairs(menus,device) if need_pairs else None
    target = [torch.as_tensor([r[i] for r in rows], device=device) for i in range(1,7)]
    target[0] = starts + target[0]
    return inputs, target, starts, pairs


def _loss(model, batch):
    inputs, (chosen, old, estimate, temp, outcome, weight), starts, pairs = batch
    scores, values = model(*inputs)
    owners = inputs[3]
    logps = _policy_log_probs(model,scores,owners,starts,temp,pairs)
    changes = logps[chosen] - old
    ratio = changes.clamp(-10,10).exp()
    weight = weight / weight.sum()
    advantages = outcome - estimate
    policy = -(weight * torch.minimum(ratio * advantages, ratio.clamp(.85,1.15) * advantages)).sum()
    critic = (weight * F.smooth_l1_loss(values, outcome, reduction="none")).sum()
    entropy = -(weight[owners] * logps.exp() * logps).sum()
    kl = (weight * (ratio - 1.0 - changes)).sum()
    return policy + .4*critic - .005*entropy, (critic,entropy,kl,changes.abs().max())


@torch.inference_mode()
def _ablation(model, batch):
    (base, context, option, owner), (_,_,_,temp,_,_), starts, pairs = batch
    def probs(c,o,eligible):
        scores,_=model(base,c,o,owner)
        return _policy_log_probs(model,scores,owner,starts,temp,eligible).exp()
    full=probs(context,option,pairs)
    masked=context.clone()
    masked[:,69]=0  # Number of earlier actions.
    masked[:,84:]=0  # Cumulative action sketch and chronological window.
    no_history=probs(masked,option,pairs)
    status=option.clone()
    status[:,8:20]=0
    status[:,28:40]=0  # DON!!, rested, freshness, negation, uses, keywords and status signatures.
    masked_pairs=pairs
    if pairs is not None and _target_bias(model):
        # Removing statuses can make two copies of the same attacker
        # observationally identical. Reapply the ambiguity guard for this readout.
        host_options=status.cpu().numpy()
        host_context=context.cpu().numpy()
        bounds=[*starts.cpu().tolist(),len(host_options)]
        menus=[(host_options[a:b],host_context[i],host_options[a:b])
               for i,(a,b) in enumerate(zip(bounds,bounds[1:]))]
        masked_pairs=buddy_target.packed_pairs(menus,status.device)
    no_status=probs(context,status,masked_pairs)
    return ((full-no_history).abs().sum()/(2*len(context))).item(), ((full-no_status).abs().sum()/(2*len(context))).item()


def fit_candidate(champion, games, *, seed, lr=.00025, minibatch=96, passes=2, temperature=.8, deadline=None,
                  starting_candidate=None, buddy_target_prior=None):
    """Fit complete games with terminal team rewards on a frozen policy's own sampled moves.

    Deadline is an optional monotonic timestamp. Partial passes are identified
    in the report and the caller may explicitly discard a timed-out challenger.
    """
    if passes < 1 or minibatch < 1 or lr <= 0:
        raise ValueError("Invalid optimizer settings")
    train_games, held_games = _groups(games, seed)
    train = _positions(train_games, champion.format, temperature)
    held = _positions(held_games, champion.format, temperature)
    start = champion if starting_candidate is None else starting_candidate
    if (start.format, start.baseline_sha) != (champion.format, champion.baseline_sha):
        raise ValueError("Challenger lane or original transfer weights differ from the behavior policy")
    net = copy.deepcopy(start).to(champion.mean.device).train()
    if buddy_target_prior is not None:
        if net.format!="buddy":raise ValueError("Only a Buddy challenger may inherit a Buddy target calibration")
        prior=buddy_target.validate(buddy_target_prior)
        if net.buddy_target_prior is not None and net.buddy_target_prior!=prior:
            raise ValueError("Conflicting Buddy target calibrations")
        net.buddy_target_prior=prior
    need_pairs=bool(_target_bias(champion) or _target_bias(net))
    device = net.mean.device
    # Transfer training gently adapts the inherited board scorer as the history path learns.
    old_params = set(net.base.parameters())
    optimizer = torch.optim.AdamW([{"params":list(net.base.parameters()),"lr":lr*.1},
        {"params":[p for p in net.parameters() if p not in old_params],"lr":lr}], weight_decay=.0001)
    if net.optimizer_state is not None:
        optimizer.load_state_dict(net.optimizer_state)
        optimizer.param_groups[0]["lr"], optimizer.param_groups[1]["lr"] = lr*.1, lr
    rng = np.random.default_rng(seed)
    batches = lambda seq: _chunks(seq,minibatch,lambda r:len(r[0][0]))
    with torch.no_grad():
        anchor = _training_menu(next(iter(batches(held[:min(48,len(held))]))), device,need_pairs)
        *_, probability_drift = _loss(champion,anchor)[1]
        if probability_drift.item() > .01:
            raise ValueError(f"Recorded behavior probability differs from frozen policy by {probability_drift.item():.4g}")
        starting_kl = _loss(net,anchor)[1][2].item() if starting_candidate is not None or buddy_target_prior is not None else 0.0
    updates, completed, observed, interrupted = 0, 0, 0, False
    for _ in range(passes):
        ordered = (train[i] for i in rng.permutation(len(train)))
        for rows in batches(ordered):
            if deadline is not None and time.monotonic() >= deadline:
                interrupted = True
                break
            batch = _training_menu(rows, device,need_pairs)
            loss, _ = _loss(net,batch)
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 1.0, error_if_nonfinite=True)
            optimizer.step()
            updates += 1
            observed += len(rows)
        if interrupted:
            break
        completed += 1
    net.eval()
    net.training_steps += updates
    net.optimizer_state = optimizer.state_dict()
    optimizer.zero_grad(set_to_none=True)
    readings = []
    with torch.inference_mode():
        for rows in batches(held):
            _,stats = _loss(net,_training_menu(rows,device,need_pairs))
            readings.append(torch.stack(stats[:3]).cpu().numpy()*len(rows))
    critic, entropy, kl = np.sum(readings, axis=0)/len(held)
    hist_tv, status_tv = _ablation(net,anchor)
    return net, {"trainGames":len(train_games), "validationGames":len(held_games), "trainDecisions":len(train),
                 "validationDecisions":len(held), "updates":updates, "passesCompleted":completed, "examplesSeen":observed,
                 "interrupted":interrupted, "validationValueLoss":float(critic), "validationEntropy":float(entropy),
                 "validationApproxKL":float(kl), "behaviorMaxAbsLogPError":probability_drift.item(),
                 "startingApproxKL":starting_kl, "startingOptimizerSteps":start.training_steps,
                 "buddyTargetBias":_target_bias(net),
                 "ablationDecisions":len(anchor[1][0]),"validationHistoryTV":hist_tv,"validationActionStatusTV":status_tv}
