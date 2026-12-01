"""One optional CPU rollout buffer. The selected behavior model must exactly match."""
import hashlib
import json
import shutil
import subprocess
import time
from pathlib import Path


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class RolloutBuffer:
    def __init__(self,root):
        self.root=root.resolve()
        self.proc=None
        self.path=None
        self.used=0
        self.missed=0

    def start(self,source,index,count,offset,workers,env,jobs,temperature=.8):
        self.cancel()
        self.source_sha=sha(source)
        self.config_sha=sha(self.root/"scoring.json")
        self.pool_sha=sha(self.root/"decks.json")
        self.key=(index,count,offset,temperature)
        self.seed=self.root.name+"/"+str(index)
        self.path=self.root/".prefetch"/("round-"+str(index)+"-"+str(time.time_ns()))
        self.path.mkdir(parents=True)
        # Do not compete with the weight update for CUDA. Keep the complete replay
        # and the exact generating hash even if the trainer selects a different model.
        settings={**env,"OPAI_GAME_OFFSET":str(offset),"OPAI_PREFETCH_CPU":"1"}
        with (self.path/"collect.log").open("w",encoding="utf8") as log:
            self.proc=subprocess.Popen(["node","scripts/neural-rl-collect.mjs",str(source),str(self.path/"games.jsonl"),
                self.seed,str(count),str(min(workers,12)),str(temperature),"--self-play"],env=settings,stdout=log,stderr=log)
        jobs.append(("prepare-next-self-play",self.proc))

    def consume(self,source,folder,index,count,offset,deadline,temperature=.8):
        if self.proc is None:return False
        if (self.key!=(index,count,offset,temperature) or sha(source)!=self.source_sha or sha(self.root/"scoring.json")!=self.config_sha
                or sha(self.root/"decks.json")!=self.pool_sha):
            self.missed+=1;self.cancel();return False
        if self.proc.wait(timeout=max(.1,deadline-time.time())):
            self.cancel();return False
        self.proc=None
        m=json.loads((self.path/"games.jsonl.meta.json").read_bytes())
        if (m["modelSha"]!=self.source_sha or m["deckPoolSha"]!=self.pool_sha or m["seed"]!=self.seed or m["games"]!=count
                or m["learningSeats"]!="both" or m["trainingOpponent"]!="same-neural-checkpoint"
                or m.get("scheduleOffset")!=offset or m.get("scheduleSeed")!=self.root.name or m["temperature"]!=temperature):
            raise ValueError("Prefetch provenance mismatch")
        if self.path.resolve().parent!=self.root/".prefetch" or folder.resolve().parent!=self.root:
            raise ValueError("Invalid prefetch destination")
        self.path.rename(folder)
        self.path=None
        self.used+=1
        return True

    def cancel(self):
        if self.proc is not None and self.proc.poll() is None:
            self.proc.terminate()
            self.proc.wait()
        self.proc=None
        if self.path is not None:
            staging=self.path.resolve()
            if staging.parent!=self.root/".prefetch" or not staging.name.startswith("round-"):
                raise ValueError("Invalid prefetch staging directory")
            if staging.exists():shutil.rmtree(staging)
            self.path=None
