import test from "node:test";
import assert from "node:assert/strict";

import {
  PROMPT_VERSION,
  SYSTEM_PROMPT,
  RESPONSE_SCHEMA,
  buildMovePrompt,
  buildRetryMessage,
  parseModelReply,
  checkLegality,
  promptSha256,
} from "../src/prompt.js";

test("PROMPT_VERSION and RESPONSE_SCHEMA match the documented protocol", () => {
  assert.equal(PROMPT_VERSION, "ttt-prompt-v1");
  assert.equal(typeof SYSTEM_PROMPT, "string");
  assert.deepEqual(RESPONSE_SCHEMA, {
    type: "object",
    properties: {
      move: { type: "integer", minimum: 1, maximum: 9 },
      explanation: { type: "string" },
    },
    required: ["move", "explanation"],
    additionalProperties: false,
  });
});

test('buildMovePrompt for "X...O...." with modelMark "X" returns the exact documented text', () => {
  const expected =
    "You play X. Your opponent plays O.\n" +
    "Board:\n" +
    "X | 2 | 3\n" +
    "4 | O | 6\n" +
    "7 | 8 | 9\n" +
    "Empty cells: 2, 3, 4, 6, 7, 8, 9.\n" +
    "Choose your move.";

  assert.equal(buildMovePrompt("X...O....", "X"), expected);
});

test("buildRetryMessage returns the exact documented retry messages", () => {
  const board = "X...O....";
  assert.equal(
    buildRetryMessage("occupied", board, 5),
    "Cell 5 is not empty. Empty cells: 2, 3, 4, 6, 7, 8, 9. Reply with only the JSON object."
  );
  assert.equal(
    buildRetryMessage("out-of-range", board, 10),
    "10 is not a cell number from 1 to 9. Empty cells: 2, 3, 4, 6, 7, 8, 9. Reply with only the JSON object."
  );
  assert.equal(
    buildRetryMessage("invalid-json", board, null),
    'Your reply was not a valid JSON object with "move" and "explanation". Empty cells: 2, 3, 4, 6, 7, 8, 9. Reply with only the JSON object.'
  );
  assert.equal(
    buildRetryMessage("schema-mismatch", board, null),
    'Your reply was not a valid JSON object with "move" and "explanation". Empty cells: 2, 3, 4, 6, 7, 8, 9. Reply with only the JSON object.'
  );
});

test("parseModelReply handles valid JSON, code fences, invalid JSON, schema mismatches, whitespace, and truncation", () => {
  // Valid JSON
  assert.deepEqual(
    parseModelReply('{"move": 3, "explanation": "Take the corner."}'),
    { parse: "ok", proposedCell: 3, explanation: "Take the corner." }
  );

  // JSON in ```json fence with extra whitespace
  assert.deepEqual(
    parseModelReply('  \n```json\n  {"move": 7, "explanation": "Block row."}  \n```\n  '),
    { parse: "ok", proposedCell: 7, explanation: "Block row." }
  );

  // Invalid JSON
  assert.deepEqual(parseModelReply("not json"), {
    parse: "invalid-json",
    proposedCell: null,
    explanation: null,
  });

  // move as string "5" -> schema-mismatch (no coercion)
  assert.deepEqual(
    parseModelReply('{"move": "5", "explanation": "Center."}'),
    { parse: "schema-mismatch", proposedCell: null, explanation: null }
  );

  // Missing explanation -> schema-mismatch
  assert.deepEqual(parseModelReply('{"move": 5}'), {
    parse: "schema-mismatch",
    proposedCell: null,
    explanation: null,
  });

  // Extra keys -> schema-mismatch
  assert.deepEqual(
    parseModelReply('{"move": 5, "explanation": "Center.", "extra": true}'),
    { parse: "schema-mismatch", proposedCell: null, explanation: null }
  );

  // Extra whitespace around plain JSON
  assert.deepEqual(
    parseModelReply('\n\t  {"move": 2, "explanation": "Edge."} \n '),
    { parse: "ok", proposedCell: 2, explanation: "Edge." }
  );

  // Truncates explanation to 300 chars
  const longExpl = "a".repeat(350);
  const res = parseModelReply(JSON.stringify({ move: 2, explanation: longExpl }));
  assert.equal(res.parse, "ok");
  assert.equal(res.proposedCell, 2);
  assert.equal(res.explanation?.length, 300);
});

test("checkLegality returns all four values in the right cases", () => {
  const board = "X...O....";
  assert.equal(checkLegality(board, 2), "legal");
  assert.equal(checkLegality(board, 9), "legal");
  assert.equal(checkLegality(board, 1), "occupied");
  assert.equal(checkLegality(board, 5), "occupied");
  assert.equal(checkLegality(board, 0), "out-of-range");
  assert.equal(checkLegality(board, 10), "out-of-range");
  assert.equal(checkLegality(board, -1), "out-of-range");
  assert.equal(checkLegality(board, 1.5), "out-of-range");
  assert.equal(checkLegality(board, null), "not-proposed");
});

test("promptSha256 matches the digest of the documented templates", async () => {
  const hash = await promptSha256();
  assert.equal(
    hash,
    "4b80f26e4b9c67bbee8407e58057fa4ed9e408b98b32292896ea1100e65d1480"
  );
});
