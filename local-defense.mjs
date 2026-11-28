export function defenseKey(battle,leader,life) {
  const gap=battle.attackerPower-battle.defenderPower;
  const threshold=gap<0?"safe":gap===0?"tie":gap<=2000?"close":"large";
  return [battle.targetInstanceId===leader?"leader":"character",Math.min(2,life),threshold].join("/");
}
