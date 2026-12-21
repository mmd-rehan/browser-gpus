import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import { createMockBackend } from "../src/backends/mock.js";
import { runBenchmark } from "../src/bench.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const positionsPath = resolve(__dirname, "../bench/positions.v1.json");
const schemaPath = resolve(__dirname, "../schema/run-log.v1.schema.json");
const positionsFile = JSON.parse(readFileSync(positionsPath, "utf8"));
const runLogSchema = JSON.parse(readFileSync(schemaPath, "utf8"));

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateRunLog = ajv.compile(runLogSchema);

test("full mock benchmark with repeats 2 produces 42 moves and validates with zero ajv errors", async () => {
  const mock1 = createMockBackend({ seed: 11, fast: true });
  await mock1.prepare();

  const log1 = await runBenchmark({
    backend: mock1,
    positions: positionsFile,
    repeats: 2,
    maxAttempts: 3,
    warmupPrompts: 1,
  });

  const valid = validateRunLog(log1);
  assert.equal(
    valid,
    true,
    `Benchmark log failed schema validation: ${JSON.stringify(validateRunLog.errors, null, 2)}`
  );
  assert.equal(log1.runType, "benchmark");
  assert.equal(log1.app.positionSetVersion, positionsFile.setVersion);
  assert.equal(log1.moves.length, 42);
  assert.deepEqual(log1.games, []);
  assert.equal(log1.summary.modelMoves, 42);
  assert.ok(Object.keys(log1.summary.byCategory).length > 0);

  // Two runs with the same seed give identical finalCell sequences
  const mock2 = createMockBackend({ seed: 11, fast: true });
  await mock2.prepare();
  const log2 = await runBenchmark({
    backend: mock2,
    positions: positionsFile,
    repeats: 2,
    maxAttempts: 3,
    warmupPrompts: 1,
  });

  assert.deepEqual(
    log1.moves.map((m) => m.finalCell),
    log2.moves.map((m) => m.finalCell)
  );
});

test("aborting benchmark mid-run returns a finalized, schema-valid partial log with stop note", async () => {
  const mock = createMockBackend({ seed: 5, fast: true });
  await mock.prepare();
  const controller = new AbortController();

  const log = await runBenchmark({
    backend: mock,
    positions: positionsFile,
    repeats: 2,
    maxAttempts: 3,
    warmupPrompts: 1,
    signal: controller.signal,
    onProgress({ phase, completed }) {
      if (phase === "running" && completed === 5) {
        controller.abort();
      }
    },
  });

  const valid = validateRunLog(log);
  assert.equal(
    valid,
    true,
    `Partial benchmark log failed schema validation: ${JSON.stringify(validateRunLog.errors, null, 2)}`
  );
  assert.equal(log.moves.length, 5);
  assert.equal(log.notes, "stopped by user after 5 of 42 moves");
  assert.equal(log.summary.modelMoves, 5);
});
