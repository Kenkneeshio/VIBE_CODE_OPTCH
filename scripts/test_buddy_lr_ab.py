import unittest

from dual_history_rollouts import buddy_learning_rate as rate_response


def screen(plus,minus,pairs=12):
    return {"pairWins":plus,"pairLosses":minus,"score":.5+(plus-minus)/(2*pairs)}


class BuddyRateTests(unittest.TestCase):
    def test_only_repeated_directional_screens_reduce_rate(self):
        rate=.00032
        for window in ([screen(0,0)]*4,[screen(0,1)]*4,[screen(0,0)]*3+[screen(0,12)]):
            self.assertEqual(rate_response(window,rate,.002),rate)
        bad=[screen(0,4),screen(1,4),screen(0,3),screen(0,0)]
        self.assertEqual(rate_response(bad[:3],rate,.002),rate)
        self.assertEqual(rate_response(bad,rate,.002),.00016)
        self.assertEqual(rate_response(bad+[screen(0,4)],.00016,.002),.00016)
        self.assertEqual(rate_response(bad+bad,.00016,.002),.00008)
        self.assertEqual(rate_response(bad,.00006,.002),.00006)

    def test_kl_and_consistent_recovery(self):
        neutral=[screen(0,0)]*4
        self.assertAlmostEqual(rate_response(neutral,.00015,.04),.000108)
        self.assertEqual(rate_response(neutral,.00016,.0001),.00016)
        wins=[screen(3,0)]*4
        self.assertAlmostEqual(rate_response(wins,.00016,.0001),.00016*1.08)
        self.assertEqual(rate_response(wins,.00016,.002),.00016)


if __name__=="__main__":unittest.main()
