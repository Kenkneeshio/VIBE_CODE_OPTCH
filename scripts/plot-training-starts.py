"""Chart verified engine evaluations for a completed equal-time OPAI comparison."""
import argparse
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D
from matplotlib.ticker import FuncFormatter


def read(path):
    return json.loads(path.read_bytes())


def history(root, arm):
    folder = root / arm / root.name
    status = read(folder / "status.json")
    games, seconds = 0, 0.
    points = []
    for row in [{"round": 0, "games": 0, "seconds": 0}, *status["rounds"]]:
        games += row["games"]
        seconds += row["seconds"]
        directory = "start" if not row["round"] else f"r{row['round']:03d}"
        report = folder / directory / f"paired-{root.name}-dev.json"
        if not report.exists():
            continue
        evaluation = read(report)
        assert evaluation["pairs"] == 48 and evaluation["unfinished"] == 0
        if "devWins" in row:
            assert row["devWins"] == evaluation["modelWins"]
        points.append(dict(round=row["round"], games=games, minutes=seconds/60,
                           wins=evaluation["modelWins"], selected=directory==status["candidate"]))
    assert games == status["games"] and points[-1]["games"] == games
    assert sum(p["selected"] for p in points) == 1 and status["holdoutGames"] == 96
    return dict(points=points, holdout=[status["referenceWins"],status["candidateWins"]])


def render(root, out):
    runs = {arm:history(root, arm) for arm in ("warm","scratch")}
    colors = {"warm":"#65ddbb", "scratch":"#ffbb77"}
    ink, muted, background = "#f0f6fa", "#b7c9d4", "#101b24"
    plt.rcParams.update({"font.family":"DejaVu Sans","font.size":10,"text.color":ink,
                         "axes.labelcolor":muted,"xtick.color":muted,"ytick.color":muted})
    fig, axes = plt.subplots(2,1,figsize=(6.3,8.1),facecolor=background)
    fig.subplots_adjust(left=.10,right=.96,top=.785,bottom=.23,hspace=.49)
    fig.text(.065,.956,"OPAI learning curves",fontsize=22,weight="bold")
    fig.text(.065,.914,"Win rate against the local engine on 96 fixed development games.",fontsize=10,color=muted)
    legend=[Line2D([],[],color=colors[a],marker=m,label=label) for a,m,label in
            [("warm","o","Continued model"),("scratch","s","Fresh model")]]
    legend.append(Line2D([],[],marker="D",linestyle="none",color=ink,markerfacecolor=background,label="Selected checkpoint"))
    fig.legend(handles=legend,loc="upper left",bbox_to_anchor=(.052,.897),frameon=False,
               ncol=3,columnspacing=1.2,handlelength=1.4,fontsize=9)
    for ax,unit,title in zip(axes,("minutes","games"),("By training time","By completed self-play games")):
        ax.set_facecolor(background)
        ax.set_title(title,loc="left",color=ink,fontsize=13,weight="bold",pad=8)
        for arm,run in runs.items():
            points=run["points"]
            ax.plot([p[unit] for p in points],[100*p["wins"]/96 for p in points],
                    color=colors[arm],lw=1.7,marker="o" if arm=="warm" else "s",ms=3.4,clip_on=False)
            selected=next(p for p in points if p["selected"])
            ax.scatter(selected[unit],100*selected["wins"]/96,marker="D",s=55,
                       facecolor=background,edgecolor=colors[arm],linewidth=1.8,zorder=4)
        ax.spines[:].set_visible(False)
        ax.grid(axis="y",color="#344650",linewidth=.6)
        ax.set_axisbelow(True)
        ax.set_ylim(-2,80)
        ax.set_yticks([0,20,40,60,80], labels=["0%","20%","40%","60%","80%"])
        ax.tick_params(length=0,pad=5)
        if unit=="minutes":
            ax.set_xticks([0,15,30,45,60],labels=["0","15","30","45","60 min"])
            ax.set_xlim(-.5,60.6)
        else:
            ax.set_xticks([0,5000,10000,15000,20000,25000])
            ax.xaxis.set_major_formatter(FuncFormatter(lambda x,_:f"{x/1000:g}k" if x else "0"))
            ax.set_xlim(-250,27000)
    fig.text(.065,.150,"Independent holdout",fontsize=13,weight="bold")
    fig.text(.065,.121,"Wins on 96 unseen games, starting weights → selected checkpoint",fontsize=9.6,color=muted)
    for x,arm,label in ((.065,"warm","Continued"),(.56,"scratch","Fresh")):
        before,after=runs[arm]["holdout"]
        fig.text(x,.080,f"{label}   {before} → {after}",fontsize=14,weight="bold",color=colors[arm])
    fig.text(.065,.034,"Points are measured checkpoints. Time sums completed rounds and excludes downtime.",
             fontsize=8.4,color=muted)
    out.parent.mkdir(exist_ok=True,parents=True)
    fig.savefig(out,dpi=180,facecolor=background)
    plt.close(fig)


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root",type=Path)
    args=parser.parse_args()
    render(args.root,Path("public/benchmark-tables/training-starts")/(args.root.name+"-curves.png"))
