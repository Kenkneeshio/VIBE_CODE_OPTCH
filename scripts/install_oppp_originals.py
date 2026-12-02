"""Install high-quality OPPP standalone ZIP exports into the simulator's card library."""
import argparse
import hashlib
import io
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZIP_STORED, ZipFile

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
HQ = ROOT / "assets/card-art-hq"
ARCHIVES = ROOT / "archives/card-art"
WEB = ROOT / "public"
EXTENSIONS = {"PNG": "png", "JPEG": "jpg", "WEBP": "webp"}


@contextmanager
def library_lock():
    HQ.mkdir(parents=True, exist_ok=True)
    with (HQ / ".import.lock").open("a+b") as lock:
        if os.name == "nt":
            import msvcrt

            if lock.tell() == 0:
                lock.write(b"0")
                lock.flush()
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl

            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        yield


def digest(data):
    return hashlib.sha256(data).hexdigest()


def atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, suffix=".part", delete=False) as output:
        temp = Path(output.name)
        try:
            output.write(data)
        except BaseException:
            output.close()
            temp.unlink(missing_ok=True)
            raise
    try:
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def archive_existing():
    ARCHIVES.mkdir(parents=True, exist_ok=True)
    existing = sorted(ARCHIVES.glob("before-hq-*.zip"))
    if existing:
        return existing[0]
    archive = ARCHIVES / f"before-hq-{date.today():%Y%m%d}.zip"
    temporary = archive.with_suffix(".part")
    checksums = {}
    try:
        with ZipFile(temporary, "w", ZIP_STORED) as backup:
            for folder in (WEB / "art", WEB / "thumbnails"):
                for path in sorted(folder.glob("*")):
                    if path.is_file():
                        name = path.relative_to(ROOT).as_posix()
                        payload = path.read_bytes()
                        checksums[name] = digest(payload)
                        backup.writestr(name, payload)
            backup.writestr("sha256.json", json.dumps(checksums))
        with ZipFile(temporary) as backup:
            for name, expected in checksums.items():
                if digest(backup.read(name)) != expected:
                    raise ValueError(f"Backup verification failed for {name}")
        os.replace(temporary, archive)
    finally:
        temporary.unlink(missing_ok=True)
    return archive


def install_print(pair, entries):
    code, raw = pair
    sha = digest(raw)
    record = entries.get(code, {})
    front = WEB / "art" / f"{code}.webp"
    thumb = WEB / "thumbnails" / front.name
    if (record.get("sha256") == sha and (HQ / "originals" / record["file"]).is_file()
            and front.is_file() and thumb.is_file()):
        return code, record
    with Image.open(io.BytesIO(raw)) as image:
        image.load()
        width, height = image.size
        if width < 100 or height < 100 or image.format not in EXTENSIONS:
            raise ValueError(f"Invalid standalone image for {code}")
        if record and (record["width"] > width or record["height"] > height):
            raise ValueError(f"Source image is smaller than the installed master for {code}")
        filename = f"{code}.{EXTENSIONS[image.format]}"
        atomic(HQ / "originals" / filename, raw)
        keep = False
        if front.exists():
            with Image.open(front) as previous:
                keep = previous.width > width or previous.height > height
        rgb = image.convert("RGBA" if "A" in image.getbands() else "RGB")
        if not keep:
            output = io.BytesIO()
            rgb.save(output, "WEBP", quality=93, method=2)
            atomic(front, output.getvalue())
        if keep:
            with Image.open(front) as previous:
                rgb = previous.convert("RGB")
        rgb.thumbnail((150, 210), Image.Resampling.LANCZOS)
        preview = io.BytesIO()
        rgb.save(preview, "WEBP", quality=85)
        atomic(thumb, preview.getvalue())
    return code, dict(file=filename, width=width, height=height, bytes=len(raw),
                      sha256=sha, display="retained-larger" if keep else "original-derived")


def save_zip(path, allowed, entries):
    with ZipFile(path) as archive:
        images = []
        seen = set()
        for member in archive.infolist():
            name = Path(member.filename)
            code = name.stem.upper()
            if code not in allowed or name.suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
                continue
            if code in seen:
                raise ValueError(f"Duplicate print code in {path.name}: {code}")
            seen.add(code)
            images.append((code, archive.read(member)))
    if not images:
        raise ValueError(f"No recognized card images in {path.name}")
    with ThreadPoolExecutor(max_workers=5) as pool:
        entries.update(pool.map(lambda pair: install_print(pair, entries), images))
    return len(images)


def read_catalog():
    cards = json.loads((ROOT / "data/cards.json").read_bytes())
    prints = json.loads((ROOT / "data/oppp-print-codes.json").read_bytes())
    fresh = HQ / "catalog/oppp-print-codes.json"
    if fresh.is_file():
        prints.update(json.loads(fresh.read_bytes()))
    return cards, prints


def publish_catalog(cards, print_urls, entries):
    codes = cards.keys() | print_urls.keys()
    missing = sorted(codes - entries.keys())
    paths = {}
    for code in sorted(codes):
        base = re.sub(r"AA\d*$", "", code)
        item = {"card": base if base in cards else None,
                "sourcePreview": print_urls.get(code),
                "original": None}
        if code in entries:
            record = entries[code]
            item.update(original="originals/" + record["file"], width=record["width"],
                        height=record["height"], sha256=record["sha256"],
                        gameFront="/art/" + code + ".webp", thumbnail="/thumbnails/" + code + ".webp")
        paths[code] = item
    atomic(HQ / "catalog/library.json", json.dumps({
        "cards": cards, "printings": paths, "missingOriginals": missing
    }, ensure_ascii=False, separators=(",", ":")).encode())
    atomic(HQ / "manifest.json", json.dumps({
        "source": "https://oppp.online/print", "prints": entries, "missing": missing
    }, indent=1).encode())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("zips", type=Path, nargs="+")
    args = parser.parse_args()
    with library_lock():
        cards, prints = read_catalog()
        index = HQ / "manifest.json"
        entries = json.loads(index.read_bytes())["prints"] if index.is_file() else {}
        archive_existing()
        for path in args.zips:
            count = save_zip(path, cards.keys() | prints.keys(), entries)
            publish_catalog(cards, prints, entries)
            print(f"{path.name}: {count} fronts; {len(entries)} distinct originals", flush=True)


if __name__ == "__main__":
    main()
