"""Run with a clean interpreter after installing the wheel, outside unittest discovery."""

import json
import subprocess
import sys
from contextlib import closing
from http.client import HTTPConnection
from importlib.metadata import version
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit


def check():
    cli = Path(sys.executable).with_name("alibi.exe" if sys.platform == "win32" else "alibi")
    with TemporaryDirectory() as root:

        def run(*args):
            return subprocess.check_output([str(cli), *args], cwd=root, text=True).strip()

        assert run("--version") == "alibi " + version("alibi-forensics")
        run("init")
        try:
            run("example")
            url = urlsplit(run("ui", "--no-open"))
            assert url.hostname == "127.0.0.1"
            assert run("replay", "--no-open", "last") == url.geturl() + "#run/1"
            for path in (
                "/",
                "/live.js",
                "/live.css",
                "/demo/icons.js",
                "/demo/alibi.wasm",
                "/api/runs/1",
            ):
                with closing(HTTPConnection(url.hostname, url.port, timeout=10)) as connection:
                    connection.request("GET", path)
                    response = connection.getresponse()
                    body = response.read()
                    assert response.status == 200 and body, path
                    if path.endswith(".wasm"):
                        assert body.startswith(b"\x00asm")
                    if path == "/api/runs/1":
                        trace = json.loads(body)
                        assert trace["run"]["code"] == 0
                        assert any(
                            e["data"].get("error") == "TimeoutError" for e in trace["events"]
                        )
            print(run("investigate", "last"))
        finally:
            run("stop")


if __name__ == "__main__":
    check()
