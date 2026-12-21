# Methodology

This document describes how the app talks to the model, how the benchmark is run and scored, and what goes into an exported run log. It is the reference for anyone who wants to reproduce a run, compare results, or check that a number in a log means what they think it means.

## 1. Research question

Can a web page use the browser's own on-device language model today, on ordinary hardware, for a small task that has a single verifiably correct answer? And how does that change across browser and model versions?

Tic-tac-toe is a deliberately small probe. Every position has a known set of optimal moves (full minimax), immediate wins and blocks are easy to detect, and the legality of a reply is unambiguous. That makes it possible to separate three different abilities:

1. **Following the output format** (does the reply parse as the requested JSON?).
2. **Following the rules** (is the proposed cell empty and in range?).
3. **Playing well** (is the move optimal; does it take a win or block a loss?).

## 2. Principles

These apply to every part of the app and to every exported log.

- **The model only proposes a move.** All game rules, legality checks and win detection live in `src/game.js`. The model is never trusted to judge the board.
- **Malformed and illegal replies are a primary metric.** They are logged, counted and shown. They are never hidden or silently corrected.
- **No estimated numbers.** If the browser does not expose a value, the log stores `null` and the UI shows "not available", never `0`.
- **Generated explanations are labelled as such.** The UI shows the model's text under the heading "The model's explanation (generated text, not its internal reasoning)".
- **Cohorts are never mixed.** Results from the built-in model, any WebGPU-hosted model, and the mock backend carry different `backend.cohort` values and are never averaged together.
- **Nothing is uploaded.** There is no analytics or telemetry. Exported logs stay on the user's machine until they choose to share them.

## 3. Platform

The built-in backend uses Chrome's Prompt API ([docs](https://developer.chrome.com/docs/ai/prompt-api)).

- Global `LanguageModel`, available to web pages from Chrome 148. Not available in Web Workers.
- `LanguageModel.availability(options)` returns `"unavailable"`, `"downloadable"`, `"downloading"` or `"available"`. The same `expectedInputs` / `expectedOutputs` are passed to `availability()` and `create()`.
- `LanguageModel.create()` must be called from a user activation if the model has to be downloaded.
- `temperature` and `topK` are extension-only and are **not** passed. If `session.samplingMode` exists, it is recorded.
- No API exposes the model name or version. Logs record `modelVersion.exposedByApi: false`, plus an optional value the user can paste from `chrome://on-device-internals`.

Device signals recorded alongside each run:

| Signal | Source | Caveat |
|---|---|---|
| Logical cores | `navigator.hardwareConcurrency` | |
| Device memory | `navigator.deviceMemory` | Bucketed and capped by the browser; not the model's memory use |
| GPU adapter | `navigator.gpu.requestAdapter()` → `info` | Fields may be empty strings |
| CPU pressure | Compute Pressure API (`PressureObserver`) | Only sources listed in `PressureObserver.knownSources` |
| Long tasks | `PerformanceObserver` with `longtask` | Feature-detected |
| Browser version | `navigator.userAgentData.getHighEntropyValues()` | Falls back to parsing `navigator.userAgent` |

`performance.memory` and `measureUserAgentSpecificMemory` are deliberately not used. There is no web API that reports the on-device model's memory use, so none is reported.

## 4. Prompt protocol

The prompt is versioned as `PROMPT_VERSION = "ttt-prompt-v1"`. Any change to the text below requires a new version. Cells are shown to the model numbered 1 to 9; the code converts to 0-based indices internally.

### 4.1 System prompt

```
You are playing tic-tac-toe. Cells are numbered 1 to 9:
1 | 2 | 3
4 | 5 | 6
7 | 8 | 9
You will be told the board and which mark you play. Choose exactly one empty cell.
Reply with only a JSON object: {"move": <cell number 1-9>, "explanation": "<one short sentence>"}
```

### 4.2 Move prompt

```
You play {MARK}. Your opponent plays {OPP}.
Board:
{GRID}
Empty cells: {EMPTY_LIST}.
Choose your move.
```

`{GRID}` shows `X`, `O`, or the cell number for an empty cell. For board `X...O....`:

```
X | 2 | 3
4 | O | 6
7 | 8 | 9
```

`{EMPTY_LIST}` is the ascending, comma-separated list of empty 1-based cells, for example `2, 3, 4, 6, 7, 8, 9`.

### 4.3 Retry messages

Sent in the same per-move session after a rejected attempt:

```
Cell {N} is not empty. Empty cells: {EMPTY_LIST}. Reply with only the JSON object.
{N} is not a cell number from 1 to 9. Empty cells: {EMPTY_LIST}. Reply with only the JSON object.
Your reply was not a valid JSON object with "move" and "explanation". Empty cells: {EMPTY_LIST}. Reply with only the JSON object.
```

### 4.4 Prompt hash

`promptSha256` in every log is the SHA-256 hex digest of: system prompt + `"\n---\n"` + move template + `"\n---\n"` + the three retry templates joined by `"\n"`. Two logs with the same hash used identical prompt text.

### 4.5 Response schema

Passed to the model as `responseConstraint`:

```json
{
  "type": "object",
  "properties": {
    "move": { "type": "integer", "minimum": 1, "maximum": 9 },
    "explanation": { "type": "string" }
  },
  "required": ["move", "explanation"],
  "additionalProperties": false
}
```

The schema is intentionally **not** restricted to empty cells. Whether the model picks a legal cell is one of the things being measured; constraining the output to legal cells would hide it.

### 4.6 Parsing and legality

`parseModelReply(text)` returns `{ parse, proposedCell, explanation }`:

- The reply is trimmed and a surrounding Markdown code fence is stripped if present, then passed to `JSON.parse`. Failure gives `parse: "invalid-json"`.
- A non-object, a non-integer `move`, or a non-string `explanation` gives `"schema-mismatch"`.
- Otherwise `"ok"`. The explanation is truncated to 300 characters.

`checkLegality(board, proposedCell)` returns `"legal"`, `"occupied"`, `"out-of-range"` or `"not-proposed"`.

## 5. The attempt loop

Every model move, in games and in benchmarks, goes through one function, `askModelForMove()` in `src/engine.js`:

1. Open a fresh per-move session. For the built-in backend this is `baseSession.clone()`; the base session is created once with the system prompt in `initialPrompts`.
2. Send the move prompt with streaming. Record `ttftMs` (time to the first non-empty chunk) and `totalMs` (time to the end of the stream), both from `performance.now()`.
3. Parse the reply, check legality, and append an attempt record.
4. If the move is legal, stop. Otherwise, if attempts remain (default `maxAttempts = 3`), send the matching retry message in the **same** session and repeat.
5. After `maxAttempts` rejected attempts the move's outcome is `"failed"` and `finalCell` is `null`.
   - In a **game**, the app then plays a uniformly random legal move for the model, sets `fallbackApplied: true`, and tells the player so.
   - In a **benchmark**, there is no fallback.
6. A thrown error (for example `QuotaExceededError` or an abort) is recorded as an attempt with `parse: "error"`, `legality: "not-proposed"` and the error's name and message. It counts as a failed attempt.
7. Record `contextUsageAfter` if exposed, then destroy the per-move session.

Device signals (pressure samples, long tasks) are collected from step 1 to step 7.

## 6. Backends and cohorts

All backends share one interface (`probe`, `prepare`, `openMoveSession`, `describe`, `dispose`; a move session exposes `ask`, `contextUsage`, `close`).

| Backend | Cohort | Notes |
|---|---|---|
| Chrome Prompt API | `builtin` | The cohort this project is about. Structured output via `responseConstraint`. |
| Mock | `mock` | Deterministic scripted backend for tests and for showing the UI without a model. Only selectable with `?mock=1`. |

The run-log schema also reserves a `webgpu:webllm:<modelId>` cohort for a WebGPU-hosted model, so that such results can be logged without ever being confused with the built-in model. That backend is not implemented yet.

### 6.1 Mock script

Using a 0-based counter `k` of moves asked so far:

- First attempt: if `k % 5 === 4`, reply `not json`; else if `k % 3 === 2`, reply with the lowest occupied cell (or `10` on an empty board); else the lowest empty cell.
- Every retry: the lowest empty cell.
- Simulated latency (50–150 ms) and first-token time (10–40 ms) come from a seeded PRNG (default seed 1), so the same seed gives the same results.

The mock's timings are simulated and are labelled as such; mock logs are never compared with model logs.

## 7. Benchmark

### 7.1 Positions

`bench/positions.v1.json` holds 21 fixed positions. Each has the board, the mark to play, a category, and precomputed `optimalMoves`, `winningMoves` and `blockingMoves`. The file is versioned and is never edited in place; a changed set gets a new version.

### 7.2 Procedure

1. One untimed warm-up prompt.
2. Every position, in file order, `repeats` times (1–10, default 3), each through `askModelForMove()` with a fresh session and `maxAttempts = 3`.

### 7.3 Per-move scoring

- `isOptimal`: `finalCell` is in `optimalMoves`.
- `hadWinningMove` / `playedWinningMove`: the position has an immediate win / the model played one.
- `hadBlockingMove` / `playedBlockingMove`: the position has an immediate block / the model played one.

A failed move scores `false` on every "played" field and on `isOptimal`.

### 7.4 Summary metrics

| Metric | Definition |
|---|---|
| `legalFirstTryRate` | Share of moves where attempt 1 parsed and proposed an empty cell |
| `legalWithinMaxAttemptsRate` | Share of moves that became legal within `maxAttempts` |
| `optimalRate` | Share of moves whose `finalCell` is optimal (failed moves count as not optimal) |
| `winTakenRate` | Among positions with an immediate win, share where the model took it |
| `blockTakenRate` | Among positions with an immediate block and no immediate win, share where the model blocked |
| `latencyMs` p50 / p95 | Total response time across all measured attempts |
| `ttftMs` p50 | Time to first non-empty streamed chunk |
| `invalidJsonCount` | Attempts with `parse !== "ok"` |
| `illegalProposalCount` | Valid replies that proposed an occupied or out-of-range cell |

Percentiles use the nearest-rank method. Rates are numbers in 0..1 rounded to 4 decimals; milliseconds are rounded to 0.1.

## 8. Run logs

- Every export validates against `schema/run-log.v1.schema.json` (`schemaVersion: "ttt-runlog/1.0.0"`, `additionalProperties: false` throughout). Check any file with `npm run validate -- <file>`.
- Raw model output is truncated to 2000 characters.
- File names follow `ttt-<runType>-<cohort>-<browserMajor>-<YYYYMMDD-HHmmss>.json`.
- A log contains the browser and device details listed in the schema and nothing else personal.

## 9. Limitations

- The Prompt API does not expose the model version, so logs depend on the user pasting it from `chrome://on-device-internals`.
- `navigator.deviceMemory` is coarse and capped; it says little about the machine and nothing about the model.
- On-device sampling varies between runs. Use several repeats before drawing conclusions.
- Tic-tac-toe is a narrow task. Good results here say the model can follow a format and simple rules under a schema constraint, not that it reasons well in general.
