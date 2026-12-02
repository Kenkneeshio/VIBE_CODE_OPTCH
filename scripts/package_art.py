"""Build the three downloadable asset packs with paths relative to the repository root."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

from PIL import Image
from sync_cards import ART, DATA, ROOT, OPPP

CACHE = ROOT / ".cache"
OUT = ROOT / "assets"
UI_FILES = (
    "public/ui/compass.png", "public/ui/effects.css", "public/style.css",
    "public/index.html", "public/app.mjs", "public/decks.mjs", "public/engine.mjs",
    "public/general-play.mjs", "public/practice-rules.mjs", "public/browser-recordings.mjs",
    "public/catalog-table.html", "public/catalog-table.mjs", "public/field-card.mjs", "public/field-status.css",
    "public/rps-opening.mjs", "public/table-request.mjs", "public/table-display.mjs", "public/deck-destinations.mjs",
    "public/simulation.html", "public/simulation.mjs", "public/preload-engine.mjs",
    "public/training-watch.html", "public/training-watch.mjs", "public/training-watch.css",
    "public/benchmark-viewer.mjs", "public/benchmark-viewer.css",
    "public/deepseek-benchmark.html", "public/deepseek-benchmark.mjs", "public/deepseek-benchmark.css",
    "public/opai-history.html", "public/opai-history.mjs", "public/opai-history.css",
    "public/benchmark-tables/move-assets/move-cues.mjs",
    "public/benchmark-tables/move-assets/move-feedback.mjs",
    "public/benchmark-tables/move-assets/move-sound.mjs",
    "public/benchmark-tables/move-assets/move-visuals.mjs",
    "public/benchmark-tables/move-assets/move-visuals.css",
    "public/benchmark-tables/move-assets/move-icons.webp",
    "public/benchmark-tables/move-assets/attached-don.webp",
    "public/benchmark-tables/move-assets/card-status.mjs",
    "public/benchmark-tables/move-assets/card-status.css",
    "public/benchmark-tables/move-assets/index.html",
    "public/benchmark-tables/move-assets/preview.css",
    "public/benchmark-tables/move-assets/preview.mjs",
    "public/benchmark-tables/move-assets/move-groups.mjs",
    "public/benchmark-tables/move-assets/sample-card.mjs",
    "public/benchmark-tables/move-assets/tour.html",
    "public/benchmark-tables/move-assets/tour.css",
    "public/benchmark-tables/move-assets/tour.mjs",
    *(p.relative_to(ROOT).as_posix() for p in sorted((ROOT / "public/benchmark-tables/move-assets/tour").glob("*")) if p.is_file()),
    "public/benchmark-tables/move-assets/backs/regular.webp",
    "public/benchmark-tables/move-assets/backs/don.webp",
    "public/benchmark-tables/move-assets/backs/leader.webp",
    "public/benchmark-tables/move-assets/backs/sources.json",
)


def put(archive, manifest, key, name, payload, **fields):
    archive.writestr(name, payload, compress_type=ZIP_STORED)
    manifest["files"][key] = {"file": name, "sha256": sha256(payload).hexdigest(), **fields}


def finish(archive, manifest):
    archive.writestr("manifest.json", json.dumps(manifest, indent=2), compress_type=ZIP_DEFLATED)


def verify_and_publish(name):
    temp = OUT / (name + ".part")
    with ZipFile(temp) as z:
        manifest = json.loads(z.read("manifest.json"))
        expected = {v["file"] for v in manifest["files"].values()} | {"manifest.json"}
        if expected != set(z.namelist()) or len(expected) != len(z.infolist()):
            raise ValueError(f"Incorrect archive members in {name}")
        for item in manifest["files"].values():
            payload = z.read(item["file"])
            if sha256(payload).hexdigest() != item["sha256"]:
                raise ValueError(f"Corrupt {item['file']}")
            if "width" in item:
                with Image.open(BytesIO(payload)) as image:
                    image.load()
                    if image.size != (item["width"], item["height"]):
                        raise ValueError(f"Incorrect dimensions for {item['file']}")
    temp.replace(OUT / (name + ".zip"))
    print(f"{name}: {len(manifest['files'])} files, {len(manifest.get('missing', []))} missing", flush=True)


def build():
    ids = sorted(json.loads((DATA / "cards.json").read_text(encoding="utf-8")))
    OUT.mkdir(exist_ok=True)
    meta = {"source": OPPP, "catalogCount": len(ids), "scope": "One front per card number", "files": {}, "missing": []}
    thumbs = {**meta, "files": {}, "missing": []}
    with ZipFile(OUT / "card-art.part", "w") as full_zip, ZipFile(OUT / "card-thumbnails.part", "w") as thumb_zip:
        for code in ids:
            full = CACHE / "print-fronts" / (code + ".webp")
            if not full.exists():
                full = ART / (code + ".webp")
            if full.exists():
                payload = full.read_bytes()
                with Image.open(BytesIO(payload)) as img:
                    width, height = img.size
                    if width < 200:
                        raise ValueError(f"Expected print front for {code}")
                    small = img.convert("RGB")
                put(full_zip, meta, code, f"public/art/{code}.webp", payload, width=width, height=height)
            else:
                meta["missing"].append(code)
                fallback = CACHE / "oppp-fronts" / (code + ".webp")
                if not fallback.exists():
                    thumbs["missing"].append(code)
                    continue
                with Image.open(fallback) as img:
                    small = img.convert("RGB")
            small.thumbnail((150, 210), Image.Resampling.LANCZOS)
            buf = BytesIO()
            small.save(buf, "WEBP", quality=83, method=4)
            put(thumb_zip, thumbs, code, f"public/thumbnails/{code}.webp", buf.getvalue(),
                width=small.width, height=small.height)
        finish(full_zip, meta)
        finish(thumb_zip, thumbs)
    for name in ("card-art", "card-thumbnails"):
        verify_and_publish(name)
    build_ui()
    if meta["missing"] or thumbs["missing"]:
        print("Missing fronts", meta["missing"], "missing thumbnails", thumbs["missing"])


def build_ui():
    OUT.mkdir(exist_ok=True)
    ui = {"scope": "Simulator interface updates, original move pictograms, animations and synthesized sound",
          "files": {}}
    with ZipFile(OUT / "game-ui-effects.part", "w") as z:
        for name in UI_FILES:
            put(z, ui, name, name, (ROOT / name).read_bytes())
        finish(z, ui)
    verify_and_publish("game-ui-effects")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ui-only", action="store_true",
                        help="Build the interface and move feedback ZIP independently of the card archives")
    if parser.parse_args().ui_only:
        build_ui()
    else:
        build()
