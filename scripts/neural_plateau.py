"""Bounded recovery trials driven only by completed training and development rounds."""
def next_plan(rounds, initial_wins, patience=4):
    best = initial_wins
    peak = 0
    rejected = 0
    for row in rounds:
        rejected = 0 if row["epoch"] else rejected+1
        if row.get("devWins", -1) > best:
            best, peak = row["devWins"], row["round"]
    # Allow two development checks before acting on a flat win curve. A
    # current validation plateau can enter recovery earlier.
    stale = max(rejected, max(0,len(rounds)-peak-8))
    level = min(3, stale//patience)
    stages = ["Train", "Broaden exploration", "Retry best checkpoint", "Stop on plateau"]
    return {"name":stages[level], "level":level, "rejected":rejected,
            "roundsSinceDevPeak":len(rounds)-peak, "bestRound":peak,
            "temperature":[.8,.95,1.1,1.1][level], "lrFactor":[1,.5,.25,.25][level],
            "batchFactor":2 if level>=2 else 1,
            "restart":level==2 and (not rounds or rounds[-1].get("planLevel",0)<2),
            "stop":level==3}
