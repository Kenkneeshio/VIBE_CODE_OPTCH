"""Atomically publish a dashboard snapshot while other Windows processes read it."""
import json
import os
from pathlib import Path
import tempfile
import time


def publish_bytes(target, data):
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as output:
        temp = Path(output.name)
        output.write(data)
    try:
        for attempt in range(8):
            try:
                os.replace(temp, target)
                return True
            except PermissionError as error:
                if os.name != "nt" or error.winerror not in (5, 32, 33):
                    raise
                time.sleep(.015 * (attempt + 1))
        return False
    finally:
        temp.unlink(missing_ok=True)

def publish_workflow_ledger(state):
    target = Path("public/benchmark-tables/opai-workflow/ledger.json")
    target.parent.mkdir(parents=True, exist_ok=True)
    snapshot = {key: state.get(key) for key in ("phase", "updated", "games", "decisions")}
    return publish_bytes(target, json.dumps(snapshot).encode())
