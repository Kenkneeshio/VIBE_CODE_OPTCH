"""Cache OPPP print fronts and verify sheet assignments against keyed previews."""
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import json

import numpy as np
from PIL import Image
from scipy.optimize import linear_sum_assignment
from scipy.spatial.distance import cdist
import requests

from sync_cards import ART, DATA, ROOT, printable_images, session


FRONTS = ROOT / ".cache" / "print-fronts"
THUMBS = ROOT / ".cache" / "oppp-fronts"


def features(image):
    return np.array(image.convert("RGB").resize((16, 22), Image.Resampling.BOX), dtype=float).flatten()


def thumbnail(code, client):
    file = THUMBS / f"{code}.webp"
    if file.exists():
        with Image.open(file) as im:
            return features(im)
    r = client.get(f"https://oppp.online/api/card-thumb/{code.lower()}.png", timeout=30)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    with Image.open(BytesIO(r.content)) as im:
        return features(im)


def sheet(codes):
    if not codes:
        return []
    try:
        images = printable_images(codes)
    except (requests.RequestException, ValueError, RuntimeError) as exc:
        if isinstance(exc, requests.HTTPError) and exc.response.status_code in (401, 403, 429):
            raise
        if len(codes) == 1:
            return [(codes[0], str(exc))]
        mid = len(codes) // 2
        return sheet(codes[:mid]) + sheet(codes[mid:])
    # A print sheet can reorder leaders. Pair each placed image to the closest
    # named preview, then re-request ambiguous or unmatched images by number.
    if len(codes) > 1:
        with session() as client:
            references = [thumbnail(c, client) for c in codes]
        known = [i for i, ref in enumerate(references) if ref is not None]
        matched = {}
        if known:
            distances = cdist([references[i] for i in known], [features(im) for im in images], "cityblock") / (16*22*3)
            rows, cols = linear_sum_assignment(distances)
            for i, j in zip(rows, cols):
                if distances[i,j] < 22 and j == np.argmin(distances[i]):
                    matched[codes[known[i]]] = images[j]
    else:
        matched = {codes[0]:images[0]}
    failures = []
    for code in codes:
        if code not in matched:
            failures.extend(sheet([code]))
            continue
        image = matched[code]
        if image.width < 200 or not 0.63 < image.width / image.height < 0.82:
            failures.append((code, f"Unsuitable print dimensions {image.size}"))
            continue
        dest = FRONTS / f"{code}.webp"
        temp = dest.with_suffix(".part")
        image.save(temp, "WEBP", quality=90, method=4)
        temp.replace(dest)
    return failures


def main():
    cards = json.loads((DATA / "cards.json").read_text(encoding="utf-8"))
    FRONTS.mkdir(parents=True, exist_ok=True)
    missing = [c for c in sorted(cards) if not (FRONTS / f"{c}.webp").exists() and not (ART / f"{c}.webp").exists()]
    batches = [missing[i:i+25] for i in range(0,len(missing),25)]
    failures = []
    with ThreadPoolExecutor(max_workers=2) as pool:
        for i, result in enumerate(pool.map(sheet,batches),1):
            failures.extend(result)
            if i % 5 == 0:
                print(f"Print sheets {i}/{len(batches)}; {len(failures)} unresolved",flush=True)
    print("Unresolved print fronts:", failures,flush=True)
    (FRONTS.parent / "missing-fronts.json").write_text(json.dumps(dict(failures),indent=2),encoding="utf-8")


if __name__=="__main__":
    main()
