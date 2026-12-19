"""Exercise the same JSON upload and filtering path as the browser."""
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
from threading import Thread
import unittest

from analytics import prepare
from app import Handler


def row(day, requests, errors, service="orders"):
    return dict(date=day, service=service, region="south", requests=requests,
                errors=errors, p95_ms=None, cost_usd=1)


class UploadTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.server.data = prepare([row("2024-02-29", 7, 0, "sample")])
        Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def request(self, source=None, query="", status=200, mime="application/json"):
        conn = HTTPConnection(*self.server.server_address, timeout=5)
        try:
            body = source if isinstance(source, bytes) else json.dumps(source).encode()
            conn.request("GET" if source is None else "POST", "/api/usage" + query,
                         None if source is None else body, {"Content-Type": mime})
            response = conn.getresponse()
            result = json.loads(response.read())
            self.assertEqual(response.status, status, result)
            return result
        finally:
            conn.close()

    def test_period_is_weighted_and_distinct_from_snapshot(self):
        report = self.request([row("2025-03-01", 10, 1), row("2025-03-02", 990, 9)])
        self.assertEqual(report["period"]["error_rate"], .01)
        self.assertEqual(report["summary"]["requests"], 990)
        self.assertEqual(report["regions"], ["south"])
        self.assertEqual(self.request()["services"], ["sample"])

    def test_filtered_period_includes_gaps_and_preserves_prior_day(self):
        source = [row("2025-03-01", 10, 1), row("2025-03-03", 20, 0),
                  row("2025-03-04", 30, 2), row("2025-03-04", 99, 8, "other")]
        report = self.request(source, "?service=orders&from=2025-03-02&to=2025-03-04")
        self.assertEqual(report["period"], dict(requests=50, errors=2, error_rate=.04,
                                                 observed=2, expected=3))
        self.assertEqual(report["previous"]["requests"], 20)
        self.assertEqual(report["daily"][0]["error_share"], .2)

    def test_invalid_files_and_dates(self):
        for source in (b"{", [], {}, [row("not-a-day", 0, 1)],
                       [row("0001-01-01", 1, 0), row("9999-12-31", 2, 1)]):
            self.assertIn("error", self.request(source, status=400))
        self.request([], status=415, mime="text/plain")
        self.request([row("2025-01-01", 1, 1)], "?from=2024-01-01", status=400)

    def test_no_observation_in_selected_period(self):
        result = self.request([row("2025-04-01", 9, 1), row("2025-04-03", 3, 0)],
                              "?from=2025-04-02&to=2025-04-02")
        self.assertIsNone(result["period"]["requests"])
        self.assertIsNone(result["period"]["error_rate"])
        self.assertEqual(result["period"]["observed"], 0)

    def test_range_ranking_shares_and_equal_prior_window(self):
        rows = [row(f"2025-03-0{i}", 100, i) for i in range(1, 5)]
        rows += [row("2025-03-03", 50, 10, "billing"), row("2025-03-04", 50, 0, "billing")]
        query = "?from=2025-03-03&to=2025-03-04"
        report = self.request(rows, query)
        self.assertEqual(report["daily"][0]["service"], "orders")
        self.assertEqual(report["period_services"][0]["service"], "billing")
        self.assertEqual(report["prior_period"]["observed"], 2)
        self.assertEqual(report["prior_period"]["expected"], 4)
        filtered = self.request(rows, query + "&service=orders")
        self.assertEqual(filtered["prior_period"]["errors"], 3)
        self.assertEqual(filtered["period_services"][0]["error_share"], 7/17)
        self.assertEqual(filtered["period_services"][0]["traffic_share"], 200/300)

    def test_range_order_and_inclusive_equal_dates(self):
        rows = [row("2025-03-01", 1, 0), row("2025-03-02", 2, 1)]
        self.request(rows, "?from=2025-03-02&to=2025-03-01", status=400)
        report = self.request(rows, "?from=2025-03-02&to=2025-03-02")
        self.assertEqual(report["period"]["requests"], 2)
        self.assertEqual(report["prior_period"]["requests"], 1)

    def test_nonconsecutive_investigations_are_weighted_and_scoped(self):
        rows = [row(f"2025-03-{i:02}", 1000, 0) for i in range(1, 13)]
        # Two separate incidents, each preceded by a Watch day.
        rows[7]["errors"] = rows[10]["errors"] = 100
        rows[8].update(requests=100, errors=10)
        rows[11].update(requests=900, errors=180)
        rows.append(row("2025-03-12", 5000, 50, "other"))
        report = self.request(rows, "?service=orders")
        signals = report["period_services"][0]["signals"]
        self.assertEqual(signals["watch"]["errors"], 200)
        flagged = signals["investigate"]
        self.assertEqual(flagged["observed"], 2)
        self.assertEqual(flagged["requests"], 1000)
        self.assertEqual(flagged["error_rate"], .19)
        self.assertEqual(flagged["error_share"], 190 / 390)
        self.assertEqual(flagged["traffic_share"], 1000 / 11000)
        cropped = self.request(rows, "?service=orders&from=2025-03-10")
        self.assertEqual(cropped["period_services"][0]["signals"]["investigate"]["errors"], 180)

    def test_latency_only_investigation_has_no_error_share_when_zero_errors(self):
        rows = [row(f"2025-03-{i:02}", 100, 0) | {"p95_ms": 100 if i < 8 else 200}
                for i in range(1, 10)]
        flagged = self.request(rows)["period_services"][0]["signals"]["investigate"]
        self.assertEqual(flagged["error_rate"], 0)
        self.assertIsNone(flagged["error_share"])

    def test_day_context_survives_crop_without_changing_selected_metrics(self):
        rows = [row(f"2025-03-{i:02}", 100, i) for i in range(1, 12) if i != 5]
        rows.append(row("2025-03-09", 400, 2, "other"))
        result = self.request(rows, "?service=orders&from=2025-03-10&to=2025-03-10")
        self.assertEqual([r["date"] for r in result["preceding_rows"]],
                         [f"2025-03-{i:02}" for i in (3, 4, 6, 7, 8, 9)])
        self.assertEqual(result["period"]["errors"], 10)
        self.assertEqual(len(result["rows"]), 1)
