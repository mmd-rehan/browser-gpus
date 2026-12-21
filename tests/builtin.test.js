import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import { createBuiltinBackend } from "../src/backends/builtin.js";
import { askModelForMove } from "../src/engine.js";
import { RESPONSE_SCHEMA, SYSTEM_PROMPT } from "../src/prompt.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const schemaPath = resolve(__dirname, "../schema/run-log.v1.schema.json");
const runLogSchema = JSON.parse(readFileSync(schemaPath, "utf8"));

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateMove = ajv.compile(runLogSchema.properties.moves.items);
const validateBackend = ajv.compile(runLogSchema.properties.backend);

/**
 * Helper: creates an async iterable yielding chunks.
 * @param {string[]} chunks
 */
function makeStream(chunks) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) {
        yield c;
      }
    },
  };
}

test("builtin.probe() with no LanguageModel returns apiPresent false", async () => {
  const backend = createBuiltinBackend({ languageModel: undefined });
  const res = await backend.probe();
  assert.equal(res.apiPresent, false);
  assert.equal(res.availability, null);
  assert.equal(validateBackend(backend.describe()), true);
});

test("builtin.probe() and prepare() pass matching expectedInputs/expectedOutputs and never pass temperature/topK", async () => {
  /** @type {any} */
  let availabilityOpts = null;
  /** @type {any} */
  let createOpts = null;

  const fakeLM = {
    async availability(opts) {
      availabilityOpts = opts;
      return "available";
    },
    async create(opts) {
      createOpts = opts;
      return {
        contextWindow: 4096,
        samplingMode: "default",
        async clone() {
          return {
            contextUsage: 120,
            promptStreaming() {
              return makeStream(['{"move":2,"explanation":"Take 2."}']);
            },
            destroy() {},
          };
        },
        destroy() {},
      };
    },
  };

  const backend = createBuiltinBackend({ languageModel: fakeLM });
  const probeRes = await backend.probe();
  assert.equal(probeRes.apiPresent, true);
  assert.equal(probeRes.availability, "available");

  await backend.prepare();

  assert.deepEqual(createOpts.expectedInputs, availabilityOpts.expectedInputs);
  assert.deepEqual(createOpts.expectedOutputs, availabilityOpts.expectedOutputs);
  assert.deepEqual(createOpts.initialPrompts, [
    { role: "system", content: SYSTEM_PROMPT },
  ]);
  assert.equal("temperature" in createOpts, false);
  assert.equal("topK" in createOpts, false);

  const desc = backend.describe();
  assert.equal(desc.id, "builtin-prompt-api");
  assert.equal(desc.cohort, "builtin");
  assert.equal(desc.samplingMode, "default");
  assert.equal(desc.contextWindow, 4096);
  assert.equal(desc.structuredOutput, "responseConstraint");
  assert.equal(desc.modelVersion.exposedByApi, false);
  assert.equal(validateBackend(desc), true, JSON.stringify(validateBackend.errors));

  await backend.dispose();
});

test("builtin.openMoveSession() calls clone(), ask() uses promptStreaming + responseConstraint, close() calls destroy()", async () => {
  let cloneCount = 0;
  let destroyCount = 0;
  /** @type {any} */
  let capturedPromptOpts = null;

  const fakeLM = {
    async availability() {
      return "available";
    },
    async create() {
      return {
        async clone() {
          cloneCount += 1;
          return {
            contextUsage: 256,
            promptStreaming(_text, opts) {
              capturedPromptOpts = opts;
              return makeStream(['{"move": 2, ', '"explanation": "Open cell."}']);
            },
            destroy() {
              destroyCount += 1;
            },
          };
        },
        destroy() {},
      };
    },
  };

  const backend = createBuiltinBackend({ languageModel: fakeLM });
  await backend.probe();
  await backend.prepare();

  const session = await backend.openMoveSession();
  assert.equal(cloneCount, 1);

  const res = await session.ask("prompt text", { schema: RESPONSE_SCHEMA });
  assert.equal(res.text, '{"move": 2, "explanation": "Open cell."}');
  assert.equal(typeof res.ttftMs, "number");
  assert.equal(typeof res.totalMs, "number");
  assert.deepEqual(capturedPromptOpts.responseConstraint, RESPONSE_SCHEMA);
  assert.equal(session.contextUsage(), 256);

  await session.close();
  assert.equal(destroyCount, 1);

  await backend.dispose();
});

test("QuotaExceededError from fake LanguageModel reaches askModelForMove as parse error", async () => {
  let cloneCalls = 0;
  const fakeLM = {
    async availability() {
      return "available";
    },
    async create() {
      return {
        async clone() {
          cloneCalls += 1;
          const callNum = cloneCalls;
          return {
            contextUsage: 100,
            promptStreaming() {
              if (callNum === 1) {
                const err = new Error("Session quota exceeded");
                err.name = "QuotaExceededError";
                throw err;
              }
              return makeStream(['{"move": 2, "explanation": "Recovered."}']);
            },
            destroy() {},
          };
        },
        destroy() {},
      };
    },
  };

  const backend = createBuiltinBackend({ languageModel: fakeLM });
  await backend.probe();
  await backend.prepare();

  const { record, cellToPlay } = await askModelForMove({
    backend,
    board: "X...O....",
    modelMark: "X",
    maxAttempts: 3,
    mode: "game",
  });

  assert.equal(validateMove(record), true, JSON.stringify(validateMove.errors));
  assert.equal(record.attempts[0].parse, "error");
  assert.equal(record.attempts[0].legality, "not-proposed");
  assert.deepEqual(record.attempts[0].error, {
    name: "QuotaExceededError",
    message: "Session quota exceeded",
  });
  assert.equal(record.outcome, "legal-after-retry");
  assert.equal(record.finalCell, 1);
  assert.equal(cellToPlay, 1);

  await backend.dispose();
});
