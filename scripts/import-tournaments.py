"""Import attributed deck lists from the complete Limitless One Piece event index."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import time
import requests
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parents[1]
BASE = "https://onepiece.limitlesstcg.com"
CACHE = ROOT / ".cache" / "limitless-events"
CACHE.mkdir(parents=True, exist_ok=True)
catalog = json.loads((ROOT / "data/cards.json").read_text(encoding="utf8"))


def fetch(url):
    for attempt in range(4):
        response = requests.get(url, timeout=45)
        if response.status_code not in (429, 500, 502, 503, 504):
            response.raise_for_status()
            return response.content
        time.sleep(2 ** attempt)
    response.raise_for_status()


class Lists(HTMLParser):
    def __init__(self):
        super().__init__()
        self.names, self.lists = {}, {}
        self.toggle = self.name = self.current = None

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        classes = (a.get("class") or "").split()
        if "decklist-toggle" in classes:
            self.toggle = a["data-target"]
            self.names[self.toggle] = ""
        if "decklist" in classes:
            self.current = "decklist-" + a["data-id"]
            self.lists[self.current] = Counter()
        if "decklist-card" in classes and self.current:
            self.lists[self.current][a["data-id"]] += int(a["data-count"])

    def handle_data(self, value):
        if self.toggle:
            self.names[self.toggle] += value

    def handle_endtag(self, tag):
        if tag == "div":
            self.toggle = None


def event_lists(event):
    path, title, country, date = event
    cache = CACHE / (path.split("/")[-1] + ".html")
    if not cache.exists():
        cache.write_bytes(fetch(BASE + path + "/decklists"))
    page = Lists()
    page.feed(cache.read_text(encoding="utf8"))
    out, skipped = [], []
    location = re.sub(r"^(?:(?:Offline |Online )?Regional(?: Championship)?|Treasure Cup)\s+", "", title)
    if location == title and "Championship Finals" in title:
        location = title.split("Championship Finals",1)[1].strip(" ,") or title
    if title.startswith("One Piece Day Dallas "):
        location = "Dallas, TX"
    location = f"{location} ({country})" if location != title else (country or title)
    for key, counts in page.lists.items():
        player = re.sub(r"^\d+(?:st|nd|rd|th)\s+", "", page.names.get(key, "").strip())
        gameplay = {k:v for k,v in counts.items() if not k.startswith("DON")}
        leaders = [k for k in gameplay if catalog.get(k, {}).get("kind") == "LEADER"]
        if not player or len(leaders)!=1 or gameplay[leaders[0]]!=1 or sum(gameplay.values())!=51 or any(k not in catalog for k in gameplay):
            skipped.append([path,key,"missing attribution, unknown card or incomplete list"])
            continue
        leader = leaders[0]
        out.append(dict(id="limitless/"+path.split("/")[-1]+"/"+key, folder="Tournament · "+title+" · "+date,
                        name=f"{catalog[leader]['name']} · {player} · {location}", leader=leader, player=player,
                        location=location,event=title,date=date,source=BASE+path+"/decklists",
                        text="\n".join(f"{gameplay[k]}x{k}" for k in [leader,*[c for c in gameplay if c!=leader]])))
    return out, skipped


def main():
    events={}
    page=1
    while True:
        soup=BeautifulSoup(fetch(BASE+f"/tournaments?page={page}"),"html.parser")
        for row in soup.select("tr[data-name]"):
            path=row.select_one('a[href^="/tournaments/"]')["href"]
            events[path]=(path,row["data-name"],row.get("data-country",""),row["data-date"])
        if page>=int(soup.select_one(".pagination")["data-max"]): break
        page+=1
    decks,skipped=[],[]
    with ThreadPoolExecutor(max_workers=4) as pool:
        for out,bad in pool.map(event_lists, events.values()):
            decks.extend(out)
            skipped.extend(bad)
    target=ROOT/"public/tournament-decks.json"
    target.with_suffix(".tmp").write_text(json.dumps(decks,ensure_ascii=False,separators=(",",":")),encoding="utf8")
    target.with_suffix(".tmp").replace(target)
    (CACHE/"skipped.json").write_text(json.dumps(skipped),encoding="utf8")
    print(len(events),"events,",len(decks),"decklists,",len(skipped),"skipped")


if __name__=="__main__":
    main()
