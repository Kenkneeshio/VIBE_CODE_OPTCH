"""Feedback controls shared by the offline training supervisor and CUDA learners."""
import json
import math
import os
import time
from pathlib import Path


def targets(cpu=90, ram=90, gpu=90,vram=None):
    result = dict(cpu=cpu, ram=ram, gpu=gpu)
    if vram is not None:result["vram"]=vram
    if any(type(v) is not int or not 1 <= v <= 100 for v in result.values()):
        raise ValueError("Resource targets must be integer percentages in 1..100")
    return result


class ResourceController:
    def __init__(self, limits, cpu_count):
        self.slots = max(1, cpu_count)
        self.workers = max(1, round(cpu_count * limits["cpu"] / 100))
        self.gpu_share = limits["gpu"]
        self.duty = 100

    def sample(self, limits, cpu, ram, gpu, vram, available_mib):
        # A small deadband avoids changing the workload on single-point noise.
        cpu_gap, ram_gap = limits["cpu"] - cpu, limits["ram"] - ram
        gpu_gap = limits["gpu"] - gpu
        pressure = ram_gap < -2 or available_mib < 1024
        if pressure or cpu_gap < -3:
            error = max(-cpu_gap, -ram_gap, 4)
            self.workers = max(1, self.workers - math.ceil(self.slots * error / 100))
        elif cpu_gap > 3 and ram_gap > 1:
            self.workers = min(self.slots, self.workers + max(1, round(self.slots * cpu_gap / 200)))
        if gpu_gap < -3 or vram > limits.get("vram",95) or available_mib < 1024:
            self.gpu_share = max(0, self.gpu_share - max(10, math.ceil(-gpu_gap)))
            self.duty = max(5, self.duty - max(5, math.ceil(-gpu_gap/2)))
        elif gpu_gap > 3:
            self.gpu_share = min(100, self.gpu_share + 10)
            self.duty = min(100, self.duty + 5)
        # Bound concurrently resident matches under memory pressure.
        in_flight = 1 if pressure else min(16 if "vram" in limits else 8,max(1,math.ceil(max(0,ram_gap)/(2 if "vram" in limits else 4))))
        return {"workers":self.workers,"gpuShare":self.gpu_share,"gpuDuty":self.duty,
                "inFlight":in_flight,"memoryPressure":pressure,
                "vramTarget":limits.get("vram",95),"ramHeadroomMiB":max(0,round(max(0,ram_gap)*available_mib/max(1,100-ram)))}


class CudaPacer:
    """Apply feedback between units of real CUDA work. No changes to optimizer steps."""
    def __init__(self):
        self.file = os.environ.get("OPAI_RESOURCE_CONTROL")
        self.last_read = 0.
        self.control = {}

    def read(self):
        now = time.monotonic()
        if self.file and now-self.last_read >= .35:
            self.last_read = now
            try:
                self.control = json.loads(Path(self.file).read_bytes())
            except (OSError, ValueError):
                pass
        return self.control

    def finish(self, started, synchronize):
        state = self.read()
        duty = state.get("gpuDuty",100)
        if duty < 100:
            synchronize()
            elapsed = max(0,time.monotonic()-started)
            time.sleep(min(.5,elapsed*(100/duty-1)))
