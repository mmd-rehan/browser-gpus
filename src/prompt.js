/**
 * Versioned prompt templates, JSON response schema, pure reply parser,
 * legality checker, and SHA-256 prompt hash (see docs/METHODOLOGY.md §4).
 */

export const PROMPT_VERSION = "ttt-prompt-v1";

export const SYSTEM_PROMPT = [
  "You are playing tic-tac-toe. Cells are numbered 1 to 9:",
  "1 | 2 | 3",
  "4 | 5 | 6",
  "7 | 8 | 9",
  "You will be told the board and which mark you play. Choose exactly one empty cell.",
  'Reply with only a JSON object: {"move": <cell number 1-9>, "explanation": "<one short sentence>"}',
].join("\n");

const MOVE_PROMPT_TEMPLATE = [
  "You play {MARK}. Your opponent plays {OPP}.",
  "Board:",
  "{GRID}",
  "Empty cells: {EMPTY_LIST}.",
  "Choose your move.",
].join("\n");

const RETRY_OCCUPIED_TEMPLATE =
  "Cell {N} is not empty. Empty cells: {EMPTY_LIST}. Reply with only the JSON object.";

const RETRY_OUT_OF_RANGE_TEMPLATE =
  "{N} is not a cell number from 1 to 9. Empty cells: {EMPTY_LIST}. Reply with only the JSON object.";

const RETRY_INVALID_JSON_TEMPLATE =
  'Your reply was not a valid JSON object with "move" and "explanation". Empty cells: {EMPTY_LIST}. Reply with only the JSON object.';

export const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    move: { type: "integer", minimum: 1, maximum: 9 },
    explanation: { type: "string" },
  },
  required: ["move", "explanation"],
  additionalProperties: false,
};

/**
 * Returns comma-separated ascending 1-based empty cell numbers.
 * @param {string} board
 * @returns {string}
 */
function formatEmptyList(board) {
  /** @type {number[]} */
  const empty = [];
  for (let i = 0; i < 9; i += 1) {
    if (board[i] === ".") {
      empty.push(i + 1);
    }
  }
  return empty.join(", ");
}

/**
 * Formats the 3x3 board grid using X, O, or 1-9 for empty cells.
 * @param {string} board
 * @returns {string}
 */
function formatGrid(board) {
  /** @type {string[]} */
  const rows = [];
  for (let r = 0; r < 3; r += 1) {
    const cells = [];
    for (let c = 0; c < 3; c += 1) {
      const idx = r * 3 + c;
      const ch = board[idx];
      cells.push(ch === "." ? String(idx + 1) : ch);
    }
    rows.push(cells.join(" | "));
  }
  return rows.join("\n");
}

/**
 * Builds the exact move prompt text (docs/METHODOLOGY.md §4.2).
 * @param {string} board 9-char board string
 * @param {"X" | "O"} modelMark
 * @returns {string}
 */
export function buildMovePrompt(board, modelMark) {
  const opp = modelMark === "X" ? "O" : "X";
  return MOVE_PROMPT_TEMPLATE.replace("{MARK}", modelMark)
    .replace("{OPP}", opp)
    .replace("{GRID}", formatGrid(board))
    .replace("{EMPTY_LIST}", formatEmptyList(board));
}

/**
 * Builds the exact retry message for a rejected attempt (docs/METHODOLOGY.md §4.3).
 * @param {"occupied" | "out-of-range" | "invalid-json" | "schema-mismatch"} kind
 * @param {string} board 9-char board string
 * @param {number | null | undefined} proposedCell
 * @returns {string}
 */
export function buildRetryMessage(kind, board, proposedCell) {
  const emptyList = formatEmptyList(board);
  if (kind === "occupied") {
    return RETRY_OCCUPIED_TEMPLATE.replace("{N}", String(proposedCell)).replace(
      "{EMPTY_LIST}",
      emptyList
    );
  }
  if (kind === "out-of-range") {
    return RETRY_OUT_OF_RANGE_TEMPLATE.replace(
      "{N}",
      String(proposedCell)
    ).replace("{EMPTY_LIST}", emptyList);
  }
  return RETRY_INVALID_JSON_TEMPLATE.replace("{EMPTY_LIST}", emptyList);
}

/**
 * Strips a single surrounding Markdown code fence if present.
 * @param {string} trimmed
 * @returns {string}
 */
function stripCodeFence(trimmed) {
  const match = trimmed.match(/^```(?:[a-zA-Z0-9_-]+)?\s*\r?\n([\s\S]*?)\r?\n```$/);
  if (match) {
    return match[1].trim();
  }
  return trimmed;
}

/**
 * Parses and validates raw model output against the strict response schema.
 * Does not coerce types and rejects extra keys.
 * @param {string} text
 * @returns {{
 *   parse: "ok" | "invalid-json" | "schema-mismatch",
 *   proposedCell: number | null,
 *   explanation: string | null
 * }}
 */
export function parseModelReply(text) {
  if (typeof text !== "string") {
    return { parse: "invalid-json", proposedCell: null, explanation: null };
  }
  const cleaned = stripCodeFence(text.trim());
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return { parse: "invalid-json", proposedCell: null, explanation: null };
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { parse: "schema-mismatch", proposedCell: null, explanation: null };
  }

  const obj = /** @type {Record<string, unknown>} */ (parsed);
  const keys = Object.keys(obj);
  if (
    keys.length !== 2 ||
    !Object.prototype.hasOwnProperty.call(obj, "move") ||
    !Object.prototype.hasOwnProperty.call(obj, "explanation")
  ) {
    return { parse: "schema-mismatch", proposedCell: null, explanation: null };
  }

  if (typeof obj.move !== "number" || !Number.isInteger(obj.move)) {
    return { parse: "schema-mismatch", proposedCell: null, explanation: null };
  }

  if (typeof obj.explanation !== "string") {
    return { parse: "schema-mismatch", proposedCell: null, explanation: null };
  }

  return {
    parse: "ok",
    proposedCell: obj.move,
    explanation: obj.explanation.slice(0, 300),
  };
}

/**
 * Checks legality of a 1-based proposedCell against a 9-char board string.
 * @param {string} board
 * @param {number | null | undefined} proposedCell
 * @returns {"legal" | "occupied" | "out-of-range" | "not-proposed"}
 */
export function checkLegality(board, proposedCell) {
  if (proposedCell === null || proposedCell === undefined) {
    return "not-proposed";
  }
  if (
    typeof proposedCell !== "number" ||
    !Number.isInteger(proposedCell) ||
    proposedCell < 1 ||
    proposedCell > 9
  ) {
    return "out-of-range";
  }
  if (board[proposedCell - 1] !== ".") {
    return "occupied";
  }
  return "legal";
}

/**
 * Computes the SHA-256 hex digest of the exact prompt templates (docs/METHODOLOGY.md §4.4).
 * Works in Node 20+ and browsers via globalThis.crypto.subtle.
 * @returns {Promise<string>}
 */
export async function promptSha256() {
  const payload =
    SYSTEM_PROMPT +
    "\n---\n" +
    MOVE_PROMPT_TEMPLATE +
    "\n---\n" +
    [
      RETRY_OCCUPIED_TEMPLATE,
      RETRY_OUT_OF_RANGE_TEMPLATE,
      RETRY_INVALID_JSON_TEMPLATE,
    ].join("\n");

  const bytes = new TextEncoder().encode(payload);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
