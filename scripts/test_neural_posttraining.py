import gzip
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import neural_posttraining as flow

class TrainingSeedTests(unittest.TestCase):
    def test_gate_and_scope(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(flow,"REGISTRY",Path(folder)/"registry"):
            root=Path(folder)
            raw=b"example-checkpoint"
            (root/"challenger.json.gz").write_bytes(gzip.compress(raw))
            digest=hashlib.sha256(raw).hexdigest()
            stats={"policies":{"challenger":digest,"baseline":"baseline"},
                   "arena":{"Karoo":{"challengerWins":120,"baselineWins":80,"paired":{"signTestP":.2}},
                            "Nami":{"challengerWins":12,"baselineWins":12}}}
            self.assertFalse(flow.retain_training_seed(root,root,stats))
            stats["arena"]["Karoo"]["paired"]["signTestP"]=.001
            stats["arena"]["Nami"]["challengerWins"]=11
            self.assertFalse(flow.retain_training_seed(root,root,stats))
            stats["arena"]["Nami"]["challengerWins"]=12
            self.assertTrue(flow.retain_training_seed(root,root,stats))
            self.assertTrue(flow.retain_training_seed(root,root,stats))
            self.assertEqual(flow.next_karoo_weights({"decks":[{"leader":"OP18-001"}]}),raw)
            self.assertIsNone(flow.next_karoo_weights({"decks":[{"leader":"OP18-001"},{"leader":"OP18-021"}]}))

    def test_other_leaders_complete_without_replay_jobs(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(flow.subprocess,"run") as run:
            root=Path(folder)
            flow.publish(root/"status.json",{"candidate":"r1","holdoutGames":32})
            flow.publish(root/"decks.json",{"decks":[{"leader":"OP18-021"}]})
            (root/"inference-profile.json").touch()
            flow.finish_run(root,False)
            self.assertEqual(json.loads((root/"status.json").read_bytes())["optimization"]["status"],"skipped")
            run.assert_not_called()

if __name__=="__main__":unittest.main()
