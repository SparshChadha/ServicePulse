import json
from pathlib import Path
import unittest

from analytics import clean, prepare, snapshot


def observation(day=1, service="alpha", requests=1000, errors=4, p95_ms=100):
    return dict(date=f"2025-01-{day:02}", service=service, region="east",
                requests=requests, errors=errors, p95_ms=p95_ms, cost_usd=2)


class CleaningTests(unittest.TestCase):
    def test_duplicate_alias_and_normalization(self):
        row = observation()
        copy = dict(reversed(list(row.items())))
        raw = [observation(service="Alpha", errors=77), row, copy, observation(2, " ALPHA ")]
        rows, issues = clean(raw)
        self.assertEqual(rows, [row, observation(2)])
        self.assertEqual(len(issues), 3)
        self.assertEqual(clean(raw[::-1]), (rows, issues))
        self.assertEqual(raw[-1]["service"], " ALPHA ")

    def test_ambiguous_conflicts(self):
        rows, issues = clean([observation(), observation(errors=5)])
        self.assertFalse(rows)
        self.assertIn("conflict", issues[0])

    def test_invalid_observations(self):
        for changes in (dict(date="2025-02-30"), dict(requests=-1), dict(errors=-1),
                        dict(errors=1001), dict(requests=1.5), dict(errors=True)):
            with self.subTest(changes=changes):
                rows, issues = clean([observation() | changes])
                self.assertFalse(rows)
                self.assertTrue(issues)

    def test_field_level_failures(self):
        raw = observation(p95_ms=None) | {"cost_usd": -1}
        rows, issues = clean([raw])
        self.assertEqual(rows, [raw | {"cost_usd": None}])
        self.assertEqual(len(issues), 2)


class SnapshotTests(unittest.TestCase):
    def test_weighted_rate_and_ranking(self):
        raw = [observation(requests=10, errors=1), observation(1, "beta", 990, 9)]
        data = prepare(raw)
        result = snapshot(data)
        self.assertEqual(result["summary"]["error_rate"], .01)
        self.assertEqual(result["daily"][0]["service"], "beta")
        self.assertEqual(snapshot(data, "alpha")["daily"][0]["error_share"], .1)
        raw[1]["errors"] = 0
        self.assertEqual(snapshot(prepare(raw))["daily"][0]["service"], "alpha")

    def test_missing_versus_zero(self):
        data = prepare([observation(1), observation(3, requests=0, errors=0)])
        absent = snapshot(data, end="2025-01-02")["summary"]
        self.assertIsNone(absent["requests"])
        zero = snapshot(data)
        self.assertEqual(zero["summary"]["requests"], 0)
        self.assertIsNone(zero["summary"]["error_rate"])
        self.assertIsNone(zero["daily"][0]["error_share"])

    def test_prior_calendar_and_exact_thresholds(self):
        raw = [observation(i) for i in range(1, 8)]
        raw.extend([observation(8, errors=6), observation(9, p95_ms=150), observation(10)])
        data = prepare(raw)
        day8 = data["rows"][7]
        self.assertEqual(day8["baseline_error_rate"], .004)
        self.assertTrue(day8["error_signal"])
        self.assertEqual(day8["status"], "watch")
        day9 = snapshot(data, start="2025-01-09", end="2025-01-09")["rows"][0]
        self.assertTrue(day9["latency_signal"])
        self.assertEqual(day9["status"], "investigate")
        raw[-1]["errors"] = 999
        self.assertEqual(prepare(raw)["rows"][8], day9)
        del raw[3]
        self.assertEqual(prepare(raw)["rows"][-1]["status"], "insufficient_data")

    def test_missing_latency_and_zero_reference(self):
        raw = [observation(i, errors=0) for i in range(1, 8)]
        raw.extend([observation(8, errors=2, p95_ms=None), observation(9, errors=0)])
        first, second = prepare(raw)["rows"][-2:]
        self.assertTrue(first["error_signal"])
        self.assertEqual(first["baseline_p95_ms"], 100)
        self.assertIsNone(first["latency_signal"])
        self.assertIsNone(second["baseline_p95_ms"])
        self.assertFalse(second["error_signal"])

    def test_invalid_parameters(self):
        data = prepare([observation(), observation(2)])
        for params in (dict(service="unknown"), dict(start="2025-01-02", end="2025-01-01"),
                       dict(end="2024-12-31"), dict(end="")):
            with self.assertRaises(ValueError):
                snapshot(data, **params)

    def test_source_reconciliation(self):
        path = Path(__file__).resolve().parents[1] / "data/service-usage.json"
        raw = json.loads(path.read_text())
        data = prepare(raw)
        self.assertEqual(data, prepare(raw[::-1]))
        self.assertEqual(len(data["rows"]), 239)
        self.assertEqual(len(data["services"]), 8)
        self.assertEqual(sum(r["p95_ms"] is None for r in data["rows"]), 2)
        self.assertEqual(sum(r["cost_usd"] is None for r in data["rows"]), 1)
        self.assertEqual(snapshot(data, end="2026-10-19")["summary"]["observed"], 7)
        summary = snapshot(data)["summary"]
        self.assertEqual((summary["requests"], summary["errors"]), (1693167, 12884))


if __name__ == "__main__":
    unittest.main()
