import unittest
import numpy as np
from compare_korean_overlap import assign, character_errors, clean, score_audio, summarize


class ComparisonTest(unittest.TestCase):
    def test_permutation_and_scale_do_not_turn_into_errors(self):
        ref = np.random.default_rng(2).normal(size=(2, 32000))
        score = score_audio(ref, ref[::-1] * .001)
        self.assertTrue(score["swapped"])
        self.assertGreater(score["improvementDb"], 60)
        self.assertAlmostEqual(score_audio(ref, np.stack([ref.mean(0)] * 2))["improvementDb"], 0)
        self.assertEqual(assign(["네", "안녕"], ["안녕", "네"]), (0, True))

    def test_no_credit_for_missing_speaker_or_duplicate(self):
        self.assertEqual(assign(["네", "안녕"], ["", "안녕"])[0], 1)
        self.assertEqual(assign(["네", "안녕"], ["안녕", "안녕"])[0], 2)
        self.assertEqual(character_errors("오십일", "오십이"), 1)
        self.assertEqual(clean("[OVERLAP/]네?![/OVERLAP] 안 녕"), "네안녕")
    def test_queue_coverage_counts_only_actual_intersection_once(self):
        from check_overlap_queue import coverage
        # Detections may be narrower than a complete utterance or overlap in padded playback.
        labels = [[(0, .6), (.8, 1.4)], [(.4, 1.3)]]
        spans = [dict(start=.2, end=.45), dict(start=.9, end=1.2)]
        sample = dict(start24k=0, end24k=48000, overlapSeconds=.7)
        measured = coverage(sample, labels, spans, 2.)
        self.assertEqual(measured, {"detectedSec": .35, "reviewableSec": .7})
        self.assertEqual(coverage(sample, labels, [], 2.), {"detectedSec": 0., "reviewableSec": 0.})
        self.assertEqual(coverage(sample, labels, [dict(start=1.3, end=1.6)], 2.)["detectedSec"], 0.)

    def test_summary_requires_pairs_and_uses_total_characters(self):
        def row(pair, count, first, second):
            def stats(errors):
                return dict(errors=errors, audioAssignedErrors=errors, improvementDb=12.4,
                            seconds=1, bothNonempty=True, identical=False)
            return dict(pair=pair, start24k=0, end24k=48000, overlapSeconds=1, jointSeconds=.3,
                        characters=count, mixedErrors=first, referenceErrors=0,
                        sepformer=stats(first), mossformer2=stats(second))
        a, b = row("a", 1, 1, 0), row("b", 9, 0, 0)
        result = summarize({"threads": 2, "cases": [a, b]})
        self.assertEqual(result["overall"]["sepformer"]["cpCerPercent"], 10)
        self.assertEqual(result["byConversation"]["a"]["sepformer"]["cpCerPercent"], 100)
        self.assertEqual(result["overall"]["mossWinsTiesLosses"], [1, 1, 0])
        with self.assertRaises(ValueError):
            summarize({"threads": 2, "cases": [a, a]})
        with self.assertRaises(ValueError):
            summarize({"threads": 2, "cases": []})
        del b["mossformer2"]
        with self.assertRaises(ValueError):
            summarize({"threads": 2, "cases": [a, b]})


if __name__ == "__main__":
    unittest.main()
