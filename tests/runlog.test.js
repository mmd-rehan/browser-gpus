import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import {
  emptyBoard,
  toMove,
  legalMoves,
  applyMove,
  winner,
  isTerminal,
} from "../src/game.js";
import { promptSha256 } from "../src/prompt.js";
import { createMockBackend } from "../src/backends/mock.js";
import { askModelForMove } from "../src/engine.js";
import { detectEnvironment } from "../src/env.js";
import {
  createRunLog,
  addMove,
  addGame,
  finalize,
  buildExportFilename,
} from "../src/runlog.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const schemaPath = resolve(__dirname, "../schema/run-log.v1.schema.json");
const runLogSchema = JSON.parse(readFileSync(schemaPath, "utf8"));

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateRunLog = ajv.compile(runLogSchema);

test("3 complete mock games through engine + runlog validate against full schema with zero errors", async () => {
  const mock = createMockBackend({ seed: 7, fast: true });
  await mock.prepare();
  const environment = await detectEnvironment();
  const sha = await promptSha256();

  const log = createRunLog({
    runType: "game",
    promptSha256: sha,
    positionSetVersion: null,
    environment,
    backend: mock.describe(),
    settings: {
      maxAttempts: 3,
      repeats: 1,
      sessionStrategy: "fresh-clone-per-move",
      streaming: true,
      modelMarkInGames: "O",
      warmupPrompts: 0,
    },
    notes: "3-game mock test",
  });

  let seq = 0;
  for (let g = 1; g <= 3; g += 1) {
    const gameId = `game-${g}`;
    const humanMark = "X";
    const modelMark = "O";
    let board = emptyBoard();
    let moveCount = 0;

    while (!isTerminal(board)) {
      const turn = toMove(board);
      if (turn === humanMark) {
        // Deterministic human plays highest-indexed legal move
        const moves = legalMoves(board);
        const cell = moves[moves.length - 1];
        board = applyMove(board, cell, humanMark);
        moveCount += 1;
      } else {
        const { record, cellToPlay } = await askModelForMove({
          backend: mock,
          board,
          modelMark,
          maxAttempts: 3,
          mode: "game",
          meta: { seq, gameId, positionId: null, repeat: null },
        });
        seq += 1;
        addMove(log, record);
        assert.notEqual(cellToPlay, null);
        board = applyMove(board, cellToPlay, modelMark);
        moveCount += 1;
      }
    }

    const w = winner(board);
    const result =
      w === humanMark ? "human-win" : w === modelMark ? "model-win" : "draw";
    addGame(log, { gameId, humanMark, modelMark, result, moveCount });
  }

  finalize(log, { userReportedModelVersion: null });

  const valid = validateRunLog(log);
  assert.equal(
    valid,
    true,
    `Run log failed schema validation: ${JSON.stringify(validateRunLog.errors, null, 2)}`
  );
  assert.equal(log.games.length, 3);
  assert.ok(log.moves.length >= 6);
  assert.equal(log.summary.modelMoves, log.moves.length);
  assert.equal(log.backend.modelVersion.exposedByApi, false);

  const fname = buildExportFilename(log);
  assert.match(fname, /^ttt-game-mock-[a-zA-Z0-9._-]+-\d{8}-\d{6}\.json$/);
});
