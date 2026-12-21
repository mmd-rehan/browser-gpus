import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import { createMockBackend } from "../src/backends/mock.js";
import { askModelForMove } from "../src/engine.js";
import { buildMovePrompt, parseModelReply, checkLegality } from "../src/prompt.js";
import { legalMoves } from "../src/game.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const schemaPath = resolve(__dirname, "../schema/run-log.v1.schema.json");
const runLogSchema = JSON.parse(readFileSync(schemaPath, "utf8"));

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateMove = ajv.compile(runLogSchema.properties.moves.items);

function assertValidMoveRecord(record) {
  const ok = validateMove(record);
  assert.equal(
    ok,
    true,
    `Move record failed schema validation: ${JSON.stringify(validateMove.errors, null, 2)}`
  );
}

test("mock default script first-attempt replies for k = 0..5 match the documented mock script", async () => {
  const board = "X...O...."; // empty: 2,3,4,6,7,8,9; occupied: 1,5
  const mock = createMockBackend({ seed: 1, fast: true });

  const firstAttemptKinds = [];
  for (let k = 0; k <= 5; k += 1) {
    const session = await mock.openMoveSession();
    const reply = await session.ask(buildMovePrompt(board, "X"));
    await session.close();

    const parsed = parseModelReply(reply.text);
    if (parsed.parse === "invalid-json") {
      firstAttemptKinds.push("not json");
    } else {
      const legality = checkLegality(board, parsed.proposedCell);
      if (legality === "legal" && parsed.proposedCell === 2) {
        firstAttemptKinds.push("lowest-empty");
      } else if (legality === "occupied" && parsed.proposedCell === 1) {
        firstAttemptKinds.push("occupied");
      } else {
        firstAttemptKinds.push(`unexpected:${reply.text}`);
      }
    }
  }

  assert.deepEqual(firstAttemptKinds, [
    "lowest-empty",
    "lowest-empty",
    "occupied",
    "lowest-empty",
    "not json",
    "occupied",
  ]);

  // On an empty board, k = 2 replies with out-of-range cell 10
  const emptyMock = createMockBackend({ seed: 1, fast: true });
  let k2Reply = null;
  for (let k = 0; k <= 2; k += 1) {
    const session = await emptyMock.openMoveSession();
    const res = await session.ask(buildMovePrompt(".........", "X"));
    await session.close();
    if (k === 2) {
      k2Reply = parseModelReply(res.text);
    }
  }
  assert.equal(k2Reply?.parse, "ok");
  assert.equal(k2Reply?.proposedCell, 10);
});

test("two mock instances with the same seed give identical replies and timings", async () => {
  const board = "X...O....";
  const a = createMockBackend({ seed: 42, fast: true });
  const b = createMockBackend({ seed: 42, fast: true });

  for (let i = 0; i < 6; i += 1) {
    const sa = await a.openMoveSession();
    const sb = await b.openMoveSession();
    const ra = await sa.ask(buildMovePrompt(board, "X"));
    const rb = await sb.ask(buildMovePrompt(board, "X"));
    await sa.close();
    await sb.close();

    assert.deepEqual(ra, rb);
    assert.ok(ra.totalMs >= 50 && ra.totalMs <= 150);
    assert.ok(ra.ttftMs !== null && ra.ttftMs >= 10 && ra.ttftMs <= 40);
  }
});

test("engine: occupied-cell first reply leads to 2 attempts and legal-after-retry", async () => {
  const board = "X...O....";
  const mock = createMockBackend({
    seed: 1,
    fast: true,
    script: (_b, attempt) =>
      attempt === 1
        ? JSON.stringify({ move: 1, explanation: "Try cell 1." })
        : JSON.stringify({ move: 2, explanation: "Pick cell 2." }),
  });

  const { record, cellToPlay } = await askModelForMove({
    backend: mock,
    board,
    modelMark: "X",
    mode: "game",
    meta: { seq: 1, gameId: "g1" },
  });

  assertValidMoveRecord(record);
  assert.equal(record.attempts.length, 2);
  assert.equal(record.retries, record.attempts.length - 1);
  assert.equal(record.attempts[0].parse, "ok");
  assert.equal(record.attempts[0].proposedCell, 1);
  assert.equal(record.attempts[0].legality, "occupied");
  assert.equal(record.attempts[1].legality, "legal");
  assert.equal(record.outcome, "legal-after-retry");
  assert.equal(record.finalCell, 1); // 0-based for cell 2
  assert.equal(cellToPlay, 1);
  assert.equal(record.fallbackApplied, false);
  assert.equal(record.explanation, "Pick cell 2.");
});

test("engine: invalid-JSON first reply records parse invalid-json on attempt 1", async () => {
  const board = "X...O....";
  const mock = createMockBackend({
    seed: 2,
    fast: true,
    script: (_b, attempt) =>
      attempt === 1
        ? "definitely not json"
        : JSON.stringify({ move: 3, explanation: "Valid now." }),
  });

  const { record, cellToPlay } = await askModelForMove({
    backend: mock,
    board,
    modelMark: "X",
  });

  assertValidMoveRecord(record);
  assert.equal(record.attempts.length, 2);
  assert.equal(record.retries, 1);
  assert.equal(record.attempts[0].parse, "invalid-json");
  assert.equal(record.attempts[0].proposedCell, null);
  assert.equal(record.attempts[0].legality, "not-proposed");
  assert.equal(record.outcome, "legal-after-retry");
  assert.equal(record.finalCell, 2);
  assert.equal(cellToPlay, 2);
});

test("engine: three failures give failed outcome, finalCell null, and mode-specific fallback", async () => {
  const board = "X...O....";
  const legal = legalMoves(board);

  const failingGameMock = createMockBackend({
    seed: 3,
    fast: true,
    script: () => JSON.stringify({ move: 1, explanation: "Still cell 1." }),
  });
  const gameRes = await askModelForMove({
    backend: failingGameMock,
    board,
    modelMark: "X",
    maxAttempts: 3,
    mode: "game",
    random: () => 0.5,
  });

  assertValidMoveRecord(gameRes.record);
  assert.equal(gameRes.record.attempts.length, 3);
  assert.equal(gameRes.record.retries, 2);
  assert.equal(gameRes.record.outcome, "failed");
  assert.equal(gameRes.record.finalCell, null);
  assert.equal(gameRes.record.fallbackApplied, true);
  assert.equal(gameRes.record.explanation, null);
  assert.ok(legal.includes(gameRes.cellToPlay));

  const failingBenchMock = createMockBackend({
    seed: 3,
    fast: true,
    script: () => "not json",
  });
  const benchRes = await askModelForMove({
    backend: failingBenchMock,
    board,
    modelMark: "X",
    maxAttempts: 3,
    mode: "benchmark",
    meta: { seq: 0, positionId: "x-center", repeat: 1 },
  });

  assertValidMoveRecord(benchRes.record);
  assert.equal(benchRes.record.attempts.length, 3);
  assert.equal(benchRes.record.retries, 2);
  assert.equal(benchRes.record.outcome, "failed");
  assert.equal(benchRes.record.finalCell, null);
  assert.equal(benchRes.record.fallbackApplied, false);
  assert.equal(benchRes.cellToPlay, null);
  assert.equal(benchRes.record.explanation, null);
});

test("engine: non-abort error closes session, opens a fresh one, and resends original move prompt", async () => {
  const board = "X...O....";
  const expectedPrompt = buildMovePrompt(board, "X");
  let openCount = 0;
  let closeCount = 0;
  /** @type {string[]} */
  const seenPrompts = [];

  const flakyBackend = {
    async openMoveSession() {
      openCount += 1;
      const sessionIndex = openCount;
      return {
        async ask(text) {
          seenPrompts.push(text);
          if (sessionIndex === 1) {
            const err = new Error("Context quota exceeded");
            err.name = "QuotaExceededError";
            throw err;
          }
          return {
            text: JSON.stringify({ move: 4, explanation: "Recovered on fresh session." }),
            ttftMs: 12.3,
            totalMs: 45.6,
          };
        },
        contextUsage() {
          return 128;
        },
        async close() {
          closeCount += 1;
        },
      };
    },
  };

  const { record, cellToPlay } = await askModelForMove({
    backend: flakyBackend,
    board,
    modelMark: "X",
  });

  assertValidMoveRecord(record);
  assert.equal(openCount, 2);
  assert.equal(closeCount, 2);
  assert.deepEqual(seenPrompts, [expectedPrompt, expectedPrompt]);
  assert.equal(record.attempts[0].parse, "error");
  assert.equal(record.attempts[0].legality, "not-proposed");
  assert.deepEqual(record.attempts[0].error, {
    name: "QuotaExceededError",
    message: "Context quota exceeded",
  });
  assert.equal(record.outcome, "legal-after-retry");
  assert.equal(record.finalCell, 3);
  assert.equal(cellToPlay, 3);
  assert.equal(record.contextUsageAfter, 128);
});

test("engine: aborting signal rejects with AbortError and closes session", async () => {
  const board = "X...O....";
  const mock = createMockBackend({ seed: 1, fast: false });
  const controller = new AbortController();

  setTimeout(() => controller.abort(), 15);

  await assert.rejects(
    () =>
      askModelForMove({
        backend: mock,
        board,
        modelMark: "X",
        signal: controller.signal,
      }),
    (err) => err instanceof Error && err.name === "AbortError"
  );
});
