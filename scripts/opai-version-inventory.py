"""Inventory saved neural policies by content hash; keep round names as aliases."""
import gzip
import hashlib
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"
CACHE = ROOT / ".cache/astra-version-exam-v1"
NAMES = {"model.json", "catalog-candidate.json", "probe-policy.json", "baseline.json"}


def read(path):
    return json.loads(path.read_bytes())


def roots():
    return (ROOT / "data/neural", ROOT / "runtime/training", ROOT / ".cache", ROOT / "data/training")


def inventory():
    models = {}
    for root in roots():
        for directory, children, files in os.walk(root):
            children[:] = [n for n in children if n not in {"python-libs", "matches", ".git", "node_modules"}]
            for name in files:
                if name.removesuffix(".gz") not in NAMES:
                    continue
                path = Path(directory) / name
                try:
                    raw = path.read_bytes()
                    if name.endswith(".gz"):raw = gzip.decompress(raw)
                except (FileNotFoundError, EOFError, gzip.BadGzipFile):
                    continue
                sha = hashlib.sha256(raw).hexdigest()
                if sha not in models:
                    try:m = json.loads(raw)
                    except (json.JSONDecodeError,UnicodeDecodeError):
                        if root == ROOT/"runtime/training" or root == ROOT/".cache":continue
                        raise
                    if not isinstance(m, dict) or m.get("model") != "localopaimodelv0" or not m.get("layers"):
                        continue
                    width = len(m.get("mean", []))
                    encoding = m.get("encoderVersion") or "roger-public-v1"
                    if (encoding, width) not in {("roger-public-v1", 103), ("roger-public-v2", 200), ("catalog-public-v1", 272)}:
                        continue  # Includes a two-feature synthetic optimizer fixture.
                    models[sha] = {"sha": sha, "encoder": encoding, "paths": [], "saved": path.stat().st_mtime}
                item = models[sha]
                item["saved"] = min(item["saved"], path.stat().st_mtime)
                item["paths"].append(path.relative_to(ROOT).as_posix())
    return models
