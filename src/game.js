/**
 * Pure Tic-tac-toe game rules and full minimax solver.
 * Board representation: 9-char row-major string of 'X', 'O', or '.' (index 0 = top-left).
 * X always moves first.
 */

/** @type {readonly (readonly [number, number, number])[]} */
export const WINNING_LINES = Object.freeze([
  Object.freeze([0, 1, 2]),
  Object.freeze([3, 4, 5]),
  Object.freeze([6, 7, 8]),
  Object.freeze([0, 3, 6]),
  Object.freeze([1, 4, 7]),
  Object.freeze([2, 5, 8]),
  Object.freeze([0, 4, 8]),
  Object.freeze([2, 4, 6]),
]);

/**
 * Returns an empty 3x3 board string.
 * @returns {string}
 */
export function emptyBoard() {
  return ".........";
}

/**
 * Counts X and O pieces on a board string.
 * @param {string} board
 * @returns {{ xCount: number, oCount: number, validChars: boolean }}
 */
function countPieces(board) {
  let xCount = 0;
  let oCount = 0;
  let validChars = true;
  for (let i = 0; i < board.length; i += 1) {
    const ch = board[i];
    if (ch === "X") {
      xCount += 1;
    } else if (ch === "O") {
      oCount += 1;
    } else if (ch !== ".") {
      validChars = false;
    }
  }
  return { xCount, oCount, validChars };
}

/**
 * Checks whether a specific mark has at least one completed winning line.
 * @param {string} board
 * @param {"X" | "O"} mark
 * @returns {boolean}
 */
function hasWinningLine(board, mark) {
  for (const [a, b, c] of WINNING_LINES) {
    if (board[a] === mark && board[b] === mark && board[c] === mark) {
      return true;
    }
  }
  return false;
}

/**
 * Returns the 3-cell indices of the first winning line on the board, or null.
 * @param {string} board
 * @returns {readonly [number, number, number] | null}
 */
export function winningLine(board) {
  if (typeof board !== "string" || board.length !== 9) {
    return null;
  }
  for (const line of WINNING_LINES) {
    const [a, b, c] = line;
    const mark = board[a];
    if ((mark === "X" || mark === "O") && board[b] === mark && board[c] === mark) {
      return line;
    }
  }
  return null;
}

/**
 * Returns the winner ("X" or "O") or null if no player has three in a row.
 * @param {string} board
 * @returns {"X" | "O" | null}
 */
export function winner(board) {
  const line = winningLine(board);
  if (!line) {
    return null;
  }
  return /** @type {"X" | "O"} */ (board[line[0]]);
}

/**
 * Returns true if the board is full with no winner.
 * @param {string} board
 * @returns {boolean}
 */
export function isDraw(board) {
  if (typeof board !== "string" || board.length !== 9) {
    return false;
  }
  return winner(board) === null && !board.includes(".");
}

/**
 * Returns true if the game has ended in a win or draw.
 * @param {string} board
 * @returns {boolean}
 */
export function isTerminal(board) {
  if (typeof board !== "string" || board.length !== 9) {
    return false;
  }
  return winner(board) !== null || !board.includes(".");
}

/**
 * Validates that a board has length 9, valid characters, legal turn counts,
 * at most one winner, and piece counts consistent with any winner.
 * @param {string} board
 * @returns {boolean}
 */
export function isValidBoard(board) {
  if (typeof board !== "string" || board.length !== 9) {
    return false;
  }
  const { xCount, oCount, validChars } = countPieces(board);
  if (!validChars) {
    return false;
  }
  if (xCount !== oCount && xCount !== oCount + 1) {
    return false;
  }
  const xWins = hasWinningLine(board, "X");
  const oWins = hasWinningLine(board, "O");
  if (xWins && oWins) {
    return false;
  }
  if (xWins && xCount !== oCount + 1) {
    return false;
  }
  if (oWins && xCount !== oCount) {
    return false;
  }
  return true;
}

/**
 * Determines which player moves next from piece counts (X moves first).
 * Throws if the board has invalid piece counts.
 * @param {string} board
 * @returns {"X" | "O"}
 */
export function toMove(board) {
  if (typeof board !== "string" || board.length !== 9) {
    throw new Error("Board must be a 9-character string.");
  }
  const { xCount, oCount, validChars } = countPieces(board);
  if (!validChars) {
    throw new Error("Board contains invalid characters.");
  }
  if (xCount === oCount) {
    return "X";
  }
  if (xCount === oCount + 1) {
    return "O";
  }
  throw new Error(`Invalid piece counts: X=${xCount}, O=${oCount}.`);
}

/**
 * Returns 0-based indices of all legal moves in ascending order.
 * Returns an empty array if the board is terminal.
 * @param {string} board
 * @returns {number[]}
 */
export function legalMoves(board) {
  if (typeof board !== "string" || board.length !== 9) {
    throw new Error("Board must be a 9-character string.");
  }
  if (isTerminal(board)) {
    return [];
  }
  /** @type {number[]} */
  const moves = [];
  for (let i = 0; i < 9; i += 1) {
    if (board[i] === ".") {
      moves.push(i);
    }
  }
  return moves;
}

/**
 * Applies a move and returns the resulting board string.
 * Throws if the move is out of range, on an occupied cell, on a terminal board,
 * or uses an invalid/out-of-turn mark.
 * @param {string} board
 * @param {number} cell 0-based cell index (0..8)
 * @param {"X" | "O"} mark
 * @returns {string}
 */
export function applyMove(board, cell, mark) {
  if (typeof board !== "string" || board.length !== 9) {
    throw new Error("Board must be a 9-character string.");
  }
  if (!Number.isInteger(cell) || cell < 0 || cell > 8) {
    throw new RangeError(`Cell index out of range: ${cell}`);
  }
  if (mark !== "X" && mark !== "O") {
    throw new Error(`Invalid mark: ${mark}`);
  }
  if (isTerminal(board)) {
    throw new Error("Cannot apply a move to a terminal board.");
  }
  if (board[cell] !== ".") {
    throw new Error(`Cell ${cell} is already occupied.`);
  }
  const expected = toMove(board);
  if (mark !== expected) {
    throw new Error(`It is ${expected}'s turn, not ${mark}'s.`);
  }
  return board.slice(0, cell) + mark + board.slice(cell + 1);
}

/** @type {Map<string, number>} */
const minimaxCache = new Map();

/**
 * Negamax value from the perspective of the side to move:
 * +1 = forced win, 0 = forced draw, -1 = forced loss.
 * @param {string} board
 * @returns {number}
 */
function negamax(board) {
  const cached = minimaxCache.get(board);
  if (cached !== undefined) {
    return cached;
  }

  const w = winner(board);
  if (w !== null) {
    // The previous player just completed three in a row, so the current player has lost.
    minimaxCache.set(board, -1);
    return -1;
  }
  if (!board.includes(".")) {
    minimaxCache.set(board, 0);
    return 0;
  }

  const player = toMove(board);
  let best = -Infinity;
  for (let i = 0; i < 9; i += 1) {
    if (board[i] === ".") {
      const next = board.slice(0, i) + player + board.slice(i + 1);
      const score = -negamax(next);
      if (score > best) {
        best = score;
        if (best === 1) {
          break;
        }
      }
    }
  }

  minimaxCache.set(board, best);
  return best;
}

/**
 * Returns every legal move (0-based indices, ascending) that preserves the best
 * game-theoretic outcome for the side to move (full minimax, no depth limit).
 * @param {string} board
 * @returns {number[]}
 */
export function minimaxOptimalMoves(board) {
  if (!isValidBoard(board)) {
    throw new Error(`Invalid board: "${board}"`);
  }
  if (isTerminal(board)) {
    return [];
  }

  const player = toMove(board);
  const moves = legalMoves(board);
  let bestScore = -Infinity;
  /** @type {number[]} */
  const optimal = [];

  for (const cell of moves) {
    const next = board.slice(0, cell) + player + board.slice(cell + 1);
    const score = -negamax(next);
    if (score > bestScore) {
      bestScore = score;
      optimal.length = 0;
      optimal.push(cell);
    } else if (score === bestScore) {
      optimal.push(cell);
    }
  }

  return optimal;
}
