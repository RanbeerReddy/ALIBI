# Contributing to ALIBI

Issues are most useful when they include a small, reproducible Python script, the operating system, Python and package versions, plus the expected and observed behavior. Use fictional inputs. Remove local paths and credentials from terminal logs, screenshots and traces.

## A first contribution

Reproduce a bug with `alibi example --no-ui` or a short offline script. Turn the behavior into a failing test before changing the recorder. The [open issues](https://github.com/RanbeerReddy/ALIBI/issues) are a good place to check for similar work.

| If you want to improve | Start here | Verify with |
| --- | --- | --- |
| CLI commands and error messages | `src/alibi_forensics/cli.py` | `tests/test_python.py` |
| Provider or framework support | `src/alibi_forensics/integrations.py` | `tests/test_examples.py` |
| Trace playback and keyboard navigation | `src/alibi_forensics/ui/` | `alibi ui` and `alibi example` |

## Run from source

Use Python 3.11 or newer in a virtual environment.

```bash
python -m pip install -e .
alibi init
alibi ui
alibi example
```

Edit `src/alibi_forensics` for the Python recorder, CLI and dashboard. Restart the server with `alibi stop` and `alibi ui` after editing Python server code. The compiled Blood simulator and shared browser assets live in `web/`. See the [simulator guide](docs/simulator.md) for optional rebuild instructions.

## Check a change

```bash
python -m pip install "ruff==0.17.8" "langgraph>=1,<2" "openai>=2" httpx
ruff check src tests examples
python -m unittest discover -s tests -v
node --check src/alibi_forensics/ui/live.js
node --test test/alibi.test.mjs
```

The Python core tests need only the standard library. The optional framework tests run real clients against local fixtures without API keys. Node 20.11+ runs the simulator tests. When adding a hook, cover the error path and confirm the original return value, exception and process exit code are preserved. For a dashboard change, include a screenshot from a local example.

## Build

From a clean checkout, run `python -m pip install build twine` and `python -m build`. Check both files in `dist/` using `python -m twine check --strict dist/*`. Install the wheel in a fresh virtual environment and use that interpreter to run `python tests/check_wheel.py`.

For distribution setup, see [Releasing ALIBI](docs/releasing.md).
