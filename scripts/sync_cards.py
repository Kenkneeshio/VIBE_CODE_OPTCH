"""Refresh Bandai's English card data and the playable decks' OPPP print art.

Requires Python 3.10+, requests, beautifulsoup4, Pillow, and pymupdf.
Run "python scripts/sync_cards.py" from any directory. Existing art is reused;
--refresh-art requests another printable sheet. The catalog is always refreshed.
"""

import argparse
import json
import re
import tempfile
from uuid import uuid4
from threading import Lock
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from html import unescape
from urllib.parse import urljoin

import pymupdf
import requests
from bs4 import BeautifulSoup
from PIL import Image
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry


ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
ART = ROOT / "public" / "art"
BANDAI = "https://en.onepiece-cardgame.com/cardlist/"
OPPP = "https://oppp.online/print"
PDF_READER = Lock()


def session():
    client = requests.Session()
    retry = Retry(total=3, backoff_factor=1, status_forcelist=(429, 500, 502, 503, 504))
    client.mount("https://", HTTPAdapter(max_retries=retry))
    return client


def get(client, url, **kwargs):
    response = client.get(url, timeout=60, **kwargs)
    response.raise_for_status()
    return response


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, encoding="utf-8", delete=False) as temp:
        json.dump(value, temp, ensure_ascii=False, indent=2)
        temp.write("\n")
    Path(temp.name).replace(path)


def text_of(node, selector):
    field = node.select_one(selector)
    if field is None:
        return ""
    header = field.find("h3")
    if header is not None:
        header.decompose()
    # Bandai sometimes writes an attribute as a literal <Slash> HTML tag.
    # Keep its name as well as the text the HTML parser nested inside it.
    for attribute in field.find_all(["slash", "strike", "ranged", "special", "wisdom"]):
        attribute.insert_before("＜" + attribute.name.capitalize() + "＞")
    value = " ".join(field.stripped_strings)
    return "" if value == "-" else value


def read_set(series):
    with session() as client:
        html = get(client, BANDAI, params={"series": series}).content.decode("utf-8-sig")
    page = BeautifulSoup(html, "html.parser")
    series_label = page.select_one(f'#series option[value="{series}"]')
    set_name = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", series_label.get_text())).strip() if series_label else ""
    records = []
    for row in page.select("dl.modalCol"):
        info = row.select(".infoCol span")
        code = info[0].get_text(strip=True).upper()
        kind = info[-1].get_text(strip=True).upper()
        printed_cost = text_of(row, ".cost")
        printed_power = text_of(row, ".power")
        printed_counter = text_of(row, ".counter")
        printing = row["id"]
        product = row.select_one(".getInfo")
        product_name = " ".join(str(t).strip() for t in product.find_all(string=True, recursive=False)
                                if str(t).strip()) if product else ""
        record = dict(
            id=code,
            name=text_of(row, ".cardName"),
            rarity=info[1].get_text(strip=True),
            kind=kind,
            color=text_of(row, ".color"),
            attribute=text_of(row, ".attribute"),
            block=text_of(row, ".block"),
            cost=int(printed_cost or 0) if kind != "LEADER" else 0,
            power=int(printed_power or 0),
            counter=int(printed_counter or 0),
            life=int(printed_cost or 0) if kind == "LEADER" else 0,
            effect=text_of(row, ".text"),
            trigger=text_of(row, ".trigger"),
            traits=text_of(row, ".feature"),
            printedStats={"cost": printed_cost if kind != "LEADER" else "", "life": printed_cost if kind == "LEADER" else "",
                          "power": printed_power, "counter": printed_counter},
        )
        if not code or not record["name"]:
            raise ValueError(f"Malformed card in Bandai series {series}")
        records.append((printing.upper() == code, record, {"id": printing, "series": series, "product": unescape(product_name or set_name),
                                                           "rarity": record["rarity"]}))
    if not records:
        raise ValueError(f"No cards returned for Bandai series {series}")
    return records


def apply_catalog_errata(cards):
    errata = json.loads((DATA / "card-errata.json").read_text(encoding="utf-8"))
    for correction in errata["corrections"]:
        card = cards[correction["id"]]
        field = correction["field"]
        before, after = correction["before"], correction["after"]
        if before in card[field]:
            card[field] = card[field].replace(before, after, 1)
        elif after not in card[field]:
            raise ValueError(f"Review changed source wording for {card['id']} before importing")


def sync_catalog():
    with session() as client:
        html = get(client, BANDAI).content.decode("utf-8-sig")
    page = BeautifulSoup(html, "html.parser")
    series = [opt["value"] for opt in page.select("#series option[value]") if opt["value"]]
    if not series:
        raise ValueError("Bandai series list is empty")
    catalog = {}
    printings = {}
    # Prefer the original base entry to a parallel-art or reprint entry.
    with ThreadPoolExecutor(max_workers=4) as pool:
        for rows in pool.map(read_set, series):
            for base, card, printing in rows:
                printings.setdefault(card["id"], []).append(printing)
                if card["id"] not in catalog or base and not catalog[card["id"]][0]:
                    catalog[card["id"]] = (base, card)
    cards = {code: card for code, (_, card) in sorted(catalog.items())}
    apply_catalog_errata(cards)
    for code, card in cards.items():
        card["printings"] = printings[code]
    write_json(DATA / "cards.json", cards)
    write_json(DATA / "catalog-source.json", {
        "source": BANDAI, "syncedUTC": datetime.now(timezone.utc).isoformat(),
        "series": series, "uniqueCardNumbers": len(cards),
        "deduplication": "One English record per printed card number, including reprints and alternate arts under that number.",
    })
    print(f"{len(cards)} distinct card numbers from {len(series)} Bandai series", flush=True)
    return cards


def printable_images(codes):
    fields = dict(generate="1", deck_name="Grand Line "+uuid4().hex[:12], deck_list="\n".join(f"1x{code}" for code in codes),
                  duplex_flip="long", line_style="none", paper_size="LETTER", orientation="portrait",
                  card_width="2.49", card_height="3.48", gap_px="0", printer_margin_mm="6.35",
                  back_offset_x_mm="0", back_offset_y_mm="0", line_distance="0", line_thickness="0.5", email="")
    with session() as client:
        client.headers["Referer"] = OPPP
        get(client, OPPP)
        response = client.post(urljoin(OPPP, "/"), files={k: (None, v) for k, v in fields.items()}, timeout=180)
        response.raise_for_status()
        if "application/json" in response.headers.get("Content-Type", ""):
            location = response.json()
            if location.get("type") != "download":
                raise RuntimeError("OPPP did not produce a printable sheet")
            response = get(client, urljoin(OPPP, location["url"]))
        if not response.content.startswith(b"%PDF"):
            raise RuntimeError("OPPP returned an unexpected print format")
    with PDF_READER, pymupdf.open(stream=response.content, filetype="pdf") as pdf:
        images = []
        for page in pdf:
            entries = sorted(page.get_image_info(xrefs=True), key=lambda i: (round(i["bbox"][1]), i["bbox"][0]))
            for entry in entries:
                raw = pdf.extract_image(entry["xref"])
                images.append(Image.open(BytesIO(raw["image"])).convert("RGB"))
    if len(images) != len(codes):
        raise RuntimeError(f"Requested {len(codes)} cards, OPPP placed {len(images)} images")
    return images


def sync_art(cards, refresh=False):
    decks = json.loads((DATA / "decks.json").read_text(encoding="utf-8"))
    codes = sorted({code for deck in decks.values() for code in [deck["leader"], *deck["cards"]]})
    for deck in decks.values():
        if sum(deck["cards"].values()) != 50 or any(not 1 <= n <= 4 for n in deck["cards"].values()):
            raise ValueError(f"Invalid counts in {deck['name']}")
        for code in deck["cards"]:
            card = cards[code]
            effect = card["effect"]
            allowed = re.fullmatch(r"\[(Rush|Blocker)\](?:\s*\([^()]+\))?", effect, flags=re.I)
            if card["kind"] != "CHARACTER" or card["color"] != "Red" or card["trigger"] or (effect and not allowed):
                raise ValueError(f"Unsupported practice card: {code}")
    ART.mkdir(parents=True, exist_ok=True)
    missing = [c for c in codes if refresh or not (ART / f"{c}.webp").exists()]
    if missing:
        # OPPP's print sheet follows import order, with leaders placed first.
        # Request leaders on separate sheets to preserve that mapping.
        leaders = [c for c in missing if cards[c]["kind"] == "LEADER"]
        batches = [[c] for c in leaders]
        others = [c for c in missing if c not in leaders]
        if others:
            batches.append(others)
        with tempfile.TemporaryDirectory(dir=ART) as temp:
            for batch in batches:
                for code, image in zip(batch, printable_images(batch)):
                    if image.width < 200 or not 0.65 < image.width / image.height < 0.8:
                        raise ValueError(f"Unexpected OPPP image size for {code}: {image.size}")
                    image.save(Path(temp) / f"{code}.webp", "WEBP", quality=91, method=6)
            for code in missing:
                (Path(temp) / f"{code}.webp").replace(ART / f"{code}.webp")
    hero = ART / "hero.webp"
    if refresh or not hero.exists():
        image, = printable_images(["OP11-040AA"])
        w, h = image.size
        image = image.crop((round(w * 0.02), round(h * 0.095), round(w * 0.98), round(h * 0.61)))
        with tempfile.NamedTemporaryFile(dir=ART, suffix=".webp", delete=False) as temp:
            image.save(temp, "WEBP", quality=95, method=6)
        Path(temp.name).replace(hero)
    for code in codes:
        with Image.open(ART / f"{code}.webp") as image:
            image.verify()
    write_json(DATA / "art-source.json", {
        "source": OPPP, "format": "English card fronts from the OPPP printable sheet", "cardIds": codes,
        "hero": {"file": "hero.webp", "card": "OP11-040AA", "crop": "Upper illustration of the OPPP alternate-art card front"},
    })
    print(f"Verified {len(codes)} deck art files from OPPP", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--catalog-only", action="store_true")
    mode.add_argument("--art-only", action="store_true")
    parser.add_argument("--refresh-art", action="store_true")
    args = parser.parse_args()
    cards = json.loads((DATA / "cards.json").read_text(encoding="utf-8")) if args.art_only else sync_catalog()
    if not args.catalog_only:
        sync_art(cards, args.refresh_art)
