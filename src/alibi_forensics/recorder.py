"""Context propagation and bounded recording for sync and asyncio calls."""

import inspect
import json
import math
import os
import re
import sqlite3
import sys
import threading
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
from itertools import islice
from pathlib import Path

from .store import connect, now

_current = ContextVar("alibi_span", default=None)
_lock = threading.Lock()
_writer = None
_secret = re.compile(
    r"password|passwd|api[_-]?key|secret|bearer|authorization|cookie|credential|token|private[_-]?key",
    re.IGNORECASE,
)
_value = re.compile(
    r"(?i)\b(?:bearer\s+\S+|sk-[\w-]{8,}|(?:gh[pousr]_|github_pat_|pypi-)[\w-]{12,}"
    r"|[a-z][\w+.-]*://[^\s/@]+@"
    r"|(?:password|secret|token|api[_-]?key)[\x22']?\s*[=:]\s*[\x22']?[^\s,;&]+)"
)
_REDACTED = "[redacted]"


def clean(value, depth=0):
    # Avoid repr(), properties and model dumps on arbitrary user objects.
    if isinstance(value, str):
        return _value.sub(_REDACTED, value[:1024]) + ("…" if len(value) > 1024 else "")
    if value is None or isinstance(value, (bool, int)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if depth < 3:
        if isinstance(value, dict):
            return {
                clean(k): _REDACTED if _secret.search(k) else clean(v, depth + 1)
                for k, v in islice(value.items(), 16)
                if isinstance(k, str)
            }
        if isinstance(value, (list, tuple)):
            return [clean(v, depth + 1) for v in value[:16]]
    return f"<{type(value).__name__}>"


def location(exc):
    frames = []
    tb = exc.__traceback__
    while tb:
        frame = tb.tb_frame.f_code
        file = Path(frame.co_filename)
        internal = file.parent == Path(__file__).parent and file.name != "example.py"
        if not internal and not frame.co_filename.startswith("<"):
            frames.append({"file": file.name, "line": tb.tb_lineno, "function": frame.co_name})
        tb = tb.tb_next
    return frames[-8:]


class Writer:
    def __init__(self):
        self.run = int(os.environ["ALIBI_RUN"])
        self.started = int(os.environ["ALIBI_STARTED"])
        self.capture = os.getenv("ALIBI_CAPTURE") == "1"
        self.db = connect(Path(os.environ["ALIBI_ROOT"]))
        self.pid = os.getpid()
        self.warned = False

    def emit(
        self, kind, span, *, role=None, name=None, parent=None, meta=None, content=None, error=None
    ):
        try:
            data = dict(meta or {})
            if error is not None:
                data.update(error=type(error).__name__, frames=location(error))
                if self.capture:
                    try:
                        data["message"] = clean(str(error))
                    except Exception:  # noqa: BLE001 - user-defined exception formatters can fail
                        data["message"] = "[message unavailable]"
            if self.capture and content is not None:
                data["value"] = clean(content)
            raw = json.dumps(data, ensure_ascii=True, allow_nan=False)
            if len(raw) > 16000:
                data["value"] = "[payload too large]"
                raw = json.dumps(data)
            with _lock:
                self.db.execute(
                    "INSERT INTO events(run,at,kind,span,parent,role,name,data) VALUES(?,?,?,?,?,?,?,?)",
                    (
                        self.run,
                        max(now() - self.started, 0),
                        kind,
                        span,
                        parent,
                        role,
                        clean(name),
                        raw,
                    ),
                )
        except Exception as exc:  # noqa: BLE001 - user data can raise while being serialized
            # A tracing failure must never turn a successful tool call into a retry.
            if not self.warned:
                print(f"ALIBI dropped an event ({type(exc).__name__})", file=sys.stderr)
                self.warned = True


def writer():
    global _writer
    if "ALIBI_RUN" not in os.environ:
        return None
    if _writer is None or _writer.pid != os.getpid():
        with _lock:
            if _writer is None or _writer.pid != os.getpid():
                try:
                    _writer = Writer()
                except (sqlite3.Error, KeyError, ValueError):
                    return None
    return _writer


class Span:
    def __init__(self, name, role, inputs, meta):
        self.id = uuid.uuid4().hex
        self.output = None
        self.meta = {}
        self.sink = writer()
        if self.sink:
            self.sink.emit(
                "start",
                self.id,
                parent=_current.get(),
                role=role,
                name=name,
                content=inputs,
                meta=meta,
            )

    def finish(self, exc=None):
        if self.sink:
            self.sink.emit(
                "error" if exc is not None else "end",
                self.id,
                meta=self.meta,
                content=self.output,
                error=exc,
            )


@contextmanager
def span(name, *, role="step", inputs=None, _meta=None):
    """A timed operation. Set the yielded object's output to record its result."""
    scope = Span(name, role, inputs, _meta)
    token = _current.set(scope.id)
    try:
        yield scope
    except BaseException as exc:
        scope.finish(None if isinstance(exc, SystemExit) and not exc.code else exc)
        raise
    else:
        scope.finish()
    finally:
        _current.reset(token)


def event(name, **details):
    """Attach a point-in-time annotation to the current operation."""
    sink = writer()
    if sink:
        sink.emit(
            "note",
            uuid.uuid4().hex,
            role="event",
            name=name,
            parent=_current.get(),
            content=details,
        )


def _decorate(role, fn=None, *, name=None):
    def wrap(func):
        label = name or func.__qualname__
        if inspect.isgeneratorfunction(func) or inspect.isasyncgenfunction(func):
            raise TypeError("Use 'with span(...)' around consumption of a streaming iterator.")
        signature = inspect.signature(func)

        def scope(args, kwargs):
            sink = writer()
            inputs = None
            if sink and sink.capture:
                try:
                    inputs = dict(signature.bind(*args, **kwargs).arguments)
                    inputs.pop("self", None)
                    inputs.pop("cls", None)
                except TypeError:
                    pass  # Let the original callable report its argument error.
            return span(label, role=role, inputs=inputs)

        if inspect.iscoroutinefunction(func):

            @wraps(func)
            async def traced(*args, **kwargs):
                if not writer():
                    return await func(*args, **kwargs)
                with scope(args, kwargs) as call:
                    call.output = await func(*args, **kwargs)
                    return call.output
        else:

            @wraps(func)
            def traced(*args, **kwargs):
                if not writer():
                    return func(*args, **kwargs)
                with scope(args, kwargs) as call:
                    call.output = func(*args, **kwargs)
                    return call.output

        return traced

    return wrap if fn is None else wrap(fn)


def agent(fn=None, *, name=None):
    return _decorate("agent", fn, name=name)


def tool(fn=None, *, name=None):
    return _decorate("tool", fn, name=name)


def model(fn=None, *, name=None):
    return _decorate("model", fn, name=name)
