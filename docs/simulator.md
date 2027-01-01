# Bundled Blood simulator

`alibi demo` opens a separate offline refund exercise using the bundled WebAssembly module. This fictional workflow supports policy forks and replay in browser storage. Its traces and controls are separate from recorded Python runs. The remaining instructions describe the original standalone Node application, including its optional model integration.

## Run on Windows

Double-click **Start ALIBI.cmd** or run `npm start` and open [127.0.0.1:4317](http://127.0.0.1:4317). Node 20.11+ is required. There are no runtime packages to install. The compiled Blood module ships in `web/alibi.wasm`.

The server listens on IPv4 loopback. Use the same address and port to keep the same browser history. To use a different port set `$env:ALIBI_PORT = '4320'` before starting the server. Ctrl+C stops it.

## Investigate the first case

1. Press Space to replay the recorded incident. Click any agent to inspect its latest event. Drag the playhead or use the arrow keys to traverse the history.
2. Compare the call and job IDs. Open a proposed cause to see its predicted records and reconstructed sequence. Follow the rewind link to the first missed acknowledgement.
3. Choose **Test a safeguard**. A fork replays the original inputs from the beginning with one changed policy and retains the parent. Compare the posted totals after the audit.
4. Use **New run** to change the amount or failure. The engine advances one event per scheduled turn. Stepping ahead executes new turns. Seeking backwards only reads the log. Home and End move to the beginning and end. Press ? to see all shortcuts.

The latest 100 runs, including unfinished ones, live in browser local storage. Export saves the complete recorded prefix, inputs and any model response as JSON. **Run history → Import** validates the event sequence by replaying its inputs in Blood. Imports become independent runs. This consistency check cannot establish the provenance of a file or authenticate a model response.

## Model boundary

The default policies are deterministic and work without a network connection. For an optional model decision, configure `ANTHROPIC_API_KEY` in the server environment. `ANTHROPIC_BASE_URL` selects a trusted Anthropic Messages-compatible provider, and `ALIBI_MODEL` preselects a model ID. Restart the server after changing environment variables.

Select **Model decision** in New run and verify the displayed provider. Starting this mode requests one potentially billable decision on a fixed fictional caller timeout. The coordinator either retries or checks the ledger. A provider error stops that attempt. Playback and forks reuse the recorded choice. No run log, file or amount is included in the request. Use only on a trusted local machine. Other local processes can access the loopback server.

## What the evidence proves

The evidence panel models one valid approval and at most one lost acknowledgement. It compares identifier equality across exactly two posts, independently of the known fault used to generate the trace.

| Cause | Call IDs | Job IDs | Receipt IDs |
| --- | --- | --- | --- |
| Caller retry | Different | Different | Different |
| Queue redelivery | Same | Different | Different |
| Worker retry | Same | Same | Different |

A per-approval key covers all three paths. A per-call key misses a fresh call. Checking status before retrying leaves queue redelivery possible. The model does not cover arbitrary third-party traces, simultaneous faults or reused ledger IDs.

## Develop the simulator

```powershell
npm run build
npm test
```

The build uses `.blood/bin/blood.exe` if present, then Blood on PATH. Override with `BLOOD_BIN`. The tested toolchain is Blood 0.0.28 with Clang and wasm-ld. Set `BLOOD_CC` and `BLOOD_WASM_LD` if LLVM lives outside its default Windows directory. The build checks, tests, lints and compiles the engine offline. The Node tests exercise the compiled module and use a simulated provider.

- `engine/main.blood` owns transitions, ledger policy and evidence matching.
- `web/trace.js` owns the Wasm boundary and trace validation.
- `web/stage.js` renders the graph and timeline. `web/inspector.js` renders the investigation and log.
- `web/app.js` coordinates playback, forks, storage and user input.
- `server.mjs` serves an explicit asset list and handles the opt-in model request.
