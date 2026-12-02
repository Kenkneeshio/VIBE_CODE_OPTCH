export const sampleCard = { cardNumber: "OP01-012", name: "Sai", kind: "CHARACTER", printedCost: 2, printedPower: 4000 };
export const samples = {
  printed: { cost: 2, power: 4000, rested: false, don: 0,
    note: "Sai is active with his printed stats and no attached DON!!." },
  attached: { cost: 2, power: 6000, rested: false, don: 2,
    note: "During your turn, two attached DON!! add 2,000 power to Sai." },
  opponent: { cost: 0, power: 2000, rested: true, don: 2,
    statuses: [{ effects: ["MODIFY_COST -2"], source: "Tsuru", duration: "THIS_TURN" },
      { effects: ["MODIFY_POWER -2000"], source: "Otama", duration: "THIS_TURN" }],
    note: "Sai attacked last turn. His two DON!! stay attached. This turn, the opposing Tsuru lowers his cost and Otama lowers his power." },
};
