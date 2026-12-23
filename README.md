# Tic-tac-toe vs the browser's built-in model

Web apps can already use the browser's own on-device language model without shipping weights or calling a server. This app is a playable demo and a repeatable, schema-validated benchmark for measuring how accurately and how fast Chrome's built-in Prompt API (Gemini Nano) plays tic-tac-toe on ordinary devices.

## Requirements

- **Built-in model**: Chrome 148+ on desktop (Windows 10/11, macOS 13+, Linux, or ChromeOS on Chromebook Plus), 22 GB free disk space, and either a GPU with >4 GB VRAM or a CPU with 16 GB RAM and 4+ cores. See the [Chrome Prompt API docs](https://developer.chrome.com/docs/ai/prompt-api).
- **Mock UI mode**: Any modern browser via `?mock=1`.
- **Tests & log validation**: Node.js 20+.

## How to run

```bash
python3 -m http.server 8000
```

Then open:

- `http://localhost:8000` — uses Chrome's built-in `LanguageModel` (shows a Download prompt if downloadable, or a Not supported screen if unavailable).
- `http://localhost:8000/?mock=1` — forces the deterministic scripted mock backend (`cohort: "mock"`).

Run the offline test suite and validate any exported JSON log:

```bash
npm install
npm test
npm run validate -- path/to/ttt-benchmark-builtin-148-20261221-120000.json
```

## How to run a benchmark and share results

1. Open `http://localhost:8000` in Chrome 148+ and switch to the **Benchmark** tab.
2. Choose **Repeats** (`1–10`, default `3`) and click **Start**. The runner sends 1 untimed warm-up prompt, then asks the model all 21 fixed positions from `bench/positions.v1.json` in order, `repeats` times, using a fresh cloned session per move.
3. Optionally paste the on-device model version from `chrome://on-device-internals` and any notes, then click **Download results JSON**.
4. Verify the file with `npm run validate -- <file>` before sharing. Nothing is uploaded automatically; you choose who to share the JSON file with.

## Model download location & status

Once you click **Download model**, Chrome's Component Updater downloads Gemini Nano directly from Google's servers in the background (so stopping `localhost:8000` does not interrupt an in-progress download).

- **Storage path (macOS)**:
  ```text
  ~/Library/Application Support/Google/Chrome/OptGuideOnDeviceModel/<version>/
  ```
  *(Use `Chrome Canary`, `Chrome Beta`, or `Chrome Dev` instead of `Chrome` for those channels. While downloading, Chrome stages files in a temporary folder and moves them into `OptGuideOnDeviceModel/<version>/` once verified.)*
- **Check download status**: Open `chrome://components` and look for **Optimization Guide On Device Model**.
- **Check model state & version**: Open `chrome://on-device-internals` → **Model Status** tab. You can copy the version shown there into the Benchmark tab's optional *Model version* input.

## Metrics

- **Legal 1st % (`legalFirstTryRate`)**: Share of moves where attempt 1 parsed as valid JSON matching `RESPONSE_SCHEMA` and proposed an empty cell (1–9).
- **Legal ≤3 % (`legalWithinMaxAttemptsRate`)**: Share of moves that became legal within `maxAttempts` (default 3).
- **Optimal % (`optimalRate`)**: Share of benchmark moves whose `finalCell` is in the position's full-minimax `optimalMoves` set (failed moves count as not optimal).
- **Win taken % (`winTakenRate`)**: Among positions with an immediate winning move, share where the model played one.
- **Block taken % (`blockTakenRate`)**: Among positions with an immediate blocking move and no immediate win, share where the model played a block.
- **Latency p50 / p95 (`latencyMs`)**: Nearest-rank 50th and 95th percentile total response time (ms) across all measured attempts.
- **TTFT p50 (`ttftMs`)**: Nearest-rank 50th percentile time to first non-empty streamed chunk (ms).
- **`invalidJsonCount` vs `illegalProposalCount`**: Counted separately across attempts — `invalidJsonCount` counts `parse !== "ok"`, while `illegalProposalCount` counts valid JSON proposals that were `"occupied"` or `"out-of-range"`.

## Known limits

- **No model version from the API**: Chrome's Prompt API does not expose the on-device model name or version (`modelVersion.exposedByApi: false`); users must paste it manually from `chrome://on-device-internals` if needed.
- **`deviceMemory` is coarse and capped**: `navigator.deviceMemory` is bucketed by the browser (e.g., `8` can mean 8 GB or more) and is not the model's memory usage.
- **No model memory metric**: Browsers do not expose on-device model memory consumption, so none is reported.
- **Noisy outputs**: On-device sampling can vary from run to run, so running multiple repeats is necessary for reliable rates.
- **Cohorts are never mixed**: Results from `builtin` and `mock` carry separate `backend.cohort` values and must never be averaged together.

## Project layout

```text
index.html, styles.css        Single-page app (no build step)
src/game.js                   Rules, legality, win detection, minimax
src/prompt.js                 Prompt text, response schema, reply parsing
src/engine.js                 Attempt/retry loop shared by games and benchmarks
src/bench.js                  Benchmark runner
src/scoring.js, summary.js    Per-move scoring and summary statistics
src/runlog.js                 Run-log builder and JSON export
src/env.js                    Browser and device detection
src/backends/                 Chrome Prompt API backend and deterministic mock
src/ui/                       Play and Benchmark views
bench/positions.v1.json       Fixed, versioned benchmark positions
schema/run-log.v1.schema.json Strict JSON Schema for exported run logs
scripts/validate.js           CLI validator for run logs
tests/                        Node test suite (`npm test`)
docs/METHODOLOGY.md           Prompt protocol, scoring and log format in detail
```

The pure modules (`game`, `prompt`, `scoring`, `summary`, `runlog`) never touch `window` or `document`, so the whole pipeline, including an end-to-end mock benchmark whose log is validated against the schema, runs under Node.

See [docs/METHODOLOGY.md](docs/METHODOLOGY.md) for the exact prompts, the response schema, the attempt loop and how every metric is computed.

## API notes

Checked against the live [Chrome Prompt API docs](https://developer.chrome.com/docs/ai/prompt-api):

- `LanguageModel.availability({ expectedInputs, expectedOutputs })` returns `"unavailable"`, `"downloadable"`, `"downloading"`, or `"available"`.
- `LanguageModel.create({ expectedInputs, expectedOutputs, initialPrompts, monitor, signal })` creates the base session. `temperature` and `topK` are extension-only and are not passed.
- Each move uses `session.clone()`, then `session.promptStreaming(text, { responseConstraint, signal })`, and finally `session.destroy()`. `session.contextUsage` and `session.contextWindow` are recorded when present.

## License

Released under the [MIT License](LICENSE).
