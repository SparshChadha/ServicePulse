"""Daily service observations, calendar-based signals and snapshot queries."""
from collections import defaultdict
from datetime import date, timedelta
from fractions import Fraction
from math import isfinite
import re

DAY = timedelta(days=1)
WINDOW = 7
MULTIPLIER = Fraction(3, 2)
RATE_FLOOR = Fraction(2, 1000)
FIELDS = ("date", "service", "region", "requests", "errors", "p95_ms", "cost_usd")


def calendar(first, last):
    start = date.fromisoformat(first)
    return [(start + i * DAY).isoformat()
            for i in range((date.fromisoformat(last) - start).days + 1)]


def valid_day(value):
    try:
        return date.fromisoformat(value).isoformat() == value
    except (TypeError, ValueError):
        return False


def clean(source):
    groups = defaultdict(list)
    issues = []
    seen = set()
    for item in source:
        if not isinstance(item, dict):
            issues.append("Excluded non-object observation.")
            continue
        row = {k: item.get(k) for k in FIELDS}
        day, name, region = row["date"], row["service"], row["region"]
        label = f"{day} · {name}"
        if not (valid_day(day) and isinstance(name, str) and
                re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", name.strip().lower()) and
                isinstance(region, str) and 0 < len(region.strip()) <= 64):
            issues.append(f"{label}: invalid date, service or region; excluded.")
            continue
        n, e = row["requests"], row["errors"]
        if type(n) is not int or type(e) is not int or not 0 <= e <= n:
            issues.append(f"{label}: invalid request/error counts; excluded.")
            continue
        # Compare raw values before replacing invalid measurements with null.
        key = tuple(repr(v) if type(v) not in (int, float) else v for v in row.values())
        if key in seen:
            issues.append(f"{label}: removed exact duplicate.")
            continue
        seen.add(key)
        groups[day, name.strip().lower(), region.strip()].append(row)

    accepted = []
    for (day, service, region), group in sorted(groups.items()):
        label = f"{day} · {service}"
        canonical = [r for r in group if r["service"] == service]
        if len(group) > 1:
            if len(canonical) != 1:
                issues.append(f"{label}: unresolved conflict; quarantined all {len(group)} rows.")
                continue
            for alias in group:
                if alias["service"] != service:
                    issues.append(f"{label}: kept canonical spelling; quarantined conflicting {alias['service']}.")
        row = (canonical or group)[0]
        if row["service"] != service:
            issues.append(f"{label}: normalized {row['service']}.")
        row.update(service=service, region=region)
        for field in ("p95_ms", "cost_usd"):
            value = row[field]
            if type(value) not in (float, int) or not 0 <= value <= 2**53-1 or not isfinite(value):
                reason = "negative, unverified" if type(value) in (float, int) and value < 0 else "missing or invalid"
                issues.append(f"{label}: {field} {reason}; kept other metrics.")
                row[field] = None
        accepted.append(row)
    return accepted, sorted(issues)


def rate(rows):
    volume = sum(r["requests"] for r in rows)
    return Fraction(sum(r["errors"] for r in rows), volume) if volume else None


def number(value):
    return None if value is None else float(value)


def annotate(row, prior, yesterday_flag):
    current = rate([row])
    baseline = latency = error_signal = latency_signal = None
    if len(prior) == WINDOW and all(prior):
        baseline = rate(prior)
        if current is not None and baseline is not None:
            error_signal = current >= max(MULTIPLIER * baseline, baseline + RATE_FLOOR)
        if all(r["p95_ms"] is not None for r in prior):
            latency = sum(Fraction(str(r["p95_ms"])) for r in prior) / WINDOW
            if latency > 0 and row["p95_ms"] is not None:
                latency_signal = Fraction(str(row["p95_ms"])) >= MULTIPLIER * latency
    flagged = True in (error_signal, latency_signal)
    if flagged:
        status = "investigate" if yesterday_flag else "watch"
    else:
        status = "insufficient_data" if None in (error_signal, latency_signal) else "no_signal"
    row.update(error_rate=number(current), baseline_error_rate=number(baseline),
               baseline_p95_ms=number(latency), error_signal=error_signal,
               latency_signal=latency_signal, status=status)
    return flagged


def prepare(source):
    if not isinstance(source, list) or not source:
        raise ValueError("Expected a non-empty JSON array of daily service records.")
    if len(source) > 10000:
        raise ValueError("Use at most 10,000 input rows.")
    rows, issues = clean(source)
    if not rows:
        raise ValueError("No usable observations. Check dates, service names, regions and counts.")
    services = sorted({r["service"] for r in rows})
    span = (date.fromisoformat(rows[-1]["date"]) - date.fromisoformat(rows[0]["date"])).days + 1
    if span > 3660 or span * len(services) > 20000:
        raise ValueError("Use at most 3,660 days and 20,000 service-day slots.")
    if sum(r["requests"] for r in rows) > 2**53-1:
        raise ValueError("Request totals exceed the browser's exact integer range.")
    days = calendar(rows[0]["date"], rows[-1]["date"])
    index = {(r["date"], r["service"]): r for r in rows}
    for service in services:
        if len({r["region"] for r in rows if r["service"] == service}) != 1:
            raise ValueError(f"Multiple regions for {service}; cannot pool daily P95")
        history = []
        flagged = False
        for day in days:
            row = index.get((day, service))
            if row is None:
                issues.append(f"{day} · {service}: no observation; left a gap.")
                flagged = False
            else:
                flagged = annotate(row, history[-WINDOW:], flagged)
            history.append(row)
    fleets = defaultdict(list)
    for row in rows:
        fleets[row["date"]].append(row)
    for fleet in fleets.values():
        for metric, share in (("requests", "traffic_share"), ("errors", "error_share")):
            total = sum(r[metric] for r in fleet)
            for r in fleet:
                r[share] = r[metric] / total if total else None
    return dict(rows=rows, services=services, days=days, issues=sorted(issues),
                regions=sorted({r["region"] for r in rows}))


def day_totals(rows):
    """A missing day and a reported zero are different observations."""
    return {
        "requests": sum(r["requests"] for r in rows) if rows else None,
        "errors": sum(r["errors"] for r in rows) if rows else None,
        "error_rate": number(rate(rows)),
        "observed": len(rows),
    }


def comparison_series(rows, services, days, service):
    """Build before cropping. Gaps break baselines and cross-day comparisons."""
    by_date = defaultdict(list)
    for row in rows:
        if not service or row["service"] == service:
            by_date[row["date"]].append(row)
    expected = 1 if service else len(services)
    points = []
    for day in days:
        group = by_date[day]
        point = dict(date=day, **day_totals(group), expected=expected,
                     p95_ms=None, baseline_p95_ms=None, baseline_error_rate=None)
        history = points[-WINDOW:]
        if service and group:
            for k in ("p95_ms", "baseline_p95_ms", "baseline_error_rate", "status"):
                point[k] = group[0][k]
        if len(history) == WINDOW and all(h["observed"] == expected for h in history):
            prior = [r for h in history for r in by_date[h["date"]]]
            point["prior_requests"] = sum(r["requests"] for r in prior)
            point["prior_errors"] = sum(r["errors"] for r in prior)
            if not service and len(group) == expected:
                point["baseline_error_rate"] = number(rate(prior))
        points.append(point)
    return points, by_date


def signal_totals(rows, service_totals, status):
    """Only dates with the exact daily verdict, even if they are nonconsecutive."""
    flagged = [row for row in rows if row["status"] == status]
    totals = day_totals(flagged)
    for key, share in (("requests", "traffic_share"), ("errors", "error_share")):
        denominator = service_totals[key]
        totals[share] = totals[key] / denominator if flagged and denominator else None
    return totals


def range_report(data, service, first, last):
    """Aggregate only selected days. Shares always use the same dates fleet-wide."""
    days = data["days"]
    length = last - first + 1
    names = [service] if service else data["services"]
    groups = defaultdict(list)
    current, previous = [], []
    for row in data["rows"]:
        if days[first] <= row["date"] <= days[last]:
            current.append(row)
            groups[row["service"]].append(row)
        elif first >= length and days[first-length] <= row["date"] < days[first]:
            if not service or row["service"] == service:
                previous.append(row)
    fleet = day_totals(current)
    fleet["expected"] = length * len(data["services"])
    totals = day_totals(groups[service] if service else current)
    totals["expected"] = length * len(names)
    prior = None
    if first >= length:
        prior = dict(day_totals(previous), expected=totals["expected"],
                     start=days[first-length], end=days[first-1])
    ranked = []
    for name in names:
        rows = groups[name]
        item = dict(day_totals(rows), service=name, expected=length)
        for key, share in (("requests", "traffic_share"), ("errors", "error_share")):
            item[share] = item[key] / fleet[key] if rows and fleet[key] else None
        for status in ("watch", "investigate", "insufficient_data"):
            item[status] = sum(r["status"] == status for r in rows)
        item["signals"] = {status: signal_totals(rows, item, status)
                           for status in ("watch", "investigate") if item[status]}
        ranked.append(item)
    ranked.sort(key=lambda r: (r["errors"] is None, -(r["errors"] or 0), r["service"]))
    return dict(period=totals, prior_period=prior, period_fleet=fleet, period_services=ranked)


def snapshot(data, service=None, start=None, end=None):
    days = data["days"]
    if service is not None and service not in data["services"]:
        raise ValueError("Unknown service. Select a service from the list.")
    start = days[0] if start is None else start
    end = days[-1] if end is None else end
    if start not in days or end not in days or start > end:
        raise ValueError(f"Use ordered YYYY-MM-DD dates between {days[0]} and {days[-1]}.")
    visible = [r for r in data["rows"] if start <= r["date"] <= end
               and (service is None or r["service"] == service)]
    today = sorted((r for r in visible if r["date"] == end),
                   key=lambda r: (-r["errors"], r["service"]))
    series, by_day = comparison_series(data["rows"], data["services"], days, service)
    pos = days.index(end)
    previous = series[pos - 1] if pos else None
    yesterday = by_day[previous["date"]] if previous else []
    first = days.index(start)
    report = range_report(data, service, first, pos)
    # Keep drill-down context outside the selected rows and all period totals.
    preceding = [row for day in days[max(0, first - WINDOW):first] for row in by_day[day]]
    summary = day_totals(today)
    summary.update(expected=series[pos]["expected"],
                   investigate=sum(r["status"] == "investigate" for r in today),
                   watch=sum(r["status"] == "watch" for r in today),
                   evaluated=sum(r["status"] != "insufficient_data" for r in today))
    return dict(as_of=end, services=data["services"], regions=data["regions"],
                summary=summary, **report, rows=visible,
                daily=today, calendar=calendar(start, end), first=days[0], last=days[-1],
                series=series[first:pos+1], previous=previous, preceding_rows=preceding,
                previous_rates={r["service"]: r["error_rate"] for r in yesterday},
                fleet=day_totals([r for r in data["rows"] if r["date"] == end]),
                dataset_issues=data["issues"], dataset_count=len(data["rows"]),
                expected_count=len(days) * len(data["services"]))
