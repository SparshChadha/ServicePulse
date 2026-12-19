from datetime import datetime, timedelta, timezone
from pathlib import Path
import json
import tempfile
import unittest

from analytics import prepare, snapshot
from live import live_report


def row(day, service="alpha", requests=100, errors=1):
    return dict(date=f"2026-05-{day:02}", service=service, region="east",
                requests=requests, errors=errors, p95_ms=100, cost_usd=2)


class DailyComparisonTests(unittest.TestCase):
    def test_prior_day_survives_crop_and_preserves_fleet_denominator(self):
        data = prepare([row(1), row(1, "beta"), row(2, errors=3), row(2, "beta")])
        result = snapshot(data, "alpha", "2026-05-02", "2026-05-02")
        self.assertEqual(len(result["series"]), 1)
        self.assertEqual(result["previous"]["date"], "2026-05-01")
        self.assertEqual(result["previous_rates"]["alpha"], .01)
        self.assertEqual(result["fleet"]["errors"], 4)
        self.assertEqual(result["daily"][0]["error_share"], .75)

    def test_first_day_has_no_comparison(self):
        result = snapshot(prepare([row(1)]))
        self.assertIsNone(result["previous"])
        self.assertEqual(result["previous_rates"], {})

    def test_gap_does_not_jump_to_last_reported_day(self):
        data = prepare([row(1), row(3)])
        result = snapshot(data)
        self.assertIsNone(result["previous"]["requests"])
        self.assertEqual(result["previous"]["observed"], 0)
        self.assertIsNone(result["series"][1]["error_rate"])

    def test_fleet_baseline_requires_complete_service_coverage(self):
        source = [row(d) for d in range(1, 9)]
        source.extend(row(d, "beta", 900, 19) for d in range(1, 9))
        complete = snapshot(prepare(source))["series"][-1]
        self.assertEqual(complete["baseline_error_rate"], .02)
        source.pop(-2)
        data = prepare(source)
        result = snapshot(data)
        self.assertEqual(result["previous"]["observed"], 1)
        self.assertEqual(result["previous"]["expected"], 2)
        self.assertIsNone(result["series"][-1]["baseline_error_rate"])
        self.assertEqual(snapshot(data, "alpha")["series"][-1]["baseline_error_rate"], .01)

    def test_original_latest_and_comparison(self):
        raw = Path(__file__).resolve().parents[1] / "data/service-usage.json"
        data = prepare(json.loads(raw.read_text(encoding="utf-8")))
        report = snapshot(data)
        self.assertEqual(report["previous"]["requests"], 1751401)
        self.assertEqual(report["previous"]["errors"], 12106)
        self.assertAlmostEqual(report["summary"]["error_rate"] -
                               report["previous"]["error_rate"], .000697, places=5)
        search = snapshot(data, "search")["series"][-1]
        self.assertEqual(search["prior_requests"], 1522465)
        self.assertEqual(search["prior_errors"], 35239)


class LiveFeedTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.file = Path(folder.name) / "live.json"
        self.data = prepare([row(1), row(1, "beta")])
        self.now = datetime(2026, 5, 2, 9, tzinfo=timezone.utc)
        self.reading = dict(service="alpha", requests=300, errors=6, p95_ms=102)

    def get(self, rows, now=None, **time_delta):
        now = now or self.now
        stamp = (now + timedelta(**time_delta)).strftime("%Y-%m-%dT%H:%M:%SZ")
        self.file.write_text(json.dumps({"updated_at": stamp, "rows": rows}))
        return live_report(self.file, self.data, now)

    def test_disconnected_and_broken_feed(self):
        self.assertEqual(live_report(self.file, self.data)["state"], "disconnected")
        self.file.write_text("{")
        self.assertEqual(live_report(self.file, self.data)["state"], "invalid")

    def test_live_counts_are_separate(self):
        report = self.get([self.reading], minutes=-1)
        self.assertEqual(report["state"], "current")
        self.assertEqual(report["summary"]["error_rate"], .02)
        self.assertEqual((report["summary"]["observed"], report["expected"]), (1, 2))
        self.assertEqual(snapshot(self.data)["summary"]["requests"], 200)
        self.assertNotIn("status", report["rows"][0])

    def test_stale_future_or_overlapping(self):
        self.assertEqual(self.get([self.reading], seconds=-301)["state"], "stale")
        self.assertEqual(self.get([self.reading], minutes=1)["state"], "invalid")
        self.assertEqual(self.get([self.reading], now=self.now.replace(day=1))["state"], "overlap")
        midnight = self.now.replace(hour=0)
        self.assertEqual(self.get([self.reading], now=midnight, seconds=-2)["state"], "stale")

    def test_reject_duplicate_unknown_and_impossible_readings(self):
        for rows in ([self.reading, self.reading], [self.reading | {"service": "other"}],
                     [self.reading | {"errors": 301}], [self.reading | {"p95_ms": -1}]):
            with self.subTest(rows=rows):
                self.assertEqual(self.get(rows)["state"], "invalid")
