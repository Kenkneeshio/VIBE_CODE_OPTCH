"""Verify every original, game front, thumbnail and pre-upgrade archive entry."""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
from zipfile import ZipFile

from PIL import Image

from install_oppp_originals import ARCHIVES, HQ, ROOT, WEB, library_lock, read_catalog


def audit_print(pair):
    code, record = pair
    path = HQ / "originals" / record["file"]
    with path.open("rb") as source:
        hashed = sha256()
        for block in iter(lambda: source.read(1024 * 1024), b""):
            hashed.update(block)
    if path.stat().st_size != record["bytes"] or hashed.hexdigest() != record["sha256"]:
        raise ValueError(f"Original checksum or size mismatch: {code}")
    with Image.open(path) as image:
        if list(image.size) != [record["width"], record["height"]]:
            raise ValueError(f"Original dimensions mismatch: {code}")
    with Image.open(WEB / "art" / f"{code}.webp") as front:
        if front.format != "WEBP":
            raise ValueError(f"Invalid game front: {code}")
        original_size = (record["width"], record["height"])
        if record["display"] == "original-derived" and front.size != original_size:
            raise ValueError(f"Game front dimensions mismatch: {code}")
    with Image.open(WEB / "thumbnails" / f"{code}.webp") as thumb:
        if thumb.format != "WEBP" or thumb.width > 150 or thumb.height > 210:
            raise ValueError(f"Invalid thumbnail: {code}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    cards, print_codes = read_catalog()
    index = json.loads((HQ / "manifest.json").read_bytes())
    library = json.loads((HQ / "catalog/library.json").read_bytes())
    prints = index["prints"]
    if (index["missing"] or set(prints) != cards.keys() | print_codes.keys()
            or set(library["printings"]) != set(prints) or library["cards"] != cards):
        raise ValueError("Catalog coverage mismatch")
    for code, record in prints.items():
        entry = library["printings"][code]
        if entry["sha256"] != record["sha256"] or entry["original"] != "originals/" + record["file"]:
            raise ValueError(f"Catalog reference mismatch: {code}")
    with ThreadPoolExecutor(max_workers=4) as pool:
        for _ in pool.map(audit_print, prints.items()):
            pass
    archive = next(iter(sorted(ARCHIVES.glob("before-hq-*.zip"))))
    with ZipFile(archive) as backup:
        expected = json.loads(backup.read("sha256.json"))
        if set(backup.namelist()) != set(expected) | {"sha256.json"}:
            raise ValueError("Archive inventory mismatch")
        for name, checksum in expected.items():
            if sha256(backup.read(name)).hexdigest() != checksum:
                raise ValueError(f"Archive checksum mismatch: {name}")
    duplicates = defaultdict(list)
    for code, record in prints.items():
        duplicates[record["sha256"]].append(code)
    def dimensions(record):
        return [record["width"], record["height"]]
    ordered = sorted(prints.values(), key=lambda r: r["width"] * r["height"])
    report = {
        "cards": len(cards), "printCodes": len(prints), "missingOriginals": index["missing"],
        "originalBytes": sum(r["bytes"] for r in prints.values()),
        "smallestByArea": dimensions(ordered[0]), "largestByArea": dimensions(ordered[-1]),
        "sameSourceImage": [sorted(group) for group in duplicates.values() if len(group) > 1],
        "backup": archive.relative_to(ROOT).as_posix(), "backupFiles": len(expected),
        "backupBytes": archive.stat().st_size
    }
    rendered = json.dumps(report, indent=2) + "\n"
    if args.report:
        args.report.write_text(rendered, encoding="utf8")
    print(rendered)


if __name__ == "__main__":
    with library_lock():
        main()
