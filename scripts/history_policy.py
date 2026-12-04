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
    if isinstance(value,memoryview):
        return np.frombuffer(value,dtype="<f4").reshape(shape)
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
            i = int(row["index"])
            old, estimate, temp = float(row["logp"]), float(row["value"]), float(row.get("temperature", default_temperature))
            if not 0 <= i < int(row["actions"]) or not all(map(math.isfinite,(old,estimate,temp))) or temp <= 0:
                raise ValueError("Invalid recorded action, probability, value, or temperature")
            outcome = _winner(format, game["winner"], row["seat"])
            # Give each completed game and each decision-making seat equal total loss weight.
            weight = 1.0 / (len(counts) * counts[row["seat"]])
            data.append((row, i, old, estimate, temp, outcome, weight))
    return data


def _training_menu(rows, device, need_pairs=False):
    menus=[_decode(r[0]) if isinstance(r[0],dict) else r[0] for r in rows]
    *inputs, starts = _pack(menus, device)
    pairs=buddy_target.packed_pairs(menus,device) if need_pairs else None
    labels=torch.from_numpy(np.asarray([r[2:] for r in rows],dtype=np.float32).T.copy()).to(device=device,non_blocking=True)
    chosen=torch.from_numpy(np.fromiter((r[1] for r in rows),dtype=np.int64,count=len(rows))).to(device=device,non_blocking=True)
    target=[starts+chosen,*labels.unbind(0)]
    return inputs, target, starts, pairs


class _DeviceReplay:
    """Store each observation once and gather the original shuffled minibatches by row."""
    def __init__(self, rows, device, need_pairs):
        self.device=device
        self.counts=np.fromiter((r[0]["actions"] for r in rows),dtype=np.int64,count=len(rows))
        self.starts=np.cumsum(self.counts)-self.counts
        n=int(self.counts.sum())
        self.base=torch.empty((n,BASE),dtype=torch.float32,device=device)
        self.status=torch.empty((n,STATUS),dtype=torch.float32,device=device)
        self.context=torch.empty((len(rows),CONTEXT),dtype=torch.float32,device=device)
        self.chosen=np.fromiter((r[1] for r in rows),dtype=np.int64,count=len(rows))
        labels=np.array([r[2:] for r in rows],dtype=np.float32)
        self.labels=torch.from_numpy(labels.T.copy()).to(device=device)
        self.pairs={} if need_pairs else None
        rule=buddy_target.current_rule() if need_pairs else None
        # Decode bounded blocks. Source strings and arrays belong to the caller
        # and stay untouched, including when fitting stops partway or runs twice.
        for ids in _chunks(range(len(rows)),256,lambda i:self.counts[i]):
            begin,end=ids[0],ids[-1]+1
            start=int(self.starts[begin])
            count=int(self.counts[begin:end].sum())
            menus=[_decode(rows[i][0]) for i in ids]
            base_block=np.concatenate([m[0] for m in menus])
            option_block=np.concatenate([m[2] for m in menus])
            states=np.stack([m[1] for m in menus])
            if rule is not None:
                for i,(_,context,options) in zip(ids,menus):
                    pairs=rule.pairs(context,options)
                    if pairs:self.pairs[i]=np.asarray(pairs,dtype=np.int64)
            self.base[start:start+count].copy_(torch.from_numpy(base_block),non_blocking=True)
            self.status[start:start+count].copy_(torch.from_numpy(option_block),non_blocking=True)
            self.context[begin:end].copy_(torch.from_numpy(states),non_blocking=True)

    def batch(self, indices):
        ids=np.asarray(indices,dtype=np.int64)
        counts=self.counts[ids]
        starts=np.cumsum(counts)-counts
        owners=np.repeat(np.arange(len(ids)),counts)
        source=np.arange(len(owners))+(self.starts[ids]-starts)[owners]
        chosen=starts+self.chosen[ids]
        pair_parts=[self.pairs[i]+off for i,off in zip(ids,starts) if i in self.pairs] if self.pairs else []
        # One small integer transfer per minibatch, irrespective of menu width.
        parts=[source,owners,starts,ids,chosen]
        if pair_parts:
            a,b=np.concatenate(pair_parts).T
            parts.extend((a,b))
        packed=torch.from_numpy(np.concatenate(parts)).to(device=self.device,non_blocking=True)
        source,owners,starts,ids,chosen,*pairs=packed.split([len(p) for p in parts])
        base=self.base.index_select(0,source)
        options=self.status.index_select(0,source)
        context=self.context.index_select(0,ids)
        labels=self.labels.index_select(1,ids)
        return [base,context,options,owners], [chosen,*labels.unbind(0)], starts, tuple(pairs) or None


def _replay_bytes(rows):
    return sum(int(r[0]["actions"]) for r in rows)*(BASE+STATUS)*4+len(rows)*(CONTEXT+5)*4


def _cache_limit(device):
    # Leave room for the other lane's inference, the optimizer, and desktop
    # graphics. Larger updates use the same bounded minibatch streaming path.
    if device.type!="cuda":return 0
    free,_=torch.cuda.mem_get_info(device)
    return max(0,min(2*1024**3,free//3,free-2*1024**3))


def _host_cache_limit():
    try:
        import psutil
        free=psutil.virtual_memory().available
    except (ImportError,OSError):
        return 0
    return max(0,min(256*1024**2,free//8,free-2*1024**3))


def _check_gradient_norms(norms):
    if norms:
        if not torch.isfinite(torch.stack(norms)).all().item():
            raise RuntimeError("Non-finite gradient norm in this fit")
        norms.clear()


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
                  starting_candidate=None, buddy_target_prior=None, replay_cache_bytes=None):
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
    limit=_cache_limit(device)
    if replay_cache_bytes is not None:limit=min(limit,max(0,int(replay_cache_bytes)))
    cache_bytes=_replay_bytes(train)+_replay_bytes(held)
    train_cache=held_cache=None
    if cache_bytes<=limit and (deadline is None or time.monotonic()<deadline):
        try:
            train_cache=_DeviceReplay(train,device,need_pairs)
            held_cache=_DeviceReplay(held,device,need_pairs)
        except torch.cuda.OutOfMemoryError:
            # Other GPU users may allocate between the free-memory check and
            # these tensors. Streaming the same ordered samples is lossless.
            train_cache=held_cache=None
    host_cached=(train_cache is None and cache_bytes<=_host_cache_limit() and
                 (deadline is None or time.monotonic()<deadline))
    if host_cached:
        train=[(_decode(r[0]),*r[1:]) for r in train]
        held=[(_decode(r[0]),*r[1:]) for r in held]
    def batch(rows,cache,ids):
        if cache is not None:return cache.batch(ids)
        return _training_menu([rows[i] for i in ids],device,need_pairs)

    def batches(rows,indices):
        return _chunks(indices,minibatch,lambda i:len(rows[i][0][0]) if host_cached else int(rows[i][0]["actions"]))

    # Transfer training gently adapts the inherited board scorer as the history path learns.
    old_params = set(net.base.parameters())
    optimizer = torch.optim.AdamW([{"params":list(net.base.parameters()),"lr":lr*.1},
        {"params":[p for p in net.parameters() if p not in old_params],"lr":lr}], weight_decay=.0001)
    if net.optimizer_state is not None:
        optimizer.load_state_dict(net.optimizer_state)
        optimizer.param_groups[0]["lr"], optimizer.param_groups[1]["lr"] = lr*.1, lr
    rng = np.random.default_rng(seed)
    with torch.no_grad():
        anchor = batch(held,held_cache,next(batches(held,range(min(48,len(held))))))
        *_, probability_drift = _loss(champion,anchor)[1]
        behavior_error=probability_drift.item()
        if not math.isfinite(behavior_error) or behavior_error > .01:
            raise ValueError(f"Recorded behavior probability differs from frozen policy by {behavior_error:.4g}")
        starting_kl = _loss(net,anchor)[1][2].item() if starting_candidate is not None or buddy_target_prior is not None else 0.0
        if not math.isfinite(starting_kl):raise ValueError("Non-finite starting policy KL")
    updates, completed, observed, interrupted = 0, 0, 0, False
    norms=[]
    for _ in range(passes):
        for ids in batches(train,rng.permutation(len(train))):
            if deadline is not None and time.monotonic() >= deadline:
                interrupted = True
                break
            inputs=batch(train,train_cache,ids)
            loss, _ = _loss(net,inputs)
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            # A synchronous host read on each CUDA step serializes the
            # optimizer and CPU preparation. Check bounded groups before a
            # candidate can be returned; the source champion remains frozen.
            immediate=device.type!="cuda" or (deadline is not None and deadline-time.monotonic()<.5)
            norm=nn.utils.clip_grad_norm_(net.parameters(), 1.0, error_if_nonfinite=immediate)
            if not immediate:norms.append(norm)
            if len(norms)>=8:_check_gradient_norms(norms)
            optimizer.step()
            updates += 1
            observed += len(ids)
        if interrupted:
            break
        completed += 1
    _check_gradient_norms(norms)
    net.eval()
    net.training_steps += updates
    net.optimizer_state = optimizer.state_dict()
    optimizer.zero_grad(set_to_none=True)
    readings = []
    with torch.inference_mode():
        for ids in batches(held,range(len(held))):
            _,stats = _loss(net,batch(held,held_cache,ids))
            readings.append((torch.stack(stats[:3]),len(ids)))
    measures=torch.stack([v for v,_ in readings]).cpu().numpy()
    critic, entropy, kl = np.sum([v*n for v,(_,n) in zip(measures,readings)], axis=0)/len(held)
    hist_tv, status_tv = _ablation(net,anchor)
    if not all(map(math.isfinite,(critic,entropy,kl,hist_tv,status_tv))):
        raise ValueError("Non-finite held-out policy validation or ablation")
    return net, {"trainGames":len(train_games), "validationGames":len(held_games), "trainDecisions":len(train),
                 "validationDecisions":len(held), "updates":updates, "passesCompleted":completed, "examplesSeen":observed,
                 "interrupted":interrupted, "validationValueLoss":float(critic), "validationEntropy":float(entropy),
                 "validationApproxKL":float(kl), "behaviorMaxAbsLogPError":behavior_error,
                 "startingApproxKL":starting_kl, "startingOptimizerSteps":start.training_steps,
                 "buddyTargetBias":_target_bias(net),
                 "replayCacheBytes":cache_bytes if train_cache is not None else 0,
                 "replayHostCacheBytes":cache_bytes if host_cached else 0,
                 "ablationDecisions":len(anchor[1][0]),"validationHistoryTV":hist_tv,"validationActionStatusTV":status_tv}
