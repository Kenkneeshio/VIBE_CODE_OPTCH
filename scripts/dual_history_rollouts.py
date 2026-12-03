"""Schedule complete tournaments and paired evaluations on persistent rules processes."""
from collections import defaultdict
from concurrent.futures import Future, ThreadPoolExecutor, as_completed
from itertools import combinations
from pathlib import Path
from queue import Empty, Queue
import gzip
import hashlib
import json
import os
import random
import subprocess
import threading
import time

import numpy as np
try:
    import orjson
    def encode(value): return orjson.dumps(value,option=orjson.OPT_SERIALIZE_NUMPY)
    decode=orjson.loads
except ImportError:
    def encode(value): return json.dumps(value,separators=(",",":"),allow_nan=False).encode()
    decode=json.loads


def stable_seed(*parts):
    return int.from_bytes(hashlib.sha256("/".join(map(str,parts)).encode()).digest()[:8],"big")


def winning_side(seat):
    return seat.replace("Team ", "")[0] if seat.startswith(("A", "B", "Team ")) else seat


def deck_slots(size, key, start, count):
    """Shuffle the pool without replacement per cycle. Offset survives epoch boundaries."""
    result = []
    while len(result) < count:
        cycle, offset = divmod(start + len(result), size)
        order = list(range(size))
        random.Random(stable_seed(key, cycle)).shuffle(order)
        result.extend(order[offset:offset+count-len(result)])
    return result


def tournament(format_name, size, key, epoch, pod=0):
    width = 2 if format_name == "buddy" else 1
    offset = pod * 4 * width
    indices = deck_slots(size,key+"/rosters",offset,4*width)
    entrants = [indices[i:i+width] for i in range(0,len(indices),width)]
    games = []
    for pair,(left,right) in enumerate(combinations(range(4),2)):
        for meeting in range(4):
            a,b = (entrants[left],entrants[right]) if meeting%2 == 0 else (entrants[right],entrants[left])
            seats = [item for duo in zip(a,b) for item in duo]
            prefix = f"e{epoch:04}-p{pod:05}-s{pair}-r{meeting}"
            games.append(dict(id=prefix,seed=key+"/self/"+prefix,deckIndices=seats,group=f"{key}/pod{pod}/pair{pair}",
                              first=(["A1","B1"] if width==2 else ["p1","p2"])[(pair+meeting//2)%2]))
    random.Random(stable_seed(key,pod,"order")).shuffle(games)
    return games


def arena(format_name,size,key,epoch,pairs):
    width = 4 if format_name == "buddy" else 2
    prefix = f"{key}/arena/{epoch}"
    games = []
    for i in range(pairs):
        seats = deck_slots(size,prefix,i*width,width)
        first = (["A1","B1"] if width==4 else ["p1","p2"])[i%2]
        for half in range(2):
            games.append(dict(id=f"pair{i:03}-{half}",seed=f"{prefix}/{i}",deckIndices=seats,first=first,
                              candidateSide=(["A","B"] if width==4 else ["p1","p2"])[half],pair=i))
    return games


class RulesWorker:
    def __init__(self,root,folder,format_name,index):
        self.name = format_name
        self.log = (folder/f"worker-{index}.log").open("ab")
        self.process = subprocess.Popen(["node","scripts/dual-history-rollout.mjs"],cwd=root,
            env={**os.environ,"OPAI_HISTORY_POOL_DIR":str(folder.parent/"pools")},
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=self.log,bufsize=0,
            creationflags=getattr(subprocess,"BELOW_NORMAL_PRIORITY_CLASS",0)|getattr(subprocess,"CREATE_NO_WINDOW",0))
        self.bytes = 0

    def request(self,payload):
        # read through a buffered stream: individual observations can be several MiB.
        if not hasattr(self,"reader"):
            import io
            self.reader=io.BufferedReader(self.process.stdout,buffer_size=1024*256)
        self.process.stdin.write(encode(payload)+b"\n")
        self.process.stdin.flush()
        line=self.reader.readline()
        if not line:
            raise RuntimeError(f"{self.name} rules process ended ({self.process.poll()})")
        self.bytes += len(line)
        result=decode(line)
        if result.get("error"):
            raise RuntimeError("Rules worker: "+str(result["error"])[:350])
        return result

    def close(self):
        if self.process.poll() is None:
            self.process.terminate()
        try: self.process.wait(timeout=4)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        self.process.stdin.close()
        (self.reader if hasattr(self,"reader") else self.process.stdout).close()
        self.log.close()


class Inference:
    """Coalesce requests from independent rules workers for each exact frozen policy."""
    def __init__(self,choose,seed):
        self.choose = choose
        self.rng = np.random.default_rng(seed)
        self.queue = Queue()
        self.lock = threading.Lock()
        self.thread = threading.Thread(target=self._serve,daemon=True)
        self.thread.start()

    def score(self,model,views,temperature,greedy):
        ticket = Future()
        self.queue.put((model,views,temperature,greedy,ticket))
        return ticket.result()

    def _serve(self):
        while True:
            first = self.queue.get()
            if first is None: return
            batch=[first]
            until=time.monotonic()+.0015
            while time.monotonic()<until:
                try: item=self.queue.get(timeout=max(.00001,until-time.monotonic()))
                except Empty: break
                if item is None: self.queue.put(None); break
                batch.append(item)
            groups=defaultdict(list)
            for model,views,temp,greedy,ticket in batch:
                groups[(model,temp,greedy)].append((views,ticket))
            for (model,temp,greedy),requests in groups.items():
                try:
                    views=[v for part,_ in requests for v in part]
                    with self.lock:
                        scores=self.choose(model,views,temperature=temp,greedy=greedy,rng=self.rng)
                    if len(scores)!=len(views):raise ValueError("CUDA score count disagrees with rules workers")
                    offset=0
                    for part,ticket in requests:
                        ticket.set_result(scores[offset:offset+len(part)])
                        offset+=len(part)
                except Exception as e:
                    for _,ticket in requests:
                        if not ticket.done():ticket.set_exception(e)

    def close(self):
        self.queue.put(None)
        self.thread.join(timeout=8)


class TimeLimit(Exception):
    pass


def record(path, data):
    tmp=path.with_suffix(".part")
    with gzip.open(tmp,"wb",compresslevel=1) as dest:
        dest.write(encode(data))
    os.replace(tmp,path)


def run_games(workers,in_flight,games,champion,candidate,broker,out,until,stop,on_game,temperature=.82):
    """Persist each finished game immediately. Only terminal whole-game rows reach the learner."""
    out.mkdir(parents=True,exist_ok=True)
    todo=Queue()
    for game in games:todo.put(game)
    results=[]
    def play(worker):
        records=[]
        def check_time():
            if stop.is_set() or time.time()>=until:raise TimeLimit()
        while not todo.empty():
            check_time()
            active={}
            for _ in range(in_flight):
                try: game=todo.get_nowait()
                except Empty: break
                active[game["id"]]=game
            if not active:break
            decisions={gid:[] for gid in active}
            def wire(game): return {k:game[k] for k in ("id","seed","deckIndices","first")}
            msg={"op":"start","format":worker.name,"games":[wire(g) for g in active.values()]}
            while active:
                check_time()
                data=worker.request(msg)
                if data.get("failed"):raise RuntimeError("Unfinished or illegal simulation: "+str(data["failed"])[:300])
                for outcome in data.get("done",[]):
                    gid=outcome["id"]
                    spec=active.pop(gid)
                    winner=outcome.get("winner","")
                    if winning_side(winner) not in ("A","B","p1","p2","draw","DRAW"):
                        raise ValueError("Missing terminal winner in "+gid)
                    game={**spec,**outcome,"decisions":decisions.pop(gid)}
                    path=out/(gid+".json.gz")
                    record(path,game)
                    item={**spec,"winner":winner,"moves":outcome.get("moves",len(outcome.get("trace",[]))),
                          "decisions":len(game["decisions"]),"path":str(path)}
                    records.append(item);on_game(item)
                if not active:break
                views=data.get("views",[])
                if {v["id"] for v in views}!=set(active):raise RuntimeError("Missing pending decision after advancing rules")
                groups=defaultdict(list)
                for v in views:
                    spec=active[v["id"]]
                    model=candidate if candidate is not None and winning_side(v["seat"])==spec["candidateSide"] else champion
                    groups[model].append(v)
                choices=[]
                for model,group in groups.items():
                    chosen=broker.score(model,group,temperature,candidate is not None)
                    for v,pick in zip(group,chosen):
                        choices.append({"id":v["id"],"index":int(pick["index"])})
                        if candidate is None:
                            decisions[v["id"]].append({**v,**pick,"temperature":temperature})
                msg={"op":"step","choices":choices}
        return records
    with ThreadPoolExecutor(max_workers=len(workers)) as ex:
        tasks=[ex.submit(play,w) for w in workers]
        for f in as_completed(tasks):
            results.extend(f.result())
    if len(results)!=len(games):raise RuntimeError("Incomplete tournament or evaluation")
    return sorted(results,key=lambda item:item["id"])
