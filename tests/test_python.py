"""Black-box CLI tests. No API keys, network or framework dependencies."""

import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory


class Project(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.cli("init")

    def cli(self, *args, code=0):
        env = dict(os.environ, PYTHONPATH=str(Path(__file__).resolve().parents[1] / "src"))
        result = subprocess.run(
            [sys.executable, "-m", "alibi_forensics", *args],
            cwd=self.root,
            env=env,
            check=False,
            text=True,
            capture_output=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, code, result.stdout + result.stderr)
        return result.stdout

    def script(self, body, *options, code=0):
        (self.root / "entry.py").write_text(body, encoding="utf-8")
        output = self.cli("run", "--no-ui", *options, "--", "python", "entry.py", "arg", code=code)
        self.cli("export", "-o", "trace.json")
        raw = (self.root / "trace.json").read_text(encoding="utf-8")
        return output, json.loads(raw)["events"]

    def test_conflicting_display_flags_do_not_execute(self):
        self.cli("run", "--open", "--no-ui", "--", "python", "not-run.py", code=2)
        self.cli("runs", code=1)

    def test_doctor_finds_parent_config(self):
        (self.root / "alibi.toml").write_text("capture = true", encoding="utf-8")
        self.root = self.root / "src"
        self.root.mkdir()
        output = self.cli("doctor")
        self.assertIn(str(self.root.parent / "alibi.toml"), output)
        self.assertIn("payloads enabled", output)
        self.assertFalse((self.root / ".alibi").exists())

    def test_terminal_labels_cannot_inject_lines_or_escapes(self):
        self.script("pass", "--name", "one\nextra\x1b[2J")
        output = self.cli("runs")
        self.assertEqual(len(output.splitlines()), 1)
        self.assertNotIn("\x1b", output)

    def test_invalid_replay_does_not_start_a_dashboard(self):
        for value in ("0", "-2", "12", "latest", str(2**64)):
            self.cli("replay", value, code=1)
        self.assertFalse((self.root / ".alibi" / "server.json").exists())

    def test_broken_error_formatter_preserves_trace(self):
        _, events = self.script(
            """
from alibi_forensics import tool
class BrokenError(Exception):
    def __str__(self):
        raise RuntimeError("bad formatter")
@tool
def fetch():
    raise BrokenError()
try:
    fetch()
except BrokenError:
    pass
""",
            "--capture",
        )
        failure = next(e["data"] for e in events if e["kind"] == "error")
        self.assertEqual(failure["error"], "BrokenError")
        self.assertEqual(failure["frames"][-1]["function"], "fetch")
        self.assertEqual(failure["message"], "[message unavailable]")

    def test_redacts_connection_strings_and_tokens_in_text(self):
        _, events = self.script(
            """
from alibi_forensics import event
event("test", message="postgresql://reader:example-pass@db.local/test ghp_abcdefghijklmno")
""",
            "--capture",
        )
        raw = json.dumps(events)
        self.assertIn("db.local/test", raw)
        self.assertNotIn("example-pass", raw)
        self.assertNotIn("abcdefghijklmno", raw)

    def test_metadata_export_preserves_original(self):
        self.script(
            """
from alibi_forensics import event
event("annotation", detail="private detail")
raise ValueError("private message")
""",
            "--capture",
            code=1,
        )
        self.cli("export", "--metadata-only", "-o", "share.json")
        raw = (self.root / "share.json").read_text(encoding="utf-8")
        self.assertNotIn("private", raw)
        self.assertIn("ValueError", raw)
        self.assertEqual(json.loads(raw)["run"]["capture"], 0)
        self.cli("export", "-o", "original.json")
        self.assertIn("private detail", (self.root / "original.json").read_text())
        self.cli("import", "share.json")

    def test_json_reports_omit_exception_messages(self):
        self.assertEqual(json.loads(self.cli("runs", "--json")), [])
        self.script('raise ValueError("private context")', "--capture", code=1)
        runs = json.loads(self.cli("runs", "--errors", "--json"))
        self.assertEqual(runs[0]["code"], 1)
        raw = self.cli("investigate", "--json")
        self.assertNotIn("private context", raw)
        report = json.loads(raw)
        self.assertEqual(report["first_failure"]["error"], "ValueError")
        self.assertEqual(report["id"], runs[0]["id"])

    def test_filter_history_includes_recovered_errors(self):
        self.script(
            """
from alibi_forensics import tool
@tool
def fetch():
    raise TimeoutError()
try:
    fetch()
except TimeoutError:
    pass
""",
            "--name",
            "recovered",
        )
        (self.root / "entry.py").write_text("pass", encoding="utf-8")
        self.cli("run", "--no-ui", "--", "entry.py")
        self.assertNotIn("recovered", self.cli("runs", "--limit", "1"))
        self.assertIn("recovered", self.cli("runs", "--errors", "--limit", "1"))
        self.cli("runs", "--limit", "0", code=1)

    def test_healthy_example_is_headless(self):
        output = self.cli("example", "--healthy", "--no-ui")
        self.assertIn("Ready to ship", output)
        self.assertIn("0 error events", output)
        self.assertFalse((self.root / ".alibi" / "server.json").exists())

    def test_no_capture_overrides_project(self):
        (self.root / "alibi.toml").write_text("capture = true", encoding="utf-8")
        output, events = self.script(
            """
from alibi_forensics import event
event("context", content="for-this-run-only")
""",
            "--no-capture",
        )
        self.assertIn("metadata only", output)
        self.assertNotIn("for-this-run-only", json.dumps(events))

    def test_async_parentage_fallback_and_privacy(self):
        output, events = self.script("""
import asyncio,sys
from alibi_forensics import agent,tool,event
@tool
async def lookup(key):
    await asyncio.sleep(0.005)
    if key==2:raise LookupError("sensitive")
    return "sensitive"

@agent
async def worker(key):
    try:return await lookup(key)
    except LookupError:event("fallback")

async def main():
    assert sys.argv[1:]==["arg"]
    assert await asyncio.gather(worker(1),worker(2))==["sensitive",None]
asyncio.run(main())
""")
        self.assertNotIn("sensitive", json.dumps(events))
        self.assertIn("LookupError", output)
        starts = {e["span"]: e for e in events if e["kind"] == "start"}
        tools = [e for e in starts.values() if e["role"] == "tool"]
        self.assertEqual(len({e["parent"] for e in tools}), 2)
        self.assertTrue(all(starts[e["parent"]]["name"] == "worker" for e in tools))
        error = next(e for e in events if e["kind"] == "error")
        self.assertEqual(error["data"]["frames"][-1]["file"], "entry.py")
        self.assertIn("exit 0", self.cli("runs"))

    def test_redaction_and_import(self):
        _, events = self.script(
            """
from alibi_forensics import tool
@tool
def fetch(api_key):
    return {"nested":{"password":"never-log"},"result":42}
assert fetch("never-log")["result"]==42
""",
            "--capture",
        )
        self.assertNotIn("never-log", json.dumps(events))
        self.assertIn("redacted", json.dumps(events))
        self.assertEqual(events[-2]["data"]["value"]["result"], 42)
        self.cli("import", "trace.json")
        self.cli("export", "2", "-o", "copy.json")
        copy = json.loads((self.root / "copy.json").read_text())
        self.assertEqual(copy["run"]["source"], "import")
        original = json.loads((self.root / "trace.json").read_text())["run"]
        self.assertEqual(copy["run"]["started"], original["started"])
        self.assertEqual(copy["run"]["ended"], original["ended"])
        self.assertEqual([e["kind"] for e in copy["events"]], [e["kind"] for e in events])
        self.cli("export", "2", "-o", "copy.json", code=1)

    def test_failure_and_return_code(self):
        self.script("raise SystemExit(7)", code=7)
        self.assertIn("Exit 7", self.cli("investigate", "last"))

    def test_module_entry_and_checkout_assets(self):
        (self.root / "workflow.py").write_text(
            """
import sys
from alibi_forensics import agent
from alibi_forensics.server import ASSETS, DEMO, UI_ROOT, DEMO_ROOT

@agent
def check_assets():
    for folder, files in [(UI_ROOT, ASSETS), (DEMO_ROOT, DEMO)]:
        for name in files:
            assert (folder / name).is_file(), name

assert sys.argv[1:] == ["--order", "123"]
check_assets()
""",
            encoding="utf-8",
        )
        output = self.cli("run", "--no-ui", "--", "python", "-m", "workflow", "--order", "123")
        self.assertIn("2 calls", output)

    def test_ci_detects_recovered_errors(self):
        output, _ = self.script(
            """
from alibi_forensics import tool
@tool
def fetch():
    raise TimeoutError()
try:
    fetch()
except TimeoutError:
    pass
""",
            "--fail-on-error",
            code=1,
        )
        self.assertIn("Exit 0", output)
        self.assertIn("TimeoutError", self.cli("investigate"))

    def test_init_preserves_local_settings(self):
        path = self.root / "alibi.toml"
        path.write_text("integrations = []")
        self.cli("init")
        self.assertEqual(path.read_text(), "integrations = []")
        self.assertEqual((self.root / ".alibi" / ".gitignore").read_text().strip(), "*")

    def test_bad_import_leaves_no_partial_run(self):
        (self.root / "broken.json").write_text(
            json.dumps(
                {
                    "format": "alibi-python/1",
                    "run": {"name": "broken", "code": 0, "capture": 0, "started": 1, "ended": 2},
                    "events": [
                        {"at": 0, "span": "a", "kind": "start", "data": {}},
                        {"at": 1, "span": "a", "kind": "error", "data": {"frames": ["invalid"]}},
                    ],
                }
            )
        )
        self.cli("import", "broken.json", code=1)
        self.cli("runs", code=1)
