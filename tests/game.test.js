import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  WINNING_LINES,
  emptyBoard,
  toMove,
  legalMoves,
  applyMove,
  winner,
  winningLine,
  isDraw,
  isTerminal,
  isValidBoard,
  minimaxOptimalMoves,
} from "../src/game.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const positionsPath = resolve(__dirname, "../bench/positions.v1.json");
const positionsFile = JSON.parse(readFileSync(positionsPath, "utf8"));

/**
 * Helper to construct a valid board where `mark` has won on `line`.
 * Adds filler opponent pieces on non-line squares so piece counts are legal.
 * @param {readonly [number, number, number]} line
 * @param {"X" | "O"} mark
 * @returns {string}
 */
function buildWinningBoard(line, mark) {
  const cells = Array(9).fill(".");
  for (const idx of line) {
    cells[idx] = mark;
  }
  const opp = mark === "X" ? "O" : "X";
  const neededOpp = mark === "X" ? 2 : 3;
  // Choose opponent cells that do not form a winning line.
  const candidates = [];
  for (let i = 0; i < 9; i += 1) {
    if (cells[i] === ".") {
      candidates.push(i);
    }
  }
  // Try combinations until valid.
  function pick(start, chosen) {
    if (chosen.length === neededOpp) {
      const attempt = cells.slice();
      for (const idx of chosen) {
        attempt[idx] = opp;
      }
      const str = attempt.join("");
      if (isValidBoard(str) && winner(str) === mark) {
        return str;
      }
      return null;
    }
    for (let i = start; i < candidates.length; i += 1) {
      chosen.push(candidates[i]);
      const found = pick(i + 1, chosen);
      if (found) {
        return found;
      }
      chosen.pop();
    }
    return null;
  }
  const board = pick(0, []);
  assert.ok(board, `Failed to construct valid winning board for ${mark} on ${line}`);
  return board;
}

test("emptyBoard returns 9 dots", () => {
  assert.equal(emptyBoard(), ".........");
  assert.equal(isValidBoard(emptyBoard()), true);
  assert.equal(toMove(emptyBoard()), "X");
  assert.deepEqual(legalMoves(emptyBoard()), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
});

test("all 8 winning lines are detected for both X and O", () => {
  assert.equal(WINNING_LINES.length, 8);
  for (const line of WINNING_LINES) {
    for (const mark of /** @type {const} */ (["X", "O"])) {
      const board = buildWinningBoard(line, mark);
      assert.equal(winner(board), mark, `Expected ${mark} to win on ${line} (${board})`);
      assert.deepEqual(winningLine(board), line);
      assert.equal(isDraw(board), false);
      assert.equal(isTerminal(board), true);
      assert.deepEqual(legalMoves(board), []);
    }
  }
});

test("draw detection", () => {
  const drawBoards = ["XOXOOXXXO", "XXOOOXXOX", "OXOXOXXOX"];
  for (const board of drawBoards) {
    assert.equal(isValidBoard(board), true);
    assert.equal(winner(board), null);
    assert.equal(winningLine(board), null);
    assert.equal(isDraw(board), true);
    assert.equal(isTerminal(board), true);
    assert.deepEqual(legalMoves(board), []);
  }
  // Non-terminal board is not a draw
  assert.equal(isDraw("XOXOOXX.O"), false);
});

test("applyMove applies legal moves and throws on occupied cells and out-of-range indices", () => {
  const b1 = applyMove(emptyBoard(), 4, "X");
  assert.equal(b1, "....X....");
  const b2 = applyMove(b1, 0, "O");
  assert.equal(b2, "O...X....");

  // Occupied cell
  assert.throws(() => applyMove(b1, 4, "O"), /occupied/i);
  assert.throws(() => applyMove(b2, 0, "X"), /occupied/i);

  // Out-of-range indices
  assert.throws(() => applyMove(emptyBoard(), -1, "X"), RangeError);
  assert.throws(() => applyMove(emptyBoard(), 9, "X"), RangeError);
  assert.throws(() => applyMove(emptyBoard(), 1.5, "X"), RangeError);
  assert.throws(() => applyMove(emptyBoard(), Number.NaN, "X"), RangeError);

  // Wrong turn / terminal board
  assert.throws(() => applyMove(emptyBoard(), 0, "O"), /turn/i);
  assert.throws(() => applyMove("XXXOO....", 5, "O"), /terminal/i);
});

test("toMove derives side to move from piece counts", () => {
  assert.equal(toMove("........."), "X");
  assert.equal(toMove("X........"), "O");
  assert.equal(toMove("XO......."), "X");
  assert.equal(toMove("XOX......"), "O");
  assert.equal(toMove("XOXO....."), "X");
  assert.throws(() => toMove("XX......."), /Invalid piece counts/i);
  assert.throws(() => toMove("O........"), /Invalid piece counts/i);
});

test("isValidBoard rejects bad counts, invalid characters, wrong length, and two winners", () => {
  // Valid boards
  assert.equal(isValidBoard("........."), true);
  assert.equal(isValidBoard("X...O...."), true);
  assert.equal(isValidBoard("XXXOO...."), true);
  assert.equal(isValidBoard("OOOX.X.X."), true);

  // Bad piece counts
  assert.equal(isValidBoard("XX......."), false);
  assert.equal(isValidBoard("O........"), false);
  assert.equal(isValidBoard("OOX......"), false);
  assert.equal(isValidBoard("XXXXO...."), false);

  // Two winners
  assert.equal(isValidBoard("XXXOOO..."), false);
  assert.equal(isValidBoard("XO.XO.XO."), false);

  // Winner inconsistent with piece count
  assert.equal(isValidBoard("XXXOOO..X"), false); // both win
  assert.equal(isValidBoard("XXXOO.O.."), false); // X won but O moved afterwards (3 X, 3 O)
  assert.equal(isValidBoard("OOOXXXX.."), false); // O won but X moved afterwards (4 X, 3 O)

  // Invalid characters / length
  assert.equal(isValidBoard("........"), false);
  assert.equal(isValidBoard(".........."), false);
  assert.equal(isValidBoard("X...Z...."), false);
});

test("bench/positions.v1.json matches toMove, legalMoves, and minimaxOptimalMoves for all positions", () => {
  assert.ok(Array.isArray(positionsFile.positions));
  assert.equal(positionsFile.positions.length, 21);

  for (const pos of positionsFile.positions) {
    assert.equal(isValidBoard(pos.board), true, `Invalid board in position ${pos.id}`);
    assert.equal(
      toMove(pos.board),
      pos.toMove,
      `toMove mismatch for position ${pos.id} (${pos.board})`
    );
    assert.deepEqual(
      legalMoves(pos.board),
      pos.legal,
      `legalMoves mismatch for position ${pos.id} (${pos.board})`
    );
    assert.deepEqual(
      minimaxOptimalMoves(pos.board),
      pos.optimalMoves,
      `minimaxOptimalMoves mismatch for position ${pos.id} (${pos.board})`
    );
  }
});
