"""Atomically publish a dashboard snapshot while other Windows processes read it."""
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
