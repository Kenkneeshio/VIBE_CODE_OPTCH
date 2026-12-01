"""Compare two frozen neural policies that faced the same engine on identical held-out deals."""
import argparse
import json
import math
from collections import defaultdict
from pathlib import Path


def tail(wins, losses):
    n = wins + losses
    return sum(math.comb(n, i) for i in range(wins, n+1)) / 2**n


def compare(before, after):
    def index(result):
        by_seed = defaultdict(dict)
        for g in result["games"]:
            if g["winner"] not in ("p1","p2") or g["seat"] in by_seed[g["seed"]]:
                raise ValueError("Unfinished or duplicate game")
            by_seed[g["seed"]][g["seat"]] = (g["first"], g["winner"] == g["seat"])
        if not by_seed or any(set(games)!={"p1","p2"} for games in by_seed.values()):
            raise ValueError("Incomplete seat swap")
        return by_seed
    if any(before.get(k)!=after.get(k) for k in ("engineVersion","menuRevision","seedSet","baseline")):
        raise ValueError("Benchmarks used different rules, engine, or deals")
    if before.get("layout","matched")!=after.get("layout","matched"): raise ValueError("Different deal layouts")
    left,right=index(before),index(after)
    if left.keys()!=right.keys(): raise ValueError("Deal sets differ")
    differences=[]
    for seed,seats in right.items():
        if any(left[seed][s][0]!=g[0] for s,g in seats.items()): raise ValueError("First seat differs")
        differences.append(sum(g[1] for g in seats.values())-sum(g[1] for g in left[seed].values()))
    improved=sum(x>0 for x in differences)
    worse=sum(x<0 for x in differences)
    return {"pairs":len(differences),"beforeWins":before["modelWins"],"afterWins":after["modelWins"],
            "betterDeals":improved,"worseDeals":worse,"tiedDeals":len(differences)-improved-worse,
            "oneSidedSignP":tail(improved,worse)}


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline",type=Path)
    parser.add_argument("candidate",type=Path)
    args=parser.parse_args()
    print(json.dumps(compare(json.loads(args.baseline.read_text()),json.loads(args.candidate.read_text())),indent=2))
