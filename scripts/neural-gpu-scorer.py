"""Persistent CUDA legal-action scorer for the offline evaluation workers."""
import argparse
import gzip
import hashlib
import json
import os
import struct
import sys
import time

from neural_resources import CudaPacer
from pathlib import Path

import numpy as np
import torch


def serve(path, expected_sha):
    raw = path.read_bytes() if path.is_file() else gzip.decompress(Path(str(path)+".gz").read_bytes())
    if hashlib.sha256(raw).hexdigest() != expected_sha:
        raise ValueError("GPU and simulator checkpoints differ")
    model = json.loads(raw)
    precision = os.getenv("OPAI_SCORE_PRECISION", "fp64")
    dtype = {"fp64": torch.float64, "fp32": torch.float32}[precision]
    torch.backends.cuda.matmul.allow_tf32 = False
    def upload(values):
        return torch.tensor(values, device="cuda:0", dtype=dtype)
    mean, scale = upload(model["mean"]), upload(model["scale"])
    layers = [(upload(layer["weight"]).T.contiguous(),upload(layer["bias"])) for layer in model["layers"]]
    shared = 94 if model.get("encoderVersion") in ("roger-public-v2","catalog-public-v1") else 31
    first, bias = layers[0]
    stream = sys.stdin.buffer
    pacer=CudaPacer()
    host = torch.empty(0, dtype=torch.float64, pin_memory=True)
    result = torch.empty(0, dtype=dtype, pin_memory=True)
    events = [torch.cuda.Event(enable_timing=True) for _ in range(4)]
    with torch.inference_mode():
        while header := stream.read(12):
            worker, rows, menus = struct.unpack("<III",header)
            lengths = np.frombuffer(stream.read(menus*4),dtype="<u4")
            if len(lengths)!=menus or lengths.sum()!=rows:
                raise ValueError("Invalid menu sizes")
            prefix_size = menus*shared
            size = (prefix_size+rows*(mean.numel()-shared))*8
            count = size // 8
            if host.numel() < count:
                host = torch.empty(count, dtype=torch.float64, pin_memory=True)
            target = memoryview(host[:count].numpy()).cast("B")
            if stream.readinto(target) != size:
                raise ValueError("Incomplete scoring request")
            work_started=time.monotonic()
            if result.numel() < rows:
                result = torch.empty(rows, dtype=dtype, pin_memory=True)
            events[0].record()
            packed = host[:count].to(device=mean.device, dtype=dtype, non_blocking=True)
            lengths_gpu = torch.from_numpy(lengths.astype(np.int64)).to(mean.device)
            events[1].record()
            prefix = ((packed[:prefix_size].view(menus,-1)-mean[:shared])/scale[:shared]).clamp_(-8,8)
            suffix = ((packed[prefix_size:].view(rows,-1)-mean[shared:])/scale[shared:]).clamp_(-8,8)
            owners = torch.repeat_interleave(torch.arange(menus,device=mean.device), lengths_gpu, output_size=rows)
            base = torch.addmm(bias,prefix,first[:shared])
            x = torch.addmm(base[owners],suffix,first[shared:])
            for weight,layer_bias in layers[1:]:
                x = torch.addmm(layer_bias,x.relu_(),weight)
            events[2].record()
            result[:rows].copy_(x.flatten(), non_blocking=True)
            events[3].record()
            events[3].synchronize()
            times = [a.elapsed_time(b) for a,b in zip(events,events[1:])]
            output = result[:rows].numpy().astype("<f8", copy=False)
            if not np.isfinite(output).all():
                raise ValueError("Nonfinite CUDA score")
            pacer.finish(work_started,torch.cuda.synchronize)
            sys.stdout.buffer.write(struct.pack("<IIddd", worker, rows, *times))
            sys.stdout.buffer.write(memoryview(output).cast("B"))
            sys.stdout.buffer.flush()


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("model",type=Path)
    p.add_argument("sha")
    args = p.parse_args()
    serve(args.model,args.sha)
