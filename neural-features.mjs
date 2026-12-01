// Versioned, public-information-only encoder used identically at collection and inference.
export const encoderVersion = "roger-public-v1";
const types = ["ACTIVATE_EFFECT","ADVANCE_PHASE","ARRANGE_TOP_CARDS","ATTACH_DON","DECLARE_ATTACK",
  "DECLARE_BLOCKER","PASS","PLAY_CARD","PLAYER_CHOICE","REDISTRIBUTE_DON","REVEAL_TRIGGER",
  "SELECT_TARGET","USE_COUNTER","USE_COUNTER_EVENT"];
const bit = Boolean;
const ratio = (n, divisor) => Math.round((n ?? 0) * 100 / divisor) / 100;

export function publicBattle(match) {
  const battle = match.snapshot().state.turn.battle;
  if (!battle) return {};
  const {attackerInstanceId, targetInstanceId, attackerPower, defenderPower} = battle;
  return {attackerInstanceId, targetInstanceId, attackerPower, defenderPower};
}

// Stable categorical fingerprint. Opaque runtime instance and prompt IDs never enter the model.
function fingerprint(value) {
  if (!value) return Array(12).fill(0);
  let hash = 2166136261;
  for (const ch of value) hash = Math.imul(hash ^ ch.charCodeAt(0),16777619);
  return Array.from({length:12}, (_, i) => (hash >>> i) & 1);
}

export function encodeDecision(view, battle = {}) {
  const {self,opponent} = view;
  const field = [self.leader,...self.board,opponent.leader,...opponent.board];
  const cards = new Map([...self.hand,...field,self.stage,opponent.stage,...(view.prompt?.cards ?? [])]
    .filter(c => c?.instanceId).map(c => [c.instanceId,c]));
  const resources = p => [ratio(p.lifeCount,6),ratio(p.handCount,10),ratio(p.board.length,5),
    ratio(p.activeDon,10),ratio(p.restedDon,10),ratio(p.deckCount,50),
    ratio(p.board.filter(c => !c.rested && !c.enteredThisTurn).length,5)];
  const context = [ratio(view.turn,20),Number(view.activePlayer===view.turnPlayer),
    ...resources(self),...resources(opponent),ratio(battle.attackerPower,10000),ratio(battle.defenderPower,10000),
    Number(battle.targetInstanceId===self.leader.instanceId),...fingerprint(view.battleStep || view.phase)];
  function cardFacts(c) {
    return [ratio(c?.cost,10),ratio(c?.power,10000),ratio(c?.counter,2000),ratio(c?.don,10),
      Number(bit(c?.rested)),Number(bit(c?.enteredThisTurn)),Number(c===self.leader),
      Number(c===opponent.leader),...fingerprint(c?.cardNumber ?? c?.cardId)];
  }
  return view.legalActions.map(({command:c,summary}) => {
    const src = cards.get(c.cardInstanceId ?? c.attackerInstanceId ?? c.blockerInstanceId);
    const destId = c.targetInstanceId ?? c.counterTargetInstanceId ?? c.selectedInstanceIds?.[0];
    const dest = cards.get(destId);
    // Summaries for prompts such as redraw and optional costs are stable, public labels;
    // use a categorical ID only for PLAYER_CHOICE with human-readable, stable labels.
    const promptIdentity = c.type==="PLAYER_CHOICE" && !/\b[0-9a-f]{8}-/i.test(summary) ? summary : undefined;
    return [...context,...types.map(t=>Number(t===c.type)), ...cardFacts(src),...cardFacts(dest),
      Number(Boolean(destId) && destId===battle.targetInstanceId),ratio(c.count,10), Number(bit(c.reveal)),
      ratio(c.selectedInstanceIds?.length,5),ratio(c.keptCardInstanceIds?.length,5),ratio(c.position,5),
      ...fingerprint(promptIdentity ?? c.effectId)];
  });
}
