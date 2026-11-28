// Reviewed rules for the current format. The rest of the catalog is browse-only.
export const ABILITIES = Object.freeze({
  "ST01-001.a1": {
    source: "ST01-001",
    window: "activateMainAbility",
    limit: "oncePerTurn",
    operation: "giveDon",
    from: "restedCostArea",
    to: "ownLeaderOrCharacter",
    min: 0,
    max: 1,
  },
  "OP01-001.a1": {
    source: "OP01-001",
    window: "permanent",
    condition: "ownTurnWithAttachedDon",
    operation: "addStat",
    stat: "power",
    amount: 1000,
    to: "allOwnCharacters",
  },
});

export const KEYWORDS = Object.freeze({
  Rush: "allowNewAttacker",
  Blocker: "offerBlock",
});

export function hasKeyword(card, keyword) {
  if (!Object.hasOwn(KEYWORDS, keyword)) return false;
  const printed = card.effect.match(/^\[(Rush|Blocker)\](?:\s*\([^()]+\))?$/);
  return printed?.[1] === keyword;
}

export function leaderAbility(leaderId) {
  return ABILITIES[leaderId.replace(/AA\d*$/, "") + ".a1"];
}
