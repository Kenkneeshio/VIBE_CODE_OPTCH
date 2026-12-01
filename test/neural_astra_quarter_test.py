import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

scripts=Path(__file__).resolve().parents[1]/"scripts"
sys.path.insert(0,str(scripts))
spec=importlib.util.spec_from_file_location("quarter",scripts/"neural-astra-quarter.py")
quarter=importlib.util.module_from_spec(spec)
spec.loader.exec_module(quarter)


class QuarterTest(unittest.TestCase):
    def setUp(self):
        self.scratch=tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.addCleanup(os.chdir,Path.cwd())
        os.chdir(self.scratch.name)
        self.series="astra-quarter-demo"
        self.target=Path("data/training")/(self.series+"-02")
        self.cache=Path(".cache")/self.target.name

    def observe(self,now,phase="fit"):
        with patch.object(quarter.time,"time",return_value=now):
            return quarter.observe(Path("run"),self.series,2,1000,[],{"phase":phase})

    def test_no_start_before_slot_after_deadline_or_after_training(self):
        with patch.object(quarter,"prepare") as prepare:
            self.assertEqual(self.observe(1899)["state"],"scheduled")
            self.assertEqual(self.observe(1991)["state"],"skipped")
            self.assertEqual(self.observe(1901,"finished")["state"],"skipped")
            prepare.assert_not_called()

    def test_tick_adopts_existing_worker_and_keeps_access_errors_terminal(self):
        self.target.mkdir(parents=True)
        (self.target/"schedule.json").write_text(json.dumps({"checkpointRound":"r120","policySha256":"hash",
            "decks":[{"name":"Roger"}]}))
        self.cache.mkdir(parents=True)
        (self.cache/"status.json").write_text('[{"turn":3,"revision":20}]')
        with patch.object(quarter,"launch") as launch:
            with patch.object(quarter,"live_worker",return_value=True):
                result=self.observe(1904)
                self.assertEqual((result["state"],result["turn"],result["revision"]),("playing",3,20))
            (self.cache/"worker-state.json").write_text('{"attempts":1,"launched":1900}')
            (self.cache/"errors.log").write_text("usage limit reached")
            with patch.object(quarter,"live_worker",return_value=False):
                self.assertEqual(self.observe(2000)["state"],"failed")
            launch.assert_not_called()
