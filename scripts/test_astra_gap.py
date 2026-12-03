import importlib.util
from pathlib import Path
import unittest

spec=importlib.util.spec_from_file_location("astra_gap",Path(__file__).with_name("astra-gap-workflow.py"))
flow=importlib.util.module_from_spec(spec)
spec.loader.exec_module(flow)


class PairedGateTests(unittest.TestCase):
    def schedule(self,sweeps=15):
        rows=[]
        for leader in ("OP18-001","OP06-022","OP11-041","OP18-021"):
            mirror=leader=="OP18-001"
            for i in range(100 if mirror else 12):
                runs=[{"version":version,"seat":seat,"win":seat=="p1" or (mirror and i<sweeps)}
                      for version in (["challenger"] if mirror else ["baseline","challenger"])
                      for seat in ("p1","p2")]
                rows.append({"seed":leader+"/"+str(i),"leader":leader,"results":runs})
        return rows

    def test_win_majority_requires_paired_evidence(self):
        self.assertFalse(flow.assess(self.schedule(2))["passed"])
        self.assertTrue(flow.assess(self.schedule())["passed"])

    def test_side_deck_regression_vetoes_promotion(self):
        rows=self.schedule()
        pos=next(r for r in rows if r["leader"]=="OP11-041")
        next(g for g in pos["results"] if g["version"]=="challenger" and g["seat"]=="p1")["win"]=False
        self.assertFalse(flow.assess(rows)["passed"])

    def test_incomplete_and_duplicate_deals_fail(self):
        rows=self.schedule()
        for bad in (rows[:-1],rows+[rows[0]]):
            with self.assertRaises(AssertionError):flow.assess(bad)
