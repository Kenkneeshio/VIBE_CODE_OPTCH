"""Archive-to-checkpoint measurements cannot certify divergent policies."""
import copy
import unittest

import torch

from benchmark_history_fit import parity


class FitBenchmarkParity(unittest.TestCase):
    def setUp(self):
        stats=dict(trainGames=3,validationGames=1,trainDecisions=6,validationDecisions=2,
            passesCompleted=2,updates=4,examplesSeen=12,interrupted=False,validationValueLoss=.4,
            validationEntropy=.7,validationApproxKL=.002,validationHistoryTV=.1,
            validationActionStatusTV=.1,behaviorMaxAbsLogPError=0.)
        self.saved=({"w":torch.tensor([1.,2.])},{(1,"m"):torch.tensor([0.,1.])},[{"lr":.01}],stats,
                    [{"index":1,"logp":-.9,"value":.2},{"index":0,"logp":-.6,"value":.1}])

    def test_equal_data_and_parameters(self):
        result=parity(self.saved,copy.deepcopy(self.saved),2)
        self.assertTrue(result["parityVerified"])
        self.assertEqual(result["maxMomentDifference"],0)

    def test_changes_in_weights_moments_fit_or_probes_are_rejected(self):
        def nan_moment(run):run[1][(1,"m")][1]=float("nan")
        cases=(lambda r:r[0].update({"extra":torch.zeros(1)}),nan_moment,lambda r:r[2][0].update(lr=.1),
               lambda r:r[3].update(validationEntropy=1.4),lambda r:r[3].update(updates=3),
               lambda r:r[4].pop(),lambda r:r[4][1].update(index=2),lambda r:r[4][1].update(value=float("nan")))
        for edit in cases:
            with self.subTest(edit=edit):
                other=copy.deepcopy(self.saved);edit(other)
                self.assertFalse(parity(self.saved,other,2)["parityVerified"])


if __name__=="__main__":unittest.main()
