"""Rebuild the checkpoint comparison from verified live results and held-out replay metrics."""
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = Path(__file__).resolve().parents[1]
REPORT = ROOT / "data/neural/localopaimodelv0/catalog-20261201"
DATA = ROOT / "data/training"


def read(path):
    return json.loads(path.read_bytes())


def load_games():
    series = ["catalog-astra-medium-three", "astra-quarter-20261201-1418-01", "astra-quarter-20261201-1418-02"]
    groups = [{}, {}]
    for index, name in enumerate(series):
        result = read(DATA / name / "results.json")
        assert result["opponent"] == "gpt-6.2-astra" and result["effort"] == "medium"
        group = groups[int(index > 0)]
        for game in result["games"]:
            assert game["name"] not in group
            group[game["name"]] = game
    return groups


def main():
    baseline, final = load_games()
    common = [name for name in baseline if name in final]
    assert all(baseline[name]["first"] == final[name]["first"] for name in common)
    fig, axes = plt.subplots(1, 3, figsize=(11.4, 5.1))
    fig.subplots_adjust(left=.075, right=.975, bottom=.26, top=.68, wspace=.35)
    fig.patch.set_facecolor("#fafafa")
    fig.text(.065, .91, "Is OPAI closing the gap on Astra?", fontsize=22, fontweight="bold", color="#172438")
    fig.text(.065, .825, "Live Astra Medium mirrors  |  OPAI wins: baseline 0/3, checkpoint r120 0/2", fontsize=12)
    colors = ["#2a6195", "#ad5217"]
    def style(ax):
        ax.set_facecolor("#fafafa")
        ax.spines[["top", "right", "left"]].set_visible(False)
        ax.grid(axis="y", color="#dadfe4", linewidth=.8)
        ax.set_axisbelow(True)
        ax.tick_params(length=0, pad=5)
    for ax, metric, title, top in zip(axes[:2], ["hand", "characters"], ["Cards in hand", "Characters on board"], [7, 5]):
        style(ax)
        ax.set_title(title, fontsize=13, loc="left", fontweight="bold")
        ax.set_ylim(-.4, top)
        ax.set_xlim(-.2, 1.2)
        ax.set_xticks([0, 1], ["Baseline", "r120"])
        ax.set_ylabel("Astra lead at game end")
        for name, color in zip(common, colors):
            points = [g[name]["final"]["astra"][metric] - g[name]["final"]["opai"][metric] for g in (baseline, final)]
            ax.plot([0, 1], points, color=color, marker="o", lw=2.7, label=name)
    axes[0].legend(loc="lower left", frameon=False, fontsize=9)
    audit = read(REPORT / "summary.json")["replayLessons"]
    values = [100 * audit[key]["gameWeightedAccuracy"] for key in ("before", "after", "final")]
    ax = axes[2]
    style(ax)
    ax.set_title("Held-out replay agreement", fontsize=13, loc="left", fontweight="bold")
    ax.plot(range(3), values, color="#1b7469", marker="o", lw=2.7)
    ax.set_ylim(50, 59)
    ax.set_yticks([50, 54, 58], ["50%", "54%", "58%"])
    ax.set_xticks(range(3), ["Baseline", "Warm-up", "r120"])
    for i, value in enumerate(values):
        ax.annotate(f"{value:.1f}%", (i, value), xytext=(0, 8), textcoords="offset points", ha="center")
    fig.text(.065, .125, "Live panels compare Roger and Franky across different deals. Nami played only at baseline.", fontsize=10)
    fig.text(.065, .072, "Replay agreement measures matching Astra's choices on 10 held-out games, weighted equally by game.", fontsize=10)
    fig.savefig(ROOT / "public/astra-progress.png", dpi=165)
    plt.close(fig)


if __name__ == "__main__":
    main()
