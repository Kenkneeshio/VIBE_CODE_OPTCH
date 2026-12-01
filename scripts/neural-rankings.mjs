export const useTypes = new Set(["PLAY_CARD", "USE_COUNTER", "USE_COUNTER_EVENT"]);
export const emptyRanks = () => ({games:0, leaders:{}, cards:{}, combos:{}});

export function recordGameUse() {
  const sides = [0,1].map(() => ({cards:new Set(), combos:new Set(), plays:new Set(), turn:null}));
  return {
    action(seat, turn, type, code) {
      if (!useTypes.has(type)) return;
      if (!code || !["p1","p2"].includes(seat)) throw Error("Unresolved card or seat in ranking");
      const side = sides[seat === "p1" ? 0 : 1];
      side.cards.add(code);
      if (type !== "PLAY_CARD") return;
      if (side.turn !== turn) { side.turn = turn; side.plays.clear(); }
      for (const other of side.plays) if (code !== other) side.combos.add([code,other].sort().join("|"));
      side.plays.add(code);
    },
    finish(totals, leaders, winner) {
      if (!["p1","p2"].includes(winner)) throw Error("Unfinished game in leaderboard");
      totals.games++;
      sides.forEach((side,i) => {
        for (const [key, ids] of [["leaders",[leaders[i]]],["cards",side.cards],["combos",side.combos]]) {
          for (const id of ids) {
            const row = totals[key][id] ??= [0,0];
            row[0] += Number(winner === (i ? "p2" : "p1"));
            row[1]++;
          }
        }
      });
    }
  };
}

export function mergeRanks(target, source) {
  target.games += source.games;
  for (const category of ["leaders","cards","combos"]) {
    for (const [id,[wins,games]] of Object.entries(source[category])) {
      const row = target[category][id] ??= [0,0];
      row[0] += wins; row[1] += games;
    }
  }
}
