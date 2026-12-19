"""Local demo server: python3 app.py"""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from analytics import prepare, snapshot
from live import live_report

ROOT = Path(__file__).resolve().parent
MAX_UPLOAD = 2 * 1024 * 1024
ASSETS = {
    "/": ("index.html", "text/html"),
    "/styles.css": ("styles.css", "text/css"),
    "/app.js": ("app.js", "text/javascript"),
}


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, body, mime="application/json"):
        if mime == "application/json":
            body = json.dumps(body, allow_nan=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def usage(self, url, dataset):
        query = parse_qs(url.query, keep_blank_values=True)
        if query.keys() - {"service", "from", "to"} or any(len(v) != 1 for v in query.values()):
            self.respond(400, {"error": "Use only service, from and to, once each."})
            return
        params = {k: v[0] for k, v in query.items()}
        try:
            result = snapshot(dataset, params.get("service"), params.get("from"), params.get("to"))
        except ValueError as exc:
            self.respond(400, {"error": str(exc)})
        else:
            self.respond(200, result)

    def do_POST(self):
        url = urlsplit(self.path)
        if url.path != "/api/usage":
            return self.respond(404, {"error": "Not found"})
        if self.headers.get_content_type() != "application/json":
            return self.respond(415, {"error": "Send a JSON file as application/json."})
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0:
            return self.respond(400, {"error": "The file is empty."})
        if length > MAX_UPLOAD:
            return self.respond(413, {"error": "Choose a JSON file up to 2 MiB."})
        try:
            source = json.loads(self.rfile.read(length).decode("utf-8-sig"))
        except (ValueError, RecursionError):
            return self.respond(400, {"error": "Invalid JSON. Choose a UTF-8 JSON array."})
        try:
            dataset = prepare(source)
        except ValueError as exc:
            return self.respond(400, {"error": str(exc)})
        # Request-scoped data: tabs never overwrite one another or the sample.
        self.usage(url, dataset)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path in ASSETS:
            filename, mime = ASSETS[url.path]
            self.respond(200, (ROOT / "static" / filename).read_bytes(), mime)
        elif url.path == "/api/live":
            self.respond(200, live_report(ROOT / "data/live.json", self.server.data))
        elif url.path == "/api/usage":
            self.usage(url, self.server.data)
        else:
            self.respond(404, {"error": "Not found"})


if __name__ == "__main__":
    data = prepare(json.loads((ROOT / "data/service-usage.json").read_text(encoding="utf8")))
    with ThreadingHTTPServer(("127.0.0.1", 8000), Handler) as server:
        server.data = data
        print("ServicePulse: http://127.0.0.1:8000/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
