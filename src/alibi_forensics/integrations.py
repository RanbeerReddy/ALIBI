"""Optional integrations, installed only in the Python process launched by ALIBI."""

import sys
from contextvars import ContextVar
from functools import wraps
from importlib import import_module
from importlib.machinery import PathFinder

from .recorder import _current, span, writer

CLIENTS = {
    "openai": [
        ("openai.resources.chat.completions", "Completions"),
        ("openai.resources.responses", "Responses"),
    ],
    "anthropic": [("anthropic.resources.messages", "Messages")],
}


def _record_result(call, result):
    usage = getattr(result, "usage", None)
    if usage:
        for attr, alias in (
            ("input_tokens", "prompt_tokens"),
            ("output_tokens", "completion_tokens"),
        ):
            count = getattr(usage, attr, None)
            if count is None:
                count = getattr(usage, alias, None)
            if isinstance(count, int):
                call.meta[attr] = count
    if not writer().capture:
        return
    if getattr(result, "choices", None):
        call.output = result.choices[0].message.content
    elif isinstance(getattr(result, "content", None), list):
        call.output = [getattr(part, "text", None) for part in result.content[:8]]
    else:
        call.output = getattr(result, "output_text", None)


def _patch(client, name, asynchronous):
    original = client.create

    def capture(kwargs):
        model = kwargs.get("model")
        meta = {"model": model[:120] if isinstance(model, str) else "default"}
        if kwargs.get("stream") is True:
            meta["stream"] = "opened"
        return span(name, role="model", inputs=kwargs, _meta=meta)

    def completed(call, result):
        # Metadata extraction must not affect the SDK response, including streams.
        try:
            _record_result(call, result)
        except Exception as exc:  # noqa: BLE001 - third-party response accessors can raise anything
            print(f"ALIBI skipped response metadata ({type(exc).__name__})", file=sys.stderr)
        return result

    if asynchronous:

        @wraps(original)
        async def create(*args, **kwargs):
            with capture(kwargs) as call:
                return completed(call, await original(*args, **kwargs))
    else:

        @wraps(original)
        def create(*args, **kwargs):
            with capture(kwargs) as call:
                return completed(call, original(*args, **kwargs))

    client.create = create


def _langchain():
    from langchain_core.callbacks import BaseCallbackHandler
    from langchain_core.tracers.context import register_configure_hook

    class Handler(BaseCallbackHandler):
        run_inline = True

        def begin(
            self, role, serialized, inputs, *, run_id, parent_run_id=None, name=None, **kwargs
        ):
            label = name or (serialized or {}).get("name") or role
            parent = str(parent_run_id) if parent_run_id else _current.get()
            writer().emit(
                "start", str(run_id), parent=parent, role=role, name=str(label), content=inputs
            )

        def on_chain_start(self, serialized, inputs, **kwargs):
            self.begin("agent", serialized, inputs, **kwargs)

        def on_tool_start(self, serialized, input_str, *, inputs=None, **kwargs):
            # LangChain can send both a formatted string and structured arguments.
            self.begin("tool", serialized, inputs if inputs is not None else input_str, **kwargs)

        def on_llm_start(self, serialized, prompts, **kwargs):
            self.begin("model", serialized, prompts, **kwargs)

        def on_chat_model_start(self, serialized, messages, **kwargs):
            self.begin("model", serialized, messages, **kwargs)

        def on_retriever_start(self, serialized, query, **kwargs):
            self.begin("retriever", serialized, query, **kwargs)

        def done(self, result, *, run_id, **kwargs):
            writer().emit("end", str(run_id), content=result)

        def failed(self, error, *, run_id, **kwargs):
            writer().emit("error", str(run_id), error=error)

        on_chain_end = on_tool_end = on_llm_end = on_retriever_end = done
        on_chain_error = on_tool_error = on_llm_error = on_retriever_error = failed

    # The stateless handler is shared so newly created threads get callbacks too.
    handler = Handler()
    register_configure_hook(ContextVar("alibi_handler", default=handler), True)


class _OnImport:
    """Delay optional SDK setup until the program actually imports that SDK."""

    def __init__(self, integrations):
        self.pending = {"langchain_core" if p == "langchain" else p for p in integrations}

    def find_spec(self, fullname, path, target=None):
        if fullname not in self.pending:
            return None
        spec = PathFinder.find_spec(fullname, path)
        if spec is None or not hasattr(spec.loader, "exec_module"):
            return None
        execute = spec.loader.exec_module

        def load(module):
            execute(module)
            self.pending.discard(fullname)
            try:
                if fullname == "langchain_core":
                    _langchain()
                else:
                    for resource, cls in CLIENTS[fullname]:
                        sdk = import_module(resource)
                        for prefix in ("", "Async"):
                            _patch(
                                getattr(sdk, prefix + cls), f"{fullname}.{cls}.create", bool(prefix)
                            )
            except Exception as exc:  # noqa: BLE001 - an optional adapter must not break imports
                print(
                    f"ALIBI could not fully instrument {fullname}: {type(exc).__name__}",
                    file=sys.stderr,
                )

        spec.loader.exec_module = load
        return spec


def install(integrations):
    if integrations:
        sys.meta_path.insert(sys.meta_path.index(PathFinder), _OnImport(integrations))
