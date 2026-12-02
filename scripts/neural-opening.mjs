import {createHash} from "node:crypto";
import {lobbyFor,submitThrow} from "../match-lobby.mjs";

// Use a separate deterministic stream so opening throws do not consume deal or policy draws.
export function trainingOpening(decks,seed,game){
  if(game%2===0)return {method:"coin"};
  const lobby=lobbyFor(decks,"rps");
  lobby.ready=[...lobby.seats];
  lobby.startsAt=1;
  const hands=["rock","paper","scissors"];
  while(!lobby.rps.winner){
    const round=lobby.rps.round;
    for(const seat of lobby.seats){
      const word=createHash("sha256").update(seed+"/throw/"+round+"/"+seat).digest().readUInt32LE();
      submitThrow(lobby,{seat,round,hand:hands[word%3]});
    }
  }
  return {method:"rps",history:lobby.rps.history,winner:lobby.rps.winner};
}
