"""Index OPPP's own print labels and thumbnail paths, including numbered alternate arts."""
import json
import re
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit

from sync_cards import DATA, session, write_json


def lookup(query):
    with session() as client:
        response = client.get("https://oppp.online/get-thumbnails", params={"query": query}, timeout=35)
        response.raise_for_status()
        return response.json()["thumbnails"]


if __name__ == "__main__":
    catalog = json.loads((DATA / "cards.json").read_text(encoding="utf8"))
    don = {r["label"] for r in lookup("DON") if re.fullmatch(r"DON-\d{3}", r["label"])}
    ids = set(catalog) | don
    queries = sorted({code[:-1] + "X" for code in ids})
    result = {}
    with ThreadPoolExecutor(max_workers=5) as pool:
        for rows in pool.map(lookup, queries):
            for row in rows:
                label = row["label"].upper()
                match = re.fullmatch(r"([A-Z0-9]+-\d{3})(?:AA\d*)?", label)
                if not match or match[1] not in ids:
                    continue
                thumb = row["url"]
                if not thumb.startswith("/static/thumbs/") or urlsplit(thumb).netloc:
                    raise ValueError(f"Unexpected thumbnail path for {label}")
                result[label] = thumb
    if len(result) < len(catalog) or "ST01-001AA1" not in result or "DON-001" not in result:
        raise ValueError("Incomplete print-code index")
    write_json(DATA / "oppp-print-codes.json", dict(sorted(result.items())))
    print(f"{len(result)} OPPP print codes indexed")
