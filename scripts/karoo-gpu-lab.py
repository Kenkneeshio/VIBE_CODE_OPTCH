"""CUDA scoring service and equal-time policy/value fit on grouped simulator positions."""

import gzip, hashlib, json, os, struct, sys, time
from pathlib import Path
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

ROOT = Path(os.getenv("OPAI_GPU_WORK", "runtime/training/karoo-gpu-lab-v1"))
BASE = Path("data/training/karoo-counterfactual-20261202/baseline.json.gz")
base = json.loads(gzip.decompress(BASE.read_bytes()))
card_numbers = sorted(json.loads(Path("data/cards.json").read_bytes()))
vocab = len(card_numbers) + 1
vocabulary_hash = hashlib.sha256("\n".join(card_numbers).encode()).hexdigest()
baseline_hash = hashlib.sha256(gzip.decompress(BASE.read_bytes())).hexdigest()
device = torch.device("cuda")
torch.set_num_threads(1)
torch.manual_seed(2244)
torch.backends.cuda.matmul.allow_tf32 = False


class Policy(nn.Module):
    def __init__(self, kind):
        super().__init__()
        self.kind = kind
        self.register_buffer("mean", torch.tensor(base["mean"]))
        self.register_buffer("scale", torch.tensor(base["scale"]))
        layers = []
        for layer in base["layers"]:
            weight = torch.tensor(layer["weight"])
            lin = nn.Linear(weight.shape[1], weight.shape[0])
            with torch.no_grad():
                lin.weight.copy_(weight)
                lin.bias.copy_(torch.tensor(layer["bias"]))
            layers.extend([lin, nn.ReLU()])
        self.base = nn.Sequential(*layers[:-1])
        if kind == "large":
            self.base.requires_grad_(False)
            self.identity = nn.Embedding(vocab, 64, padding_idx=0)
            self.zone = nn.Embedding(13, 16)
            self.token = nn.Sequential(nn.Linear(86, 96), nn.ReLU(), nn.Linear(96, 64))
            self.query = nn.Linear(94, 64)
            self.delta = nn.Sequential(
                nn.Linear(272 + 192, 704),
                nn.ReLU(),
                nn.Linear(704, 448),
                nn.ReLU(),
                nn.Linear(448, 1),
            )
            nn.init.zeros_(self.delta[-1].weight)
            nn.init.zeros_(self.delta[-1].bias)
        self.value = nn.Sequential(
            nn.Linear(94 + (64 if kind == "large" else 0), 96),
            nn.ReLU(),
            nn.Linear(96, 1),
        )

    def forward(self, pack):
        x, tokens, refs, owner, token_owner, starts = pack
        x = ((x - self.mean) / self.scale).clamp(-8, 8)
        state = x[starts, :94]
        score = self.base(x).flatten()
        if self.kind == "large":
            emb = self.token(
                torch.cat(
                    [
                        self.identity(tokens[:, 0].long()),
                        self.zone(tokens[:, 1].long()),
                        tokens[:, 2:],
                    ],
                    1,
                )
            )
            att = (emb * self.query(state)[token_owner]).sum(1).div(8).clamp(
                -8, 8
            ).exp() * (tokens[:, 0] != 0)
            denom = att.new_zeros(len(state)).index_add_(0, token_owner, att)
            pooled = emb.new_zeros((len(state), 64)).index_add_(
                0, token_owner, att[:, None] * emb
            ) / denom[:, None].clamp_min(1e-6)
            emb = emb * (tokens[:, 0] != 0)[:, None]
            score = (
                score
                + self.delta(
                    torch.cat([x, pooled[owner], emb[refs[:, 0]], emb[refs[:, 1]]], 1)
                ).flatten()
            )
            state = torch.cat([state, pooled], 1)
        return score, self.value(state).flatten()


def pack(lengths, x, tokens, refs):
    a, t = lengths.T
    owners = np.repeat(np.arange(len(a), dtype=np.int64), a)
    to = np.repeat(np.arange(len(t), dtype=np.int64), t)
    refs = refs.astype(np.int64) + (t.cumsum() - t)[owners, None]
    return tuple(
        torch.as_tensor(v, device=device)
        for v in (x, tokens, refs, owners, to, a.cumsum(dtype=np.int64) - a)
    )


def serve():
    nets = {}
    stream = sys.stdin.buffer
    out = sys.stdout.buffer
    with torch.inference_mode():
        while header := stream.read(16):
            n, a, t, k = struct.unpack("<4I", header)
            kind = ["base", "small", "large"][k]
            if k not in nets:
                torch.set_default_dtype(
                    torch.float64 if kind == "base" else torch.float32
                )
                net = Policy(kind)
                if k:
                    manifest = json.loads((ROOT / "fit.json").read_bytes())
                    if (
                        manifest["vocabularySHA256"] != vocabulary_hash
                        or manifest.get("baselineSHA256", baseline_hash)
                        != baseline_hash
                    ):
                        raise ValueError(
                            "Checkpoint encoder or baseline differs from the training configuration"
                        )
                    checkpoint = ROOT / (kind + ".pt")
                    if (
                        kind in manifest.get("hashes", {})
                        and hashlib.sha256(checkpoint.read_bytes()).hexdigest()
                        != manifest["hashes"][kind]
                    ):
                        raise ValueError("Checkpoint digest mismatch")
                    net.load_state_dict(
                        torch.load(checkpoint, weights_only=True, map_location="cpu")
                    )
                nets[k] = (
                    net.to(device).double().eval() if not k else net.to(device).eval()
                )

            def take(dtype, count):
                return np.frombuffer(
                    stream.read(count * np.dtype(dtype).itemsize), dtype
                ).copy()

            lens = take("<i4", 2 * n).reshape(n, 2)
            x = take("<f8", a * 272).reshape(a, 272)
            tok = take("<f4", t * 8).reshape(t, 8)
            ref = take("<i4", a * 2).reshape(a, 2)
            tic = time.perf_counter()
            batch = pack(lens, x if not k else x.astype(np.float32), tok, ref)
            s, v = nets[k](batch)
            ans = torch.cat([s, v.sigmoid()]).double().cpu().numpy().tobytes()
            out.write(struct.pack("<d", time.perf_counter() - tic) + ans)
            out.flush()


def train(seconds):
    data = []
    with (ROOT / "training.jsonl").open(encoding="utf8") as stream:
        for line in stream:
            r = json.loads(line)
            r["x"] = np.asarray(r["x"], dtype=np.float32)
            r["t"] = np.asarray(r["t"], dtype=np.float32)
            r["refs"] = np.asarray(r["refs"], dtype=np.int32)
            assert np.isfinite(r["x"]).all() and np.isfinite(r["t"]).all()
            data.append(r)
    groups = sorted(
        {r["group"] for r in data}, key=lambda g: hashlib.sha256(g.encode()).digest()
    )
    held = {r["group"] for r in data if r.get("held")}
    held.update([g for g in groups if g not in held][::5])
    fit = [r for r in data if r["group"] not in held]
    audit = [r for r in data if r["group"] in held]

    def make(rows):
        lens = np.array([[len(r["x"]), len(r["t"])] for r in rows])
        batch = pack(
            lens,
            np.concatenate([r["x"] for r in rows]).astype("f4"),
            np.concatenate([r["t"] for r in rows]).astype("f4"),
            np.concatenate([r["refs"] for r in rows]),
        )
        targets = torch.tensor([r["choice"] for r in rows], device=device)
        wins = torch.tensor(
            [r["win"] for r in rows], device=device, dtype=torch.float32
        )
        weights = torch.tensor(
            [3.0 if r["source"] == "search" else 1.0 for r in rows], device=device
        )
        return batch, targets, wins, weights

    rng = np.random.default_rng(2244)
    # Visit every fit position in the same minibatch order for both models.
    order = rng.permutation(len(fit))
    batch_size = 192
    train_batches = [
        make([fit[i] for i in order[j : j + batch_size]])
        for j in range(0, len(order), batch_size)
    ]
    dev = [make(audit[i : i + 48]) for i in range(0, len(audit), 48)]

    def loss(net, item):
        b, y, w, k = item
        s, v = net(b)
        owner = b[3]
        starts = b[-1]
        n = len(starts)
        mx = (
            s.new_full((n,), -torch.inf)
            .scatter_reduce_(0, owner, s, reduce="amax")
            .detach()
        )
        partition = s.new_zeros(n).index_add_(0, owner, (s - mx[owner]).exp())
        policy = mx + partition.log() - s[starts + y]
        return (policy * k).sum() / k.sum() + 0.5 * F.binary_cross_entropy_with_logits(
            v, w
        )

    stats = {}
    for kind in ["small", "large"]:
        torch.manual_seed(2244)
        m = Policy(kind).to(device)
        opt = torch.optim.AdamW(m.parameters(), lr=0.000075)

        def evaluate():
            with torch.no_grad():
                return sum(loss(m, b).item() * len(b[1]) for b in dev) / len(audit)

        best = float("inf")
        chosen = steps = 0
        elapsed = 0
        while elapsed < seconds:
            tic = time.perf_counter()
            for _ in range(12):
                b = train_batches[steps % len(train_batches)]
                opt.zero_grad()
                loss(m, b).backward()
                nn.utils.clip_grad_norm_(m.parameters(), 1.0)
                opt.step()
                steps += 1
            torch.cuda.synchronize()
            elapsed += time.perf_counter() - tic
            if steps % 48 == 0 or elapsed >= seconds:
                metric = evaluate()
                if metric < best:
                    best = metric
                    chosen = steps
                    torch.save(m.state_dict(), ROOT / (kind + ".pt"))
        m.load_state_dict(torch.load(ROOT / (kind + ".pt"), weights_only=True))
        correct = squared = 0
        with torch.inference_mode():
            for b, y, w, _ in dev:
                s, v = m(b)
                starts = b[-1].tolist()
                sizes = np.diff(starts + [len(s)])
                correct += sum(
                    int(seg.argmax().item() == target)
                    for seg, target in zip(s.split(sizes.tolist()), y.tolist())
                )
                squared += (v.sigmoid() - w).square().sum().item()
        stats[kind] = dict(
            heldTop1=correct / len(audit),
            heldBrier=squared / len(audit),
            parameters=sum(p.numel() for p in m.parameters()),
            steps=steps,
            chosen=chosen,
            seconds=elapsed,
            heldLoss=best,
        )
    info = dict(
        models=stats,
        vocabularySHA256=vocabulary_hash,
        baselineSHA256=baseline_hash,
        hashes={
            k: hashlib.sha256((ROOT / (k + ".pt")).read_bytes()).hexdigest()
            for k in stats
        },
        batchSize=batch_size,
        heldGroups=sorted(held),
        fitPositions=len(fit),
        heldPositions=len(audit),
        fitDeals=len(groups) - len(held),
        heldDeals=len(held),
        positions=len(data),
        searchLabels=sum(r["source"] == "search" for r in data),
        auxiliary="terminal win from acting seat",
        gpu=torch.cuda.get_device_name(),
        peakAllocatedMiB=torch.cuda.max_memory_allocated() / 2**20,
    )
    (ROOT / "fit.json").write_text(json.dumps(info, indent=2))
    print(json.dumps(info))


if __name__ == "__main__":
    if sys.argv[1] == "serve":
        serve()
    else:
        train(int(sys.argv[2]))
