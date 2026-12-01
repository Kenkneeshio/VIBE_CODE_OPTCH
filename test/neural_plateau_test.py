import sys
import unittest
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from neural_plateau import next_plan

class PlateauTest(unittest.TestCase):
    def test_fresh_deals_get_two_recovery_attempts_before_stop(self):
        rounds=[]
        for i in range(12):
            p=next_plan(rounds,48)
            self.assertEqual(p["level"],i//4)
            self.assertEqual(p["restart"],i==8)
            self.assertFalse(p["stop"])
            rounds.append({"round":i+1,"epoch":0,"planLevel":p["level"]})
        self.assertTrue(next_plan(rounds,48)["stop"])

    def test_engine_progress_and_validated_updates_reset_plateau(self):
        rows=[{"round":i,"epoch":0} for i in range(1,9)]
        rows.append({"round":9,"epoch":2,"devWins":56,"planLevel":2})
        plan=next_plan(rows,48)
        self.assertEqual((plan["bestRound"],plan["level"],plan["rejected"]),(9,0,0))

    def test_never_changing_strength_eventually_stops_despite_new_weights(self):
        rows=[{"round":i,"epoch":1,"devWins":48} for i in range(1,21)]
        self.assertTrue(next_plan(rows,48)["stop"])
        rows[-1]["devWins"]=51
        self.assertFalse(next_plan(rows,48)["stop"])
