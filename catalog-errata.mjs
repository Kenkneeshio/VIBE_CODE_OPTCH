// The pinned registry prefers its authored schema even when a deck supplies a
// corrected definition. Apply Bandai's English errata to that registry before
// it validates the catalog or derives keywords for cached match definitions.
// https://en.onepiece-cardgame.com/rules/errata_card/
const muggyReturn = {type: "RETURN_TO_HAND",
  target: {type: "CHARACTER", controller: "SELF", count: {exact: 1}, filter: {cost_max: 6}}};
const picaRest = {type: "SET_REST",
  target: {type: "CHARACTER", controller: "SELF", count: {exact: 1},
    filter: {cost_min: 3, exclude_name: "Pica", is_active: true}}};
export const catalogErrataVersion = "20261203.2";

const kidConditions = {all_of: [
  {type: "SELF_STATE", required_state: "RESTED"},
  {type: "DON_GIVEN", controller: "SELF", mode: "SPECIFIC_CARD", operator: ">=", value: 1},
]};
const kidRestrictions = [
  {type: "LEADER"},
  {type: "CHARACTER", filter: {exclude_name: 'Eustass"Captain"Kid'}},
].map(when_attacking => ({
  type: "CANNOT_ATTACK", target: {type: "LEADER_OR_CHARACTER", controller: "OPPONENT", count: {all: true}},
  scope: {controller: "OPPONENT", when_attacking},
}));

export function applyCatalogErrata(getSchema) {
  const muggy = getSchema("OP09-058").effects.find(e => e.trigger?.keyword === "MAIN_EVENT");
  muggy.actions = [{
    type: "OPPONENT_ACTION",
    params: {action: muggyReturn},
  }];

  const picaEffects = getSchema("OP05-032").effects;
  const pica = picaEffects.find(e => e.category === "replacement");
  pica.replacement_actions = [picaRest];

  const rifle = getSchema("ST14-014").effects.find(e => e.trigger?.keyword === "COUNTER_EVENT");
  rifle.conditions = {any_of: ["SELF", "OPPONENT"].map(controller => ({
    type: "CARD_ON_FIELD", controller, filter: {card_type: "CHARACTER", cost_min: 8},
  }))};

  // OP01 Q&A allows any opposing Character named Kid as a target. The
  // restriction is continuous and must apply before an attack is declared.
  // https://en.onepiece-cardgame.com/pdf/qa_op01.pdf
  const kid = getSchema("OP01-051");
  const protect = kid.effects.findIndex(effect => effect.id === "taunt_prohibition");
  kid.effects[protect] = {
    id: "taunt_prohibition", category: "permanent",
    conditions: kidConditions, prohibitions: kidRestrictions,
  };
}

const automaticWindows = {
  ON_PLAY:"On Play", ON_KO:"On K.O.", WHEN_ATTACKING:"When Attacking", ON_BLOCK:"On Block",
  ON_OPPONENT_ATTACK:"On Your Opponent's Attack", END_OF_YOUR_TURN:"End of Your Turn",
  END_OF_OPPONENT_TURN:"End of Your Opponent's Turn",
};

// Check the activation cost before the colon in this ability's own clause.
// Bandai's General Rules Q&A equates the circled symbol to "you may rest".
// The printed DON!! minus reminder likewise permits returning the cards.
// Reuse the engine's pre-activation choice, before payment or resolution.
export function applyOptionalDonCosts(schema, printed) {
  for (const block of schema?.effects ?? []) {
    if (block.category !== "auto" || block.flags?.optional !== undefined || block.costs?.length !== 1) continue;
    const cost = block.costs[0];
    if (!["DON_MINUS","DON_REST"].includes(cost.type)) continue;
    const windows = (block.trigger?.any_of ?? [block.trigger]).map(t => automaticWindows[t?.keyword]);
    if (windows.some(name => !name)) continue;
    const text = printed.replaceAll("’","'");
    const matches = windows.some(name => {
      const marker = "[" + name + "]";
      const position = text.indexOf(marker);
      if (position < 0) return false;
      const clause = text.slice(position + marker.length)
        .replace(/^\s*(?:\[(?:Once Per Turn|Your Turn|Opponent's Turn|DON!! x\d+)\]\s*)*/i,"");
      if (cost.type === "DON_MINUS") {
        const minus = /^DON!!\s*[−-]\s*(\d+)(?:\s*\([^()]*\))?\s*:/i.exec(clause);
        return !!minus && Number(minus[1]) === cost.amount;
      }
      const circled = /^([①-⑩➀-➉])(?:\s*\([^()]*\))?\s*:/.exec(clause);
      if (circled)
        return ("①②③④⑤⑥⑦⑧⑨⑩➀➁➂➃➄➅➆➇➈➉".indexOf(circled[1]) % 10) + 1 === cost.amount;
      const rest = /^You may rest (\d+) of your DON!! cards\s*:/i.exec(clause);
      return !!rest && Number(rest[1]) === cost.amount;
    });
    if (matches) block.flags = {...block.flags, optional:true};
  }
}

// A saved game stores copies of field replacements and the specific action
// awaiting a player's reply. Updating the definitions alone misses both.
export function restoreCatalogErrata(state, cards) {
  const field = state.players.flatMap(p => p.characters).filter(Boolean);
  const kids = field.filter(c => c.cardId === "OP01-051");
  if (kids.length) {
    const prohibitions = state.prohibitions.filter(p => !kids.some(c => c.instanceId === p.sourceCardInstanceId
      && p.prohibitionType === "CANNOT_ATTACK" && p.scope?.when_attacking?.type === "SELF"));
    for (const kid of kids) {
      for (const restriction of kidRestrictions) {
        const targetType = restriction.scope.when_attacking.type;
        if (prohibitions.some(p => p.sourceCardInstanceId === kid.instanceId && p.sourceEffectBlockId === "taunt_prohibition"
          && p.scope?.when_attacking?.type === targetType)) continue;
        prohibitions.push({
          id: `kid-guard-${kid.instanceId}-${targetType}`, sourceCardInstanceId: kid.instanceId,
          sourceEffectBlockId: "taunt_prohibition", prohibitionType: restriction.type,
          scope: restriction.scope, duration: {type: "PERMANENT"}, expiresAt: {wave: "SOURCE_LEAVES_ZONE"},
          controller: kid.controller, appliesTo: [], target: restriction.target,
          conditions: kidConditions, usesRemaining: null,
        });
      }
    }
    state = {...state, prohibitions};
  }
  const picas = new Set(field.filter(c => c.cardId === "OP05-032").map(c => c.instanceId));
  const activeEffects = state.activeEffects.map(e => {
    if (!picas.has(e.sourceCardInstanceId) || e.sourceEffectBlockId !== "replacement_ko_protection") return e;
    return {...e, modifiers:e.modifiers.map(m => m.type === "REPLACEMENT_EFFECT" ?
      {...m, params:{...m.params, replacement_actions:[picaRest]}} : m)};
  });
  const prompt = state.pendingPrompt;
  const frame = state.effectStack.at(-1);
  if (prompt?.options.promptType !== "SELECT_TARGET" || frame?.id !== prompt.resumeContext)
    return {...state, activeEffects};
  const old = frame.pausedAction;
  const source = [...field, ...state.players.flatMap(p => p.trash)].find(c => c.instanceId === frame.sourceCardInstanceId);
  const muggy = source?.cardId === "OP09-058" && old?.type === "RETURN_TO_HAND" &&
    old.target?.controller === "OPPONENT" && old.target?.filter?.cost_max === 6;
  const pica = picas.has(frame.sourceCardInstanceId) && old?.type === "SET_REST" &&
    old.target?.filter?.exclude_name === "Pica" && old.target?.count?.up_to === 1;
  if (!muggy && !pica) return {...state, activeEffects};
  const controller = muggy ? 1 - source.controller : frame.controller;
  // The previous engine already filtered cost, name, rest prohibitions and
  // required a feasible substitute before offering Pica. Remove rested units
  // from its old selection menu and preserve the existing action/instance IDs.
  const validTargets = prompt.options.validTargets.filter(id => !pica || field.some(c => c.instanceId === id && c.state === "ACTIVE"));
  const description = cards[source.cardId].effect;
  return {...state, activeEffects, effectStack:[...state.effectStack.slice(0,-1), {...frame, controller,
    remainingActionsController:controller, pausedAction:muggy ? muggyReturn : picaRest, validTargets, effectDescription:description}],
    pendingPrompt:{...prompt, respondingPlayer:controller, options:{...prompt.options, validTargets,
      cards:prompt.options.cards.filter(c => validTargets.includes(c.instanceId)), countMin:1, countMax:1,
      instruction:muggy ? "Choose one of your eligible Characters to return." : "Rest one eligible Character.",
      effectDescription:description}}};
}
