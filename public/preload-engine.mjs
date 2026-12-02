import {economicalCounter} from "./general-play.mjs";
import {
  GameService,
  RegistryRulesAgent,
  cardRegistry,
  registerCards,
  onPlayPrograms,
  resolveDeck,
} from "./vendor/open-optcg/runtime.mjs";
export function initialize(catalog, presets) {
  const lilith = catalog["P-118"];
  registerCards([
    {
      cardNumber: lilith.id,
      name: lilith.name,
      category: "character",
      cost: 6,
      power: 6000,
      counter: 1000,
      colors: ["Yellow"],
      types: ["Egghead", "Scientist"],
      attribute: "Wisdom",
      effect: lilith.effect,
      trigger: "",
    },
  ]);
  onPlayPrograms.set("P-118", {
    effect: {
      kind: "if",
      condition: { kind: "leader-has-type", player: "self", type: "Egghead" },
      then: {
        kind: "choose",
        selector: {
          player: "self",
          zone: "hand",
          category: "character",
          maxCost: 5,
          anyOf: [{ type: "Egghead" }, { hasTrigger: true }],
        },
        bind: "lilith-target",
        min: 0,
        max: 1,
        effect: { kind: "play", binding: "lilith-target" },
      },
    },
  });

  const decks = Object.fromEntries(
    presets.map((d) => {
      const cards = {};
      for (const line of d.text.trim().split(/\r?\n/)) {
        const [n, print] = line.split("x"),
          id = print.replace(/AA\d*$/, "");
        if (id !== d.leader) cards[id] = (cards[id] || 0) + Number(n);
      }
      return [d.leader, { id: d.leader, leader: d.leader, cards }];
    }),
  );
  function audit() {
    const ids = new Set(
      Object.values(decks).flatMap((d) => [d.leader, ...Object.keys(d.cards)]),
    );
    return {
      decks: Object.keys(decks),
      preloadCards: ids.size,
      missingPreload: [...ids].filter((id) => !cardRegistry.has(id)),
      missingCatalog: Object.keys(catalog).filter(
        (id) => !cardRegistry.has(id),
      ),
    };
  }
  return { decks, audit };
}
export function game(
  a,
  b,
  seed,
  startingPlayer = "p1",
  lookahead = false,
  pilotSeats = [],
) {
  const service = new GameService();
  let obs = service.create({
    p1: resolveDeck(a.id, a),
    p2: resolveDeck(b.id, b),
    seed,
    startingPlayer,
  });
  const agents = {
    p1: new RegistryRulesAgent(a.leader, { donLookahead: lookahead }),
    p2: new RegistryRulesAgent(b.leader),
  };
  agents.p1.useSimulator(service.simulatorFor(obs.gameId, "p1"));
  const trace = [];
  function act(revision, actionId) {
    if (revision !== obs.revision) throw Error("Stale revision");
    const action = obs.legalActions.find((a) => a.actionId === actionId);
    if (!action) throw Error("Choose an offered action");
    const entry = {
      revision,
      turn: obs.turn,
      player: obs.activePlayer,
      type: action.type,
      action: action.summary,
      actionId,
    };
    obs = service.act(obs.gameId, revision, actionId);
    trace.push(entry);
    return obs;
  }
  async function bot() {
    const leader = obs.activePlayer === "p1" ? a.leader : b.leader;
    const openingVivi =
      pilotSeats.includes(obs.activePlayer) &&
      leader === "OP18-001" &&
      obs.self.activeDon === 1 &&
      obs.self.board.length === 0 &&
      obs.legalActions.find(
        (action) =>
          action.type === "play-card" &&
          obs.self.hand.some(
            (c) =>
              c.instanceId === action.cardInstanceId &&
              c.cardNumber === "OP13-012",
          ),
      );
    const choice =
      openingVivi ||
      (obs.legalActions.length === 1
        ? obs.legalActions[0]
        : await agents[obs.activePlayer].chooseAction(obs));
    const economical=choice.type==="counter" && obs.activeBattle
      ? economicalCounter(obs.legalActions.filter(a=>a.type==="counter"),obs.activeBattle.counterShortfall-1,a=>a.counterPower)
      : undefined;
    return act(obs.revision,(economical??choice).actionId);
  }
  return { observe: () => obs, act, bot, trace };
}

export function tuned(deck, result) {
  if (!result?.promising) return deck;
  const cards = { ...deck.cards };
  if (!cards[result.cut] || (cards[result.add] || 0) >= 4)
    throw Error("Tuning no longer matches the source list");
  cards[result.cut]--;
  cards[result.add] = (cards[result.add] || 0) + 1;
  if (!cards[result.cut]) delete cards[result.cut];
  return { ...deck, cards };
}
