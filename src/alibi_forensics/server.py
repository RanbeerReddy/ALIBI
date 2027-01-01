"""One loopback-only dashboard per project. No uploads or arbitrary file routes."""

import json
import os
import secrets
import subprocess
import sys
import time
from contextlib import closing
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from . import store

BASE = Path(__file__).resolve().parent
UI_ROOT = BASE / "ui"
# Wheels package web/ as demo/. An editable install uses the checkout directly.
DEMO_ROOT = BASE / "demo" if (BASE / "demo").is_dir() else BASE.parents[1] / "web"
ASSETS = {
    "index.html": "text/html; charset=utf-8",
    "live.css": "text/css",
    "live.js": "text/javascript",
}
DEMO = {
    "index.html": ASSETS["index.html"],
    "mark.svg": "image/svg+xml",
    "style.css": "text/css",
    "alibi.wasm": "application/wasm",
    **{name + ".js": "text/javascript" for name in ("trace", "app", "inspector", "stage", "icons")},
}
HOST = "127.0.0.1"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, status, data, mime="application/json"):
        if not isinstance(data, bytes):
            data = json.dumps(data, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
        )
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def local(self):
        return self.headers.get("Host") == f"{HOST}:{self.server.server_port}"

    def do_POST(self):
        if (
            not self.local()
            or self.headers.get("X-Alibi-Key") != self.server.key
            or self.path != "/stop"
        ):
            return self.respond(403, {})
        self.respond(200, {})
        self.server.shutdown()

    def do_GET(self):
        if not self.local():
            return self.respond(403, {})
        url = urlsplit(self.path)
        path = url.path
        if path == "/health":
            return self.respond(200, {"ok": self.headers.get("X-Alibi-Key") == self.server.key})
        if path == "/provider":
            return self.respond(200, {"enabled": False, "model": "", "host": ""})
        if path.startswith("/api/"):
            try:
                with closing(store.connect(self.server.root)) as db:
                    if path == "/api/runs":
                        return self.respond(
                            200, {"project": self.server.root.name, "runs": store.recent(db)}
                        )
                    if path.startswith("/api/runs/"):
                        run = int(path.removeprefix("/api/runs/"))
                        after = int(parse_qs(url.query).get("after", ["0"])[0])
                        trace = store.read(db, run, after)
                        return self.respond(200, trace | {"format": "alibi-python/1"})
            except (ValueError, OverflowError):
                return self.respond(404, {"error": "Run unavailable"})
        if path == "/alibi.wasm":
            path = "/demo/alibi.wasm"
        demo = path.startswith("/demo/")
        name = path[6:] if demo else path[1:]
        name = name or "index.html"
        mime = (DEMO if demo else ASSETS).get(name)
        if mime:
            file = (DEMO_ROOT if demo else UI_ROOT) / name
            return self.respond(200, file.read_bytes(), mime)
        self.respond(404, {})


def endpoint(root):
    return root / ".alibi" / "server.json"


def dashboard(root, *, stop=False):
    try:
        info = json.loads(endpoint(root).read_text(encoding="utf-8"))
        port = int(info["port"])
        with closing(HTTPConnection(HOST, port, timeout=1)) as conn:
            conn.request(
                "POST" if stop else "GET",
                "/stop" if stop else "/health",
                headers={"X-Alibi-Key": info["key"]},
            )
            result = conn.getresponse()
            if result.status == 200 and (stop or json.load(result).get("ok")):
                return f"http://{HOST}:{port}"
    except (OSError, ValueError, KeyError, OverflowError):
        pass
    return None


def ensure(root):
    if url := dashboard(root):
        return url
    flags = (
        {"creationflags": subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP}
        if os.name == "nt"
        else {"start_new_session": True}
    )
    child = subprocess.Popen(
        [sys.executable, "-m", "alibi_forensics.server", str(root)],
        # A detached server must not keep the project directory locked on Windows.
        cwd=BASE.parent,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        **flags,
    )
    for _ in range(100):
        time.sleep(0.05)
        if url := dashboard(root):
            return url
        if child.poll() is not None:
            break
    raise RuntimeError("Dashboard did not start. Try 'alibi ui --foreground' for diagnostics.")


def serve(root):
    try:
        port = json.loads(endpoint(root).read_text())["port"]
        server = ThreadingHTTPServer((HOST, int(port)), Handler)
    except (KeyError, OSError, ValueError, OverflowError):
        server = ThreadingHTTPServer((HOST, 0), Handler)
    with server:
        server.root = root
        server.key = secrets.token_hex(24)
        info = {"port": server.server_port, "key": server.key}
        file = endpoint(root)
        tmp = file.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(info), encoding="utf-8")
        tmp.replace(file)
        print(f"ALIBI   http://{HOST}:{server.server_port}", flush=True)
        server.serve_forever(poll_interval=0.15)


if __name__ == "__main__":
    serve(Path(sys.argv[1]))
