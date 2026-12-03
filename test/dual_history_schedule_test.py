from collections import Counter, defaultdict
from pathlib import Path
import sys
import gzip
import json
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"scripts"))
from dual_history_rollouts import archive_failures, arena, deck_slots, gate, tournament, winning_side


class ScheduleTest(unittest.TestCase):
    def test_pool_cycles_are_random_permutations_and_offsets_continue_across_epochs(self):
        size=23
        series=deck_slots(size,"run/rosters",0,3*size)
        self.assertEqual(series[19:51],deck_slots(size,"run/rosters",19,32))
        for offset in range(0,len(series),size):
            self.assertEqual(set(range(size)),set(series[offset:offset+size]))
        self.assertNotEqual(series[:size],series[size:2*size])
        self.assertNotEqual(series[:size],deck_slots(size,"fresh/rosters",0,size))

    def test_four_entrants_play_every_other_entrant_and_three_rematches_each(self):
        for name in ("duel","buddy"):
            size=6956 if name=="duel" else 22
            matches=tournament(name,size,"run",epoch=2,pod=2)
            self.assertEqual(24,len(matches))
            self.assertEqual(24,len({g["seed"] for g in matches}))
            groups=defaultdict(list)
            starts=("p1","p2") if name=="duel" else ("A1","B1")
            participation=Counter()
            for g in matches:
                ids=g["deckIndices"]
                left=tuple(ids[0::2]);right=tuple(ids[1::2])
                groups[tuple(sorted((left,right)))].append((left,g["first"]))
                participation.update((left,right))
            self.assertEqual(6,len(groups))
            self.assertEqual(4,len(participation))
            self.assertEqual({12},set(participation.values()))
            for pair,roles in groups.items():
                self.assertEqual(4,len(roles))
                self.assertEqual({(team,seat) for team in pair for seat in starts},set(roles))
            after=tournament(name,size,"run",epoch=3,pod=3)
            self.assertTrue({g["seed"] for g in after}.isdisjoint(g["seed"] for g in matches))

    def test_arena_swaps_model_assignments_preserving_each_seat_deck_shuffle_and_priority(self):
        for name,sides in [("duel",{"p1","p2"}),("buddy",{"A","B"})]:
            matches=arena(name,22,"holdout",5,12)
            self.assertEqual(len(matches),24)
            self.assertEqual(len({g["id"] for g in matches}),24)
            groups=defaultdict(list)
            for g in matches:groups[g["seed"]].append(g)
            self.assertEqual(12,len(groups))
            for a,b in groups.values():
                self.assertEqual(sides,{a["candidateSide"],b["candidateSide"]})
                self.assertEqual(a["deckIndices"],b["deckIndices"])
                self.assertEqual(a["first"],b["first"])
                self.assertEqual(a["pair"],b["pair"])
            fresh=arena(name,22,"confirmation",5,12)
            self.assertTrue(set(groups).isdisjoint(g["seed"] for g in fresh))
        self.assertEqual("A",winning_side("A2"))
        self.assertEqual("B",winning_side("Team B"))
        self.assertEqual("p2",winning_side("p2"))

    def test_promotion_uses_paired_deals_and_keeps_ties_in_the_game_rate(self):
        games=arena("duel",37,"independent",2,6)
        for game in games: game["winner"]=game["candidateSide"]
        score=gate(games)
        self.assertEqual(12,score["wins"])
        self.assertEqual(6,score["pairWins"])
        self.assertEqual(1/64,score["pairedOneSidedP"])
        for game in games:game["winner"]="p2"
        score=gate(games)
        self.assertEqual(.5,score["score"])
        self.assertEqual((0,0,1),(score["pairWins"],score["pairLosses"],score["pairedOneSidedP"]))
        for game in games:game["winner"]="draw"
        self.assertEqual((12,.5),(gate(games)["draws"],gate(games)["score"]))
        with self.assertRaises(ValueError):gate([])
        with self.assertRaises(ValueError):gate(games[:-1])
        for key,value in [("candidateSide","p1"),("first","p2"),("deckIndices",[99,100]),("pair",99),("winner","Team X")]:
            altered=[dict(g) for g in games]
            altered[1][key]=value
            with self.assertRaises(ValueError,msg=key):gate(altered)

    def test_incomplete_games_preserve_the_entire_trace_outside_the_arena_and_training(self):
        with tempfile.TemporaryDirectory() as scratch:
            attempt=Path(scratch)/"attempt-1"
            out=attempt/"arena";out.mkdir(parents=True)
            (attempt/"epoch.json").write_text(json.dumps({"epoch":22,"candidateSha256":"test-checkpoint"}))
            trace=[{"revision":i,"seat":"A1","command":{"type":"PASS"}} for i in range(2400)]
            failed={"id":"pair005-0","revision":2400,"reason":"Action cap","trace":trace}
            spec={"candidateSide":"A","seed":"held-out","first":"B1"}
            [path]=archive_failures(out,"buddy",[failed],{failed["id"]:spec},{})
            diagnostic=json.loads(gzip.decompress(path.read_bytes()))
            self.assertFalse(list(out.iterdir()))
            self.assertEqual(path.parent,attempt/"diagnostics"/"arena")
            self.assertEqual(diagnostic["trace"],trace)
            self.assertEqual(diagnostic["provenance"]["candidateSha256"],"test-checkpoint")
            self.assertEqual(diagnostic["candidateSide"],"A")
            for k in ("terminal","gateEligible","trainingEligible"):self.assertFalse(diagnostic[k])


if __name__=="__main__":
    unittest.main()
