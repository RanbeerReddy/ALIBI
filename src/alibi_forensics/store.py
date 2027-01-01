"""Project-local, append-only event storage. Times are microseconds."""

import json
import sqlite3
import time
import tomllib
from contextlib import closing
from pathlib import Path

DEFAULTS = """# Record only names, timings, error locations and usage by default.
capture = false
integrations = ["openai", "anthropic", "langchain"]
"""
SCHEMA = """
CREATE TABLE IF NOT EXISTS runs(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER, code INTEGER,
    capture INTEGER NOT NULL, source TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events(
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    run INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    at INTEGER NOT NULL, kind TEXT NOT NULL, span TEXT NOT NULL,
    parent TEXT, role TEXT, name TEXT, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS by_run ON events(run,seq);
"""


def now():
    return time.time_ns() // 1000


def project():
    here = Path.cwd()
    return next((p for p in (here, *here.parents) if (p / "alibi.toml").is_file()), here)


def initialize(root, *, config=False):
    folder = root / ".alibi"
    folder.mkdir(mode=0o700, exist_ok=True)
    for file, content in [(folder / ".gitignore", "*\n"), (root / "alibi.toml", DEFAULTS)]:
        if (config or file.name != "alibi.toml") and not file.exists():
            file.write_text(content, encoding="utf-8")
    with closing(connect(root)) as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript(SCHEMA)


def settings(root):
    path = root / "alibi.toml"
    defaults = tomllib.loads(DEFAULTS)
    data = defaults | (tomllib.loads(path.read_text(encoding="utf-8")) if path.exists() else {})
    names = data["integrations"]
    if (
        not isinstance(data["capture"], bool)
        or not isinstance(names, list)
        or any(n not in defaults["integrations"] for n in names)
    ):
        raise ValueError("Invalid capture or integrations in alibi.toml")
    return data


def connect(root):
    db = sqlite3.connect(
        root / ".alibi" / "traces.db", timeout=3, isolation_level=None, check_same_thread=False
    )
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA synchronous=NORMAL")
    return db


def start(db, name, capture):
    started = now()
    run = db.execute(
        "INSERT INTO runs(name,started,capture,source) VALUES(?,?,?,?)",
        (name[:160], started, int(capture), "local"),
    ).lastrowid
    return run, started


def finish(db, run, code):
    db.execute("UPDATE runs SET ended=?,code=? WHERE id=?", (now(), code, run))


def recent(db, limit=100, *, errors=False):
    query = "SELECT * FROM runs"
    if errors:
        query += """ WHERE code != 0 OR EXISTS (
            SELECT 1 FROM events WHERE run=runs.id AND kind='error'
        )"""
    return [dict(r) for r in db.execute(query + " ORDER BY id DESC LIMIT ?", (limit,))]


def diagnose(db, run):
    """Summarize even long runs without decoding all recorded payloads."""
    result = db.execute("SELECT code FROM runs WHERE id=?", (run,)).fetchone()
    if not result:
        raise ValueError(f"No run {run}")
    calls, errors = db.execute(
        "SELECT COUNT(*) FILTER (WHERE kind='start'), COUNT(*) FILTER (WHERE kind='error') "
        "FROM events WHERE run=?",
        (run,),
    ).fetchone()
    first = None
    if errors:
        first = db.execute(
            """SELECT at, data, (SELECT name FROM events
                WHERE run=e.run AND span=e.span AND kind='start' LIMIT 1) AS name
               FROM events e WHERE run=? AND kind='error' ORDER BY seq LIMIT 1""",
            (run,),
        ).fetchone()
    return result["code"], calls, errors, first


def run_info(db, run):
    row = db.execute("SELECT * FROM runs WHERE id=?", (run,)).fetchone()
    if not row:
        raise ValueError(f"No run {run}")
    return dict(row)


def read(db, run, after=0):
    info = run_info(db, run)
    rows = db.execute(
        "SELECT seq,at,kind,span,parent,role,name,data FROM events WHERE run=? AND seq>? ORDER BY seq",
        (run, after),
    )
    return {"run": info, "events": [dict(r) | {"data": json.loads(r["data"])} for r in rows]}


def valid_event(event):
    if not isinstance(event, dict) or not isinstance(event.get("data"), dict):
        return False
    data = event["data"]
    frames = data.get("frames", [])
    return (
        isinstance(event.get("span"), str)
        and all(isinstance(event.get(k), (str, type(None))) for k in ("parent", "role", "name"))
        and event.get("kind") in ("start", "end", "error", "note")
        and type(event.get("at")) is int
        and 0 <= event["at"] < 10**15
        and isinstance(frames, list)
        and all(
            isinstance(f, dict)
            and isinstance(f.get("file"), str)
            and isinstance(f.get("function"), str)
            and type(f.get("line")) is int
            for f in frames
        )
    )


def import_trace(db, path):
    if path.stat().st_size > 32_000_000:
        raise ValueError("Trace exceeds 32 MB")
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict) or payload.get("format") != "alibi-python/1":
        raise ValueError("Expected an ALIBI Python trace")
    info = payload.get("run")
    events = payload.get("events")
    if (
        not isinstance(info, dict)
        or not isinstance(events, list)
        or not isinstance(info.get("name"), str)
        or info.get("capture") not in (0, 1)
        or not all(type(info.get(k)) is int for k in ("started", "ended", "code"))
        or not 0 <= info["started"] <= info["ended"] < 2**53
        or not -(2**32) <= info["code"] < 2**32
    ):
        raise ValueError("Expected a finished run with valid timestamps and exit code")
    db.execute("BEGIN")
    try:
        run = db.execute(
            "INSERT INTO runs(name,started,ended,code,capture,source) VALUES(?,?,?,?,?,'import')",
            (info["name"][:160], info["started"], info["ended"], info["code"], info["capture"]),
        ).lastrowid
        for event in events:
            if not valid_event(event):
                raise ValueError("Malformed trace event")
            fields = [event.get(k) for k in ("span", "parent", "role", "name")]
            db.execute(
                "INSERT INTO events(run,at,kind,span,parent,role,name,data) VALUES(?,?,?,?,?,?,?,?)",
                (
                    run,
                    event["at"],
                    event["kind"],
                    *fields,
                    json.dumps(event["data"], allow_nan=False),
                ),
            )
        db.commit()
        return run
    except BaseException:
        db.rollback()
        raise
