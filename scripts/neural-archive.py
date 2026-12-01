"""Keep complete JSONL captures and their provenance outside the simulation cache."""
import argparse
import hashlib
import json
import shutil
import zipfile
from pathlib import Path


def digest(path):
    h=hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda:f.read(1<<20), b""): h.update(chunk)
    return h.hexdigest()


def archive(source, dest):
    source, dest=source.resolve(), dest.resolve()
    if dest==source or source in dest.parents:
        raise ValueError("Archive must be outside acquisition directory")
    records=[]
    for manifest in sorted(source.rglob("*.jsonl.meta.json")):
        data=Path(str(manifest)[:-len(".meta.json")])
        if not data.is_file():continue
        info=json.loads(manifest.read_text(encoding="utf8"))
        target=dest/data.relative_to(source).with_suffix(".zip")
        target.parent.mkdir(parents=True,exist_ok=True)
        relative=target.relative_to(dest).as_posix()
        checksum=info.get("dataSha256") or digest(data)
        if target.exists():
            with zipfile.ZipFile(target) as z:
                if json.loads(z.comment)["dataSha256"]!=checksum:
                    raise ValueError("Existing archive does not match "+relative)
        else:
            if info.get("dataSha256") and digest(data)!=checksum:raise ValueError("Invalid capture hash "+str(data))
            tmp=target.with_suffix(".part")
            files=[data,manifest]
            ledger=Path(str(data)+".ledger.jsonl")
            if ledger.exists():
                if info.get("ledgerSha256") and digest(ledger)!=info["ledgerSha256"]:raise ValueError("Invalid ledger")
                files.append(ledger)
            with zipfile.ZipFile(tmp,"w",compression=zipfile.ZIP_DEFLATED,compresslevel=1,allowZip64=True) as z:
                for f in files:z.write(f, f.name)
                z.comment=json.dumps({"dataSha256":checksum}).encode()
            with zipfile.ZipFile(tmp) as z:
                if z.testzip() is not None:raise ValueError("Archive failed CRC verification")
            tmp.replace(target)
        records.append({"archive":relative,"dataSha256":checksum,"games":info.get("games"),
                        "decisions":info.get("decisions"),"verifiedReplay":bool(info.get("replayVerification"))})
    summary=dest/"index.json"
    temp=summary.with_suffix(".tmp")
    temp.write_text(json.dumps(records,indent=2)+"\n",encoding="utf-8")
    temp.replace(summary)
    print(f"{len(records)} datasets indexed at {summary}")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source",type=Path)
    parser.add_argument("dest",type=Path)
    args=parser.parse_args()
    archive(args.source,args.dest)
