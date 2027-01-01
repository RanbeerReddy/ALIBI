# ALIBI

**Watch Python agents run. Rewind to the first failed tool call. See what the agent did next.**

[![Tests](https://github.com/RanbeerReddy/ALIBI/actions/workflows/ci.yml/badge.svg)](https://github.com/RanbeerReddy/ALIBI/actions/workflows/ci.yml)
[![PyPI version](https://img.shields.io/pypi/v/alibi-forensics)](https://pypi.org/project/alibi-forensics/)
![Python 3.11 and newer](https://img.shields.io/badge/python-3.11%2B-3776ab)
[![Apache 2.0 license](https://img.shields.io/badge/license-Apache--2.0-7555b2)](https://github.com/RanbeerReddy/ALIBI/blob/main/LICENSE)

ALIBI is a local debugger for Python agents. Install it in your project's environment, run your usual command through `alibi run`, and inspect the result in the terminal or a local browser.

![ALIBI call tree showing the east and west warehouses working in parallel, a failed stock lookup and a successful fallback](https://raw.githubusercontent.com/RanbeerReddy/ALIBI/main/docs/images/warehouse.png)

*Example trace from the [offline LangGraph demo](https://github.com/RanbeerReddy/ALIBI/blob/main/examples/warehouse.py).* One of two inventory checks timed out. The agent caught the error and exited with code `0`. ALIBI shows both the failed tool call and the successful exit.

[Quickstart](#quickstart) · [LangGraph](#reproduce-the-warehouse-timeout) · [OpenAI](#run-an-openai-tool-calling-agent) · [Your own agents](#trace-your-own-functions) · [CI](#catch-silent-failures-in-ci) · [Privacy](#what-gets-recorded)

## Quickstart

Use Python 3.11 or newer. Activate the same virtual environment you use for your agents. The CLI and dashboard use only the standard library.

```bash
python -m pip install alibi-forensics
alibi --version
```

The distribution is [`alibi-forensics`](https://pypi.org/project/alibi-forensics/), the terminal command is `alibi`, and Python imports use `alibi_forensics`. You can also download a wheel from [GitHub Releases](https://github.com/RanbeerReddy/ALIBI/releases).

### From your project's terminal

Run `alibi init` once in your project's root. Replace `main.py` with your agent's entry point.

```bash
alibi init
alibi doctor
alibi run --no-ui -- python main.py
alibi investigate last
```

`alibi runs` lists recorded runs. `alibi replay last` opens the saved timeline in a local browser. To watch live, use `alibi run --open -- python main.py` **instead of** the headless command above. Each `alibi run` starts your app with its usual permissions and costs.

Modules and arguments work too, for example `alibi run --open -- python -m myapp --order 42`. ALIBI records calls made through the wrapper. Installing it or running `init` alone does not monitor other processes.

### Try a sample without API keys

```bash
alibi example --no-ui
alibi investigate last
alibi example --no-ui --healthy
alibi runs --errors
```

Both programs finish successfully. Only the first appears in the filtered history because it recovered from an exception.

Run `alibi ui` followed by `alibi example`. The included inventory agents intentionally trigger a timeout. Click **First failure** and press **→** to step through the recovery. You can skip this example entirely when using your own app. Replay reads saved events and never repeats calls or undoes side effects.

### Automatic integrations

| Your code | What ALIBI records automatically |
| --- | --- |
| LangGraph and LangChain | Graph nodes, chains, tools, retrievers and model callbacks |
| OpenAI Python SDK | Chat Completions and Responses `create` calls, sync and async |
| Anthropic Python SDK | Messages `create` calls, sync and async |
| Plain Python | Process lifetime, exit code and uncaught exceptions. Add decorators for internal operations. |

The Python wrapper loads integrations as your app imports the libraries. A framework and its provider can each report a call. Token counts come from provider usage. For streaming calls, the provider timer covers opening the stream. Wrap consumption in a span to time the full operation.

## Reproduce the warehouse timeout

The examples below run from the [repository](https://github.com/RanbeerReddy/ALIBI). If you installed the package in another application, clone the examples into a separate checkout first.

```bash
git clone https://github.com/RanbeerReddy/ALIBI.git
cd ALIBI
python -m pip install . "langgraph>=1,<2"
alibi init
alibi run --open --capture --name "Warehouse availability" -- python examples/warehouse.py
```

The graph uses LangChain tools and a local inventory fixture. It deliberately raises a timeout for the west warehouse. The example contains **no ALIBI imports**.

1. Select **Fit to calls** above the timeline. The two `check_stock` calls overlap.
2. Open **Events** and click **First failure**. The caller is `west_warehouse`. Its input identifies the affected product, `BAG-42`.
3. Press **End** and select `route_order`. Its output explains why the order went to manual review.

![Rewound event log with check_stock selected, showing the TimeoutError stack, west_warehouse caller and captured SKU](https://raw.githubusercontent.com/RanbeerReddy/ALIBI/main/docs/images/failure.png)

Run the same graph with both warehouses available.

```bash
alibi run --open --capture --name "Healthy warehouses" -- python examples/warehouse.py --healthy
```

This run prints `8 units available`. Use **Run history** to switch between the two traces. The first recorded error is a starting point for diagnosis. A single exception can propagate through several callers.

## Run an OpenAI tool-calling agent

[`examples/stock_agent.py`](https://github.com/RanbeerReddy/ALIBI/blob/main/examples/stock_agent.py) asks whether six bags can be ordered. An OpenAI Responses model requests a local `stock_for` tool, receives the stock count and writes the answer. ALIBI records both model requests and the tool between them.

Set `OPENAI_API_KEY` in your environment and replace `YOUR_MODEL` with a Responses model that supports function calling. **This example makes two potentially billable requests.** Only the example question and local inventory result are needed.

```bash
python -m pip install "openai>=2"
alibi run --open -- python examples/stock_agent.py --model YOUR_MODEL
```

To exercise the same Python agent with local test replies and no API key, run `python -m unittest discover -s tests -p test_examples.py -k stock_agent` after installing the SDK.

## Trace your own functions

Save this as `agent.py`. Both synchronous and async functions work. The decorators pass through to the original functions when run outside ALIBI.

```python
from alibi_forensics import agent, event, tool


@tool
def find_order(order_id):
    return {"A12": "shipped"}[order_id]


@agent
def support(order_id):
    try:
        return find_order(order_id)
    except KeyError:
        event("Escalated to support")
        return "manual review"


print(support("B34"))
```

```bash
alibi run --open --capture -- python agent.py
alibi investigate last
```

You should see `KeyError` inside `find_order` and a successful process exit. Use `@model` for a custom model client, or `with span("Read stream") as call:` for a block of work. Set `call.output` to record a result when capture is enabled. Async tasks inherit the current call context. New threads and worker processes can start separate branches.

## Catch silent failures in CI

```bash
alibi run --no-ui --fail-on-error -- python examples/warehouse.py
```

By default the CLI returns the program's exit code. With `--fail-on-error` a successful program with recorded exceptions returns `1` to CI. This also flags expected retries, so use it where any recorded failure matters.

## Investigate and share

| Command | What it does |
| --- | --- |
| `alibi runs` | List the latest 100 runs and exit codes |
| `alibi runs --errors --limit 5` | Find the last five runs with nonzero exits or recorded exceptions, including recovered failures |
| `alibi investigate last` | Print the first observed error and its last recorded frame |
| `alibi investigate last --json` | Return the exit code, counts and first failure as JSON for a script |
| `alibi replay 2` | Open a saved run by ID |
| `alibi replay 2 --no-open` | Print the URL for this recording |
| `alibi export last -o incident.json` | Write a completed trace to a new file |
| `alibi export last --metadata-only -o review.json` | Make a copy without captured values or exception messages |
| `alibi import incident.json` | Import a separate copy of a Python trace, up to 32 MB |
| `alibi ui --no-open` | Print the project dashboard URL |
| `alibi stop` | Stop the local server and keep recordings |

If `alibi` is missing from your PATH, use `python -m alibi_forensics`. If the timeline only shows a process, check `alibi doctor` in your application's environment and instrument custom calls.

## What gets recorded

`alibi init` creates a shareable `alibi.toml` and a Git-ignored `.alibi/` directory. ALIBI finds the nearest parent with that config, falling back to the working directory. Recordings stay in `.alibi/traces.db` until you remove them.

```toml
capture = false
integrations = ["openai", "anthropic", "langchain"]
```

- **Default metadata** includes labels, timings, exception types, file basenames, line numbers, function names, model names and reported usage. Keep sensitive data out of labels and filenames.
- **`--capture`** adds bounded input and output previews, event details and exception messages. Common credentials are masked on a best-effort basis. Free text can contain secrets. Review exports before sharing.
- **`--no-auto`** disables framework hooks for one run. You can also remove integrations from `alibi.toml`.
- **`--no-capture`** overrides `capture = true` for a single run. For example, `alibi run --no-capture -- python main.py` records metadata only. Labels and frame names remain in metadata exports.
- **Local access** uses a loopback HTTP server. Other processes on the machine can read the traces. Use a trusted computer and keep sensitive recordings out of synced folders.

## Contributing

See the [contributor guide](https://github.com/RanbeerReddy/ALIBI/blob/main/CONTRIBUTING.md) for setup and tests. The optional [Blood refund simulator](https://github.com/RanbeerReddy/ALIBI/blob/main/docs/simulator.md) is a separate offline exercise available with `alibi demo`.

Licensed under [Apache 2.0](https://github.com/RanbeerReddy/ALIBI/blob/main/LICENSE).
