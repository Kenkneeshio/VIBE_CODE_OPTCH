"""Aggregate whole independently seeded deals for a bounded DAgger refit. Run from repository root."""
import argparse
import hashlib
import json
import re
import subprocess
import sys
import time
from pathlib import Path


def merge(inputs, destination, cap):
    # The collector writes game first and may also write the explicit group. Fail closed if its schema changes.
    prefix = re.compile(rb'^\{"game":(\d+),(?:"group":("(?:[^"\\]|\\.)*"),)?')
    lengths = {}
    sources = []
    def key(line, seed):
        m = prefix.match(line)
        if m is None:
            raise ValueError("Unrecognized collector row prefix")
        return json.loads(m[2]) if m[2] else seed + "/" + m[1].decode()
    def serialized(line, seed):
        group = key(line, seed)
        if b'"group":' not in line[:prefix.match(line).end()]:
            line = b'{"group":' + json.dumps(group).encode() + b',' + line[1:]
        return group, line
    seen = set()
    for path in inputs:
        meta = json.loads(Path(str(path)+".meta.json").read_text())
        if meta["encoderVersion"] != "roger-public-v2" or meta["menuRevision"] != 4:
            raise ValueError("Incompatible dataset "+str(path))
        checksum = hashlib.sha256()
        source_groups = set()
        with path.open("rb") as f:
            for line in f:
                checksum.update(line)
                g, row = serialized(line, meta["seed"])
                lengths[g] = lengths.get(g, 0) + len(row)
                source_groups.add(g)
        if seen.intersection(source_groups):
            raise ValueError("Duplicate seed groups across sources")
        seen |= source_groups
        sources.append({"file":str(path),"sha256":checksum.hexdigest(),"seed":meta["seed"],"groups":len(source_groups)})
    selected, size = set(), 0
    for g in sorted(lengths, key=lambda g: hashlib.sha256(("buffer-v1/"+g).encode()).digest()):
        if lengths[g] + size <= cap:
            selected.add(g)
            size += lengths[g]
    count = 0
    with destination.open("xb") as out:
        for path, source in zip(inputs,sources):
            with path.open("rb") as f:
                for line in f:
                    g,row = serialized(line,source["seed"])
                    if g in selected:
                        out.write(row)
                        count += 1
    manifest = {"source":"aggregated-dagger","dimension":200,"encoderVersion":"roger-public-v2","menuRevision":4,
                "groups":len(selected),"availableGroups":len(lengths),"decisions":count,"bytes":size,"capacityBytes":cap,
                "bufferSelection":"whole deals ranked by sha256(buffer-v1/group)","sources":sources}
    Path(str(destination)+".meta.json").write_text(json.dumps(manifest,indent=2)+"\n")
    return manifest


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("root",type=Path)
    p.add_argument("round",type=int)
    p.add_argument("--cap-mib",type=int,default=432)
    p.add_argument("--max-seconds",type=int,default=300)
    opt=p.parse_args()
    stop=time.monotonic()+opt.max_seconds
    live=opt.root/"live"
    status=json.loads((live/"status.json").read_text())
    if len(status["rounds"])<opt.round:
        raise ValueError("Requested round has not finished evaluation")
    folder=opt.root/"aggregate"/f"round-{opt.round:03}"
    folder.mkdir(parents=True,exist_ok=False)
    dataset=folder/"buffer.jsonl"
    rounds=[live/f"round-{i:03d}" for i in range(1,opt.round+1)]
    manifest=merge([opt.root/"demo.jsonl"]+[r/"corrections.jsonl" for r in rounds],dataset,opt.cap_mib*2**20)
    candidates=[*rounds,*sorted(folder.parent.glob("round-*"))]
    results=[]
    for c in candidates:
        score=c/"paired-nov30-hour-dev.json"
        if score.exists() and (c/"model.json").exists():
            dev=json.loads(score.read_text())
            if dev["pairs"]==16 and not dev["unfinished"]:
                results.append((dev["modelWins"],str(c)))
    best=Path(max(results)[1])
    def run(cmd,filename):
        with (folder/filename).open("w") as stream:
            subprocess.run(cmd,check=True,stdout=stream,stderr=subprocess.STDOUT,timeout=max(.001,stop-time.monotonic()))
    try:
        run([sys.executable,"-u","scripts/neural-train.py","--input",str(dataset),"--output-dir",str(folder),"--init-model",str(best/"model.json"),
             "--epochs","8","--objective","teacher","--batch-size","256","--device","cuda"],"epochs.log")
        run(["node","scripts/neural-evaluate.mjs",str(folder),"16","nov30-hour-dev"],"evaluation.log")
    finally:
        dataset.unlink(missing_ok=True)
    dev=json.loads((folder/"paired-nov30-hour-dev.json").read_text())
    print(json.dumps({"directory":str(folder),"seedGroups":manifest["groups"],"decisions":manifest["decisions"],
                      "initial":str(best),"wins":dev["modelWins"],"losses":dev["engineWins"],"unfinished":dev["unfinished"]}),flush=True)


if __name__=="__main__":
    main()
