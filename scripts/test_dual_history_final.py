import copy
import hashlib
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

import torch
from dual_history_final import ROOT,evaluate,identical_play,paired_summary
from history_policy import initial_policy,save_policy


class FinalBenchmarkTest(unittest.TestCase):
    def test_target_calibration_only_change_runs_the_final_exam(self):
        model=initial_policy("buddy",ROOT/"data/training/karoo-counterfactual-20261202/baseline.json.gz",device="cpu")
        other=copy.deepcopy(model)
        other.buddy_target_prior={"bias":0.}
        self.assertTrue(identical_play(model,other))
        other.buddy_target_prior={"bias":4.}
        self.assertFalse(identical_play(model,other))

    def test_pair_sign_tests_count_draws_and_treat_each_pair_as_one_deal(self):
        rows=[]
        for pair,winners in enumerate([["p1","p2"],["p1","p2"],["p2","draw"],["p1","p1"]]):
            for side,winner in zip(("p1","p2"),winners):
                rows.append(dict(seed=str(pair),first="p1",pair=pair,deckIndices=[0,1],candidateSide=side,winner=winner))
        stats=paired_summary(rows,"test")
        self.assertEqual((stats["wins"],stats["losses"],stats["draws"]),(5,2,1))
        self.assertEqual((stats["pairWins"],stats["pairLosses"],stats["pairTies"]),(2,1,1))
        self.assertEqual((stats["championOneSidedP"],stats["founderOneSidedP"]),(.5,.875))
        self.assertEqual(stats["score"],5.5/8)
        self.assertLessEqual(stats["pairedScore95Bootstrap"][0],stats["score"])
        self.assertGreaterEqual(stats["pairedScore95Bootstrap"][1],stats["score"])

    @unittest.skipUnless(torch.cuda.is_available(),"requires local CUDA")
    def test_completed_fake_run_skips_identical_duel_and_records_a_full_buddy_pair(self):
        with tempfile.TemporaryDirectory() as folder:
            run=Path(folder);(run/"pools").mkdir()
            (run/"status.json").write_text(json.dumps({"status":"running","runId":"verification-local"}))
            with self.assertRaisesRegex(ValueError,"finish"):
                evaluate(run,pairs=1,workers=1)
            (run/"status.json").write_text(json.dumps({"status":"complete","runId":"verification-local"}))
            for fmt in ("duel","buddy"):
                path=run/fmt;path.mkdir()
                file=path/"founder.pt"
                model=initial_policy(fmt,ROOT/"data/training/karoo-counterfactual-20261202/baseline.json.gz",device="cpu")
                save_policy(model,file)
                if fmt=="buddy":
                    candidate=copy.deepcopy(model)
                    with torch.no_grad():candidate.base[4].weight.mul_(-1)
                    file=path/"candidate.pt";save_policy(candidate,file)
                (path/"champion.json").write_text(json.dumps({"path":str(file),"version":fmt+"-final",
                    "sha256":hashlib.sha256(file.read_bytes()).hexdigest()}))
            subprocess.run(["node","--input-type=module","-e",'''
                import {trainingPool} from "./scripts/dual-history-rollout.mjs";
                import {gzipSync} from "node:zlib"; import {writeFileSync} from "node:fs";
                import {join} from "node:path"; import {createHash} from "node:crypto";
                const hash=s=>createHash("sha256").update(s).digest("hex");
                for (const fmt of ["duel","buddy"]) {
                  const p=trainingPool(fmt),decks=p.decks.slice(0,4);
                  writeFileSync(join(process.argv[1],fmt+"-pool.json.gz"),gzipSync(JSON.stringify({...p,decks,
                    poolHash:hash(decks.map(d=>d.id).join("\\n")),
                    deckOrderHash:hash(JSON.stringify(decks.map(d=>[d.id,Object.keys(d.cards)])))})));
                }''',str(run/"pools")],cwd=ROOT,check=True)
            report=evaluate(run,pairs=1,workers=1)
            self.assertTrue(report["complete"])
            self.assertEqual(report["manifestSHA256"],hashlib.sha256(Path(report["manifest"]).read_bytes()).hexdigest())
            self.assertEqual(report["lanes"]["duel"]["status"],"identical")
            self.assertEqual(report["lanes"]["duel"]["gamesPlayed"],0)
            buddy=report["lanes"]["buddy"]
            self.assertEqual(buddy["metrics"]["pairs"],1)
            self.assertEqual(buddy["gamesPlayed"],2)
            self.assertEqual(buddy["champion"]["version"],"buddy-final")
            self.assertTrue((run/"final-evaluation.json").is_file())
            self.assertEqual({g["candidateSide"] for g in buddy["games"]},{"A","B"})
            self.assertTrue(all(Path(g["path"]).is_file() for g in buddy["games"]))
            rerun=evaluate(run,pairs=1,workers=1)
            self.assertEqual(rerun["manifestSHA256"],report["manifestSHA256"])
            self.assertEqual(rerun["lanes"]["buddy"]["metrics"],buddy["metrics"])


if __name__=="__main__":
    torch.set_num_threads(1)
    unittest.main()
