"""Project terminal commands."""

import argparse
import json
import os
import re
import sqlite3
import subprocess
import sys
import webbrowser
from contextlib import closing
from importlib.util import find_spec
from pathlib import Path

from . import server, store


def parser():
    cli = argparse.ArgumentParser(
        prog="alibi", description="Record and investigate Python agent runs locally."
    )
    cli.add_argument("--version", action="version", version="%(prog)s 0.2.0")
    sub = cli.add_subparsers(dest="cmd", required=True)
    sub.add_parser("init", help="Create project settings and local storage")
    sub.add_parser("doctor", help="Check optional framework support in this environment")
    run = sub.add_parser("run", help="Record a script, module or command")
    run.add_argument(
        "--capture",
        action=argparse.BooleanOptionalAction,
        help="Override the project setting for input, output and error message capture",
    )
    run.add_argument("--name", help="Label for this run")
    display = run.add_mutually_exclusive_group()
    display.add_argument("--no-ui", action="store_true", help="Record without a local server")
    run.add_argument(
        "--fail-on-error",
        action="store_true",
        help="Return 1 if a recorded call failed but the command succeeded",
    )
    display.add_argument("--open", action="store_true", help="Open the live view in a browser")
    run.add_argument(
        "--no-auto", action="store_true", help="Disable automatic framework integrations"
    )
    run.add_argument("command", nargs=argparse.REMAINDER, metavar="-- python script.py")
    ui = sub.add_parser("ui", help="Open this project's local dashboard")
    ui.add_argument("--foreground", action="store_true")
    ui.add_argument("--no-open", action="store_true")
    sub.add_parser("stop", help="Stop this project's dashboard")
    sub.add_parser("demo", help="Open the bundled Blood refund simulator")
    example = sub.add_parser("example", help="Run the included offline Python agents")
    example.add_argument("--no-ui", action="store_true", help="Run entirely in the terminal")
    example.add_argument("--healthy", action="store_true", help="Let both inventory checks succeed")
    history = sub.add_parser("runs", help="List recent runs")
    history.add_argument("--json", action="store_true", help="Print run metadata as JSON")
    history.add_argument(
        "--errors", action="store_true", help="Only nonzero exits or recorded exceptions"
    )
    history.add_argument(
        "--limit", type=int, default=100, help="Maximum number of results (default 100)"
    )
    for cmd, help_text in [
        ("replay", "Open a recorded timeline"),
        ("investigate", "Find the first observed failure"),
        ("export", "Write a portable JSON trace"),
    ]:
        p = sub.add_parser(cmd, help=help_text)
        p.add_argument("run", nargs="?", default="last")
        if cmd == "replay":
            p.add_argument("--no-open", action="store_true", help="Only print the local replay URL")
        if cmd == "investigate":
            p.add_argument(
                "--json", action="store_true", help="Print a metadata-only diagnosis as JSON"
            )
        if cmd == "export":
            p.add_argument(
                "--metadata-only",
                action="store_true",
                help="Omit payloads and exception messages from this copy",
            )
            p.add_argument("-o", "--output", type=Path)
    sub.add_parser("import", help="Load an exported Python trace").add_argument("file", type=Path)
    return cli


def launch(root, args):
    command = args.command
    if command[:1] == ["--"]:
        command = command[1:]
    if not command:
        raise ValueError("Provide a command, e.g. alibi run -- python app.py")
    if command[0].endswith(".py"):
        command = [sys.executable, *command]
    cfg = store.settings(root)
    name = Path(command[0]).name
    if re.fullmatch(r"python(?:3(?:\.\d+)?)?(?:\.exe)?", name, re.IGNORECASE):
        target = command[1:]
        if not target or (target[0].startswith("-") and (target[0] != "-m" or len(target) < 2)):
            raise ValueError("Use a Python file or python -m package.")
        name = Path(target[1] if target[0] == "-m" else target[0]).name
        # Use the environment that installed the CLI for a bare python command.
        python = sys.executable if command[0] == Path(command[0]).name else command[0]
        command = [python, "-m", "alibi_forensics.runner", *target]
    capture = cfg["capture"] if args.capture is None else args.capture
    url = None if args.no_ui else server.ensure(root)
    with closing(store.connect(root)) as db:
        run, started = store.start(db, args.name or name, capture)
        env = os.environ | {
            "ALIBI_ROOT": str(root),
            "ALIBI_RUN": str(run),
            "ALIBI_STARTED": str(started),
            "ALIBI_CAPTURE": str(int(capture)),
            "ALIBI_INTEGRATIONS": "" if args.no_auto else " ".join(cfg["integrations"]),
        }
        print(
            f"ALIBI   Run #{run}   {'payload capture enabled' if capture else 'metadata only'}",
            flush=True,
        )
        if url:
            print(f"Watch   {url}/#run/{run}", flush=True)
            if args.open:
                webbrowser.open(f"{url}/#run/{run}")
        code = 127
        try:
            code = subprocess.run(command, env=env, check=False).returncode
        except KeyboardInterrupt:
            code = 130
        finally:
            store.finish(db, run, code)
        errors = summary(db, run)
        if args.fail_on_error and not code and errors:
            print("ALIBI failed the run check because a recorded call raised an exception.")
            return 1
        return code if code >= 0 else 128 - code


def display_text(value):
    """Prevent control sequences in trace data from changing terminal output."""
    return "".join(c if c.isprintable() else " " for c in str(value))


def summary(db, run, *, as_json=False):
    code, calls, errors, first = store.diagnose(db, run)
    info = json.loads(first["data"]) if first else {}
    if as_json:
        failure = None
        if first:
            failure = {
                "at_us": first["at"],
                "name": first["name"],
                "error": info.get("error"),
                "frames": info.get("frames", []),
            }
        print(
            json.dumps(
                {
                    "id": run,
                    "exit_code": code,
                    "calls": calls,
                    "errors": errors,
                    "first_failure": failure,
                }
            )
        )
        return errors
    status = "Running" if code is None else f"Exit {code}"
    print(f"{status}   {calls} calls   {errors} error events")
    if first:
        print(
            f"First failure at {first['at'] / 1e6:.3f}s   {display_text(first['name'] or '?')}   "
            f"{display_text(info.get('error', 'Error'))}"
        )
        if frames := info.get("frames"):
            frame = frames[-1]
            print(
                f"  {display_text(frame['file'])}:{frame['line']} in {display_text(frame['function'])}"
            )
    elif calls <= 1:
        print(
            "No agent calls observed. Use @agent or @tool from alibi_forensics, or check alibi doctor."
        )
    print(f"Replay  alibi replay {run}")
    return errors


def dispatch(args):
    cmd = args.cmd
    root = Path.cwd() if cmd == "init" else store.project()
    if cmd == "doctor":
        cfg = store.settings(root)
        path = root / "alibi.toml"
        print(f"Python   {sys.executable}\nProject  {root}")
        print("Config  ", path if path.is_file() else "defaults (run alibi init to save)")
        print("Capture ", "payloads enabled" if cfg["capture"] else "metadata only")
        for dependency in ("openai", "anthropic", "langchain_core", "langgraph"):
            print(
                f"  {dependency:20} {'installed' if find_spec(dependency) else 'optional, missing'}"
            )
        print("Enabled integrations:", ", ".join(cfg["integrations"]) or "none")
        return
    if cmd == "stop":
        print("Stopped." if server.dashboard(root, stop=True) else "No running dashboard.")
        return
    store.initialize(root, config=cmd == "init")
    if cmd == "init":
        print(
            f"Ready   {root}\nConfig  alibi.toml\nData    .alibi/traces.db\nNext    alibi run -- python app.py"
        )
        return
    if cmd == "example":
        args = parser().parse_args(
            [
                "run",
                "--name",
                "Inventory check",
                "--no-auto",
                *(["--no-ui"] if args.no_ui else []),
                "--",
                str(Path(__file__).with_name("example.py")),
                *(["--fixed"] if args.healthy else []),
            ]
        )
        return launch(root, args)
    if cmd == "run":
        return launch(root, args)
    if cmd in {"ui", "demo"}:
        if cmd == "ui" and args.foreground:
            if url := server.dashboard(root):
                print(url)
            else:
                server.serve(root)
            return
        url = server.ensure(root) + ("/demo/" if cmd == "demo" else "/")
        print(url)
        if cmd == "demo" or not args.no_open:
            webbrowser.open(url)
        return
    with closing(store.connect(root)) as db:
        if cmd == "import":
            print(f"Imported run #{store.import_trace(db, args.file)}")
            return
        if cmd == "runs":
            if not 1 <= args.limit <= 10000:
                raise ValueError("Use a limit between 1 and 10000")
            runs = store.recent(db, args.limit, errors=args.errors)
            if args.json:
                print(json.dumps(runs))
                return
            if not runs:
                if args.errors:
                    print("No matching runs.")
                    return
                raise ValueError("No traces yet. Try alibi example.")
            for r in runs:
                code = r["code"]
                state = "running" if code is None else f"exit {code}"
                print(f"#{r['id']:<5} {state:12} {display_text(r['name'])}")
            return
        if args.run == "last":
            runs = store.recent(db, limit=1)
            if not runs:
                raise ValueError("No traces yet. Try alibi example.")
            run = runs[0]["id"]
        else:
            if not args.run.isdecimal() or not 0 < int(args.run) < 2**63:
                raise ValueError("Expected a positive run ID or 'last'")
            run = int(args.run)
        if cmd == "investigate":
            summary(db, run, as_json=args.json)
            return
        if cmd == "export":
            data = store.read(db, run)
            if data["run"]["code"] is None:
                raise ValueError("Wait until the run ends before exporting.")
            if args.metadata_only:
                data["run"]["capture"] = 0
                for event in data["events"]:
                    event["data"].pop("value", None)
                    event["data"].pop("message", None)
            path = args.output or Path(f"alibi-{run}.json")
            with path.open("x", encoding="utf-8") as f:
                json.dump({"format": "alibi-python/1", **data}, f, indent=2)
            print(f"Saved {path}. Review before sharing.")
        elif cmd == "replay":
            store.run_info(db, run)
            url = f"{server.ensure(root)}/#run/{run}"
            print(url)
            if not args.no_open:
                webbrowser.open(url)


def main():
    try:
        sys.exit(dispatch(parser().parse_args()))
    except (OSError, ValueError, KeyError, RuntimeError, sqlite3.Error) as exc:
        sys.exit(f"ALIBI: {exc}")
    except KeyboardInterrupt:
        sys.exit(130)
