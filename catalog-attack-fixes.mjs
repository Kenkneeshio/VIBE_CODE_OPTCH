// Read the current battle at declaration. A previous K.O. has no bearing on either participant.
const battleCard = (context, source_filter) => ({type: "SOURCE_PROPERTY", context, source_filter});

export function applyAttackFixes(getSchema, cards) {
  const effect = (cardId, id) => getSchema(cardId).effects.find(block => block.id === id);
  for (const [cardId, id] of [
    ["OP09-001", "on_opponent_attack_debuff"],
    ["OP11-043", "on_opponent_attack_buff_and_mill"],
    ["OP11-088", "slash_attacker_buff"],
    ["OP11-102", "event_or_trigger_life_trash"],
    ["OP12-081", "OP12-081_opponent_play"],
  ]) {
    const block = effect(cardId, id);
    block.flags = {...block.flags, optional: true};
    // Only this triggered ability belongs on the activation prompt.
    const printed = cards[cardId].effect;
    const start = cardId === "OP11-043" ? printed.indexOf("[On Your Opponent's Attack]") :
      cardId === "OP11-088" || cardId === "OP12-081" ? printed.indexOf("[Once Per Turn]") : 0;
    block.source_text = printed.slice(start);
  }

  const shu = effect("OP11-088", "slash_attacker_buff");
  shu.conditions = battleCard("BATTLE_ATTACKER", {card_type: "CHARACTER"});
  shu.actions[0].conditions = battleCard("BATTLE_ATTACKER", {attribute: "SLASH"});

  const koala = effect("OP12-081", "OP12-081_when_attacking");
  koala.conditions.all_of.push(battleCard("BATTLE_TARGET", {card_type: "LEADER"}));

  const ratchetPower = effect("OP06-014", "OP06-014_effect_1").actions[1];
  ratchetPower.target.count = {exact: 1};
  ratchetPower.chain = "IF_DO";

  for (const id of ["OP11-065", "OP11-096"])
    effect(id, "conditional_blocker").conditions.filter.card_type = "CHARACTER";

  const hawkins = effect("OP07-029", "OP07-029_effect_2");
  hawkins.replacement_actions[0].target.filter = {is_active: true};

  const pedro = effect("OP08-030", "on_ko_choice").actions[0].params;
  pedro.labels = ["Rest up to 1 opposing DON!!", "K.O. up to 1 opposing rested Character with cost 6 or less"];
  pedro.options[0] = [{
    type: "SET_REST",
    target: {type: "DON_IN_COST_AREA", controller: "OPPONENT", count: {up_to: 1}, filter: {is_active: true}},
  }];

  // The first sentence allows any rested opposing Character. Apply the cost
  // comparison to the selected card when the following sentence resolves.
  const purinpurin = effect("OP15-031", "OP15-031_on_play").actions[0];
  purinpurin.target.filter = {is_rested: true};
  purinpurin.params = {if_cost_equals_attached_don: true};
}
