import {economicalCounter} from "./general-play.mjs";
// The server owns this state. Only view() leaves the server.
function randomInt(max) {
  const limit = 2 ** 32 - (2 ** 32 % max);
  const value = new Uint32Array(1);
  do { crypto.getRandomValues(value); } while (value[0] >= limit);
  return value[0] % max;
}
import { hasKeyword, leaderAbility } from "./practice-rules.mjs";
export const aiName = (leader, number) => leader + " AI #" + number;
export function need(condition, message) {
  if (!condition) throw new Error(message);
}
function shuffle(list, pick = randomInt) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = pick(i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}
function note(g, message) {
  g.log.push(message);
  if (g.log.length > 65) g.log.shift();
}
function unit(card, uid, fresh = true) {
  return { card, uid, fresh, rested: false, don: 0 };
}
const units = (p) => [p.leader, ...p.field];
const lookup = (p, uid) => units(p).find((c) => c.uid === uid);
// Only standalone, unconditional printed keywords are executable in these decks.
const has = (cards, u, keyword) => hasKeyword(cards[u.card], keyword);
const restedDon = (p) =>
  p.total - p.ready - units(p).reduce((n, u) => n + u.don, 0);
function power(g, p, u, cards) {
  const ownTurn = g.players[g.turn] === p;
  const ability = leaderAbility(p.leader.card);
  const boost =
    ownTurn &&
    u !== p.leader &&
    p.leader.don > 0 &&
    ability.operation === "addStat";
  return (
    cards[u.card].power +
    (ownTurn ? u.don * 1000 : 0) +
    (boost ? ability.amount : 0)
  );
}
export function createGame(seats, leader, cards, decks, saved = null, opponents, exhibitionSeed) {
  need(
    seats === 2,
    "Starter practice is 1v1. Choose the 2v2 catalog table for a team round.",
  );
  need(Object.hasOwn(decks, leader), "Choose a practice deck.");
  const ids = Object.keys(decks);
  let rng = exhibitionSeed;
  const pick = exhibitionSeed === undefined ? randomInt : max => {
    rng = (Math.imul(rng,1664525) + 1013904223) >>> 0;
    return Math.floor((rng / 2**32) * max);
  };
  if (opponents !== undefined)
    need(Array.isArray(opponents) && opponents.length === seats - 1 &&
      opponents.every(id => id === "random" || ids.includes(id)), "Choose a supported deck for each AI.");
  const g = {
    version: 1,
    turn: 0,
    phase: "opening",
    next: 0,
    log: [],
    players: [],
    winner: null,
    battle: null,
  };
  for (let i = 0; i < seats; i++) {
    const choice = i > 0 && opponents?.[i - 1];
    const id = choice === "random" ? ids[pick(ids.length)] :
      choice || ids[(ids.indexOf(leader) + i) % ids.length];
    const deck = shuffle(
      Object.entries(
        i === 0 && saved ? saved.mainCards : decks[id].cards,
      ).flatMap(([c, n]) => Array(n).fill(c)), pick,
    );
    g.players.push({
      name: i ? aiName(cards[id].name, i) : "You",
      leader: unit(i === 0 && saved ? saved.leaderPrint : id, ++g.next, false),
      deck,
      hand: deck.splice(-5),
      life: [],
      field: [],
      trash: [],
      total: 0,
      ready: 0,
      turns: 0,
      usedLeader: false,
      out: false,
    });
  }
  note(g, "Each captain drew five cards.");
  return g;
}
function eliminate(g, p) {
  p.out = true;
  note(g, p.name + " left the battle.");
  const remaining = g.players.filter((x) => !x.out);
  if (remaining.length === 1) {
    g.winner = g.players.indexOf(remaining[0]);
    g.phase = "finished";
    note(g, remaining[0].name + " won the match.");
  }
}
function nextTurn(g) {
  do {
    g.turn = (g.turn + 1) % g.players.length;
  } while (g.players[g.turn].out);
  startTurn(g);
}
function startTurn(g) {
  const p = g.players[g.turn];
  const first = g.turn === 0 && p.turns === 0;
  p.turns++;
  p.usedLeader = false;
  for (const u of units(p))
    Object.assign(u, { fresh: false, rested: false, don: 0 });
  p.total = Math.min(10, p.total + (first ? 1 : 2));
  p.ready = p.total;
  if (!first) {
    if (p.deck.length) p.hand.push(p.deck.pop());
    if (!p.deck.length) {
      eliminate(g, p);
      if (g.winner === null) nextTurn(g);
      return;
    }
  }
  g.phase = "main";
  note(g, p.name + " began turn " + p.turns + ".");
}
function resolve(g, cards) {
  const b = g.battle,
    p = g.players[g.turn],
    d = g.players[b.defender];
  const attacker = lookup(p, b.from),
    target = lookup(d, b.to);
  const hit =
    power(g, p, attacker, cards) >= power(g, d, target, cards) + b.counter;
  g.phase = "main";
  g.battle = null;
  if (!hit) {
    note(g, d.name + " defended successfully.");
    return;
  }
  if (target !== d.leader) {
    d.field = d.field.filter((u) => u !== target);
    d.trash.push(target.card);
    note(g, cards[target.card].name + " was K.O.’d.");
  } else if (d.life.length) {
    d.hand.push(d.life.pop());
    note(g, d.name + " took one Life card into hand.");
  } else eliminate(g, d);
}
function action(g, a, cards) {
  const p = g.players[g.turn];
  if (g.phase === "opening") {
    need(["keep", "redraw"].includes(a.type), "Keep or redraw your hand.");
    if (a.type === "redraw") {
      p.deck = shuffle([...p.deck, ...p.hand]);
      p.hand = p.deck.splice(-5);
    }
    for (const seat of g.players)
      seat.life = seat.deck.splice(-cards[seat.leader.card].life);
    startTurn(g);
    return;
  }
  if (g.phase === "block" || g.phase === "counter") {
    const b = g.battle,
      d = g.players[b.defender];
    if (g.phase === "block") {
      if (a.type === "block") {
        const u = d.field.find((c) => c.uid === a.uid);
        need(
          u && !u.rested && has(cards, u, "Blocker"),
          "Choose an active Blocker.",
        );
        u.rested = true;
        b.to = u.uid;
        note(g, cards[u.card].name + " blocked.");
      } else need(a.type === "pass", "Choose a Blocker or pass.");
      g.phase = "counter";
      return;
    }
    if (a.type === "counter") {
      const c = cards[d.hand[a.index]];
      need(
        Number.isInteger(a.index) && c?.counter > 0,
        "Choose a card with counter power.",
      );
      d.trash.push(d.hand.splice(a.index, 1)[0]);
      b.counter += c.counter;
      note(g, d.name + " used " + c.name + " for +" + c.counter + " counter.");
    } else {
      need(a.type === "resolve", "Choose a counter or resolve battle.");
      resolve(g, cards);
    }
    return;
  }
  need(g.phase === "main", "The match has ended.");
  switch (a.type) {
    case "play": {
      const id = p.hand[a.index],
        c = cards[id];
      need(
        Number.isInteger(a.index) &&
          c?.kind === "CHARACTER" &&
          c.cost <= p.ready,
        "Choose an affordable character.",
      );
      if (p.field.length === 5) {
        const old = p.field.findIndex((x) => x.uid === a.replace);
        need(old >= 0, "Choose a character to replace.");
        p.trash.push(p.field.splice(old, 1)[0].card);
      }
      p.ready -= c.cost;
      p.hand.splice(a.index, 1);
      p.field.push(unit(id, ++g.next));
      note(g, p.name + " played " + c.name + ".");
      return;
    }
    case "attach":
    case "leader": {
      if (a.type === "leader" && a.uid === null) {
        need(
          leaderAbility(p.leader.card).operation === "giveDon" && !p.usedLeader,
          "Leader ability unavailable.",
        );
        p.usedLeader = true;
        note(g, p.name + " used Luffy’s ability and attached zero DON!!.");
        return;
      }
      const u = lookup(p, a.uid);
      need(u, "Choose a friendly leader or character.");
      if (a.type === "leader") {
        need(
          leaderAbility(p.leader.card).operation === "giveDon" &&
            !p.usedLeader &&
            restedDon(p) > 0,
          "Luffy needs a rested DON!! and an unused ability.",
        );
        p.usedLeader = true;
      } else {
        need(p.ready > 0, "No active DON!! available.");
        p.ready--;
      }
      u.don++;
      note(g, p.name + " gave 1 DON!! to " + cards[u.card].name + ".");
      return;
    }
    case "attack": {
      const from = lookup(p, a.from),
        d = g.players[a.seat],
        to = d && lookup(d, a.to);
      need(
        p.turns > 1 &&
          from &&
          !from.rested &&
          (!from.fresh || has(cards, from, "Rush")),
        "That card cannot attack yet.",
      );
      need(
        d && d !== p && !d.out && to && (to === d.leader || to.rested),
        "Choose an opposing leader or rested character.",
      );
      from.rested = true;
      g.battle = { from: from.uid, defender: a.seat, to: to.uid, counter: 0 };
      g.phase = d.field.some((u) => !u.rested && has(cards, u, "Blocker"))
        ? "block"
        : "counter";
      note(
        g,
        p.name +
          " attacked " +
          d.name +
          "’s " +
          cards[to.card].name +
          " with " +
          cards[from.card].name +
          ".",
      );
      return;
    }
    case "end":
      nextTurn(g);
      return;
    default:
      throw new Error("Unknown move.");
  }
}
export const actor = (g) => (g.battle ? g.battle.defender : g.turn);
function botAction(g, cards) {
  const p = g.players[g.turn],
    b = g.battle;
  if (b) {
    const d = g.players[b.defender],
      target = lookup(d, b.to);
    const gap =
      power(g, p, lookup(p, b.from), cards) -
      power(g, d, target, cards) -
      b.counter;
    if (g.phase === "block") {
      const blocker = d.field
        .filter((u) => !u.rested && has(cards, u, "Blocker"))
        .sort((a, b) => cards[a.card].cost - cards[b.card].cost)[0];
      return gap >= 0 && blocker && (d.life.length <= 2 || target !== d.leader)
        ? { type: "block", uid: blocker.uid }
        : { type: "pass" };
    }
    const available = d.hand
      .map((c, index) => ({ v: cards[c].counter, index }))
      .filter((c) => c.v > 0)
      .sort((a, b) => b.v - a.v);
    const protect = target !== d.leader || d.life.length <= 2 || gap === 0;
    if (protect && gap >= 0 && available.reduce((n, c) => n + c.v, 0) > gap)
      return { type: "counter", index: (economicalCounter(available,gap,c=>c.v) ?? available[0]).index };
    return { type: "resolve" };
  }
  const play = p.hand
    .map((c, index) => ({ c: cards[c], index }))
    .filter((x) => x.c.cost <= p.ready)
    .sort((x, y) => y.c.power - x.c.power)[0];
  if (p.field.length < 5 && play) return { type: "play", index: play.index };
  const attackers = units(p).filter(
    (u) => !u.rested && (!u.fresh || has(cards, u, "Rush")),
  );
  if (p.turns <= 1 || !attackers.length) return { type: "end" };
  if (
    !p.usedLeader &&
    leaderAbility(p.leader.card).operation === "giveDon" &&
    restedDon(p) > 0
  )
    return { type: "leader", uid: attackers[0].uid };
  const enemy = g.players
    .filter((x) => !x.out && x !== p)
    .sort((a, b) => a.life.length - b.life.length)[0];
  if (
    p.ready &&
    p.leader.don === 0 &&
    leaderAbility(p.leader.card).operation === "addStat"
  )
    return { type: "attach", uid: p.leader.uid };
  const viable = attackers.find(
    (u) => power(g, p, u, cards) >= cards[enemy.leader.card].power,
  );
  const attacker = viable || attackers[0];
  if (p.ready && (!viable || attackers.length === 1))
    return { type: "attach", uid: attacker.uid };
  const weak = enemy.field.find(
    (u) =>
      u.rested && power(g, enemy, u, cards) <= power(g, p, attacker, cards),
  );
  return {
    type: "attack",
    from: attacker.uid,
    seat: g.players.indexOf(enemy),
    to: (!viable && weak ? weak : enemy.leader).uid,
  };
}
// Advance exactly one decision so the observer can pause during a battle.
export function stepBots(g, cards) {
  need(g.players.length === 2, "This free-for-all save is retired. Start a 1v1 duel or a 2v2 team round.");
  need(g.phase !== "finished", "The match has ended.");
  const command=g.phase === "opening" ? {type:"keep"} : botAction(g, cards);
  action(g,command,cards);
  return command;
}
export function move(g, a, cards, record = () => {}) {
  need(g.players.length === 2, "This free-for-all save is retired. Start a 1v1 duel or a 2v2 team round.");
  need(g.phase !== "finished" && actor(g) === 0, "It is not your decision.");
  record(0,a);
  if (a.type === "forfeit") {
    g.players[0].out = true;
    g.winner = 1;
    g.phase = "finished";
    g.battle = null;
    g.forfeited = true;
    note(g,"You forfeited the practice match.");
    return;
  }
  action(g, a, cards);
  // Stop exactly at the next human choice, including defensive responses.
  while (g.phase !== "finished" && actor(g) !== 0) {
    const command=botAction(g,cards);
    record(actor(g),command);
    action(g,command,cards);
  }
}
export function view(g, cards) {
  const display = (p, u) => ({
    ...u,
    power: power(g, p, u, cards),
    canBlock: !u.rested && has(cards, u, "Blocker"),
    canAttack: p.turns > 1 && !u.rested && (!u.fresh || has(cards, u, "Rush")),
  });
  return {
    ...g,
    players: g.players.map((p, i) => ({
      ...p,
      leader: display(p, p.leader),
      field: p.field.map((u) => display(p, u)),
      canUseRestedDon:
        leaderAbility(p.leader.card).operation === "giveDon" && !p.usedLeader,
      hand: i === 0 ? p.hand : p.hand.length,
      deck: p.deck.length,
      life: p.life.length,
      restedDon: restedDon(p),
    })),
  };
}
