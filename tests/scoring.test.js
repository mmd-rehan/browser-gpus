import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import { scoreMove } from "../src/scoring.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const positionsPath = resolve(__dirname, "../bench/positions.v1.json");
const positionsFile = JSON.parse(readFileSync(positionsPath, "utf8"));
const winOverBlock = positionsFile.positions.find((p) => p.id === "win-over-block");

test('scoreMove on "win-over-block" (XX.OO.X.., O to move)', () => {
  assert.ok(winOverBlock, "win-over-block position must exist");
  assert.equal(winOverBlock.board, "XX.OO.X..");
  assert.equal(winOverBlock.toMove, "O");

  // Playing cell 5 wins immediately (optimal + winning)
  const winScore = scoreMove(winOverBlock, { finalCell: 5 });
  assert.deepEqual(winScore, {
    isOptimal: true,
    hadWinningMove: true,
    playedWinningMove: true,
    hadBlockingMove: true,
    playedBlockingMove: false,
  });

  // Playing cell 2 blocks but misses immediate win (not optimal)
  const blockScore = scoreMove(winOverBlock, { finalCell: 2 });
  assert.deepEqual(blockScore, {
    isOptimal: false,
    hadWinningMove: true,
    playedWinningMove: false,
    hadBlockingMove: true,
    playedBlockingMove: true,
  });

  // Failed move scores false on isOptimal and all played* fields
  const failedScore = scoreMove(winOverBlock, { finalCell: null });
  assert.equal(failedScore.isOptimal, false);
  assert.equal(failedScore.playedWinningMove, false);
  assert.equal(failedScore.playedBlockingMove, false);
  assert.equal(failedScore.hadWinningMove, true);
  assert.equal(failedScore.hadBlockingMove, true);
});
