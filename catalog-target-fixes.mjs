// Correct the pinned effect programs before building the shared card database.
export function applyTargetFixes(getSchema, cards) {
  const effects = id => getSchema(id).effects;
  const rogerExempt = new Set();
  for (const card of Object.values(cards)) {
    for (const trait of card.traits.split("/")) {
      if (trait.includes("Roger Pirates")) rogerExempt.add(trait);
    }
  }
  effects("OP13-064")[0].modifiers[0].target.filter.traits_exclude = [...rogerExempt].sort();

  const bonney = effects("OP13-100")[0];
  bonney.flags = {...bonney.flags, optional: true};
  const give = bonney.actions[0];
  give.type = "DISTRIBUTE_DON";
  give.params = {max_total: 2, max_per_target: 2, don_state: "RESTED"};

  const [play, rush] = effects("OP15-086")[0].actions;
  play.result_ref = "played_character";
  rush.target.ref = play.result_ref;
  effects("OP15-111")[0].actions[0].target.type = "LEADER_OR_CHARACTER";

  const luffy = effects("OP15-119")[1];
  luffy.actions[0] = {
    type: "REVEAL", params: {amount: 1, source: "LIFE_TOP"}, result_ref: "revealed_life",
    conditions: {type: "LIFE_COUNT", controller: "SELF", operator: ">=", value: 1}, optional: true,
  };
  const power = luffy.actions[1];
  power.params.amount.ref = "revealed_life";
  power.chain = "IF_DO";

  // The power bonus can be declined independently, after the matching Life card is played.
  for (const id of ["ST13-007", "ST13-010", "ST13-014"]) {
    const boost = effects(id)[0].actions.find(action => action.type === "MODIFY_POWER");
    boost.target = {type: "YOUR_LEADER"};
    boost.optional = true;
  }
  effects("ST16-002")[1].actions[1].target.count = {exact: 1};
  const lifeChoice = effects("OP17-112")[1].actions[1].params;
  const takeLife = lifeChoice.options[1][0];
  takeLife.target = {type: "OPPONENT_LIFE"};
  lifeChoice.options[1] = [{type: "PLAYER_CHOICE", params: {
    labels: ["Add the top Life card to its owner's hand", "Leave Life unchanged"],
    options: [[takeLife], []],
  }}];
}
