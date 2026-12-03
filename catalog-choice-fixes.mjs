// Preserve choices made after a reveal or after the triggering action's cost.
// A player cannot know what to decline until the earlier instructions resolve.
export function applyChoiceFixes(getSchema) {
  const doflamingo = getSchema("OP01-060").effects.find(e => e.id === "when_attacking_reveal_play");
  doflamingo.actions.find(a => a.type === "PLAY_CARD").target.count = {up_to: 1};

  const arlong = getSchema("OP01-063").effects.find(e => e.id === "OP01-063_activate_reveal_conditional");
  arlong.actions.find(a => a.type === "LIFE_CARD_TO_DECK").optional = true;

  const queen = getSchema("OP04-040").effects.find(e => e.id === "when_attacking_draw_or_life");
  const choice = queen.actions.find(a => a.type === "PLAYER_CHOICE").params;
  const addLife = choice.options.flat().find(a => a.type === "ADD_TO_LIFE_FROM_DECK");
  // No prerequisite for the draw branch. Gate the replacement before it is offered.
  choice.option_conditions = [{all_of: []}, addLife.conditions];

  const amazon = getSchema("OP05-099").effects.find(e => e.id === "on_opponent_attack_choice");
  const opponentChoice = amazon.actions.find(a => a.type === "OPPONENT_CHOICE").params;
  opponentChoice.option_conditions = [
    {type: "LIFE_COUNT", controller: "OPPONENT", operator: ">=", value: 1},
    {all_of: []},
  ];
}
