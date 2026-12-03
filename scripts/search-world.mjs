import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {newKnowledge,trackKnowledge,fillKnownSlots} from "./search-knowledge.mjs";
const hash=s=>createHash("sha256").update(s).digest("hex");
function rng(seed) {
  let n = parseInt(hash(seed).slice(0, 8), 16);
  return () => (n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}
function shuffle(list, rand) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [list[j], list[i]] = [list[i], list[j]];
  }
  return list;
}

// Construct unknown zones from the public deck lists and the actor's view.
// The sampled identity, simulation RNG and hypothetical instance IDs do not use the real deal seed.
export function sampleWorld(m, v, samplingSeed, knowledge) {
  assert(v.phase === "MAIN" && !v.prompt && !v.battleStep);
  const s = structuredClone(m.snapshot()),
    rand = rng(samplingSeed);
  s.trace = [];
  s.state.eventLog = [];
  delete s.mirrorOrderSeed;
  delete s.opaiMemory;
  s.state.id = samplingSeed;
  s.state.executionContext.seed = samplingSeed;
  s.state.executionContext.trace = {
    gameId: samplingSeed,
    traceId: "hypothetical",
  };
  s.state.executionContext.rngState = Math.floor(rand() * 2 ** 32);
  for (const [i, p] of s.state.players.entries()) {
    const own = v.activePlayer === "p" + (i + 1),
      seen = own ? v.self : v.opponent;
    const counts = { ...s.openLists[i].cards };
    for (const c of [
      ...seen.board,
      ...(seen.stage ? [seen.stage] : []),
      ...seen.trash,
      ...seen.faceUpLife,
      ...(own ? seen.hand : []),
    ])
      counts[c.cardNumber]--;
    const remembered=knowledge?.[v.activePlayer==="p1"?0:1];
    assert(!remembered?.blocked);
    const knownDeck=fillKnownSlots(counts,seen.deckCount,own?remembered?.order:null);
    const knownHand=own?[]:shuffle(fillKnownSlots(counts,seen.handCount,
      [...(remembered?.hand??[]),...Array(seen.handCount-(remembered?.hand?.length??0)).fill(null)]),rand);
    // Removed cards can have format-specific visibility; skip these windows upstream.
    const pool = shuffle(
      Object.keys(counts)
        .sort()
        .flatMap((id) => {
          assert(counts[id] >= 0);
          return Array(counts[id]).fill(id);
        }),
      rand,
    );
    let j = 0;
    const next = (zone, known) => ({
      instanceId: "hyp-" + i + "-" + j++,
      cardId: known ?? pool.pop(),
      zone,
      state: "ACTIVE",
      attachedDon: [],
      turnPlayed: null,
      owner: i,
      controller: i,
    });
    p.deck = knownDeck.map(id=>next("DECK",id));
    if (!own)
      p.hand = knownHand.map(id=>next("HAND",id));
    p.life = Array.from({ length: seen.lifeCount }, (_, k) => {
      const up = seen.faceUpLife.find((c) => c.position === k + 1);
      if (up)
        return {
          instanceId: "up-" + i + "-" + k,
          cardId: up.cardNumber,
          face: "UP",
        };
      const c = next("LIFE");
      return { instanceId: c.instanceId, cardId: c.cardId, face: "DOWN" };
    });
    assert.equal(pool.length, 0);
  }
  return s;
}
export function eligible(g, v, limit = 2) {
  return (
    v.phase === "MAIN" &&
    !v.prompt &&
    !v.battleStep &&
    !g.privateKnowledge && !g.knowledge?.[v.activePlayer==="p1"?0:1].blocked &&
    g.searchCount < limit &&
    v.legalActions.some(
      (a) =>
        a.command.type === "DECLARE_ATTACK" || a.command.type === "PLAY_CARD",
    ) &&
    g.m.snapshot().state.players.every((p) => !p.removedFromGame.length)
  );
}

export function act(g, v, index) {
  const cmd = v.legalActions[index].command;
  // Hypothetical continuation workers never sample another world.
  if(!g.seed && g.searchCount===undefined){g.m.command(v.revision,cmd);return;}
  const before=g.m.snapshot().state;
  g.m.command(v.revision, cmd);
  trackKnowledge(g.knowledge??=newKnowledge(),v,cmd,before,g.m.snapshot().state);
}
