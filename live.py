"""Optional intraday readings. Never mix an unfinished day with the daily file."""
from datetime import datetime, timedelta, timezone
import json
from math import isfinite

from analytics import day_totals, number, rate

MAX_AGE = timedelta(minutes=5)


def live_report(path, data, now=None):
    """Read a locally supplied UTC snapshot. An absent feed is a normal state."""
    now = now or datetime.now(timezone.utc)
    try:
        feed = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"state": "disconnected"}
    except (ValueError, OSError):
        return {"state": "invalid"}
    try:
        stamp = feed["updated_at"]
        if not isinstance(stamp, str) or not stamp.endswith("Z"):
            return {"state": "invalid"}
        when = datetime.fromisoformat(stamp[:-1] + "+00:00")
        source = feed["rows"]
        if when > now or not isinstance(source, list) or not source:
            return {"state": "invalid"}
        if now.date() != when.date() or now - when > MAX_AGE:
            return {"state": "stale", "updated_at": stamp}
        if when.date().isoformat() <= data["days"][-1]:
            return {"state": "overlap"}
        seen, rows = set(), []
        for record in source:
            name = record["service"]
            n, e, ms = record["requests"], record["errors"], record.get("p95_ms")
            if (name not in data["services"] or name in seen or
                    type(n) is not int or type(e) is not int or not 0 <= e <= n or
                    (ms is not None and (type(ms) not in (int, float) or
                                         not isfinite(ms) or ms < 0))):
                return {"state": "invalid"}
            seen.add(name)
            row = dict(service=name, requests=n, errors=e, p95_ms=ms)
            row["error_rate"] = number(rate([row]))
            rows.append(row)
    except (KeyError, TypeError, ValueError, OverflowError):
        return {"state": "invalid"}
    rows.sort(key=lambda r: (-r["errors"], r["service"]))
    return dict(state="current", updated_at=stamp, summary=day_totals(rows),
                expected=len(data["services"]), rows=rows)
