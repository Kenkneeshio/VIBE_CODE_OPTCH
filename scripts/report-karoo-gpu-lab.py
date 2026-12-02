"""Publish results after checking replay, deal-pair and model integrity."""

from collections import defaultdict
from hashlib import sha256
from html import escape
import math
import os
import gzip
import json
from pathlib import Path
import shutil
import statistics

src = Path(os.getenv("OPAI_GPU_WORK", "runtime/training/karoo-gpu-lab-v1"))
dest = Path(os.getenv("OPAI_GPU_REPORT", "data/training/karoo-gpu-lab-20261202"))
web = Path(os.getenv("OPAI_GPU_WEB", "public/benchmark-tables/karoo-gpu-lab"))
leaders = {
    "OP18-001": "Karoo",
    "OP06-022": "Yamato",
    "OP11-041": "Nami",
    "OP18-021": "Franky",
}
arms = ["small-greedy", "small-search", "large-greedy", "large-search"]
names = {
    "small-greedy": "Compact",
    "small-search": "Compact + search",
    "large-greedy": "Card-aware",
    "large-search": "Card-aware + search",
}
mirror = "OP18-001"


def read(name):
    return json.loads((src / name).read_bytes())


def pair_test(deltas):
    better = sum(v > 0 for v in deltas)
    worse = sum(v < 0 for v in deltas)
    n = better + worse
    p = (
        min(1.0, 2 * sum(math.comb(n, i) for i in range(min(better, worse) + 1)) / 2**n)
        if n
        else 1.0
    )
    return dict(better=better, tied=len(deltas) - n, worse=worse, p=p)


def build():
    fit, arena, data, bench = [
        read(n + ".json") for n in ("fit", "arena", "data", "benchmark")
    ]
    checks = read("replay-verification.json")
    assert (
        arena["complete"]
        and checks["verified"] == len(arena["games"]) == arena["expected"]
    )
    assert data["privacyTest"] and data["rows"] == fit["positions"]
    assert [r["size"] for r in bench] == [0, 32, 64, 128, 256] and all(
        r["miss"] == 0 and r["digest"] == bench[0]["digest"] for r in bench
    )
    tables = defaultdict(dict)
    for row in arena["games"]:
        key = (row["seed"], row["seat"])
        group = tables[row["leader"], row["version"]]
        assert key not in group and key[0] not in fit["heldGroups"]
        group[key] = int(row["win"])
    rows = {}
    for leader in leaders:
        for arm in arms:
            games = tables[leader, arm]
            baseline = (
                {k: 1 - w for k, w in games.items()}
                if leader == mirror
                else tables[leader, "base"]
            )
            assert games.keys() == baseline.keys() and len(games) == (
                200 if leader == mirror else 24
            )
            differences = defaultdict(list)
            for key, w in games.items():
                differences[key[0]].append(w - baseline[key])
            assert all(len(v) == 2 for v in differences.values())
            rows[leader, arm] = dict(
                wins=sum(games.values()),
                baseline=sum(baseline.values()),
                games=len(games),
                deals=len(differences),
                paired=pair_test([sum(v) for v in differences.values()]),
            )
    chosen = arena["kind"] + "-search"
    assert arena["kind"] == min(
        fit["models"], key=lambda k: fit["models"][k]["heldLoss"]
    )
    main = rows[mirror, chosen]
    eligible = (
        main["wins"] > main["baseline"]
        and main["paired"]["p"] < 0.05
        and all(
            rows[l, chosen]["wins"] >= rows[l, chosen]["baseline"]
            for l in leaders
            if l != mirror
        )
    )
    search = {}
    for kind in fit["models"]:
        a = tables[mirror, kind + "-search"]
        b = tables[mirror, kind + "-greedy"]
        pairs = defaultdict(int)
        for (seed, seat), w in a.items():
            pairs[seed] += w - b[seed, seat]
        runs = [r for r in arena["games"] if r["version"] == kind + "-search"]
        search[kind] = dict(
            mirrorWinDelta=sum(a.values()) - sum(b.values()),
            paired=pair_test(pairs.values()),
            consulted=sum(r["searches"] for r in runs),
            overrides=sum(r["overrides"] for r in runs),
        )
    tele = {
        k: read(k + "-telemetry.json")["summary"] for k in ["train", "arena", "bench"]
    }
    dest.mkdir(parents=True, exist_ok=True)
    web.mkdir(parents=True, exist_ok=True)
    for file in [
        "small.pt",
        "large.pt",
        "fit.json",
        "arena.json",
        "benchmark.json",
        "data.json",
        "replay-verification.json",
    ]:
        shutil.copyfile(src / file, dest / file)
    shutil.copytree(src / "exam-replays", dest / "exam-replays", dirs_exist_ok=True)
    baseline = Path("data/training/karoo-counterfactual-20261202/baseline.json.gz")
    result = dict(
        checkpoints={
            kind: sha256((src / (kind + ".pt")).read_bytes()).hexdigest()
            for kind in fit["models"]
        },
        baselineSHA256=sha256(gzip.decompress(baseline.read_bytes())).hexdigest(),
        revision="r392",
        selected=chosen,
        localGatePassed=eligible,
        replay=checks,
        search=search,
        outcomes={l: {a: rows[l, a] for a in arms} for l in leaders},
        training=fit,
        telemetry=tele,
        benchmark=bench,
    )
    for path in (dest / "results.json", web / "results.json"):
        path.write_text(json.dumps(result, indent=2), encoding="utf8")

    def table(head, lines):
        return (
            "<div class='scroll'><table><thead><tr>"
            + "".join("<th>" + escape(h) + "</th>" for h in head)
            + "</tr></thead><tbody>"
            + "".join(
                "<tr>"
                + "".join("<td>" + escape(str(c)) + "</td>" for c in line)
                + "</tr>"
                for line in lines
            )
            + "</tbody></table></div>"
        )

    mr = table(
        [
            "Karoo policy",
            "Wins / 200",
            "Win rate",
            "Deals won / split / lost",
            "Paired p",
        ],
        (
            [
                names[a],
                rows[mirror, a]["wins"],
                f'{rows[mirror,a]["wins"]/2:.1f}%',
                " / ".join(
                    str(rows[mirror, a]["paired"][k])
                    for k in ["better", "tied", "worse"]
                ),
                f'{rows[mirror,a]["paired"]["p"]:.3f}',
            ]
            for a in arms
        ),
    )
    br = table(
        ["Opponent", "Round 392", *[names[a] for a in arms]],
        (
            [
                leaders[l],
                rows[l, chosen]["baseline"],
                *[rows[l, a]["wins"] for a in arms],
            ]
            for l in leaders
            if l != mirror
        ),
    )
    perf = table(
        ["Scorer", "Decisions/s", "Games/hour", "Scorer round trip (s)"],
        (
            [
                "CPU" if not r["size"] else f'GPU · {r["size"]}',
                f'{r["decisionsPerSecond"]:.0f}',
                f'{r["gamesPerHour"]:,.0f}',
                f'{r["serviceWait"]:.1f}',
            ]
            for r in bench
        ),
    )
    models = table(
        [
            "Candidate",
            "Parameters",
            "Optimizer time",
            "Decision agreement",
            "Win forecast Brier",
        ],
        (
            [
                k,
                f'{v["parameters"]:,}',
                f'{v["seconds"]:.1f} s',
                f'{100*v["heldTop1"]:.1f}%',
                f'{v["heldBrier"]:.3f}',
            ]
            for k, v in fit["models"].items()
        ),
    )
    disagreements = table(
        ["Round 392 choice → candidate choice", "Decisions"],
        list(checks["byAction"].items())[:6],
    )
    resource = table(
        ["Phase", "Mean GPU", "Peak GPU", "Peak VRAM", "Mean power"],
        (
            [
                k,
                f'{v["meanGPU"]:.0f}%',
                f'{v["peakGPU"]:.0f}%',
                f'{v["peakDeviceMiB"]/1024:.1f} GiB',
                f'{v["averageWatts"]:.0f} W',
            ]
            for k, v in tele.items()
            if v["count"]
        ),
    )
    ablation = table(
        ["Policy", "Search decisions", "Changed picks", "Mirror wins gained / 200"],
        (
            [k, v["consulted"], v["overrides"], f'{v["mirrorWinDelta"]:+d}']
            for k, v in search.items()
        ),
    )
    decision = "Eligible for a paid pilot" if eligible else "Keep round 392"
    page = f"""<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OPAI · 3090 Karoo experiment</title>
<style>body{{font:16px/1.5 system-ui;color:#e3ecf0;background:#111c24;max-width:64rem;margin:auto;padding:1rem}}h1,h2{{line-height:1.15}}h2{{margin-top:2rem}}strong,a{{color:#8ce0d4}}.scroll{{overflow-x:auto}}table{{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}}th,td{{text-align:left;padding:.5rem;border-bottom:1px solid #394c5c}}th{{font-size:.85rem;color:#adbfcb}}</style>
<a href="/training-watch.html">Training monitor</a><h1>Karoo on the RTX 3090</h1>
<p><strong>{decision}.</strong> The preselected candidate, {names[chosen].lower()}, won {main['wins']} of 200 games against round 392. Two-sided paired p = {main['paired']['p']:.3f}.</p>
<h2>Seat-swapped Karoo mirrors</h2><p>Each policy piloted Karoo in both seats on the same 100 fresh deals. A deal win requires winning from both seats.</p>{mr}
<h2>Other leaders</h2><p>Karoo wins out of 24 per cell. Each policy faced the same opposing deck and frozen opponent across 12 deals, playing both seats.</p>{br}
<h2>Did search help?</h2><p>Each comparison replayed the same deal four ways from public information. In live play, search compared the top two legal choices for six decisions per branch. Counts below include all four opposing leaders.</p>{ablation}
<h2>Where their decisions differed</h2><p>On the selected candidate's own mirror positions, round 392 preferred another move in {checks['disagreements']:,} of {checks['decisionsCompared']:,} choices. Two attacks can differ by attacker or target. These counts describe behavior; a switch alone does not establish which move lost a game.</p>{disagreements}
<h2>Equal-time training</h2><p>{fit['fitPositions']:,} training examples from {fit['fitDeals']} deals and {fit['heldPositions']:,} validation examples from {fit['heldDeals']} separate deals. Lower Brier scores mean more accurate win forecasts.</p>{models}
<h2>Full-game throughput</h2><p>Each scorer played the same 256 shuffled games. Winners and terminal move counts matched across configurations.</p>{perf}
<h2>RTX 3090 load</h2><p>Device-wide samples include Windows and other GPU clients. PyTorch's training allocation peaked at {fit['peakAllocatedMiB']:.0f} MiB.</p>{resource}
<p><a href="results.json">Download measurements</a></p></html>"""
    (web / "index.html").write_text(page, encoding="utf8")
    print(decision, main, flush=True)


if __name__ == "__main__":
    build()
