"""HTTP plumbing: static files for /web, JSON for /api."""
from __future__ import annotations

import json
import mimetypes
import os
import posixpath
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

from . import api, store

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB_DIR = os.path.join(ROOT, "web")

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")


class Handler(BaseHTTPRequestHandler):
    server_version = "CharlieConsole/1.0"
    protocol_version = "HTTP/1.1"

    # -- helpers -----------------------------------------------------------
    def _send(self, status, body, content_type, extra_headers=None):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        # This is a dev server; never let the browser hold a stale module.
        self.send_header("Cache-Control", "no-store")
        for key, value in (extra_headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_json(self, status, payload):
        self._send(status, json.dumps(payload), "application/json; charset=utf-8")

    def _read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if not length:
            return {}
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except ValueError:
            raise api.ApiError(400, "Request body is not valid JSON")
        if not isinstance(parsed, dict):
            raise api.ApiError(400, "Request body must be a JSON object")
        return parsed

    # -- routing -----------------------------------------------------------
    def _handle(self):
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            self._handle_api(path)
        else:
            self._handle_static(path)

    def _handle_api(self, path):
        try:
            query = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
            for method, pattern, fn in api.COMPILED:
                match = pattern.match(path)
                if not match:
                    continue
                if method != self.command:
                    continue
                state = api.migrate(store.load())
                username = self.headers.get("X-Charlie-User") or "admin"
                user = api.resolve_user(state, username)
                api.authorize(user, fn)
                ctx = {
                    "state": state,
                    "user": user,
                    "body": self._read_body(),
                    "params": match.groupdict(),
                    "query": query,
                }
                outcome = fn(ctx)
                status, payload = outcome if isinstance(outcome, tuple) else (200, outcome)
                self._send_json(status, payload)
                return
            self._send_json(404, {"error": "No route for %s %s" % (self.command, path)})
        except api.ApiError as err:
            self._send_json(err.status, {"error": err.message})
        except Exception as err:  # pragma: no cover - surfaced in the browser
            self.log_error("unhandled: %s", err)
            self._send_json(500, {"error": "%s: %s" % (type(err).__name__, err)})

    def _resolve(self, path):
        """Map a URL path onto a file inside web/, refusing anything outside."""
        if path in ("", "/"):
            path = "/index.html"
        clean = posixpath.normpath(unquote(path)).lstrip("/")
        target = os.path.realpath(os.path.join(WEB_DIR, clean))
        if not target.startswith(os.path.realpath(WEB_DIR) + os.sep):
            return None
        return target

    def _handle_static(self, path):
        target = self._resolve(path)
        if target is None:
            self._send(403, "Forbidden", "text/plain; charset=utf-8")
            return
        if not os.path.isfile(target):
            # Unknown paths fall back to the shell so hash routes survive reload.
            target = os.path.join(WEB_DIR, "index.html")
            if not os.path.isfile(target):
                self._send(404, "web/index.html is missing", "text/plain; charset=utf-8")
                return
        ctype = mimetypes.guess_type(target)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype == "application/json":
            ctype += "; charset=utf-8"
        with open(target, "rb") as handle:
            self._send(200, handle.read(), ctype)

    do_GET = _handle
    do_HEAD = _handle
    do_POST = _handle
    do_PUT = _handle
    do_PATCH = _handle
    do_DELETE = _handle

    def log_message(self, fmt, *args):
        sys.stderr.write("  %s %s\n" % (self.log_date_time_string(), fmt % args))


def serve(host="127.0.0.1", port=8420):
    store.load()  # build data/state.json up front so the first request is quick
    httpd = ThreadingHTTPServer((host, port), Handler)
    url = "http://%s:%d" % (host, port)
    print("\n  Charlie Console  ->  %s" % url)
    print("  data/state.json is the live store; delete it or POST /api/reset to reseed.")
    print("  Ctrl-C to stop.\n")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n  stopped.")
    finally:
        httpd.server_close()
    return url
