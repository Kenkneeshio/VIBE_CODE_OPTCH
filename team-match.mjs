import { createHash } from "node:crypto";
import { createCatalogMatch, hydrate, leaderColors } from "./catalog-game.mjs";
import {createBuddyMatch,restoreBuddy} from "./buddy-match.mjs";

export function createTeamMatch(a1,b1,a2,b2,seed){
  return createBuddyMatch([a1,b1,a2,b2],seed);
}

// Table 1 pairs A1 with B1, table 2 pairs A2 with B2.
export function createStoreMatch(a1, b1, a2, b2, seed, round = 1, chooseOrder = false) {
  if (!Number.isSafeInteger(round) || round < 1)
    throw Error("Round must be a positive integer.");
  for (const [team, one, two] of [
    ["A", a1, a2],
    ["B", b1, b2],
  ]) {
    if (leaderColors(one.leader) === leaderColors(two.leader))
      throw Error(
        "Team " + team + " needs Leaders with different color combinations.",
      );
  }
  const tosses = createHash("sha256").update(String(seed)).digest();
  const games = [
    [a1, b1],
    [a2, b2],
  ].map(([a, b], i) =>
    createCatalogMatch(
      a,
      b,
      seed + "/table/" + (i + 1),
      chooseOrder ? "coin" : tosses[i] % 2 ? "p2" : "p1",
    ),
  );
  return teamController(
    { format: "2v2", revision: 0, active: 0, round, history: [] },
    games,
  );
}

export function restoreMatch(saved) {
  if(saved.ruleset==="buddy")return restoreBuddy(saved);
  return saved.format === "2v2"
    ? teamController(
        saved,
        saved.tables.map((t) => hydrate(t)),
      )
    : hydrate(saved);
}

function teamController(saved, games) {
  let { revision, active } = saved;
  const { round, history } = saved;
  const points = (i) => (i === (round % 2 ? 0 : 1) ? 3 : 2);
  const finished = (i) => games[i].snapshot().state.status === "FINISHED";
  function observe(withPlayerControls=false) {
    const o = games[active].observe(withPlayerControls);
    const tableSeat = seat => seat && (seat === "p1" ? "A" : "B") + (active + 1);
    const score = { A: 0, B: 0 };
    const tables = games.map((g, i) => {
      const s = g.snapshot().state;
      const winner = s.winner == null ? null : s.winner === 0 ? "A" : "B";
      if (finished(i) && winner) score[winner] += points(i);
      return {
        number: i + 1,
        points: points(i),
        leaders: s.players.map((p) => p.leader.cardId),
        turn: s.turn.number,
        finished: finished(i),
        winner,
      };
    });
    const over = tables.every((t) => t.finished);
    const winner = !over
      ? null
      : score.A === score.B
        ? "Draw"
        : score.A > score.B
          ? "Team A"
          : "Team B";
    return {
      ...o,
      format: "2v2",
      round,
      revision,
      activeTable: active + 1,
      tables,
      score,
      winner,
      phase: over ? "finished" : o.phase,
      firstPlayer: tableSeat(o.firstPlayer),
      turnOwner: tableSeat(o.turnOwner),
      decisionPlayer: tableSeat(o.decisionPlayer),
      ...(o.extraTurnSeats ? {extraTurnSeats:o.extraTurnSeats.map(tableSeat)} : {}),
      turnPlayer: tableSeat(o.turnPlayer),
      activePlayer: tableSeat(o.activePlayer),
      self: {...o.self, seat: tableSeat(o.self.seat)},
      opponent: {...o.opponent, seat: tableSeat(o.opponent.seat)},
      ...(o.boardRestrictions ? {boardRestrictions: o.boardRestrictions.map(r => ({...r,controller:tableSeat(r.controller)}))} : {}),
      legalActions: o.legalActions.map((a) => ({
        ...a,
        actionId: revision + "/" + (active + 1) + "/" + a.actionId,
      })),
    };
  }
  function advance(expected, run) {
    if (expected !== revision) throw Error("Stale revision");
    if (finished(active)) throw Error("Team round is complete");
    const g = games[active];
    run(g, g.snapshot().revision);
    history.push(active);
    revision++;
    if (!finished(1 - active)) active = 1 - active;
  }
  return {
    observe,
    bot(useLearnedDefense = true,ranker,explain=false,openHand=true,deckOrder=true,knownLife=true,difficulty) {
      advance(revision, (g) => g.bot(useLearnedDefense,ranker,explain,openHand,deckOrder,knownLife,difficulty));
      return observe();
    },
    act(expected, id) {
      const prefix = expected + "/" + (active + 1) + "/";
      if (typeof id !== "string" || !id.startsWith(prefix))
        throw Error("Action belongs to another table or decision.");
      advance(expected, (g, rev) => g.act(rev, id.slice(prefix.length)));
      return observe();
    },
    command(expected, cmd, review=false) {
      advance(expected, (g, rev) => g.command(rev, cmd,review));
    },
    snapshot: () => ({
      format: "2v2",
      revision,
      active,
      round,
      history,
      tables: games.map((g) => g.snapshot()),
    }),
    get trace() {
      const cursor = [0, 0];
      return history.map((i, n) => ({
        ...games[i].trace[cursor[i]++],
        table: i + 1,
        sequence: n,
      }));
    },
  };
}
