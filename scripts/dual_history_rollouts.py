"""Schedule complete tournaments and paired evaluations on persistent rules processes."""
from collections import defaultdict
from concurrent.futures import Future, ThreadPoolExecutor, as_completed
from itertools import combinations
from pathlib import Path
from queue import Empty, Queue
import base64
import gzip
import hashlib
import json
import math
import os
import random
import subprocess
import struct
import threading
import time

import numpy as np
try:
    from isal import igzip
except ImportError:
    igzip=None
def archive_scalar(value):
    # Binary pipes carry native little-endian observations; archives retain the
    # original base64 JSON fields so existing trainers and replay tools work.
    if isinstance(value,memoryview):
        return base64.b64encode(value).decode("ascii")
    raise TypeError(f"Cannot serialize {type(value).__name__}")

MAX_FRAME_BYTES=512*1024**2

try:
    import orjson
    def encode(value): return orjson.dumps(value,option=orjson.OPT_SERIALIZE_NUMPY,default=archive_scalar)
    decode=orjson.loads
except ImportError:
    def encode(value): return json.dumps(value,separators=(",",":"),allow_nan=False,default=archive_scalar).encode()
    decode=json.loads


def stable_seed(*parts):
    return int.from_bytes(hashlib.sha256("/".join(map(str,parts)).encode()).digest()[:8],"big")


def winning_side(seat):
    if seat in ("A1","A2","Team A"):return "A"
    if seat in ("B1","B2","Team B"):return "B"
    return seat


def gate(games):
    """Use one independent observation per seat-swapped deal for the sign test."""
    if not games:
        raise ValueError("An arena gate requires complete paired deals")
    pairs=defaultdict(list)
    wins=losses=draws=0
    for game in games:
        side=game["candidateSide"]
        sides={"A","B"} if side in ("A","B") else {"p1","p2"}
        actual=winning_side(game["winner"])
        if side not in sides or (actual not in sides and actual.lower()!="draw"):
            raise ValueError("Invalid arena side or terminal winner")
        score=0 if actual.lower()=="draw" else (1 if actual==side else -1)
        wins+=score==1;losses+=score==-1;draws+=score==0
        pairs[game["seed"]].append((game,score))
    positive=negative=0
    for entries in pairs.values():
        if len(entries)!=2:
            raise ValueError("Both sides of every arena deal must complete")
        (a,left),(b,right)=entries
        if {a["candidateSide"],b["candidateSide"]} not in ({"A","B"},{"p1","p2"}) or any(
            a[key]!=b[key] for key in ("first","deckIndices","pair")):
            raise ValueError("Arena pair must swap model assignments on the same deal")
        positive+=left+right>0
        negative+=left+right<0
    n=positive+negative
    p=sum(math.comb(n,k) for k in range(positive,n+1))/2**n
    total=len(games)
    return dict(wins=wins,losses=losses,draws=draws,games=total,pairWins=positive,pairLosses=negative,
                pairedOneSidedP=p,score=(wins+.5*draws)/total)


def buddy_learning_rate(previous_screens,current_lr,last_kl=0.):
    """Tune only the Buddy optimizer using paired screens from the current incumbent lineage only."""
    if abs(last_kl)>.035:return max(.00005,.72*current_lr)
    if len(previous_screens)%4 or len(previous_screens)<4:return current_lr
    recent=previous_screens[-4:]
    # Compare sweeps. A 1–1 seat-swapped deal contributes to neither direction.
    losses=sum(x["pairLosses"] for x in recent)
    wins=sum(x["pairWins"] for x in recent)
    regressed=sum(x["pairLosses"]-x["pairWins"]>=2 and x["score"]<=.45 for x in recent)
    if regressed>=3 and losses-wins>=8:return min(current_lr,max(.00008,.5*current_lr))
    improved=sum(x["pairWins"]-x["pairLosses"]>=2 and x["score"]>=.55 for x in recent)
    if improved>=3 and wins-losses>=8 and abs(last_kl)<.001:return min(.00032,1.08*current_lr)
    return current_lr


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
        wire=os.environ.get("OPAI_HISTORY_"+format_name.upper()+"_WIRE",os.environ.get("OPAI_HISTORY_WIRE",""))
        self.process = subprocess.Popen(["node","scripts/dual-history-rollout.mjs"],cwd=root,
            env={**os.environ,"OPAI_HISTORY_POOL_DIR":str(folder.parent/"pools"),"OPAI_HISTORY_WIRE":wire,
                 "OPAI_HISTORY_FRAME":"1" if wire in ("","binary") else "0"},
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
        marker=self.reader.read(1)
        if not marker:
            raise RuntimeError(f"{self.name} rules process ended ({self.process.poll()})")
        if marker==b"\x1e":
            sizes=self.reader.read(8)
            if len(sizes)!=8:raise EOFError("Incomplete rules-worker frame header")
            header_size,body_size=struct.unpack("<II",sizes)
            if not header_size or header_size+body_size>MAX_FRAME_BYTES:raise ValueError("Invalid rules-worker frame size")
            metadata=self.reader.read(header_size)
            if len(metadata)!=header_size:raise EOFError("Incomplete rules-worker frame metadata")
            result=decode(metadata)
            if not isinstance(result,dict) or not isinstance(result.get("views",[]),list):
                raise ValueError("Invalid rules-worker frame metadata")
            expected=0
            sections=[]
            for view in result.get("views",[]):
                actions=view.get("actions") if isinstance(view,dict) else None
                if type(actions) is not int or actions<1:raise ValueError("Invalid rules-worker action count")
                if any(k in view for k in ("base","context","options","codec","features","rawFeatures")):
                    raise ValueError("Conflicting rules-worker observation encodings")
                base_end=4*272*actions
                context_end=base_end+4*256
                size=context_end+4*48*actions
                expected+=size
                sections.append((view,base_end,context_end,size))
            if expected!=body_size:raise ValueError("Inconsistent rules-worker feature dimensions")
            for view,base_end,context_end,size in sections:
                packet=memoryview(self.reader.read(size))
                if len(packet)!=size:raise EOFError("Incomplete rules-worker feature payload")
                view.update(base=packet[:base_end],context=packet[base_end:context_end],options=packet[context_end:])
            self.bytes+=9+header_size+body_size
        else:
            # Older frozen runtimes and explicitly selected codecs use JSON lines.
            line=marker+self.reader.readline(MAX_FRAME_BYTES)
            if len(line)>MAX_FRAME_BYTES:raise ValueError("Invalid rules-worker JSON line size")
            if not line.endswith(b"\n"):raise EOFError("Incomplete rules-worker JSON line")
            self.bytes+=len(line)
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
        self.queue_lock=threading.Lock()
        self.closed=False
        self.thread = threading.Thread(target=self._serve,daemon=True)
        self.thread.start()

    def score(self,model,views,temperature,greedy):
        return self.submit(model,views,temperature,greedy).result()

    def submit(self,model,views,temperature,greedy):
        ticket = Future()
        with self.queue_lock:
            if self.closed:raise RuntimeError("Inference service is closed")
            self.queue.put((model,views,temperature,greedy,ticket))
        return ticket

    def _serve(self):
        while True:
            first = self.queue.get()
            if first is None: return
            batch=[first]
            # Work queued while the GPU was busy is already available for batching.
            # At the tail of a tournament a waiting game can be the only producer.
            while True:
                try: item=self.queue.get_nowait()
                except Empty: break
                if item is None: self.queue.put(None); break
                batch.append(item)
            groups=defaultdict(list)
            for model,views,temp,greedy,ticket in batch:
                if ticket.set_running_or_notify_cancel():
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
        with self.queue_lock:
            if not self.closed:
                self.closed=True
                self.queue.put(None)
        self.thread.join(timeout=8)


class TimeLimit(Exception):
    pass


def record(path, data):
    tmp=path.with_suffix(".part")
    payload=encode(data)
    if igzip is None:
        with gzip.open(tmp,"wb",compresslevel=1) as dest:dest.write(payload)
    else:
        tmp.write_bytes(igzip.compress(payload,compresslevel=1,mtime=0))
    os.replace(tmp,path)


def archive_failures(out, format_name, failures, scheduled, decisions):
    """Keep aborted games outside terminal samples and arena adjudications."""
    folder=out.parent/"diagnostics"/out.name
    folder.mkdir(parents=True,exist_ok=True)
    epoch_file=out.parent/"epoch.json"
    epoch=decode(epoch_file.read_bytes()) if epoch_file.exists() else {}
    provenance={key:epoch[key] for key in ("epoch","attempt","champion","candidateSha256","workerRevision","featureEncoder")
                if key in epoch}
    paths=[]
    for failure in failures:
        gid=failure["id"]
        name=hashlib.sha256(str(gid).encode()).hexdigest()[:16]+"-"+str(time.time_ns())+".json.gz"
        path=folder/name
        record(path,{**scheduled.get(gid,{}),**failure,"format":format_name,"terminal":False,
                     "trainingEligible":False,"gateEligible":False,"provenance":provenance,
                     "decisions":decisions.get(gid,[])})
        paths.append(path)
    return paths


def run_games(workers,in_flight,games,champion,candidate,broker,out,until,stop,on_game,temperature=.82):
    """Persist each finished game immediately. Only terminal whole-game rows reach the learner."""
    out.mkdir(parents=True,exist_ok=True)
    todo=Queue()
    results=[]
    # A resumed paired arena must preserve the opportunity set on both sides.
    # Older duel archives used the complete, unfiltered legal menu.
    archived_menu_versions=set()
    for game in games:
        path=out/(game["id"]+".json.gz")
        if not path.exists():
            todo.put(game)
            continue
        with gzip.open(path,"rb") as f:stored=decode(f.read())
        if any(stored[k]!=game[k] for k in ("id","seed","deckIndices","first")) or not stored["winner"]:
            raise ValueError("Saved game disagrees with scheduled deal: "+game["id"])
        if workers[0].name=="duel":
            archived_menu_versions.add(stored.get("policyMenuVersion",0))
        results.append({**game,"winner":stored["winner"],"moves":stored["moves"],
                        "decisions":len(stored["decisions"]),"path":str(path)})
    if len(archived_menu_versions)>1 or not archived_menu_versions.issubset({0,1,2}):
        raise ValueError("Existing duel cohort has conflicting policy menu versions")
    menu_version=next(iter(archived_menu_versions),2) if workers[0].name=="duel" else 0
    # Preserve inter-game batching while distributing small arenas across every worker.
    in_flight=min(in_flight,max(1,(todo.qsize()+len(workers)-1)//len(workers)))
    initial = [[] for worker in workers]
    for _ in range(in_flight):
        for assignment in initial:
            try: assignment.append(todo.get_nowait())
            except Empty: break

    def play(worker, first_games):
        active, decisions, records = {}, {}, []
        def check_time():
            if stop.is_set() or time.time()>=until:raise TimeLimit()

        def receive(message, expected):
            check_time()
            data=worker.request(message)
            views=data.get("views",[])
            done=data.get("done",[])
            failed=data.get("failed",[])
            diagnostics=archive_failures(out,worker.name,failed,active,decisions) if failed else []
            reported=[r["id"] for r in [*views,*done,*failed]]
            if len(reported)!=len(expected) or set(reported)!=set(expected):
                raise RuntimeError("Missing or duplicate game after advancing rules")
            for outcome in done:
                gid=outcome["id"]
                spec=active.pop(gid)
                if outcome.get("policyMenuVersion",0)!=menu_version:
                    raise ValueError("Rules worker returned a different policy menu version for "+gid)
                winner=outcome.get("winner","")
                if winning_side(winner) not in ("A","B","p1","p2","draw","DRAW"):
                    raise ValueError("Missing terminal winner in "+gid)
                game={**spec,**outcome,"decisions":decisions.pop(gid)}
                path=out/(gid+".json.gz")
                record(path,game)
                item={**spec,"winner":winner,"moves":outcome.get("moves",len(outcome.get("trace",[]))),
                      "decisions":len(game["decisions"]),"path":str(path)}
                records.append(item);on_game(item)
            if failed:
                reasons="; ".join(f"{r['id']}: {r['reason']}" for r in failed)
                raise RuntimeError(f"Incomplete simulation: {reasons}; full diagnostic: {diagnostics[0]}")
            return views

        def start(batch):
            if not batch:return []
            deals=[]
            for g in batch:
                active[g["id"]]=g
                decisions[g["id"]]=[]
                deals.append({k:g[k] for k in ("id","seed","deckIndices","first")})
            return receive({"op":"start","format":worker.name,"games":deals,"policyMenuVersion":menu_version},
                           [g["id"] for g in batch])

        views=start(first_games)
        while True:
            # Node can deal new games while other boards await decisions. Top up
            # those vacated slots before assembling the next shared GPU request.
            while len(active)<in_flight:
                refill=[]
                for _ in range(in_flight-len(active)):
                    try: refill.append(todo.get_nowait())
                    except Empty: break
                if not refill:break
                views.extend(start(refill))
            if not active:break
            check_time()
            if len(views)!=len(active) or {v["id"] for v in views}!=set(active):
                raise RuntimeError("Missing pending decision for active game")
            groups=defaultdict(list)
            for v in views:
                spec=active[v["id"]]
                model=candidate if candidate is not None and winning_side(v["seat"])==spec["candidateSide"] else champion
                groups[model].append(v)
            choices=[]
            tickets={model:broker.submit(model,group,temperature,True) for model,group in groups.items()} if (
                candidate is not None and len(groups)>1 and hasattr(broker,"submit")) else {}
            for model,group in groups.items():
                chosen=tickets[model].result() if tickets else broker.score(model,group,temperature,candidate is not None)
                for v,pick in zip(group,chosen,strict=True):
                    choices.append({"id":v["id"],"revision":v["revision"],"index":int(pick["index"])})
                    if candidate is None:
                        decisions[v["id"]].append({**v,**pick,"temperature":temperature})
            views=receive({"op":"step","choices":choices},list(active))
        return records
    with ThreadPoolExecutor(max_workers=len(workers)) as ex:
        tasks=[ex.submit(play,w,assignment) for w,assignment in zip(workers,initial,strict=True)]
        for f in as_completed(tasks):
            results.extend(f.result())
    if len(results)!=len(games):raise RuntimeError("Incomplete tournament or evaluation")
    return sorted(results,key=lambda item:item["id"])
