"""Exercise framework integrations through the public CLI with no external requests."""

import json
import os
import subprocess
import sys
import unittest
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]


class Examples(unittest.TestCase):
    def record(self, script, *args, exit_code=0):
        with TemporaryDirectory() as directory:
            project = Path(directory)
            env = dict(
                os.environ, PYTHONPATH=os.pathsep.join(map(str, [ROOT / "src", ROOT / "examples"]))
            )
            cli = [sys.executable, "-m", "alibi_forensics"]
            result = subprocess.run(
                [
                    *cli,
                    "run",
                    "--no-ui",
                    "--capture",
                    "--fail-on-error",
                    "--",
                    "python",
                    str(ROOT / script),
                    *args,
                ],
                cwd=project,
                env=env,
                check=False,
                capture_output=True,
                text=True,
                timeout=120,
            )
            self.assertEqual(result.returncode, exit_code, result.stdout + result.stderr)
            self.assertNotIn("Error in Handler", result.stderr)
            subprocess.run(
                [*cli, "export", "-o", "trace.json"],
                cwd=project,
                env=env,
                check=True,
                capture_output=True,
                timeout=30,
            )
            return result.stdout, json.loads((project / "trace.json").read_text(encoding="utf-8"))

    @unittest.skipUnless(find_spec("langgraph"), "Install langgraph to test the warehouse graph")
    def test_langgraph_tools_and_recovery(self):
        output, trace = self.record("examples/warehouse.py", exit_code=1)
        self.assertIn("Manual review", output)
        self.assertEqual(trace["run"]["code"], 0)
        starts = {e["span"]: e for e in trace["events"] if e["kind"] == "start"}
        tools = [e for e in starts.values() if e["role"] == "tool"]
        self.assertEqual(len(tools), 2)
        self.assertEqual(
            {starts[e["parent"]]["name"] for e in tools}, {"east_warehouse", "west_warehouse"}
        )
        (error,) = [e for e in trace["events"] if e["kind"] == "error"]
        tool = starts[error["span"]]
        self.assertEqual(tool["name"], "check_stock")
        self.assertEqual(tool["data"]["value"]["warehouse"], "west")
        frame = error["data"]["frames"][-1]
        self.assertEqual((frame["file"], frame["function"]), ("warehouse.py", "check_stock"))
        source = (ROOT / "examples/warehouse.py").read_text(encoding="utf-8")
        self.assertIn("raise TimeoutError", source.splitlines()[frame["line"] - 1])

    @unittest.skipUnless(find_spec("langgraph"), "Install langgraph to test the healthy path")
    def test_healthy_warehouse(self):
        output, trace = self.record("examples/warehouse.py", "--healthy")
        self.assertIn("8 units available", output)
        self.assertFalse(any(e["kind"] == "error" for e in trace["events"]))

    @unittest.skipUnless(find_spec("openai"), "Install openai to test the function-calling agent")
    def test_stock_agent(self):
        output, trace = self.record("tests/offline_openai.py")
        self.assertIn("Eight in stock.", output)
        starts = [e for e in trace["events"] if e["kind"] == "start"]
        self.assertEqual(
            [e["role"] for e in starts], ["process", "agent", "model", "tool", "model"]
        )
        self.assertEqual(starts[3]["data"]["value"], {"sku": "BAG-42"})
        self.assertEqual(sum(e["data"].get("output_tokens", 0) for e in trace["events"]), 10)
        self.assertNotIn("never-store-this", json.dumps(trace))
