# ServicePulse

A usage report for an operations lead. Choose a JSON file or the included sample. The report opens on the full recorded range and points to the service worth investigating first.

## Run locally

From the repository root with Python 3.10 or newer, run:

```sh
python3 app.py
```

Open [127.0.0.1:8000](http://127.0.0.1:8000/). Stop with Ctrl+C. The app needs no packages, build step, login or external network services. The built-in HTTP server is for a local demo.

## Run the tests

```sh
make test
```

Without Make, run `python3 -m unittest discover -s tests -v`. Both commands run the same suite. No running app is required: HTTP tests start their own temporary local server.

## Open your own data

Choose or drop a UTF-8 `.json` file containing an array of daily observations. For example:

```json
[{"date":"2025-03-01","service":"orders-api","region":"west","requests":12000,"errors":24,"p95_ms":135,"cost_usd":4.50}]
```

Use ISO dates, service slugs (letters, digits and hyphens), one region per service, and integer counts with `0 ≤ errors ≤ requests`. Latency and cost are optional. Invalid observations and fields are listed in Data quality. Limits: 2 MiB, 10,000 rows, 3,660 calendar days and 20,000 service-day slots.

For uploads the tab sends the file to local `POST /api/usage` as `application/json` with each filter change. The server processes it in memory without writing it to disk or replacing the sample. Change dataset or reload to choose again. The optional live source belongs to the sample only.

Choose the entire dataset, trailing 7/14/30 days ending on the selected To date, or custom inclusive bounds. Presets stop at the earliest available date. From cannot exceed To; equal dates show one day. Headline cards, shares, rankings and findings cover the selected period. Daily signals are counted within that range, not recalculated from period averages.

Select an investigation or watch count to open a full page with every matching date, including nonconsecutive days. The weighted rate divides their combined errors by their combined requests. Shares compare those dates with the same service over the full selection, not the fleet. These are recorded errors, not errors attributable to an incident. Each row shows daily metrics, triggers and prior seven-day references. Switch the bar metric to compare days. P95 is shown per day only. Back returns to the filtered overview without reloading the file.

Select any flagged row to compare that date with the previous calendar day. The four inline charts show seven days of context plus the selected date. This context can include unflagged dates and dates before the selected range; it never changes the range totals. Missing readings appear as dashes.

## Try it

1. Select **Use sample dataset**. Choose **Last 7 days** to see 10,454,127 requests and 62,655 errors. Set both dates to Oct 30 for a one-day report.
2. Reset and choose **Inspect Search**, then switch the chart to **P95 latency**. Set From to Oct 21 and To to Oct 22. Daily values show the first warning becoming a persistent signal.
3. Open **Metric guide** or select a headline number to see its calculation. **Daily values** gives exact counts alongside the chart.
4. Reset the filters and set both dates to Oct 19. Only seven services reported. Select Web Gateway to see a missing observation. The previous day never substitutes for a missing record.

## How it works

`app.py` serves the page and `GET /api/usage`. The optional parameters `service`, `from` and `to` select a canonical service and an inclusive date range. Try [/api/usage?service=search&to=2026-10-22](http://127.0.0.1:8000/api/usage?service=search&to=2026-10-22). Unknown services and invalid dates return HTTP 400.

`analytics.py` cleans and annotates the sample at startup or an upload per request. It computes comparisons before cropping the visible history. `summary` describes the end date; `period` covers the selected range. `static/app.js` displays the response, draws the charts and formats values.

- **Requests and errors** count recorded service activity. A user action can produce several requests. Error rate is total errors divided by total requests. Shares always use all reporting services for the day, including in a filtered view.
- **Changes** compare with the immediately preceding window of equal length, only when both windows have complete coverage. Counts use relative change when the prior count is positive. Rate changes use percentage points (pp). Partial fleet days are visible in the values table and left as gaps in the trend.
- **P95** describes the time within which about 95% of requests finished. Each service is measured against its own prior mean of daily P95s. The input cannot yield a pooled percentile.
- **Signals** use the preceding seven calendar days, excluding the day being assessed. The error check requires at least 1.5 times the prior weighted rate and an increase of at least 0.2 pp. The latency check requires at least 1.5 times a positive prior daily P95 mean. Each check requires complete data for its own metric.
- **Watch** means either rule triggered. **Investigate** means there were triggers on consecutive days. A missing day breaks the streak. No signal requires both checks to be available. The lead observation prioritizes Investigate, then Watch, then error count. The table sorts by errors.

## Data decisions

The original `data/service-usage.json` is unchanged. One exact duplicate and one conflicting mixed-case alias were excluded from 241 rows. For the Oct 19 payment collision, I preferred the recurring lowercase spelling. The alias may be mislabelled, but its identity is uncertain. I left the missing gateway slot empty. The result covers 239 of 240 expected service-days.

Two missing latency measurements and one unverified negative cost remain null. Valid traffic is retained. Zero requests give an undefined rate. The file has one region per service. If a service spans multiple regions, the loader stops because merging those P95 values would require additional evidence.

## Optional live input

The supplied extract ends on Oct 30, 2026. **Live feed** checks a separate local source. With no source it reports that it is disconnected. There is no generated activity.

A producer can replace the ignored file `data/live.json` atomically. Supply an object with `updated_at` (a UTC timestamp ending in `Z`) and `rows`, an array of distinct known services. Each row contains `service`, integer `requests` and `errors` since UTC midnight, and optional `p95_ms` over the same interval. See `tests/test_daily.py` for isolated examples.

`GET /api/live` reads this file on demand. The panel refreshes every minute while open. It accepts current-day readings up to five minutes old, strictly after the daily archive. It rejects future timestamps, duplicate or unknown names, and impossible counts. A partial day never enters daily alerts or day-over-day comparisons. An external producer is required for real readings.

## Verification and trade-offs

The tests cover uploads, period totals, weighted rates, conflicts, exact thresholds, missing dates, date cropping, original totals and live input validation. Chrome checks covered file selection, drag-and-drop, range presets, switching datasets, desktop, tablet and phone widths, keyboard navigation, touch scrubbing, date changes, missing readings, dialogs and disconnected live input. Phone and touch tests used emulation, not a physical device.

The main limitation is baseline drift. After a prolonged degradation, a rolling week can absorb the incident. I would keep a pre-incident reference visible until recovery and validate the triggers against labelled incidents with the operations team.

The original build and final browser QA used Grok Build. The supplied revision credits Codex for the comparison view, metric explanations, optional live reader and additional tests. The final pass fixed chart interaction, keyboard navigation and incomplete-report wording.
