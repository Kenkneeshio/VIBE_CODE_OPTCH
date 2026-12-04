"""Only identical, complete paired epochs can certify a speedup."""
import importlib.util
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location("opai_throughput_benchmark",Path(__file__).with_name("dual-throughput-benchmark.py"))
bench=importlib.util.module_from_spec(spec);spec.loader.exec_module(bench)


class MatchedEpochTest(unittest.TestCase):
    def setUp(self):
        tmp=TemporaryDirectory();self.addCleanup(tmp.cleanup);self.root=Path(tmp.name)
        bench.write(self.root/"config.json",{"baseline":"abc"})
        # Small stand-ins for independently hashed weight and optimizer sections.
        mocked=patch.object(bench,"parameter_fingerprints",lambda path:bench.read(Path(path)))
        mocked.start();self.addCleanup(mocked.stop)
        self.add("baseline","native",40);self.add("candidate","native",20,trace="different native outcome")
        self.add("baseline","taped",40);self.add("candidate","taped",20)

    def add(self,arm,mode,seconds,*,trace="terminal",repetition=1,changed=0,count=7,optimizer="moment0",updates=2):
        name=arm+"-"+mode+(f"-{repetition}" if mode=="taped" else "")
        folder=self.root/name;folder.mkdir(exist_ok=True)
        file=folder/"checkpoint";bench.write(file,{"weights":"weights","optimizer":optimizer})
        sample={"case":"table/1","index":1,"logp":-2.3,"value":0.2}
        fit={k:2 for k in ("trainGames","validationGames","trainDecisions","validationDecisions","passesCompleted","examplesSeen")}
        lane={"traceHash":trace,"trainingHash":"features","scheduleHash":"pair123","probe":[sample],
              "stages":{"arena":{"decisions":7},"selfplay":{"decisions":29}},"optimizer":{**fit,"updates":updates},
              "timedGreedyParity":{"choices":count,"different":changed} if mode=="taped" else None,
              "checkpoint":{"path":str(file),"sha256":bench.sha(file)}}
        bench.write(folder/"result.json",dict(tag=name,source=arm,mode=mode,epochWallSeconds=seconds,
            games=240,decisions=36000,gamesPerSecond=240/seconds,decisionsPerSecond=36000/seconds,
            resources={},startupSeconds=1,lanes={"duel":lane,"buddy":lane}))

    def test_matched_and_native_games(self):
        result=bench.report(self.root)
        self.assertTrue(result["matchedTrialsValid"])
        self.assertEqual(result["matchedMedianSpeedup"],2.)
        self.assertEqual(result["matchedPairs"][0]["order"],"AB")
        self.assertFalse(result["parity"]["candidate-native"]["buddy"]["terminalTrace"])

    def test_forced_trace_or_different_work_disqualifies_speedup(self):
        for kwargs in ({"trace":"different taped outcome"},{"changed":1},{"count":6},{"optimizer":"other"},{"updates":1}):
            with self.subTest(kwargs=kwargs):
                self.add("candidate","taped",20,**kwargs)
                result=bench.report(self.root)
                self.assertFalse(result["matchedTrialsValid"])
                self.assertIsNone(result["matchedMedianSpeedup"])

    def test_unpaired_repetitions_and_missing_outputs(self):
        self.add("baseline","taped",40,repetition=2)
        self.assertFalse(bench.report(self.root)["allRepetitionsPaired"])
        self.add("candidate","taped",20,repetition=2)
        self.assertTrue(bench.report(self.root)["allRepetitionsPaired"])
        file=self.root/"candidate-taped-2"/"result.json"
        trial=bench.read(file);del trial["lanes"]["duel"]["checkpoint"];bench.write(file,trial)
        self.assertFalse(bench.report(self.root)["matchedTrialsValid"])


if __name__=="__main__":unittest.main()
